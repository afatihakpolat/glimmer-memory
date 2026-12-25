import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ScopeRef } from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';

const PROJECT = 'proj-emb';
const OTHER = 'proj-emb-other';
const MODEL = 'text-embedding-v4';
const projectScope = (id: string): ScopeRef => ({ kind: 'project', project_id: id, key: null });

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let keyCounter = 0;

function fresh(): SqliteBrainStore {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-emb-store-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  return store;
}

afterEach(() => {
  store?.close();
  store = null;
  if (tempDir) {
    Bun.gc(true);
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

function nextKey(): string {
  keyCounter += 1;
  return `emb-${keyCounter}`;
}

async function createClaim(s: SqliteBrainStore, subject: string, statement: string, scope: ScopeRef) {
  await s.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [],
    ops: [{ kind: 'create', claim: { subject, predicate: 'uses', object: statement, statement, scope, trust_tier: 'solid', lifecycle: 'active' } }],
    actor: 'test',
  });
  const row = s.db.prepare(
    'SELECT m.memory_id, m.current_version_id FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id WHERE v.statement = ?',
  ).get(statement) as { memory_id: string; current_version_id: string };
  return { claim_id: row.memory_id, version_id: row.current_version_id };
}

describe('embeddings store', () => {
  it('migrates to V3 and upserts int8-quantized vectors with a stored scale', async () => {
    const s = fresh();
    const version = (s.db.prepare('SELECT MAX(version) AS v FROM schema_versions').get() as { v: number }).v;
    expect(version).toBe(3);
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const claim = await createClaim(s, 'database', 'We use SQLite.', projectScope(PROJECT));
    await s.upsertEmbedding({ version_id: claim.version_id, model: MODEL, dims: 3, vector: [1, 0.5, -0.25] });
    const row = s.db.prepare('SELECT * FROM embeddings WHERE version_id = ?').get(claim.version_id) as {
      dim: number; quantized: number; scale: number; vector: Uint8Array; model: string;
    };
    expect(row.model).toBe(MODEL);
    expect(row.dim).toBe(3);
    expect(row.quantized).toBe(1);
    expect(row.scale).toBeCloseTo(1 / 127, 10);
    expect(row.vector.length).toBe(3);
    // Upsert replaces, not duplicates.
    await s.upsertEmbedding({ version_id: claim.version_id, model: MODEL, dims: 3, vector: [0, 1, 0] });
    const rows = s.db.prepare('SELECT COUNT(*) AS n FROM embeddings WHERE version_id = ?').get(claim.version_id) as { n: number };
    expect(rows.n).toBe(1);
    const hits = await s.searchVectors({ queryVector: [0, 1, 0], scope: projectScope(PROJECT), model: MODEL, limit: 5 });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ claim_id: claim.claim_id, version_id: claim.version_id, model: MODEL, dims: 3 });
    expect(hits[0]!.score).toBeCloseTo(1, 5);
  });

  it('ranks by cosine over dequantized vectors and filters by model', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const near = await createClaim(s, 'near', 'Near claim.', projectScope(PROJECT));
    const far = await createClaim(s, 'far', 'Far claim.', projectScope(PROJECT));
    await s.upsertEmbedding({ version_id: near.version_id, model: MODEL, dims: 3, vector: [1, 0.1, 0] });
    await s.upsertEmbedding({ version_id: far.version_id, model: MODEL, dims: 3, vector: [0, 1, 0] });
    await s.upsertEmbedding({ version_id: far.version_id, model: 'other-model', dims: 3, vector: [1, 0, 0] });
    const hits = await s.searchVectors({ queryVector: [1, 0, 0], scope: projectScope(PROJECT), model: MODEL, limit: 5 });
    expect(hits.map((h) => h.version_id)).toEqual([near.version_id, far.version_id]);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
    expect(hits[0]!.score).toBeGreaterThan(0.99);
    // Model filter: asking for other-model returns only its row.
    const other = await s.searchVectors({ queryVector: [1, 0, 0], scope: projectScope(PROJECT), model: 'other-model', limit: 5 });
    expect(other.map((h) => h.version_id)).toEqual([far.version_id]);
  });

  it('isolates other projects in dense search', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    await s.registerProject({ root: path.join(tempDir!, 'o'), git_common_dir: path.join(tempDir!, 'o', '.git'), project_id: OTHER });
    const mine = await createClaim(s, 'database', 'My project uses SQLite.', projectScope(PROJECT));
    const theirs = await createClaim(s, 'database', 'Other project uses MySQL.', projectScope(OTHER));
    await s.upsertEmbedding({ version_id: mine.version_id, model: MODEL, dims: 2, vector: [1, 0] });
    await s.upsertEmbedding({ version_id: theirs.version_id, model: MODEL, dims: 2, vector: [1, 0] });
    const hits = await s.searchVectors({ queryVector: [1, 0], scope: projectScope(PROJECT), model: MODEL, limit: 10 });
    expect(hits.map((h) => h.version_id)).toEqual([mine.version_id]);
    expect(hits[0]!.scope.project_id).toBe(PROJECT);
  });

  it('excludes superseded versions unless includeHistorical, and validates inputs', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const old = await createClaim(s, 'database', 'We use Postgres.', projectScope(PROJECT));
    const current = await createClaim(s, 'database', 'We use SQLite.', projectScope(PROJECT));
    await s.upsertEmbedding({ version_id: old.version_id, model: MODEL, dims: 2, vector: [1, 0] });
    await s.upsertEmbedding({ version_id: current.version_id, model: MODEL, dims: 2, vector: [1, 0] });
    await s.commitTransaction({
      idempotency_key: nextKey(), expected_revisions: [],
      ops: [{ kind: 'supersede', claim_id: old.claim_id, superseded_by_claim_id: current.claim_id }],
      actor: 'test',
    });
    const now = await s.searchVectors({ queryVector: [1, 0], scope: projectScope(PROJECT), model: MODEL, limit: 10 });
    expect(now.map((h) => h.version_id)).toEqual([current.version_id]);
    const historical = await s.searchVectors({
      queryVector: [1, 0], scope: projectScope(PROJECT), model: MODEL, limit: 10, includeHistorical: true,
    });
    expect(historical.map((h) => h.version_id).sort()).toEqual([current.version_id, old.version_id].sort());
    expect(historical.find((h) => h.version_id === old.version_id)!.lifecycle).toBe('superseded');

    await expect(s.upsertEmbedding({ version_id: 'nope', model: MODEL, dims: 1, vector: [1] })).rejects.toMatchObject({ code: 'not_found' });
    await expect(s.upsertEmbedding({ version_id: current.version_id, model: MODEL, dims: 2, vector: [1] })).rejects.toMatchObject({ code: 'validation' });
    await expect(s.upsertEmbedding({ version_id: current.version_id, model: MODEL, dims: 1, vector: [Number.NaN] })).rejects.toMatchObject({ code: 'validation' });
    await expect(s.searchVectors({ queryVector: [], scope: projectScope(PROJECT), model: MODEL, limit: 1 })).rejects.toMatchObject({ code: 'validation' });
  });

  it('excludes dim-mismatched rows instead of scoring them 0 (R5.1)', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const claim = await createClaim(s, 'database', 'We use SQLite.', projectScope(PROJECT));
    await s.upsertEmbedding({ version_id: claim.version_id, model: MODEL, dims: 2, vector: [1, 0] });
    const mismatched = await s.searchVectors({
      queryVector: [1, 0, 0], scope: projectScope(PROJECT), model: MODEL, limit: 5,
    });
    expect(mismatched).toEqual([]);
    const matching = await s.searchVectors({
      queryVector: [1, 0], scope: projectScope(PROJECT), model: MODEL, limit: 5,
    });
    expect(matching.map((h) => h.version_id)).toEqual([claim.version_id]);
    expect(matching[0]!.score).toBeCloseTo(1, 5);
  });

  it('global claims are visible from a project scope', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const globalScope: ScopeRef = { kind: 'global', project_id: null, key: null };
    const claim = await createClaim(s, 'default', 'Default database is SQLite.', globalScope);
    await s.upsertEmbedding({ version_id: claim.version_id, model: MODEL, dims: 2, vector: [1, 0] });
    const hits = await s.searchVectors({ queryVector: [1, 0], scope: projectScope(PROJECT), model: MODEL, limit: 5 });
    expect(hits.map((h) => h.version_id)).toEqual([claim.version_id]);
  });
});
