/**
 * Researcher synthesis (Scope v2 section 6): the LLM sees ONLY eligible
 * claims + live facts (history mode additionally sees lifecycle-labelled
 * historical claims, kept apart). Strict JSON output, runtime-validated;
 * invalid output falls back to a deterministic template and `partial`.
 * A parse/schema failure (`invalid_json` / `schema`) is retried exactly
 * once with a content-free repair prompt; generate failures and
 * post-parse semantic failures (unknown cited ids, missing kind
 * markers, no sources cited) never retry.
 */
import type { AskSource, Claim, LlmEndpoint } from '../contracts.js';
import type { LiveFact } from './types.js';

export interface SynthesisResult {
  answer: string;
  usedSourceIds: string[];
  limitations: string[];
  fallback: boolean;
  /** Generate attempts made (1, or 2 when the single repair retry ran). */
  attempts?: number;
}

export function sourceIdForClaim(claim: Claim): string {
  return claim.id;
}

export function buildSources(claims: Claim[], historyClaims: Claim[], liveFacts: LiveFact[]): AskSource[] {
  const sources: AskSource[] = [];
  const seen = new Set<string>();
  const add = (source: AskSource) => {
    if (seen.has(source.id)) return;
    seen.add(source.id);
    sources.push(source);
  };
  for (const claim of claims) {
    add({
      id: claim.id,
      kind: claim.lifecycle === 'active' ? 'claim' : `claim:${claim.lifecycle}`,
      locator: `memory:${claim.id}@v${claim.revision}`,
      revision: `v${claim.revision}`,
      scope: claim.scope,
    });
  }
  for (const claim of historyClaims) {
    add({
      id: claim.id,
      kind: `claim:${claim.lifecycle}`,
      locator: `memory:${claim.id}@v${claim.revision}`,
      revision: `v${claim.revision}`,
      scope: claim.scope,
    });
  }
  for (const fact of liveFacts) {
    add({ id: fact.id, kind: 'live_file', locator: fact.locator, revision: fact.fingerprint ?? undefined, scope: { kind: 'global', project_id: null, key: null } });
  }
  return sources;
}

function claimKindLabel(claim: Claim): string {
  if (claim.lifecycle !== 'active') return `historical (${claim.lifecycle})`;
  if (claim.scope.kind === 'global') return 'observed (global)';
  return claim.predicate ? 'selected (decision/claim)' : 'observed';
}

export function buildSynthesisPrompt(input: {
  question: string;
  claims: Claim[];
  historyClaims: Claim[];
  liveFacts: LiveFact[];
  sources: AskSource[];
  /** Prompt-shaping target only (Scope v2 amendment 8): rendered as a
   *  `~N token` instruction in the system prompt. Never sent as
   *  `maxTokens` / `max_tokens` on the generate call. */
  maxAnswerTokens?: number;
}): { system: string; user: string } {
  const sourceById = new Map(input.sources.map((s) => [s.id, s]));
  const lines: string[] = [`Question: ${input.question}`, '', 'Evidence (only these may be cited):'];
  for (const claim of input.claims) {
    lines.push(`- [SOURCE id=${claim.id} kind=claim lifecycle=${claim.lifecycle} scope=${claim.scope.kind}] ${claim.statement} (subject=${claim.subject} predicate=${claim.predicate} object=${claim.object})`);
  }
  for (const claim of input.historyClaims) {
    lines.push(`- [SOURCE id=${claim.id} kind=history lifecycle=${claim.lifecycle} scope=${claim.scope.kind}] ${claim.statement} (subject=${claim.subject} predicate=${claim.predicate} object=${claim.object})`);
  }
  for (const fact of input.liveFacts) {
    lines.push(`- [SOURCE id=${fact.id} kind=live_file locator=${fact.locator}] live file: ${fact.text}`);
  }
  void sourceById;
  const system = [
    'You are a researcher answering a project-memory question from the evidence only.',
    'Reply with JSON only — no prose, no markdown fences.',
    'Schema: {"answer": "<concise factual answer>", "used_source_ids": ["<ids from Evidence only>"], "limitations": ["<short limitation, may be empty>"]}.',
    'Distinguish selected (decided) state from configured (live file) state, observed claims, and historical claims when those kinds are present.',
    'Never invent a source id. If the evidence does not answer the question, say so in the answer and use an empty used_source_ids list.',
  ];
  // Prompt shaping only: a `~N` target in the prompt, not a generation cap.
  if (typeof input.maxAnswerTokens === 'number' && Number.isFinite(input.maxAnswerTokens) && input.maxAnswerTokens > 0) {
    system.push(`Keep the answer to about ~${input.maxAnswerTokens} tokens.`);
  }
  return {
    system: system.join('\n'),
    user: lines.join('\n'),
  };
}

