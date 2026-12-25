/**
 * Evidence redaction + anchoring helpers.
 *
 * Evidence anchors are locators + digests, never raw transcripts.
 * The excerpt used for the digest is credential-redacted and capped
 * at 500 characters; only its SHA-256 digest is persisted through
 * BrainStore (EvidenceInput has no excerpt field — see loop.ts note).
 */
import { createHash } from 'node:crypto';
import type { EnvelopeEvent, EvidenceKind } from '../contracts.js';

export const MAX_EXCERPT_CHARS = 500;

const CREDENTIAL_PATTERNS: readonly { pattern: RegExp; replacement: string }[] = [
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, replacement: '[REDACTED:PRIVATE_KEY]' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[REDACTED:AWS_KEY]' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: '[REDACTED:GITHUB_TOKEN]' },
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED:API_KEY]' },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: '[REDACTED:SLACK_TOKEN]' },
  { pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, replacement: '[REDACTED:JWT]' },
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: 'Bearer [REDACTED]' },
  { pattern: /\b(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|token)\s*[:=]\s*\S+/gi, replacement: '$1=[REDACTED]' },
];

/** Redact credential-shaped spans. Non-credential text passes through. */
export function redactContent(content: string): string {
  let out = content;
  for (const { pattern, replacement } of CREDENTIAL_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Redacted excerpt used for evidence digests (<= 500 chars). */
export function redactedExcerpt(content: string): string {
  return redactContent(content).slice(0, MAX_EXCERPT_CHARS);
}

export function excerptDigest(content: string): string {
  return `sha256:${createHash('sha256').update(redactedExcerpt(content), 'utf8').digest('hex')}`;
}

/** Deterministic locator: event + session (+ tool_use_id when present). */
export function evidenceLocator(event: EnvelopeEvent): string {
  let locator = `event:${event.event_id}:session:${event.session_id}`;
  if (event.tool?.tool_use_id) locator += `:tool_use:${event.tool.tool_use_id}`;
  return locator;
}

export function evidenceKindForEvent(event: EnvelopeEvent): EvidenceKind {
  if (event.actor === 'tool' || event.tool) {
    const name = (event.tool?.name ?? '').toLowerCase();
    if (/(test|spec|pytest|vitest|jest|bun\s*test)/.test(name)) return 'test';
    if (/(git|commit|merge)/.test(name)) return 'commit';
    if (/(file|edit|write|read|create|delete|patch)/.test(name)) return 'file';
    return 'observation';
  }
  return 'statement';
}

export function hasToolEvidence(events: readonly EnvelopeEvent[]): boolean {
  return events.some((event) => event.actor === 'tool' || event.tool !== undefined);
}
