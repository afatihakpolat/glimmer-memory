/**
 * FallbackDecisionEndpoint (task 9): primary-first routing, fallback
 * ONLY on typed DecisionError-family failures, codes-only counters.
 * Fakes only — no transport.
 */
import { describe, expect, it } from 'bun:test';
import type {
  ClassifyRelationInput, ClassifyRelationResult, DecisionEndpoint,
  DecisionRequest, DecisionResult, EnvelopeEvent, RouteQuestionInput,
  RouteQuestionResult,
} from '../../src/services/glimmer/contracts.js';
import { FallbackDecisionEndpoint } from '../../src/services/glimmer/endpoints/fallback.js';
import {
  DecisionError, DecisionNotConfiguredError, InvalidDecisionError,
  LlmUnavailableError,
} from '../../src/services/glimmer/endpoints/errors.js';

const event: EnvelopeEvent = {
  schema: 1, event_id: 'e1', project_id: 'p1', checkout_id: 'c1', head: 'abc',
  workspace_revision: 1, session_id: 's1', sequence: 1, agent: 'opencode',
  actor: 'user', kind: 'user_message', observed_at: '2026-12-25T00:00:00.000Z',
  content: 'Use SQLite for local storage.',
};
const req: DecisionRequest = { event };

function eventResult(action: DecisionResult['action'], model = 'fake'): DecisionResult {
  return { action, functions: [], scores: {}, model, schema_revision: 1, latency_ms: 1 };
}

const relationResult: ClassifyRelationResult = {
  relation: 'SUPPORTS', confidence: 0.9, model: 'fake', schema_revision: 1, latency_ms: 1,
};
const routeResult: RouteQuestionResult = {
  route: 'current', confidence: 0.9, model: 'fake', schema_revision: 1, latency_ms: 1,
};

type Handler = (kind: 'event' | 'relation' | 'route') => unknown;

/** Fake DecisionEndpoint recording calls; handler may return or throw. */
class FakeDecision implements DecisionEndpoint {
  calls: Array<'event' | 'relation' | 'route'> = [];
  constructor(private readonly handler: Handler) {}
  async classifyEvent(_req: DecisionRequest): Promise<DecisionResult> {
    this.calls.push('event');
    return this.handler('event') as DecisionResult;
  }
  async classifyRelation(_input: ClassifyRelationInput): Promise<ClassifyRelationResult> {
    this.calls.push('relation');
    return this.handler('relation') as ClassifyRelationResult;
  }
  async routeQuestion(_input: RouteQuestionInput): Promise<RouteQuestionResult> {
    this.calls.push('route');
    return this.handler('route') as RouteQuestionResult;
  }
}

function failing(error: unknown): Handler {
  return () => { throw error; };
}

