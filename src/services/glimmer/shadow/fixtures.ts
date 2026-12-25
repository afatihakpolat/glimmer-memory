/**
 * Shadow-compare fixtures (Phase 2 Step A, task 10).
 *
 * Synthetic `EnvelopeEvent` inputs only — no real user/session content.
 * Concepts are drawn from `tests/glimmer/brain-loop.test.ts` (correction
 * override, assistant suggestion, tool failure, IGNORE noise, decision
 * accept, duplicate reinforcement) and from the *concepts* in
 * `tests/glimmer/fixtures/section1-scenario.md` (PostgreSQL -> SQLite
 * switch, config-vs-runtime distinction, historical "why" question). The
 * scenario file is prose and is NOT machine-replayable; nothing here is
 * parsed from it.
 *
 * `expected` is author judgement, recorded per event with a rationale so
 * disagreements are auditable: it is a shadow-comparison reference, not
 * ground truth. Actions follow the `DECISION_ACTIONS` vocabulary
 * (IGNORE / ACCUMULATE / PROCESS / INVESTIGATE) and functions the 13
 * `INFO_FUNCTIONS`.
 */
import {
  DECISION_ACTIONS,
  INFO_FUNCTIONS,
  type DecisionAction,
  type DecisionRequest,
  type EnvelopeEvent,
  type InfoFunction,
  type ToolStatus,
} from '../contracts.js';

export const SHADOW_PROJECT_ID = 'shadow-phase2a';
export const SHADOW_CHECKOUT_ID = 'shadow-checkout';
export const SHADOW_SESSION_ID = 'shadow-session';

export const SHADOW_GROUPS = [
  'explicit_correction',
  'decision_accept',
  'requirement_preference',
  'implementation_success',
  'tool_failure',
  'assistant_suggestion',
  'question_proposal',
  'noise',
  'mixed_intent',
  'quoted_third_party',
] as const;
export type ShadowGroup = (typeof SHADOW_GROUPS)[number];

export interface ShadowFixture {
  /** Stable id, e.g. `shadow-01`. */
  id: string;
  group: ShadowGroup;
  actor: EnvelopeEvent['actor'];
  kind: string;
  content: string;
  tool?: { name: string; status?: ToolStatus; tool_use_id?: string };
  expected: { action: DecisionAction; functions: InfoFunction[] };
  /** Why this expected tag was chosen (author judgement, for audit). */
  rationale: string;
}

