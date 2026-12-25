import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  Claim, DecisionEndpoint, LlmEndpoint, LlmGenerateRequest, LlmGenerateResult, RouteQuestionResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { FreshnessService, WorkspaceFingerprinter } from '../../src/services/glimmer/freshness/index.js';
import { AskService } from '../../src/services/glimmer/ask/index.js';

const PROJECT = 'proj-stale';
const CONFIG = 'config.yaml';

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let workspace = '';
let checkoutId = '';
let counter = 0;

function setup(): { store: SqliteBrainStore; workspace: string; checkoutId: string } {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-stale-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  workspace = path.join(tempDir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  return { store, workspace, checkoutId: '' };
}

async function enrol(s: SqliteBrainStore): Promise<string> {
  const res = await s.registerProject({ root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: PROJECT });
  checkoutId = res.checkout_id;
  return checkoutId;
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

async function createClaim(s: SqliteBrainStore, scope: ScopeRef, statement: string): Promise<Claim> {
  counter += 1;
  const n = counter;
  await s.commitTransaction({
    idempotency_key: `stale-seed-${n}`,
    expected_revisions: [],
    ops: [{ kind: 'create', claim: { subject: `stale-svc-${n}`, predicate: 'uses', object: 'Postgres', statement, scope, trust_tier: 'solid', lifecycle: 'active' } }],
    actor: 'test',
  });
  const row = s.db
    .prepare('SELECT m.memory_id, m.current_version_id, m.current_revision, m.trust_tier, m.lifecycle_state, m.created_at, m.updated_at FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id WHERE v.statement = ?')
    .get(statement) as { memory_id: string; current_version_id: string; current_revision: number; trust_tier: Claim['trust_tier']; lifecycle_state: Claim['lifecycle']; created_at: string; updated_at: string };
  expect(row).toBeDefined();
  return {
    id: row.memory_id, version_id: row.current_version_id, revision: row.current_revision,
    subject: `stale-svc-${n}`, predicate: 'uses', object: 'Postgres', statement, scope,
    trust_tier: row.trust_tier, lifecycle: row.lifecycle_state, created_at: row.created_at, updated_at: row.updated_at,
  };
}

const checkoutScope = (): ScopeRef => ({ kind: 'checkout', project_id: PROJECT, key: checkoutId });
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };
const ctx = (overrides: Partial<{ branch: string | null; head: string | null }> = {}) => ({
  project_id: PROJECT, checkout_id: checkoutId, root: workspace, branch: overrides.branch ?? 'main', head: overrides.head ?? 'abc123',
});

function lifecycleOf(s: SqliteBrainStore, claimId: string): { memory: string; version: string } {
  const m = s.db.prepare('SELECT lifecycle_state FROM memories WHERE memory_id = ?').get(claimId) as { lifecycle_state: string } | undefined;
  const v = s.db.prepare('SELECT lifecycle_state FROM memory_versions WHERE version_id = (SELECT current_version_id FROM memories WHERE memory_id = ?)').get(claimId) as { lifecycle_state: string } | undefined;
  return { memory: m?.lifecycle_state ?? 'missing', version: v?.lifecycle_state ?? 'missing' };
}

function evidenceFor(s: SqliteBrainStore, claimId: string) {
  return s.db
    .prepare('SELECT kind, locator, digest, actor, version_id FROM evidence WHERE claim_id = ? ORDER BY evidence_id ASC')
    .all(claimId) as { kind: string; locator: string; digest: string | null; actor: string | null; version_id: string | null }[];
}

function versionCount(s: SqliteBrainStore, claimId: string): number {
  return (s.db.prepare('SELECT COUNT(*) AS n FROM memory_versions WHERE memory_id = ?').get(claimId) as { n: number }).n;
}

function invalidateTxnCount(s: SqliteBrainStore, claimId: string): number {
  return (s.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE idempotency_key LIKE ?").get(`freshness-invalidate:${claimId}:%`) as { n: number }).n;
}

function fingerprint(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

// --- Ask harness (mirrors tests/glimmer/ask-service.test.ts) --------------

class FakeDecision implements DecisionEndpoint {
  async classifyEvent(): Promise<never> { throw new Error('not used'); }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(req: { question: string }): Promise<RouteQuestionResult> {
    const q = req.question.toLowerCase();
    return { route: /\b(history|previously|used to|formerly)\b/.test(q) ? 'history' : 'current', confidence: 0.9, model: 'mock-decision', schema_revision: 1, latency_ms: 1 };
  }
}

class ScriptedLlm implements LlmEndpoint {
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const entries: { id: string; kind: string; lifecycle?: string; body: string }[] = [];
    for (const line of req.user.split('\n')) {
      const m = line.match(/- \[SOURCE id=(\S+) kind=(\S+)((?: (?:lifecycle|scope|locator)=\S+)*)\] ?(.*)/);
      if (m) entries.push({ id: m[1]!, kind: m[2]!, lifecycle: m[3]?.match(/lifecycle=(\S+)/)?.[1], body: m[4]! });
    }
    const parts: string[] = [];
    const current = entries.filter((e) => e.kind === 'claim' && e.lifecycle === 'active');
    const history = entries.filter((e) => e.kind === 'history' || (e.lifecycle && e.lifecycle !== 'active'));
    if (current.length) parts.push(`Selected: ${current.map((e) => e.body).join(' ')}`);
    if (history.length) parts.push(`Historical (${history.map((e) => e.lifecycle).join(',')}): ${history.map((e) => e.body).join(' ')}`);
    if (!parts.length) parts.push('Observed: no evidence.');
    return { text: JSON.stringify({ answer: parts.join(' '), used_source_ids: entries.map((e) => e.id), limitations: [] }), finish_reason: 'stop', latency_ms: 1 };
  }
}

function makeAsk(s: SqliteBrainStore, freshness: FreshnessService): AskService {
  return new AskService({
    store: s,
    llm: new ScriptedLlm(),
    decision: new FakeDecision(),
    freshness,
    resolveScope: () => ({ project_id: PROJECT, checkout_id: checkoutId, root: workspace, branch: 'main', head: 'abc123', workspaceRevision: 'rev-1' }),
    discoverFiles: () => [],
    deadlineMs: 50,
    config: { maxRounds: 2, maxToolCalls: 6, maxGraphHops: 2, pollIntervalMs: 10, deadlineMs: 50 },
    nowMs: () => Date.now(),
    sleepMs: (ms) => new Promise((r) => setTimeout(r, ms)),
  });
}

// --- T7 -------------------------------------------------------------------

describe('T7 stale checkout claim invalidation', () => {
  it('checkout implementation claim: file change invalidates lifecycle, keeps history, ask current excludes / history cites invalidated', async () => {
    const { store: s } = setup();
    await enrol(s);
    writeFileSync(path.join(workspace, CONFIG), 'database: postgres\n');
    const claim = await createClaim(s, checkoutScope(), 'Implementation uses Postgres via config.yaml.');
    const freshness = new FreshnessService({ store: s });
    await freshness.registerDependency({ claim, path: CONFIG, root: workspace });
    const oldFp = fingerprint('database: postgres\n');
    expect(new WorkspaceFingerprinter().fingerprintFile(workspace, CONFIG).fingerprint).toBe(oldFp);
    expect((await freshness.checkClaims([claim], ctx()))[0]).toMatchObject({ eligible: true, reason: 'fresh' });
    expect(lifecycleOf(s, claim.id)).toEqual({ memory: 'active', version: 'active' });

    writeFileSync(path.join(workspace, CONFIG), 'database: sqlite\n');
    const newFp = fingerprint('database: sqlite\n');
    const [outcome] = await freshness.checkClaims([claim], ctx());
    expect(outcome).toMatchObject({ eligible: false, reason: 'workspace_changed', path: CONFIG, previous_fingerprint: oldFp, new_fingerprint: newFp });

    // Lifecycle transitioned in both tables; history version retained.
    expect(lifecycleOf(s, claim.id)).toEqual({ memory: 'invalidated', version: 'invalidated' });
    expect((await s.getClaimVersion(claim.version_id))?.lifecycle).toBe('invalidated');
    expect(await s.getClaimCurrent(claim.subject, claim.predicate, checkoutScope())).toBeNull();
    expect(versionCount(s, claim.id)).toBe(1);

    // Exactly one freshness evidence row: file kind, path locator,
    // sha256(old->new) digest, commit actor — no file contents.
    const evidence = evidenceFor(s, claim.id);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ kind: 'file', locator: CONFIG, digest: fingerprint(`${oldFp}->${newFp}`), actor: 'freshness-reconciler', version_id: claim.version_id });

    const ask = makeAsk(s, freshness);
    // Questions carry a statement term (Postgres): retrieval is FTS/probe
    // based, and getClaimCurrent only returns active claims, so the
    // invalidated version is found via searchText in history mode.
    const current = await ask.ask({ question: 'Which Postgres does the implementation use?' });
    expect(current.sources.map((x) => x.id)).not.toContain(claim.id);
    const history = await ask.ask({ question: 'What did we previously use Postgres for?', mode: 'history' });
    expect(history.sources.find((x) => x.id === claim.id)?.kind).toBe('claim:invalidated');
    expect(history.answer.toLowerCase()).toContain('historical');
    expect(history.answer.toLowerCase()).toContain('invalidated');
  });

  it('reconcile invalidates a stale checkout claim', async () => {
    const { store: s } = setup();
    await enrol(s);
    writeFileSync(path.join(workspace, CONFIG), 'database: postgres\n');
    const claim = await createClaim(s, checkoutScope(), 'Implementation uses Postgres (reconcile).');
    const freshness = new FreshnessService({ store: s });
    await freshness.registerDependency({ claim, path: CONFIG, root: workspace });
    writeFileSync(path.join(workspace, CONFIG), 'database: sqlite\n');
    const outcomes = await freshness.reconcile(ctx());
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ claim_id: claim.id, eligible: false, reason: 'workspace_changed' });
    expect(lifecycleOf(s, claim.id)).toEqual({ memory: 'invalidated', version: 'invalidated' });
  });

  it('negative control: head/branch change with identical file fingerprints does not invalidate (rebase)', async () => {
    const { store: s } = setup();
    await enrol(s);
    writeFileSync(path.join(workspace, CONFIG), 'database: postgres\n');
    const claim = await createClaim(s, checkoutScope(), 'Implementation uses Postgres (rebase).');
    const freshness = new FreshnessService({ store: s });
    await freshness.registerDependency({ claim, path: CONFIG, root: workspace });
    // Rebase: new head + branch, file rewritten with byte-identical content.
    writeFileSync(path.join(workspace, CONFIG), 'database: postgres\n');
    const [outcome] = await freshness.checkClaims([claim], ctx({ branch: 'feature/rebase', head: 'deadbeef' }));
    expect(outcome).toMatchObject({ eligible: true, reason: 'fresh' });
    expect(lifecycleOf(s, claim.id)).toEqual({ memory: 'active', version: 'active' });
    expect(evidenceFor(s, claim.id)).toHaveLength(0);
  });

  it('project decision claim with a dependency change stays active (eligibility only)', async () => {
    const { store: s } = setup();
    await enrol(s);
    writeFileSync(path.join(workspace, CONFIG), 'database: postgres\n');
    const claim = await createClaim(s, projectScope, 'Decision: the project uses Postgres.');
    const freshness = new FreshnessService({ store: s });
    await freshness.registerDependency({ claim, path: CONFIG, root: workspace });
    writeFileSync(path.join(workspace, CONFIG), 'database: sqlite\n');
    const [outcome] = await freshness.checkClaims([claim], ctx());
    expect(outcome).toMatchObject({ eligible: false, reason: 'workspace_changed' });
    expect(lifecycleOf(s, claim.id)).toEqual({ memory: 'active', version: 'active' });
    expect(evidenceFor(s, claim.id)).toHaveLength(0);
  });

  it('idempotent recheck: no duplicate versions/evidence; a second, newer mismatch is lifecycle-skipped', async () => {
    const { store: s } = setup();
    await enrol(s);
    writeFileSync(path.join(workspace, CONFIG), 'database: postgres\n');
    const claim = await createClaim(s, checkoutScope(), 'Implementation uses Postgres (idempotent).');
    const freshness = new FreshnessService({ store: s });
    await freshness.registerDependency({ claim, path: CONFIG, root: workspace });
    writeFileSync(path.join(workspace, CONFIG), 'database: sqlite\n');
    await freshness.checkClaims([claim], ctx());
    expect(lifecycleOf(s, claim.id).memory).toBe('invalidated');
    // Same fingerprint again: replay-safe no-op for lifecycle.
    await freshness.checkClaims([claim], ctx());
    expect(versionCount(s, claim.id)).toBe(1);
    expect(evidenceFor(s, claim.id)).toHaveLength(1);
    expect(invalidateTxnCount(s, claim.id)).toBe(1);
    // A newer fingerprint is a different idempotency key, but the
    // already-invalidated lifecycle check skips the commit entirely.
    writeFileSync(path.join(workspace, CONFIG), 'database: mysql\n');
    const [outcome] = await freshness.checkClaims([claim], ctx());
    expect(outcome).toMatchObject({ eligible: false, reason: 'workspace_changed' });
    expect(lifecycleOf(s, claim.id).memory).toBe('invalidated');
    expect(versionCount(s, claim.id)).toBe(1);
    expect(evidenceFor(s, claim.id)).toHaveLength(1);
    expect(invalidateTxnCount(s, claim.id)).toBe(1);
  });

  it('deleted file invalidates with a deleted digest', async () => {
    const { store: s } = setup();
    await enrol(s);
    writeFileSync(path.join(workspace, CONFIG), 'database: postgres\n');
    const claim = await createClaim(s, checkoutScope(), 'Implementation uses Postgres (deleted).');
    const freshness = new FreshnessService({ store: s });
    await freshness.registerDependency({ claim, path: CONFIG, root: workspace });
    const oldFp = fingerprint('database: postgres\n');
    rmSync(path.join(workspace, CONFIG));
    const [outcome] = await freshness.checkClaims([claim], ctx());
    expect(outcome).toMatchObject({ eligible: false, reason: 'file_deleted', path: CONFIG, previous_fingerprint: oldFp });
    expect(lifecycleOf(s, claim.id)).toEqual({ memory: 'invalidated', version: 'invalidated' });
    const evidence = evidenceFor(s, claim.id);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ kind: 'file', locator: CONFIG, digest: fingerprint(`${oldFp}->deleted`), actor: 'freshness-reconciler' });
  });

  it('no registered fingerprint baseline does not invalidate', async () => {
    const { store: s } = setup();
    await enrol(s);
    // File missing at registration -> fingerprint null.
    const claim = await createClaim(s, checkoutScope(), 'Implementation uses Postgres (no baseline).');
    const freshness = new FreshnessService({ store: s });
    const entry = await freshness.registerDependency({ claim, path: CONFIG, root: workspace });
    expect(entry.fingerprint).toBeNull();
    writeFileSync(path.join(workspace, CONFIG), 'database: postgres\n');
    const [outcome] = await freshness.checkClaims([claim], ctx());
    expect(outcome).toMatchObject({ eligible: false, reason: 'workspace_changed' });
    expect(lifecycleOf(s, claim.id)).toEqual({ memory: 'active', version: 'active' });
    expect(evidenceFor(s, claim.id)).toHaveLength(0);
  });

  it('already-superseded claims are lifecycle-skipped (eligibility only)', async () => {
    const { store: s } = setup();
    await enrol(s);
    writeFileSync(path.join(workspace, CONFIG), 'database: postgres\n');
    const oldClaim = await createClaim(s, checkoutScope(), 'Implementation uses Postgres (old).');
    const newClaim = await createClaim(s, checkoutScope(), 'Implementation uses SQLite (new).');
    const oldVersion = await s.getClaimVersion(oldClaim.id);
    await s.commitTransaction({
      idempotency_key: 'stale-supersede-1',
      expected_revisions: oldVersion ? [{ memory_id: oldClaim.id, revision: oldVersion.revision }] : [],
      ops: [{ kind: 'supersede', claim_id: oldClaim.id, superseded_by_claim_id: newClaim.id }],
      actor: 'test',
    });
    expect(lifecycleOf(s, oldClaim.id).memory).toBe('superseded');
    const freshness = new FreshnessService({ store: s });
    await freshness.registerDependency({ claim: oldClaim, path: CONFIG, root: workspace });
    writeFileSync(path.join(workspace, CONFIG), 'database: sqlite\n');
    const [outcome] = await freshness.checkClaims([oldClaim], ctx());
    expect(outcome).toMatchObject({ eligible: false, reason: 'workspace_changed' });
    expect(lifecycleOf(s, oldClaim.id)).toEqual({ memory: 'superseded', version: 'superseded' });
    expect(evidenceFor(s, oldClaim.id)).toHaveLength(0);
  });
});
