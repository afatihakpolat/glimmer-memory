/**
 * Autonomous brain loop (task 5): the `onFlush` consumer for the
 * capture accumulator. `processFlushBatch` runs, per FlushBatch:
 *
 *   1. Decision dispatch: DecisionEndpoint.classifyEvent per event.
 *      IGNORE -> drop counter only, zero persistence. ACCUMULATE ->
 *      bounded RAM hold keyed project/checkout/session with expiry
 *      (hardLifetimeMs). PROCESS/INVESTIGATE -> continue. Explicit
 *      user corrections always PROCESS (deterministic override,
 *      see ./correction.ts) even when the classifier says IGNORE.
 *   2. Related retrieval via BrainStore ONLY (searchText/listRelated,
 *      project scope; global claims are visible through the store's
 *      scope rules). No SQL, no filesystem, no injection/context fetch.
 *   3. Writer LLM call (role `writer`, strict JSON, runtime-validated,
 *      no `response_format`): atomic claims.
 *   4. Verifier LLM call (role `verifier`, separate prompt with the
 *      original evidence text + related claims): per-claim verdicts.
 *      Deterministic admission: supported -> solid, or confirmed when
 *      evidence includes a tool event; insufficient + user|tool source
 *      -> tentative; insufficient + assistant-only -> drop;
 *      contradicted -> drop.
 *   5. Evidence anchoring through commit ops: locator
 *      event/session/tool_use_id + SHA-256 digest of the redacted,
 *      <=500-char excerpt. #18 `EvidenceInput` has no excerpt field,
 *      so the excerpt itself is NOT persisted — only its digest.
 *   5b. Scope: after verifier admission, `resolveClaimScope`
 *       (./scope-rule.ts) deterministically overrides the writer's
 *       proposed scope_kind by claim type + envelope branch/checkout.
 *   6. Mutation ops via BrainStore.commitTransaction only. Create
 *      first; supersede in a follow-up commit (the store requires the
 *      superseding claim to already exist, so same-transaction
 *      create+supersede is impossible under frozen contracts — see
 *      @sqlite-store #40 note 6). Reinforce for verifier-judged
 *      duplicates with independent event evidence; link for explicit
 *      `related` verdicts. Deterministic idempotency keys from sorted
 *      event ids + claim index make replays no-ops. A stale-revision
 *      error refetches current state and retries ONCE; a second
 *      failure is a conflict counter, never a speculative row.
 *
 * Revise/invalidate/resolve ops exist in the store contract but no
 * current writer/verifier verdict demands them, so the loop does not
 * invent those transitions.
 */
import { createHash } from 'node:crypto';
import type {
  BrainStore, Claim, CommitTransactionInput, CommitTransactionResult,
  EnvelopeEvent, EvidenceInput, MutationOp, ScopeRef, TrustTier,
} from '../contracts.js';
import type { FlushBatch } from '../capture/types.js';
import { StoreError } from '../store/errors.js';
import { isAskProjectDiscovery, isAskProjectTool } from '../capture/envelope.js';
import { isExplicitCorrection } from './correction.js';
import { buildVerifierUser, buildWriterUser, VERIFIER_SYSTEM, WRITER_SYSTEM } from './prompts.js';
import { evidenceKindForEvent, evidenceLocator, excerptDigest, hasToolEvidence } from './redact.js';
import { resolveClaimScope } from './scope-rule.js';
import { bumpDropped, emptyOutcome, type BatchOutcome, type BrainLoopConfig, type BrainLoopDeps, type VerifierMode } from './types.js';
import {
  BrainValidationError, parseVerifierOutput, parseWriterOutput,
  type VerifierVerdict, type WriterClaim,
} from './validate.js';

const ACTOR = 'brain-loop';
const DEFAULT_HARD_LIFETIME_MS = 900_000;

const INTERROGATIVE_OPENER = /^(which|what|why|how|when|where|who|whom|whose|did|do|does|is|are|was|were|can|could|should|would|has|have|had)\b/i;

/** Deterministic sentence segmentation: newlines first, then sentence
 *  boundaries (`.`, `!`, `?` followed by whitespace). */