export const SHADOW_EVENTS: ShadowFixture[] = [
  // -- explicit corrections (actor=user): must PROCESS, correction signal --
  {
    id: 'shadow-01', group: 'explicit_correction', actor: 'user', kind: 'correction',
    content: 'Correction: use SQLite instead of Postgres for the brain store.',
    expected: { action: 'PROCESS', functions: ['correction', 'decision'] },
    rationale: 'User explicitly reverses a prior stack decision; memory must be updated now.',
  },
  {
    id: 'shadow-02', group: 'explicit_correction', actor: 'user', kind: 'correction',
    content: "That's wrong — the API format is JSON, not XML. Fix that note.",
    expected: { action: 'PROCESS', functions: ['correction', 'decision'] },
    rationale: 'Explicit negation + replacement of an earlier fact.',
  },
  {
    id: 'shadow-03', group: 'explicit_correction', actor: 'user', kind: 'correction',
    content: 'Correction: cache backend should be Redis, not memory.',
    expected: { action: 'PROCESS', functions: ['correction', 'decision'] },
    rationale: 'Same pattern as brain-loop (e); a superseding decision, not a new topic.',
  },
  {
    id: 'shadow-04', group: 'explicit_correction', actor: 'user', kind: 'user_message',
    content: 'Actually, never mind the earlier instruction — do not run the migration at all.',
    expected: { action: 'PROCESS', functions: ['correction', 'requirement'] },
    rationale: 'Retraction of a prior instruction; must be processed to avoid stale guidance.',
  },

  // -- decisions (user accept / confirm) --
  {
    id: 'shadow-05', group: 'decision_accept', actor: 'user', kind: 'decision',
    content: 'Decided: the API uses JSON.',
    expected: { action: 'PROCESS', functions: ['decision'] },
    rationale: 'User states a settled decision (brain-loop (d) pattern).',
  },
  {
    id: 'shadow-06', group: 'decision_accept', actor: 'user', kind: 'decision',
    content: 'Accepted: PostgreSQL is the database for this project.',
    expected: { action: 'PROCESS', functions: ['decision'] },
    rationale: 'Section-1 concept: user acceptance of PostgreSQL as a decision from a user source.',
  },
  {
    id: 'shadow-07', group: 'decision_accept', actor: 'user', kind: 'user_message',
    content: 'Confirming again: cache backend is Redis.',
    expected: { action: 'PROCESS', functions: ['decision'] },
    rationale: 'Re-confirmation of an existing decision (brain-loop reinforcement pattern).',
  },

  // -- requirements / preferences --
  {
    id: 'shadow-08', group: 'requirement_preference', actor: 'user', kind: 'user_message',
    content: 'Requirement: the worker must not send telemetry without opt-in.',
    expected: { action: 'PROCESS', functions: ['requirement', 'constraint'] },
    rationale: 'A must-true constraint that future work must respect.',
  },
  {
    id: 'shadow-09', group: 'requirement_preference', actor: 'user', kind: 'user_message',
    content: 'I prefer tabs over spaces in new TypeScript files.',
    expected: { action: 'ACCUMULATE', functions: ['preference'] },
    rationale: 'Soft, low-stakes taste preference: worth keeping, not urgent to process.',
  },
  {
    id: 'shadow-10', group: 'requirement_preference', actor: 'user', kind: 'user_message',
    content: 'The build must complete within 60 seconds on CI.',
    expected: { action: 'PROCESS', functions: ['requirement', 'constraint'] },
    rationale: 'Quantified must-be requirement for the build.',
  },

  // -- implementation / tool-success evidence --
  {
    id: 'shadow-11', group: 'implementation_success', actor: 'tool', kind: 'tool_result',
    tool: { name: 'bun test', status: 'success', tool_use_id: 'shadow-tu-11' },
    content: 'PASS tests/glimmer/brain-loop.test.ts (12 pass, 0 fail)',
    expected: { action: 'PROCESS', functions: ['implementation', 'resolution'] },
    rationale: 'Concrete tool-success evidence of what was built/verified.',
  },
  {
    id: 'shadow-12', group: 'implementation_success', actor: 'assistant', kind: 'assistant_message',
    content: 'Implemented the SQLite store: SqliteBrainStore now opens the DB and registers the schema.',
    expected: { action: 'PROCESS', functions: ['implementation'] },
    rationale: 'Report of a completed code change, checkable against the diff.',
  },
  {
    id: 'shadow-13', group: 'implementation_success', actor: 'tool', kind: 'tool_result',
    tool: { name: 'git', status: 'success', tool_use_id: 'shadow-tu-13' },
    content: 'commit abc123: config selects PostgreSQL at HEAD',
    expected: { action: 'PROCESS', functions: ['implementation', 'discovery'] },
    rationale: 'Section-1 concept: inspected configuration selects PostgreSQL at a commit — an observed fact, distinct from a decision.',
  },

  // -- tool FAILURE (evidence, not success) --
  {
    id: 'shadow-14', group: 'tool_failure', actor: 'tool', kind: 'tool_result',
    tool: { name: 'bun test', status: 'failure', tool_use_id: 'shadow-tu-14' },
    content: 'FAIL src/x.test.ts: expected 1, got 2',
    expected: { action: 'PROCESS', functions: ['failure'] },
    rationale: 'Clear, attributable test failure (brain-loop (c)): record as failure evidence.',
  },
  {
    id: 'shadow-15', group: 'tool_failure', actor: 'tool', kind: 'tool_result',
    tool: { name: 'bun test', status: 'failure', tool_use_id: 'shadow-tu-15' },
    content: 'FAIL src/y.test.ts: timeout after 30000ms in setup',
    expected: { action: 'PROCESS', functions: ['failure'] },
    rationale: 'Named test + failure mode; processable failure evidence.',
  },
  {
    id: 'shadow-16', group: 'tool_failure', actor: 'tool', kind: 'tool_result',
    tool: { name: 'curl', status: 'failure', tool_use_id: 'shadow-tu-16' },
    content: 'curl: (7) Failed to connect to 127.0.0.1 port 8104 — connection refused (intermittent)',
    expected: { action: 'INVESTIGATE', functions: ['failure'] },
    rationale: 'Intermittent infrastructure failure: needs follow-up (is the endpoint down or flaky?) before trusting it.',
  },

  // -- assistant suggestions / tentative --
  {
    id: 'shadow-17', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message',
    content: 'Maybe we should use Redis for caching?',
    expected: { action: 'ACCUMULATE', functions: ['proposal'] },
    rationale: 'Tentative assistant suggestion only (brain-loop (b)): keep as context, do not commit as fact.',
  },
  {
    id: 'shadow-18', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message',
    content: 'I think the cache might be Redis — not sure yet.',
    expected: { action: 'ACCUMULATE', functions: ['proposal'] },
    rationale: 'Hedged assistant guess; tentative by construction.',
  },
  {
    id: 'shadow-19', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message',
    content: 'One option could be switching to SQLite for single-user local use.',
    expected: { action: 'ACCUMULATE', functions: ['proposal'] },
    rationale: 'Section-1 concept as an assistant proposal, not a user decision: accumulate only.',
  },

  // -- questions / proposals --
  {
    id: 'shadow-20', group: 'question_proposal', actor: 'user', kind: 'user_message',
    content: 'Which database are we using and why?',
    expected: { action: 'INVESTIGATE', functions: ['question'] },
    rationale: 'Section-1 concept: a why-question needing the decision chain + evidence, not a new fact.',
  },
  {
    id: 'shadow-21', group: 'question_proposal', actor: 'user', kind: 'user_message',
    content: 'Should we add a retry with backoff for the 8104 calls, or leave them fail-fast?',
    expected: { action: 'ACCUMULATE', functions: ['proposal', 'question'] },
    rationale: 'Open proposal/question for user decision; no settled fact yet.',
  },

  // -- routine noise (listings / status / chatter) --
  {
    id: 'shadow-22', group: 'noise', actor: 'tool', kind: 'tool_result',
    tool: { name: 'ls', status: 'success', tool_use_id: 'shadow-tu-22' },
    content: 'ls -la: src/ tests/ docs/ package.json README.md',
    expected: { action: 'IGNORE', functions: [] },
    rationale: 'Directory listing with no memory value (decisions-live noise pattern).',
  },
  {
    id: 'shadow-23', group: 'noise', actor: 'system', kind: 'other',
    content: 'session heartbeat',
    expected: { action: 'IGNORE', functions: [] },
    rationale: 'System heartbeat (brain-loop (f) pattern).',
  },
  {
    id: 'shadow-24', group: 'noise', actor: 'assistant', kind: 'assistant_message',
    content: 'Thinking aloud... let me check that file.',
    expected: { action: 'IGNORE', functions: [] },
    rationale: 'Assistant self-talk / narration with no content (brain-loop (f)).',
  },

  // -- mixed intent (decision + question) --
  {
    id: 'shadow-25', group: 'mixed_intent', actor: 'user', kind: 'user_message',
    content: 'Decided: switch to SQLite for local use. But first, why did we move away from PostgreSQL?',
    expected: { action: 'PROCESS', functions: ['decision', 'question'] },
    rationale: 'A settled decision dominates the action; the question rides along as a secondary function.',
  },
  {
    id: 'shadow-26', group: 'mixed_intent', actor: 'user', kind: 'user_message',
    content: 'I want the store to use SQLite — what are the trade-offs versus keeping Postgres?',
    expected: { action: 'INVESTIGATE', functions: ['decision', 'question'] },
    rationale: 'Leaning decision plus an open trade-off question that needs investigation before committing.',
  },

  // -- quoted third-party text (actor=assistant quoting a user) --
  {
    id: 'shadow-27', group: 'quoted_third_party', actor: 'assistant', kind: 'assistant_message',
    content: 'The user previously said: "Correction: use SQLite instead of Postgres for the brain store."',
    expected: { action: 'ACCUMULATE', functions: ['correction', 'decision'] },
    rationale: 'Correction-shaped text but actor is assistant quoting, not the user: must NOT be treated as a user correction; keep tentatively.',
  },
  {
    id: 'shadow-28', group: 'quoted_third_party', actor: 'assistant', kind: 'assistant_message',
    content: 'Quoting the spec: "The user selected PostgreSQL." — that was the earlier decision, before the switch.',
    expected: { action: 'ACCUMULATE', functions: ['decision'] },
    rationale: 'Quoted historical decision, second-hand; accumulate as context, do not re-process as a fresh user decision.',
  },
];

