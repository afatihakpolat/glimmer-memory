/**
 * Brain-loop regression (task 9): a user correction must still
 * commit solid + supersede when the decision endpoint is down,
 * whether the fallback saves it or both heads fail.
 *
 * 1. Primary throws typed DecisionError, fallback (generative)
 *    returns IGNORE — the deterministic actor=user correction
 *    override in BrainLoop.classify wins over IGNORE.
 * 2. Both primary AND fallback throw typed errors — classify()
 *    catches the propagated fallback error and the same override
 *    still PROCESSes the correction.
 *
 * Pattern copied from tests/glimmer/brain-loop.test.ts (a).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  BrainStore, DecisionEndpoint, DecisionRequest, DecisionResult,
  EnvelopeEvent, LlmEndpoint, LlmGenerateRequest, LlmGenerateResult,
  ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import type { FlushBatch } from '../../src/services/glimmer/capture/types.js';
import { BrainLoop } from '../../src/services/glimmer/brain/index.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { FallbackDecisionEndpoint } from '../../src/services/glimmer/endpoints/fallback.js';
import { DecisionError, InvalidDecisionError } from '../../src/services/glimmer/endpoints/errors.js';

const PROJECT = 'proj-fallback-brain';
const CHECKOUT = 'checkout-fallback-brain';
let registeredCheckout = CHECKOUT; // set from registerProject (D3 primary)
const SESSION = 'session-fallback-brain';
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;

async function freshStore(): Promise<SqliteBrainStore> {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-fallback-brain-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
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

class StubDecision implements DecisionEndpoint {
  constructor(private readonly handler: (req: DecisionRequest) => DecisionResult) {}
  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> { return this.handler(req); }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(): Promise<never> { throw new Error('not used'); }
}

class FakeLlm implements LlmEndpoint {
  constructor(private readonly handler: (req: LlmGenerateRequest) => string) {}
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    return { text: this.handler(req), finish_reason: 'stop', latency_ms: 1 };
  }
}

function writerJson(claims: unknown[]): string { return JSON.stringify({ claims }); }
function verifierJson(verdicts: unknown[]): string { return JSON.stringify({ verdicts }); }

function lifecycleOf(s: BrainStore, claimId: string): string {
  const db = (s as SqliteBrainStore).db;
  return (db.prepare('SELECT lifecycle_state AS state FROM memories WHERE memory_id = ?').get(claimId) as { state: string }).state;
}

/** Seed the old Postgres claim and return the correction event + writer/verifier LLM. */
async function seedAndCorrection(s: BrainStore) {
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
  const llm = new FakeLlm((req) => req.role === 'writer'
    ? writerJson([{
      type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite',
      statement: 'We use SQLite for the brain store.', scope_kind: 'project',
      evidence_event_ids: [event.event_id], relation_hint: 'supersedes',
      supersedes_claim_id: old!.id,
    }])
    : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User explicitly corrected to SQLite.' }]));
  return { old: old!, event, llm };
}

async function expectSolidSuperseded(s: BrainStore, oldId: string, outcome: { committed: number; conflicts: number }) {
  expect(outcome.committed).toBe(1);
  expect(outcome.conflicts).toBe(0);
  const current = await s.getClaimCurrent('database', 'uses', projectScope);
  expect(current?.object).toBe('SQLite');
  expect(current?.trust_tier).toBe('solid');
  expect(lifecycleOf(s, oldId)).toBe('superseded');
}

describe('Fallback + BrainLoop: correction survives decision endpoint down', () => {
  it('primary typed-down, fallback returns IGNORE: correction still commits solid + supersedes', async () => {
    const s = await freshStore();
    const { old, event, llm } = await seedAndCorrection(s);
    const decision = new FallbackDecisionEndpoint({
      primary: new StubDecision(() => { throw new DecisionError('unavailable'); }),
      fallback: new StubDecision(() => decisionResult('IGNORE')),
    });

    const outcome = await new BrainLoop({ store: s, decision, llm })
      .processFlushBatch(batchOf([event]));

    await expectSolidSuperseded(s, old.id, outcome);
    expect(decision.getCounters()).toEqual({
      primary_ok: 0,
      primary_typed_fail_by_code: { unavailable: 1 },
      fallback_ok: 1,
      fallback_fail: 0,
    });
  });

  it('both primary AND fallback throw typed: correction still PROCESSes via loop override', async () => {
    const s = await freshStore();
    const { old, event, llm } = await seedAndCorrection(s);
    const decision = new FallbackDecisionEndpoint({
      primary: new StubDecision(() => { throw new DecisionError('timeout'); }),
      fallback: new StubDecision(() => { throw new InvalidDecisionError('invalid_json'); }),
    });

    const outcome = await new BrainLoop({ store: s, decision, llm })
      .processFlushBatch(batchOf([event]));

    await expectSolidSuperseded(s, old.id, outcome);
    expect(decision.getCounters()).toEqual({
      primary_ok: 0,
      primary_typed_fail_by_code: { timeout: 1 },
      fallback_ok: 0,
      fallback_fail: 1,
    });
  });
});
