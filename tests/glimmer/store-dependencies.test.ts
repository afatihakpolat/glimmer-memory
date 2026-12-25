import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Claim, CreateClaimInput, ScopeRef } from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { CrossProjectError, NotFoundError, StoreValidationError } from '../../src/services/glimmer/store/errors.js';

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let keyCounter = 0;

function freshStore(): SqliteBrainStore {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-deps-'));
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

const projectScope = (projectId: string): ScopeRef => ({ kind: 'project', project_id: projectId, key: null });
const globalScope: ScopeRef = { kind: 'global', project_id: null, key: null };

async function createClaim(s: SqliteBrainStore, claim: CreateClaimInput): Promise<Claim> {
  keyCounter += 1;
  await s.commitTransaction({
    idempotency_key: `dep-seed-${keyCounter}`,
    expected_revisions: [],
    ops: [{ kind: 'create', claim }],
    actor: 'test',
  });
  const row = s.db
    .prepare('SELECT m.memory_id, m.current_version_id, m.current_revision, m.trust_tier, m.lifecycle_state, m.created_at, m.updated_at FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id WHERE v.statement = ?')
    .get(claim.statement) as { memory_id: string; current_version_id: string; current_revision: number; trust_tier: Claim['trust_tier']; lifecycle_state: Claim['lifecycle']; created_at: string; updated_at: string };
  expect(row).toBeTruthy();
  return {
    id: row.memory_id, version_id: row.current_version_id, revision: row.current_revision,
    subject: claim.subject, predicate: claim.predicate, object: claim.object, statement: claim.statement,
    scope: claim.scope, trust_tier: row.trust_tier, lifecycle: row.lifecycle_state,
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

describe('registerDependency / listDependencies', () => {
  it('round-trips a file dependency and upserts on re-register', async () => {
    const s = freshStore();
    const proj = await s.registerProject({ root: path.join(tempDir!, 'work'), git_common_dir: path.join(tempDir!, '.git') });
    const claim = await createClaim(s, { subject: 'db', predicate: 'uses', object: 'Postgres', statement: 'Uses Postgres.', scope: projectScope(proj.project_id) });

    const first = await s.registerDependency({ claim_id: claim.id, version_id: claim.version_id, path: 'config.yaml', fingerprint: 'aaa', scope: claim.scope });
    expect(first).toMatchObject({ claim_id: claim.id, version_id: claim.version_id, path: 'config.yaml', fingerprint: 'aaa', dependency_kind: 'file', project_id: proj.project_id });
    expect(first.id).toBeTruthy();

    const second = await s.registerDependency({ claim_id: claim.id, path: 'config.yaml', fingerprint: 'bbb', scope: claim.scope });
    expect(second.id).toBe(first.id);
    expect(second.fingerprint).toBe('bbb');
    expect(second.version_id).toBe(claim.version_id); // defaults to current version on re-register

    const listed = await s.listDependencies({ project_id: proj.project_id });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ fingerprint: 'bbb' });
  });

  it('rejects cross-project registration and unknown claims', async () => {
    const s = freshStore();
    const a = await s.registerProject({ root: path.join(tempDir!, 'a'), git_common_dir: path.join(tempDir!, 'a.git') });
    const b = await s.registerProject({ root: path.join(tempDir!, 'b'), git_common_dir: path.join(tempDir!, 'b.git') });
    const claimA = await createClaim(s, { subject: 'db', predicate: 'uses', object: 'Postgres', statement: 'A uses Postgres.', scope: projectScope(a.project_id) });

    await expect(s.registerDependency({ claim_id: claimA.id, path: 'x.yaml', fingerprint: 'f', scope: projectScope(b.project_id) }))
      .rejects.toBeInstanceOf(CrossProjectError);
    await expect(s.registerDependency({ claim_id: claimA.id, path: 'x.yaml', fingerprint: 'f', scope: claimA.scope, project_id: b.project_id }))
      .rejects.toBeInstanceOf(CrossProjectError);
    await expect(s.registerDependency({ claim_id: 'no-such-claim', path: 'x.yaml', fingerprint: 'f', scope: projectScope(a.project_id) }))
      .rejects.toBeInstanceOf(NotFoundError);
    expect(await s.listDependencies({ project_id: a.project_id })).toHaveLength(0);
  });

  it('accepts synthetic live: ids without creating a claim row', async () => {
    const s = freshStore();
    const record = await s.registerDependency({ claim_id: 'live:config.yaml', path: 'config.yaml', fingerprint: 'fp1', scope: globalScope });
    expect(record).toMatchObject({ claim_id: 'live:config.yaml', version_id: null, project_id: null, dependency_kind: 'file' });
    expect((s.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n).toBe(0);
    expect(await s.listDependencies({ claim_id: 'live:config.yaml' })).toHaveLength(1);
    await expect(s.registerDependency({ claim_id: 'live:config.yaml', version_id: 'v1', path: 'config.yaml', scope: globalScope }))
      .rejects.toBeInstanceOf(StoreValidationError);
  });

  it('filters listings by project, checkout, claim and paths', async () => {
    const s = freshStore();
    const a = await s.registerProject({ root: path.join(tempDir!, 'a'), git_common_dir: path.join(tempDir!, 'a.git') });
    const b = await s.registerProject({ root: path.join(tempDir!, 'b'), git_common_dir: path.join(tempDir!, 'b.git') });
    const claimA = await createClaim(s, { subject: 'db', predicate: 'uses', object: 'Postgres', statement: 'A uses Postgres.', scope: projectScope(a.project_id) });
    const claimB = await createClaim(s, { subject: 'db', predicate: 'uses', object: 'SQLite', statement: 'B uses SQLite.', scope: projectScope(b.project_id) });
    const checkoutScopeA: ScopeRef = { kind: 'checkout', project_id: a.project_id, key: a.checkout_id };
    await s.registerDependency({ claim_id: claimA.id, path: 'a.yaml', fingerprint: '1', scope: checkoutScopeA });
    await s.registerDependency({ claim_id: claimA.id, path: 'shared.yaml', fingerprint: '2', scope: claimA.scope });
    await s.registerDependency({ claim_id: claimB.id, path: 'b.yaml', fingerprint: '3', scope: claimB.scope });
    await s.registerDependency({ claim_id: 'live:global.yaml', path: 'global.yaml', fingerprint: '4', scope: globalScope });

    expect((await s.listDependencies({ project_id: a.project_id })).map((d) => d.claim_id).sort())
      .toEqual([claimA.id, claimA.id, 'live:global.yaml'].sort());
    expect((await s.listDependencies({ project_id: b.project_id })).map((d) => d.path).sort()).toEqual(['b.yaml', 'global.yaml']);
    expect((await s.listDependencies({ project_id: a.project_id, checkout_id: a.checkout_id })).map((d) => d.path).sort())
      .toEqual(['a.yaml', 'global.yaml', 'shared.yaml']);
    expect((await s.listDependencies({ project_id: a.project_id, paths: ['a.yaml'] })).map((d) => d.path)).toEqual(['a.yaml']);
    expect(await s.listDependencies({ claim_id: claimB.id })).toHaveLength(1);
  });

  it('round-trips symbol and config kinds and validates them', async () => {
    const s = freshStore();
    const proj = await s.registerProject({ root: path.join(tempDir!, 'work'), git_common_dir: path.join(tempDir!, '.git') });
    const claim = await createClaim(s, { subject: 'fn', predicate: 'defined', object: 'run', statement: 'run is defined.', scope: projectScope(proj.project_id) });
    const sym = await s.registerDependency({ claim_id: claim.id, path: 'src/run.ts', fingerprint: 's1', scope: claim.scope, dependency_kind: 'symbol', symbol: 'run' });
    expect(sym).toMatchObject({ dependency_kind: 'symbol', symbol: 'run' });
    const cfg = await s.registerDependency({ claim_id: claim.id, path: 'config.yaml', fingerprint: 'c1', scope: claim.scope, config_key: 'database' });
    expect(cfg).toMatchObject({ dependency_kind: 'config', config_key: 'database' });
    // Same path, different kinds are distinct rows; re-registering the
    // symbol kind upserts only the symbol row.
    await expect(s.registerDependency({ claim_id: claim.id, path: 'src/run.ts', fingerprint: 's2', scope: claim.scope, dependency_kind: 'symbol' }))
      .rejects.toBeInstanceOf(StoreValidationError);
    await s.registerDependency({ claim_id: claim.id, path: 'src/run.ts', fingerprint: 's2', scope: claim.scope, dependency_kind: 'symbol', symbol: 'run' });
    expect(await s.listDependencies({ claim_id: claim.id })).toHaveLength(2);
    await expect(s.registerDependency({ claim_id: claim.id, path: 'x.yaml', fingerprint: 'f', scope: claim.scope, version_id: 'not-a-version' }))
      .rejects.toBeInstanceOf(NotFoundError);
  });
});
