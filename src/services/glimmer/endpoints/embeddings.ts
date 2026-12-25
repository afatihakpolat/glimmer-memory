/**
 * Embeddings: OpenAI-compatible `/v1/embeddings` client (LiteLLM :4000,
 * default `gemini-embedding-2`, 3072 dims probed live; `text-embedding-v4`
 * probed at 4096 dims, `gemini-embedding-001` at 3072 dims). Phase 1 had no endpoint (8104 returns 404); the
 * `NoopEmbeddings` fallback is retained for tests / explicit injection.
 *
 * - POST `{baseUrl}/embeddings` with `{model, input: texts}` only.
 * - No `Authorization` header unless an `apiKey` is explicitly supplied
 *   (composition passes `GLIMMER_EMBEDDING_API_KEY` only when set); the
 *   localhost LiteLLM proxy needs no key by default.
 * - `AbortController` timeout, typed `EmbeddingsUnavailableError` codes
 *   only (`timeout` / `unavailable` / `http_<status>` / `invalid_response`).
 * - Responses are sorted by `index` and validated: every entry present,
 *   every vector non-empty, finite, and of one consistent dimension.
 * - Texts are never logged and never appear in error messages.
 */
import type { EmbedRequest, EmbedResult, EmbeddingsEndpoint } from '../contracts.js';
import { EmbeddingsUnavailableError } from './errors.js';

export class NoopEmbeddings implements EmbeddingsEndpoint {
  async embed(_req: EmbedRequest): Promise<EmbedResult> {
    throw new EmbeddingsUnavailableError('unavailable');
  }
}

export interface OpenAiCompatibleEmbeddingsEndpointOptions {
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  /** Optional; when absent no Authorization header is sent. */
  apiKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 10_000;

interface EmbeddingDataEntry {
  index?: unknown;
  embedding?: unknown;
}

export class OpenAiCompatibleEmbeddingsEndpoint implements EmbeddingsEndpoint {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleEmbeddingsEndpointOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.apiKey = options.apiKey?.trim() ? options.apiKey.trim() : undefined;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async embed(req: EmbedRequest): Promise<EmbedResult> {
    const texts = req?.texts ?? [];
    const model = req.model ?? this.model;
    if (texts.length === 0) return { vectors: [], model };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
      response = await this.fetchImpl(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, input: texts }),
        signal: controller.signal,
      });
    } catch {
      throw new EmbeddingsUnavailableError(controller.signal.aborted ? 'timeout' : 'unavailable');
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      // Body is intentionally not read: it may echo request data.
      throw new EmbeddingsUnavailableError(`http_${response.status}`);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new EmbeddingsUnavailableError('invalid_response');
    }

    const data = (payload as { data?: unknown } | null)?.data;
    if (!Array.isArray(data) || data.length !== texts.length) {
      throw new EmbeddingsUnavailableError('invalid_response');
    }

    const entries: EmbeddingDataEntry[] = data;
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') throw new EmbeddingsUnavailableError('invalid_response');
      if (!Number.isInteger(entry.index)) throw new EmbeddingsUnavailableError('invalid_response');
      if (!Array.isArray(entry.embedding) || entry.embedding.length === 0) {
        throw new EmbeddingsUnavailableError('invalid_response');
      }
      if (!entry.embedding.every((v) => typeof v === 'number' && Number.isFinite(v))) {
        throw new EmbeddingsUnavailableError('invalid_response');
      }
    }
    const sorted = [...entries].sort((a, b) => (a.index as number) - (b.index as number));
    for (let i = 0; i < sorted.length; i += 1) {
      if (sorted[i]!.index !== i) throw new EmbeddingsUnavailableError('invalid_response');
    }
    const dims = (sorted[0]!.embedding as number[]).length;
    for (const entry of sorted) {
      if ((entry.embedding as number[]).length !== dims) throw new EmbeddingsUnavailableError('invalid_response');
    }

    const payloadModel = (payload as { model?: unknown } | null)?.model;
    return {
      vectors: sorted.map((entry) => [...(entry.embedding as number[])]),
      model: typeof payloadModel === 'string' && payloadModel ? payloadModel : model,
      dimensions: dims,
    };
  }
}
