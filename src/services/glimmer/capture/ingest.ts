import { captureAccumulator, type CaptureAccumulator } from './accumulator.js';
import { isGlimmerProjectMemoryEnabled } from './flag.js';
import {
  isAskProjectDiscovery, isAskProjectTool, normalizeUserPromptInit, normalizeWorkerObservation, toEnvelope,
} from './envelope.js';
import { resolveProject, type ResolveProjectDeps } from './project-resolution.js';
import type { EnvelopeEvent, ProjectResolution } from './types.js';

/**
 * Flag-gated capture entry points used by `worker/http/shared.ts`.
 *
 * Every entry returns `handled: false` when `GLIMMER_PROJECT_MEMORY` is off,
 * so the legacy path is untouched. When on, the entry ALWAYS handles the
 * event (captured or counted-dropped) and the caller must not fall through
 * to any legacy persistence — never dual-write. Ack is enqueue-only:
 * nothing here awaits inference.
 */

export type CaptureIngestResult =
  | { handled: false; reason: 'glimmer_disabled' }
  | { handled: true; captured: true; event: EnvelopeEvent }
  | { handled: true; captured: false; reason: 'invalid' | 'unresolved_project' | 'duplicate' | 'dropped' | 'no_content' | 'ask_project' };

export { isAskProjectTool } from './envelope.js';

export interface CaptureIngestDeps extends ResolveProjectDeps {
  accumulator?: CaptureAccumulator;
  env?: NodeJS.ProcessEnv;
  nowMs?: number;
  eventId?: string;
}

function disabled(): CaptureIngestResult {
  return { handled: false, reason: 'glimmer_disabled' };
}

async function captureRaw(
  raw: ReturnType<typeof normalizeUserPromptInit>,
  cwd: unknown,
  deps: CaptureIngestDeps,
): Promise<CaptureIngestResult> {
  if (!raw) return { handled: true, captured: false, reason: 'invalid' };
  // F2 guard: ask_project tool traffic is Glimmer's own read path, not
  // evidence. Dropping it here (counted, never enqueued) stops ask
  // answers from being re-extracted as competing claims. Checked on
  // the normalized tool name before any project resolution work.
  if (raw.tool && isAskProjectTool(raw.tool.name)) {
    (deps.accumulator ?? captureAccumulator).recordDrop('ask_project_tool');
    return { handled: true, captured: false, reason: 'ask_project' };
  }
  // D2: CodeMode search/execute output describing the ask_project
  // signature is tool discovery, not evidence — drop before enqueue.
  if (raw.tool && isAskProjectDiscovery({ tool: raw.tool, content: raw.content })) {
    (deps.accumulator ?? captureAccumulator).recordDrop('ask_project_discovery');
    return { handled: true, captured: false, reason: 'dropped' };
  }
  const resolution: ProjectResolution | null = await resolveProject(cwd, deps);
  if (!resolution) {
    // Exactly one drop, on the selected accumulator (recordDrop returns
    // void, so `?.` + `??` would double-count — see verifier finding R4.1).
    (deps.accumulator ?? captureAccumulator).recordDrop('unresolved_project');
    return { handled: true, captured: false, reason: 'unresolved_project' };
  }
  const event = toEnvelope(raw, resolution, { eventId: deps.eventId, nowMs: deps.nowMs });
  const result = (deps.accumulator ?? captureAccumulator).enqueue(event);
  if (result.duplicate) return { handled: true, captured: false, reason: 'duplicate' };
  if (!result.accepted) {
    // Accumulator already counted the drop; do not double-count it.
    return { handled: true, captured: false, reason: 'dropped' };
  }
  return { handled: true, captured: true, event };
}

export async function captureUserPromptEvent(input: {
  contentSessionId?: string; prompt?: string; cwd?: unknown; platformSource?: string;
}, deps: CaptureIngestDeps = {}): Promise<CaptureIngestResult> {
  if (!isGlimmerProjectMemoryEnabled(deps.env)) return disabled();
  return captureRaw(normalizeUserPromptInit(input), input.cwd, deps);
}

export async function captureObservationEvent(input: {
  contentSessionId?: string; toolName?: string; toolResponse?: unknown; toolUseId?: string;
  cwd?: unknown; platformSource?: string;
}, deps: CaptureIngestDeps = {}): Promise<CaptureIngestResult> {
  if (!isGlimmerProjectMemoryEnabled(deps.env)) return disabled();
  return captureRaw(normalizeWorkerObservation(input), input.cwd, deps);
}

export async function captureSummarizeEvent(input: {
  contentSessionId?: string; lastAssistantMessage?: string; cwd?: unknown; platformSource?: string;
}, deps: CaptureIngestDeps = {}): Promise<CaptureIngestResult> {
  if (!isGlimmerProjectMemoryEnabled(deps.env)) return disabled();
  if (!input.contentSessionId) return { handled: true, captured: false, reason: 'invalid' };
  if (!input.lastAssistantMessage?.trim()) return { handled: true, captured: false, reason: 'no_content' };
  return captureRaw({
    source: 'worker', session_id: input.contentSessionId, actor: 'assistant', kind: 'turn_end',
    content: input.lastAssistantMessage,
    ...(input.platformSource ? { agent: input.platformSource } : {}),
  }, input.cwd, deps);
}

export async function captureSessionEndEvent(input: {
  contentSessionId?: string; cwd?: unknown; platformSource?: string;
}, deps: CaptureIngestDeps = {}): Promise<CaptureIngestResult> {
  if (!isGlimmerProjectMemoryEnabled(deps.env)) return disabled();
  if (!input.contentSessionId) return { handled: true, captured: false, reason: 'invalid' };
  return captureRaw({
    source: 'worker', session_id: input.contentSessionId, actor: 'system', kind: 'session_end',
    content: '',
    ...(input.platformSource ? { agent: input.platformSource } : {}),
  }, input.cwd, deps);
}
