import { DEFAULT_CAPTURE_CONFIG } from './types.js';
import { estimateTokens, isValidEnvelopeEvent } from './envelope.js';
import type {
  CaptureConfig, CaptureCounters, EnvelopeEvent, FlushBatch, FlushReason, Watermark,
} from './types.js';

/**
 * Bounded RAM-only capture accumulator.
 *
 * Nothing here is persisted: no disk spill, no DLQ, no outbox, no retry.
 * A flush hands a batch synchronously to `onFlush` (the brain loop, task 5)
 * and the buffer is gone; a drop is only ever a counter. Hook ack is
 * enqueue-only — `enqueue` never waits on inference or I/O.
 *
 * Dedupe is by `event_id` and by `tool_use_id`; the first copy wins.
 * Out-of-order delivery is accepted but the per-session watermark only
 * moves forward.
 */

export interface TimerHandle { unref?: () => void }
export interface CaptureTimers {
  setTimeout: (fn: () => void, ms: number) => TimerHandle;
  clearTimeout: (handle: TimerHandle) => void;
}

const globalTimers: CaptureTimers = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as unknown as NodeJS.Timeout),
};

const FLUSH_KINDS: Record<string, FlushReason> = {
  decision: 'decision',
  correction: 'correction',
  validated_outcome: 'validated_outcome',
  task_boundary: 'task_boundary',
};

interface BufferState {
  key: string;
  project_id: string;
  checkout_id: string;
  session_id: string;
  events: EnvelopeEvent[];
  tokens: number;
  createdAt: number;
  idleTimer?: TimerHandle;
  lifetimeTimer?: TimerHandle;
}

interface SessionState {
  watermark: number;
  flushedWatermark: number;
  seenEventIds: string[];
  seenEventIdSet: Set<string>;
  seenToolUseIds: string[];
  seenToolUseIdSet: Set<string>;
  buffer?: BufferState;
}

export interface EnqueueResult {
  accepted: boolean;
  duplicate?: boolean;
  dropped?: boolean;
  reason?: string;
  flushed?: FlushBatch | null;
}

export interface CaptureAccumulatorDeps {
  config?: Partial<CaptureConfig>;
  timers?: CaptureTimers;
  onFlush?: (batch: FlushBatch) => void;
  nowMs?: () => number;
}

export class CaptureAccumulator {
  readonly config: CaptureConfig;
  private readonly timers: CaptureTimers;
  private readonly onFlush?: (batch: FlushBatch) => void;
  private readonly nowMs: () => number;
  private readonly sessions = new Map<string, SessionState>();
  private readonly counters: CaptureCounters = {
    accepted: 0, duplicates: 0, dropped: 0, droppedByReason: {},
    flushed: 0, flushedEvents: 0, flushErrors: 0, activeBuffers: 0, bufferedEvents: 0,
  };

