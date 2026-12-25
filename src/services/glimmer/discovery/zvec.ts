/**
 * zvec-grep discovery adapter (task 16, decision #4).
 *
 * Talks to the local zvec-grep daemon over MCP streamable HTTP
 * (`http://127.0.0.1:7999/mcp`) with a minimal JSON-RPC client over
 * `fetch` — no SDK dependency. The daemon version is pinned to the
 * version probed on this host (MCP `initialize` -> `serverInfo.version`
 * `0.3.0`); a mismatch is a typed unavailability, so callers fall back
 * to `rg` instead of silently trusting an unpinned build.
 *
 * Probed behaviour (2026-12-25, this host):
 * - `initialize` returns SSE (`data:` framing) and an `Mcp-Session-Id`
 *   response header. `tools/list` works with the session header and
 *   returned 422 without a session; `notifications/initialized` is
 *   accepted (202, empty body) but was NOT required for `tools/list`.
 *   The notification is still sent (best-effort) after initialize.
 * - The only tool is `zvec_grep_search` with `inputSchema.properties`
 *   including `root` (required) and `query`, plus `limit`. Tool name and
 *   argument keys are discovered from `tools/list` at runtime, never
 *   hardcoded into the call path.
 * - An unindexed workspace returns a `tools/call` result with
 *   `isError: true` and an `error[ZG.ENGINE.NOT_FOUND]` text payload.
 *   A `status: "indexing"` payload (Phase 0 SDK probe) is mapped to
 *   `ZvecIndexingError`. Both are typed, content-free errors.
 *
 * Error hygiene: error classes carry only machine-readable codes and
 * short reason tokens. Query text, response bodies and underlying
 * fetch messages are never copied into errors or logs.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { DiscoverFilesFn } from '../ask/types.js';
import { isInsideRoot, normalizeRelativePath } from '../freshness/fingerprinter.js';

/** Pinned daemon version; `initialize` must report exactly this. */
export const ZVEC_GREP_PINNED_VERSION = '0.3.0';
export const ZVEC_GREP_DEFAULT_BASE_URL = 'http://127.0.0.1:7999/mcp';
export const ZVEC_PROTOCOL_VERSION = '2024-11-05';
export const ZVEC_DEFAULT_MAX_RESULTS = 20;

// ---------------------------------------------------------------------------
// Typed, content-free errors
// ---------------------------------------------------------------------------

export abstract class ZvecError extends Error {
  readonly code: string;
  /** Short, content-free reason token (e.g. `version_mismatch`). */
  readonly reason: string;

  protected constructor(code: string, reason: string) {
    super(`${code}: ${reason}`);
    this.name = new.target.name;
    this.code = code;
    this.reason = reason;
  }
}

/** Daemon down, HTTP error, version mismatch, or `isError` tool result. */
export class ZvecUnavailableError extends ZvecError {
  constructor(reason = 'unavailable') {
    super('zvec_unavailable', reason);
  }
}

/** A hard timeout (initialize or search) aborted the request. */
export class ZvecTimeoutError extends ZvecError {
  constructor(reason = 'request_timeout') {
    super('zvec_timeout', reason);
  }
}

/** Malformed SSE/JSON, JSON-RPC error, or an unmappable tool schema. */
export class ZvecProtocolError extends ZvecError {
  constructor(reason = 'protocol_error') {
    super('zvec_protocol', reason);
  }
}

/** The daemon reported `status: "indexing"` — caller should fall back. */
export class ZvecIndexingError extends ZvecError {
  constructor(reason = 'indexing') {
    super('zvec_indexing', reason);
  }
}

export type ZvecTypedError =
  | ZvecUnavailableError
  | ZvecTimeoutError
  | ZvecProtocolError
  | ZvecIndexingError;

/** True only for the typed zvec errors above — the fallback trigger set. */
export function isZvecError(err: unknown): err is ZvecTypedError {
  return (
    err instanceof ZvecUnavailableError
    || err instanceof ZvecTimeoutError
    || err instanceof ZvecProtocolError
    || err instanceof ZvecIndexingError
  );
}

