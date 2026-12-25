import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ZVEC_GREP_PINNED_VERSION,
  extractResultPaths,
  ZvecIndexingError,
  ZvecProtocolError,
  ZvecTimeoutError,
  ZvecUnavailableError,
  buildToolArguments,
  createDiscoverFiles,
  createZvecDiscoverFiles,
  isZvecError,
  parseJsonRpcResponseBody,
  withRgFallback,
  type FetchLike,
  type FetchResponseLike,
} from '../../src/services/glimmer/discovery/zvec.js';

let tempBase: string | null = null;

afterEach(() => {
  if (tempBase) {
    Bun.gc(true);
    rmSync(tempBase, { recursive: true, force: true });
    tempBase = null;
  }
});

function makeRoot(files: string[] = ['alpha.txt', 'beta.txt']): string {
  tempBase = mkdtempSync(path.join(tmpdir(), 'glimmer-zvec-'));
  const root = path.join(tempBase, 'ws');
  mkdirSync(root, { recursive: true });
  for (const file of files) writeFileSync(path.join(root, file), `content of ${file}\n`);
  return root;
}

function response(status: number, body: string, headers: Record<string, string> = {}): FetchResponseLike {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    headers: { get: (name: string) => lower.get(name.toLowerCase()) ?? null },
    text: async () => body,
  };
}

function sse(payload: unknown): string {
  return `data: \n\nid: 0\nretry: 3000\n\ndata: ${JSON.stringify(payload)}\n\n\n`;
}

interface MockState {
  version: string;
  initStatus?: number;
  failInit?: boolean;
  tools?: Array<Record<string, unknown>>;
  callResult?: unknown;
  callStatus?: number;
}

function defaultTools(): Array<Record<string, unknown>> {
  return [{
    name: 'zvec_grep_search',
    description: 'Search',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        query: { type: 'string' },
        limit: { type: 'integer' },
      },
      required: ['root'],
    },
  }];
}

/** Router mock: initialize (session sess-1) -> notification -> tools/list -> tools/call. */
function routeMock(state: MockState = {}): { fetchImpl: FetchLike; calls: Array<{ method: string; body: Record<string, unknown>; headers: Record<string, string> }> } {
  const calls: Array<{ method: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ method: String(body.method ?? ''), body, headers });
    switch (body.method) {
      case 'initialize': {
        if (state.failInit) throw new TypeError('fetch failed');
        if (state.initStatus && state.initStatus !== 200) return response(state.initStatus, 'boom');
        return response(200, sse({
          jsonrpc: '2.0', id: body.id,
          result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'zvec-grep', version: state.version ?? ZVEC_GREP_PINNED_VERSION } },
        }), { 'Mcp-Session-Id': 'sess-1' });
      }
      case 'notifications/initialized':
        return response(202, '');
      case 'tools/list':
        return response(200, sse({ jsonrpc: '2.0', id: body.id, result: { tools: state.tools ?? defaultTools() } }));
      case 'tools/call': {
        if (state.callStatus && state.callStatus !== 200) return response(state.callStatus, 'boom');
        const args = (body.params as Record<string, unknown>).arguments as Record<string, unknown>;
        const root = String(args.root ?? args.workspace ?? '');
        const result = state.callResult ?? {
          structuredContent: { results: [{ path: path.join(root, 'alpha.txt') }, { path: 'beta.txt' }] },
        };
        return response(200, sse({ jsonrpc: '2.0', id: body.id, result }));
      }
      default:
        return response(200, sse({ jsonrpc: '2.0', id: body.id, result: {} }));
    }
  };
  return { fetchImpl, calls };
}

