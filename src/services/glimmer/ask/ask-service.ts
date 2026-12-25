/**
 * AskService (Scope v2 section 6): the single agent-facing operation.
 * Scope is resolved server-side, retrieval is scope-first, candidates are
 * freshness-checked before ranking, and only eligible claims + live facts
 * reach synthesis. History mode keeps superseded/ineligible claims apart
 * with lifecycle labels. No injection / context-export surface exists here.
 */
import {
  SCOPE_PRECEDENCE,
  type AskOperation, type AskRequest, type AskResponse, type AskSource, type AskStatus, type BrainStore, type Claim, type ClaimVersion, type DecisionEndpoint, type LlmEndpoint, type RouteKind, type ScopeRef,
} from '../contracts.js';
import { LiveDive } from './dive.js';
import { probesFor, routeQuestionKeyword, targetsConfiguredState } from './routing.js';
import { buildSources, synthesize } from './synthesis.js';
import type { AskConfig, AskServiceDeps, ResolvedScope } from './types.js';
import { DEFAULT_ASK_CONFIG } from './types.js';
import type { FreshnessService } from '../freshness/freshness-service.js';

function claimFromVersion(v: ClaimVersion): Claim {
  return {
    id: v.claim_id,
    version_id: v.id,
    revision: v.revision,
    subject: v.subject,
    predicate: v.predicate,
    object: v.object,
    statement: v.statement,
    scope: v.scope,
    trust_tier: v.trust_tier,
    lifecycle: v.lifecycle,
    created_at: v.created_at,
    updated_at: v.created_at,
  };
}

function pendingCount(w: { pending?: number; pending_events?: number; pending_correction?: boolean } | null | undefined): number {
  if (!w) return 0;
  if (typeof w.pending === 'number') return w.pending;
  if (typeof w.pending_events === 'number') return w.pending_events;
  return w.pending_correction ? 1 : 0;
}

export class AskService implements AskOperation {
  private readonly store: BrainStore;
  private readonly llm: LlmEndpoint;
  private readonly decision: DecisionEndpoint;
  private readonly freshness?: FreshnessService;
  private readonly resolveScope: AskServiceDeps['resolveScope'];
  private readonly captureWatermark?: AskServiceDeps['captureWatermark'];
  private readonly discoverFiles?: AskServiceDeps['discoverFiles'];
  private readonly config: AskConfig;
  private readonly deadlineMs: number;
  private readonly nowMs: () => number;
  private readonly sleepMs: (ms: number) => Promise<void>;

