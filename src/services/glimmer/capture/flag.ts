import { loadGlimmerConfig } from '../config.js';
import { isGlimmerEnabled } from '../config.js';
import { DEFAULT_CAPTURE_CONFIG, type CaptureConfig } from './types.js';

// Canonical flag lives in ../config.js (task 2, #18); capture re-exports it
// under its own name so wiring sites read in capture terms.
export { isGlimmerEnabled as isGlimmerProjectMemoryEnabled } from '../config.js';
export { isGlimmerEnabled, loadGlimmerConfig };

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** #18 capture limits (via loadGlimmerConfig) plus capture-only RAM bounds. */
export function resolveCaptureConfig(env: NodeJS.ProcessEnv = process.env): CaptureConfig {
  const { capture } = loadGlimmerConfig(env);
  return {
    idleFlushMs: capture.idleFlushMs,
    hardLifetimeMs: capture.hardLifetimeMs,
    maxTaskTokens: capture.maxTaskTokens,
    maxEventsPerBuffer: positiveInt(env.GLIMMER_CAPTURE_MAX_EVENTS_PER_BUFFER, DEFAULT_CAPTURE_CONFIG.maxEventsPerBuffer),
    maxBuffers: positiveInt(env.GLIMMER_CAPTURE_MAX_BUFFERS, DEFAULT_CAPTURE_CONFIG.maxBuffers),
    maxSeenPerSession: DEFAULT_CAPTURE_CONFIG.maxSeenPerSession,
    flushOnDecisionCorrection: true,
  };
}
