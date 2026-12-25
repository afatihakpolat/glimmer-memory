import { describe, expect, it } from 'bun:test';
import { NoopEmbeddings } from './embeddings.js';
import { EmbeddingsUnavailableError } from './errors.js';

describe('NoopEmbeddings', () => {
  it('returns typed unavailability — no embeddings endpoint exists in Phase 1', async () => {
    await expect(new NoopEmbeddings().embed({ texts: ['hello'] }))
      .rejects.toMatchObject({ name: 'EmbeddingsUnavailableError', code: 'unavailable' });
    try {
      await new NoopEmbeddings().embed({ texts: ['SECRET-CONTENT'] });
    } catch (err) {
      expect(err).toBeInstanceOf(EmbeddingsUnavailableError);
      expect((err as Error).message).not.toContain('SECRET-CONTENT');
    }
  });
});
