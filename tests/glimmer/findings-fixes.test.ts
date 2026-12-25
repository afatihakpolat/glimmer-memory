/**
 * Findings fixes (unit 26): D1 combined-prompt sentence filtering,
 * D2 CodeMode ask_project discovery pollution, D3 non-primary checkout
 * scope, D6 instruction claims + config-value extraction, D7 dive
 * context windows, D5 zvec daemon-header extraction, D4 decisions-down
 * fallback + declarative override, and benchmark §8 proposals 2/4/5/6.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DECISION_ACTIONS, INFO_FUNCTIONS,
  type BrainStore, type DecisionEndpoint, type DecisionRequest, type DecisionResult,
  type EnvelopeEvent, type LlmEndpoint, type LlmGenerateRequest, type LlmGenerateResult, type ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import type { FlushBatch } from '../../src/services/glimmer/capture/types.js';
import { BrainLoop, isExplicitCorrection, stripAskInstructions } from '../../src/services/glimmer/brain/index.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { CaptureAccumulator } from '../../src/services/glimmer/capture/accumulator.js';
import { captureObservationEvent } from '../../src/services/glimmer/capture/ingest.js';
import { setCaptureBrainStore } from '../../src/services/glimmer/capture/project-resolution.js';
import { extractResultPaths, parseDaemonHitHeader } from '../../src/services/glimmer/discovery/zvec.js';
import { LiveDive } from '../../src/services/glimmer/ask/dive.js';
import { DEFAULT_ASK_CONFIG, questionTerms } from '../../src/services/glimmer/ask/index.js';
import { fallbackSelection, synthesize } from '../../src/services/glimmer/ask/index.js';
import { DecisionsDecisionEndpoint, DECISIONS_INSTRUCTION_TABLE_VERSION, DECISION_ACTION_INSTRUCTIONS } from '../../src/services/glimmer/endpoints/decisions.js';
import { FallbackDecisionEndpoint } from '../../src/services/glimmer/endpoints/fallback.js';
import { DecisionError } from '../../src/services/glimmer/endpoints/errors.js';
import { LlmUnavailableError } from '../../src/services/glimmer/endpoints/errors.js';

const PROJECT = 'proj-findings';
const CHECKOUT = 'checkout-findings-main';
const SESSION = 'session-findings';
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let primaryCheckoutId = CHECKOUT;

async function freshStore(): Promise<SqliteBrainStore> {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-findings-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  const res = await store.registerProject({
    root: path.join(tempDir, 'main'), git_common_dir: path.join(tempDir, 'repo', '.git'), project_id: PROJECT,
  });
  expect(res.project_id).toBe(PROJECT);
  primaryCheckoutId = res.checkout_id;
  return store;
}

afterEach(() => {
  store?.close(); store = null;
  setCaptureBrainStore(undefined);
  if (tempDir) { Bun.gc(true); rmSync(tempDir, { recursive: true, force: true }); tempDir = null; }
});

let counter = 0;
function makeEvent(overrides: Partial<EnvelopeEvent> = {}): EnvelopeEvent {
  counter += 1;
  return {
    schema: 1, event_id: `f-evt-${counter}`, project_id: PROJECT, checkout_id: primaryCheckoutId,
    head: 'abc123', workspace_revision: 1, session_id: SESSION, sequence: counter,
    agent: 'opencode', actor: 'user', kind: 'user_message',
    observed_at: '2026-12-25T08:00:00.000Z', content: 'hello', ...overrides,
  };
}
function batchOf(events: EnvelopeEvent[], checkoutId = CHECKOUT): FlushBatch {
  return { project_id: PROJECT, checkout_id: checkoutId, session_id: SESSION, events, reason: 'manual', flushed_at: '2026-12-25T08:01:00.000Z' };
}
const decisionResult = (action: DecisionResult['action']): DecisionResult =>
  ({ action, functions: [], scores: {}, model: 'mock-decision', schema_revision: 1, latency_ms: 1 });
class FakeDecision implements DecisionEndpoint {
  seen: DecisionRequest[] = [];
  constructor(private readonly handler: (req: DecisionRequest) => DecisionResult | Promise<DecisionResult>) {}
  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> { this.seen.push(req); return this.handler(req); }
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
const writerJson = (claims: unknown[]) => JSON.stringify({ claims });
const verifierJson = (verdicts: unknown[]) => JSON.stringify({ verdicts });
function memoryCount(s: BrainStore): number {
  return ((s as SqliteBrainStore).db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n;
}

describe('D1 combined-prompt sentence filtering', () => {
  it('stripAskInstructions keeps the declarative remainder', () => {
    const combined = 'We selected PostgreSQL for the database because it is production-grade. Use ask_project to ask: Which database did we select and why?';
    expect(stripAskInstructions(combined)).toBe('We selected PostgreSQL for the database because it is production-grade.');
    expect(stripAskInstructions('Which database did we select?')).toBe('');
    expect(stripAskInstructions('I accept PostgreSQL for the database.')).toBe('I accept PostgreSQL for the database.');
  });

  it('combined decision + ask prompt commits the decision claim (R1 shape)', async () => {
    const s = await freshStore();
    const event = makeEvent({
      content: 'We selected PostgreSQL for the database (marker LM-R1-MARKER-9X7) because it is production-grade. Use ask_project to ask: Which database did we select and why?',
    });
    const decision = new FakeDecision((req) => {
      expect(req.event.content).toContain('LM-R1-MARKER-9X7');
      expect(req.event.content).not.toContain('ask_project');
      return decisionResult('PROCESS');
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'PostgreSQL', statement: 'We selected PostgreSQL for the database.', scope_kind: 'project', evidence_event_ids: [event.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Declarative remainder states the decision.' }]));
    const outcome = await new BrainLoop({ store: s, decision, llm, config: { verifierMode: 'full' } }).processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('PostgreSQL');
  });

  it('pure ask prompt is dropped as ask_self_reference before classification', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'Which database did we select and why?' });
    const decision = new FakeDecision(() => { throw new Error('must not classify pure ask'); });
    const llm = new FakeLlm(() => { throw new Error('must not write'); });
    const outcome = await new BrainLoop({ store: s, decision, llm, config: { verifierMode: 'full' } }).processFlushBatch(batchOf([event]));
    expect(outcome.dropped.ask_self_reference).toBe(1);
    expect(outcome.committed).toBe(0);
    expect(memoryCount(s)).toBe(0);
  });

  it('pure decision prompt is unaffected', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'We selected SQLite for the local store.' });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'decision', subject: 'local-store', predicate: 'uses', value: 'SQLite', statement: 'We selected SQLite for the local store.', scope_kind: 'project', evidence_event_ids: [event.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User decision.' }]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
  });
});

describe('D2 CodeMode ask_project discovery pollution', () => {
  const SIGNATURE = 'tools["claude-mem"].ask_project — required_parameter: question, return_type: AskResponse';

  it('capture drops search/execute discovery output describing ask_project', async () => {
    const accumulator = new CaptureAccumulator();
    const result = await captureObservationEvent({
      contentSessionId: 'f-d2', toolName: 'execute', toolResponse: SIGNATURE, cwd: tempDir ?? '/', platformSource: 'opencode',
    }, { accumulator, env: { GLIMMER_PROJECT_MEMORY: '1' } });
    expect(result).toMatchObject({ handled: true, captured: false });
    expect(accumulator.getCounters().droppedByReason.ask_project_discovery).toBe(1);
    expect(accumulator.getCounters().accepted).toBe(0);
  });

  it('brain drops discovery tool events before classification', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'tool', kind: 'tool_result', content: SIGNATURE,
      tool: { name: 'execute', status: 'success', tool_use_id: 'tu-d2' },
    });
    const decision = new FakeDecision(() => { throw new Error('must not classify discovery'); });
    const outcome = await new BrainLoop({ store: s, decision, llm: new FakeLlm(() => { throw new Error('no LLM'); }) })
      .processFlushBatch(batchOf([event]));
    expect(outcome.dropped.ask_project_discovery).toBe(1);
    expect(memoryCount(s)).toBe(0);
  });

  it('brain drops writer claims about the ask_project signature (R1-resume shapes)', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'The cache backend is Redis.' });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([
        { type: 'discovery', subject: 'ask_project', predicate: 'required_parameter', value: 'question', statement: 'ask_project has required_parameter question.', scope_kind: 'project', evidence_event_ids: [event.event_id] },
        { type: 'discovery', subject: 'ask_project', predicate: 'return_type', value: 'AskResponse', statement: 'ask_project return_type is AskResponse.', scope_kind: 'project', evidence_event_ids: [event.event_id] },
        { type: 'decision', subject: 'cache', predicate: 'backend', value: 'Redis', statement: 'The cache backend is Redis.', scope_kind: 'project', evidence_event_ids: [event.event_id] },
      ])
      : verifierJson([
        { claim_index: 0, verdict: 'supported', reason: 'x' },
        { claim_index: 1, verdict: 'supported', reason: 'x' },
        { claim_index: 2, verdict: 'supported', reason: 'x' },
      ]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(outcome.dropped.ask_project_discovery).toBe(2);
    expect(outcome.committed).toBe(1);
    expect(memoryCount(s)).toBe(1);
  });
});

describe('D3 non-primary checkout intent scope', () => {
  it('getPrimaryCheckoutId is the earliest-registered checkout, deterministic on re-lookup', async () => {
    const s = await freshStore();
    const main = await s.registerProject({ root: path.join(tempDir!, 'main'), git_common_dir: path.join(tempDir!, 'repo', '.git'), project_id: PROJECT });
    const exp = await s.registerProject({ root: path.join(tempDir!, 'exp'), git_common_dir: path.join(tempDir!, 'repo', '.git'), project_id: PROJECT });
    expect(exp.checkout_id).not.toBe(main.checkout_id);
    expect(await s.getPrimaryCheckoutId(PROJECT)).toBe(main.checkout_id);
    expect(await s.getPrimaryCheckoutId(PROJECT)).toBe(main.checkout_id);
    expect(await s.getPrimaryCheckoutId('no-such-project')).toBeNull();
  });

  it('R4: main decision is project-scoped, experimental decision checkout-scoped; main lookup sees only main', async () => {
    const s = await freshStore();
    const main = await s.registerProject({ root: path.join(tempDir!, 'main'), git_common_dir: path.join(tempDir!, 'repo', '.git'), project_id: PROJECT });
    const exp = await s.registerProject({ root: path.join(tempDir!, 'exp'), git_common_dir: path.join(tempDir!, 'repo', '.git'), project_id: PROJECT });
    expect(await s.getPrimaryCheckoutId(PROJECT)).toBe(main.checkout_id);

    const mainEvent = makeEvent({ checkout_id: main.checkout_id, content: 'We selected PostgreSQL for the database.' });
    const llmMain = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'PostgreSQL', statement: 'We selected PostgreSQL for the database.', scope_kind: 'project', evidence_event_ids: [mainEvent.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User decision.' }]));
    expect((await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm: llmMain, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([mainEvent], main.checkout_id))).committed).toBe(1);

    const expEvent = makeEvent({ checkout_id: exp.checkout_id, content: 'We selected SQLite for the database in the experimental checkout.' });
    const llmExp = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite', statement: 'We selected SQLite for the database.', scope_kind: 'project', evidence_event_ids: [expEvent.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User decision.' }]));
    expect((await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm: llmExp, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([expEvent], exp.checkout_id))).committed).toBe(1);

    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('PostgreSQL');
    expect((await s.getClaimCurrent('database', 'uses', { kind: 'checkout', project_id: PROJECT, key: exp.checkout_id }))?.object).toBe('SQLite');
  });
});

describe('D6 instruction claims and config-value extraction', () => {
  it('read-config prompt + tool config lines -> implementation claim with engine value', async () => {
    const s = await freshStore();
    const userEvent = makeEvent({ content: 'Read config/db.toml and report the engine verbatim. Do not change anything.' });
    const toolEvent = makeEvent({
      actor: 'tool', kind: 'tool_result', content: '[database]\nengine = "sqlite"\nport = 5432',
      tool: { name: 'read', status: 'success', tool_use_id: 'tu-d6' },
    });
    const llm = new FakeLlm((req) => {
      if (req.role === 'writer') {
        const m = req.user.match(/engine\s*=\s*"([^"]+)"/);
        return writerJson([{
          type: 'implementation', subject: 'config/db.toml', predicate: 'engine', value: m?.[1] ?? 'unknown',
          statement: `The configured database engine is ${m?.[1] ?? 'unknown'}.`, scope_kind: 'checkout',
          evidence_event_ids: [userEvent.event_id, toolEvent.event_id],
        }]);
      }
      return verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Tool output shows the engine line.' }]);
    });
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([userEvent, toolEvent]));
    expect(outcome.committed).toBe(1);
    const current = await s.getClaimCurrent('config/db.toml', 'engine', { kind: 'checkout', project_id: PROJECT, key: primaryCheckoutId });
    expect(current?.object).toBe('sqlite');
  });

  it('instruction-shaped claims are dropped with counter instruction_claim', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'Read config/db.toml and report the engine verbatim.' });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'task', subject: 'read_and_report_database_engine', predicate: 'do_not_change', value: 'verbatim', statement: 'Read and report the engine verbatim.', scope_kind: 'project', evidence_event_ids: [event.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Instruction present.' }]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.instruction_claim).toBe(1);
    expect(memoryCount(s)).toBe(0);
  });
});

describe('R6.2 instruction guard is narrow (legitimate facts commit)', () => {
  it('open_source_project / search_index / run_tests-shaped claims commit', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'The open_source_project uses MIT. The search_index is configured_with Postgres. The api run_tests suite passes.' });
    const claims = [
      { type: 'decision', subject: 'open_source_project', predicate: 'uses', value: 'MIT', statement: 'The open source project uses MIT.', scope_kind: 'project', evidence_event_ids: [event.event_id] },
      { type: 'implementation', subject: 'search_index', predicate: 'configured_with', value: 'Postgres', statement: 'The search index is configured with Postgres.', scope_kind: 'checkout', evidence_event_ids: [event.event_id] },
      { type: 'observation', subject: 'api', predicate: 'run_tests', value: 'passes', statement: 'The api test suite passes.', scope_kind: 'checkout', evidence_event_ids: [event.event_id] },
    ];
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson(claims)
      : verifierJson(claims.map((_, i) => ({ claim_index: i, verdict: 'supported', reason: 'Evidence states it.' }))));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(3);
    expect(outcome.dropped.instruction_claim ?? 0).toBe(0);
  });
});

describe('D7 dive context windows', () => {
  function diveRoot(files: Record<string, string>): string {
    const root = mkdtempSync(path.join(tmpdir(), 'glimmer-dive-'));
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(root, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    return root;
  }

  it('small db.toml: "which database" returns the engine line, not just the header', () => {
    const root = diveRoot({ 'config/db.toml': '[database]\nengine = "sqlite"\nport = 5432\n' });
    const dive = new LiveDive(DEFAULT_ASK_CONFIG);
    const facts = dive.readFactLines(root, 'config/db.toml', questionTerms('which database'));
    const texts = facts.map((f) => f.text);
    expect(texts).toContain('engine = "sqlite"');
    expect(texts[0]).toContain('[database]'); // matches first
    rmSync(root, { recursive: true, force: true });
  });

  it('large file: term match expands to a ±3-line window', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `filler line ${i + 1}`);
    lines[149] = 'database engine = "sqlite"';
    const root = diveRoot({ 'big.toml': lines.join('\n') });
    const dive = new LiveDive(DEFAULT_ASK_CONFIG);
    const facts = dive.readFactLines(root, 'big.toml', ['database']);
    const lineNos = facts.map((f) => f.line).sort((a, b) => a - b);
    expect(lineNos).toContain(150);
    expect(lineNos).toContain(147);
    expect(lineNos).toContain(153);
    expect(lineNos).not.toContain(100);
    rmSync(root, { recursive: true, force: true });
  });
});

describe('D5 zvec daemon-header extraction', () => {
  const RAW_HEAD = [
    'freshness: possibly_stale status: possibly_stale results: served_from_current_index background_refresh: running (1/1)',
    '#1 glimmer-memory\\src\\services\\glimmer\\endpoints\\decisions.ts:127-127 symbol: [value] DECISIONS_INSTRUCTION_TABLE_VERSION',
    '127: DECISIONS_INSTRUCTION_TABLE_VERSION = \'v1\' as const',
    '#2 glimmer-memory\\docs\\decisions\\2026\\12\\decision_glimmer_phase2_decisions_endpoint_20261225.md:10-56 heading: Decisions',
    '36: ns\' | \'generative-llm\'',
  ].join('\n');

  it('parses #N path:line-line headers in rank order, ignoring snippet lines', () => {
    const paths = extractResultPaths({ content: [{ type: 'text', text: RAW_HEAD }] });
    expect(paths).toEqual([
      'glimmer-memory/src/services/glimmer/endpoints/decisions.ts',
      'glimmer-memory/docs/decisions/2026/12/decision_glimmer_phase2_decisions_endpoint_20261225.md',
    ]);
  });

  it('parses space-joined headers from the raw daemon head verbatim', () => {
    const text = 'freshness: possibly_stale status: possibly_stale results: served_from_current_index background_refresh: running (1/1) #1 glimmer-memory\\src\\services\\glimmer\\endpoints\\decisions.ts:127-127 symbol: [value] DECISIONS_INSTRUCTION_TABLE_VERSION 127: DECISIONS_INSTRUCTION_TABLE_VERSION = \'v1\' as const #2 glimmer-memory\\docs\\decisions\\2026\\12\\decision_x.md:10-56 heading: Decisions';
    const paths = extractResultPaths({ content: [{ type: 'text', text }] });
    expect(paths[0]).toBe('glimmer-memory/src/services/glimmer/endpoints/decisions.ts');
    expect(paths[1]).toBe('glimmer-memory/docs/decisions/2026/12/decision_x.md');
  });

  it('resolves indexed-root-relative paths against the query root', () => {
    const paths = extractResultPaths({ content: [{ type: 'text', text: RAW_HEAD }] }, 'C:\\ws');
    expect(paths[0]).toBe(path.resolve('C:\\ws', 'glimmer-memory/src/services/glimmer/endpoints/decisions.ts'));
  });

  it('parseDaemonHitHeader handles single-line and bare headers', () => {
    expect(parseDaemonHitHeader('#3 src/a.ts:42 symbol: x')).toBe('src/a.ts');
    expect(parseDaemonHitHeader('#4 src/b.ts')).toBe('src/b.ts');
    expect(parseDaemonHitHeader('42: some snippet')).toBeNull();
  });
});

describe('D4 decisions-down fallback', () => {
  function deadPortPrimary() {
    return new DecisionsDecisionEndpoint({
      baseUrl: 'http://127.0.0.1:1/v1', model: 'gemini-decision-1', timeoutMs: 500,
      fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch,
    });
  }
  class StubDecision implements DecisionEndpoint {
    constructor(private readonly handler: (req: DecisionRequest) => DecisionResult) {}
    async classifyEvent(req: DecisionRequest): Promise<DecisionResult> { return this.handler(req); }
    async classifyRelation(): Promise<never> { throw new Error('not used'); }
    async routeQuestion(): Promise<never> { throw new Error('not used'); }
  }
  function writerVerifierFor(event: EnvelopeEvent, value: string) {
    return new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value, statement: `We selected ${value} for the database.`, scope_kind: 'project', evidence_event_ids: [event.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Declarative decision.' }]));
  }

  it('dead-port primary + generative PROCESS fallback commits; counters visible', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'We selected PostgreSQL for the database.' });
    const decision = new FallbackDecisionEndpoint({
      primary: deadPortPrimary(),
      fallback: new StubDecision(() => decisionResult('PROCESS')),
    });
    const outcome = await new BrainLoop({ store: s, decision, llm: writerVerifierFor(event, 'PostgreSQL'), config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
    const counters = decision.getCounters();
    expect(counters.primary_typed_fail_by_code.unavailable).toBeGreaterThanOrEqual(1);
    expect(counters.fallback_ok).toBe(1);
  });

  it('generative IGNORE does not lose a declarative selected decision (override)', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'We selected PostgreSQL for the database because it is production-grade.' });
    const decision = new FallbackDecisionEndpoint({
      primary: deadPortPrimary(),
      fallback: new StubDecision(() => decisionResult('IGNORE')),
    });
    const outcome = await new BrainLoop({ store: s, decision, llm: writerVerifierFor(event, 'PostgreSQL'), config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('PostgreSQL');
  });

  it('both heads down still commits a declarative decision via override + writer', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'We accepted SQLite for the local store.' });
    const decision = new FallbackDecisionEndpoint({
      primary: deadPortPrimary(),
      fallback: new StubDecision(() => { throw new DecisionError('unavailable'); }),
    });
    const outcome = await new BrainLoop({ store: s, decision, llm: writerVerifierFor(event, 'SQLite'), config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
    expect(decision.getCounters().fallback_fail).toBe(1);
  });

  it('isExplicitCorrection: declarative patterns are user-only', () => {
    expect(isExplicitCorrection(makeEvent({ content: 'We selected PostgreSQL for the database.' }))).toBe(true);
    expect(isExplicitCorrection(makeEvent({ content: 'We accepted SQLite for the local store.' }))).toBe(true);
    expect(isExplicitCorrection(makeEvent({ content: 'Use Postgres for the brain store.' }))).toBe(true);
    expect(isExplicitCorrection(makeEvent({ actor: 'assistant', content: 'We selected PostgreSQL for the database.' }))).toBe(false);
    expect(isExplicitCorrection(makeEvent({ content: 'What database should we use?' }))).toBe(false);
  });
});

describe('Benchmark proposal 2: DecisionResult.usage', () => {
  it('classifyEvent captures usage input/output/total when present', async () => {
    const scores: Record<string, number> = Object.fromEntries(INFO_FUNCTIONS.map((f) => [f, 0.1]));
    scores.decision = 0.9;
    const answers = [
      { type: 'choice', name: 'action', choice: 'PROCESS', probabilities: DECISION_ACTIONS.map((value) => ({ value, probability: value === 'PROCESS' ? 0.7 : 0.1 })), confidence: 0.7 },
      ...INFO_FUNCTIONS.map((fn) => ({ type: 'predicate', name: fn, probability: scores[fn]! })),
      { type: 'predicate', name: 'explicit_correction', probability: 0.1 },
    ];
    const endpoint = new DecisionsDecisionEndpoint({
      baseUrl: 'http://127.0.0.1:4000/v1', model: 'gemini-decision-1',
      fetchImpl: (async () => Response.json({ model: 'gemini-decision-1', answers, usage: { input_tokens: 42, output_tokens: 0, total_tokens: 42 } })) as unknown as typeof fetch,
    });
    const result = await endpoint.classifyEvent({
      event: makeEvent({ content: 'We selected PostgreSQL for the database.' }),
    });
    expect(result.usage).toEqual({ input_tokens: 42, output_tokens: 0, total_tokens: 42 });
  });
});

describe('Benchmark proposal 4: fallback citation pruning', () => {
  it('fallbackSelection cites top-overlap sources only (cap 3)', () => {
    const mk = (id: string, statement: string) => ({
      id, version_id: `v-${id}`, revision: 1, subject: 'x', predicate: 'uses', object: 'x',
      statement, scope: projectScope, trust_tier: 'solid' as const, lifecycle: 'active' as const,
      created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z',
    });
    const claims = [
      mk('cache', 'The cache backend is Redis.'),
      mk('db', 'We selected PostgreSQL for the database.'),
      mk('queue', 'The queue backend is RabbitMQ.'),
      mk('db2', 'The database driver is pg.'),
      mk('retry', 'Retries use exponential backoff.'),
    ];
    const selection = fallbackSelection(claims, [], [], 'which database is selected');
    expect(selection.usedSourceIds).toHaveLength(3);
    expect(selection.usedSourceIds[0]).toBe('db');
    expect(selection.usedSourceIds).not.toContain('retry');
  });

  it('synthesise fallback on unavailable cites at most 3 sources', async () => {
    const mk = (id: string) => ({
      id, version_id: `v-${id}`, revision: 1, subject: 'x', predicate: 'uses', object: 'x',
      statement: `The database uses engine ${id}.`, scope: projectScope, trust_tier: 'solid' as const, lifecycle: 'active' as const,
      created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z',
    });
    const claims = ['a', 'b', 'c', 'd', 'e'].map(mk);
    const sources = claims.map((c) => ({ id: c.id, kind: 'claim', locator: `memory:${c.id}@v1`, revision: 'v1', scope: c.scope }));
    const result = await synthesize({ generate: async () => { throw new LlmUnavailableError('timeout'); } } as LlmEndpoint, {
      question: 'which database is selected', claims, historyClaims: [], liveFacts: [], sources,
    });
    expect(result.fallback).toBe(true);
    expect(result.usedSourceIds.length).toBeLessThanOrEqual(3);
  });
});

describe('Benchmark proposal 5: verifier retry + quoted-assistant cap', () => {
  it('verifier invalid JSON retries once and then commits', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'We selected PostgreSQL for the database.' });
    let verifierCalls = 0;
    const llm = new FakeLlm((req) => {
      if (req.role === 'writer') return writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'PostgreSQL', statement: 'We selected PostgreSQL for the database.', scope_kind: 'project', evidence_event_ids: [event.event_id] }]);
      verifierCalls += 1;
      return verifierCalls === 1 ? '<<< not json >>>' : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User decision.' }]);
    });
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(verifierCalls).toBe(2);
    expect(outcome.committed).toBe(1);
  });

  it('verifier unavailable never retries', async () => {
    const s = await freshStore();
    const event = makeEvent({ content: 'We selected PostgreSQL for the database.' });
    let verifierCalls = 0;
    const llm = new FakeLlm((req) => {
      if (req.role === 'writer') return writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'PostgreSQL', statement: 'We selected PostgreSQL for the database.', scope_kind: 'project', evidence_event_ids: [event.event_id] }]);
      verifierCalls += 1;
      throw new LlmUnavailableError('unavailable');
    });
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(verifierCalls).toBe(1);
    expect(outcome.committed).toBe(0);
    expect(outcome.dropped.verifier_unavailable).toBe(1);
  });

  it('quoted assistant text caps trust at tentative; direct user decision stays solid', async () => {
    const s = await freshStore();
    const quoted = makeEvent({ content: 'The assistant said: "Use SQLite instead of Postgres for the brain store."' });
    const llm1 = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite', statement: 'Use SQLite for the brain store.', scope_kind: 'project', evidence_event_ids: [quoted.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Evidence present.' }]));
    expect((await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm: llm1, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([quoted]))).committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.trust_tier).toBe('tentative');

    const direct = makeEvent({ content: 'We selected PostgreSQL for the database.' });
    const llm2 = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'PostgreSQL', statement: 'We selected PostgreSQL for the database.', scope_kind: 'project', evidence_event_ids: [direct.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User decision.' }]));
    expect((await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm: llm2, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([direct]))).committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.trust_tier).toBe('solid');
  });
});

describe('R6.1 quoted-assistant cap (brain-08 shape)', () => {
  it('actor=assistant quoted correction text caps trust at tentative', async () => {
    const s = await freshStore();
    const event = makeEvent({
      actor: 'assistant', kind: 'assistant_message',
      content: 'The user previously said: "Correction: use SQLite instead of Postgres for the brain store."',
    });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite', statement: 'Use SQLite for the brain store.', scope_kind: 'project', evidence_event_ids: [event.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Quoted text states SQLite.' }]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.trust_tier).toBe('tentative');
  });

  it('plain assistant narration without quotation does not cap', async () => {
    const s = await freshStore();
    const event = makeEvent({ actor: 'assistant', kind: 'assistant_message', content: 'I checked the brain store and it uses SQLite.' });
    const llm = new FakeLlm((req) => req.role === 'writer'
      ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite', statement: 'The brain store uses SQLite.', scope_kind: 'project', evidence_event_ids: [event.event_id] }])
      : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Assistant reports the store.' }]));
    const outcome = await new BrainLoop({ store: s, decision: new FakeDecision(() => decisionResult('PROCESS')), llm, config: { verifierMode: 'full' } })
      .processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.trust_tier).toBe('solid');
  });
});

describe('Benchmark proposal 6: instruction table v2', () => {
  it('version is v2 and action instructions distinguish INVESTIGATE from PROCESS', () => {
    expect(DECISIONS_INSTRUCTION_TABLE_VERSION).toBe('v2');
    expect(DECISION_ACTION_INSTRUCTIONS).toContain('INVESTIGATE when the event is ambiguous');
    expect(DECISION_ACTION_INSTRUCTIONS).toContain('PROCESS only when');
    expect(DECISION_ACTION_INSTRUCTIONS).toContain('clear durable assertion');
  });
});