  constructor(deps: AskServiceDeps) {
    this.store = deps.store;
    this.llm = deps.llm;
    this.decision = deps.decision;
    this.freshness = deps.freshness;
    this.resolveScope = deps.resolveScope;
    this.captureWatermark = deps.captureWatermark;
    this.discoverFiles = deps.discoverFiles;
    this.config = { ...DEFAULT_ASK_CONFIG, ...(deps.config ?? {}) };
    this.deadlineMs = deps.deadlineMs ?? this.config.deadlineMs;
    this.nowMs = deps.nowMs ?? (() => Date.now());
    this.sleepMs = deps.sleepMs ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async ask(request: AskRequest): Promise<AskResponse> {
    const limitations: string[] = [];
    const asOfUnknown = { checkout: 'unknown', revision: 'unknown' };
    if (!request?.question?.trim()) {
      return { status: 'unknown', answer: 'No question was provided.', as_of: asOfUnknown, sources: [], limitations: ['invalid_request'] };
    }
    let resolved: ResolvedScope;
    try {
      resolved = await this.resolveScope();
    } catch {
      return { status: 'unavailable', answer: 'The request scope could not be resolved server-side.', as_of: asOfUnknown, sources: [], limitations: ['scope_unavailable'] };
    }
    const asOf = { checkout: resolved.checkout_id, revision: resolved.workspaceRevision || resolved.head || 'unknown' };

    // 1. Route (decision endpoint, tolerant keyword fallback).
    let route: RouteKind = routeQuestionKeyword(request.question);
    try {
      const routed = await this.decision.routeQuestion({ question: request.question, mode: request.mode });
      if (routed && (routed.route === 'current' || routed.route === 'history' || routed.route === 'investigate')) {
        route = routed.route;
      } else {
        limitations.push('route_fallback');
      }
    } catch {
      limitations.push('route_fallback');
    }
    const effectiveMode = request.mode ?? (route === 'history' ? 'history' : route === 'investigate' ? 'investigate' : 'auto');

    // 2. Watermark: do not present stale decisions as settled while a
    //    correction is still pending.
    if (this.captureWatermark) {
      const pending = await this.waitForWatermark();
      if (pending > 0) {
        return {
          status: 'partial',
          answer: 'A pending capture correction is still being processed, so the current state is not settled yet.',
          as_of: asOf,
          sources: [],
          limitations: [...limitations, 'pending_correction'],
        };
      }
    }

    const checkoutScope: ScopeRef = { kind: 'checkout', project_id: resolved.project_id, key: resolved.checkout_id };
    const projectScope: ScopeRef = { kind: 'project', project_id: resolved.project_id, key: null };
    const scopes: ScopeRef[] = resolved.checkout_id ? [checkoutScope, projectScope] : [projectScope];
    const primaryScope = scopes[0]!;

    // 3. Scope-first retrieval.
    const candidates = await this.retrieve(request.question, scopes);
    const byId = new Map<string, Claim>();
    for (const claim of candidates) {
      const existing = byId.get(claim.id);
      if (!existing || (existing.lifecycle !== 'active' && claim.lifecycle === 'active')) byId.set(claim.id, claim);
    }
    const allCandidates = [...byId.values()];

    // Freshness-check candidates BEFORE ranking into the answer.
    const freshnessByClaim = new Map<string, { eligible: boolean; reason: string }>();
    if (this.freshness && allCandidates.length > 0) {
      try {
        const outcomes = await this.freshness.checkClaims(allCandidates, {
          project_id: resolved.project_id,
          checkout_id: resolved.checkout_id,
          root: resolved.root,
          branch: resolved.branch,
          head: resolved.head,
          workspaceRevision: resolved.workspaceRevision,
        });
        for (const outcome of outcomes) freshnessByClaim.set(outcome.claim_id, { eligible: outcome.eligible, reason: outcome.reason });
        if (outcomes.some((o) => !o.eligible && o.reason !== 'no_registered_dependencies')) limitations.push('stale_evidence_excluded');
      } catch {
        limitations.push('freshness_check_unavailable');
      }
    }
    const isEligibleCurrent = (claim: Claim): boolean => {
      if (claim.lifecycle !== 'active') return false;
      const outcome = freshnessByClaim.get(claim.id);
      return outcome ? outcome.eligible : true;
    };
    // Scope precedence: a more specific claim (project over global, etc.)
    // overrides the same subject/predicate rather than conflicting with it.
    const eligibleClaims = dedupByPrecedence(allCandidates.filter(isEligibleCurrent));
    const historyClaims = effectiveMode === 'history'
      ? allCandidates.filter((c) => !isEligibleCurrent(c))
      : [];

    // 4. Live dive when the graph alone cannot answer configured state.
    const needDive = effectiveMode !== 'history'
      && (targetsConfiguredState(request.question, route) || eligibleClaims.length === 0);
    const dive = needDive
      ? await new LiveDive(this.config, this.discoverFiles, this.freshness).run(request.question, resolved.root)
      : { facts: [], toolCalls: 0, rounds: 0, discoveryUnavailable: false };
    if (needDive) {
      if (dive.discoveryUnavailable) limitations.push('reduced_coverage');
      else if (dive.facts.length === 0) limitations.push('no_live_evidence');
    }

    const sources = buildSources(eligibleClaims, historyClaims, dive.facts);

    // Conflict: eligible current claims disagree on the same subject/predicate.
    const conflict = findConflict(eligibleClaims);
    if (conflict) {
      limitations.push('conflicting_claims');
      return {
        status: 'conflict',
        answer: `Conflicting eligible claims for ${conflict.subject}/${conflict.predicate}: ${conflict.claims.map((c) => `${c.object} (${c.id})`).join(' vs ')}. Neither is picked silently.`,
        as_of: asOf,
        sources: sources.filter((s) => conflict.claims.some((c) => c.id === s.id)),
        limitations,
      };
    }

    if (sources.length === 0) {
      return {
        status: 'unknown',
        answer: 'I do not have eligible current evidence that answers this question.',
        as_of: asOf,
        sources: [],
        limitations: [...limitations, 'no_eligible_evidence'],
      };
    }

    // 5. Synthesis from eligible claims + live facts only.
    const result = await synthesize(this.llm, {
      question: request.question,
      claims: eligibleClaims,
      historyClaims,
      liveFacts: dive.facts,
      sources,
      maxAnswerTokens: request.max_answer_tokens ?? this.config.maxAnswerTokens,
    });
    const status: AskStatus = result.fallback || (dive.discoveryUnavailable && dive.facts.length === 0)
      ? 'partial'
      : 'answered';
    return {
      status,
      answer: result.answer,
      as_of: asOf,
      sources: sources.filter((s) => result.usedSourceIds.includes(s.id)),
      limitations: [...limitations, ...result.limitations.filter((l) => !limitations.includes(l))],
    };
  }

  private async waitForWatermark(): Promise<number> {
    const started = this.nowMs();
    let pending = 0;
    try {
      pending = pendingCount(await this.captureWatermark!());
    } catch {
      return 0;
    }
    while (pending > 0 && this.nowMs() - started < this.deadlineMs) {
      await this.sleepMs(this.config.pollIntervalMs);
      try {
        pending = pendingCount(await this.captureWatermark!());
      } catch {
        break;
      }
    }
    return pending;
  }

  private async retrieve(question: string, scopes: ScopeRef[]): Promise<Claim[]> {
    const out: Claim[] = [];
    const pushVersion = async (versionId: string) => {
      try {
        const version = await this.store.getClaimVersion(versionId);
        if (version) out.push(claimFromVersion(version));
      } catch { /* candidate dropped */ }
    };
    for (const scope of scopes) {
      try {
        const hits = await this.store.searchText(question, scope, 10);
        for (const hit of hits) await pushVersion(hit.version_id);
        break; // checkout scope served; do not widen needlessly
      } catch {
        // Fall through to the next (less specific) scope.
      }
    }
    // Keyword searches catch statements the full question does not match.
    const terms = question.toLowerCase().split(/[^a-z0-9_-]+/).filter((t) => t.length > 3);
    for (const term of [...new Set(terms)].slice(0, 3)) {
      for (const scope of scopes) {
        try {
          for (const hit of await this.store.searchText(term, scope, 5)) await pushVersion(hit.version_id);
          break;
        } catch { /* next scope */ }
      }
    }
    for (const scope of scopes) {
      try {
        out.push(...(await this.store.listRelated(scope, question)));
        break;
      } catch { /* next scope */ }
    }
    for (const [subject, predicate] of probesFor(question)) {
      for (const scope of scopes) {
        try {
          const current = await this.store.getClaimCurrent(subject, predicate, scope);
          if (current) out.push(current);
          break;
        } catch { /* next scope */ }
      }
    }
    const seedIds = [...new Set(out.map((c) => c.id))].slice(0, 5);
    if (seedIds.length > 0 && this.config.maxGraphHops > 0) {
      try {
        const traversed = await this.store.traverse(seedIds, this.config.maxGraphHops);
        out.push(...traversed.claims);
      } catch { /* graph expansion is best-effort */ }
    }
    return out;
  }
}

function dedupByPrecedence(claims: Claim[]): Claim[] {
  const groups = new Map<string, Claim[]>();
  for (const claim of claims) {
    const key = `${claim.subject}\0${claim.predicate}`;
    groups.set(key, [...(groups.get(key) ?? []), claim]);
  }
  const out: Claim[] = [];
  for (const group of groups.values()) {
    // Drop strictly less-specific scopes (project overrides global); keep
    // every claim at the top precedence so same-scope disagreement is
    // still detected as a conflict downstream.
    const top = Math.max(...group.map((c) => SCOPE_PRECEDENCE[c.scope.kind]));
    out.push(...group.filter((c) => SCOPE_PRECEDENCE[c.scope.kind] === top));
  }
  return out;
}

function findConflict(eligible: Claim[]): { subject: string; predicate: string; claims: Claim[] } | null {
  const groups = new Map<string, Claim[]>();
  for (const claim of eligible) {
    const key = `${claim.subject}\0${claim.predicate}`;
    groups.set(key, [...(groups.get(key) ?? []), claim]);
  }
  for (const claims of groups.values()) {
    if (new Set(claims.map((c) => c.object)).size > 1) {
      const first = claims[0]!;
      return { subject: first.subject, predicate: first.predicate, claims };
    }
  }
  return null;
}

export type { ResolvedScope };