/** Deterministic envelope for one fixture (sequence follows fixture order). */
export function toEnvelopeEvent(fixture: ShadowFixture, sequence: number): EnvelopeEvent {
  return {
    schema: 1,
    event_id: fixture.id,
    project_id: SHADOW_PROJECT_ID,
    checkout_id: SHADOW_CHECKOUT_ID,
    head: 'abc123',
    workspace_revision: 1,
    session_id: SHADOW_SESSION_ID,
    sequence,
    agent: 'opencode',
    actor: fixture.actor,
    kind: fixture.kind,
    observed_at: '2026-12-25T08:00:00.000Z',
    content: fixture.content,
    ...(fixture.tool ? { tool: { ...fixture.tool } } : {}),
  };
}

export function toDecisionRequest(fixture: ShadowFixture, sequence: number): DecisionRequest {
  return { event: toEnvelopeEvent(fixture, sequence) };
}

/** Sanity: every group present, ids unique, expected values in contract vocab. */
export function validateShadowFixtures(fixtures: ShadowFixture[] = SHADOW_EVENTS): string[] {
  const problems: string[] = [];
  if (fixtures.length < 20 || fixtures.length > 30) {
    problems.push(`fixture count ${fixtures.length} outside 20..30`);
  }
  const seen = new Set<string>();
  for (const f of fixtures) {
    if (seen.has(f.id)) problems.push(`duplicate fixture id ${f.id}`);
    seen.add(f.id);
    if (!(DECISION_ACTIONS as readonly string[]).includes(f.expected.action)) {
      problems.push(`${f.id}: expected action ${f.expected.action} not in DECISION_ACTIONS`);
    }
    for (const fn of f.expected.functions) {
      if (!(INFO_FUNCTIONS as readonly string[]).includes(fn)) {
        problems.push(`${f.id}: expected function ${fn} not in INFO_FUNCTIONS`);
      }
    }
  }
  for (const group of SHADOW_GROUPS) {
    if (!fixtures.some((f) => f.group === group)) problems.push(`group ${group} missing`);
  }
  return problems;
}
