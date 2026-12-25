/**
 * Unit 31 ablation / unit 32 default flip: BrainLoop verifierMode
 * full|off|selective. FakeLlm only — no network. Pins the
 * preregistered semantics: default is 'off' since unit 32 (owner
 * override, decision gate #14) — 'off' synthesizes supported for
 * all claims (deterministic guards still apply); 'selective'
 * synthesizes only for isVerifierSkippable claims and verifies the
 * remainder in ONE subset call with remapped indices, dropping
 * only the subset on verifier failure; 'full' is retained
 * explicitly for benchmark/experiments.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  DecisionEndpoint, DecisionRequest, DecisionResult, EnvelopeEvent,
  LlmEndpoint, LlmGenerateRequest, LlmGenerateResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import type { FlushBatch } from '../../src/services/glimmer/capture/types.js';
import { BrainLoop } from '../../src/services/glimmer/brain/index.js';
import { isVerifierSkippable } from '../../src/services/glimmer/brain/loop.js';
import type { WriterClaim } from '../../src/services/glimmer/brain/validate.js';
import { LlmUnavailableError } from '../../src/services/glimmer/endpoints/errors.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';

const PROJECT = 'proj-verifier-mode';
const CHECKOUT = 'checkout-verifier-mode';
const SESSION = 'session-verifier-mode';
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let registeredCheckout = CHECKOUT;

async function freshStore(): Promise<SqliteBrainStore> {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-verifier-mode-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  const res = await store.registerProject({
    root: path.join(tempDir, 'project'),
    git_common_dir: path.join(tempDir, 'project', '.git'),
    project_id: PROJECT,
  });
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
    schema: 1, event_id: `vm-evt-${eventCounter}`, project_id: PROJECT,
    checkout_id: registeredCheckout, head: 'abc123', workspace_revision: 1,
    session_id: SESSION, sequence: eventCounter, agent: 'opencode',
    actor: 'user', kind: 'user_message', observed_at: '2026-12-25T08:00:00.000Z',
    content: 'hello', ...overrides,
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
  async classifyEvent(): Promise<DecisionResult> { return decisionResult('PROCESS'); }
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

const writerJson = (claims: unknown[]): string => JSON.stringify({ claims });
const verifierJson = (verdicts: unknown[]): string => JSON.stringify({ verdicts });
const verifierCalls = (llm: FakeLlm): LlmGenerateRequest[] => llm.calls.filter((c) => c.role === 'verifier');

/** Direct version row (scope-rule may scope implementation/observation claims to checkout). */
function versionRow(s: SqliteBrainStore, subject: string, predicate: string): { object: string; trust_tier: string } | undefined {
  return (s as SqliteBrainStore).db.prepare(
    'SELECT object, trust_tier FROM memory_versions WHERE subject = ? AND predicate = ? ORDER BY revision DESC LIMIT 1',
  ).get(subject, predicate) as { object: string; trust_tier: string } | undefined;
}

function claim(overrides: Partial<WriterClaim> = {}): WriterClaim {
  return {
    type: 'decision', subject: 'database', predicate: 'uses', value: 'PostgreSQL',
    statement: 'The project database is PostgreSQL.', scope_kind: 'project',
    evidence_event_ids: ['e1'], ...overrides,
  };
}

function userEvent(content = 'The project database is PostgreSQL.'): EnvelopeEvent {
  return makeEvent({ actor: 'user', kind: 'user_message', content });
}

