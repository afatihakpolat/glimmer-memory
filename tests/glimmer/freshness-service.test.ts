import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ScopeRef } from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { FreshnessService, PollWatcher, WorkspaceFingerprinter } from '../../src/services/glimmer/freshness/index.js';

const PROJECT = 'proj-fresh';
let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;

function setup(): { store: SqliteBrainStore; workspace: string } {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-fresh-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  const workspace = path.join(tempDir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  return { store, workspace };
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

let claimCounter = 0;

async function createClaim(s: SqliteBrainStore, statement: string) {
  // Deterministic identification: every seeded claim gets a UNIQUE subject
  // and is rediscovered by its unique statement via searchText, never by
  // getClaimCurrent(subject, predicate, scope) — that lookup is ambiguous
  // when several claims share a subject/predicate and land in the same
  // millisecond (updated_at + revision tie-breaks collide).
  claimCounter += 1;
  const n = claimCounter;
  const subject = `database-${n}`;
  const scope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };
  await s.commitTransaction({
    idempotency_key: `freshness-seed-${n}`,
    expected_revisions: [],
    ops: [{
      kind: 'create',
      claim: { subject, predicate: 'uses', object: 'Postgres', statement, scope, trust_tier: 'solid', lifecycle: 'active' },
    }],
    actor: 'test',
  });
  // Search by distinctive statement terms; exactly one hit may carry this
  // unique statement.
  const terms = statement.toLowerCase().split(/[^a-z0-9_-]+/).filter((t) => t.length > 3);
  let version: Awaited<ReturnType<SqliteBrainStore['getClaimVersion']>> = null;
  for (const term of terms) {
    const hits = await s.searchText(term, scope, 20);
    const hit = hits.find((h) => h.statement === statement);
    if (hit) {
      version = await s.getClaimVersion(hit.version_id);
      break;
    }
  }
  expect(version).not.toBeNull();
  expect(version!.statement).toBe(statement);
  expect(version!.subject).toBe(subject);
  expect(version!.predicate).toBe('uses');
  expect(version!.object).toBe('Postgres');
  return {
    id: version!.claim_id,
    version_id: version!.id,
    revision: version!.revision,
    subject: version!.subject,
    predicate: version!.predicate,
    object: version!.object,
    statement: version!.statement,
    scope: version!.scope,
    trust_tier: version!.trust_tier,
    lifecycle: version!.lifecycle,
    created_at: version!.created_at,
    updated_at: version!.created_at,
  };
}

async function eligibilityFor(s: SqliteBrainStore, claimId: string, scope: ScopeRef, revision: string) {
  return (s as SqliteBrainStore).getEligibility(claimId, scope, revision);
}

describe('WorkspaceFingerprinter', () => {
  it('fingerprints content, detects changes, skips binary and outside-root paths', () => {
    const { workspace } = setup();
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    writeFileSync(path.join(workspace, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
    const fp = new WorkspaceFingerprinter();
    const first = fp.fingerprintFile(workspace, 'config.yaml');
    expect(first.status).toBe('ok');
    expect(first.fingerprint).toHaveLength(64);
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    expect(fp.fingerprintFile(workspace, 'config.yaml').fingerprint).not.toBe(first.fingerprint);
    expect(fp.fingerprintFile(workspace, 'bin.dat').status).toBe('binary');
    expect(fp.fingerprintFile(workspace, 'missing.txt').status).toBe('missing');
    expect(fp.fingerprintFile(workspace, '../outside.txt').status).toBe('outside_root');
  });

  it('workspace snapshot is stable when nothing changes and moves when a file changes', () => {
    const { workspace } = setup();
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    const fp = new WorkspaceFingerprinter();
    const a = fp.fingerprintWorkspace(workspace, ['config.yaml']);
    const b = fp.fingerprintWorkspace(workspace, ['config.yaml']);
    expect(a.workspaceRevision).toBe(b.workspaceRevision);
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    expect(fp.fingerprintWorkspace(workspace, ['config.yaml']).workspaceRevision).not.toBe(a.workspaceRevision);
  });
});

describe('FreshnessService.checkClaims', () => {
  it('matching fingerprint renews eligibility; changed file flips only the dependent claim', async () => {
    const { store: s, workspace } = setup();
    await s.registerProject({ root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: PROJECT });
    const dependent = await createClaim(s, 'Implementation uses Postgres (config-backed).');
    const unrelated = await createClaim(s, 'Unrelated claim with no dependency.');
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    const freshness = new FreshnessService({ store: s });
    freshness.registerDependency({ claim: dependent, path: 'config.yaml', root: workspace });
    const ctx = { project_id: PROJECT, checkout_id: 'co-1', root: workspace, branch: null, head: null };

    const matched = await freshness.checkClaims([dependent, unrelated], ctx);
    expect(matched.find((o) => o.claim_id === dependent.id)).toMatchObject({ eligible: true, reason: 'fresh' });
    expect(matched.find((o) => o.claim_id === unrelated.id)).toMatchObject({ eligible: true, reason: 'no_registered_dependencies' });

    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    const changed = await freshness.checkClaims([dependent, unrelated], ctx);
    const depOutcome = changed.find((o) => o.claim_id === dependent.id)!;
    expect(depOutcome.eligible).toBe(false);
    expect(depOutcome.reason).toBe('workspace_changed');
    expect(depOutcome.path).toBe('config.yaml');
    // Persisted via setEligibility at the new revision, and only for the dependent.
    const persisted = await eligibilityFor(s, dependent.id, dependent.scope, depOutcome.checked_revision);
    expect(persisted?.eligible).toBe(false);
    expect(persisted?.reason).toBe('workspace_changed');
    // History is retained: the claim still resolves as a version, lifecycle untouched.
    const version = await s.getClaimVersion(dependent.version_id);
    expect(version?.lifecycle).toBe('active');
  });

  it('deleted dependency marks the claim file_deleted and ineligible', async () => {
    const { store: s, workspace } = setup();
    await s.registerProject({ root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: PROJECT });
    const claim = await createClaim(s, 'Implementation uses Postgres.');
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    const freshness = new FreshnessService({ store: s });
    freshness.registerDependency({ claim, path: 'config.yaml', root: workspace });
    rmSync(path.join(workspace, 'config.yaml'));
    const [outcome] = await freshness.checkClaims([claim], { project_id: PROJECT, checkout_id: 'co-1', root: workspace, branch: null, head: null });
    expect(outcome).toMatchObject({ eligible: false, reason: 'file_deleted' });
  });

  it('reconcile flips only dependency-matched claims', async () => {
    const { store: s, workspace } = setup();
    await s.registerProject({ root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: PROJECT });
    const dependent = await createClaim(s, 'Implementation uses Postgres.');
    const unrelated = await createClaim(s, 'Something else entirely.');
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    const freshness = new FreshnessService({ store: s });
    freshness.registerDependency({ claim: dependent, path: 'config.yaml', root: workspace });
    const ctx = { project_id: PROJECT, checkout_id: 'co-1', root: workspace, branch: null, head: null };
    await freshness.reconcile(ctx);
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    const outcomes = await freshness.reconcile(ctx);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ claim_id: dependent.id, eligible: false, reason: 'workspace_changed' });
    expect(outcomes.some((o) => o.claim_id === unrelated.id)).toBe(false);
  });
});

describe('PollWatcher', () => {
  it('(h) reconcile detects a dirty file change and fires only on change', async () => {
    const { workspace } = setup();
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    const seen: string[][] = [];
    const watcher = new PollWatcher({
      intervalMs: 50,
      fingerprinter: new WorkspaceFingerprinter(),
    });
    watcher.setRegisteredPaths(['config.yaml']);
    const first = await watcher.reconcile(workspace);
    expect(first.changed).toBe(false);
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    const second = await watcher.reconcile(workspace);
    expect(second.changed).toBe(true);
    expect(second.changedPaths).toContain('config.yaml');
    const third = await watcher.reconcile(workspace);
    expect(third.changed).toBe(false);
    expect(seen).toHaveLength(0); // no callback registered
    watcher.stop();
  });

  it('start() establishes a baseline without firing, then polls and fires on change', async () => {
    const { workspace } = setup();
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    const calls: [string, string[]][] = [];
    const watcher = new PollWatcher({ intervalMs: 20 });
    watcher.setRegisteredPaths(['config.yaml']);
    watcher.start(workspace, (root, changedPaths) => { calls.push([root, changedPaths]); });
    expect(calls).toHaveLength(0);
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    // Poll at 20 ms; wait briefly for the tick.
    const deadline = Date.now() + 2_000;
    while (calls.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    watcher.stop();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]![0]).toBe(workspace);
    expect(calls[0]![1]).toContain('config.yaml');
    expect(readFileSync(path.join(workspace, 'config.yaml'), 'utf8')).toContain('sqlite');
  });
});
