import { describe, expect, it } from 'bun:test';
import {
  DECISION_ACTIONS, INFO_FUNCTIONS, RELATION_KINDS, ROUTE_KINDS,
  type DecisionRequest, type EnvelopeEvent,
} from '../contracts.js';
import {
  DECISION_FUNCTION_INSTRUCTIONS, DECISIONS_INSTRUCTION_TABLE_VERSION,
  DecisionsDecisionEndpoint, buildEventQuestions, buildRelationQuestions,
  buildRouteQuestions,
} from './decisions.js';
import { DecisionError, DecisionNotConfiguredError, InvalidDecisionError } from './errors.js';

const BASE_URL = 'http://127.0.0.1:4000/v1';

const event: EnvelopeEvent = {
  schema: 1, event_id: 'e1', project_id: 'p1', checkout_id: 'c1', head: 'abc',
  workspace_revision: 3, session_id: 's1', sequence: 1, agent: 'opencode',
  actor: 'user', kind: 'user_message', observed_at: '2026-12-25T00:00:00.000Z',
  content: 'Use SQLite for local storage.',
};
const req: DecisionRequest = { event };

function captureFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function endpoint(fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) {
  return new DecisionsDecisionEndpoint({
    baseUrl: BASE_URL, model: 'gemini-decision-1', fetchImpl, ...extra,
  } as ConstructorParameters<typeof DecisionsDecisionEndpoint>[0]);
}

function choiceAnswer(name: string, values: readonly string[], chosen: string, probs: Record<string, number>) {
  return {
    type: 'choice', name, choice: chosen,
    probabilities: values.map((value) => ({ value, probability: probs[value] ?? 0.1 })),
    confidence: probs[chosen] ?? 0.1,
  };
}

function predicateAnswer(name: string, probability: number) {
  return { type: 'predicate', name, probability };
}

/** Default valid classify_event answers: decision 0.9, failure 0.5 (the
 *  threshold boundary), question 0.49 (just below), rest 0.1, and a
 *  high explicit_correction that must NOT leak into scores/action. */
function defaultEventAnswers() {
  const scores: Record<string, number> = Object.fromEntries(INFO_FUNCTIONS.map((f) => [f, 0.1]));
  scores.decision = 0.9;
  scores.failure = 0.5;
  scores.question = 0.49;
  return [
    choiceAnswer('action', DECISION_ACTIONS, 'PROCESS', { IGNORE: 0.05, ACCUMULATE: 0.15, PROCESS: 0.7, INVESTIGATE: 0.1 }),
    ...INFO_FUNCTIONS.map((fn) => predicateAnswer(fn, scores[fn]!)),
    predicateAnswer('explicit_correction', 0.99),
  ];
}

function jsonResponse(answers: unknown[], extra: Record<string, unknown> = {}) {
  return Response.json({
    model: 'gemini/gemini-decision-1',
    answers,
    usage: { input_tokens: 42, output_tokens: 0, total_tokens: 42 },
    ...extra,
  });
}

