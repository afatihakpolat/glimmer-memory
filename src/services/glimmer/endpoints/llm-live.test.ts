import { describe, expect, it } from 'bun:test';
import { OpenAiCompatibleLlmEndpoint } from './llm.js';
import { LlmUnavailableError } from './errors.js';

/**
 * ONE live smoke against the local 8104 endpoint (synthetic prompt only,
 * no `max_tokens` — amendment 8: generation runs to the model's own
 * stopping/context bounds).
 * If the endpoint is down, this test records a skip instead of failing;
 * the mock-transport suite (llm.test.ts) remains the acceptance evidence.
 */
describe('live smoke vs 127.0.0.1:8104', () => {
  it('returns non-null content for a tiny synthetic prompt without max_tokens', async () => {
    const client = new OpenAiCompatibleLlmEndpoint({
      baseUrl: 'http://127.0.0.1:8104/v1',
      model: 'muse-glimmer-1.5-30b',
      timeoutMs: 30_000,
    });
    let result: Awaited<ReturnType<typeof client.generate>> | null = null;
    try {
      result = await client.generate({
        role: 'decider',
        system: 'Reply with OK only.',
        user: 'Say OK.',
      });
    } catch (err) {
      if (err instanceof LlmUnavailableError) {
        console.log(`[live-smoke] skipped: endpoint unavailable (${err.code})`);
        expect(true).toBe(true);
        return;
      }
      throw err;
    }
    expect(result!.text.trim().length).toBeGreaterThan(0);
    expect(result!.finish_reason).toBe('stop');
  });
});
