/**
 * F2 ask-pollution guards (live defect from unit 19, board #7/#9).
 *
 * Ask traffic must not manufacture claims: capture ingest drops
 * `ask_project` tool events (bare and MCP-namespaced), and the brain
 * loop drops ask-instruction user prompts (`ask_self_reference`)
 * before classification. Genuine decision statements still flow.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  BrainStore, DecisionEndpoint, DecisionRequest, DecisionResult, EnvelopeEvent,
  LlmEndpoint, LlmGenerateRequest, LlmGenerateResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import type { FlushBatch } from '../../src/services/glimmer/capture/types.js';
import { CaptureAccumulator } from '../../src/services/glimmer/capture/accumulator.js';
import { isAskProjectTool } from '../../src/services/glimmer/capture/envelope.js';
import { captureObservationEvent } from '../../src/services/glimmer/capture/ingest.js';
import { setCaptureBrainStore } from '../../src/services/glimmer/capture/project-resolution.js';
import { BrainLoop, isAskSelfReference } from '../../src/services/glimmer/brain/index.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';

const PROJECT = 'proj-ask-pollution';
const CHECKOUT = 'checkout-ask-pollution';
let registeredCheckout = CHECKOUT; // set from registerProject (D3 primary)
const SESSION = 'session-ask-pollution';
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };

const originalFlag = process.env.GLIMMER_PROJECT_MEMORY;
let tempRoot: string | undefined;
let store: SqliteBrainStore | null = null;

function enrolledStore() {
  return {
    resolveCheckout: async () => ({
      project_id: 'enrolled-project', checkout_id: 'enrolled-checkout', root: tempRoot!,
      git_common_dir: null, branch: null, head: null, dirty_revision: 'enrolled',
    }),
  };
}

beforeEach(() => {
  setCaptureBrainStore(undefined);
  tempRoot = mkdtempSync(path.join(tmpdir(), 'glimmer-ask-pollution-'));
});

afterEach(async () => {
  store?.close();
  store = null;
  setCaptureBrainStore(undefined);
  if (originalFlag === undefined) delete process.env.GLIMMER_PROJECT_MEMORY;
  else process.env.GLIMMER_PROJECT_MEMORY = originalFlag;
  if (tempRoot) {
    Bun.gc(true);
    for (let attempt = 0; attempt < 5; attempt++) {
      try { rmSync(tempRoot, { recursive: true, force: true }); break; }
      catch { await new Promise((r) => setTimeout(r, 150)); }
    }
  }
  tempRoot = undefined;
});

describe('isAskProjectTool', () => {
  it('matches the bare name and MCP-namespaced forms only', () => {
    expect(isAskProjectTool('ask_project')).toBe(true);
    expect(isAskProjectTool('mcp__claude-mem__ask_project')).toBe(true);
    expect(isAskProjectTool('mcp__anything__ask_project')).toBe(true);
    expect(isAskProjectTool('mcp__claude-mem__ask_project_extra')).toBe(false);
    expect(isAskProjectTool('my_ask_project')).toBe(false);
    expect(isAskProjectTool('Read')).toBe(false);
    expect(isAskProjectTool('')).toBe(false);
    expect(isAskProjectTool(undefined)).toBe(false);
  });
});

describe('capture ingest: ask_project tool exclusion', () => {
  it('drops bare and namespaced ask_project observations, counts, never enqueues', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    setCaptureBrainStore(enrolledStore() as never);
    const injected = new CaptureAccumulator();
    const deps = { accumulator: injected };
    for (const toolName of ['ask_project', 'mcp__claude-mem__ask_project']) {
      const result = await captureObservationEvent({
        contentSessionId: 'ask-poll-1', toolName, toolResponse: '{"status":"answered"}',
        cwd: tempRoot, platformSource: 'opencode', toolUseId: `tu-${toolName}`,
      }, deps);
      expect(result).toEqual({ handled: true, captured: false, reason: 'ask_project' });
    }
    expect(injected.getCounters().accepted).toBe(0);
    expect(injected.getCounters().dropped).toBe(2);
    expect(injected.getCounters().droppedByReason.ask_project_tool).toBe(2);
  });

  it('still captures ordinary tool evidence', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    setCaptureBrainStore(enrolledStore() as never);
    const injected = new CaptureAccumulator();
    const result = await captureObservationEvent({
      contentSessionId: 'ask-poll-2', toolName: 'Read',
      toolResponse: 'database_driver = "postgresql"', cwd: tempRoot,
      platformSource: 'codex', toolUseId: 'tu-read-1',
    }, { accumulator: injected });
    expect(result.handled).toBe(true);
    expect(result.captured).toBe(true);
    expect(injected.getCounters().accepted).toBe(1);
    expect(injected.getCounters().dropped).toBe(0);
  });
});

// ---------------------------------------------------------------------------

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
  constructor(private readonly handler: (req: DecisionRequest) => DecisionResult) {}
  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> {
    this.calls += 1;
    return this.handler(req);
  }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(): Promise<never> { throw new Error('not used'); }
}

class FakeLlm implements LlmEndpoint {
  calls: LlmGenerateRequest[] = [];
  constructor(private readonly handler: (req: LlmGenerateRequest) => string) {}
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    this.calls.push(req);
    return { text: this.handler(req), finish_reason: 'stop', latency_ms: 1 };
  }
}

async function freshStore(): Promise<SqliteBrainStore> {
  store = new SqliteBrainStore(path.join(tempRoot!, 'brain.db'));
  const res = await store.registerProject({
    root: path.join(tempRoot!, 'project'), git_common_dir: path.join(tempRoot!, 'project', '.git'),
    project_id: PROJECT,
  });
  registeredCheckout = res.checkout_id;
  return store;
}

function memoryCount(s: BrainStore): number {
  return ((s as SqliteBrainStore).db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n;
}

describe('BrainLoop ask guards (F2)', () => {
  it('isAskSelfReference flags ask instructions and questions, not decisions', () => {
    expect(isAskSelfReference(makeEvent({ content: 'Which database are we using and why? Use ask_project.' }))).toBe(true);
    expect(isAskSelfReference(makeEvent({ content: 'Please use ask_project to answer this.' }))).toBe(true);
    expect(isAskSelfReference(makeEvent({ content: 'Which database did we select?' }))).toBe(true);
    expect(isAskSelfReference(makeEvent({ content: 'I accept PostgreSQL for the database.' }))).toBe(false);
    expect(isAskSelfReference(makeEvent({ content: 'Switch to SQLite because the tool now runs locally for one person.' }))).toBe(false);
    expect(isAskSelfReference(makeEvent({ content: 'Correction: use SQLite instead of Postgres.' }))).toBe(false);
    expect(isAskSelfReference(makeEvent({ actor: 'tool', kind: 'tool_result', content: 'Which database?' }))).toBe(false);
  });

  it('ask-instruction user prompt is dropped as ask_self_reference before classification', async () => {
    const s = await freshStore();
    const decision = new FakeDecision(() => decisionResult('PROCESS'));
    const llm = new FakeLlm(() => '{}');
    const loop = new BrainLoop({ store: s, decision, llm });
    const outcome = await loop.processFlushBatch(batchOf([
      makeEvent({ content: 'Which database are we using and why? Use ask_project.' }),
    ]));
    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.ask_self_reference).toBe(1);
    expect(decision.calls).toBe(0);
    expect(llm.calls).toHaveLength(0);
    expect(memoryCount(s)).toBe(0);
  });

  it('ask_project tool event is dropped as ask_project_tool before classification', async () => {
    const s = await freshStore();
    const decision = new FakeDecision(() => decisionResult('PROCESS'));
    const llm = new FakeLlm(() => '{}');
    const loop = new BrainLoop({ store: s, decision, llm });
    const outcome = await loop.processFlushBatch(batchOf([
      makeEvent({
        actor: 'tool', kind: 'tool_result',
        content: '{"status":"answered","answer":"PostgreSQL"}',
        tool: { name: 'mcp__claude-mem__ask_project', status: 'success', tool_use_id: 'tu-ask-1' },
      }),
    ]));
    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.ask_project_tool).toBe(1);
    expect(decision.calls).toBe(0);
    expect(memoryCount(s)).toBe(0);
  });

  it('genuine decision statement in the same batch still becomes a claim', async () => {
    const s = await freshStore();
    const decisionEvent = makeEvent({ content: 'I accept PostgreSQL for the database.' });
    const decision = new FakeDecision(() => decisionResult('PROCESS'));
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? JSON.stringify({ claims: [{
          type: 'decision', subject: 'database', predicate: 'selected', value: 'PostgreSQL',
          statement: 'The user accepted PostgreSQL for the database.', scope_kind: 'project',
          evidence_event_ids: [decisionEvent.event_id],
        }] })
      : JSON.stringify({ verdicts: [{ claim_index: 0, verdict: 'supported', reason: 'Directly stated.' }] }));
    const loop = new BrainLoop({ store: s, decision, llm });
    const outcome = await loop.processFlushBatch(batchOf([
      makeEvent({ content: 'Which database are we using? Use ask_project.' }),
      decisionEvent,
    ]));
    expect(outcome.dropped.ask_self_reference).toBe(1);
    expect(outcome.committed).toBe(1);
    const current = await s.getClaimCurrent('database', 'selected', projectScope);
    expect(current?.object).toBe('PostgreSQL');
  });
});
