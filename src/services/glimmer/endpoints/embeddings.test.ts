import { describe, expect, it } from 'bun:test';
import { NoopEmbeddings, OpenAiCompatibleEmbeddingsEndpoint } from './embeddings.js';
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

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('OpenAiCompatibleEmbeddingsEndpoint', () => {
  it('POSTs {model, input} to {baseUrl}/embeddings, sorts by index, sends no auth header', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init! });
      return jsonResponse(200, {
        model: 'text-embedding-v4',
        data: [
          { index: 1, embedding: [0.2, 0.3] },
          { index: 0, embedding: [0.1, 0.2] },
        ],
      });
    }) as unknown as typeof fetch;
    const endpoint = new OpenAiCompatibleEmbeddingsEndpoint({
      baseUrl: 'http://127.0.0.1:4000/v1/', model: 'text-embedding-v4', timeoutMs: 1_000, fetchImpl,
    });
    const result = await endpoint.embed({ texts: ['first SECRET', 'second'] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://127.0.0.1:4000/v1/embeddings');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      model: 'text-embedding-v4', input: ['first SECRET', 'second'],
    });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(result).toEqual({ vectors: [[0.1, 0.2], [0.2, 0.3]], model: 'text-embedding-v4', dimensions: 2 });
  });

  it('sends a Bearer header only when an apiKey is explicitly supplied', async () => {
    let headers: Record<string, string> = {};
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      headers = init!.headers as Record<string, string>;
      return jsonResponse(200, { data: [{ index: 0, embedding: [1] }] });
    }) as unknown as typeof fetch;
    await new OpenAiCompatibleEmbeddingsEndpoint({
      baseUrl: 'http://127.0.0.1:4000/v1', model: 'm', apiKey: 'test-key', fetchImpl,
    }).embed({ texts: ['x'] });
    expect(headers.Authorization).toBe('Bearer test-key');
  });

  it('empty input returns [] without calling fetch', async () => {
    let called = false;
    const fetchImpl = (async () => { called = true; throw new Error('must not be called'); }) as unknown as typeof fetch;
    const result = await new OpenAiCompatibleEmbeddingsEndpoint({
      baseUrl: 'http://127.0.0.1:4000/v1', model: 'text-embedding-v4', fetchImpl,
    }).embed({ texts: [] });
    expect(result).toEqual({ vectors: [], model: 'text-embedding-v4' });
    expect(called).toBe(false);
  });

  it('rejects inconsistent dims and non-finite vectors as invalid_response, content-free', async () => {
    const badBodies = [
      { data: [{ index: 0, embedding: [0.1, 0.2] }, { index: 1, embedding: [0.1] }] },
      { data: [{ index: 0, embedding: [0.1, Number.NaN] }] },
      { data: [{ index: 1, embedding: [0.1] }] },
      { data: [{ index: 0, embedding: [] }] },
    ];
    for (const body of badBodies) {
      const fetchImpl = (async () => jsonResponse(200, body)) as unknown as typeof fetch;
      await expect(new OpenAiCompatibleEmbeddingsEndpoint({
        baseUrl: 'http://127.0.0.1:4000/v1', model: 'm', fetchImpl,
      }).embed({ texts: ['SECRET-CONTENT', 'x'].slice(0, Array.isArray((body as any).data) ? (body as any).data.length : 1) }))
        .rejects.toMatchObject({ name: 'EmbeddingsUnavailableError', code: 'invalid_response' });
    }
  });

  it('maps non-2xx to http_<status>', async () => {
    const fetchImpl = (async () => jsonResponse(503, { error: 'SECRET-BODY' })) as unknown as typeof fetch;
    try {
      await new OpenAiCompatibleEmbeddingsEndpoint({
        baseUrl: 'http://127.0.0.1:4000/v1', model: 'm', fetchImpl,
      }).embed({ texts: ['SECRET-CONTENT'] });
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(EmbeddingsUnavailableError);
      expect((err as EmbeddingsUnavailableError).code).toBe('http_503');
      expect((err as Error).message).not.toContain('SECRET');
    }
  });

  it('maps an abort past timeoutMs to typed timeout', async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as unknown as typeof fetch;
    await expect(new OpenAiCompatibleEmbeddingsEndpoint({
      baseUrl: 'http://127.0.0.1:4000/v1', model: 'm', timeoutMs: 10, fetchImpl,
    }).embed({ texts: ['SECRET-CONTENT'] })).rejects.toMatchObject({
      name: 'EmbeddingsUnavailableError', code: 'timeout',
    });
  });

  it('maps a network failure to unavailable', async () => {
    const fetchImpl = (async () => { throw new Error('ECONNREFUSED SECRET'); }) as unknown as typeof fetch;
    await expect(new OpenAiCompatibleEmbeddingsEndpoint({
      baseUrl: 'http://127.0.0.1:4000/v1', model: 'm', fetchImpl,
    }).embed({ texts: ['SECRET-CONTENT'] })).rejects.toMatchObject({
      name: 'EmbeddingsUnavailableError', code: 'unavailable',
    });
  });
});