// ---------------------------------------------------------------------------
// Fetch abstraction (structural so tests can inject a mock)
// ---------------------------------------------------------------------------

export interface FetchResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init?: RequestInit,
) => Promise<FetchResponseLike>;

// ---------------------------------------------------------------------------
// JSON-RPC / SSE parsing
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse a JSON-RPC response body, SSE (`data:` lines) or plain JSON.
 * SSE events are split on blank lines; each event's `data:` payloads are
 * concatenated (a JSON object may be split across `data:` lines) and the
 * last successfully parsed JSON-RPC object wins. Returns `null` when
 * nothing parses.
 */
export function parseJsonRpcResponseBody(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (isRecord(parsed)) return parsed;
  } catch {
    // Fall through to SSE parsing.
  }
  if (!trimmed.includes('data:')) return null;
  let last: Record<string, unknown> | null = null;
  for (const event of trimmed.split(/\r?\n\r?\n/)) {
    const payloads: string[] = [];
    for (const line of event.split(/\r?\n/)) {
      if (line.startsWith('data:')) payloads.push(line.slice(5).replace(/^ /, ''));
    }
    const joined = payloads.join('').trim();
    if (!joined) continue;
    try {
      const parsed = JSON.parse(joined) as unknown;
      if (isRecord(parsed)) last = parsed;
    } catch {
      // Try individual payloads as a last resort.
      for (const payload of payloads) {
        try {
          const parsed = JSON.parse(payload) as unknown;
          if (isRecord(parsed)) last = parsed;
        } catch {
          /* keep scanning */
        }
      }
    }
  }
  return last;
}

function isIndexingPayload(value: unknown): boolean {
  if (isRecord(value) && value.status === 'indexing') return true;
  if (typeof value === 'string') {
    return /"status"\s*:\s*"indexing"/i.test(value) || /\bstatus\s*[:=]\s*indexing\b/i.test(value);
  }
  return false;
}

function containsIndexing(value: unknown): boolean {
  if (typeof value === 'string') return isIndexingPayload(value);
  if (Array.isArray(value)) return value.some((item) => containsIndexing(item));
  if (isRecord(value)) return Object.values(value).some((item) => containsIndexing(item));
  return false;
}

/** Map a `tools/call` result to a typed error when it signals one. */
function assertToolResultOk(result: unknown): void {
  if (!isRecord(result)) throw new ZvecProtocolError('malformed_tool_result');
  if (containsIndexing(result.content) || containsIndexing(result.structuredContent)) {
    throw new ZvecIndexingError();
  }
  if (result.isError === true) {
    throw new ZvecUnavailableError('tool_error');
  }
}

// ---------------------------------------------------------------------------
// McpClient — minimal JSON-RPC over fetch
// ---------------------------------------------------------------------------

export interface McpClientOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  /** Initialize timeout (default 5000 ms). */
  initTimeoutMs?: number;
  /** tools/list and tools/call timeout (default 10000 ms). */
  searchTimeoutMs?: number;
  /** Alias for `searchTimeoutMs`. */
  requestTimeoutMs?: number;
}

export interface McpServerInfo {
  name?: string;
  version?: string;
}

export interface McpToolInfo {
  name: string;
  inputSchema?: Record<string, unknown>;
  description?: string;
}

export class McpClient {
  readonly baseUrl: string;
  readonly initTimeoutMs: number;
  readonly searchTimeoutMs: number;

  private readonly fetchImpl: FetchLike;
  private nextId = 1;
  private sessionId: string | null = null;
  private initPromise: Promise<McpServerInfo> | null = null;
  private toolsPromise: Promise<McpToolInfo[]> | null = null;
  private initializedServerInfo: McpServerInfo | null = null;

  constructor(options: McpClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? ZVEC_GREP_DEFAULT_BASE_URL;
    this.fetchImpl = options.fetchImpl ?? ((globalThis.fetch as FetchLike).bind(globalThis));
    this.initTimeoutMs = options.initTimeoutMs ?? 5_000;
    this.searchTimeoutMs = options.searchTimeoutMs ?? options.requestTimeoutMs ?? 10_000;
  }

  get hasSession(): boolean {
    return this.sessionId !== null;
  }

