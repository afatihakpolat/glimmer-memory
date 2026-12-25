/**
 * Composition (task 9): createGlimmerRuntime decision wiring.
 * - type 'decisions' (default) -> FallbackDecisionEndpoint over
 *   injected decisionPrimary / decisionFallback seams, counters
 *   visible via runtime.getDecisionCounters().
 * - type 'generative-llm' (GLIMMER_DECISION_TYPE=generative) ->
 *   generative only, no counters.
 * - decision / fakeDecisionEndpoint short-circuit unchanged.
 * - Closed-port smoke: real DecisionsDecisionEndpoint against
 *   127.0.0.1:1 fails typed ('unavailable'), fallback is the
 *   generative head over a fake LLM.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  DecisionEndpoint, DecisionRequest, DecisionResult, EnvelopeEvent,
  LlmEndpoint, LlmGenerateRequest, LlmGenerateResult,
} from '../../src/services/glimmer/contracts.js';
import { createGlimmerRuntime, resetGlimmerRuntimeForTests } from '../../src/services/glimmer/index.js';
import { FallbackDecisionEndpoint } from '../../src/services/glimmer/endpoints/fallback.js';
import { DecisionError } from '../../src/services/glimmer/endpoints/errors.js';

let base: string | null = null;

function dataDir(name: string): string {
  base ??= mkdtempSync(path.join(tmpdir(), 'glimmer-fallback-comp-'));
  return path.join(base, name);
}

afterEach(() => {
  resetGlimmerRuntimeForTests();
  if (base) {
    Bun.gc(true);
    rmSync(base, { recursive: true, force: true });
    base = null;
  }
});

const event: EnvelopeEvent = {
  schema: 1, event_id: 'e1', project_id: 'p1', checkout_id: 'c1', head: 'abc',
  workspace_revision: 1, session_id: 's1', sequence: 1, agent: 'opencode',
  actor: 'user', kind: 'user_message', observed_at: '2026-12-25T00:00:00.000Z',
  content: 'Use SQLite for local storage.',
};

function decisionResult(action: DecisionResult['action'], model = 'fake'): DecisionResult {
  return { action, functions: [], scores: {}, model, schema_revision: 1, latency_ms: 1 };
}

class StubDecision implements DecisionEndpoint {
  constructor(
    private readonly handler: (req: DecisionRequest) => DecisionResult,
  ) {}
  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> { return this.handler(req); }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(): Promise<never> { throw new Error('not used'); }
}

class FakeLlm implements LlmEndpoint {
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    // GenerativeDecisionEndpoint prompts use role 'decider'.
    return {
      text: JSON.stringify({ action: 'IGNORE', functions: [], scores: {} }),
      finish_reason: 'stop',
      latency_ms: 1,
    };
  }
}

function envFor(data: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  // Do not inherit any GLIMMER_DECISION_* from the outer environment.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GLIMMER_DECISION_')) delete env[key];
  }
  return { ...env, GLIMMER_PROJECT_MEMORY: '1', GLIMMER_DATA_DIR: data, ...extra };
}

describe('createGlimmerRuntime decision composition', () => {
  it('type decisions (default) wires Fallback and exposes counters after a typed primary failure', async () => {
    const primary = new StubDecision(() => { throw new DecisionError('unavailable'); });
    const fallback = new StubDecision(() => decisionResult('IGNORE', 'fallback'));
    const runtime = createGlimmerRuntime({
      env: envFor(dataDir('decisions')),
      llm: new FakeLlm(),
      decisionPrimary: primary,
      decisionFallback: fallback,
    });
    expect(runtime).not.toBeNull();
    expect(runtime!.decision).toBeInstanceOf(FallbackDecisionEndpoint);

    const result = await runtime!.decision.classifyEvent({ event });
    expect(result).toMatchObject({ action: 'IGNORE', model: 'fallback' });
    expect(runtime!.getDecisionCounters()).toEqual({
      primary_ok: 0,
      primary_typed_fail_by_code: { unavailable: 1 },
      fallback_ok: 1,
      fallback_fail: 0,
    });
  });

  it('type generative-llm (GLIMMER_DECISION_TYPE=generative) is generative only, no counters', async () => {
    const runtime = createGlimmerRuntime({
      env: envFor(dataDir('generative'), { GLIMMER_DECISION_TYPE: 'generative' }),
      llm: new FakeLlm(),
      // Seams must be ignored for the generative-only type.
      decisionPrimary: new StubDecision(() => { throw new DecisionError('unavailable'); }),
    });
    expect(runtime).not.toBeNull();
    expect(runtime!.decision).not.toBeInstanceOf(FallbackDecisionEndpoint);
    expect(runtime!.getDecisionCounters()).toBeUndefined();

    const result = await runtime!.decision.classifyEvent({ event });
    expect(result.action).toBe('IGNORE');
  });

  it('decision and fakeDecisionEndpoint both short-circuit the composition', async () => {
    const fake = new StubDecision(() => decisionResult('PROCESS', 'injected'));
    const viaDecision = createGlimmerRuntime({
      env: envFor(dataDir('via-decision')), llm: new FakeLlm(), decision: fake,
    });
    expect(viaDecision!.decision).toBe(fake);
    expect(viaDecision!.getDecisionCounters()).toBeUndefined();
    viaDecision!.close();

    const viaFake = createGlimmerRuntime({
      env: envFor(dataDir('via-fake')), llm: new FakeLlm(), fakeDecisionEndpoint: fake,
    });
    expect(viaFake!.decision).toBe(fake);
    expect(viaFake!.getDecisionCounters()).toBeUndefined();
  });

  it('closed-port smoke: real decisions client fails typed and generative fallback answers', async () => {
    const runtime = createGlimmerRuntime({
      env: envFor(dataDir('closed-port'), {
        GLIMMER_DECISION_BASE_URL: 'http://127.0.0.1:1/v1',
        GLIMMER_DECISION_TIMEOUT_MS: '1000',
      }),
      llm: new FakeLlm(),
    });
    expect(runtime).not.toBeNull();
    expect(runtime!.decision).toBeInstanceOf(FallbackDecisionEndpoint);

    const result = await runtime!.decision.classifyEvent({ event });
    expect(result.action).toBe('IGNORE'); // from the fake-LLM generative fallback
    const counters = runtime!.getDecisionCounters();
    expect(counters).not.toBeUndefined();
    expect(counters!.fallback_ok).toBe(1);
    expect(counters!.primary_ok).toBe(0);
    expect(Object.keys(counters!.primary_typed_fail_by_code).length).toBe(1);
    expect(counters!.primary_typed_fail_by_code.unavailable).toBe(1);
  });
});
