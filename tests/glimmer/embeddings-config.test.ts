import { describe, expect, it } from 'bun:test';
import { GlimmerConfigError, loadGlimmerConfig } from '../../src/services/glimmer/config.js';

describe('loadGlimmerConfig embeddings', () => {
  it('defaults to LiteLLM :4000 gemini-embedding-2, 10s', () => {
    expect(loadGlimmerConfig({ GLIMMER_DATA_DIR: '/tmp/glimmer-test' }).embeddings).toEqual({
      baseUrl: 'http://127.0.0.1:4000/v1',
      model: 'gemini-embedding-2',
      timeoutMs: 10_000,
    });
  });

  it('applies embedding env overrides and strips trailing slashes', () => {
    const config = loadGlimmerConfig({
      GLIMMER_EMBEDDING_BASE_URL: 'http://127.0.0.1:4000/v1/',
      GLIMMER_EMBEDDING_MODEL: 'gemini-embedding-001',
      GLIMMER_EMBEDDING_TIMEOUT_MS: '2500',
    });
    expect(config.embeddings).toEqual({
      baseUrl: 'http://127.0.0.1:4000/v1',
      model: 'gemini-embedding-001',
      timeoutMs: 2_500,
    });
  });

  it('fails fast on invalid embedding timeout with a content-free code', () => {
    for (const raw of ['0', '-5', 'not-a-number', 'SECRET-TIMEOUT']) {
      try {
        loadGlimmerConfig({ GLIMMER_EMBEDDING_TIMEOUT_MS: raw });
        throw new Error('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(GlimmerConfigError);
        expect((err as GlimmerConfigError).code).toBe('invalid_embedding_timeout');
        expect((err as Error).message).not.toContain('SECRET');
        expect((err as Error).message).not.toContain(raw);
      }
    }
  });
});