describe('DecisionsDecisionEndpoint.classifyEvent', () => {
  it('makes ONE /decisions call with 15 questions in frozen order and maps answers', async () => {
    const { calls, fetchImpl } = captureFetch(() => jsonResponse(defaultEventAnswers()));
    const result = await endpoint(fetchImpl).classifyEvent(req);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE_URL}/decisions`);
    expect(calls[0]!.url).not.toContain('chat/completions');
    expect(calls[0]!.init?.method).toBe('POST');
    const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty('response_format');
    expect(String(calls[0]!.init?.body)).not.toContain('chat/completions');
    expect(body.model).toBe('gemini-decision-1');
    expect(JSON.parse(String(body.input))).toMatchObject({ actor: 'user', content: event.content });

    const questions = body.questions as Array<Record<string, unknown>>;
    expect(questions).toHaveLength(15);
    expect(questions.map((q) => q.name)).toEqual(['action', ...INFO_FUNCTIONS, 'explicit_correction']);
    expect(questions[0]).toMatchObject({ type: 'choice' });
    expect((questions[0]!.choices as Array<{ value: string }>).map((c) => c.value)).toEqual([...DECISION_ACTIONS]);
    for (let i = 0; i < INFO_FUNCTIONS.length; i += 1) {
      expect(questions[1 + i]).toMatchObject({
        type: 'predicate', name: INFO_FUNCTIONS[i], instructions: DECISION_FUNCTION_INSTRUCTIONS[INFO_FUNCTIONS[i]],
      });
    }
    expect(questions[14]).toMatchObject({ type: 'predicate', name: 'explicit_correction' });

    expect(result.action).toBe('PROCESS');
    expect(result.schema_revision).toBe(1);
    expect(result.model).toBe('gemini/gemini-decision-1');
    expect(result.latency_ms).toBeGreaterThanOrEqual(0);
    // 13 function scores only — explicit_correction (0.99) excluded.
    expect(Object.keys(result.scores)).toEqual([...INFO_FUNCTIONS]);
    expect(result.scores).not.toHaveProperty('explicit_correction');
    expect(result.scores.decision).toBe(0.9);
    expect(result.scores.failure).toBe(0.5);
    // >= threshold (0.5) in INFO_FUNCTIONS order; question 0.49 excluded.
    expect(result.functions).toEqual(['decision', 'failure']);
  });

  it('maps answers by name, not by position', async () => {
    const answers = [...defaultEventAnswers()].reverse();
    const { fetchImpl } = captureFetch(() => jsonResponse(answers));
    const result = await endpoint(fetchImpl).classifyEvent(req);
    expect(result.action).toBe('PROCESS');
    expect(result.scores.decision).toBe(0.9);
    expect(result.functions).toEqual(['decision', 'failure']);
  });

  it('normalises a trailing slash on baseUrl and honours a custom threshold', async () => {
    const { calls, fetchImpl } = captureFetch(() => jsonResponse(defaultEventAnswers()));
    const client = new DecisionsDecisionEndpoint({
      baseUrl: `${BASE_URL}/`, model: 'gemini-decision-1', functionThreshold: 0.9, fetchImpl,
    });
    const result = await client.classifyEvent(req);
    expect(calls[0]!.url).toBe(`${BASE_URL}/decisions`);
    expect(result.functions).toEqual(['decision']); // 0.9 >= 0.9; failure 0.5 out
  });

  it('rejects malformed answers with typed, content-free InvalidDecisionError', async () => {
    const mutate = (fn: (answers: Array<Record<string, unknown>>) => void): Array<Record<string, unknown>> => {
      const answers = structuredClone(defaultEventAnswers()) as Array<Record<string, unknown>>;
      fn(answers);
      return answers;
    };
    const cases: Array<[string, Array<Record<string, unknown>>, string]> = [
      ['refusal', mutate((a) => { a[0] = { type: 'refusal', name: 'action' }; }), 'refusal'],
      ['missing answer', mutate((a) => { a.pop(); }), 'answer_count_mismatch'],
      ['extra answer', mutate((a) => { a.push(predicateAnswer('bogus', 0.5)); }), 'answer_count_mismatch'],
      ['unexpected name', mutate((a) => { a[14] = predicateAnswer('bogus', 0.5); }), 'unexpected_answer'],
      ['duplicate name', mutate((a) => { a[14] = predicateAnswer('decision', 0.5); }), 'duplicate_answer'],
      ['unknown choice', mutate((a) => { (a[0] as { choice: string }).choice = 'MAYBE'; }), 'invalid_choice'],
      ['predicate out of range', mutate((a) => { a[1] = predicateAnswer('decision', 1.2); }), 'invalid_probability'],
      ['predicate negative', mutate((a) => { a[1] = predicateAnswer('decision', -0.1); }), 'invalid_probability'],
      // NaN cannot appear on the wire (JSON encodes it as null); the
      // finite/range check must still reject it.
      ['predicate null (NaN proxy)', mutate((a) => { a[1] = predicateAnswer('decision', null as unknown as number); }), 'invalid_probability'],
      ['wrong answer type', mutate((a) => { a[1] = { type: 'choice', name: 'decision', choice: 'yes', probabilities: [{ value: 'yes', probability: 0.5 }] }; }), 'invalid_answer_type'],
      ['probabilities missing', mutate((a) => { delete a[0]!.probabilities; }), 'invalid_probabilities'],
      ['action probabilities partial (1 of 4)', mutate((a) => { a[0]!.probabilities = [{ value: 'PROCESS', probability: 0.7 }]; }), 'invalid_probabilities'],
      // R1.1: explicit_correction is validated (then discarded), not ignored.
      ['explicit_correction out of range', mutate((a) => { a[14] = predicateAnswer('explicit_correction', 2); }), 'invalid_probability'],
      ['explicit_correction missing probability', mutate((a) => { delete a[14]!.probability; }), 'invalid_probability'],
      ['explicit_correction wrong type', mutate((a) => { a[14] = { type: 'choice', name: 'explicit_correction', choice: 'yes', probabilities: [{ value: 'yes', probability: 0.5 }], confidence: 0.5 }; }), 'invalid_answer_type'],
      ['probability entry out of range', mutate((a) => { (a[0]!.probabilities as Array<{ probability: number }>)[0]!.probability = 2; }), 'invalid_probability'],
      ['probability entry unknown value', mutate((a) => { (a[0]!.probabilities as Array<{ value: string }>)[0]!.value = 'NOPE'; }), 'invalid_probabilities'],
      ['duplicate probability value', mutate((a) => { (a[0]!.probabilities as Array<{ value: string }>)[1]!.value = (a[0]!.probabilities as Array<{ value: string }>)[0]!.value; }), 'duplicate_probability'],
    ];
    for (const [label, answers, code] of cases) {
      const { fetchImpl } = captureFetch(() => jsonResponse(answers));
      await expect(endpoint(fetchImpl).classifyEvent(req))
        .rejects.toMatchObject({ name: 'InvalidDecisionError', code })
        .catch((err) => { throw new Error(`${label}: ${String(err)}`); });
      try {
        await endpoint(fetchImpl).classifyEvent(req);
        throw new Error(`${label}: should have thrown`);
      } catch (err) {
        expect(err).toBeInstanceOf(InvalidDecisionError);
        expect((err as Error).message).not.toContain(event.content);
      }
    }
  });

  it('rejects non-JSON and non-envelope bodies', async () => {
    const badJson = captureFetch(() => new Response('{nope', { status: 200 }));
    await expect(endpoint(badJson.fetchImpl).classifyEvent(req))
      .rejects.toMatchObject({ name: 'InvalidDecisionError', code: 'invalid_json' });
    const noAnswers = captureFetch(() => Response.json({ model: 'x' }));
    await expect(endpoint(noAnswers.fetchImpl).classifyEvent(req))
      .rejects.toMatchObject({ code: 'invalid_shape' });
  });
});

describe('DecisionsDecisionEndpoint.classifyRelation', () => {
  it('asks one choice over RELATION_KINDS + NONE and maps confidence from probabilities', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      jsonResponse([choiceAnswer('relation', [...RELATION_KINDS, 'NONE'], 'SUPERSEDES', { SUPERSEDES: 0.82 })]));
    const result = await endpoint(fetchImpl).classifyRelation({
      source_claim_id: 'src', candidate_claim_id: 'cand',
      source_statement: 'We use Postgres.', candidate_statement: 'We use SQLite.',
    });
    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
    const questions = body.questions as Array<Record<string, unknown>>;
    expect(questions).toHaveLength(1);
    expect((questions[0]!.choices as Array<{ value: string }>).map((c) => c.value)).toEqual([...RELATION_KINDS, 'NONE']);
    expect(JSON.parse(String(body.input))).toMatchObject({
      source_claim_id: 'src', candidate_claim_id: 'cand',
      source_statement: 'We use Postgres.', candidate_statement: 'We use SQLite.',
    });
    expect(result).toMatchObject({ relation: 'SUPERSEDES', confidence: 0.82, schema_revision: 1 });
  });

  it('maps NONE and rejects unknown relations', async () => {
    const none = captureFetch(() =>
      jsonResponse([choiceAnswer('relation', [...RELATION_KINDS, 'NONE'], 'NONE', { NONE: 0.6 })]));
    await expect(endpoint(none.fetchImpl).classifyRelation({ source_claim_id: 'a', candidate_claim_id: 'b' }))
      .resolves.toMatchObject({ relation: 'NONE', confidence: 0.6 });

    const bad = captureFetch(() =>
      jsonResponse([choiceAnswer('relation', [...RELATION_KINDS, 'NONE'], 'KINDA', {})]));
    await expect(endpoint(bad.fetchImpl).classifyRelation({ source_claim_id: 'a', candidate_claim_id: 'b' }))
      .rejects.toMatchObject({ name: 'InvalidDecisionError', code: 'invalid_choice' });
  });

  it('rejects an incomplete probability set even when a confidence field is present', async () => {
    const { fetchImpl } = captureFetch(() => jsonResponse([{
      type: 'choice', name: 'relation', choice: 'RESOLVES',
      probabilities: [{ value: 'NONE', probability: 0.2 }], confidence: 0.71,
    }]));
    await expect(endpoint(fetchImpl).classifyRelation({ source_claim_id: 'a', candidate_claim_id: 'b' }))
      .rejects.toMatchObject({ name: 'InvalidDecisionError', code: 'invalid_probabilities' });
  });
});

describe('DecisionsDecisionEndpoint.routeQuestion', () => {
  it('asks one choice over ROUTE_KINDS and maps the route', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      jsonResponse([choiceAnswer('route', ROUTE_KINDS, 'history', { history: 0.77 })]));
    const result = await endpoint(fetchImpl).routeQuestion({ question: 'Why did we move away from Postgres?' });
    const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
    expect((body.questions as Array<Record<string, unknown>>).map((q) => q.name)).toEqual(['route']);
    expect(((body.questions as Array<Record<string, unknown>>)[0]!.choices as Array<{ value: string }>).map((c) => c.value))
      .toEqual([...ROUTE_KINDS]);
    expect(result).toMatchObject({ route: 'history', confidence: 0.77 });
  });

  it('rejects routes outside ROUTE_KINDS', async () => {
    const { fetchImpl } = captureFetch(() =>
      jsonResponse([choiceAnswer('route', ROUTE_KINDS, 'auto', {})]));
    await expect(endpoint(fetchImpl).routeQuestion({ question: 'q' }))
      .rejects.toMatchObject({ code: 'invalid_choice' });
  });

  it('rejects an incomplete probability set for route', async () => {
    const { fetchImpl } = captureFetch(() => jsonResponse([{
      type: 'choice', name: 'route', choice: 'current',
      probabilities: [{ value: 'current', probability: 0.9 }], confidence: 0.9,
    }]));
    await expect(endpoint(fetchImpl).routeQuestion({ question: 'q' }))
      .rejects.toMatchObject({ name: 'InvalidDecisionError', code: 'invalid_probabilities' });
  });
});

describe('DecisionsDecisionEndpoint transport', () => {
  it('maps non-2xx to http_<status> without reading the body', async () => {
    const unreadable = {
      ok: false, status: 500,
      json: async () => { throw new Error('BODY-READ-CANARY'); },
      text: async () => { throw new Error('BODY-READ-CANARY'); },
    } as unknown as Response;
    const { fetchImpl } = captureFetch(() => unreadable);
    try {
      await endpoint(fetchImpl).classifyEvent(req);
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(DecisionError);
      expect((err as DecisionError).code).toBe('http_500');
      expect((err as Error).message).not.toContain('BODY-READ-CANARY');
      expect((err as Error).message).not.toContain(event.content);
    }
  });

  it('maps fetch rejection to unavailable and abort to timeout', async () => {
    const failing = (async () => { throw new TypeError('down'); }) as unknown as typeof fetch;
    await expect(endpoint(failing).classifyEvent(req))
      .rejects.toMatchObject({ name: 'DecisionError', code: 'unavailable' });

    const aborting = (async (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })) as typeof fetch;
    await expect(endpoint(aborting, { timeoutMs: 10 }).classifyEvent(req))
      .rejects.toMatchObject({ code: 'timeout' });
  });

  it('throws DecisionNotConfiguredError for all methods without a baseUrl', async () => {
    const client = new DecisionsDecisionEndpoint();
    await expect(client.classifyEvent(req)).rejects.toBeInstanceOf(DecisionNotConfiguredError);
    await expect(client.classifyRelation({ source_claim_id: 'a', candidate_claim_id: 'b' }))
      .rejects.toMatchObject({ code: 'not_configured' });
    await expect(client.routeQuestion({ question: 'q' })).rejects.toMatchObject({ code: 'not_configured' });
  });

  it('validates constructor timeout and threshold content-free', () => {
    expect(() => new DecisionsDecisionEndpoint({ baseUrl: BASE_URL, timeoutMs: 0 }))
      .toThrowError('invalid_timeout');
    expect(() => new DecisionsDecisionEndpoint({ baseUrl: BASE_URL, functionThreshold: 1.5 }))
      .toThrowError('invalid_function_threshold');
  });
});

describe('DecisionsDecisionEndpoint.requestDecisions (raw)', () => {
  it('returns answers as received, including explicit_correction, plus usage/model', async () => {
    const { fetchImpl } = captureFetch(() => jsonResponse(defaultEventAnswers()));
    const response = await endpoint(fetchImpl).requestDecisions({
      model: 'gemini-decision-1', input: 'synthetic', questions: buildEventQuestions(),
    });
    expect(response.model).toBe('gemini/gemini-decision-1');
    expect(response.usage).toEqual({ input_tokens: 42, output_tokens: 0, total_tokens: 42 });
    const explicit = response.answers.find((a) => a.name === 'explicit_correction');
    expect(explicit?.probability).toBe(0.99);
  });

  it('returns refusals as-is (strict rejection is the classify* layer)', async () => {
    const { fetchImpl } = captureFetch(() => jsonResponse([{ type: 'refusal', name: 'action' }]));
    const response = await endpoint(fetchImpl).requestDecisions({
      model: 'gemini-decision-1', input: 'synthetic', questions: buildRelationQuestions(),
    });
    expect(response.answers[0]?.type).toBe('refusal');
  });

  it('rejects >128 questions and single-choice questions before any fetch', async () => {
    const { calls, fetchImpl } = captureFetch(() => jsonResponse([]));
    const tooMany = Array.from({ length: 129 }, (_, i) => ({
      type: 'predicate' as const, name: `q${i}`, instructions: 'x',
    }));
    await expect(endpoint(fetchImpl).requestDecisions({
      model: 'gemini-decision-1', input: 'synthetic', questions: tooMany,
    })).rejects.toMatchObject({ code: 'invalid_questions' });
    await expect(endpoint(fetchImpl).requestDecisions({
      model: 'gemini-decision-1', input: 'synthetic',
      questions: [{ type: 'choice', name: 'only', instructions: 'x', choices: [{ value: 'ONE' }] }],
    })).rejects.toMatchObject({ code: 'invalid_questions' });
    expect(calls).toHaveLength(0);
  });
});

describe('instruction table', () => {
  it('is versioned, frozen, and covers exactly INFO_FUNCTIONS in order', () => {
    expect(DECISIONS_INSTRUCTION_TABLE_VERSION).toBe('v1');
    expect(Object.keys(DECISION_FUNCTION_INSTRUCTIONS)).toEqual([...INFO_FUNCTIONS]);
    expect(Object.values(DECISION_FUNCTION_INSTRUCTIONS).every((v) => v.trim().length > 0)).toBe(true);
    expect(Object.isFrozen(DECISION_FUNCTION_INSTRUCTIONS)).toBe(true);
    expect(buildEventQuestions()).toHaveLength(15);
    expect(buildRelationQuestions()).toHaveLength(1);
    expect(buildRouteQuestions()).toHaveLength(1);
  });
});
