/**
 * Embeddings (Phase 1: none).
 *
 * The 8104 endpoint returns 404 for `/v1/embeddings` (Phase 0 report
 * section 4.4) and Scope v2 amendment 1 defers embeddings to Phase 3.
 * Phase 1 retrieval is FTS5 + exact identifier + graph only. The
 * interface is defined so a real endpoint can plug in by config later;
 * until then NoopEmbeddings reports typed unavailability and callers
 * must degrade (never fall back to another provider).
 */
import type { EmbedRequest, EmbedResult, EmbeddingsEndpoint } from '../contracts.js';
import { EmbeddingsUnavailableError } from './errors.js';

export class NoopEmbeddings implements EmbeddingsEndpoint {
  async embed(_req: EmbedRequest): Promise<EmbedResult> {
    throw new EmbeddingsUnavailableError('unavailable');
  }
}
