import { describe, expect, it } from 'bun:test';
import { CaptureAccumulator, type CaptureTimers } from '../../src/services/glimmer/capture/accumulator.js';
import type { EnvelopeEvent, FlushBatch } from '../../src/services/glimmer/capture/types.js';

function fakeTimers() {
  let now = 0;
  const pending = new Map<number, { fn: () => void; due: number }>();
  let nextId = 1;
  // The accumulator stores handles opaquely; track ids on the returned object.
  const wrapped: CaptureTimers = {
    setTimeout: (fn, ms) => {
      const id = nextId++;
      pending.set(id, { fn, due: now + ms });
      return { __id: id, unref: () => {} } as unknown as { unref?: () => void };
    },
    clearTimeout: (handle) => { pending.delete((handle as unknown as { __id: number }).__id); },
  };
  return {
    timers: wrapped,
    advance(ms: number) {
      now += ms;
      const due = [...pending.entries()].filter(([, entry]) => entry.due <= now).sort((a, b) => a[1].due - b[1].due);
      for (const [id, entry] of due) {
        pending.delete(id);
        entry.fn();
      }
    },
    now: () => now,
  };
}

let counter = 0;
function event(overrides: Partial<EnvelopeEvent> = {}): EnvelopeEvent {
  counter++;
  return {
    schema: 1,
    event_id: `evt-${counter}`,
    project_id: 'project-1',
    checkout_id: 'checkout-1',
    head: null,
    workspace_revision: 1,
    session_id: 'session-1',
    sequence: counter,
    agent: 'opencode',
    actor: 'user',
    kind: 'user_message',
    observed_at: new Date().toISOString(),
    content: 'hello',
    ...overrides,
  };
}

function makeAccumulator(flushes: FlushBatch[], config: Record<string, unknown> = {}) {
  const clock = fakeTimers();
  const accumulator = new CaptureAccumulator({
    config: { idleFlushMs: 30_000, hardLifetimeMs: 900_000, maxTaskTokens: 8_192, ...config } as never,
    timers: clock.timers,
    onFlush: (batch) => flushes.push(batch),
    nowMs: clock.now,
  });
  return { accumulator, clock };
}

describe('capture accumulator — dedupe and watermark', () => {
  it('dedupes by event_id and by tool_use_id, first copy wins', () => {
    const { accumulator } = makeAccumulator([]);
    const first = event({ event_id: 'dup-1', content: 'first' });
    expect(accumulator.enqueue(first).accepted).toBe(true);
    const duplicate = accumulator.enqueue({ ...first, content: 'second' });
    expect(duplicate).toMatchObject({ accepted: false, duplicate: true, reason: 'duplicate_event_id' });
    expect(accumulator.getPending('project-1', 'checkout-1', 'session-1').map((e) => e.content)).toEqual(['first']);

    const tool = event({ event_id: 't-1', actor: 'tool', kind: 'tool_result', tool: { name: 'bash', status: 'unknown', tool_use_id: 'call-1' } });
    accumulator.enqueue(tool);
    expect(accumulator.enqueue({ ...tool, event_id: 't-2' })).toMatchObject({ duplicate: true, reason: 'duplicate_tool_use_id' });
    expect(accumulator.getCounters().duplicates).toBe(2);
  });

  it('out-of-order delivery is accepted but the watermark never rolls back', () => {
    const { accumulator } = makeAccumulator([]);
    accumulator.enqueue(event({ sequence: 10 }));
    accumulator.enqueue(event({ sequence: 4 }));
    accumulator.enqueue(event({ sequence: 7 }));
    expect(accumulator.getWatermark('project-1', 'checkout-1', 'session-1').sequence).toBe(10);
    expect(accumulator.getPending('project-1', 'checkout-1', 'session-1')).toHaveLength(3);
  });

  it('drops invalid envelopes and counts them without persisting anything', () => {
    const { accumulator } = makeAccumulator([]);
    expect(accumulator.enqueue({ ...event(), schema: 2 } as never).dropped).toBe(true);
    expect(accumulator.enqueue({ ...event(), event_id: '' }).dropped).toBe(true);
    expect(accumulator.getCounters().dropped).toBe(2);
    expect(accumulator.getPending('project-1', 'checkout-1', 'session-1')).toHaveLength(0);
  });

  it('assigns a sequence when the client supplied none', () => {
    const { accumulator } = makeAccumulator([]);
    const accepted = accumulator.enqueue(event({ sequence: 0 }));
    expect(accepted.accepted).toBe(true);
    expect(accumulator.getPending('project-1', 'checkout-1', 'session-1')[0]?.sequence).toBe(1);
  });
});

