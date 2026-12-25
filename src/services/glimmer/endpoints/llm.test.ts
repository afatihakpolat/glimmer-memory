import { describe, expect, it } from 'bun:test';
import { OpenAiCompatibleLlmEndpoint } from './llm.js';
import { LlmUnavailableError } from './errors.js';

function okResponse(content: unknown, finishReason = 'stop') {
  return Response.json({
    choices: [{ message: { content, reasoning_content: 'hidden' }, finish_reason: finishReason }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
}

function captureFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function endpoint(fetchImpl: typeof fetch) {
  return new OpenAiCompatibleLlmEndpoint({
    baseUrl: 'http://127.0.0.1:8104/v1',
    model: 'muse-glimmer-1.5-30b',
    fetchImpl,
  });
}

describe('OpenAiCompatibleLlmEndpoint', () => {
  it('POSTs to /chat/completions with system+user messages and never sends response_format', async () => {
    const { calls, fetchImpl } = captureFetch(() => okResponse('OK'));
    const result = await endpoint(fetchImpl).generate({
      role: 'decider', system: 'sys', user: 'Say OK.', maxTokens: 512,
    });
    expect(result.text).toBe('OK');
    expect(result.finish_reason).toBe('stop');
    expect(result.model).toBe('muse-glimmer-1.5-30b');
    expect(result.latency_ms).toBeGreaterThanOrEqual(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://127.0.0.1:8104/v1/chat/completions');
    const body = JSON.parse(String(calls[0]!.init?.body));
    expect(body).not.toHaveProperty('response_format');
    expect(body.model).toBe('muse-glimmer-1.5-30b');
    expect(body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Say OK.' },
    ]);
    expect(body.max_tokens).toBe(512);
  });

  it('raises maxTokens below the role floor (decider 512, writer/verifier/researcher/observer 1024)', async () => {
    const { calls, fetchImpl } = captureFetch(() => okResponse('x'));
    const client = endpoint(fetchImpl);
    await client.generate({ role: 'decider', system: 's', user: 'u', maxTokens: 16 });
    await client.generate({ role: 'writer', system: 's', user: 'u', maxTokens: 16 });
    await client.generate({ role: 'researcher', system: 's', user: 'u', maxTokens: 512 });
    await client.generate({ role: 'verifier', system: 's', user: 'u', maxTokens: 2048 });
    const sent = calls.map((c) => JSON.parse(String(c.init?.body)).max_tokens);
    expect(sent).toEqual([512, 1024, 1024, 2048]);
  });

  it('respects a configurable floor override', async () => {
    const { calls, fetchImpl } = captureFetch(() => okResponse('x'));
    const client = new OpenAiCompatibleLlmEndpoint({
      baseUrl: 'http://127.0.0.1:8104/v1/', model: 'm', fetchImpl,
      minMaxTokensByRole: { decider: 256 },
    });
    await client.generate({ role: 'decider', system: 's', user: 'u', maxTokens: 16 });
    expect(calls[0]!.url).toBe('http://127.0.0.1:8104/v1/chat/completions');
    expect(JSON.parse(String(calls[0]!.init?.body)).max_tokens).toBe(256);
  });

  it('maps content:null to a typed, content-free LlmUnavailableError', async () => {
    const { fetchImpl } = captureFetch(() => okResponse(null, 'length'));
    await expect(endpoint(fetchImpl).generate({
      role: 'decider', system: 'secret-system', user: 'secret-user', maxTokens: 512,
    })).rejects.toMatchObject({ name: 'LlmUnavailableError', code: 'null_content' });
    try {
      await endpoint(fetchImpl).generate({ role: 'decider', system: 'secret-system', user: 'secret-user', maxTokens: 512 });
    } catch (err) {
      expect((err as Error).message).not.toContain('secret');
    }
  });

  it('maps HTTP errors to http_<status> without reading the body', async () => {
    const { fetchImpl } = captureFetch(() => new Response('SECRET-BODY', { status: 400 }));
    try {
      await endpoint(fetchImpl).generate({ role: 'decider', system: 's', user: 'u', maxTokens: 512 });
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(LlmUnavailableError);
      expect((err as LlmUnavailableError).code).toBe('http_400');
      expect((err as Error).message).not.toContain('SECRET-BODY');
    }
  });

  it('maps fetch rejection to unavailable and abort to timeout', async () => {
    const failing = (async () => { throw new TypeError('down'); }) as unknown as typeof fetch;
    await expect(endpoint(failing).generate({
      role: 'decider', system: 's', user: 'u', maxTokens: 512,
    })).rejects.toMatchObject({ code: 'unavailable' });

    // A fetch that only rejects when its signal aborts.
    const aborting = (async (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })) as typeof fetch;
    const client = new OpenAiCompatibleLlmEndpoint({
      baseUrl: 'http://127.0.0.1:8104/v1', model: 'm', timeoutMs: 10, fetchImpl: aborting,
    });
    await expect(client.generate({
      role: 'decider', system: 's', user: 'u', maxTokens: 512,
    })).rejects.toMatchObject({ code: 'timeout' });
  });

  it('maps malformed JSON and empty content to typed errors', async () => {
    const badJson = captureFetch(() => new Response('{nope', { status: 200 }));
    await expect(endpoint(badJson.fetchImpl).generate({
      role: 'decider', system: 's', user: 'u', maxTokens: 512,
    })).rejects.toMatchObject({ code: 'invalid_response' });

    const empty = captureFetch(() => okResponse(''));
    await expect(endpoint(empty.fetchImpl).generate({
      role: 'decider', system: 's', user: 'u', maxTokens: 512,
    })).rejects.toMatchObject({ code: 'null_content' });
  });
});