describe('zvec discovery adapter (mock fetch)', () => {
  it('propagates the Mcp-Session-Id, caches init/tools, and returns relative paths', async () => {
    const root = makeRoot();
    const { fetchImpl, calls } = routeMock();
    const discover = createZvecDiscoverFiles({ fetchImpl });
    await expect(discover('marker', root)).resolves.toEqual(['alpha.txt', 'beta.txt']);
    await discover('marker', root);
    const init = calls.find((c) => c.method === 'initialize')!;
    expect((init.body.params as Record<string, unknown>).protocolVersion).toBe('2024-11-05');
    expect(((init.body.params as Record<string, unknown>).clientInfo as Record<string, unknown>).name).toBe('glimmer');
    expect(calls.filter((c) => c.method === 'notifications/initialized')).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'initialize')).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'tools/list')).toHaveLength(1);
    for (const call of calls.filter((c) => c.method !== 'initialize')) {
      expect(call.headers['Mcp-Session-Id']).toBe('sess-1');
    }
    const call = calls.find((c) => c.method === 'tools/call')!;
    expect((call.body.params as Record<string, unknown>).name).toBe('zvec_grep_search');
    expect(((call.body.params as Record<string, unknown>).arguments as Record<string, unknown>)).toEqual({ root, query: 'marker', limit: 20 });
  });

  it('builds tool arguments from the discovered schema (workspace/searchText)', async () => {
    const root = makeRoot();
    const { fetchImpl, calls } = routeMock({
      tools: [{
        name: 'workspace_search',
        inputSchema: {
          type: 'object',
          properties: { workspace: { type: 'string' }, searchText: { type: 'string' }, limit: { type: 'integer' } },
          required: ['workspace'],
        },
      }],
    });
    const discover = createZvecDiscoverFiles({ fetchImpl });
    await discover('needle', root);
    const call = calls.find((c) => c.method === 'tools/call')!;
    expect((call.body.params as Record<string, unknown>).name).toBe('workspace_search');
    expect(((call.body.params as Record<string, unknown>).arguments as Record<string, unknown>)).toEqual({ workspace: root, searchText: 'needle', limit: 20 });
    expect(() => buildToolArguments({ type: 'object', properties: { other: { type: 'string' } } }, 'q', root)).toThrow(ZvecProtocolError);
  });

  it('extracts real daemon #N path:line-line headers in rank order (D5)', () => {
    const text = [
      'freshness: possibly_stale status: possibly_stale results: served_from_current_index',
      '#1 glimmer-memory\\src\\services\\glimmer\\endpoints\\decisions.ts:127-127 symbol: [value] DECISIONS_INSTRUCTION_TABLE_VERSION',
      '127: DECISIONS_INSTRUCTION_TABLE_VERSION = \'v1\' as const',
      '#2 glimmer-memory\\docs\\decisions\\2026\\12\\decision_x.md:10-56 heading: Decisions',
    ].join('\n');
    expect(extractResultPaths({ content: [{ type: 'text', text }] })).toEqual([
      'glimmer-memory/src/services/glimmer/endpoints/decisions.ts',
      'glimmer-memory/docs/decisions/2026/12/decision_x.md',
    ]);
  });

  it('parses SSE split across data: lines and plain-JSON bodies', () => {
    const payload = { jsonrpc: '2.0', id: 7, result: { ok: true } };
    const json = JSON.stringify(payload);
    const split = `data: ${json.slice(0, 10)}\ndata: ${json.slice(10)}\n\n`;
    expect(parseJsonRpcResponseBody(split)).toEqual(payload);
    expect(parseJsonRpcResponseBody(JSON.stringify(payload))).toEqual(payload);
    expect(parseJsonRpcResponseBody('not json')).toBeNull();
  });

  it('rejects a version mismatch as typed unavailable (content-free)', async () => {
    const root = makeRoot();
    const { fetchImpl } = routeMock({ version: '0.2.0' });
    const discover = createZvecDiscoverFiles({ fetchImpl });
    const err = await discover('SECRET-QUERY-MARKER', root).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZvecUnavailableError);
    expect((err as ZvecUnavailableError).code).toBe('zvec_unavailable');
    expect((err as ZvecUnavailableError).reason).toBe('version_mismatch');
    expect((err as Error).message).not.toContain('SECRET-QUERY-MARKER');
    expect(isZvecError(err)).toBe(true);
  });

  it('maps status:indexing and isError tool results to typed errors', async () => {
    const root = makeRoot();
    const indexing = routeMock({
      callResult: { content: [{ type: 'text', text: JSON.stringify({ status: 'indexing' }) }] },
    });
    await expect(createZvecDiscoverFiles({ fetchImpl: indexing.fetchImpl })('q', root)).rejects.toBeInstanceOf(ZvecIndexingError);
    const notFound = routeMock({
      callResult: { isError: true, content: [{ type: 'text', text: 'error[ZG.ENGINE.NOT_FOUND]: no index' }] },
    });
    await expect(createZvecDiscoverFiles({ fetchImpl: notFound.fetchImpl })('q', root)).rejects.toBeInstanceOf(ZvecUnavailableError);
    const httpFail = routeMock({ initStatus: 500 });
    await expect(createZvecDiscoverFiles({ fetchImpl: httpFail.fetchImpl })('q', root)).rejects.toBeInstanceOf(ZvecUnavailableError);
    const down = routeMock({ failInit: true });
    await expect(createZvecDiscoverFiles({ fetchImpl: down.fetchImpl })('q', root)).rejects.toBeInstanceOf(ZvecUnavailableError);
  });

  it('extracts paths from content text JSON and dedupes + caps at 20', async () => {
    const files = Array.from({ length: 25 }, (_, i) => `f${String(i).padStart(2, '0')}.txt`);
    const root = makeRoot(files);
    const { fetchImpl } = routeMock({
      callResult: {
        content: [{
          type: 'text',
          text: JSON.stringify({ results: [...files, files[0]].map((f) => ({ path: path.join(root, f) })) }),
        }],
      },
    });
    const found = await createZvecDiscoverFiles({ fetchImpl })('q', root);
    expect(found).toHaveLength(20);
    expect(found[0]).toBe('f00.txt');
    expect(new Set(found).size).toBe(20);
  });

  it('filters ../ escapes and symlink escapes, keeping inside paths', async () => {
    const root = makeRoot(['inside.txt']);
    const outside = path.join(tempBase!, 'outside.txt');
    writeFileSync(outside, 'outside\n');
    let symlinkCreated = false;
    try {
      symlinkSync(outside, path.join(root, 'link.txt'), 'file');
      symlinkCreated = true;
    } catch {
      console.log('[zvec.test] symlink creation unavailable on this host — lexical checks only');
    }
    const { fetchImpl } = routeMock({
      callResult: {
        structuredContent: {
          results: [
            { path: 'inside.txt' },
            { path: '../outside.txt' },
            { path: outside },
            { path: path.join(root, 'link.txt') },
          ],
        },
      },
    });
    const found = await createZvecDiscoverFiles({ fetchImpl })('q', root);
    expect(found).toEqual(['inside.txt']);
    if (symlinkCreated) expect(found).not.toContain('link.txt');
  });

  it('times out typedly when fetch aborts on the signal and when it ignores the signal', async () => {
    const root = makeRoot();
    const aborting: FetchLike = async (_url, init) => {
      const method = (JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>).method;
      if (method === 'tools/call') {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      return routeMock().fetchImpl(_url, init);
    };
    await expect(createZvecDiscoverFiles({ fetchImpl: aborting, searchTimeoutMs: 30 })('q', root)).rejects.toBeInstanceOf(ZvecTimeoutError);

    const hanging: FetchLike = async (_url, init) => {
      const method = (JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>).method;
      if (method === 'tools/call') return new Promise<never>(() => { /* never settles */ });
      return routeMock().fetchImpl(_url, init);
    };
    await expect(createZvecDiscoverFiles({ fetchImpl: hanging, searchTimeoutMs: 30 })('q', root)).rejects.toBeInstanceOf(ZvecTimeoutError);
  });

  it('withRgFallback falls back only on typed zvec errors', async () => {
    const fallback = async () => ['fallback.txt'];
    for (const typed of [new ZvecUnavailableError(), new ZvecTimeoutError(), new ZvecProtocolError(), new ZvecIndexingError()]) {
      await expect(withRgFallback(async () => { throw typed; }, fallback)('q', 'r')).resolves.toEqual(['fallback.txt']);
    }
    await expect(withRgFallback(async () => { throw new Error('boom'); }, fallback)('q', 'r')).rejects.toThrow('boom');
    await expect(withRgFallback(async () => ['primary.txt'], async () => { throw new Error('fallback must not run'); })('q', 'r')).resolves.toEqual(['primary.txt']);
  });

  it('createDiscoverFiles assembles zvec -> rgFallback on typed failure', async () => {
    const root = makeRoot();
    const { fetchImpl } = routeMock({ failInit: true });
    const discover = createDiscoverFiles({ fetchImpl, rgFallback: async () => ['rg-hit.txt'] });
    await expect(discover('q', root)).resolves.toEqual(['rg-hit.txt']);
  });

  it('JSON-RPC error responses are typed protocol errors', async () => {
    const root = makeRoot();
    const fetchImpl: FetchLike = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (body.method === 'initialize') {
        return response(200, sse({ jsonrpc: '2.0', id: body.id, result: { serverInfo: { name: 'zvec-grep', version: '0.3.0' } } }), { 'Mcp-Session-Id': 's' });
      }
      if (body.method === 'notifications/initialized') return response(202, '');
      return response(200, sse({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'nope' } }));
    };
    await expect(createZvecDiscoverFiles({ fetchImpl })('q', root)).rejects.toBeInstanceOf(ZvecProtocolError);
  });
});
