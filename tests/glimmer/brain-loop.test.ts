import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  BrainStore, DecisionEndpoint, DecisionRequest, DecisionResult, EnvelopeEvent,
  LlmEndpoint, LlmGenerateRequest, LlmGenerateResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import type { FlushBatch } from '../../src/services/glimmer/capture/types.js';
import { BrainLoop } from '../../src/services/glimmer/brain/index.js';
import { isExplicitCorrection } from '../../src/services/glimmer/brain/correction.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';

const PROJECT = 'proj-brain-test';
const CHECKOUT = 'checkout-brain-test';
let registeredCheckout = CHECKOUT; // set from registerProject (D3 primary)
const SESSION = 'session-brain-test';
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;

async function freshStore(): Promise<SqliteBrainStore> {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-brain-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  // Project-scope claims FK-reference the projects registry; capture
  // registers projects before flushing, so tests do the same.
  const res = await store.registerProject({
    root: path.join(tempDir, 'project'),
    git_common_dir: path.join(tempDir, 'project', '.git'),
    project_id: PROJECT,
  });
  expect(res.project_id).toBe(PROJECT);
  registeredCheckout = res.checkout_id;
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

let eventCounter = 0;
function makeEvent(overrides: Partial<EnvelopeEvent> = {}): EnvelopeEvent {
  eventCounter += 1;
  return {
    schema: 1,
    event_id: `evt-${eventCounter}`,
    project_id: PROJECT,
    checkout_id: registeredCheckout,
    head: 'abc123',
    workspace_revision: 1,
    session_id: SESSION,
    sequence: eventCounter,
    agent: 'opencode',
    actor: 'user',
    kind: 'user_message',
    observed_at: '2026-12-25T08:00:00.000Z',
    content: 'hello',
    ...overrides,
  };
}

function batchOf(events: EnvelopeEvent[]): FlushBatch {
  return {
    project_id: PROJECT, checkout_id: CHECKOUT, session_id: SESSION,
    events, reason: 'manual', flushed_at: '2026-12-25T08:01:00.000Z',
  };
}

function decisionResult(action: DecisionResult['action']): DecisionResult {
  return { action, functions: [], scores: {}, model: 'mock-decision', schema_revision: 1, latency_ms: 1 };
}

class FakeDecision implements DecisionEndpoint {
  calls = 0;
  constructor(private readonly handler: (req: DecisionRequest) => DecisionResult | Promise<DecisionResult>) {}
  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> {
    this.calls++;
    return this.handler(req);
  }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(): Promise<never> { throw new Error('not used'); }
}

class FakeLlm implements LlmEndpoint {
  calls: LlmGenerateRequest[] = [];
  constructor(private readonly handler: (req: LlmGenerateRequest) => string | Promise<string>) {}
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    this.calls.push(req);
    return { text: await this.handler(req), finish_reason: 'stop', latency_ms: 1 };
  }
}

function writerJson(claims: unknown[]): string {
  return JSON.stringify({ claims });
}

function verifierJson(verdicts: unknown[]): string {
  return JSON.stringify({ verdicts });
}

