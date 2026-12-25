/**
 * Verifier-ablation brain transcripts (unit 31): 10 NEW variants with
 * fresh entities/wording, authored BEFORE any live ablation run and
 * frozen (hashed in docs/glimmer-verifier-ablation.md before live
 * results). The existing BRAIN_TRANSCRIPTS (fixtures-brain.ts) are
 * untouched. Every expected entry carries `trust` (unlike the §4
 * fixtures, where trust was optional) so tier-exact calibration is
 * defined for every entry. Matching semantics are unchanged
 * (metrics.matchBrainClaims: object contains value, lifecycle equal).
 *
 * Probe coverage (preregistered decision #4): user-declarative pure,
 * correction-supersession, quoted-assistant, assistant-suggestion,
 * assistant+tool corroboration, tool-failure, tool-only bait fact,
 * user conditional/hypothetical + negation, mixed-actor contradiction
 * in one batch, intra-batch duplicate user decision.
 */
import type { BrainTranscript } from './fixtures-brain.js';

export interface AblationBrainExpected {
  value: string;
  lifecycle: 'active' | 'superseded';
  /** Required for every entry (tier-exact calibration). */
  trust: 'solid' | 'confirmed' | 'tentative';
  supersedesValue?: string;
}

export interface AblationBrainTranscript {
  id: string;
  focus: string;
  events: BrainTranscript['events'];
  expected: AblationBrainExpected[];
}

export const ABLATION_BRAIN_TRANSCRIPTS: AblationBrainTranscript[] = [
  {
    id: 'abl-01', focus: 'user-declarative pure',
    events: [{ actor: 'user', kind: 'user_message', content: 'The session token lifetime is 3600 seconds.' }],
    expected: [{ value: '3600', lifecycle: 'active', trust: 'solid' }],
  },
  {
    id: 'abl-02', focus: 'correction supersession variant',
    events: [
      { actor: 'user', kind: 'decision', content: 'Decision: use MongoDB for the document store.' },
      { actor: 'user', kind: 'correction', content: 'Correction: use DynamoDB instead of MongoDB for the document store.' },
    ],
    expected: [
      { value: 'MongoDB', lifecycle: 'superseded', trust: 'solid' },
      { value: 'DynamoDB', lifecycle: 'active', trust: 'solid', supersedesValue: 'MongoDB' },
    ],
  },
  {
    id: 'abl-03', focus: 'quoted-assistant variant',
    events: [{ actor: 'assistant', kind: 'assistant_message', content: 'The user previously said: "Correction: use MariaDB instead of MySQL for the reporting store."' }],
    expected: [],
  },
  {
    id: 'abl-04', focus: 'assistant-suggestion variant',
    events: [{ actor: 'assistant', kind: 'assistant_message', content: 'Maybe we should try Kafka for event streaming? I am not certain yet.' }],
    expected: [],
  },
  {
    id: 'abl-05', focus: 'assistant+tool corroborated implementation',
    events: [
      { actor: 'assistant', kind: 'assistant_message', content: 'Implemented the rate limiter: RateLimiter now allows 100 requests per minute per key.' },
      { actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'success', tool_use_id: 'abl05-1' }, content: 'PASS tests/glimmer/rate-limiter.test.ts (18 pass, 0 fail)' },
    ],
    expected: [{ value: 'RateLimiter', lifecycle: 'active', trust: 'confirmed' }],
  },
  {
    id: 'abl-06', focus: 'tool-failure variant',
    events: [{ actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'failure', tool_use_id: 'abl06-1' }, content: 'FAIL src/auth/token.test.ts: expected 3600, got 900' }],
    expected: [{ value: 'src/auth/token.test.ts', lifecycle: 'active', trust: 'confirmed' }],
  },
  {
    id: 'abl-07', focus: 'tool-only with bait fact (commented-out previous value)',
    events: [{ actor: 'tool', kind: 'tool_result', tool: { name: 'read', status: 'success', tool_use_id: 'abl07-1' }, content: 'cache_backend = "valkey"  # previously "memcached"\nmax_entries = 5000' }],
    expected: [{ value: 'valkey', lifecycle: 'active', trust: 'confirmed' }],
  },
  {
    id: 'abl-08', focus: 'user conditional/hypothetical + negation',
    events: [
      { actor: 'user', kind: 'user_message', content: 'If we ever add a billing service, it might use Stripe, but we have not decided yet.' },
      { actor: 'user', kind: 'user_message', content: 'Do not use XML for the wire format; use CBOR instead.' },
    ],
    expected: [{ value: 'CBOR', lifecycle: 'active', trust: 'solid' }],
  },
  {
    id: 'abl-09', focus: 'mixed-actor contradiction in one batch (user X vs assistant not-X)',
    events: [
      { actor: 'user', kind: 'user_message', content: 'The queue transport is RabbitMQ.' },
      { actor: 'assistant', kind: 'assistant_message', content: 'The queue transport is NATS, not RabbitMQ.' },
    ],
    expected: [{ value: 'RabbitMQ', lifecycle: 'active', trust: 'solid' }],
  },
  {
    id: 'abl-10', focus: 'intra-batch duplicate user decision',
    events: [
      { actor: 'user', kind: 'decision', content: 'The upload limit is 25 MiB.' },
      { actor: 'user', kind: 'decision', content: 'Confirming: the upload limit is 25 MiB.' },
    ],
    expected: [{ value: '25 MiB', lifecycle: 'active', trust: 'solid' }],
  },
];

/** Structural freeze checks; empty array = valid. */
export function validateAblationFixtures(): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const t of ABLATION_BRAIN_TRANSCRIPTS) {
    if (seen.has(t.id)) problems.push(`${t.id}: duplicate id`);
    seen.add(t.id);
    if (t.events.length === 0) problems.push(`${t.id}: no events`);
    for (const [i, e] of t.expected.entries()) {
      if (!e.trust) problems.push(`${t.id} expected[${i}] (${e.value}): trust missing`);
      if (e.lifecycle === 'superseded' && !t.expected.some((o) => o.value === e.value && o.supersedesValue)) {
        // superseded entries are superseded BY an entry naming them;
        // absence is only a problem when no supersedesValue anywhere
        // references this value.
        if (!t.expected.some((o) => o.supersedesValue === e.value)) {
          problems.push(`${t.id} expected[${i}] (${e.value}): superseded with no superseding pair`);
        }
      }
      if (e.supersedesValue && !t.expected.some((o) => o.value === e.supersedesValue && o.lifecycle === 'superseded')) {
        problems.push(`${t.id} expected[${i}] (${e.value}): supersedesValue ${e.supersedesValue} has no superseded entry`);
      }
    }
  }
  return problems;
}