describe('isVerifierSkippable predicate (preregistered #4)', () => {
  it('pure user and user+tool and tool-only are skippable', () => {
    const user = userEvent();
    const tool = makeEvent({
      actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'success', tool_use_id: 't1' },
      content: 'PASS tests/x.test.ts (3 pass, 0 fail)',
    });
    expect(isVerifierSkippable(claim({ evidence_event_ids: [user.event_id] }), [user])).toBe(true);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [user.event_id, tool.event_id] }), [user, tool])).toBe(true);
    expect(isVerifierSkippable(claim({ type: 'experiment', evidence_event_ids: [tool.event_id] }), [tool])).toBe(true);
    expect(isVerifierSkippable(claim({ type: 'failure', evidence_event_ids: [tool.event_id] }), [tool])).toBe(true);
  });

  it('assistant/system evidence, including assistant+tool, is not skippable', () => {
    const assistant = makeEvent({ actor: 'assistant', kind: 'assistant_message', content: 'The database is PostgreSQL.' });
    const system = makeEvent({ actor: 'system', kind: 'other', content: 'heartbeat' });
    const tool = makeEvent({
      actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'success', tool_use_id: 't2' },
      content: 'PASS tests/x.test.ts',
    });
    expect(isVerifierSkippable(claim({ evidence_event_ids: [assistant.event_id] }), [assistant])).toBe(false);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [assistant.event_id, tool.event_id] }), [assistant, tool])).toBe(false);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [system.event_id] }), [system])).toBe(false);
  });

  it('corrections, relation hints, supersedes, proposal/question, quoted text, empty evidence are not skippable', () => {
    const user = userEvent();
    const correction = makeEvent({ actor: 'user', kind: 'correction', content: 'Correction: use SQLite instead of PostgreSQL.' });
    const selected = makeEvent({ actor: 'user', kind: 'user_message', content: 'We selected PostgreSQL for the database.' });
    const quoted = makeEvent({ actor: 'user', kind: 'user_message', content: 'The assistant said: "Use SQLite instead of Postgres."' });
    expect(isVerifierSkippable(claim({ evidence_event_ids: [correction.event_id] }), [correction])).toBe(false);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [selected.event_id] }), [selected])).toBe(false);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [user.event_id] }), [user])).toBe(true);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [user.event_id], relation_hint: 'reinforces' }), [user])).toBe(false);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [user.event_id], relation_hint: 'supersedes' }), [user])).toBe(false);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [user.event_id], supersedes_claim_id: 'old-1' }), [user])).toBe(false);
    expect(isVerifierSkippable(claim({ type: 'proposal', evidence_event_ids: [user.event_id] }), [user])).toBe(false);
    expect(isVerifierSkippable(claim({ type: 'question', evidence_event_ids: [user.event_id] }), [user])).toBe(false);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [quoted.event_id] }), [quoted])).toBe(false);
    expect(isVerifierSkippable(claim({ evidence_event_ids: [] }), [])).toBe(false);
  });
});