  async initialize(): Promise<McpServerInfo> {
    if (this.initializedServerInfo) return this.initializedServerInfo;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInitialize().then(
      (info) => {
        this.initializedServerInfo = info;
        return info;
      },
      (err: unknown) => {
        this.initPromise = null;
        throw err;
      },
    );
    return this.initPromise;
  }

  private async doInitialize(): Promise<McpServerInfo> {
    const result = await this.request('initialize', {
      protocolVersion: ZVEC_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'glimmer', version: '1.0.0' },
    }, this.initTimeoutMs, 'init_timeout');
    if (!isRecord(result) || !isRecord(result.serverInfo)) {
      throw new ZvecProtocolError('missing_server_info');
    }
    const serverInfo: McpServerInfo = {
      name: typeof result.serverInfo.name === 'string' ? result.serverInfo.name : undefined,
      version: typeof result.serverInfo.version === 'string' ? result.serverInfo.version : undefined,
    };
    if (serverInfo.version !== ZVEC_GREP_PINNED_VERSION) {
      throw new ZvecUnavailableError('version_mismatch');
    }
    // Best-effort, per MCP lifecycle. Probed: not required for
    // tools/list, but harmless (202, empty body) and spec-compliant.
    await this.notify('notifications/initialized');
    return serverInfo;
  }

  async listTools(): Promise<McpToolInfo[]> {
    await this.initialize();
    if (this.toolsPromise) return this.toolsPromise;
    this.toolsPromise = this.doListTools().catch((err: unknown) => {
      this.toolsPromise = null;
      throw err;
    });
    return this.toolsPromise;
  }

  private async doListTools(): Promise<McpToolInfo[]> {
    const result = await this.request('tools/list', {}, this.searchTimeoutMs, 'request_timeout');
    if (!isRecord(result) || !Array.isArray(result.tools)) {
      throw new ZvecProtocolError('malformed_tools_list');
    }
    const tools: McpToolInfo[] = [];
    for (const entry of result.tools) {
      if (isRecord(entry) && typeof entry.name === 'string') {
        tools.push({
          name: entry.name,
          inputSchema: isRecord(entry.inputSchema) ? entry.inputSchema : undefined,
          description: typeof entry.description === 'string' ? entry.description : undefined,
        });
      }
    }
    if (tools.length === 0) throw new ZvecProtocolError('no_tools');
    return tools;
  }

  /**
   * Discover the search tool from `tools/list` (cached per client):
   * prefer an exact `zvec_grep_search`, then any name containing
   * "search", then the first listed tool.
   */
  async searchTool(): Promise<McpToolInfo> {
    const tools = await this.listTools();
    return (
      tools.find((t) => t.name === 'zvec_grep_search')
      ?? tools.find((t) => /search/i.test(t.name))
      ?? tools[0]!
    );
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    await this.initialize();
    return this.request('tools/call', { name, arguments: args }, this.searchTimeoutMs, 'request_timeout');
  }

  private async request(
    method: string,
    params: unknown,
    timeoutMs: number,
    timeoutReason: string,
  ): Promise<unknown> {
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    let timedOut = false;
    const controller = new AbortController();
    let rejectTimeout: ((err: unknown) => void) | null = null;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      rejectTimeout = reject;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      rejectTimeout?.(new ZvecTimeoutError(timeoutReason));
    }, timeoutMs);
    try {
      const work = (async () => {
        const response = await this.fetchImpl(this.baseUrl, {
          method: 'POST',
          headers: this.headers(),
          body,
          signal: controller.signal,
        });
        const session = response.headers.get('mcp-session-id');
        if (session) this.sessionId = session;
        if (response.status < 200 || response.status >= 300) {
          throw new ZvecUnavailableError('http_error');
        }
        const text = await response.text();
        const parsed = parseJsonRpcResponseBody(text);
        if (!parsed) throw new ZvecProtocolError('unparseable_response');
        if (parsed.error !== undefined) throw new ZvecProtocolError('json_rpc_error');
        if (!('result' in parsed)) throw new ZvecProtocolError('missing_result');
        return parsed.result;
      })();
      // Race so a fetch that ignores the abort signal still fails
      // typedly at the hard timeout instead of hanging.
      return await Promise.race([work, timeoutPromise]);
    } catch (err) {
      if (err instanceof ZvecError) throw err;
      if (timedOut) throw new ZvecTimeoutError(timeoutReason);
      if (err instanceof Error && err.name === 'AbortError') {
        throw timedOut ? new ZvecTimeoutError(timeoutReason) : new ZvecUnavailableError('aborted');
      }
      throw new ZvecUnavailableError('connection_failed');
    } finally {
      clearTimeout(timer);
    }
  }

  private async notify(method: string): Promise<void> {
    const controller = new AbortController();
    let rejectTimeout: ((err: unknown) => void) | null = null;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      rejectTimeout = reject;
    });
    const timer = setTimeout(() => {
      controller.abort();
      rejectTimeout?.(new Error('timeout'));
    }, this.initTimeoutMs);
    try {
      const work = (async () => {
        const response = await this.fetchImpl(this.baseUrl, {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ jsonrpc: '2.0', method }),
          signal: controller.signal,
        });
        const session = response.headers.get('mcp-session-id');
        if (session) this.sessionId = session;
        // Drain the body best-effort; notifications carry no result.
        try {
          await response.text();
        } catch {
          /* ignore */
        }
      })();
      await Promise.race([work, timeoutPromise]);
    } catch {
      // Notifications are best-effort; a failed one must not fail
      // initialize (probed: tools/list works regardless).
    } finally {
      clearTimeout(timer);
    }
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    return headers;
  }
}

