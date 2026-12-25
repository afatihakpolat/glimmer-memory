/**
 * Writer / verifier prompts. Separate role contexts, strict JSON only
 * (no `response_format` is ever sent — the 8104 endpoint 400s on it).
 * Evidence text passed to prompts is credential-redacted; only
 * redacted digests are ever persisted.
 */
import type { Claim, EnvelopeEvent } from '../contracts.js';
import { redactContent } from './redact.js';
import type { WriterClaim } from './validate.js';

export const WRITER_SYSTEM = [
  'You are the writer head of a project-memory brain. Extract atomic claims from the evidence events below.',
  'Reply with JSON only — no prose, no markdown fences. Schema:',
  '{"claims": [{"type": one of requirement|constraint|preference|decision|implementation|observation|experiment|failure|procedure|issue|task|milestone|discovery|proposal|question,',
  '"subject": short string, "predicate": short string, "value": concise object string, "statement": one sentence,',
  '"scope_kind": "global"|"project"|"branch"|"checkout"|"task", "evidence_event_ids": [event ids from the evidence only],',
  '"relation_hint": optional "supersedes"|"reinforces"|"related", "supersedes_claim_id": optional existing claim id}]}',
  'Rules: one independently changeable fact per claim. Only use evidence_event_ids that were provided.',
  'A tool event with status "failure" must become type "failure" — never describe a failed tool run as an implementation success.',
  'Never extract the reading/reporting instruction itself as a claim (no read_and_report, do_not_change, or report_* claims). When tool evidence contains file or config contents, extract the configured values themselves as "implementation" claims — subject = the file/config, predicate = the configured key, value = the exact value shown in the file.',
  'You propose scope_kind, but deterministic code decides the final scope by type after verification: decision/constraint and requirement/preference become project scope (requirement/preference keep "global" only for machine/user facts that are not project-specific); implementation/observation/failure/experiment become checkout scope; proposal/question become branch scope when the evidence event has a branch, otherwise project scope; discovery/procedure/issue/task/milestone become project scope unless you propose checkout/branch and the evidence is tool evidence. Propose the closest scope_kind; the code may override it.',
  'Set relation_hint "supersedes" only when the evidence explicitly replaces an existing related claim.',
].join('\n');

export const VERIFIER_SYSTEM = [
  'You are the verifier head, an adversarial disconfirming self-check. Judge each writer claim against the ORIGINAL evidence text and the related existing claims.',
  'Reply with JSON only — no prose, no markdown fences. Schema:',
  '{"verdicts": [{"claim_index": number, "verdict": "supported"|"contradicted"|"insufficient", "reason": one short sentence,',
  '"relation_hint": optional "supersedes"|"reinforces"|"related", "duplicate_claim_id": optional, "related_claim_id": optional}]}',
  'Definitions: supported = the evidence directly states or implies the claim; contradicted = the evidence shows the claim is false;',
  'insufficient = the evidence does not establish the claim either way. Default to insufficient when unsure.',
  'Set relation_hint "reinforces" and duplicate_claim_id only when a related claim already states the same fact and the new evidence is independent.',
].join('\n');

function evidenceBlock(events: readonly EnvelopeEvent[]): string {
  return events.map((event) => [
    `event_id=${event.event_id} actor=${event.actor} kind=${event.kind} agent=${event.agent} branch=${event.branch ?? 'detached'} checkout=${event.checkout_id}`,
    event.tool ? `tool=${event.tool.name} status=${event.tool.status ?? 'unknown'} tool_use_id=${event.tool.tool_use_id ?? ''}` : '',
    `content=${redactContent(event.content).slice(0, 4000)}`,
  ].filter(Boolean).join('\n')).join('\n---\n');
}

function relatedBlock(related: readonly Claim[]): string {
  if (related.length === 0) return '(none)';
  return related.map((claim) =>
    `claim_id=${claim.id} subject=${claim.subject} predicate=${claim.predicate} object=${claim.object} trust=${claim.trust_tier} scope=${claim.scope.kind} statement=${claim.statement}`,
  ).join('\n');
}

export function buildWriterUser(events: readonly EnvelopeEvent[], related: readonly Claim[]): string {
  return [
    'EVIDENCE EVENTS:',
    evidenceBlock(events),
    '',
    'RELATED EXISTING CLAIMS:',
    relatedBlock(related),
  ].join('\n');
}

export function buildVerifierUser(
  claims: readonly WriterClaim[],
  events: readonly EnvelopeEvent[],
  related: readonly Claim[],
): string {
  return [
    'CLAIMS TO JUDGE:',
    JSON.stringify(claims, null, 2),
    '',
    'ORIGINAL EVIDENCE (redacted):',
    evidenceBlock(events),
    '',
    'RELATED EXISTING CLAIMS:',
    relatedBlock(related),
  ].join('\n');
}
