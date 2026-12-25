import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Claim, ScopeRef } from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { FreshnessService, PollWatcher, WorkspaceFingerprinter } from '../../src/services/glimmer/freshness/index.js';

let tempDir: string | null = null;
let stores: SqliteBrainStore[] = [];

function openStore(dbPath: string): SqliteBrainStore {
  const s = new SqliteBrainStore(dbPath);
  stores.push(s);
  return s;
}

afterEach(() => {
  for (const s of stores) { try { s.close(); } catch { /* already closed */ } }
  stores = [];
  if (tempDir) {
    Bun.gc(true);
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

let claimCounter = 0;
async function createClaim(s: SqliteBrainStore, scope: ScopeRef, statement: string): Promise<Claim> {
  claimCounter += 1;
  const n = claimCounter;
  await s.commitTransaction({
    idempotency_key: `persistent-seed-${n}`,
    expected_revisions: [],
    ops: [{ kind: 'create', claim: { subject: `svc-${n}`, predicate: 'uses', object: 'Postgres', statement, scope, trust_tier: 'solid', lifecycle: 'active' } }],
    actor: 'test',
  });
  const row = s.db
    .prepare('SELECT m.memory_id, m.current_version_id, m.current_revision, m.trust_tier, m.lifecycle_state, m.created_at, m.updated_at FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id WHERE v.statement = ?')
    .get(statement) as { memory_id: string; current_version_id: string; current_revision: number; trust_tier: Claim['trust_tier']; lifecycle_state: Claim['lifecycle']; created_at: string; updated_at: string };
  return {
    id: row.memory_id, version_id: row.current_version_id, revision: row.current_revision,
    subject: `svc-${n}`, predicate: 'uses', object: 'Postgres', statement, scope,
    trust_tier: row.trust_tier, lifecycle: row.lifecycle_state, created_at: row.created_at, updated_at: row.updated_at,
  };
}

describe('persistent freshness across restarts', () => {
  it('a new store+service on the same DB file flips eligibility without re-registration', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-persistent-'));
    const dbPath = path.join(tempDir, 'brain.db');
    const workspace = path.join(tempDir, 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');

    let s = openStore(dbPath);
    const proj = await s.registerProject({ root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: 'proj-restart' });
    const claim = await createClaim(s, { kind: 'project', project_id: proj.project_id, key: null }, 'Restart claim uses Postgres.');
    const first = new FreshnessService({ store: s });
    await first.registerDependency({ claim, path: 'config.yaml', root: workspace });
    const ctx = { project_id: proj.project_id, checkout_id: proj.checkout_id, root: workspace, branch: null, head: null };
    expect((await first.checkClaims([claim], ctx))[0]).toMatchObject({ eligible: true, reason: 'fresh' });
    s.close();
    stores = stores.filter((x) => x !== s);

    // Restart: brand-new store + service, no registry memory.
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    s = openStore(dbPath);
    const restarted = new FreshnessService({ store: s });
    const [outcome] = await restarted.checkClaims([claim], ctx);
    expect(outcome).toMatchObject({ claim_id: claim.id, eligible: false, reason: 'workspace_changed', path: 'config.yaml' });
    const persisted = await s.getEligibility(claim.id, claim.scope, outcome.checked_revision);
    expect(persisted?.eligible).toBe(false);
  });

  it('reconcile after restart loads dependencies from the store per project', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-persistent-'));
    const dbPath = path.join(tempDir, 'brain.db');
    const workspace = path.join(tempDir, 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    let s = openStore(dbPath);
    const proj = await s.registerProject({ root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: 'proj-reconcile' });
    const claim = await createClaim(s, { kind: 'project', project_id: proj.project_id, key: null }, 'Reconcile claim uses Postgres.');
    await new FreshnessService({ store: s }).registerDependency({ claim, path: 'config.yaml', root: workspace });
    s.close();
    stores = stores.filter((x) => x !== s);
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    s = openStore(dbPath);
    const outcomes = await new FreshnessService({ store: s }).reconcile({ project_id: proj.project_id, checkout_id: proj.checkout_id, root: workspace, branch: null, head: null });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ claim_id: claim.id, eligible: false, reason: 'workspace_changed' });
  });

  it('synthetic live: dependencies persist, reconcile reports them without an eligibility write', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-persistent-'));
    const dbPath = path.join(tempDir, 'brain.db');
    const workspace = path.join(tempDir, 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    const s = openStore(dbPath);
    const freshness = new FreshnessService({ store: s });
    const entry = await freshness.registerDependency({
      claim: { claim_id: 'live:config.yaml', scope: { kind: 'global', project_id: null, key: null } },
      path: 'config.yaml',
      root: workspace,
    });
    expect(entry.claim_id).toBe('live:config.yaml');
    expect(await s.listDependencies({ claim_id: 'live:config.yaml' })).toHaveLength(1);
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    const outcomes = await freshness.reconcile({ project_id: 'any', checkout_id: 'any', root: workspace, branch: null, head: null });
    expect(outcomes).toContainEqual(expect.objectContaining({ claim_id: 'live:config.yaml', eligible: false, reason: 'workspace_changed' }));
    expect((s.db.prepare('SELECT COUNT(*) AS n FROM eligibility WHERE claim_id = ?').get('live:config.yaml') as { n: number }).n).toBe(0);
  });
});

describe('PollWatcher multi-root', () => {
  it('addRoot/removeRoot keep per-root baselines; only the changed root fires', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-watch-'));
    const a = path.join(tempDir, 'a');
    const b = path.join(tempDir, 'b');
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    writeFileSync(path.join(a, 'a.yaml'), 'a: 1\n');
    writeFileSync(path.join(b, 'b.yaml'), 'b: 1\n');
    const calls: [string, string[]][] = [];
    const watcher = new PollWatcher({ intervalMs: 60_000, fingerprinter: new WorkspaceFingerprinter() });
    watcher.addRoot(a, (root, changed) => { calls.push([root, changed]); }, ['a.yaml']);
    watcher.addRoot(b, (root, changed) => { calls.push([root, changed]); }, ['b.yaml']);
    expect(watcher.rootsList()).toEqual([a, b]);
    expect(calls).toHaveLength(0);
    writeFileSync(path.join(b, 'b.yaml'), 'b: 2\n');
    const results = await watcher.reconcileAll();
    expect(results.find((r) => r.root === a)).toMatchObject({ changed: false });
    expect(results.find((r) => r.root === b)).toMatchObject({ changed: true, changedPaths: ['b.yaml'] });
    expect(calls).toEqual([[b, ['b.yaml']]]);
    expect(watcher.removeRoot(b)).toBe(true);
    expect(watcher.rootsList()).toEqual([a]);
    watcher.stop();
  });

  it('changing root B flips only the B-dependent claim when callbacks reconcile per root', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-watch-'));
    const dbPath = path.join(tempDir, 'brain.db');
    const rootA = path.join(tempDir, 'checkout-a');
    const rootB = path.join(tempDir, 'checkout-b');
    mkdirSync(rootA, { recursive: true });
    mkdirSync(rootB, { recursive: true });
    writeFileSync(path.join(rootA, 'a.yaml'), 'a: 1\n');
    writeFileSync(path.join(rootB, 'b.yaml'), 'b: 1\n');
    const s = openStore(dbPath);
    const projA = await s.registerProject({ root: rootA, git_common_dir: path.join(tempDir, 'a.git'), project_id: 'proj-watch-a' });
    const projB = await s.registerProject({ root: rootB, git_common_dir: path.join(tempDir, 'b.git'), project_id: 'proj-watch-b' });
    const claimA = await createClaim(s, { kind: 'project', project_id: projA.project_id, key: null }, 'A claim uses a.yaml.');
    const claimB = await createClaim(s, { kind: 'project', project_id: projB.project_id, key: null }, 'B claim uses b.yaml.');
    const freshness = new FreshnessService({ store: s });
    await freshness.registerDependency({ claim: claimA, path: 'a.yaml', root: rootA });
    await freshness.registerDependency({ claim: claimB, path: 'b.yaml', root: rootB });
    const ctxA = { project_id: projA.project_id, checkout_id: projA.checkout_id, root: rootA, branch: null, head: null };
    const ctxB = { project_id: projB.project_id, checkout_id: projB.checkout_id, root: rootB, branch: null, head: null };
    const watcher = new PollWatcher({ intervalMs: 60_000, fingerprinter: freshness.getFingerprinter() });
    watcher.addRoot(rootA, () => { void freshness.reconcile(ctxA); }, ['a.yaml']);
    watcher.addRoot(rootB, () => { void freshness.reconcile(ctxB); }, ['b.yaml']);
    writeFileSync(path.join(rootB, 'b.yaml'), 'b: 2\n');
    await watcher.reconcileAll();
    // reconcileRoot awaits onChange, so B's eligibility flip is done.
    const bRows = s.db.prepare('SELECT eligible, reason FROM eligibility WHERE claim_id = ? AND eligible = 0').all(claimB.id) as { eligible: number; reason: string }[];
    expect(bRows.some((r) => r.reason === 'workspace_changed')).toBe(true);
    const aRows = s.db.prepare('SELECT eligible FROM eligibility WHERE claim_id = ? AND eligible = 0').all(claimA.id) as unknown[];
    expect(aRows).toHaveLength(0);
    watcher.stop();
  });
});
