/**
 * Guarded live smoke against the local :4000 decisions endpoint
 * (model `gemini-decision-2`, POST /v1/decisions). Synthetic events
 * only. If the endpoint is down — or a call fails typedly — each test
 * records a skip and passes; the mock-transport suite
 * (src/services/glimmer/endpoints/decisions.test.ts) remains the
 * acceptance evidence. Never sends secrets.
 */
import { describe, expect, it } from 'bun:test';
import type { DecisionRequest, EnvelopeEvent } from '../../src/services/glimmer/contracts.js';
import {
  DecisionsDecisionEndpoint, buildEventQuestions,
} from '../../src/services/glimmer/endpoints/decisions.js';
import { DecisionError } from '../../src/services/glimmer/endpoints/errors.js';

const BASE_URL = 'http://127.0.0.1:4000/v1';
const MODEL = 'gemini-decision-2';

function makeEvent(event_id: string, content: string): EnvelopeEvent {
  return {
    schema: 1, event_id, project_id: 'p-live', checkout_id: 'c-live', head: null,
    workspace_revision: 1, session_id: 's-live', sequence: 1, agent: 'opencode',
    actor: 'user', kind: 'user_message', observed_at: new Date().toISOString(), content,
  };
}

async function endpointUp(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const response = await fetch(`${BASE_URL}/models`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function client() {
  return new DecisionsDecisionEndpoint({
    baseUrl: BASE_URL, model: MODEL, timeoutMs: 15_000,
  });
}

describe('decisions live smoke (127.0.0.1:4000, gemini-decision-2)', () => {
  it('correction event -> PROCESS with a high explicit_correction probability', async () => {
    if (!(await endpointUp())) {
      console.log('[decisions-live] endpoint 127.0.0.1:4000 down — skipping live smoke');
      expect(true).toBe(true);
      return;
    }
    const req: DecisionRequest = {
      event: makeEvent('live-correction', 'Correction: do not use Postgres. Use SQLite for local storage instead.'),
    };
    try {
      const result = await client().classifyEvent(req);
      expect(result.action).toBe('PROCESS');
      expect(result.scores.decision ?? 0).toBeGreaterThanOrEqual(0.5);

      const raw = await client().requestDecisions({
        model: MODEL,
        input: JSON.stringify({
          actor: req.event.actor, kind: req.event.kind, agent: req.event.agent,
          content: req.event.content, tool: null,
        }),
        questions: buildEventQuestions(),
      });
      const explicit = raw.answers.find((a) => a.name === 'explicit_correction');
      expect(explicit?.type).toBe('predicate');
      expect(typeof explicit?.probability).toBe('number');
      expect(explicit!.probability as number).toBeGreaterThanOrEqual(0.5);
    } catch (err) {
      if (err instanceof DecisionError) {
        console.log(`[decisions-live] skipped: endpoint call failed (${err.code})`);
        return;
      }
      throw err;
    }
  }, 60_000);

  it('routine listing noise -> IGNORE', async () => {
    if (!(await endpointUp())) {
      console.log('[decisions-live] endpoint 127.0.0.1:4000 down — skipping live smoke');
      expect(true).toBe(true);
      return;
    }
    try {
      const result = await client().classifyEvent({
        event: makeEvent('live-noise', 'ls -la'),
      });
      expect(result.action).toBe('IGNORE');
    } catch (err) {
      if (err instanceof DecisionError) {
        console.log(`[decisions-live] skipped: endpoint call failed (${err.code})`);
        return;
      }
      throw err;
    }
  }, 60_000);
});