  constructor(deps: CaptureAccumulatorDeps = {}) {
    this.config = { ...DEFAULT_CAPTURE_CONFIG, ...(deps.config ?? {}) };
    this.timers = deps.timers ?? globalTimers;
    this.onFlush = deps.onFlush;
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  private static key(projectId: string, checkoutId: string, sessionId: string): string {
    return `${projectId}\0${checkoutId}\0${sessionId}`;
  }

  private sessionFor(event: EnvelopeEvent): { key: string; state: SessionState } {
    const key = CaptureAccumulator.key(event.project_id, event.checkout_id, event.session_id);
    let state = this.sessions.get(key);
    if (!state) {
      state = {
        watermark: 0, flushedWatermark: 0,
        seenEventIds: [], seenEventIdSet: new Set(),
        seenToolUseIds: [], seenToolUseIdSet: new Set(),
      };
      this.sessions.set(key, state);
    }
    return { key, state };
  }

  private remember(state: SessionState, ids: string[], set: Set<string>, value: string): void {
    ids.push(value);
    set.add(value);
    while (ids.length > this.config.maxSeenPerSession) {
      const oldest = ids.shift();
      if (oldest !== undefined) set.delete(oldest);
    }
  }

  private drop(reason: string): void {
    this.counters.dropped++;
    this.counters.droppedByReason[reason] = (this.counters.droppedByReason[reason] ?? 0) + 1;
  }

  recordDrop(reason: string): void {
    this.drop(reason);
  }

  private clearBufferTimers(buffer: BufferState): void {
    if (buffer.idleTimer !== undefined) this.timers.clearTimeout(buffer.idleTimer);
    if (buffer.lifetimeTimer !== undefined) this.timers.clearTimeout(buffer.lifetimeTimer);
    buffer.idleTimer = undefined;
    buffer.lifetimeTimer = undefined;
  }

  private scheduleIdle(buffer: BufferState): void {
    if (buffer.idleTimer !== undefined) this.timers.clearTimeout(buffer.idleTimer);
    buffer.idleTimer = this.timers.setTimeout(() => this.flushBuffer(buffer.key, 'idle'), this.config.idleFlushMs);
  }

  private startBuffer(key: string, event: EnvelopeEvent, state: SessionState): BufferState {
    const buffer: BufferState = {
      key,
      project_id: event.project_id,
      checkout_id: event.checkout_id,
      session_id: event.session_id,
      events: [],
      tokens: 0,
      createdAt: this.nowMs(),
    };
    state.buffer = buffer;
    buffer.lifetimeTimer = this.timers.setTimeout(
      () => this.flushBuffer(key, 'hard_lifetime'), this.config.hardLifetimeMs);
    return buffer;
  }

  flushBuffer(key: string, reason: FlushReason): FlushBatch | null {
    const state = this.sessions.get(key);
    const buffer = state?.buffer;
    if (!state || !buffer || buffer.events.length === 0) return null;
    const batch: FlushBatch = {
      project_id: buffer.project_id,
      checkout_id: buffer.checkout_id,
      session_id: buffer.session_id,
      events: [...buffer.events],
      reason,
      flushed_at: new Date(this.nowMs()).toISOString(),
    };
    this.clearBufferTimers(buffer);
    state.buffer = undefined;
    for (const event of batch.events) {
      if (event.sequence > state.flushedWatermark) state.flushedWatermark = event.sequence;
    }
    this.counters.flushed++;
    this.counters.flushedEvents += batch.events.length;
    if (this.onFlush) {
      try { this.onFlush(batch); } catch { this.counters.flushErrors++; }
    }
    return batch;
  }

  /** Flush a specific project/checkout/session buffer. Returns null when empty. */
  flush(projectId: string, checkoutId: string, sessionId: string, reason: FlushReason = 'manual'): FlushBatch | null {
    return this.flushBuffer(CaptureAccumulator.key(projectId, checkoutId, sessionId), reason);
  }

  flushAll(reason: FlushReason = 'manual'): FlushBatch[] {
    const batches: FlushBatch[] = [];
    for (const state of [...this.sessions.values()]) {
      if (state.buffer) {
        const batch = this.flushBuffer(state.buffer.key, reason);
        if (batch) batches.push(batch);
      }
    }
    return batches;
  }

  /** Pending (unflushed) events for a session, as a copy. */
  getPending(projectId: string, checkoutId: string, sessionId: string): EnvelopeEvent[] {
    return [...(this.sessions.get(CaptureAccumulator.key(projectId, checkoutId, sessionId))?.buffer?.events ?? [])];
  }

  getWatermark(projectId: string, checkoutId: string, sessionId: string): Watermark {
    const state = this.sessions.get(CaptureAccumulator.key(projectId, checkoutId, sessionId));
    const buffer = state?.buffer;
    const pendingSequences = buffer?.events.map((event) => event.sequence) ?? [];
    return {
      project_id: projectId,
      checkout_id: checkoutId,
      session_id: sessionId,
      sequence: state?.watermark ?? 0,
      flushed_sequence: state?.flushedWatermark ?? 0,
      pending_sequence: pendingSequences.length ? Math.max(...pendingSequences) : (state?.flushedWatermark ?? 0),
      pending_events: buffer?.events.length ?? 0,
      pending_correction: buffer?.events.some((event) => event.kind === 'decision' || event.kind === 'correction') ?? false,
    };
  }

  getCounters(): CaptureCounters {
    let activeBuffers = 0;
    let bufferedEvents = 0;
    for (const state of this.sessions.values()) {
      if (state.buffer) {
        activeBuffers++;
        bufferedEvents += state.buffer.events.length;
      }
    }
    return {
      ...this.counters,
      droppedByReason: { ...this.counters.droppedByReason },
      activeBuffers,
      bufferedEvents,
    };
  }

  reset(): void {
    for (const state of this.sessions.values()) {
      if (state.buffer) this.clearBufferTimers(state.buffer);
    }
    this.sessions.clear();
    this.counters.accepted = 0;
    this.counters.duplicates = 0;
    this.counters.dropped = 0;
    this.counters.droppedByReason = {};
    this.counters.flushed = 0;
    this.counters.flushedEvents = 0;
    this.counters.flushErrors = 0;
  }

  enqueue(event: EnvelopeEvent): EnqueueResult {
    if (!isValidEnvelopeEvent(event)) {
      this.drop('invalid_envelope');
      return { accepted: false, dropped: true, reason: 'invalid_envelope' };
    }
    const { key, state } = this.sessionFor(event);

    if (state.seenEventIdSet.has(event.event_id)) {
      this.counters.duplicates++;
      return { accepted: false, duplicate: true, reason: 'duplicate_event_id' };
    }
    const toolUseId = event.tool?.tool_use_id;
    if (toolUseId && state.seenToolUseIdSet.has(toolUseId)) {
      this.counters.duplicates++;
      return { accepted: false, duplicate: true, reason: 'duplicate_tool_use_id' };
    }

    // Assign a server-side sequence when the client supplied none; never
    // let a late/out-of-order sequence roll the watermark back.
    const effective: EnvelopeEvent = Number.isInteger(event.sequence) && event.sequence > 0
      ? event
      : { ...event, sequence: state.watermark + 1 };
    if (effective.sequence > state.watermark) state.watermark = effective.sequence;

    let flushed: FlushBatch | null = null;
    let buffer = state.buffer;
    if (buffer && this.nowMs() - buffer.createdAt > this.config.hardLifetimeMs) {
      flushed = this.flushBuffer(key, 'hard_lifetime');
      buffer = state.buffer;
    }
    const tokens = estimateTokens(effective.content) + (effective.tool ? 16 : 0);
    if (buffer && (buffer.tokens + tokens > this.config.maxTaskTokens || buffer.events.length >= this.config.maxEventsPerBuffer)) {
      flushed = this.flushBuffer(key, 'token_cap');
      buffer = state.buffer;
    }
    if (!buffer) {
      // Bound live buffers: evict the oldest (counted as dropped, not flushed).
      if (this.countActiveBuffers() >= this.config.maxBuffers) {
        const oldest = this.oldestBufferKey();
        if (oldest) {
          const evicted = this.sessions.get(oldest)?.buffer;
          if (evicted) {
            this.clearBufferTimers(evicted);
            this.sessions.get(oldest)!.buffer = undefined;
            this.drop(`buffer_evicted:${evicted.events.length}`);
          }
        }
      }
      buffer = this.startBuffer(key, effective, state);
    }

    buffer.events.push(effective);
    buffer.tokens += tokens;
    this.remember(state, state.seenEventIds, state.seenEventIdSet, effective.event_id);
    if (toolUseId) this.remember(state, state.seenToolUseIds, state.seenToolUseIdSet, toolUseId);
    this.counters.accepted++;
    this.scheduleIdle(buffer);

    const flushReason = FLUSH_KINDS[effective.kind];
    if (effective.kind === 'session_end' || (flushReason && this.config.flushOnDecisionCorrection)) {
      flushed = this.flushBuffer(key, effective.kind === 'session_end' ? 'session_end' : flushReason);
    }
    return { accepted: true, flushed };
  }

  private countActiveBuffers(): number {
    let count = 0;
    for (const state of this.sessions.values()) if (state.buffer) count++;
    return count;
  }

  private oldestBufferKey(): string | undefined {
    let oldestKey: string | undefined;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [key, state] of this.sessions) {
      if (state.buffer && state.buffer.createdAt < oldestAt) {
        oldestAt = state.buffer.createdAt;
        oldestKey = key;
      }
    }
    return oldestKey;
  }
}

/** Process-wide accumulator used by the worker ingest path. */
export const captureAccumulator = new CaptureAccumulator();

export function getCaptureAccumulator(): CaptureAccumulator {
  return captureAccumulator;
}

export function enqueueEnvelope(event: EnvelopeEvent): EnqueueResult {
  return captureAccumulator.enqueue(event);
}

export function getWatermark(projectId: string, checkoutId: string, sessionId: string): Watermark {
  return captureAccumulator.getWatermark(projectId, checkoutId, sessionId);
}

export function getCaptureCounters(): CaptureCounters {
  return captureAccumulator.getCounters();
}

export function resetCaptureAccumulator(): void {
  captureAccumulator.reset();
}
