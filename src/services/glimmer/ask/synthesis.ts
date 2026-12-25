/**
 * Researcher synthesis (Scope v2 section 6): the LLM sees ONLY eligible
 * claims + live facts (history mode additionally sees lifecycle-labelled
 * historical claims, kept apart). Strict JSON output, runtime-validated;
 * invalid output falls back to a deterministic template and `partial`.
 */
import type { AskSource, Claim, LlmEndpoint } from '../contracts.js';
import type { LiveFact } from './types.js';

export interface SynthesisResult {
  answer: string;
  usedSourceIds: string[];
  limitations: string[];
  fallback: boolean;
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

/** Deterministic answer from facts alone — used when the LLM is invalid/unavailable. */
export function fallbackTemplate(claims: Claim[], historyClaims: Claim[], liveFacts: LiveFact[]): string {
  const parts: string[] = [];
  for (const claim of claims) {
    parts.push(`Selected/observed (${claim.lifecycle}, scope=${claim.scope.kind}): ${claim.statement} [${claim.id}]`);
  }
  for (const fact of liveFacts) {
    parts.push(`Configured (live file ${fact.locator}): ${fact.text} [${fact.id}]`);
  }
  for (const claim of historyClaims) {
    parts.push(`Historical (${claim.lifecycle}): ${claim.statement} [${claim.id}]`);
  }
  return parts.length ? parts.join(' ') : 'No eligible evidence was found for this question.';
}

function parseSynthesis(text: string, validIds: Set<string>): { answer: string; usedSourceIds: string[]; limitations: string[] } | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.answer !== 'string' || !obj.answer.trim()) return null;
  if (!Array.isArray(obj.used_source_ids) || !obj.used_source_ids.every((v) => typeof v === 'string')) return null;
  if (!Array.isArray(obj.limitations) || !obj.limitations.every((v) => typeof v === 'string')) return null;
  const usedSourceIds = (obj.used_source_ids as string[]).filter((id) => validIds.has(id));
  // A citation that names a non-existent source invalidates the synthesis.
  if (usedSourceIds.length !== (obj.used_source_ids as string[]).length) return null;
  return { answer: obj.answer.trim(), usedSourceIds, limitations: obj.limitations as string[] };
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

export async function synthesize(
  llm: LlmEndpoint,
  input: { question: string; claims: Claim[]; historyClaims: Claim[]; liveFacts: LiveFact[]; sources: AskSource[]; maxAnswerTokens?: number },
): Promise<SynthesisResult> {
  const validIds = new Set(input.sources.map((s) => s.id));
  const { system, user } = buildSynthesisPrompt(input);
  try {
    // No `maxTokens`: the ask budget reaches the model only as the
    // `~N token` prompt instruction above (Scope v2 amendment 8).
    const result = await llm.generate({ role: 'researcher', system, user });
    const parsed = parseSynthesis(result.text, validIds);
    if (!parsed) throw new Error('invalid_synthesis');
    if (parsed.usedSourceIds.length === 0 && input.sources.length > 0) throw new Error('no_sources_cited');
    if (!kindMarkersPresent(input.claims, input.historyClaims, input.liveFacts, parsed.answer)) {
      throw new Error('kinds_not_distinguished');
    }
    return { ...parsed, fallback: false };
  } catch {
    return {
      answer: fallbackTemplate(input.claims, input.historyClaims, input.liveFacts),
      usedSourceIds: input.sources.map((s) => s.id),
      limitations: ['synthesis_fallback'],
      fallback: true,
    };
  }
}
