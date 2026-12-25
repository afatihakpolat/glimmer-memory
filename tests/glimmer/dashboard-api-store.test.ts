/**
 * Unit 28 checkpoint 1: dashboard store port on a seeded temp store.
 * Operator exact-match semantics (not visibleScopes), FTS5 `q`,
 * CI-substring `predicate`, pinned ordering, detail shape, stats.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CreateClaimInput, MutationOp, ScopeRef } from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { StoreValidationError } from '../../src/services/glimmer/store/errors.js';

const MODEL = 'text-embedding-v4';
const globalScope: ScopeRef = { kind: 'global', project_id: null, key: null };
const projectScope = (id: string): ScopeRef => ({ kind: 'project', project_id: id, key: null });

let tempDir: string;
let store: SqliteBrainStore;
let keyCounter = 0;
let ids: Record<string, { claim_id: string; version_id: string }>;
let checkoutA1: string;
let checkoutA2: string;
let checkoutB: string;

function nextKey(): string {
  keyCounter += 1;
  return `dash-store-${keyCounter}`;
}

async function createClaim(claim: CreateClaimInput, evidence?: { kind: 'file' | 'test' | 'commit' | 'statement' | 'observation'; locator: string; digest?: string }[]) {
  await store.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [],
    ops: [{ kind: 'create', claim, ...(evidence ? { evidence } : {}) }],
    actor: 'test',
  });
  const row = store.db.prepare(
    'SELECT m.memory_id, m.current_version_id FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id WHERE v.statement = ?',
  ).get(claim.statement) as { memory_id: string; current_version_id: string };
  expect(row).toBeTruthy();
  return { claim_id: row.memory_id, version_id: row.current_version_id };
}

async function seed(): Promise<void> {
  keyCounter = 0;
  ids = {};
  const a = await store.registerProject({ root: path.join(tempDir, 'a'), git_common_dir: path.join(tempDir, 'a', '.git'), project_id: 'proj-a' });
  const a2 = await store.registerProject({ root: path.join(tempDir, 'a-worktree'), git_common_dir: path.join(tempDir, 'a', '.git') });
  const b = await store.registerProject({ root: path.join(tempDir, 'b'), git_common_dir: path.join(tempDir, 'b', '.git'), project_id: 'proj-b' });
  checkoutA1 = a.checkout_id;
  checkoutA2 = a2.checkout_id;
  checkoutB = b.checkout_id;
  await store.upsertCheckoutRevision({ project_id: 'proj-a', checkout_id: checkoutA1, branch: 'main', head: 'abc123', dirty_revision: 'dirty-1', workspace_revision: 1 });

  ids.global = await createClaim({ subject: 'database', predicate: 'Uses', object: 'SQLite', statement: 'Global guidance prefers SQLite.', scope: globalScope, trust_tier: 'tentative' });
  ids.projA = await createClaim({ subject: 'database', predicate: 'selected', object: 'PostgreSQL', statement: 'Project A selected PostgreSQL for the database.', scope: projectScope('proj-a'), trust_tier: 'solid' });
  ids.branch = await createClaim({ subject: 'cache', predicate: 'Backend', object: 'Redis', statement: 'Branch feature/x uses Redis cache.', scope: { kind: 'branch', project_id: 'proj-a', key: 'feature/x' }, trust_tier: 'confirmed' });
  ids.checkout = await createClaim({ subject: 'driver', predicate: 'Configured', object: 'sqlite', statement: 'Checkout A main configures sqlite driver.', scope: { kind: 'checkout', project_id: 'proj-a', key: checkoutA1 }, trust_tier: 'solid' });
  ids.projB = await createClaim({ subject: 'database', predicate: 'selected', object: 'MySQL', statement: 'Project B selected MySQL for the database.', scope: projectScope('proj-b'), trust_tier: 'tentative' });
  ids.legacy = await createClaim({ subject: 'legacy', predicate: 'Uses', object: 'tape', statement: 'Legacy A uses tape storage.', scope: projectScope('proj-a'), trust_tier: 'tentative', lifecycle: 'invalidated' });
  ids.queue = await createClaim({ subject: 'queue', predicate: 'uses', object: 'BullMQ', statement: 'Project A queue uses BullMQ.', scope: projectScope('proj-a'), trust_tier: 'solid' });
  ids.api = await createClaim(
    { subject: 'api', predicate: 'uses', object: 'express-4', statement: 'API uses Express v1.', scope: projectScope('proj-a'), trust_tier: 'tentative' },
    [{ kind: 'file', locator: 'src/api.ts', digest: 'sha256:aaa' }],
  );
  ids.task = await createClaim({ subject: 'task', predicate: 'owner', object: 'api', statement: 'Task 28 owned by dashboard-api.', scope: { kind: 'task', project_id: 'proj-a', key: 'unit-28' }, trust_tier: 'tentative' });

  // Revise the api claim (second version + second evidence row).
  await store.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [{ memory_id: ids.api.claim_id, revision: 1 }],
    ops: [{ kind: 'revise', claim_id: ids.api.claim_id, expected_revision: 1, claim: { subject: 'api', predicate: 'uses', object: 'express-5', statement: 'API uses Express v2.', trust_tier: 'solid' }, evidence: [{ kind: 'test', locator: 'tests/api.test.ts', digest: 'sha256:bbb' }] }],
    actor: 'test',
  });
  const revised = store.db.prepare(
    'SELECT m.memory_id, m.current_version_id, m.current_revision FROM memories m WHERE m.memory_id = ?',
  ).get(ids.api.claim_id) as { memory_id: string; current_version_id: string; current_revision: number };
  ids.api = { claim_id: revised.memory_id, version_id: revised.current_version_id };

  await store.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [],
    ops: [{ kind: 'link', source_claim_id: ids.api.claim_id, target_claim_id: ids.projA.claim_id, relation: 'SUPPORTS' }],
    actor: 'test',
  });
  await store.registerDependency({ claim_id: ids.api.claim_id, path: 'src/api.ts', fingerprint: 'fp1', dependency_kind: 'file', scope: projectScope('proj-a') });
  await store.setEligibility({ claim_id: ids.queue.claim_id, scope: projectScope('proj-a'), checked_revision: '1', eligible: false, reason: 'dependency_changed' });
  await store.setEligibility({ claim_id: ids.projA.claim_id, scope: projectScope('proj-a'), checked_revision: '1', eligible: true, reason: 'committed' });

  await store.upsertEmbedding({ version_id: ids.global.version_id, model: MODEL, dims: 3, vector: [1, 0, 0] });
  await store.upsertEmbedding({ version_id: ids.branch.version_id, model: MODEL, dims: 3, vector: [0, 1, 0] });

  // Pin ordering deterministically: seed order -> newest first.
  const order = ['global', 'projA', 'branch', 'checkout', 'projB', 'legacy', 'queue', 'api', 'task'];
  order.forEach((name, index) => {
    store.db.prepare('UPDATE memories SET updated_at = ? WHERE memory_id = ?')
      .run(`2026-01-${String(20 - index).padStart(2, '0')}T00:00:00.000Z`, ids[name]!.claim_id);
  });
}

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-dashboard-store-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  return seed();
});

afterEach(() => {
  store?.close();
  Bun.gc(true);
  rmSync(tempDir, { recursive: true, force: true });
});

const claimIds = (page: Awaited<ReturnType<SqliteBrainStore['listClaimsPage']>>) => page.claims.map((c) => c.claim_id);

describe('listClaimsPage', () => {
  it('lists all claims in updated_at DESC, memory_id ASC order with total', async () => {
    const page = await store.listClaimsPage({}, 50, 0);
    expect(page.total).toBe(9);
    expect(claimIds(page)).toEqual(['global', 'projA', 'branch', 'checkout', 'projB', 'legacy', 'queue', 'api', 'task'].map((n) => ids[n]!.claim_id));
    expect(page.claims[0]).toMatchObject({
      claim_id: ids.global.claim_id,
      subject: 'database', predicate: 'Uses', value: 'SQLite',
      statement: 'Global guidance prefers SQLite.', trust_tier: 'tentative',
      lifecycle: 'active', scope_kind: 'global', project_id: null, scope_key: null,
      has_embedding: true, embedding_model: MODEL,
    });
    expect(page.claims[3]).toMatchObject({ has_embedding: false, embedding_model: null });
  });

  it('paginates with limit/offset and reports the pre-pagination total', async () => {
    const first = await store.listClaimsPage({}, 2, 0);
    const second = await store.listClaimsPage({}, 2, 2);
    expect(first.claims.map((c) => c.claim_id)).toEqual([ids.global.claim_id, ids.projA.claim_id]);
    expect(second.claims.map((c) => c.claim_id)).toEqual([ids.branch.claim_id, ids.checkout.claim_id]);
    expect(first.total).toBe(9);
    expect(second.total).toBe(9);
    expect((await store.listClaimsPage({}, 50, 9)).claims).toEqual([]);
  });

  it('filters by scopeKind / projectId / scopeKey exactly (operator view)', async () => {
    expect(claimIds(await store.listClaimsPage({ scopeKind: 'global' }, 50, 0))).toEqual([ids.global.claim_id]);
    expect(claimIds(await store.listClaimsPage({ scopeKind: 'checkout' }, 50, 0))).toEqual([ids.checkout.claim_id]);
    expect(claimIds(await store.listClaimsPage({ scopeKind: 'project', projectId: 'proj-a' }, 50, 0)))
      .toEqual([ids.projA.claim_id, ids.legacy.claim_id, ids.queue.claim_id, ids.api.claim_id]);
    expect(claimIds(await store.listClaimsPage({ scopeKind: 'project', projectId: 'proj-b' }, 50, 0))).toEqual([ids.projB.claim_id]);
    expect(claimIds(await store.listClaimsPage({ scopeKey: 'feature/x' }, 50, 0))).toEqual([ids.branch.claim_id]);
    expect(claimIds(await store.listClaimsPage({ scopeKey: checkoutA1 }, 50, 0))).toEqual([ids.checkout.claim_id]);
    // Operator view is intentional: without a project filter both projects show.
    expect(claimIds(await store.listClaimsPage({ scopeKind: 'project' }, 50, 0))).toContain(ids.projB.claim_id);
  });

  it('filters by trust and lifecycle, and combines filters', async () => {
    expect(claimIds(await store.listClaimsPage({ trust: 'confirmed' }, 50, 0))).toEqual([ids.branch.claim_id]);
    expect(claimIds(await store.listClaimsPage({ trust: 'solid', projectId: 'proj-a' }, 50, 0)))
      .toEqual([ids.projA.claim_id, ids.checkout.claim_id, ids.queue.claim_id, ids.api.claim_id]);
    expect(claimIds(await store.listClaimsPage({ lifecycle: 'invalidated' }, 50, 0))).toEqual([ids.legacy.claim_id]);
    expect((await store.listClaimsPage({ lifecycle: 'active', trust: 'tentative', projectId: 'proj-b' }, 50, 0)).claims.map((c) => c.claim_id)).toEqual([ids.projB.claim_id]);
  });

  it('predicate is a case-insensitive substring match', async () => {
    expect(claimIds(await store.listClaimsPage({ predicate: 'uses' }, 50, 0)))
      .toEqual([ids.global.claim_id, ids.legacy.claim_id, ids.queue.claim_id, ids.api.claim_id]);
    expect(claimIds(await store.listClaimsPage({ predicate: 'SELECTED' }, 50, 0)))
      .toEqual([ids.projA.claim_id, ids.projB.claim_id]);
    expect(claimIds(await store.listClaimsPage({ predicate: 'select', projectId: 'proj-a' }, 50, 0))).toEqual([ids.projA.claim_id]);
  });

  it('q is FTS5 over current versions, intersected with other filters', async () => {
    expect(claimIds(await store.listClaimsPage({ q: 'PostgreSQL' }, 50, 0))).toEqual([ids.projA.claim_id]);
    expect(claimIds(await store.listClaimsPage({ q: 'database' }, 50, 0)))
      .toEqual([ids.global.claim_id, ids.projA.claim_id, ids.projB.claim_id]);
    expect(claimIds(await store.listClaimsPage({ q: 'database', projectId: 'proj-a' }, 50, 0))).toEqual([ids.projA.claim_id]);
    expect(claimIds(await store.listClaimsPage({ q: 'Redis' }, 50, 0))).toEqual([ids.branch.claim_id]);
    // Old (superseded) version text must not surface: Express v1 is gone.
    expect(claimIds(await store.listClaimsPage({ q: 'v1' }, 50, 0))).toEqual([]);
    expect(claimIds(await store.listClaimsPage({ q: 'Express v2' }, 50, 0))).toEqual([ids.api.claim_id]);
    expect((await store.listClaimsPage({ q: '!!!' }, 50, 0)).total).toBe(0);
  });

  it('embedding presence follows the supplied model', async () => {
    const anyModel = await store.listClaimsPage({ scopeKind: 'global' }, 50, 0);
    expect(anyModel.claims[0]).toMatchObject({ has_embedding: true, embedding_model: MODEL });
    const otherModel = await store.listClaimsPage({ scopeKind: 'global' }, 50, 0, 'other-model');
    expect(otherModel.claims[0]).toMatchObject({ has_embedding: false, embedding_model: null });
  });

  it('rejects invalid limit/offset/enums', async () => {
    await expect(store.listClaimsPage({}, 0, 0)).rejects.toBeInstanceOf(StoreValidationError);
    await expect(store.listClaimsPage({}, 101, 0)).rejects.toBeInstanceOf(StoreValidationError);
    await expect(store.listClaimsPage({}, 50, -1)).rejects.toBeInstanceOf(StoreValidationError);
    await expect(store.listClaimsPage({ trust: 'bogus' as never }, 50, 0)).rejects.toBeInstanceOf(StoreValidationError);
    await expect(store.listClaimsPage({ scopeKind: 'bogus' as never }, 50, 0)).rejects.toBeInstanceOf(StoreValidationError);
  });
});

describe('getClaimDetail', () => {
  it('returns versions, evidence (digest+locator only), relations both ways, dependencies, eligibility', async () => {
    const detail = await store.getClaimDetail(ids.api.claim_id);
    expect(detail).not.toBeNull();
    expect(detail!.claim).toMatchObject({
      claim_id: ids.api.claim_id, value: 'express-5', statement: 'API uses Express v2.',
      trust_tier: 'solid', scope_kind: 'project', project_id: 'proj-a',
    });
    expect(detail!.claim.created_at).toBeTruthy();
    expect(detail!.versions.map((v) => [v.revision, v.statement, v.value])).toEqual([
      [1, 'API uses Express v1.', 'express-4'],
      [2, 'API uses Express v2.', 'express-5'],
    ]);
    expect(detail!.versions[0]!.recorded_at).toBeTruthy();
    expect(detail!.evidence).toHaveLength(2);
    expect(detail!.evidence.map((e) => [e.locator, e.digest])).toEqual([
      ['src/api.ts', 'sha256:aaa'],
      ['tests/api.test.ts', 'sha256:bbb'],
    ]);
    for (const row of detail!.evidence) {
      expect(Object.keys(row).sort()).toEqual(['actor', 'digest', 'evidence_id', 'kind', 'locator', 'observed_at']);
    }
    expect(detail!.relations).toHaveLength(1);
    expect(detail!.relations[0]).toMatchObject({
      kind: 'SUPPORTS', direction: 'out', other_claim_id: ids.projA.claim_id,
      other_subject: 'database', other_statement: 'Project A selected PostgreSQL for the database.',
    });
    expect(detail!.dependencies).toEqual([
      { path: 'src/api.ts', fingerprint: 'fp1', dependency_kind: 'file', symbol: null, config_key: null },
    ]);
    expect(detail!.eligibility.map((e) => e.checked_revision)).toEqual(['1', '2']);
    expect(detail!.eligibility.every((e) => e.eligible)).toBe(true);
    expect(detail!.eligibility[0]).toMatchObject({ scope_kind: 'project', scope_key: null, reason_code: 'committed' });

    const other = await store.getClaimDetail(ids.projA.claim_id);
    expect(other!.relations).toHaveLength(1);
    expect(other!.relations[0]).toMatchObject({
      kind: 'SUPPORTS', direction: 'in', other_claim_id: ids.api.claim_id,
      other_statement: 'API uses Express v2.',
    });
  });

  it('unknown id returns null', async () => {
    expect(await store.getClaimDetail('no-such-claim')).toBeNull();
  });
});

describe('getStats / listScopes / getCheckout', () => {
  it('counts by scope/trust/lifecycle, embedding coverage, stale ineligible', async () => {
    const stats = await store.getStats(MODEL);
    expect(stats.claims.total).toBe(9);
    expect(stats.claims.by_scope_kind).toEqual({ global: 1, project: 5, branch: 1, checkout: 1, task: 1 });
    expect(stats.claims.by_trust).toEqual({ tentative: 4, solid: 4, confirmed: 1 });
    expect(stats.claims.by_lifecycle).toEqual({ active: 8, superseded: 0, invalidated: 1, rejected: 0, resolved: 0, archived: 0 });
    expect(stats.embeddings).toEqual({ model: MODEL, covered: 2, missing: 7 });
    expect(stats.stale).toEqual({ ineligible_current: 1 });
    expect(stats.decisions).toBeNull();
  });

  it('derives the embedding model when none is supplied', async () => {
    expect((await store.getStats()).embeddings).toEqual({ model: MODEL, covered: 2, missing: 7 });
    expect((await store.getStats('other-model')).embeddings).toEqual({ model: 'other-model', covered: 0, missing: 9 });
  });

  it('a later eligible check clears the stale count', async () => {
    await store.setEligibility({
      claim_id: ids.queue.claim_id, scope: projectScope('proj-a'), checked_revision: '2',
      eligible: true, reason: 'rechecked', checked_at: '2999-01-01T00:00:00.000Z',
    });
    expect((await store.getStats(MODEL)).stale).toEqual({ ineligible_current: 0 });
  });

  it('lists the project/checkout registry and resolves one checkout by id', async () => {
    const scopes = await store.listScopes();
    expect(scopes.map((p) => p.project_id)).toEqual(['proj-a', 'proj-b']);
    expect(scopes[0]!.checkouts.map((c) => c.checkout_id)).toEqual([checkoutA1, checkoutA2]);
    expect(scopes[0]!.checkouts[0]).toMatchObject({ checkout_id: checkoutA1, branch: 'main', head: 'abc123', dirty_revision: 'dirty-1' });
    expect(scopes[1]!.checkouts.map((c) => c.checkout_id)).toEqual([checkoutB]);
    expect((await store.getStats(MODEL)).projects).toEqual(scopes);
    expect(await store.getCheckout(checkoutA1)).toMatchObject({ checkout_id: checkoutA1, project_id: 'proj-a', root: path.join(tempDir, 'a') });
    expect(await store.getCheckout('no-such-checkout')).toBeNull();
  });
});