describe('verifierMode selective', () => {
  it('pure-user claim: 0 verifier calls, commits solid', async () => {
    const s = await freshStore();
    const event = userEvent();
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ ...claim(), evidence_event_ids: [event.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'should not be called' }]));
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'selective' },
    }).processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(0);
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.trust_tier).toBe('solid');
  });

  it('tool-only claim: 0 verifier calls, commits confirmed', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'success', tool_use_id: 't1' },
      content: 'PASS tests/glimmer/store-sqlite.test.ts (12 pass, 0 fail)',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'observation', subject: 'tests/glimmer/store-sqlite.test.ts', predicate: 'result',
          value: '12 pass', statement: 'The store-sqlite tests passed with 12 pass.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'should not be called' }]));
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'selective' },
    }).processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(0);
    expect(outcome.committed).toBe(1);
    expect(versionRow(s, 'tests/glimmer/store-sqlite.test.ts', 'result')?.trust_tier).toBe('confirmed');
  });

  it('mixed user+assistant: exactly 1 subset verifier call, subset evidence only, indices remapped', async () => {
    const s = await freshStore();
    const user = userEvent('The project database is PostgreSQL.');
    const assistant = makeEvent({
      actor: 'assistant', kind: 'assistant_message', content: 'The cache backend is Redis.',
    });
    const llm = new FakeLlm((req) => {
      if (req.role === 'writer') return writerJson([
        { ...claim(), evidence_event_ids: [user.event_id] },
        {
          type: 'implementation', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'The cache backend is Redis.', scope_kind: 'project',
          evidence_event_ids: [assistant.event_id],
        },
      ]);
      // Subset call: only the assistant claim, at subset index 0.
      return verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Assistant states Redis.' }]);
    });
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'selective' },
    }).processFlushBatch(batchOf([user, assistant]));
    expect(verifierCalls(llm)).toHaveLength(1);
    const subsetUser = verifierCalls(llm)[0]!.user;
    expect(subsetUser).toContain(assistant.event_id);
    expect(subsetUser).not.toContain(user.event_id);
    expect(subsetUser).not.toContain('The project database is PostgreSQL.');
    expect(subsetUser).toContain('The cache backend is Redis.');
    // Remap proof: subset index 0 must land on original claim 1, not 0.
    expect(outcome.committed).toBe(2);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('PostgreSQL');
    expect(versionRow(s, 'cache', 'backend')?.object).toBe('Redis');
  });

  it('mixed: subset insufficient drops only the assistant claim; skippable user claim commits', async () => {
    const s = await freshStore();
    const user = userEvent();
    const assistant = makeEvent({
      actor: 'assistant', kind: 'assistant_message', content: 'Maybe use Redis for caching?',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([
          { ...claim(), evidence_event_ids: [user.event_id] },
          {
            type: 'preference', subject: 'cache', predicate: 'backend', value: 'Redis',
            statement: 'The cache backend might be Redis.', scope_kind: 'project',
            evidence_event_ids: [assistant.event_id],
          },
        ])
      : verifierJson([{ claim_index: 0, verdict: 'insufficient', reason: 'Suggestion only.' }]));
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'selective' },
    }).processFlushBatch(batchOf([user, assistant]));
    expect(verifierCalls(llm)).toHaveLength(1);
    expect(outcome.committed).toBe(1);
    expect(outcome.dropped.insufficient_assistant_only).toBe(1);
    expect(await s.getClaimCurrent('cache', 'backend', projectScope)).toBeNull();
  });

  it('user correction evidence retains the verifier', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'user', kind: 'correction', content: 'Correction: use SQLite instead of PostgreSQL for the database.',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite',
          statement: 'Use SQLite instead of PostgreSQL for the database.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Explicit correction.' }]));
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'selective' },
    }).processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(1);
    expect(outcome.committed).toBe(1);
  });

  it('quoted-user evidence retains the verifier (quoted cap still applies)', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'user', kind: 'user_message', content: 'The assistant said: "Use SQLite instead of Postgres for the brain store."',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite',
          statement: 'Use SQLite for the brain store.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Quoted text.' }]));
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'selective' },
    }).processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(1);
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.trust_tier).toBe('tentative');
  });

  it('verifier throws: deterministic claim commits, subset claim dropped (failure isolation)', async () => {
    const s = await freshStore();
    const user = userEvent();
    const assistant = makeEvent({
      actor: 'assistant', kind: 'assistant_message', content: 'The cache backend is Redis.',
    });
    const llm = new FakeLlm((req) => {
      if (req.role === 'writer') return writerJson([
        { ...claim(), evidence_event_ids: [user.event_id] },
        {
          type: 'implementation', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'The cache backend is Redis.', scope_kind: 'project',
          evidence_event_ids: [assistant.event_id],
        },
      ]);
      throw new LlmUnavailableError('unavailable');
    });
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'selective' },
    }).processFlushBatch(batchOf([user, assistant]));
    expect(verifierCalls(llm)).toHaveLength(1);
    expect(outcome.committed).toBe(1);
    expect(outcome.dropped.verifier_unavailable).toBe(1);
    expect(outcome.dropped.verifier_missing_verdict).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('PostgreSQL');
    expect(await s.getClaimCurrent('cache', 'backend', projectScope)).toBeNull();
  });

  it('verifier invalid twice: deterministic claim commits, subset dropped with verifier_invalid', async () => {
    const s = await freshStore();
    const user = userEvent();
    const assistant = makeEvent({
      actor: 'assistant', kind: 'assistant_message', content: 'The cache backend is Redis.',
    });
    const llm = new FakeLlm((req) => {
      if (req.role === 'writer') return writerJson([
        { ...claim(), evidence_event_ids: [user.event_id] },
        {
          type: 'implementation', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'The cache backend is Redis.', scope_kind: 'project',
          evidence_event_ids: [assistant.event_id],
        },
      ]);
      return '<<< not json >>>';
    });
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'selective' },
    }).processFlushBatch(batchOf([user, assistant]));
    expect(verifierCalls(llm)).toHaveLength(2); // initial + one repair retry, subset only
    expect(outcome.committed).toBe(1);
    expect(outcome.dropped.verifier_invalid).toBe(1);
    expect(outcome.dropped.verifier_missing_verdict).toBe(1);
  });

  it('supersede-shaped writer claim retains the verifier', async () => {
    const s = await freshStore();
    await s.commitTransaction({
      idempotency_key: 'seed-old', expected_revisions: [],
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
    const event = userEvent('The project database is SQLite.');
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          ...claim(), value: 'SQLite', statement: 'The project database is SQLite.',
          evidence_event_ids: [event.event_id], relation_hint: 'supersedes', supersedes_claim_id: old!.id,
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Replacement stated.' }]));
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'selective' },
    }).processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(1);
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('SQLite');
  });
});