// ---------------------------------------------------------------------------
// Schema-driven tool argument building
// ---------------------------------------------------------------------------

const ROOT_KEYS = ['root', 'workspace', 'workspaceRoot', 'path', 'rootPath', 'directory', 'cwd', 'dir'] as const;
const QUERY_KEYS = ['query', 'q', 'searchText', 'search', 'text', 'term', 'terms', 'question'] as const;

function schemaProperties(inputSchema: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!inputSchema || !isRecord(inputSchema.properties)) {
    throw new ZvecProtocolError('missing_input_schema');
  }
  return inputSchema.properties;
}

/**
 * Build `tools/call` arguments from a discovered `inputSchema` instead
 * of assuming field names: map the workspace root and the query onto
 * whichever property keys the schema actually declares. Unmappable
 * schemas are a typed protocol error (caller falls back to `rg`).
 */
export function buildToolArguments(
  inputSchema: Record<string, unknown> | undefined,
  query: string,
  root: string,
): Record<string, unknown> {
  const properties = schemaProperties(inputSchema);
  const rootKey = ROOT_KEYS.find((key) => key in properties);
  const queryKey = QUERY_KEYS.find((key) => key in properties);
  if (!rootKey || !queryKey) throw new ZvecProtocolError('schema_unmappable');
  const args: Record<string, unknown> = { [rootKey]: root, [queryKey]: query };
  if ('limit' in properties) args.limit = ZVEC_DEFAULT_MAX_RESULTS;
  return args;
}

// ---------------------------------------------------------------------------
// Defensive result-path extraction
// ---------------------------------------------------------------------------

const CONTAINER_KEYS = ['results', 'items', 'hits', 'matches', 'files', 'paths', 'data', 'entries'] as const;
const PATH_FIELD_KEYS = ['path', 'file', 'filePath', 'file_path', 'pathname', 'uri', 'location', 'source'] as const;

function collectFromValue(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFromValue(item, out);
    return;
  }
  if (!isRecord(value)) return;
  for (const key of CONTAINER_KEYS) {
    if (key in value) collectFromValue(value[key], out);
  }
  for (const key of PATH_FIELD_KEYS) {
    if (typeof value[key] === 'string') out.push(value[key]);
  }
  // A single hit object with a nested `result`/`hit` payload.
  if (isRecord(value.result)) collectFromValue(value.result, out);
  if (isRecord(value.hit)) collectFromValue(value.hit, out);
}