export function splitSentences(content: string): string[] {
  const out: string[] = [];
  for (const part of content.split(/\r?\n+/)) {
    for (const piece of part.split(/(?<=[.!?])\s+/)) {
      const trimmed = piece.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

/** A sentence is an ask-instruction when it names `ask_project` /
 *  `ask-project`, or is a question addressed to the system (interrogative
 *  opener, or an explicit "ask …?" request). */
export function isAskInstructionSentence(sentence: string): boolean {
  if (/ask[_-]project/i.test(sentence)) return true;
  if (!sentence.includes('?')) return false;
  if (INTERROGATIVE_OPENER.test(sentence)) return true;
  return /\bask\b[^.!?]*\?/i.test(sentence);
}

/** Strip ask-instruction sentences from user content (D1). Returns the
 *  declarative remainder joined by spaces ('' when nothing remains). */
export function stripAskInstructions(content: string): string {
  return splitSentences(content)
    .filter((sentence) => !isAskInstructionSentence(sentence))
    .join(' ')
    .trim();
}

/**
 * F2 guard: a user prompt that is *only* ask instructions — every
 * sentence is an ask-instruction (D1: combined decision + ask prompts
 * keep their declarative remainder instead of being dropped wholesale).
 * Such prompts must never become claims: extracting them manufactures
 * competing decisions from the act of asking. Genuine decision
 * statements ("I accept PostgreSQL…", "Switch to SQLite because…",
 * corrections) are declarative and pass through.
 */
export function isAskSelfReference(event: EnvelopeEvent): boolean {
  if (event.actor !== 'user') return false;
  if (!event.content.trim()) return false;
  return stripAskInstructions(event.content) === '';
}
const DEFAULT_MAX_ACCUMULATED_KEYS = 32;
const DEFAULT_MAX_ACCUMULATED_EVENTS = 256;

interface AccumulatedEntry {
  events: EnvelopeEvent[];
  expiresAt: number;
}

export class BrainLoop {
  private readonly store: BrainStore;
  private readonly decision: BrainLoopDeps['decision'];
  private readonly llm: BrainLoopDeps['llm'];
  private readonly embeddings?: BrainLoopDeps['embeddings'];
  private readonly hardLifetimeMs: number;
  private readonly maxAccumulatedKeys: number;
  private readonly maxAccumulatedEvents: number;
  private readonly relatedLimit: number;
  private readonly verifierMode: VerifierMode;
  private readonly nowMs: () => number;
  private readonly accumulated = new Map<string, AccumulatedEntry>();
  private lastOutcome: BatchOutcome | null = null;

  constructor(deps: BrainLoopDeps) {
    this.store = deps.store;
    this.decision = deps.decision;
    this.llm = deps.llm;
    this.embeddings = deps.embeddings;
    const config: BrainLoopConfig = deps.config ?? {};
    this.hardLifetimeMs = config.hardLifetimeMs ?? DEFAULT_HARD_LIFETIME_MS;
    this.maxAccumulatedKeys = config.maxAccumulatedKeys ?? DEFAULT_MAX_ACCUMULATED_KEYS;
    this.maxAccumulatedEvents = config.maxAccumulatedEventsPerKey ?? DEFAULT_MAX_ACCUMULATED_EVENTS;
    // No writer/verifier token budgets (Scope v2 amendment 8): generate
    // calls omit `maxTokens`, so the client omits `max_tokens`.
    this.relatedLimit = config.relatedLimit ?? 5;
    this.verifierMode = config.verifierMode ?? 'off';
    this.nowMs = config.nowMs ?? (() => Date.now());
  }

  /** Snapshot of ACCUMULATE holds (counts only, for tests/diagnostics). */
  accumulatedCounts(): { keys: number; events: number } {
    let events = 0;
    for (const entry of this.accumulated.values()) events += entry.events.length;
    return { keys: this.accumulated.size, events };
  }

  /** Counts-only snapshot of the most recent batch outcome (D4 observability). */
  lastBatchOutcome(): BatchOutcome | null {
    return this.lastOutcome ? { ...this.lastOutcome, dropped: { ...this.lastOutcome.dropped } } : null;
  }

  async processFlushBatch(batch: FlushBatch): Promise<BatchOutcome> {
    const outcome = await this.processBatch(batch);
    this.lastOutcome = outcome;
    // Counts only — never event content, prompts or claim text.
    console.info(
      `[brain] batch committed=${outcome.committed} reinforced=${outcome.reinforced} `
      + `conflicts=${outcome.conflicts} embedding_unavailable=${outcome.embedding_unavailable} `
      + `dropped=${JSON.stringify(outcome.dropped)}`,
    );
    return outcome;
  }

  private async processBatch(batch: FlushBatch): Promise<BatchOutcome> {
    const outcome = emptyOutcome();
    this.pruneAccumulated(outcome);
    if (!batch.events || batch.events.length === 0) return outcome;

    const scope: ScopeRef = { kind: 'project', project_id: batch.project_id, key: null };
    const processable: EnvelopeEvent[] = [];
    for (let event of batch.events) {
      // F2 guards, before classification: ask_project tool traffic and
      // ask-instruction user prompts are the read path talking about
      // itself — counted drops, never claim evidence.
      if (event.tool && isAskProjectTool(event.tool.name)) {
        bumpDropped(outcome, 'ask_project_tool');
        continue;
      }
      if (event.tool && isAskProjectDiscovery(event)) {
        bumpDropped(outcome, 'ask_project_discovery');
        continue;
      }
      if (event.actor === 'user') {
        // D1: strip ask-instruction sentences; process the declarative
        // remainder (evidence excerpt/digest come from the remainder).
        const remainder = stripAskInstructions(event.content);
        if (!remainder) {
          bumpDropped(outcome, 'ask_self_reference');
          continue;
        }
        if (remainder !== event.content.trim()) event = { ...event, content: remainder };
      }
      const decision = await this.classify(event, outcome);
      if (decision === 'PROCESS' || decision === 'INVESTIGATE') {
        processable.push(event);
      } else if (decision === 'ACCUMULATE') {
        this.accumulate(event, outcome);
      }
      // IGNORE / decision-unavailable are already counted in `outcome`.
    }
    if (processable.length === 0) return outcome;

    const related = await this.fetchRelated(scope, processable);
    const claims = await this.runWriter(processable, related, outcome);
    if (!claims || claims.length === 0) return outcome;
    const eventsById = new Map(processable.map((event) => [event.event_id, event]));
    const verdicts = await this.resolveVerdicts(claims, processable, related, eventsById, outcome);
    if (!verdicts) return outcome;

    for (let index = 0; index < claims.length; index++) {
      const claim = claims[index]!;
      const verdict = verdicts.get(index);
      if (!verdict) {
        bumpDropped(outcome, 'verifier_missing_verdict');
        continue;
      }
      await this.admit(claim, index, verdict, eventsById, scope, outcome);
    }
    return outcome;
  }

  // ---------------------------------------------------------------------
  // Step 1: decision dispatch
  // ---------------------------------------------------------------------

  private async classify(event: EnvelopeEvent, outcome: BatchOutcome): Promise<'PROCESS' | 'INVESTIGATE' | 'ACCUMULATE' | 'IGNORE' | null> {
    const override = isExplicitCorrection(event);
    let action: string | undefined;
    try {
      action = (await this.decision.classifyEvent({ event })).action;
    } catch {
      if (!override) {
        bumpDropped(outcome, 'decision_unavailable');
        return null;
      }
      // Correction override: proceed even if the decision head is down.
    }
    if (override) return 'PROCESS';
    if (action === 'IGNORE') {
      bumpDropped(outcome, 'decision_ignore');
      return 'IGNORE';
    }
    if (action === 'ACCUMULATE') return 'ACCUMULATE';
    if (action === 'PROCESS' || action === 'INVESTIGATE') return action;
    bumpDropped(outcome, 'decision_unavailable');
    return null;
  }

  private accumulate(event: EnvelopeEvent, outcome: BatchOutcome): void {
    const key = `${event.project_id}\0${event.checkout_id}\0${event.session_id}`;
    let entry = this.accumulated.get(key);
    if (!entry) {
      if (this.accumulated.size >= this.maxAccumulatedKeys) {
        const oldest = this.accumulated.keys().next().value as string | undefined;
        if (oldest !== undefined) {
          const evicted = this.accumulated.get(oldest);
          this.accumulated.delete(oldest);
          if (evicted) bumpDropped(outcome, 'accumulated_evicted', evicted.events.length);
        }
      }
      entry = { events: [], expiresAt: this.nowMs() + this.hardLifetimeMs };
      this.accumulated.set(key, entry);
    }
    entry.expiresAt = this.nowMs() + this.hardLifetimeMs;
    if (entry.events.length >= this.maxAccumulatedEvents) {
      bumpDropped(outcome, 'accumulated_overflow');
      return;
    }
    entry.events.push(event);
    bumpDropped(outcome, 'accumulated');
  }

  private pruneAccumulated(outcome: BatchOutcome): void {
    const now = this.nowMs();
    for (const [key, entry] of [...this.accumulated.entries()]) {
      if (entry.expiresAt <= now) {
        this.accumulated.delete(key);
        bumpDropped(outcome, 'accumulated_expired', entry.events.length);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Step 2: related retrieval (BrainStore only)
  // ---------------------------------------------------------------------

  private async fetchRelated(scope: ScopeRef, events: readonly EnvelopeEvent[]): Promise<Claim[]> {
    const byId = new Map<string, Claim>();
    for (const event of events) {
      const snippet = event.content.trim().split(/\s+/).slice(0, 6).join(' ');
      if (!snippet) continue;
      try {
        for (const hit of await this.store.searchText(snippet, scope, this.relatedLimit)) {
          if (!byId.has(hit.claim_id)) {
            const claim = await this.store.getClaimVersion(hit.version_id);
            if (claim) byId.set(hit.claim_id, claimToClaim(claim));
          }
        }
      } catch { /* retrieval is best-effort; the writer can still proceed */ }
      try {
        for (const claim of await this.store.listRelated(scope, { query: snippet, limit: this.relatedLimit })) {
          byId.set(claim.id, claim);
        }
      } catch { /* best-effort */ }
      if (byId.size >= this.relatedLimit * 2) break;
    }
    return [...byId.values()].slice(0, Math.max(this.relatedLimit, 10));
  }

  // ---------------------------------------------------------------------
  // Steps 3-4: writer + verifier
  // ---------------------------------------------------------------------

  /**
   * Verifier admission by `verifierMode` (unit 31; default flipped to
   * 'off' in unit 32 per owner override, decision gate #14).
   * - full: one verifier call over the whole batch; a failure returns
   *   null and the whole batch is dropped, exactly as before.
   * - off: synthesize `supported` / 'verifier skipped' for every claim
   *   (no verifier call); guards in admit() still apply.
   * - selective: skippable claims (see isVerifierSkippable) synthesize
   *   the same verdict; the remainder gets ONE verifier call over the
   *   subset claims and only their evidence events, with claim_index
   *   remapped back to original indices. A subset failure drops ONLY
   *   the remainder (they get no verdict -> verifier_missing_verdict
   *   in the admit loop); skippable claims still commit.
   */
  private async resolveVerdicts(
    claims: readonly WriterClaim[], events: readonly EnvelopeEvent[], related: readonly Claim[],
    eventsById: Map<string, EnvelopeEvent>, outcome: BatchOutcome,
  ): Promise<Map<number, VerifierVerdict> | null> {
    if (this.verifierMode === 'off') {
      return new Map(claims.map((_, index) => [index, synthesizedVerdict(index)]));
    }
    if (this.verifierMode === 'full') {
      return this.runVerifier(claims, events, related, outcome);
    }
    const skippable: number[] = [];
    const remainder: number[] = [];
    for (let index = 0; index < claims.length; index++) {
      const claim = claims[index]!;
      const evidenceEvents = claim.evidence_event_ids
        .map((id) => eventsById.get(id))
        .filter((event): event is EnvelopeEvent => event !== undefined);
      if (isVerifierSkippable(claim, evidenceEvents)) skippable.push(index);
      else remainder.push(index);
    }
    const verdicts = new Map<number, VerifierVerdict>();
    for (const index of skippable) verdicts.set(index, synthesizedVerdict(index));
    if (remainder.length === 0) return verdicts;
    const subsetClaims = remainder.map((index) => claims[index]!);
    const referenced = new Set(subsetClaims.flatMap((claim) => claim.evidence_event_ids));
    const subsetEvents = events.filter((event) => referenced.has(event.event_id));
    const subsetVerdicts = await this.runVerifier(subsetClaims, subsetEvents, related, outcome);
    if (!subsetVerdicts) return verdicts; // selective failure isolation
    for (const [subsetIndex, verdict] of subsetVerdicts) {
      const original = remainder[subsetIndex];
      if (original === undefined) continue;
      verdicts.set(original, { ...verdict, claim_index: original });
    }
    return verdicts;
  }

  private async runWriter(
    events: readonly EnvelopeEvent[], related: readonly Claim[], outcome: BatchOutcome,
  ): Promise<WriterClaim[] | null> {
    let text: string;
    try {
      ({ text } = await this.llm.generate({
        role: 'writer', system: WRITER_SYSTEM, user: buildWriterUser(events, related),
        temperature: 0,
      }));
    } catch {
      bumpDropped(outcome, 'writer_unavailable');
      return null;
    }
    let claims: WriterClaim[];
    try {
      claims = parseWriterOutput(text);
    } catch (error) {
      if (error instanceof BrainValidationError) {
        bumpDropped(outcome, error.code === 'invalid_claim' ? 'invalid_writer_claim' : 'invalid_writer_json');
        return null;
      }
      bumpDropped(outcome, 'invalid_writer_json');
      return null;
    }
    if (claims.length === 0) {
      bumpDropped(outcome, 'empty_writer_result');
      return null;
    }
    // Individual claim validation already ran in parse; filter claims
    // whose evidence references events outside this batch.
    const known = new Set(events.map((event) => event.event_id));
    return claims.filter((claim) => {
      if (!claim.evidence_event_ids.every((id) => known.has(id))) {
        bumpDropped(outcome, 'invalid_writer_claim');
        return false;
      }
      return true;
    });
  }

  private async runVerifier(
    claims: readonly WriterClaim[], events: readonly EnvelopeEvent[], related: readonly Claim[],
    outcome: BatchOutcome,
  ): Promise<Map<number, VerifierVerdict> | null> {
    let text: string;
    try {
      ({ text } = await this.llm.generate({
        role: 'verifier', system: VERIFIER_SYSTEM, user: buildVerifierUser(claims, events, related),
        temperature: 0,
      }));
    } catch {
      bumpDropped(outcome, 'verifier_unavailable');
      return null;
    }
    try {
      const verdicts = parseVerifierOutput(text, claims.length);
      return new Map(verdicts.map((verdict) => [verdict.claim_index, verdict]));
    } catch (error) {
      // Repair-retry ONCE, parse/schema only (same semantics as
      // synthesis): generate throws and non-validation errors never retry.
      if (!(error instanceof BrainValidationError)) {
        bumpDropped(outcome, 'verifier_unavailable');
        return null;
      }
      const repairUser = `${buildVerifierUser(claims, events, related)}\n\nRepair attempt: the previous response failed validation (reason: ${error.code}). Return corrected JSON only in the required schema.`;
      let retryText: string;
      try {
        ({ text: retryText } = await this.llm.generate({
          role: 'verifier', system: VERIFIER_SYSTEM, user: repairUser, temperature: 0,
        }));
      } catch {
        bumpDropped(outcome, 'verifier_invalid');
        return null;
      }
      try {
        const verdicts = parseVerifierOutput(retryText, claims.length);
        return new Map(verdicts.map((verdict) => [verdict.claim_index, verdict]));
      } catch {
        bumpDropped(outcome, 'verifier_invalid');
        return null;
      }
    }
  }

  // ---------------------------------------------------------------------
  // Step 4 (admission) + steps 5-6 (evidence + commit)
  // ---------------------------------------------------------------------

  private async admit(
    claim: WriterClaim, index: number, verdict: VerifierVerdict,
    eventsById: Map<string, EnvelopeEvent>, _scope: ScopeRef, outcome: BatchOutcome,
  ): Promise<void> {
    const evidenceEvents = claim.evidence_event_ids
      .map((id) => eventsById.get(id))
      .filter((event): event is EnvelopeEvent => event !== undefined);
    if (evidenceEvents.length === 0) {
      bumpDropped(outcome, 'invalid_writer_claim');
      return;
    }
    // A failure event must never become an implementation success.
    if (evidenceEvents.some((event) => event.tool?.status === 'failure') && claim.type !== 'failure') {
      bumpDropped(outcome, 'failure_event_non_failure_claim');
      return;
    }
    if (verdict.verdict === 'contradicted') {
      bumpDropped(outcome, 'contradicted');
      return;
    }
    // D2: claims about the ask_project tool signature are discovery
    // pollution, not project knowledge.
    if (isAskProjectSignatureClaim(claim)) {
      bumpDropped(outcome, 'ask_project_discovery');
      return;
    }
    // D6: instructions to the agent (read/report/do-not-change shapes)
    // are not knowledge about the project.
    if (isInstructionClaim(claim)) {
      bumpDropped(outcome, 'instruction_claim');
      return;
    }
    // Deterministic scope rule (decision #4): applied AFTER verifier
    // admission and BEFORE commit, overriding the writer's proposed
    // scope_kind. The batch project scope is no longer forced onto
    // branch/checkout claims. D3: intent claims from a non-primary
    // checkout become checkout-scoped (primary from the store registry).
    const primaryCheckoutId = await this.primaryCheckoutIdFor(evidenceEvents);
    const claimScope = resolveClaimScope(claim, evidenceEvents, primaryCheckoutId);
    if (verdict.verdict === 'insufficient') {
      const trustedSource = evidenceEvents.some((event) => event.actor === 'user' || event.actor === 'tool');
      if (!trustedSource) {
        bumpDropped(outcome, 'insufficient_assistant_only');
        return;
      }
      await this.commitClaim(claim, index, 'tentative', evidenceEvents, claimScope, outcome, verdict);
      return;
    }
    let trust: TrustTier = hasToolEvidence(evidenceEvents) ? 'confirmed' : 'solid';
    // Proposal 5: quoted/attributed assistant text caps trust at
    // tentative (a direct actor=user declarative assertion is unaffected
    // when no quoted assistant text is present).
    if (containsQuotedAssistantText(evidenceEvents)) trust = 'tentative';
    await this.commitClaim(claim, index, trust, evidenceEvents, claimScope, outcome, verdict);
  }

  private async primaryCheckoutIdFor(evidenceEvents: readonly EnvelopeEvent[]): Promise<string | null | undefined> {
    const first = evidenceEvents[0];
    if (!first || typeof this.store.getPrimaryCheckoutId !== 'function') return undefined;
    try {
      return await this.store.getPrimaryCheckoutId(first.project_id);
    } catch {
      return undefined;
    }
  }

  private async commitClaim(
    claim: WriterClaim, index: number, trust: TrustTier,
    evidenceEvents: readonly EnvelopeEvent[], scope: ScopeRef,
    outcome: BatchOutcome, verdict: VerifierVerdict,
  ): Promise<void> {
    const hint = verdict.relation_hint ?? claim.relation_hint;
    const duplicateId = verdict.duplicate_claim_id;
    if (hint === 'reinforces' || duplicateId) {
      const targetId = duplicateId ?? claim.supersedes_claim_id
        ?? (await this.lookupCurrent(claim, scope))?.id;
      if (targetId) {
        const reinforced = await this.tryReinforce(targetId, claim, index, evidenceEvents, scope, outcome);
        if (reinforced) return;
      }
      // No reinforceable target: fall through to create.
    }
    const supersedeId = claim.supersedes_claim_id
      ?? (hint === 'supersedes' ? (await this.lookupCurrent(claim, scope))?.id : undefined);
    const created = await this.tryCreate(claim, index, trust, evidenceEvents, scope, outcome);
    if (!created) return;
    if (supersedeId) {
      await this.trySupersede(claim, supersedeId, index, evidenceEvents, scope, outcome);
    }
    const relatedId = verdict.related_claim_id;
    if (hint === 'related' && relatedId) {
      await this.tryLink(claim, relatedId, index, evidenceEvents, scope, outcome);
    }
  }

  private async lookupCurrent(claim: WriterClaim, scope: ScopeRef): Promise<Claim | null> {
    try {
      return await this.store.getClaimCurrent(claim.subject, claim.predicate, scope);
    } catch {
      return null;
    }
  }

  private evidenceInputs(
    claim: WriterClaim, evidenceEvents: readonly EnvelopeEvent[], scope: ScopeRef,
  ): EvidenceInput[] {
    void claim;
    return evidenceEvents.map((event) => {
      const input: EvidenceInput = {
        kind: evidenceKindForEvent(event),
        locator: evidenceLocator(event),
        digest: excerptDigest(event.content),
        scope,
        observed_at: event.observed_at,
      };
      if (event.head) input.revision = event.head;
      return input;
    });
  }

  private idempotencyKey(claim: WriterClaim, index: number, suffix = ''): string {
    const sorted = [...claim.evidence_event_ids].sort();
    return `brain:${createHash('sha256').update(`${sorted.join(',')}:${index}${suffix}`).digest('hex')}`;
  }

  private async tryCreate(
    claim: WriterClaim, index: number, trust: TrustTier,
    evidenceEvents: readonly EnvelopeEvent[], scope: ScopeRef, outcome: BatchOutcome,
  ): Promise<boolean> {
    const input: CommitTransactionInput = {
      idempotency_key: this.idempotencyKey(claim, index),
      expected_revisions: [],
      ops: [{
        kind: 'create',
        claim: {
          subject: claim.subject,
          predicate: claim.predicate,
          object: claim.value,
          statement: claim.statement,
          // Already decided by resolveClaimScope (admit, post-verifier);
          // the writer's scope_kind is deliberately not consulted here.
          scope,
          trust_tier: trust,
          lifecycle: 'active',
        },
        evidence: this.evidenceInputs(claim, evidenceEvents, scope),
      }],
      actor: ACTOR,
    };
    const result = await this.commitWithRetry(input, null, outcome);
    if (!result) return false;
    outcome.committed++;
    // Best-effort post-commit embedding: the commit stands either way.
    const created = await this.lookupCurrent(claim, scope);
    if (created && created.statement === claim.statement) {
      await this.embedAfterCommit(created.version_id, created.statement, outcome);
    }
    return true;
  }

  /**
   * Embed one committed version statement and upsert its vector.
   * Any failure (embed, validation, or store) only increments
   * `embedding_unavailable` — it never fails the commit that preceded it.
   */
  private async embedAfterCommit(versionId: string, statement: string, outcome: BatchOutcome): Promise<void> {
    if (!this.embeddings) return;
    try {
      const result = await this.embeddings.embed({ texts: [statement] });
      const vector = result.vectors?.[0];
      if (!vector || vector.length === 0 || !vector.every((v) => typeof v === 'number' && Number.isFinite(v))) {
        throw new Error('invalid_embedding');
      }
      await this.store.upsertEmbedding({
        version_id: versionId,
        model: result.model,
        dims: vector.length,
        vector,
      });
    } catch {
      outcome.embedding_unavailable++;
      bumpDropped(outcome, 'embedding_unavailable');
    }
  }

  private async trySupersede(
    claim: WriterClaim, supersedeId: string, index: number,
    evidenceEvents: readonly EnvelopeEvent[], scope: ScopeRef, outcome: BatchOutcome,
  ): Promise<void> {
    const fresh = await this.lookupCurrent(claim, scope);
    const newClaimId = fresh?.id;
    if (!newClaimId || newClaimId === supersedeId) {
      bumpDropped(outcome, 'supersede_unresolved');
      return;
    }
    const oldVersion = await this.store.getClaimVersion(supersedeId).catch(() => null);
    const oldRevision = oldVersion?.revision;
    const build = (revision: number | undefined): CommitTransactionInput => ({
      idempotency_key: this.idempotencyKey(claim, index, ':supersede'),
      expected_revisions: revision !== undefined ? [{ memory_id: supersedeId, revision }] : [],
      ops: [{
        kind: 'supersede',
        claim_id: supersedeId,
        superseded_by_claim_id: newClaimId,
        ...(revision !== undefined ? { expected_revision: revision } : {}),
        evidence: this.evidenceInputs(claim, evidenceEvents, scope),
      }],
      actor: ACTOR,
    });
    const result = await this.commitWithRetry(
      build(oldRevision),
      async () => {
        const refetched = await this.store.getClaimVersion(supersedeId).catch(() => null);
        return build(refetched?.revision);
      },
      outcome,
    );
    // The create above already counted as committed; a supersede
    // failure leaves the new claim active (no speculative row).
    if (!result) bumpDropped(outcome, 'supersede_failed');
  }

  private async tryReinforce(
    targetId: string, claim: WriterClaim, index: number,
    evidenceEvents: readonly EnvelopeEvent[], scope: ScopeRef, outcome: BatchOutcome,
  ): Promise<boolean> {
    const current = await this.store.getClaimVersion(targetId).catch(() => null);
    const build = (revision: number | undefined): CommitTransactionInput => ({
      idempotency_key: this.idempotencyKey(claim, index, ':reinforce'),
      expected_revisions: revision !== undefined ? [{ memory_id: targetId, revision }] : [],
      ops: [{
        kind: 'reinforce',
        claim_id: targetId,
        ...(revision !== undefined ? { expected_revision: revision } : {}),
        evidence: this.evidenceInputs(claim, evidenceEvents, scope),
      }],
      actor: ACTOR,
    });
    const result = await this.commitWithRetry(
      build(current?.revision),
      async () => {
        const refetched = await this.store.getClaimVersion(targetId).catch(() => null);
        return build(refetched?.revision);
      },
      outcome,
    );
    if (!result) return false;
    outcome.reinforced++;
    // Reinforce creates no new version; re-embed the current version's
    // statement so its vector is refreshed for the same model.
    const currentVersion = await this.store.getClaimVersion(targetId).catch(() => null);
    if (currentVersion) await this.embedAfterCommit(currentVersion.id, currentVersion.statement, outcome);
    return true;
  }

  private async tryLink(
    claim: WriterClaim, targetId: string, index: number,
    evidenceEvents: readonly EnvelopeEvent[], scope: ScopeRef, outcome: BatchOutcome,
  ): Promise<void> {
    const fresh = await this.lookupCurrent(claim, scope);
    if (!fresh || fresh.id === targetId) return;
    const input: CommitTransactionInput = {
      idempotency_key: this.idempotencyKey(claim, index, ':link'),
      expected_revisions: [],
      ops: [{
        kind: 'link',
        source_claim_id: fresh.id,
        target_claim_id: targetId,
        relation: 'SUPPORTS',
        evidence: this.evidenceInputs(claim, evidenceEvents, scope),
      }],
      actor: ACTOR,
    };
    const result = await this.commitWithRetry(input, null, outcome);
    if (!result) bumpDropped(outcome, 'link_failed');
  }

  /**
   * Commit, refetching and retrying ONCE on a stale-revision error.
   * A second stale failure counts as a conflict; other typed store
   * errors count as dropped[store_<code>] with no speculative row.
   */
  private async commitWithRetry(
    input: CommitTransactionInput,
    refetch: (() => Promise<CommitTransactionInput>) | null,
    outcome: BatchOutcome,
  ): Promise<CommitTransactionResult | null> {
    try {
      return await this.store.commitTransaction(input);
    } catch (error) {
      if (error instanceof StoreError && error.code === 'stale_revision' && refetch) {
        try {
          return await this.store.commitTransaction(await refetch());
        } catch (retryError) {
          if (retryError instanceof StoreError && retryError.code === 'stale_revision') {
            outcome.conflicts++;
            return null;
          }
          bumpDropped(outcome, `store_${codeOf(retryError)}`);
          return null;
        }
      }
      bumpDropped(outcome, `store_${codeOf(error)}`);
      return null;
    }
  }
}

/** D2 claim guard: subject/object (or statement) naming `ask_project`
 *  together with a tool-signature token. */
export function isAskProjectSignatureClaim(claim: Pick<WriterClaim, 'subject' | 'predicate' | 'value' | 'statement'>): boolean {
  const haystack = `${claim.subject} ${claim.predicate} ${claim.value} ${claim.statement}`;
  if (!/ask[_-]project/i.test(haystack)) return false;
  return /required_parameter|return_type|optional_parameter|tools\[|claude-mem/i.test(haystack);
}

/** D6 guard: narrow imperative instruction shapes only
 *  (`read_and_report*`, `read_and_*`, `do_not*`, `report_*`) — instructions
 *  to the agent, not facts. Ordinary subjects/predicates that merely
 *  start with open_/search_/run_/etc. are legitimate project facts. */
export function isInstructionClaim(claim: Pick<WriterClaim, 'subject' | 'predicate'>): boolean {
  const fields = [claim.subject, claim.predicate].map((f) => f.toLowerCase());
  return fields.some((field) =>
    /^(read_and_report|read_and|do_not|report_)/.test(field)
    || field === 'read' || field === 'report' || field === 'do_not_change');
}

/** Synthetic verdict for verifier-skipped claims (modes 'off'/'selective'). */
export function synthesizedVerdict(index: number): VerifierVerdict {
  return { claim_index: index, verdict: 'supported', reason: 'verifier skipped' };
}

/**
 * Selective-mode skippability predicate (unit 31, preregistered #4):
 * a claim may commit on the synthesized `supported` verdict without a
 * verifier call iff ALL of:
 * - it has at least one evidence event and every evidence event's
 *   actor is `user` or `tool` (no assistant/system evidence);
 * - no evidence event is an explicit correction (isExplicitCorrection);
 * - the writer claim carries no relation_hint and no supersedes_claim_id;
 * - evidence does not contain quoted/attributed assistant text;
 * - claim type is not `proposal` or `question`.
 * Any other claim keeps the verifier. Note the deliberate tension this
 * tests: a synthesized `supported` is a tentative->solid upgrade
 * without entailment checking; admit() guards still apply.
 */
export function isVerifierSkippable(claim: WriterClaim, evidenceEvents: readonly EnvelopeEvent[]): boolean {
  if (evidenceEvents.length === 0) return false;
  if (!evidenceEvents.every((event) => event.actor === 'user' || event.actor === 'tool')) return false;
  if (evidenceEvents.some((event) => isExplicitCorrection(event))) return false;
  if (claim.relation_hint !== undefined || claim.supersedes_claim_id !== undefined) return false;
  if (containsQuotedAssistantText(evidenceEvents)) return false;
  if (claim.type === 'proposal' || claim.type === 'question') return false;
  return true;
}

/** Proposal 5: evidence carries quoted/attributed assistant text:
 *  attribution phrasing in any actor's text, blockquotes, or
 *  actor='assistant' evidence carrying quoted/attributed text
 *  (quotation marks, "previously said"/"said:" attribution). Plain
 *  assistant narration without quotation/attribution does not cap. */
export function containsQuotedAssistantText(events: readonly EnvelopeEvent[]): boolean {
  return events.some((event) => {
    const content = event.content;
    if (/^\s*>/m.test(content)) return true;
    if (/\bassistant\s+(?:said|wrote|proposed|recommended|replied|stated)\b/i.test(content)) return true;
    if (/\baccording to (?:the )?assistant\b/i.test(content)) return true;
    if (/\bthe assistant\b[^.!?]{0,40}\b(?:said|wrote|proposed|recommended)\b/i.test(content)) return true;
    if (event.actor === 'assistant') {
      return /["“”']/.test(content)
        || /\b(?:previously\s+)?(?:said|wrote|replied|stated)\b[^.!?]{0,20}:/i.test(content)
        || /\bquoted\b/i.test(content);
    }
    return false;
  });
}

function codeOf(error: unknown): string {
  if (error instanceof StoreError) return error.code;
  return 'unknown';
}

/** ClaimVersion -> Claim (current selection shape) for prompt context. */
function claimToClaim(version: import('../contracts.js').ClaimVersion): Claim {
  return {
    id: version.claim_id,
    version_id: version.id,
    revision: version.revision,
    subject: version.subject,
    predicate: version.predicate,
    object: version.object,
    statement: version.statement,
    scope: version.scope,
    trust_tier: version.trust_tier,
    lifecycle: version.lifecycle,
    created_at: version.created_at,
    updated_at: version.created_at,
  };
}
