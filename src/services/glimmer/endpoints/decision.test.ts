import { describe, expect, it } from 'bun:test';
import { GenerativeDecisionEndpoint } from './decision.js';
import { InvalidDecisionError, LlmUnavailableError } from './errors.js';
import type { DecisionRequest, EnvelopeEvent, LlmEndpoint, LlmGenerateRequest, LlmGenerateResult } from '../contracts.js';

function stubLlm(text: string | ((req: LlmGenerateRequest) => LlmGenerateResult), opts: { fail?: boolean } = {}): LlmEndpoint {
  return {
    async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
      if (opts.fail) throw new LlmUnavailableError('unavailable');
      const result = typeof text === 'function' ? text(req) : { text, finish_reason: 'stop', latency_ms: 7 };
      return { model: 'muse-glimmer-1.5-30b', ...result };
    },
  };
}

const event: EnvelopeEvent = {
  schema: 1, event_id: 'e1', project_id: 'p1', checkout_id: 'c1', head: 'abc',
  workspace_revision: 3, session_id: 's1', sequence: 1, agent: 'opencode',
  actor: 'user', kind: 'user_message', observed_at: '2026-12-25T00:00:00.000Z',
  content: 'Use SQLite for local storage.',
};
const req: DecisionRequest = { event };

describe('GenerativeDecisionEndpoint.classifyEvent', () => {
  it('parses strict JSON and returns a validated DecisionResult', async () => {
    const endpoint = new GenerativeDecisionEndpoint({
      llm: stubLlm('{"action":"PROCESS","functions":["decision"],"scores":{"decision":0.9}}'),
    });
    const result = await endpoint.classifyEvent(req);
    expect(result).toEqual({
      action: 'PROCESS', functions: ['decision'], scores: { decision: 0.9 },
      model: 'muse-glimmer-1.5-30b', schema_revision: 1, latency_ms: 7,
    });
  });

  it('accepts boundary scores 0 and 1 for known function keys', async () => {
    const endpoint = new GenerativeDecisionEndpoint({
      llm: stubLlm('{"action":"PROCESS","functions":["decision","failure"],"scores":{"decision":0,"failure":1}}'),
    });
    await expect(endpoint.classifyEvent(req)).resolves.toMatchObject({
      scores: { decision: 0, failure: 1 },
    });
  });

  it('tolerates fences and surrounding prose around the JSON object', async () => {
    const endpoint = new GenerativeDecisionEndpoint({
      llm: stubLlm('Here you go:\n```json\n{"action":"IGNORE","functions":[],"scores":{}}\n```'),
    });
    await expect(endpoint.classifyEvent(req)).resolves.toMatchObject({ action: 'IGNORE', functions: [] });
  });

  it('rejects invalid action, functions, scores, extra fields and non-JSON', async () => {
    const cases: Array<[string, string]> = [
      ['{"action":"MAYBE","functions":[],"scores":{}}', 'invalid_action'],
      ['{"action":"IGNORE","functions":["telepathy"],"scores":{}}', 'invalid_functions'],
      ['{"action":"IGNORE","functions":[],"scores":{"decision":"high"}}', 'invalid_scores'],
      // R2.1 counterexamples from verifier #33: unknown key / out-of-range.
      ['{"action":"PROCESS","functions":["decision"],"scores":{"banana":999}}', 'invalid_scores'],
      ['{"action":"PROCESS","functions":["decision"],"scores":{"decision":-5}}', 'invalid_scores'],
      ['{"action":"PROCESS","functions":["decision"],"scores":{"decision":1.01}}', 'invalid_scores'],
      ['{"action":"IGNORE","functions":[],"scores":{},"surprise":1}', 'unexpected_field'],
      ['not json at all', 'invalid_json'],
    ];
    for (const [text, code] of cases) {
      const endpoint = new GenerativeDecisionEndpoint({ llm: stubLlm(text) });
      await expect(endpoint.classifyEvent(req)).rejects.toMatchObject({ name: 'InvalidDecisionError', code });
    }
  });

  it('propagates LlmUnavailableError instead of masking it as invalid JSON', async () => {
    const endpoint = new GenerativeDecisionEndpoint({ llm: stubLlm('', { fail: true }) });
    await expect(endpoint.classifyEvent(req)).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('calls the LLM with the decider role and no generation budget (amendment 8)', async () => {
    let seen: LlmGenerateRequest | undefined;
    const endpoint = new GenerativeDecisionEndpoint({
      llm: stubLlm((r) => { seen = r; return { text: '{"action":"ACCUMULATE","functions":[],"scores":{}}', finish_reason: 'stop', latency_ms: 1 }; }),
    });
    await endpoint.classifyEvent(req);
    expect(seen!.role).toBe('decider');
    expect(seen).not.toHaveProperty('maxTokens');
    expect(seen!.maxTokens).toBeUndefined();
  });
});

describe('GenerativeDecisionEndpoint.classifyRelation / routeQuestion', () => {
  it('validates relation and route results, including confidence range', async () => {
    const relations = new GenerativeDecisionEndpoint({
      llm: stubLlm('{"relation":"SUPERSEDES","confidence":0.8}'),
    });
    await expect(relations.classifyRelation({ source_claim_id: 'a', candidate_claim_id: 'b' }))
      .resolves.toMatchObject({ relation: 'SUPERSEDES', confidence: 0.8 });

    const badConfidence = new GenerativeDecisionEndpoint({
      llm: stubLlm('{"relation":"NONE","confidence":1.5}'),
    });
    await expect(badConfidence.classifyRelation({ source_claim_id: 'a', candidate_claim_id: 'b' }))
      .rejects.toMatchObject({ code: 'invalid_confidence' });

    const badRelation = new GenerativeDecisionEndpoint({
      llm: stubLlm('{"relation":"KINDA","confidence":0.5}'),
    });
    await expect(badRelation.classifyRelation({ source_claim_id: 'a', candidate_claim_id: 'b' }))
      .rejects.toBeInstanceOf(InvalidDecisionError);

    const route = new GenerativeDecisionEndpoint({
      llm: stubLlm('{"route":"history","confidence":0.7}'),
    });
    await expect(route.routeQuestion({ question: 'Why did we move away from X?' }))
      .resolves.toMatchObject({ route: 'history', confidence: 0.7 });

    const badRoute = new GenerativeDecisionEndpoint({
      llm: stubLlm('{"route":"auto","confidence":0.7}'),
    });
    await expect(badRoute.routeQuestion({ question: 'q' }))
      .rejects.toMatchObject({ code: 'invalid_route' });
  });
});

// HttpDecisionEndpoint tests retired in Phase 2 Step A (task 8): the
// provisional stub was removed from decision.ts. Its replacement,
// DecisionsDecisionEndpoint, is covered by decisions.test.ts.