describe('FallbackDecisionEndpoint.classifyEvent', () => {
  it('primary success: fallback never called, counters {primary_ok: 1}', async () => {
    const primary = new FakeDecision(() => eventResult('PROCESS', 'primary'));
    const fallback = new FakeDecision(() => eventResult('IGNORE', 'fallback'));
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    const result = await endpoint.classifyEvent(req);

    expect(result).toMatchObject({ action: 'PROCESS', model: 'primary' });
    expect(primary.calls).toEqual(['event']);
    expect(fallback.calls).toEqual([]);
    expect(endpoint.getCounters()).toEqual({
      primary_ok: 1,
      primary_typed_fail_by_code: {},
      fallback_ok: 0,
      fallback_fail: 0,
    });
  });

  it.each([
    ['InvalidDecisionError', new InvalidDecisionError('invalid_json'), 'invalid_json'],
    ['timeout DecisionError', new DecisionError('timeout'), 'timeout'],
    ['unavailable DecisionError', new DecisionError('unavailable'), 'unavailable'],
    ['http DecisionError', new DecisionError('http_503'), 'http_503'],
    ['DecisionNotConfiguredError', new DecisionNotConfiguredError(), 'not_configured'],
  ] as const)('primary %s: fallback result, counters by code', async (_label, error, code) => {
    const primary = new FakeDecision(failing(error));
    const fallback = new FakeDecision(() => eventResult('IGNORE', 'fallback'));
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    const result = await endpoint.classifyEvent(req);

    expect(result).toMatchObject({ action: 'IGNORE', model: 'fallback' });
    expect(primary.calls).toEqual(['event']);
    expect(fallback.calls).toEqual(['event']);
    expect(endpoint.getCounters()).toEqual({
      primary_ok: 0,
      primary_typed_fail_by_code: { [code]: 1 },
      fallback_ok: 1,
      fallback_fail: 0,
    });
  });

  it('both fail: fallback error propagates, fallback_fail counted', async () => {
    const fallbackError = new InvalidDecisionError('invalid_action');
    const primary = new FakeDecision(failing(new DecisionError('timeout')));
    const fallback = new FakeDecision(failing(fallbackError));
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    await expect(endpoint.classifyEvent(req)).rejects.toBe(fallbackError);
    expect(endpoint.getCounters()).toEqual({
      primary_ok: 0,
      primary_typed_fail_by_code: { timeout: 1 },
      fallback_ok: 0,
      fallback_fail: 1,
    });
  });

  it('primary untyped throw: propagates, NO fallback call', async () => {
    const boom = new Error('boom — untyped');
    const primary = new FakeDecision(failing(boom));
    const fallback = new FakeDecision(() => eventResult('IGNORE', 'fallback'));
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    await expect(endpoint.classifyEvent(req)).rejects.toBe(boom);
    expect(fallback.calls).toEqual([]);
    expect(endpoint.getCounters()).toEqual({
      primary_ok: 0,
      primary_typed_fail_by_code: {},
      fallback_ok: 0,
      fallback_fail: 0,
    });
  });

  it('primary LlmUnavailableError (GlimmerError, not DecisionError): NO fallback', async () => {
    const unavailable = new LlmUnavailableError('timeout');
    const primary = new FakeDecision(failing(unavailable));
    const fallback = new FakeDecision(() => eventResult('IGNORE', 'fallback'));
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    await expect(endpoint.classifyEvent(req)).rejects.toBe(unavailable);
    expect(fallback.calls).toEqual([]);
    expect(endpoint.getCounters()).toEqual({
      primary_ok: 0,
      primary_typed_fail_by_code: {},
      fallback_ok: 0,
      fallback_fail: 0,
    });
  });

  it('fallback untyped throw after typed primary failure: counted as fallback_fail, propagates', async () => {
    const boom = new Error('fallback boom');
    const primary = new FakeDecision(failing(new DecisionError('unavailable')));
    const fallback = new FakeDecision(failing(boom));
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    await expect(endpoint.classifyEvent(req)).rejects.toBe(boom);
    expect(endpoint.getCounters()).toEqual({
      primary_ok: 0,
      primary_typed_fail_by_code: { unavailable: 1 },
      fallback_ok: 0,
      fallback_fail: 1,
    });
  });

  it('counters accumulate across calls and getCounters returns a snapshot copy', async () => {
    let primaryCalls = 0;
    const primary = new FakeDecision(() => {
      primaryCalls += 1;
      if (primaryCalls === 2) throw new DecisionError('timeout');
      return eventResult('PROCESS', 'primary');
    });
    const fallback = new FakeDecision(() => eventResult('IGNORE', 'fallback'));
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    await endpoint.classifyEvent(req);
    await endpoint.classifyEvent(req);
    await endpoint.classifyEvent(req);

    const snapshot = endpoint.getCounters();
    expect(snapshot).toEqual({
      primary_ok: 2,
      primary_typed_fail_by_code: { timeout: 1 },
      fallback_ok: 1,
      fallback_fail: 0,
    });
    // Mutating the snapshot must not corrupt internal state.
    snapshot.primary_ok = 999;
    snapshot.primary_typed_fail_by_code.timeout = 999;
    expect(endpoint.getCounters()).toEqual({
      primary_ok: 2,
      primary_typed_fail_by_code: { timeout: 1 },
      fallback_ok: 1,
      fallback_fail: 0,
    });
  });
});

describe('FallbackDecisionEndpoint other methods', () => {
  it('classifyRelation: typed primary failure routes to fallback', async () => {
    const primary = new FakeDecision(failing(new DecisionError('http_500')));
    const fallback = new FakeDecision(() => relationResult);
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    const result = await endpoint.classifyRelation({
      source_claim_id: 'a', candidate_claim_id: 'b',
    });

    expect(result).toBe(relationResult);
    expect(primary.calls).toEqual(['relation']);
    expect(fallback.calls).toEqual(['relation']);
    expect(endpoint.getCounters()).toEqual({
      primary_ok: 0,
      primary_typed_fail_by_code: { http_500: 1 },
      fallback_ok: 1,
      fallback_fail: 0,
    });
  });

  it('classifyRelation: primary success, fallback never called', async () => {
    const primary = new FakeDecision(() => relationResult);
    const fallback = new FakeDecision(() => relationResult);
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    await endpoint.classifyRelation({ source_claim_id: 'a', candidate_claim_id: 'b' });

    expect(fallback.calls).toEqual([]);
    expect(endpoint.getCounters().primary_ok).toBe(1);
  });

  it('routeQuestion: typed primary failure routes to fallback; untyped does not', async () => {
    const primary = new FakeDecision(failing(new InvalidDecisionError('invalid_route')));
    const fallback = new FakeDecision(() => routeResult);
    const endpoint = new FallbackDecisionEndpoint({ primary, fallback });

    const result = await endpoint.routeQuestion({ question: 'What is current?' });
    expect(result).toBe(routeResult);
    expect(endpoint.getCounters()).toMatchObject({
      primary_typed_fail_by_code: { invalid_route: 1 },
      fallback_ok: 1,
    });

    const boom = new Error('route boom');
    const endpoint2 = new FallbackDecisionEndpoint({
      primary: new FakeDecision(failing(boom)),
      fallback,
    });
    await expect(endpoint2.routeQuestion({ question: '?' })).rejects.toBe(boom);
    // Fallback was only called for the first (typed) case.
    expect(fallback.calls).toEqual(['route']);
  });
});