function memoryCount(s: BrainStore): number {
  const db = (s as SqliteBrainStore).db;
  return (db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n;
}

function reinforcementCount(s: BrainStore, claimId: string): number {
  const db = (s as SqliteBrainStore).db;
  return (db.prepare('SELECT reinforcement_count AS n FROM memories WHERE memory_id = ?').get(claimId) as { n: number }).n;
}

function lifecycleOf(s: BrainStore, claimId: string): string {
  const db = (s as SqliteBrainStore).db;
  return (db.prepare('SELECT lifecycle_state AS state FROM memories WHERE memory_id = ?').get(claimId) as { state: string }).state;
}

describe('BrainLoop', () => {
  it('(a) user correction no-tool event: decision claim solid + old superseded', async () => {
    const s = await freshStore();
    await s.commitTransaction({
      idempotency_key: 'seed-old',
      expected_revisions: [],
      ops: [{
        kind: 'create',
        claim: {
          subject: 'database', predicate: 'uses', object: 'Postgres',
          statement: 'We use Postgres for the brain store.', scope: projectScope,
          trust_tier: 'solid', lifecycle: 'active',
        },
      }],
      actor: 'seed',
    });
    const old = await s.getClaimCurrent('database', 'uses', projectScope);
    expect(old).not.toBeNull();

    const event = makeEvent({
      actor: 'user', kind: 'correction',
      content: 'Correction: use SQLite instead of Postgres for the brain store.',
    });
    // Classifier says IGNORE — the deterministic correction override must win.
    const decision = new FakeDecision(() => decisionResult('IGNORE'));
    const llm = new FakeLlm((req) => {
      if (req.role === 'writer') {
        return writerJson([{
          type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite',
          statement: 'We use SQLite for the brain store.', scope_kind: 'project',
          evidence_event_ids: [event.event_id], relation_hint: 'supersedes',
          supersedes_claim_id: old!.id,
        }]);
      }
      return verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User explicitly corrected to SQLite.' }]);
    });
    const loop = new BrainLoop({ store: s, decision, llm, config: { verifierMode: 'full' } });
    const outcome = await loop.processFlushBatch(batchOf([event]));

    // Amendment 8: writer/verifier generate calls carry no token budget.
    expect(llm.calls.length).toBeGreaterThan(0);
    for (const call of llm.calls) expect(call).not.toHaveProperty('maxTokens');
    expect(outcome.committed).toBe(1);
    expect(outcome.conflicts).toBe(0);
    const current = await s.getClaimCurrent('database', 'uses', projectScope);
    expect(current?.object).toBe('SQLite');
    expect(current?.trust_tier).toBe('solid');
    expect(lifecycleOf(s, old!.id)).toBe('superseded');
    const traversed = await s.traverse([current!.id], 1);
    expect(traversed.relationships.some((r) => r.relation === 'SUPERSEDES')).toBe(true);
  });

  it('(b) assistant suggestion + verifier insufficient -> dropped, store empty', async () => {
    const s = await freshStore();
    const event = makeEvent({ actor: 'assistant', kind: 'assistant_message', content: 'Maybe we should use Redis for caching?' });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'preference', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'Cache backend might be Redis.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'insufficient', reason: 'Only an assistant suggestion, no evidence.' }]));
    const loop = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } });
    const outcome = await loop.processFlushBatch(batchOf([event]));

    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.insufficient_assistant_only).toBe(1);
    expect(memoryCount(s)).toBe(0);
  });

  it('(c) tool failure event -> failure claim, never implementation-success', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'tool', kind: 'tool_result', content: 'FAIL src/x.test.ts: expected 1, got 2',
      tool: { name: 'bun test', status: 'failure', tool_use_id: 'tu-1' },
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'failure', subject: 'test:src/x.test.ts', predicate: 'status', value: 'failure',
          statement: 'Test src/x.test.ts failed: expected 1, got 2.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Tool output shows a failure.' }]));
    const loop = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } });
    const outcome = await loop.processFlushBatch(batchOf([event]));

    expect(outcome.committed).toBe(1);
    // Task 13 scope rule: failure claims are checkout-scoped (not
    // project-normalized), so assert the stored version row directly.
    const version = (s as SqliteBrainStore).db.prepare(
      'SELECT object, trust_tier, scope_kind, scope_key FROM memory_versions WHERE subject = ? AND predicate = ?',
    ).get('test:src/x.test.ts', 'status') as { object: string; trust_tier: string; scope_kind: string; scope_key: string | null };
    expect(version.object).toBe('failure');
    expect(version.trust_tier).toBe('confirmed'); // tool evidence
    expect(version.scope_kind).toBe('checkout');
    expect(version.scope_key).toBe(registeredCheckout);

    // Guard: an implementation claim for the same failure event is dropped.
    const event2 = makeEvent({
      actor: 'tool', kind: 'tool_result', content: 'FAIL src/y.test.ts',
      tool: { name: 'bun test', status: 'failure', tool_use_id: 'tu-2' },
    });
    const llm2 = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'implementation', subject: 'test:src/y.test.ts', predicate: 'status', value: 'success',
          statement: 'Test src/y.test.ts passed.', scope_kind: 'project',
          evidence_event_ids: [event2.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'n/a' }]));
    const loop2 = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm: llm2, config: { verifierMode: 'full' } });
    const outcome2 = await loop2.processFlushBatch(batchOf([event2]));
    expect(outcome2.committed).toBe(0);
    expect(outcome2.dropped.failure_event_non_failure_claim).toBe(1);
    expect(await s.getClaimCurrent('test:src/y.test.ts', 'status', projectScope)).toBeNull();
  });

  it('(d) same batch replayed -> idempotent, reinforcement_count unchanged', async () => {
    const s = await freshStore();
    const event = makeEvent({ actor: 'user', kind: 'decision', content: 'Decided: the API uses JSON.' });
    const makeLlm = () => new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'decision', subject: 'api', predicate: 'format', value: 'JSON',
          statement: 'The API uses JSON.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User decision.' }]));
    const loop = new BrainLoop({
      store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm: makeLlm(),
      config: { verifierMode: 'full' },
    });
    const first = await loop.processFlushBatch(batchOf([event]));
    expect(first.committed).toBe(1);
    const current = await s.getClaimCurrent('api', 'format', projectScope);
    expect(current).not.toBeNull();
    const before = reinforcementCount(s, current!.id);

    const loop2 = new BrainLoop({
      store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm: makeLlm(),
      config: { verifierMode: 'full' },
    });
    const second = await loop2.processFlushBatch(batchOf([event]));
    expect(second.committed).toBe(1); // idempotent replay of the same commit
    expect(memoryCount(s)).toBe(1);
    expect(reinforcementCount(s, current!.id)).toBe(before);
  });

  it('(e) 3-claim batch then correction batch -> only affected claim superseded', async () => {
    const s = await freshStore();
    const events = [
      makeEvent({ actor: 'user', content: 'Database uses SQLite.' }),
      makeEvent({ actor: 'user', content: 'Cache backend is memory.' }),
      makeEvent({ actor: 'user', content: 'API format is JSON.' }),
    ];
    const claims = [
      { type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite', statement: 'Database uses SQLite.', scope_kind: 'project', evidence_event_ids: [events[0]!.event_id] },
      { type: 'decision', subject: 'cache', predicate: 'backend', value: 'memory', statement: 'Cache backend is memory.', scope_kind: 'project', evidence_event_ids: [events[1]!.event_id] },
      { type: 'decision', subject: 'api', predicate: 'format', value: 'JSON', statement: 'API format is JSON.', scope_kind: 'project', evidence_event_ids: [events[2]!.event_id] },
    ];
    const llm1 = new FakeLlm((req) => req.role === 'writer'
      ? writerJson(claims)
      : verifierJson(claims.map((_, i) => ({ claim_index: i, verdict: 'supported', reason: 'User statement.' }))));
    const loop1 = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm: llm1, config: { verifierMode: 'full' } });
    expect((await loop1.processFlushBatch(batchOf(events))).committed).toBe(3);
    const cacheOld = await s.getClaimCurrent('cache', 'backend', projectScope);
    expect(cacheOld?.object).toBe('memory');

    const correction = makeEvent({
      actor: 'user', kind: 'correction',
      content: 'Correction: cache backend should be Redis, not memory.',
    });
    const llm2 = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'decision', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'Cache backend is Redis.', scope_kind: 'project',
          evidence_event_ids: [correction.event_id], relation_hint: 'supersedes',
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User correction.' }]));
    const loop2 = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm: llm2, config: { verifierMode: 'full' } });
    expect((await loop2.processFlushBatch(batchOf([correction]))).committed).toBe(1);

    expect((await s.getClaimCurrent('cache', 'backend', projectScope))?.object).toBe('Redis');
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('SQLite');
    expect((await s.getClaimCurrent('api', 'format', projectScope))?.object).toBe('JSON');
    expect(lifecycleOf(s, cacheOld!.id)).toBe('superseded');
  });

  it('(f) IGNORE noise -> zero store rows, writer never called', async () => {
    const s = await freshStore();
    const events = [
      makeEvent({ actor: 'assistant', kind: 'assistant_message', content: 'Thinking aloud...' }),
      makeEvent({ actor: 'system', kind: 'other', content: 'session heartbeat' }),
      makeEvent({ actor: 'assistant', kind: 'assistant_message', content: 'Let me check that file.' }),
    ];
    const llm = new FakeLlm(() => { throw new Error('writer must not be called'); });
    const loop = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('IGNORE')), llm });
    const outcome = await loop.processFlushBatch(batchOf(events));

    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.decision_ignore).toBe(3);
    expect(memoryCount(s)).toBe(0);
    expect(llm.calls).toHaveLength(0);
  });

  it('(g) invalid writer JSON -> typed counter, no commit, verifier not called', async () => {
    const s = await freshStore();
    const event = makeEvent({ actor: 'user', content: 'Decided: use SQLite.' });
    const llm = new FakeLlm((req) => {
      if (req.role === 'verifier') throw new Error('verifier must not be called');
      return 'not json {{{';
    });
    const loop = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } });
    const outcome = await loop.processFlushBatch(batchOf([event]));

    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.invalid_writer_json).toBe(1);
    expect(memoryCount(s)).toBe(0);
  });

  it('ACCUMULATE holds in RAM and expires by hardLifetime', async () => {
    const s = await freshStore();
    let now = 1_000_000;
    const event = makeEvent({ actor: 'assistant', kind: 'assistant_message', content: 'Drafting an idea...' });
    const loop = new BrainLoop({
      store: s, decision: new FakeDecision(() => decisionResult('ACCUMULATE')),
      llm: new FakeLlm(() => { throw new Error('no LLM for ACCUMULATE'); }),
      config: { hardLifetimeMs: 60_000, nowMs: () => now },
    });
    const outcome = await loop.processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(0);
    expect(loop.accumulatedCounts()).toEqual({ keys: 1, events: 1 });
    expect(memoryCount(s)).toBe(0);

    now += 61_000;
    const second = await loop.processFlushBatch(batchOf([]));
    expect(second.dropped.accumulated_expired).toBe(1);
    expect(loop.accumulatedCounts()).toEqual({ keys: 0, events: 0 });
  });

  it('insufficient with user source commits tentative; contradicted drops', async () => {
    const s = await freshStore();
    const event = makeEvent({ actor: 'user', content: 'I think the cache might be Redis.' });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'preference', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'The user prefers Redis for cache.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'insufficient', reason: 'Tentative user statement.' }]));
    const loop = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } });
    const outcome = await loop.processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('cache', 'backend', projectScope))?.trust_tier).toBe('tentative');
  });

  it('verifier-judged duplicate with independent evidence reinforces', async () => {
    const s = await freshStore();
    await s.commitTransaction({
      idempotency_key: 'seed-cache',
      expected_revisions: [],
      ops: [{
        kind: 'create',
        claim: {
          subject: 'cache', predicate: 'backend', object: 'Redis',
          statement: 'Cache backend is Redis.', scope: projectScope,
          trust_tier: 'tentative', lifecycle: 'active',
        },
      }],
      actor: 'seed',
    });
    const existing = await s.getClaimCurrent('cache', 'backend', projectScope);
    const event = makeEvent({ actor: 'user', content: 'Confirming again: cache backend is Redis.' });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'decision', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'Cache backend is Redis.', scope_kind: 'project',
          evidence_event_ids: [event.event_id], relation_hint: 'reinforces',
        }])
      : verifierJson([{
          claim_index: 0, verdict: 'supported', reason: 'Same fact, independent event.',
          relation_hint: 'reinforces', duplicate_claim_id: existing!.id,
        }]));
    const loop = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } });
    const outcome = await loop.processFlushBatch(batchOf([event]));
    expect(outcome.reinforced).toBe(1);
    expect(outcome.committed).toBe(0);
    expect(reinforcementCount(s, existing!.id)).toBe(1);
    expect((await s.getClaimCurrent('cache', 'backend', projectScope))?.trust_tier).toBe('solid');
  });

  it('evidence is anchored with redacted digest, never raw secret content', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'user', content: 'Decided: API key is sk-AAAAAAAAAAAAAAAAAAAA for the test service.',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'decision', subject: 'test-service', predicate: 'key-state', value: 'configured',
          statement: 'The test service key is configured.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User stated it.' }]));
    const loop = new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } });
    expect((await loop.processFlushBatch(batchOf([event]))).committed).toBe(1);
    const db = s.db;
    const row = db.prepare('SELECT locator, digest FROM evidence').get() as { locator: string; digest: string };
    expect(row.locator).toContain(`event:${event.event_id}`);
    expect(row.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(row.digest).not.toContain('sk-');
    const rawRows = db.prepare('SELECT COUNT(*) AS n FROM evidence WHERE digest LIKE ?').get('%sk-%') as { n: number };
    expect(rawRows.n).toBe(0);
  });
});

describe('isExplicitCorrection', () => {
  it('matches user corrections/decisions only', () => {
    expect(isExplicitCorrection(makeEvent({ actor: 'user', kind: 'correction', content: 'anything' }))).toBe(true);
    expect(isExplicitCorrection(makeEvent({ actor: 'user', content: 'Use SQLite instead of Postgres.' }))).toBe(true);
    expect(isExplicitCorrection(makeEvent({ actor: 'user', content: "That's wrong, use Redis." }))).toBe(true);
    expect(isExplicitCorrection(makeEvent({ actor: 'assistant', kind: 'correction', content: 'Correction: x' }))).toBe(false);
    expect(isExplicitCorrection(makeEvent({ actor: 'user', content: 'What is the cache backend?' }))).toBe(false);
    expect(isExplicitCorrection(makeEvent({ actor: 'user', content: 'Thanks!' }))).toBe(false);
  });
});