const FALLBACK_STOPWORDS = new Set(['which', 'what', 'when', 'where', 'who', 'why', 'how', 'the', 'and', 'for', 'are', 'you', 'we', 'our', 'using', 'used', 'use', 'is', 'do', 'does', 'did', 'can', 'could', 'should', 'would', 'with', 'from', 'that', 'this', 'have', 'has', 'had', 'about', 'into', 'away', 'now', 'current', 'please', 'tell', 'show', 'give', 'me', 'a', 'an', 'to', 'of', 'in', 'on', 'at', 'by']);

function questionTokens(question: string): string[] {
  return [...new Set(question.toLowerCase().split(/[^a-z0-9_-]+/).filter((t) => t.length >= 3 && !FALLBACK_STOPWORDS.has(t)))];
}

/** Rank eligible sources by distinct question-term overlap (stable
 *  original-order tie-break) and keep the top `cap`. Without a question,
 *  original order is preserved (legacy behaviour). */
export function rankFallbackSources<T extends { id: string; text: string }>(
  entries: T[], question: string | undefined, cap = 3,
): T[] {
  if (!question) return entries.slice(0, cap);
  const tokens = questionTokens(question);
  return entries
    .map((entry, index) => ({
      entry, index,
      score: tokens.filter((t) => entry.text.toLowerCase().includes(t)).length,
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, cap)
    .map((r) => r.entry as T);
}

export interface FallbackSelection {
  answer: string;
  usedSourceIds: string[];
}

/** Deterministic fallback citing only the top-overlap sources (cap 3),
 *  not every eligible source. Used when the LLM is invalid/unavailable. */
export function fallbackSelection(
  claims: Claim[], historyClaims: Claim[], liveFacts: LiveFact[], question?: string,
): FallbackSelection {
  const rendered: Array<{ id: string; text: string; render: string }> = [];
  for (const claim of claims) {
    rendered.push({
      id: claim.id, text: claim.statement,
      render: `Selected/observed (${claim.lifecycle}, scope=${claim.scope.kind}): ${claim.statement} [${claim.id}]`,
    });
  }
  for (const fact of liveFacts) {
    rendered.push({
      id: fact.id, text: fact.text,
      render: `Configured (live file ${fact.locator}): ${fact.text} [${fact.id}]`,
    });
  }
  for (const claim of historyClaims) {
    rendered.push({
      id: claim.id, text: claim.statement,
      render: `Historical (${claim.lifecycle}): ${claim.statement} [${claim.id}]`,
    });
  }
  const picked = rankFallbackSources(rendered, question, 3);
  if (picked.length === 0) return { answer: 'No eligible evidence was found for this question.', usedSourceIds: [] };
  return { answer: picked.map((p) => p.render).join(' '), usedSourceIds: picked.map((p) => p.id) };
}

/** Deterministic answer from facts alone — used when the LLM is invalid/unavailable. */
export function fallbackTemplate(claims: Claim[], historyClaims: Claim[], liveFacts: LiveFact[], question?: string): string {
  return fallbackSelection(claims, historyClaims, liveFacts, question).answer;
}

/**
 * Discriminated parse outcome. `invalid_json` / `schema` are the ONLY
 * retryable failures (the repair retry); `unknown_source` is a semantic
 * failure (a citation naming a non-existent source) and must not retry.
 * The two retryable kinds stay content-free: callers see the category
 * only, never the invalid text.
 */
export type SynthesisParseOutcome =
  | { kind: 'ok'; answer: string; usedSourceIds: string[]; limitations: string[] }
  | { kind: 'invalid_json' }
  | { kind: 'schema' }
  | { kind: 'unknown_source' };

function parseSynthesis(text: string, validIds: Set<string>): SynthesisParseOutcome {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return { kind: 'invalid_json' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { kind: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'schema' };
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.answer !== 'string' || !obj.answer.trim()) return { kind: 'schema' };
  if (!Array.isArray(obj.used_source_ids) || !obj.used_source_ids.every((v) => typeof v === 'string')) return { kind: 'schema' };
  if (!Array.isArray(obj.limitations) || !obj.limitations.every((v) => typeof v === 'string')) return { kind: 'schema' };
  const usedSourceIds = (obj.used_source_ids as string[]).filter((id) => validIds.has(id));
  // A citation that names a non-existent source is a semantic failure:
  // distinct from a malformed envelope, so it does not trigger a retry.
  if (usedSourceIds.length !== (obj.used_source_ids as string[]).length) return { kind: 'unknown_source' };
  return { kind: 'ok', answer: obj.answer.trim(), usedSourceIds, limitations: obj.limitations as string[] };
}

const KIND_MARKERS: Record<string, string[]> = {
  decision: ['selected', 'decision', 'decided'],
  live: ['configured', 'live', 'live file'],
  observed: ['observed'],
  history: ['historical', 'history', 'superseded'],
};

function kindMarkersPresent(claims: Claim[], historyClaims: Claim[], liveFacts: LiveFact[], answer: string): boolean {
  const lower = answer.toLowerCase();
  const has = (words: string[]) => words.some((w) => lower.includes(w));
  if (liveFacts.length > 0 && !has(KIND_MARKERS.live!)) return false;
  if (claims.length > 0 && !has([...KIND_MARKERS.decision!, ...KIND_MARKERS.observed!])) return false;
  if (historyClaims.length > 0 && !has(KIND_MARKERS.history!)) return false;
  return true;
}

function semanticPass(
  input: { claims: Claim[]; historyClaims: Claim[]; liveFacts: LiveFact[]; sources: AskSource[] },
  parsed: Extract<SynthesisParseOutcome, { kind: 'ok' }>,
): boolean {
  if (parsed.usedSourceIds.length === 0 && input.sources.length > 0) return false;
  if (!kindMarkersPresent(input.claims, input.historyClaims, input.liveFacts, parsed.answer)) return false;
  return true;
}

export async function synthesize(
  llm: LlmEndpoint,
  input: { question: string; claims: Claim[]; historyClaims: Claim[]; liveFacts: LiveFact[]; sources: AskSource[]; maxAnswerTokens?: number },
): Promise<SynthesisResult> {
  const validIds = new Set(input.sources.map((s) => s.id));
  const { system, user } = buildSynthesisPrompt(input);
  const fallback = (attempts: number): SynthesisResult => {
    const selection = fallbackSelection(input.claims, input.historyClaims, input.liveFacts, input.question);
    return {
      answer: selection.answer,
      usedSourceIds: selection.usedSourceIds,
      limitations: ['synthesis_fallback'],
      fallback: true,
      attempts,
    };
  };

  // Attempt 1. Any generate throw (typed LlmUnavailableError / timeout /
  // unavailable, or any other) propagates to the deterministic fallback
  // immediately — exactly one call, never a retry.
  let first: { text: string };
  try {
    // No `maxTokens`: the ask budget reaches the model only as the
    // `~N token` prompt instruction above (Scope v2 amendment 8).
    first = await llm.generate({ role: 'researcher', system, user });
  } catch {
    return fallback(1);
  }
  const firstParsed = parseSynthesis(first.text, validIds);
  if (firstParsed.kind === 'ok') {
    // Semantic validations after a successful parse do NOT retry.
    return semanticPass(input, firstParsed) ? { ...firstParsed, fallback: false, attempts: 1 } : fallback(1);
  }
  if (firstParsed.kind === 'unknown_source') return fallback(1);

  // Exactly one repair retry, for parse/schema failures only. The repair
  // prompt carries ONLY the content-free reason category plus the same
  // system/user facts — the raw invalid output is never echoed back.
  const repairUser = `${user}\n\nRepair attempt: the previous response failed validation (reason: ${firstParsed.kind}). Return corrected JSON only in the required schema, citing only Evidence ids above.`;
  let second: { text: string };
  try {
    second = await llm.generate({ role: 'researcher', system, user: repairUser });
  } catch {
    return fallback(2);
  }
  const secondParsed = parseSynthesis(second.text, validIds);
  if (secondParsed.kind === 'ok' && semanticPass(input, secondParsed)) {
    return { ...secondParsed, fallback: false, attempts: 2 };
  }
  return fallback(2);
}