describe('capture accumulator — flush triggers', () => {
  it('flushes on idle after idleFlushMs', () => {
    const flushes: FlushBatch[] = [];
    const { accumulator, clock } = makeAccumulator(flushes, { idleFlushMs: 1_000 });
    accumulator.enqueue(event());
    clock.advance(999);
    expect(flushes).toHaveLength(0);
    clock.advance(1);
    expect(flushes).toHaveLength(1);
    expect(flushes[0]).toMatchObject({ reason: 'idle', session_id: 'session-1' });
    expect(accumulator.getPending('project-1', 'checkout-1', 'session-1')).toHaveLength(0);
  });

  it('flushes on hard lifetime even without idle', () => {
    const flushes: FlushBatch[] = [];
    const { accumulator, clock } = makeAccumulator(flushes, { idleFlushMs: 60_000, hardLifetimeMs: 5_000 });
    accumulator.enqueue(event());
    clock.advance(5_000);
    expect(flushes[0]?.reason).toBe('hard_lifetime');
  });

  it('flushes immediately on decision, correction, validated_outcome and task_boundary', () => {
    for (const [kind, reason] of [['decision', 'decision'], ['correction', 'correction'], ['validated_outcome', 'validated_outcome'], ['task_boundary', 'task_boundary']] as const) {
      const flushes: FlushBatch[] = [];
      const { accumulator } = makeAccumulator(flushes);
      accumulator.enqueue(event({ kind }));
      expect(flushes).toHaveLength(1);
      expect(flushes[0]?.reason).toBe(reason);
    }
  });

  it('flushes on session_end and reports the flushed watermark', () => {
    const flushes: FlushBatch[] = [];
    const { accumulator } = makeAccumulator(flushes);
    accumulator.enqueue(event({ sequence: 5 }));
    accumulator.enqueue(event({ kind: 'session_end', actor: 'system', sequence: 6 }));
    expect(flushes[0]?.reason).toBe('session_end');
    expect(accumulator.getWatermark('project-1', 'checkout-1', 'session-1'))
      .toMatchObject({ sequence: 6, flushed_sequence: 6, pending_events: 0 });
  });

  it('flushes the current buffer when the token cap would be exceeded', () => {
    const flushes: FlushBatch[] = [];
    const { accumulator } = makeAccumulator(flushes, { maxTaskTokens: 10 });
    accumulator.enqueue(event({ content: 'x'.repeat(16) })); // 4 tokens
    accumulator.enqueue(event({ content: 'y'.repeat(16) })); // 4 tokens
    const third = accumulator.enqueue(event({ content: 'z'.repeat(40) })); // 10 tokens -> cap flush first
    expect(third.flushed?.reason).toBe('token_cap');
    expect(flushes).toHaveLength(1);
    expect(accumulator.getPending('project-1', 'checkout-1', 'session-1')).toHaveLength(1);
  });

  it('exposes a pending-correction watermark while a correction is buffered', () => {
    const { accumulator } = makeAccumulator([], { flushOnDecisionCorrection: false });
    accumulator.enqueue(event({ kind: 'correction', actor: 'user' }));
    expect(accumulator.getWatermark('project-1', 'checkout-1', 'session-1').pending_correction).toBe(true);
    accumulator.flush('project-1', 'checkout-1', 'session-1');
    expect(accumulator.getWatermark('project-1', 'checkout-1', 'session-1').pending_correction).toBe(false);
  });

  it('returns a zero watermark for an unseen session', () => {
    const { accumulator } = makeAccumulator([]);
    expect(accumulator.getWatermark('nope', 'nope', 'nope'))
      .toMatchObject({ sequence: 0, flushed_sequence: 0, pending_events: 0, pending_correction: false });
  });
});