describe('verifierMode off', () => {
  it('assistant suggestion commits solid with 0 verifier calls', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'assistant', kind: 'assistant_message', content: 'Maybe we should use Redis for caching?',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'preference', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'Cache backend might be Redis.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'insufficient', reason: 'should not be called' }]));
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'off' },
    }).processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(0);
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('cache', 'backend', projectScope))?.trust_tier).toBe('solid');
  });

  it('deterministic guards still apply: failure event cannot become a success claim', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'failure', tool_use_id: 'tf-1' },
      content: 'FAIL src/y.test.ts',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'implementation', subject: 'test:src/y.test.ts', predicate: 'status', value: 'success',
          statement: 'Test src/y.test.ts passed.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'should not be called' }]));
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'off' },
    }).processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(0);
    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.failure_event_non_failure_claim).toBe(1);
  });
});

describe('verifierMode full (explicit; no longer the default since unit 32)', () => {
  it('explicit full: verifier called once over the whole batch; insufficient assistant-only drops', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'assistant', kind: 'assistant_message', content: 'Maybe we should use Redis for caching?',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'preference', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'Cache backend might be Redis.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'insufficient', reason: 'Suggestion only.' }]));
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'full' },
    }).processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(1);
    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.insufficient_assistant_only).toBe(1);
  });

  it('explicit full: verifier unavailable drops the whole batch', async () => {
    const s = await freshStore();
    const event = userEvent();
    const llm = new FakeLlm((req) => {
      if (req.role === 'writer') return writerJson([{ ...claim(), evidence_event_ids: [event.event_id] }]);
      throw new LlmUnavailableError('unavailable');
    });
    const outcome = await new BrainLoop({
      store: s, decision: new FakeDecision(), llm, config: { verifierMode: 'full' },
    }).processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(1);
    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.verifier_unavailable).toBe(1);
    expect(outcome.dropped.verifier_missing_verdict).toBeUndefined();
  });
});

describe('verifierMode default (off since unit 32, no config)', () => {
  it('assistant suggestion commits solid with 0 verifier calls (accepted risk, decision gate #14)', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'assistant', kind: 'assistant_message', content: 'Maybe we should use Redis for caching?',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'preference', subject: 'cache', predicate: 'backend', value: 'Redis',
          statement: 'Cache backend might be Redis.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'insufficient', reason: 'should not be called' }]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(), llm })
      .processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(0);
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('cache', 'backend', projectScope))?.trust_tier).toBe('solid');
  });

  it('contradicted-verdict script is ignored: verifier never called, claim commits', async () => {
    const s = await freshStore();
    const event = userEvent();
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ ...claim(), evidence_event_ids: [event.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'contradicted', reason: 'should not be called' }]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(), llm })
      .processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(0);
    expect(outcome.committed).toBe(1);
    expect(outcome.dropped.contradicted ?? 0).toBe(0);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('PostgreSQL');
  });

  it('user correction still supersedes under the default', async () => {
    const s = await freshStore();
    await s.commitTransaction({
      idempotency_key: 'seed-old', expected_revisions: [],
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
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite',
          statement: 'We use SQLite for the brain store.', scope_kind: 'project',
          evidence_event_ids: [event.event_id], relation_hint: 'supersedes',
          supersedes_claim_id: old!.id,
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'should not be called' }]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(), llm })
      .processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(0);
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('SQLite');
    const db = (s as SqliteBrainStore).db;
    expect((db.prepare('SELECT lifecycle_state AS state FROM memories WHERE memory_id = ?').get(old!.id) as { state: string }).state).toBe('superseded');
  });

  it('quoted-assistant text still caps trust at tentative under the default', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'user', kind: 'user_message',
      content: 'The assistant said: "Use SQLite instead of Postgres for the brain store."',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite',
          statement: 'Use SQLite for the brain store.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'should not be called' }]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(), llm })
      .processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(0);
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.trust_tier).toBe('tentative');
  });

  it('failure guard still drops a non-failure claim under the default', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'failure', tool_use_id: 'tf-default' },
      content: 'FAIL src/z.test.ts',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{
          type: 'implementation', subject: 'test:src/z.test.ts', predicate: 'status', value: 'success',
          statement: 'Test src/z.test.ts passed.', scope_kind: 'project',
          evidence_event_ids: [event.event_id],
        }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'should not be called' }]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(), llm })
      .processFlushBatch(batchOf([event]));
    expect(verifierCalls(llm)).toHaveLength(0);
    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.failure_event_non_failure_claim).toBe(1);
  });
});