/** Daemon hit header: `#N <path>:<line>-<line>` / `#N <path>:<line>` /
 *  `#N <path>` (paths may be Windows absolute or indexed-root-relative,
 *  backslash or forward separators). Returns the path, or null. */
export function parseDaemonHitHeader(line: string): string | null {
  const drive = line.match(/^#\d+\s+([A-Za-z]:[\\/]\S+?):\d+(?:-\d+)?(?:\s|$)/);
  if (drive) return drive[1]!;
  const ranged = line.match(/^#\d+\s+(\S+?):\d+(?:-\d+)?(?:\s|$)/);
  if (ranged && /[\\/]/.test(ranged[1]!) || ranged && /\.[A-Za-z0-9]{1,8}$/.test(ranged[1]!)) return ranged[1]!;
  const bare = line.match(/^#\d+\s+(\S+)(?:\s|$)/);
  if (bare && (/[\\/]/.test(bare[1]!) || /\.[A-Za-z0-9]{1,8}$/.test(bare[1]!))) return bare[1]!;
  return null;
}

function collectFromContentText(text: string, out: string[]): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    collectFromValue(parsed, out);
    return;
  } catch {
    // Not JSON: daemon markdown headers first (rank order = line order),
    // then conservative path-like lines (`path:line: ...` or a bare
    // path), never snippet prose.
    // Ranged headers first, globally: raw daemon heads may join hits
    // with spaces instead of newlines (benchmark §0 head).
    for (const match of trimmed.matchAll(/#\d+\s+([A-Za-z]:[\\/][^\s:]+(?:[\\/][^\s:]+)*|\S+?):\d+(?:-\d+)?(?=\s|$)/g)) {
      out.push(match[1]!.replace(/\\/g, '/'));
    }
    for (const line of trimmed.split(/\r?\n/)) {
      if (/^#\d+\s+\S+:\d+/.test(line)) continue; // ranged header: handled above
      const header = parseDaemonHitHeader(line);
      if (header) {
        out.push(header.replace(/\\/g, '/'));
        continue;
      }
      const withLine = line.match(/^(.+?):\d+:\s/);
      if (withLine && (/[\\/]/.test(withLine[1]!) || /\.[A-Za-z0-9]{1,8}$/.test(withLine[1]!))) {
        out.push(withLine[1]!.replace(/\\/g, '/'));
        continue;
      }
      const bare = line.match(/^([A-Za-z]:[\\/][^\s]+|\.?[^\s]*[\\/][^\s]+|[^\s]+\.[A-Za-z0-9]{1,8})$/);
      if (bare) out.push(bare[1]!.replace(/\\/g, '/'));
    }
  }
}

/**
 * Extract candidate file paths from a `tools/call` result, from
 * `structuredContent`, from `content[].text` (JSON when parseable),
 * or from a bare result payload. Rank order is preserved (first
 * occurrence wins). When `root` is given, relative candidates are
 * resolved against it (daemon paths are indexed-root-relative; the
 * query root is the indexed root in the served-path proof); absolute
 * candidates pass through. Containment filtering still happens in
 * `filterPathsInsideRoot`.
 */
export function extractResultPaths(result: unknown, root?: string): string[] {
  const out: string[] = [];
  if (!isRecord(result)) {
    collectFromValue(result, out);
  } else {
    if ('structuredContent' in result) collectFromValue(result.structuredContent, out);
    if (Array.isArray(result.content)) {
      for (const item of result.content) {
        if (isRecord(item) && typeof item.text === 'string') collectFromContentText(item.text, out);
      }
    }
    if (out.length === 0) collectFromValue(result, out);
  }
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const candidate of out) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    deduped.push(candidate);
  }
  if (!root) return deduped;
  return deduped.map((candidate) => {
    const normalized = candidate.replace(/\\/g, '/');
    return path.isAbsolute(normalized) ? normalized : path.resolve(root, normalized);
  });
}

// ---------------------------------------------------------------------------
// Containment filtering (patterns from ask/dive.ts + freshness)
// ---------------------------------------------------------------------------

/**
 * Keep only candidates that resolve inside `root`, re-checking the
 * realpath so symlinks escaping the root are dropped. Candidates
 * whose realpath cannot be resolved (missing file) are kept on the
 * lexical check alone — `LiveDive` re-validates existence and
 * realpath containment before reading. Returns relative POSIX
 * paths, deduped, capped at `maxResults`.
 */
export function filterPathsInsideRoot(root: string, candidates: readonly string[], maxResults = ZVEC_DEFAULT_MAX_RESULTS): string[] {
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    realRoot = path.resolve(root);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    let raw = candidate.trim();
    if (raw.startsWith('file://')) {
      try {
        raw = decodeURIComponent(new URL(raw).pathname);
      } catch {
        continue;
      }
    }
    const absolute = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(realRoot, raw);
    if (!isInsideRoot(realRoot, absolute)) continue;
    let effective = absolute;
    try {
      const real = realpathSync(absolute);
      if (!isInsideRoot(realRoot, real)) continue;
      effective = real;
    } catch {
      // Missing / unresolvable: keep lexical result (see doc above).
    }
    const rel = normalizeRelativePath(path.relative(realRoot, effective));
    if (!rel || rel === '.' || seen.has(rel)) continue;
    seen.add(rel);
    out.push(rel);
    if (out.length >= maxResults) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// DiscoverFiles factories
// ---------------------------------------------------------------------------

export interface ZvecDiscoverFilesOptions {
  baseUrl?: string;
  /** Applied to both initialize and search when the split options are unset. */
  timeoutMs?: number;
  initTimeoutMs?: number;
  searchTimeoutMs?: number;
  fetchImpl?: FetchLike;
  maxResults?: number;
}

/**
 * `AskDiscoverFiles`-compatible `(query, root) => Promise<string[]>`
 * backed by one shared `McpClient` (session + tool schema cached).
 * Throws typed zvec errors on daemon/protocol/indexing failure;
 * compose with `withRgFallback` for the `rg` degradation path.
 */
export function createZvecDiscoverFiles(options: ZvecDiscoverFilesOptions = {}): DiscoverFilesFn {
  const client = new McpClient({
    baseUrl: options.baseUrl,
    fetchImpl: options.fetchImpl,
    initTimeoutMs: options.initTimeoutMs ?? options.timeoutMs,
    searchTimeoutMs: options.searchTimeoutMs ?? options.timeoutMs,
  });
  const maxResults = options.maxResults ?? ZVEC_DEFAULT_MAX_RESULTS;
  return async (query: string, root: string): Promise<string[]> => {
    if (!query?.trim() || !root?.trim()) return [];
    const tool = await client.searchTool();
    const args = buildToolArguments(tool.inputSchema, query, root);
    const result = await client.callTool(tool.name, args);
    assertToolResultOk(result);
    return filterPathsInsideRoot(root, extractResultPaths(result, root), maxResults);
  };
}

/**
 * Fallback combinator: any typed zvec error (unavailable, timeout,
 * protocol, indexing) invokes the fallback; any other (untyped)
 * error propagates unchanged — discovery is best-effort for the
 * zvec backend, but unexpected programming errors must stay visible.
 */
export function withRgFallback(primary: DiscoverFilesFn, fallback: DiscoverFilesFn): DiscoverFilesFn {
  return async (query: string, root: string): Promise<string[]> => {
    try {
      return await primary(query, root);
    } catch (err) {
      if (isZvecError(err)) return fallback(query, root);
      throw err;
    }
  };
}

export interface CreateDiscoverFilesOptions extends ZvecDiscoverFilesOptions {
  /** Alias for `baseUrl`. */
  zvecBaseUrl?: string;
  /** `rg` (or other) discovery used when zvec fails typedly. Required for the composed form. */
  rgFallback: DiscoverFilesFn;
}

/**
 * Assemble the production discoverFiles for task 17 wiring:
 * zvec first, `rgFallback` on any typed zvec failure.
 */
export function createDiscoverFiles(options: CreateDiscoverFilesOptions): DiscoverFilesFn {
  const primary = createZvecDiscoverFiles({
    ...options,
    baseUrl: options.zvecBaseUrl ?? options.baseUrl,
  });
  if (!options.rgFallback) return primary;
  return withRgFallback(primary, options.rgFallback);
}
