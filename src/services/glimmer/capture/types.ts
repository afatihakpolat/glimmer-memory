/**
 * Glimmer capture types. `EnvelopeEvent` and `ProjectResolution` are owned
 * by `../contracts.js` (task 2, #18) and re-exported here; capture-specific
 * shapes (raw pre-resolution events, flush batches, watermarks) live here.
 */
export type { EnvelopeEvent, ProjectResolution } from '../contracts.js';
import type { EnvelopeEvent } from '../contracts.js';

/** Config defaults from #18: capture { idleFlushMs, hardLifetimeMs, maxTaskTokens }. */
export interface CaptureConfig {
  idleFlushMs: number;
  hardLifetimeMs: number;
  maxTaskTokens: number;
  /** Per-buffer event bound (RAM only). */
  maxEventsPerBuffer: number;
  /** Global live-buffer bound; oldest buffer is evicted (counted) past it. */
  maxBuffers: number;
  /** Per-session dedup memory bound (event_id + tool_use_id). */
  maxSeenPerSession: number;
  /** Decision/correction kinds flush their buffer immediately when true. */
  flushOnDecisionCorrection: boolean;
}

export const DEFAULT_CAPTURE_CONFIG: CaptureConfig = {
  idleFlushMs: 30_000,
  hardLifetimeMs: 900_000,
  maxTaskTokens: 8_192,
  maxEventsPerBuffer: 256,
  maxBuffers: 32,
  maxSeenPerSession: 1_000,
  flushOnDecisionCorrection: true,
};

export type CaptureKind =
  | 'user_message'
  | 'tool_result'
  | 'assistant_message'
  | 'turn_end'
  | 'session_end'
  | 'compaction'
  | 'decision'
  | 'correction'
  | 'validated_outcome'
  | 'task_boundary'
  | 'other';

/**
 * Pre-resolution event produced by a normalizer. It carries NO project or
 * checkout identity: those are resolved server-side from `cwd` only, never
 * trusted from client-supplied fields.
 */
export interface RawCaptureEvent {
  source: 'v1' | 'v2' | 'worker' | 'init';
  session_id: string;
  actor: EnvelopeEvent['actor'];
  kind: CaptureKind;
  content: string;
  agent?: string;
  event_id?: string;
  sequence?: number;
  observed_at?: string;
  tool?: EnvelopeEvent['tool'];
  causal_parent_id?: string;
}

export type FlushReason =
  | 'decision'
  | 'correction'
  | 'validated_outcome'
  | 'task_boundary'
  | 'idle'
  | 'session_end'
  | 'hard_lifetime'
  | 'token_cap'
  | 'manual';

export interface FlushBatch {
  project_id: string;
  checkout_id: string;
  session_id: string;
  events: EnvelopeEvent[];
  reason: FlushReason;
  flushed_at: string;
}

export interface Watermark {
  project_id: string;
  checkout_id: string;
  session_id: string;
  /** Highest accepted sequence for this session; never rolls back. */
  sequence: number;
  /** Highest sequence in a flushed batch. */
  flushed_sequence: number;
  /** Highest sequence still buffered, or flushed_sequence when idle. */
  pending_sequence: number;
  pending_events: number;
  /** An unflushed decision/correction event is buffered. */
  pending_correction: boolean;
}

export interface CaptureCounters {
  accepted: number;
  duplicates: number;
  dropped: number;
  droppedByReason: Record<string, number>;
  flushed: number;
  flushedEvents: number;
  flushErrors: number;
  activeBuffers: number;
  bufferedEvents: number;
}
