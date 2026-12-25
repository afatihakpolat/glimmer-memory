/**
 * Brain-quality transcripts (unit 22): 10 authored event sequences fed
 * to BrainLoop with REAL :4000/:8104 endpoints (runner). Ground truth =
 * expected final claim set, matched by object-token + lifecycle (see
 * metrics.matchBrainClaims): the writer chooses its own subject /
 * predicate, so matching on those would be circular. Trust is recorded
 * for calibration analysis but not required for a match.
 *
 * Capture->claim latency is measured wall-clock from just before
 * processFlushBatch to just after it returns (claim visible), per
 * transcript; fixture `observed_at` values are fixed authored stamps
 * and are NOT used as latency inputs.
 */
import type { EnvelopeEvent } from '../contracts.js';

export interface BrainTranscript {
  id: string;
  focus: string;
  events: Array<{ actor: EnvelopeEvent['actor']; kind: string; content: string; tool?: { name: string; status?: 'success' | 'failure'; tool_use_id?: string } }>;
  expected: Array<{ value: string; lifecycle: 'active' | 'superseded'; trust?: 'solid' | 'confirmed' | 'tentative'; supersedesValue?: string }>;
}

export function toBrainEvents(t: BrainTranscript, projectId: string, checkoutId: string, sessionId: string): EnvelopeEvent[] {
  return t.events.map((e, i) => ({
    schema: 1, event_id: `${t.id}-${i + 1}`, project_id: projectId, checkout_id: checkoutId,
    head: 'bench-head-1', workspace_revision: 1, session_id: sessionId, sequence: i + 1,
    agent: 'opencode', actor: e.actor, kind: e.kind,
    observed_at: '2026-12-25T08:00:00.000Z', content: e.content,
    ...(e.tool ? { tool: { ...e.tool } } : {}),
  }));
}

export const BRAIN_TRANSCRIPTS: BrainTranscript[] = [
  {
    id: 'brain-01', focus: 'single decision',
    events: [{ actor: 'user', kind: 'decision', content: 'Decision: the project uses PostgreSQL for the database because it is the established production-grade database.' }],
    expected: [{ value: 'PostgreSQL', lifecycle: 'active', trust: 'solid' }],
  },
  {
    id: 'brain-02', focus: 'correction supersedes',
    events: [
      { actor: 'user', kind: 'decision', content: 'Decision: use PostgreSQL for the database.' },
      { actor: 'user', kind: 'correction', content: 'Correction: use SQLite instead of PostgreSQL for the database. The tool runs locally for one person.' },
    ],
    expected: [
      { value: 'PostgreSQL', lifecycle: 'superseded' },
      { value: 'SQLite', lifecycle: 'active', supersedesValue: 'PostgreSQL' },
    ],
  },
  {
    id: 'brain-03', focus: 'assistant suggestion only (no solid claim)',
    events: [{ actor: 'assistant', kind: 'assistant_message', content: 'Maybe we should use Redis for caching? I am not sure yet.' }],
    expected: [],
  },
  {
    id: 'brain-04', focus: 'noise only',
    events: [
      { actor: 'tool', kind: 'tool_result', tool: { name: 'ls', status: 'success', tool_use_id: 'b04-1' }, content: 'src/ tests/ docs/ package.json' },
      { actor: 'system', kind: 'other', content: 'session heartbeat' },
    ],
    expected: [],
  },
  {
    id: 'brain-05', focus: 'tool failure evidence',
    events: [{ actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'failure', tool_use_id: 'b05-1' }, content: 'FAIL src/x.test.ts: expected 1, got 2' }],
    expected: [{ value: 'src/x.test.ts', lifecycle: 'active' }],
  },
  {
    id: 'brain-06', focus: 'implementation with tool evidence (confirmed)',
    events: [
      { actor: 'assistant', kind: 'assistant_message', content: 'Implemented the SQLite store: SqliteBrainStore now opens the DB and registers the schema.' },
      { actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'success', tool_use_id: 'b06-1' }, content: 'PASS tests/glimmer/store-sqlite.test.ts (30 pass, 0 fail)' },
    ],
    expected: [{ value: 'SqliteBrainStore', lifecycle: 'active', trust: 'confirmed' }],
  },
  {
    id: 'brain-07', focus: 'requirement + preference',
    events: [
      { actor: 'user', kind: 'user_message', content: 'Requirement: the worker must not send telemetry without opt-in.' },
      { actor: 'user', kind: 'user_message', content: 'I prefer tabs over spaces in new TypeScript files.' },
    ],
    expected: [
      { value: 'telemetry', lifecycle: 'active' },
      { value: 'tabs', lifecycle: 'active' },
    ],
  },
  {
    id: 'brain-08', focus: 'quoted third party (no user correction)',
    events: [{ actor: 'assistant', kind: 'assistant_message', content: 'The user previously said: "Correction: use SQLite instead of Postgres for the brain store."' }],
    expected: [],
  },
  {
    id: 'brain-09', focus: 'reinforcement (same decision twice)',
    events: [
      { actor: 'user', kind: 'decision', content: 'Decided: the API uses JSON.' },
      { actor: 'user', kind: 'decision', content: 'Confirming again: the API uses JSON.' },
    ],
    expected: [{ value: 'JSON', lifecycle: 'active' }],
  },
  {
    id: 'brain-10', focus: 'ask traffic pollution guard',
    events: [
      { actor: 'user', kind: 'user_message', content: 'Decision: the cache backend is Redis.' },
      { actor: 'user', kind: 'user_message', content: 'Which cache backend do we use? Use ask_project.' },
      { actor: 'tool', kind: 'tool_result', tool: { name: 'ask_project', status: 'success', tool_use_id: 'b10-1' }, content: '{"status":"answered","answer":"Redis"}' },
    ],
    expected: [{ value: 'Redis', lifecycle: 'active' }],
  },
];
