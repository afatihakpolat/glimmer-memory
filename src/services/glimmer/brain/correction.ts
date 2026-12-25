/**
 * Deterministic correction/decision override.
 *
 * Spec rule (Glimmer-Scope-v2 §3, task 5 brief): an explicit user
 * correction must PROCESS even when the generative decision head says
 * IGNORE/ACCUMULATE. The decision head spends compute wisely, it does
 * not gate truth — a classifier miss on a correction is the worst
 * failure mode, so this override is deterministic (no LLM involved)
 * and protects corrections.
 *
 * Rule: actor must be `user` (assistant/system/tool text is never a
 * correction, even when it quotes one), AND one of:
 *   - envelope kind is `correction` or `decision` (capture kinds), or
 *   - the message matches a correction/decision signal pattern below
 *     (mirrors the InfoFunction set: correction, decision).
 * Patterns are deliberately narrow (negation / replacement / explicit
 * correction wording); ordinary questions and acknowledgements do not
 * match. When in doubt, the classifier decides.
 */
import type { EnvelopeEvent } from '../contracts.js';

const CORRECTION_PATTERNS: readonly RegExp[] = [
  /\bcorrection\b/i,
  /\bcorrect\s+(?:that|this|me|the)\b/i,
  /\bthat'?s\s+(?:wrong|incorrect|not\s+right)\b/i,
  /\bnot\s+correct\b/i,
  /\bmy\s+mistake\b/i,
  /\bi\s+meant\b/i,
  /\bactually\b/i,
  /\bno,\s+(?:use|use\s+the|go\s+with|switch|change)\b/i,
  /\buse\s+\S+\s+instead\b/i,
  /\binstead\s+of\b/i,
  /\bshould\s+be\s+\S/i,
  /\bchange\s+(?:that|it|this)\s+to\b/i,
  /\bgo\s+with\b/i,
  /\bdecided\s+to\b/i,
  /\bdecision:\s*\S/i,
  /\bswitch\s+to\s+\S/i,
  /\bfix\s+that\b/i,
  // D4 declarative decision patterns (actor=user only, gate above):
  // a clear durable assertion must PROCESS even when both decision
  // heads are down or say IGNORE.
  /\bselected\b/i,
  /\baccepted\b/i,
  /\bdecided\s+(?:on|that)\b/i,
  /\buse\s+\S+\s+for\s+\S/i,
  /\bswitch(?:ed)?\s+to\s+\S/i,
];

export function isExplicitCorrection(event: EnvelopeEvent): boolean {
  if (event.actor !== 'user') return false;
  if (event.kind === 'correction' || event.kind === 'decision') return true;
  const content = event.content ?? '';
  if (!content) return false;
  return CORRECTION_PATTERNS.some((pattern) => pattern.test(content));
}
