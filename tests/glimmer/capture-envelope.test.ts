import { describe, expect, it } from 'bun:test';
import {
  normalizeV1ChatMessage,
  normalizeV1ToolExecuteAfter,
  normalizeV2BusEvent,
  normalizeV2Prompt,
  normalizeV2TextEnded,
  normalizeV2ToolExecuteAfter,
  normalizeUserPromptInit,
  normalizeWorkerObservation,
  toEnvelope,
} from '../../src/services/glimmer/capture/envelope.js';
import type { ProjectResolution } from '../../src/services/glimmer/contracts.js';

const resolution: ProjectResolution = {
  project_id: 'project-1',
  checkout_id: 'checkout-1',
  root: '/repo',
  git_common_dir: '/repo/.git',
  branch: 'main',
  head: 'a'.repeat(40),
  dirty_revision: 'deadbeef'.repeat(8),
};

describe('envelope normalizers — user message with no tool call', () => {
  it('captures a V1 user message from text parts only', () => {
    const raw = normalizeV1ChatMessage({
      message: { role: 'user', sessionID: 's1', id: 'm1' },
      parts: [
        { type: 'text', text: 'Use SQLite, not Postgres' },
        { type: 'image' },
        { type: 'text', text: 'synthetic attachment expansion', synthetic: true },
      ],
    });
    expect(raw).toMatchObject({ actor: 'user', kind: 'user_message', session_id: 's1', content: 'Use SQLite, not Postgres' });
  });

  it('captures a V2 prompt (W1, no tool call)', () => {
    const raw = normalizeV2Prompt({ sessionID: 's2', prompt: { text: '  Actually, use SQLite  ' } });
    expect(raw).toMatchObject({ actor: 'user', kind: 'user_message', content: 'Actually, use SQLite' });
    expect(normalizeV2Prompt({ sessionID: 's2', prompt: { text: '   ' } })).toBeNull();
  });

  it('captures a worker init prompt as the only user source', () => {
    expect(normalizeUserPromptInit({ contentSessionId: 's3', prompt: 'hello', platformSource: 'opencode' }))
      .toMatchObject({ actor: 'user', kind: 'user_message', agent: 'opencode' });
    expect(normalizeUserPromptInit({ contentSessionId: 's3', prompt: '  ' })).toBeNull();
  });
});

describe('envelope normalizers — actor preservation', () => {
  it('never relabels V1 assistant text as user', () => {
    const raw = normalizeV1ChatMessage({
      message: { role: 'assistant', sessionID: 's1' },
      parts: [{ type: 'text', text: 'I switched to Postgres' }],
    });
    expect(raw).toMatchObject({ actor: 'assistant', kind: 'assistant_message' });
  });

  it('never relabels V2 assistant text as user', () => {
    expect(normalizeV2TextEnded({ data: { sessionID: 's1', text: 'Done, Postgres is in.' } }))
      .toMatchObject({ actor: 'assistant', kind: 'assistant_message' });
  });

  it('ignores non-user/non-assistant V1 roles', () => {
    expect(normalizeV1ChatMessage({ message: { role: 'system', sessionID: 's1' }, parts: [{ type: 'text', text: 'x' }] })).toBeNull();
  });
});

describe('envelope normalizers — tool status', () => {
  it('marks V1 tool results unknown, never success', () => {
    const raw = normalizeV1ToolExecuteAfter(
      { tool: 'bash', sessionID: 's1', callID: 'call-1' },
      { output: 'ok' },
    );
    expect(raw?.tool).toEqual({ name: 'bash', status: 'unknown', tool_use_id: 'call-1' });
  });

  it('preserves V2 failure as failure and completion as success', () => {
    expect(normalizeV2ToolExecuteAfter({ status: 'error', tool: 'bash', sessionID: 's1', id: 'e1', error: { message: 'boom' } }))
      .toMatchObject({ actor: 'tool', content: 'boom', tool: { name: 'bash', status: 'failure', tool_use_id: 'e1' } });
    expect(normalizeV2ToolExecuteAfter({ status: 'completed', tool: 'read', sessionID: 's1', id: 'e2', result: { content: [{ type: 'text', text: 'file body' }] } }))
      .toMatchObject({ content: 'file body', tool: { name: 'read', status: 'success', tool_use_id: 'e2' } });
    expect(normalizeV2ToolExecuteAfter({ tool: 'read', sessionID: 's1', id: 'e3', result: 'x' })?.tool?.status)
      .toBe('unknown');
  });

  it('maps worker is_error responses to failure, everything else to unknown', () => {
    expect(normalizeWorkerObservation({ contentSessionId: 's1', toolName: 'bash', toolResponse: { is_error: true, error: 'bad' }, toolUseId: 't1' })?.tool)
      .toEqual({ name: 'bash', status: 'failure', tool_use_id: 't1' });
    expect(normalizeWorkerObservation({ contentSessionId: 's1', toolName: 'bash', toolResponse: 'fine', toolUseId: 't2' })?.tool?.status)
      .toBe('unknown');
    expect(normalizeWorkerObservation({ contentSessionId: 's1', toolName: 'assistant_message', toolResponse: 'hi' }))
      .toMatchObject({ actor: 'assistant', kind: 'assistant_message' });
  });

  it('maps V2 bus turn/session signals and ignores session.tool.called', () => {
    expect(normalizeV2BusEvent({ type: 'session.execution.succeeded', data: { sessionID: 's1' } })?.kind).toBe('turn_end');
    expect(normalizeV2BusEvent({ type: 'session.compaction.ended', data: { sessionID: 's1' } })?.kind).toBe('compaction');
    expect(normalizeV2BusEvent({ type: 'session.deleted', data: { sessionID: 's1' } })?.kind).toBe('session_end');
    expect(normalizeV2BusEvent({ type: 'session.tool.called', data: { sessionID: 's1' } })).toBeNull();
  });
});

describe('toEnvelope', () => {
  it('stamps identity from resolution only, not from raw input', () => {
    const raw = normalizeV2Prompt({ sessionID: 's9', prompt: { text: 'q' } })!;
    const event = toEnvelope(raw, resolution, { eventId: 'evt-1', sequence: 3, nowMs: Date.parse('2026-12-25T00:00:00.000Z') });
    expect(event).toMatchObject({
      schema: 1, event_id: 'evt-1', project_id: 'project-1', checkout_id: 'checkout-1',
      head: 'a'.repeat(40), session_id: 's9', sequence: 3, actor: 'user',
      observed_at: '2026-12-25T00:00:00.000Z',
    });
    expect(Number.isInteger(event.workspace_revision)).toBe(true);
  });
});
