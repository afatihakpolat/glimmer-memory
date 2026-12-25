import { randomUUID } from 'node:crypto';
import { ENVELOPE_ACTORS, ENVELOPE_SCHEMA_VERSION } from '../contracts.js';
import type { EnvelopeEvent, ProjectResolution } from '../contracts.js';
import type { RawCaptureEvent } from './types.js';

/**
 * Client-agnostic envelope normalizers (Phase 0 report §3).
 *
 * Rules enforced here, structurally:
 * - Only a host-admitted user turn (V1 `chat.message` with role `user`,
 *   V2 `prompt`, or a worker init prompt) becomes actor `user`. Assistant
 *   text is never relabelled user, and quoted/synthetic parts are filtered
 *   exactly as the V1 adapter filters them.
 * - Tool status: V2 carries `status` (`error` -> failure, `completed` ->
 *   success). V1 `tool.execute.after` carries NO status, so V1 tools are
 *   always `unknown` — never invented success.
 * - No project/checkout identity is accepted from raw input; `toEnvelope`
 *   stamps identity from server-side resolution only.
 */

export function estimateTokens(content: string): number {
  return Math.ceil(content.length / 4);
}

/**
 * True when a tool name denotes the Glimmer `ask_project` tool itself
 * (F2 guard). Mirrors the shape of `isRecursiveMemoryTool`
 * (`src/shared/memory-retrieval-tools.ts`): the bare name, or the
 * trailing segment of an MCP-namespaced name (`mcp__<server>__ask_project`,
 * however the server segment is spelled). Only the final segment must
 * be exactly `ask_project`, so `ask_project_extra` or `my_ask_project`
 * do not match. Ask traffic must never be extracted into claims.
 */
export function isAskProjectTool(name: string | undefined | null): boolean {
  if (!name) return false;
  if (name === 'ask_project') return true;
  const segments = name.split(/__|[.:/]/);
  return segments.length > 1 && segments[segments.length - 1] === 'ask_project';
}

/** Schema/signature words that mark tool-discovery text about `ask_project`. */
export const ASK_PROJECT_SIGNATURE_WORDS = ['required_parameter', 'return_type', 'optional_parameter'] as const;

