/**
 * Keyword fallback routing + question classification, used when the
 * DecisionEndpoint's routeQuestion is unavailable or throws. The decision
 * endpoint is authoritative when it answers.
 */
import type { RouteKind } from '../contracts.js';

const HISTORY_RE = /\b(why|move|moved|migrat|history|previously|used to|before|supersed|replac|change[d]? from|away from|formerly|originally)\b/i;
const INVESTIGATE_RE = /\b(investigate|research|deep dive|dig into|trace|verify|audit)\b/i;
const CURRENT_RE = /\b(which|what|using|use|configured|config|implemented|selected|current|default|state|set up|setup)\b/i;

export function routeQuestionKeyword(question: string): RouteKind {
  if (HISTORY_RE.test(question)) return 'history';
  if (INVESTIGATE_RE.test(question)) return 'investigate';
  return 'current';
}

/** Does the question target configured / implemented (live) state? */
export function targetsConfiguredState(question: string, route?: RouteKind): boolean {
  if (route === 'history') return false;
  if (route === 'investigate') return true;
  return CURRENT_RE.test(question);
}

export const STOPWORDS = new Set([
  'which', 'what', 'when', 'where', 'who', 'why', 'how', 'the', 'and', 'for', 'are', 'you', 'we',
  'our', 'our', 'using', 'used', 'use', 'is', 'is', 'do', 'does', 'did', 'can', 'could', 'should',
  'would', 'with', 'from', 'that', 'this', 'have', 'has', 'had', 'about', 'into', 'away', 'now',
  'current', 'please', 'tell', 'show', 'give', 'me', 'a', 'an', 'to', 'of', 'in', 'on', 'at', 'by',
]);

/** Distinctive search terms from a question, in order, de-duplicated. */
export function questionTerms(question: string, max = 4): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of question.toLowerCase().split(/[^a-z0-9_-]+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw) || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
    if (out.length >= max) break;
  }
  return out;
}

/** Known subject/predicate probes for getClaimCurrent (heuristic only). */
export const SUBJECT_PREDICATE_PROBES: readonly [string, string, string][] = [
  // [keyword in question, subject, predicate]
  ['database', 'database', 'uses'],
  ['db', 'database', 'uses'],
  ['cache', 'cache', 'backend'],
  ['queue', 'queue', 'backend'],
  ['storage', 'storage', 'backend'],
  ['framework', 'framework', 'uses'],
  ['runtime', 'runtime', 'uses'],
  ['language', 'language', 'uses'],
];

export function probesFor(question: string): [string, string][] {
  const lower = question.toLowerCase();
  return SUBJECT_PREDICATE_PROBES
    .filter(([keyword]) => lower.includes(keyword))
    .map(([, subject, predicate]) => [subject, predicate] as [string, string]);
}
