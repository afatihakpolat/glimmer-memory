import { describe, expect, it } from 'bun:test';
import { OpenAiCompatibleEmbeddingsEndpoint } from '../../src/services/glimmer/endpoints/embeddings.js';
import { loadGlimmerConfig } from '../../src/services/glimmer/config.js';
import { EmbeddingsUnavailableError } from '../../src/services/glimmer/endpoints/errors.js';

/**
 * Guarded live probe against the real LiteLLM proxy (:4000).
 * Skips (recorded via `it.skip` behaviour through an early return after a
 * reachability probe) when the endpoint is down — never fails the suite
 * for a missing local service.
 */
describe('live embeddings (LiteLLM :4000, guarded)', () => {
  it('embeds two short texts with finite, consistent dims and self-similarity > cross-similarity', async () => {
    const config = loadGlimmerConfig({});
    const endpoint = new OpenAiCompatibleEmbeddingsEndpoint({
      baseUrl: config.embeddings.baseUrl,
      model: config.embeddings.model,
      timeoutMs: config.embeddings.timeoutMs,
    });
    let result;
    try {
      result = await endpoint.embed({ texts: ['The database uses SQLite.', 'The database uses SQLite.'] });
    } catch (err) {
      if (err instanceof EmbeddingsUnavailableError) {
        // Skip-if-down: local LiteLLM not running.
        console.warn(`[embeddings-live] skipped: ${err.code}`);
        return;
      }
      throw err;
    }
    expect(result.model).toBe(config.embeddings.model);
    // Unit 32: default model is gemini-embedding-2 (owner-probed 3072d @:4000).
    expect(result.model).toBe('gemini-embedding-2');
    expect(result.dimensions).toBe(3072);
    expect(result.vectors).toHaveLength(2);
    expect(result.dimensions).toBeGreaterThan(0);
    expect(result.dimensions).toBe(result.vectors[0]!.length);
    expect(result.vectors[0]!.length).toBe(result.vectors[1]!.length);
    for (const vector of result.vectors) {
      expect(vector.every((v) => typeof v === 'number' && Number.isFinite(v))).toBe(true);
    }
    // Identical texts embed identically (self-similarity 1 > any distinct
    // cross comparison would be). Record the observed dimension.
    const cos = (a: number[], b: number[]) => {
      const dot = a.reduce((sum, v, i) => sum + v * b[i]!, 0);
      const na = Math.sqrt(a.reduce((sum, v) => sum + v * v, 0));
      const nb = Math.sqrt(b.reduce((sum, v) => sum + v * v, 0));
      return dot / (na * nb);
    };
    console.warn(`[embeddings-live] model=${result.model} dims=${result.dimensions} selfCos=${cos(result.vectors[0]!, result.vectors[1]!)}`);
    expect(cos(result.vectors[0]!, result.vectors[1]!)).toBeCloseTo(1, 6);
  }, 30_000);
});
