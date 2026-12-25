/**
 * Strict JSON parsing + runtime validation for writer/verifier output.
 *
 * The 8104 endpoint rejects `response_format` (Phase 0 §4), so the
 * brain asks for JSON in the prompt and validates here. Any parse or
 * shape failure is a typed error the loop turns into a dropped counter
 * with no commit — never a speculative row.
 */
import { SCOPE_KINDS, type ScopeKind } from '../contracts.js';

/** Knowledge claim types, Glimmer-Scope-v2 §4. */
export const CLAIM_TYPES = [
  'requirement', 'constraint', 'preference', 'decision', 'implementation',
  'observation', 'experiment', 'failure', 'procedure', 'issue', 'task', 'milestone',
  'discovery', 'proposal', 'question',
] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

export type RelationHint = 'supersedes' | 'reinforces' | 'related';
export const RELATION_HINTS: readonly RelationHint[] = ['supersedes', 'reinforces', 'related'];

export interface WriterClaim {
  type: ClaimType;
  subject: string;
  predicate: string;
  value: string;
  statement: string;
  scope_kind: ScopeKind;
  evidence_event_ids: string[];
  relation_hint?: RelationHint;
  supersedes_claim_id?: string;
}

export const VERDICT_KINDS = ['supported', 'contradicted', 'insufficient'] as const;
export type VerdictKind = (typeof VERDICT_KINDS)[number];

export interface VerifierVerdict {
  claim_index: number;
  verdict: VerdictKind;
  reason: string;
  relation_hint?: RelationHint;
  duplicate_claim_id?: string;
  related_claim_id?: string;
}

export class BrainValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'BrainValidationError';
    this.code = code;
  }
}

export function parseJsonObject(text: string): Record<string, unknown> {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new BrainValidationError('invalid_json', 'no JSON object found in model output');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    throw new BrainValidationError('invalid_json', 'model output is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BrainValidationError('invalid_json', 'model output is not a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function checkLength(value: string, field: string, max: number): void {
  if (value.length > max) {
    throw new BrainValidationError('invalid_claim', `${field} exceeds ${max} characters`);
  }
}

export function validateWriterClaim(raw: unknown): WriterClaim {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BrainValidationError('invalid_claim', 'claim is not an object');
  }
  const c = raw as Record<string, unknown>;
  for (const field of ['type', 'subject', 'predicate', 'value', 'statement', 'scope_kind'] as const) {
    if (!isNonEmptyString(c[field])) {
      throw new BrainValidationError('invalid_claim', `claim.${field} must be a non-empty string`);
    }
  }
  if (!(CLAIM_TYPES as readonly string[]).includes(c.type as string)) {
    throw new BrainValidationError('invalid_claim', `unknown claim type: ${String(c.type)}`);
  }
  if (!(SCOPE_KINDS as readonly string[]).includes(c.scope_kind as string)) {
    throw new BrainValidationError('invalid_claim', `unknown scope_kind: ${String(c.scope_kind)}`);
  }
  checkLength(c.subject as string, 'subject', 200);
  checkLength(c.predicate as string, 'predicate', 100);
  checkLength(c.value as string, 'value', 500);
  checkLength(c.statement as string, 'statement', 2000);
  if (!Array.isArray(c.evidence_event_ids) || c.evidence_event_ids.length === 0
      || !c.evidence_event_ids.every((id) => isNonEmptyString(id))) {
    throw new BrainValidationError('invalid_claim', 'claim.evidence_event_ids must be a non-empty string array');
  }
  const claim: WriterClaim = {
    type: c.type as ClaimType,
    subject: c.subject as string,
    predicate: c.predicate as string,
    value: c.value as string,
    statement: c.statement as string,
    scope_kind: c.scope_kind as ScopeKind,
    evidence_event_ids: [...(c.evidence_event_ids as string[])],
  };
  if (c.relation_hint !== undefined) {
    if (!RELATION_HINTS.includes(c.relation_hint as RelationHint)) {
      throw new BrainValidationError('invalid_claim', `unknown relation_hint: ${String(c.relation_hint)}`);
    }
    claim.relation_hint = c.relation_hint as RelationHint;
  }
  if (c.supersedes_claim_id !== undefined) {
    if (!isNonEmptyString(c.supersedes_claim_id)) {
      throw new BrainValidationError('invalid_claim', 'supersedes_claim_id must be a non-empty string');
    }
    claim.supersedes_claim_id = c.supersedes_claim_id as string;
  }
  return claim;
}

export function parseWriterOutput(text: string): WriterClaim[] {
  const parsed = parseJsonObject(text);
  if (!Array.isArray(parsed.claims)) {
    throw new BrainValidationError('invalid_json', 'writer output must contain a claims array');
  }
  return parsed.claims.map((raw) => validateWriterClaim(raw));
}

export function parseVerifierOutput(text: string, claimCount: number): VerifierVerdict[] {
  const parsed = parseJsonObject(text);
  if (!Array.isArray(parsed.verdicts)) {
    throw new BrainValidationError('invalid_json', 'verifier output must contain a verdicts array');
  }
  const seen = new Set<number>();
  const verdicts: VerifierVerdict[] = [];
  for (const raw of parsed.verdicts) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BrainValidationError('invalid_verdict', 'verdict is not an object');
    }
    const v = raw as Record<string, unknown>;
    if (!Number.isInteger(v.claim_index) || (v.claim_index as number) < 0 || (v.claim_index as number) >= claimCount) {
      throw new BrainValidationError('invalid_verdict', `verdict.claim_index out of range: ${String(v.claim_index)}`);
    }
    if (!(VERDICT_KINDS as readonly string[]).includes(v.verdict as string)) {
      throw new BrainValidationError('invalid_verdict', `unknown verdict: ${String(v.verdict)}`);
    }
    if (typeof v.reason !== 'string') {
      throw new BrainValidationError('invalid_verdict', 'verdict.reason must be a string');
    }
    if (seen.has(v.claim_index as number)) {
      throw new BrainValidationError('invalid_verdict', `duplicate verdict for claim_index ${v.claim_index}`);
    }
    seen.add(v.claim_index as number);
    const verdict: VerifierVerdict = {
      claim_index: v.claim_index as number,
      verdict: v.verdict as VerdictKind,
      reason: v.reason as string,
    };
    if (v.relation_hint !== undefined) {
      if (!RELATION_HINTS.includes(v.relation_hint as RelationHint)) {
        throw new BrainValidationError('invalid_verdict', `unknown relation_hint: ${String(v.relation_hint)}`);
      }
      verdict.relation_hint = v.relation_hint as RelationHint;
    }
    for (const field of ['duplicate_claim_id', 'related_claim_id'] as const) {
      if (v[field] !== undefined) {
        if (!isNonEmptyString(v[field])) {
          throw new BrainValidationError('invalid_verdict', `verdict.${field} must be a non-empty string`);
        }
        verdict[field] = v[field] as string;
      }
    }
    verdicts.push(verdict);
  }
  return verdicts;
}
