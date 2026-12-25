import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  BrainStore, DecisionEndpoint, LlmEndpoint, LlmGenerateRequest, LlmGenerateResult, RouteQuestionResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { AskService } from '../../src/services/glimmer/ask/index.js';
import { FreshnessService } from '../../src/services/glimmer/freshness/index.js';

const PROJECT = 'proj-ask';
const OTHER = 'proj-other';
const projectScope = (id: string): ScopeRef => ({ kind: 'project', project_id: id, key: null });
const globalScope: ScopeRef = { kind: 'global', project_id: null, key: null };

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let workspace: string;
let keyCounter = 0;

function nextKey(prefix = 'seed'): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}`;
}

async function fresh(): Promise<{ store: SqliteBrainStore; workspace: string; checkoutId: string }> {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-ask-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  workspace = path.join(tempDir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const res = await store.registerProject({ root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: PROJECT });
  return { store, workspace, checkoutId: res.checkout_id };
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

async function createClaim(s: BrainStore, input: { subject: string; predicate: string; object: string; statement: string; scope: ScopeRef; trust_tier?: string }) {
  await s.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [],
    ops: [{ kind: 'create', claim: { ...input, trust_tier: (input.trust_tier as never) ?? 'solid', lifecycle: 'active' } }],
    actor: 'test',
  });
  // getClaimCurrent tie-breaks ambiguously between same subject/predicate
  // claims, so resolve the just-created claim by its unique statement.
  const hits = await s.searchText(input.object, input.scope, 20);
  const hit = hits.find((h) => h.statement === input.statement);
  expect(hit).toBeDefined();
  const version = await s.getClaimVersion(hit!.version_id);
  expect(version).not.toBeNull();
  return {
    id: version!.claim_id, version_id: version!.id, revision: version!.revision,
    subject: version!.subject, predicate: version!.predicate, object: version!.object,
    statement: version!.statement, scope: version!.scope, trust_tier: version!.trust_tier,
    lifecycle: version!.lifecycle, created_at: version!.created_at, updated_at: version!.created_at,
  };
}

async function supersede(s: BrainStore, oldId: string, newId: string) {
  const old = await s.getClaimVersion(oldId);
  await s.commitTransaction({
    idempotency_key: nextKey('supersede'), expected_revisions: old ? [{ memory_id: oldId, revision: old.revision }] : [],
    ops: [{ kind: 'supersede', claim_id: oldId, superseded_by_claim_id: newId }],
    actor: 'test',
  });
}

class FakeDecision implements DecisionEndpoint {
  async classifyEvent(): Promise<never> { throw new Error('not used'); }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(req: { question: string }): Promise<RouteQuestionResult> {
    const q = req.question.toLowerCase();
    const route = /\b(move|history|previously|used to|away from|formerly|what changed)\b/.test(q) ? 'history' : 'current';
    return { route, confidence: 0.9, model: 'mock-decision', schema_revision: 1, latency_ms: 1 };
  }
}

class ThrowingDecision implements DecisionEndpoint {
  async classifyEvent(): Promise<never> { throw new Error('down'); }
  async classifyRelation(): Promise<never> { throw new Error('down'); }
  async routeQuestion(): Promise<never> { throw new Error('decision endpoint down'); }
}

/** Scripted researcher: cites exactly the ids in the prompt, distinguishes kinds. */
class ScriptedLlm implements LlmEndpoint {
  calls: LlmGenerateRequest[] = [];
  constructor(private readonly handler?: (req: LlmGenerateRequest) => string) {}
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    this.calls.push(req);
    const text = this.handler ? this.handler(req) : researcherAnswer(req.user);
    return { text, finish_reason: 'stop', latency_ms: 1 };
  }
}

function researcherAnswer(user: string): string {
  const entries: { id: string; kind: string; lifecycle?: string; body: string }[] = [];
  for (const line of user.split('\n')) {
    const m = line.match(/- \[SOURCE id=(\S+) kind=(\S+)((?: (?:lifecycle|scope|locator)=\S+)*)\] ?(.*)/);
    if (m) {
      const lifecycle = m[3]?.match(/lifecycle=(\S+)/)?.[1];
      entries.push({ id: m[1]!, kind: m[2]!, lifecycle, body: m[4]! });
    }
  }
  const live = entries.filter((e) => e.kind === 'live_file');
  const history = entries.filter((e) => e.kind === 'history' || (e.lifecycle && e.lifecycle !== 'active'));
  const current = entries.filter((e) => e.kind === 'claim' && (!e.lifecycle || e.lifecycle === 'active'));
  const parts: string[] = [];
  if (current.length) parts.push(`Selected (decision): ${current.map((e) => e.body).join(' ')}`);
  if (live.length) parts.push(`Configured (live file): ${live.map((e) => e.body).join(' ')}`);
  if (history.length) parts.push(`Historical (superseded): ${history.map((e) => e.body).join(' ')}`);
  if (parts.length === 0) parts.push('Observed: no evidence.');
  return JSON.stringify({ answer: parts.join(' '), used_source_ids: entries.map((e) => e.id), limitations: [] });
}

function makeService(deps: {
  s: BrainStore; llm: LlmEndpoint; decision?: DecisionEndpoint; freshness?: FreshnessService;
  discoverFiles?: (q: string, root: string) => string[] | Promise<string[]>;
  captureWatermark?: () => { pending: number };
  deadlineMs?: number;
}) {
  const freshness = deps.freshness ?? new FreshnessService({ store: deps.s });
  return new AskService({
    store: deps.s,
    llm: deps.llm,
    decision: deps.decision ?? new FakeDecision(),
    freshness,
    resolveScope: () => ({
      project_id: PROJECT, checkout_id: 'co-ask', root: workspace, branch: 'main', head: 'abc123', workspaceRevision: 'rev-1',
    }),
    discoverFiles: deps.discoverFiles,
    captureWatermark: deps.captureWatermark,
    deadlineMs: deps.deadlineMs ?? 50,
    config: { maxRounds: 2, maxToolCalls: 6, maxGraphHops: 2, pollIntervalMs: 10, deadlineMs: 50 },
    nowMs: () => Date.now(),
    sleepMs: (ms) => new Promise((r) => setTimeout(r, ms)),
  });
}

async function seedDatabaseDecision(s: BrainStore) {
  const postgres = await createClaim(s, { subject: 'database', predicate: 'uses', object: 'Postgres', statement: 'We use Postgres for the brain store.', scope: projectScope(PROJECT) });
  const sqlite = await createClaim(s, { subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'We use SQLite (WAL) for the brain store.', scope: projectScope(PROJECT) });
  await supersede(s, postgres.id, sqlite.id);
  return { postgres, sqlite };
}

describe('AskService', () => {
  it('(a) answered citing live config (configured) + current decision (selected) + supersede history', async () => {
    const { store: s } = await fresh();
    const { postgres, sqlite } = await seedDatabaseDecision(s);
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\nname: glimmer\n');
    const freshness = new FreshnessService({ store: s });
    // Fingerprint registered against the current (postgres) config content.
    freshness.registerDependency({ claim: sqlite, path: 'config.yaml', root: workspace });
    const llm = new ScriptedLlm();
    const service = makeService({ s, llm, freshness, discoverFiles: () => ['config.yaml'] });
    const res = await service.ask({ question: 'Which database are we using and why?' });
    expect(res.status).toBe('answered');
    expect(res.answer.toLowerCase()).toContain('sqlite');
    expect(res.answer.toLowerCase()).toContain('postgres');
    expect(res.answer.toLowerCase()).toContain('configured');
    expect(res.answer.toLowerCase()).toContain('selected');
    const ids = res.sources.map((x) => x.id);
    expect(ids).toContain(sqlite.id);
    expect(ids.some((id) => id.startsWith('live:config.yaml'))).toBe(true);
    // Superseded decision is not cited as current.
    expect(ids).not.toContain(postgres.id);
    expect(llm.calls[0]?.role).toBe('researcher');
    // Amendment 8: synthesis sends no `maxTokens`; the ~500-token ask
    // budget reaches the model only as prompt shaping.
    expect(llm.calls[0]).not.toHaveProperty('maxTokens');
    expect(llm.calls[0]?.system).toContain('~500 tokens');
  });

  it('(b) modified config flips the implementation claim ineligible and the ask reflects the new live value', async () => {
    const { store: s } = await fresh();
    const impl = await createClaim(s, { subject: 'database', predicate: 'uses', object: 'Postgres', statement: 'Implementation uses Postgres via config.yaml.', scope: projectScope(PROJECT) });
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    const freshness = new FreshnessService({ store: s });
    freshness.registerDependency({ claim: impl, path: 'config.yaml', root: workspace });
    const service = makeService({ s, llm: new ScriptedLlm(), freshness, discoverFiles: () => ['config.yaml'] });
    // Baseline ask: live fact matches the claim.
    const before = await service.ask({ question: 'Which database are we using?' });
    expect(before.answer).toContain('postgres');

    writeFileSync(path.join(workspace, 'config.yaml'), 'database: sqlite\n');
    const after = await service.ask({ question: 'Which database are we using?' });
    // The old implementation claim must no longer be cited as current.
    expect(after.sources.map((x) => x.id)).not.toContain(impl.id);
    expect(after.limitations).toContain('stale_evidence_excluded');
    // Live dive reflects the NEW value, never the stale one as configured.
    expect(after.answer).toContain('sqlite');
    const liveSource = after.sources.find((x) => x.id.startsWith('live:config.yaml'));
    expect(liveSource).toBeDefined();
    // Eligibility persisted for the dependency-matched claim.
    const rows = (s as SqliteBrainStore).db
      .prepare('SELECT eligible, reason FROM eligibility WHERE claim_id = ? ORDER BY checked_at DESC LIMIT 1')
      .all(impl.id) as { eligible: number; reason: string }[];
    expect(rows[0]).toMatchObject({ eligible: 0, reason: 'workspace_changed' });
  });

  it('(c) deleted config -> unknown/partial with limitation, no unsupported claim', async () => {
    const { store: s } = await fresh();
    const impl = await createClaim(s, { subject: 'database', predicate: 'uses', object: 'Postgres', statement: 'Implementation uses Postgres via config.yaml.', scope: projectScope(PROJECT) });
    writeFileSync(path.join(workspace, 'config.yaml'), 'database: postgres\n');
    const freshness = new FreshnessService({ store: s });
    freshness.registerDependency({ claim: impl, path: 'config.yaml', root: workspace });
    const service = makeService({ s, llm: new ScriptedLlm(), freshness, discoverFiles: () => [] });
    rmSync(path.join(workspace, 'config.yaml'));
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(['unknown', 'partial']).toContain(res.status);
    expect(res.sources.map((x) => x.id)).not.toContain(impl.id);
    expect(res.limitations.length).toBeGreaterThan(0);
    expect(res.answer.toLowerCase()).not.toContain('postgres');
  });

  it('(d) history question cites both decisions and the supersede chain', async () => {
    const { store: s } = await fresh();
    const { postgres, sqlite } = await seedDatabaseDecision(s);
    const service = makeService({ s, llm: new ScriptedLlm(), discoverFiles: () => [] });
    const res = await service.ask({ question: 'Why did we move away from Postgres?', mode: 'history' });
    expect(res.status).toBe('answered');
    const ids = res.sources.map((x) => x.id);
    expect(ids).toContain(postgres.id);
    expect(ids).toContain(sqlite.id);
    expect(res.answer.toLowerCase()).toContain('historical');
    expect(res.answer.toLowerCase()).toContain('superseded');
  });

  it('(e) global claim is cited as global and the project claim overrides the same predicate', async () => {
    const { store: s } = await fresh();
    const globalClaim = await createClaim(s, { subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'On this machine the default database is SQLite.', scope: globalScope });
    const projectClaim = await createClaim(s, { subject: 'database', predicate: 'uses', object: 'PostgreSQL', statement: 'This project uses PostgreSQL.', scope: projectScope(PROJECT) });
    const service = makeService({ s, llm: new ScriptedLlm(), discoverFiles: () => [] });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(res.status).toBe('answered');
    expect(res.answer).toContain('PostgreSQL');
    expect(res.sources.some((x) => x.id === projectClaim.id)).toBe(true);
    // The overridden global claim is not presented as the current answer.
    expect(res.sources.some((x) => x.id === globalClaim.id)).toBe(false);
    expect(res.status).not.toBe('conflict');
  });

  it('(f) pending watermark -> partial with pending_correction, old decision not presented as settled', async () => {
    const { store: s } = await fresh();
    await createClaim(s, { subject: 'database', predicate: 'uses', object: 'Postgres', statement: 'We use Postgres.', scope: projectScope(PROJECT) });
    const llm = new ScriptedLlm();
    const service = makeService({ s, llm, captureWatermark: () => ({ pending: 2 }) });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(res.status).toBe('partial');
    expect(res.limitations).toContain('pending_correction');
    expect(res.sources).toHaveLength(0);
    expect(res.answer.toLowerCase()).not.toContain('postgres');
    expect(llm.calls).toHaveLength(0);
  });

  it('(g) other-project claims are never leaked into an ask', async () => {
    const { store: s } = await fresh();
    await s.registerProject({ root: path.join(tempDir!, 'other'), git_common_dir: path.join(tempDir!, 'other', '.git'), project_id: OTHER });
    await createClaim(s, { subject: 'database', predicate: 'uses', object: 'MySQL', statement: 'The other project uses MySQL.', scope: projectScope(OTHER) });
    const service = makeService({ s, llm: new ScriptedLlm(), discoverFiles: () => [] });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(res.answer).not.toContain('MySQL');
    expect(res.sources).toHaveLength(0);
    expect(res.status).toBe('unknown');
  });

  it('decision endpoint down falls back to keyword routing with route_fallback', async () => {
    const { store: s } = await fresh();
    await createClaim(s, { subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'We use SQLite.', scope: projectScope(PROJECT) });
    const service = makeService({ s, llm: new ScriptedLlm(), decision: new ThrowingDecision(), discoverFiles: () => [] });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(res.limitations).toContain('route_fallback');
    expect(res.status).toBe('answered');
  });

  it('invalid LLM synthesis falls back to a deterministic template with synthesis_fallback', async () => {
    const { store: s } = await fresh();
    const claim = await createClaim(s, { subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'We use SQLite for the brain store.', scope: projectScope(PROJECT) });
    const llm = new ScriptedLlm(() => 'not json at all');
    const service = makeService({ s, llm, discoverFiles: () => [] });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(res.status).toBe('partial');
    expect(res.limitations).toContain('synthesis_fallback');
    expect(res.answer).toContain('SQLite');
    expect(res.sources.some((x) => x.id === claim.id)).toBe(true);
  });

  it('conflicting eligible claims with the same subject/predicate are a conflict, not a pick', async () => {
    const { store: s } = await fresh();
    // Two distinct claims at the same scope level disagreeing.
    await s.commitTransaction({
      idempotency_key: nextKey('c1'), expected_revisions: [],
      ops: [{ kind: 'create', claim: { subject: 'cache', predicate: 'backend', object: 'redis', statement: 'Cache backend is Redis.', scope: projectScope(PROJECT), trust_tier: 'solid', lifecycle: 'active' } }],
      actor: 'test',
    });
    await s.commitTransaction({
      idempotency_key: nextKey('c2'), expected_revisions: [],
      ops: [{ kind: 'create', claim: { subject: 'cache', predicate: 'backend', object: 'memcached', statement: 'Cache backend is memcached.', scope: projectScope(PROJECT), trust_tier: 'solid', lifecycle: 'active' } }],
      actor: 'test',
    });
    const service = makeService({ s, llm: new ScriptedLlm(), discoverFiles: () => [] });
    const res = await service.ask({ question: 'What cache backend do we use?' });
    expect(res.status).toBe('conflict');
    expect(res.answer).toContain('redis');
    expect(res.answer).toContain('memcached');
  });
});