export function containsAskProjectSignature(content: string): boolean {
  if (/tools\[["']claude-mem["']\]\.ask_project/.test(content)) return true;
  if (!/ask[_-]project/i.test(content)) return false;
  return ASK_PROJECT_SIGNATURE_WORDS.some((word) => content.toLowerCase().includes(word));
}

/** True when a tool event is CodeMode discovery (`search`/`execute`)
 *  describing the `ask_project` tool signature — the read path talking
 *  about itself (D2), not project evidence. */
export function isAskProjectDiscovery(input: {
  tool?: { name?: string | null } | null; content?: string | null;
}): boolean {
  const name = input.tool?.name;
  if (!name || !input.content) return false;
  const segments = name.split(/__|[.:/]/);
  const last = segments[segments.length - 1] ?? '';
  if (!/^(search|execute)$/i.test(last)) return false;
  return containsAskProjectSignature(input.content);
}

/** Deterministic workspace_revision from a dirty_revision hash (changes when HEAD/status changes). */
export function workspaceRevisionFor(dirtyRevision: string): number {
  const parsed = Number.parseInt(dirtyRevision.slice(0, 8), 16);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function toEnvelope(
  raw: RawCaptureEvent,
  resolution: ProjectResolution,
  opts: { eventId?: string; sequence?: number; nowMs?: number; workspaceRevision?: number } = {},
): EnvelopeEvent {
  const event: EnvelopeEvent = {
    schema: ENVELOPE_SCHEMA_VERSION,
    event_id: opts.eventId ?? raw.event_id ?? randomUUID(),
    project_id: resolution.project_id,
    checkout_id: resolution.checkout_id,
    head: resolution.head,
    // Branch comes only from server-side resolution (`git branch
    // --show-current`); detached HEAD / non-Git enrolment is `null`,
    // never a guessed `'main'`. Always set by new capture.
    branch: resolution.branch ?? null,
    workspace_revision: opts.workspaceRevision ?? workspaceRevisionFor(resolution.dirty_revision),
    session_id: raw.session_id,
    sequence: opts.sequence ?? raw.sequence ?? 0,
    agent: raw.agent ?? 'opencode',
    actor: raw.actor,
    kind: raw.kind,
    observed_at: raw.observed_at ?? new Date(opts.nowMs ?? Date.now()).toISOString(),
    content: raw.content,
  };
  if (raw.tool) event.tool = { ...raw.tool };
  if (raw.causal_parent_id) event.causal_parent_id = raw.causal_parent_id;
  return event;
}

export function isValidEnvelopeEvent(event: unknown): event is EnvelopeEvent {
  if (!event || typeof event !== 'object') return false;
  const e = event as Partial<EnvelopeEvent>;
  return e.schema === ENVELOPE_SCHEMA_VERSION
    && typeof e.event_id === 'string' && e.event_id.length > 0
    && typeof e.project_id === 'string' && e.project_id.length > 0
    && typeof e.checkout_id === 'string' && e.checkout_id.length > 0
    && typeof e.session_id === 'string' && e.session_id.length > 0
    && typeof e.content === 'string'
    && typeof e.kind === 'string' && e.kind.length > 0
    && (e.branch === undefined || e.branch === null || typeof e.branch === 'string')
    && ENVELOPE_ACTORS.includes(e.actor as (typeof ENVELOPE_ACTORS)[number]);
}

// ---------------------------------------------------------------- V1

interface V1Part {
  type?: string;
  text?: string;
  synthetic?: boolean;
  metadata?: Record<string, unknown>;
}

function v1UserText(parts: V1Part[]): string {
  return (parts ?? [])
    .filter((part) => part.type === 'text' && typeof part.text === 'string'
      && (part.synthetic !== true || part.metadata?.opencodeComment !== undefined))
    .map((part) => part.text as string)
    .join('\n')
    .trim();
}

function v1AllText(parts: V1Part[]): string {
  return (parts ?? [])
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('\n');
}

/** V1 `chat.message`: user prompts only from role `user` text parts. */
export function normalizeV1ChatMessage(
  output: { message?: { role?: string; sessionID?: string; id?: string }; parts?: V1Part[] },
  opts: { eventId?: string; nowMs?: number } = {},
): RawCaptureEvent | null {
  const sessionId = output.message?.sessionID;
  if (!sessionId) return null;
  if (output.message?.role === 'user') {
    const content = v1UserText(output.parts ?? []);
    if (!content) return null;
    return {
      source: 'v1', session_id: sessionId, actor: 'user', kind: 'user_message',
      content, event_id: opts.eventId ?? output.message.id,
    };
  }
  if (output.message?.role === 'assistant') {
    const content = v1AllText(output.parts ?? []).trim();
    if (!content) return null;
    return {
      source: 'v1', session_id: sessionId, actor: 'assistant', kind: 'assistant_message',
      content, event_id: opts.eventId ?? output.message.id,
    };
  }
  return null;
}

/** V1 `tool.execute.after` carries no status — always `unknown`, never success. */
export function normalizeV1ToolExecuteAfter(
  input: { tool?: string; sessionID?: string; callID?: string },
  output: { output?: string },
): RawCaptureEvent | null {
  if (!input.tool || !input.sessionID) return null;
  return {
    source: 'v1', session_id: input.sessionID, actor: 'tool', kind: 'tool_result',
    content: typeof output?.output === 'string' ? output.output : '',
    tool: { name: input.tool, status: 'unknown', ...(input.callID ? { tool_use_id: input.callID } : {}) },
  };
}

// ---------------------------------------------------------------- V2

/** V2 `session.hook("prompt")`: host-admitted user text only. */
export function normalizeV2Prompt(event: { sessionID?: string; prompt?: { text?: string }; role?: string }): RawCaptureEvent | null {
  if (!event.sessionID || !event.prompt || typeof event.prompt.text !== 'string') return null;
  if (event.role !== undefined && event.role !== 'user') return null;
  const content = event.prompt.text.trim();
  if (!content) return null;
  return { source: 'v2', session_id: event.sessionID, actor: 'user', kind: 'user_message', content };
}

function extractResultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  const shape = result as { output?: unknown; content?: unknown };
  if (typeof shape.content === 'string' && shape.content.trim()) return shape.content;
  if (Array.isArray(shape.content)) {
    const text = (shape.content as Array<{ type?: string; text?: string }>)
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('\n');
    if (text.trim()) return text;
  }
  if (typeof shape.output === 'string') return shape.output;
  if (shape.output && typeof shape.output === 'object') {
    const nested = (shape.output as { output?: unknown }).output;
    if (typeof nested === 'string') return nested;
  }
  return '';
}

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return '';
}

/** V2 `tool.hook("execute.after")`: `status: "error"` is a visible failure. */
export function normalizeV2ToolExecuteAfter(event: {
  status?: string; tool?: string; sessionID?: string; id?: string;
  info?: { name?: string; input?: unknown };
  input?: Record<string, unknown>; args?: Record<string, unknown>;
  result?: unknown; error?: { message?: string } | string;
}): RawCaptureEvent | null {
  if (!event.sessionID) return null;
  const toolName = event.info?.name ?? event.tool;
  if (!toolName) return null;
  const status = event.status === 'error' ? 'failure'
    : event.status === 'completed' || event.status === 'success' || event.status === 'ok' ? 'success'
    : 'unknown';
  return {
    source: 'v2', session_id: event.sessionID, actor: 'tool', kind: 'tool_result',
    content: status === 'failure' ? errorMessage(event.error) : extractResultText(event.result),
    tool: { name: toolName, status, ...(event.id ? { tool_use_id: event.id } : {}) },
  };
}

/** V2 bus `session.text.ended`: assistant text, never a user message. */
export function normalizeV2TextEnded(event: { data?: { sessionID?: string; text?: string } }): RawCaptureEvent | null {
  const sessionId = event.data?.sessionID;
  if (!sessionId || typeof event.data?.text !== 'string' || !event.data.text.trim()) return null;
  return { source: 'v2', session_id: sessionId, actor: 'assistant', kind: 'assistant_message', content: event.data.text };
}

/** V2 bus events that are capture signals; `session.tool.called` is not (raw-keys only). */
export function normalizeV2BusEvent(event: { type?: string; data?: { sessionID?: string } }): RawCaptureEvent | null {
  const sessionId = event.data?.sessionID;
  if (!sessionId) return null;
  switch (event.type) {
    case 'session.execution.succeeded':
      return { source: 'v2', session_id: sessionId, actor: 'system', kind: 'turn_end', content: '' };
    case 'session.compaction.ended':
      return { source: 'v2', session_id: sessionId, actor: 'system', kind: 'compaction', content: '' };
    case 'session.deleted':
      return { source: 'v2', session_id: sessionId, actor: 'system', kind: 'session_end', content: '' };
    default:
      return null;
  }
}

// ---------------------------------------------------------------- worker ingest shapes

/** Worker `POST /api/sessions/init` payload (W1): the only user-message path. */
export function normalizeUserPromptInit(input: {
  contentSessionId?: string; prompt?: string; platformSource?: string;
}): RawCaptureEvent | null {
  if (!input.contentSessionId || typeof input.prompt !== 'string' || !input.prompt.trim()) return null;
  return {
    source: 'init', session_id: input.contentSessionId, actor: 'user', kind: 'user_message',
    content: input.prompt.trim(),
    ...(input.platformSource ? { agent: input.platformSource } : {}),
  };
}

/** Worker observation payload (W2). V2 failures arrive as `{is_error:true}`; otherwise status stays `unknown`. */
export function normalizeWorkerObservation(input: {
  contentSessionId?: string; toolName?: string; toolResponse?: unknown; toolUseId?: string;
  platformSource?: string;
}): RawCaptureEvent | null {
  if (!input.contentSessionId || !input.toolName) return null;
  const content = typeof input.toolResponse === 'string' ? input.toolResponse
    : input.toolResponse === undefined ? ''
    : (() => { try { return JSON.stringify(input.toolResponse); } catch { return String(input.toolResponse); } })();
  if (input.toolName === 'assistant_message') {
    if (!content.trim()) return null;
    return {
      source: 'worker', session_id: input.contentSessionId, actor: 'assistant', kind: 'assistant_message',
      content, ...(input.platformSource ? { agent: input.platformSource } : {}),
    };
  }
  const failed = !!input.toolResponse && typeof input.toolResponse === 'object'
    && (input.toolResponse as { is_error?: unknown }).is_error === true;
  return {
    source: 'worker', session_id: input.contentSessionId, actor: 'tool', kind: 'tool_result',
    content,
    tool: { name: input.toolName, status: failed ? 'failure' : 'unknown', ...(input.toolUseId ? { tool_use_id: input.toolUseId } : {}) },
    ...(input.platformSource ? { agent: input.platformSource } : {}),
  };
}
