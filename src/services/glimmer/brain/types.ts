/**
 * Brain-loop local shapes. Canonical types (EnvelopeEvent, BrainStore,
 * DecisionEndpoint, LlmEndpoint, ScopeRef, TrustTier) live in
 * `../contracts.js` (#18, frozen) and are imported, never re-typed.
 * Writer/verifier JSON shapes live in ./validate.ts.
 */
import type { BrainStore, DecisionEndpoint, LlmEndpoint } from '../contracts.js';

/** Counters returned for one FlushBatch. `dropped` is reason -> count. */
export interface BatchOutcome {
  /** Claims committed via a create op (including idempotent replays). */
  committed: number;
  /** Existing claims reinforced with independent event evidence. */
  reinforced: number;
  dropped: Record<string, number>;
  /** Commits that failed with a stale revision on both attempts. */
  conflicts: number;
}

export interface BrainLoopConfig {
  /** ACCUMULATE expiry; defaults to the capture hardLifetime (900_000). */
  hardLifetimeMs?: number;
  maxAccumulatedKeys?: number;
  maxAccumulatedEventsPerKey?: number;
  writerMaxTokens?: number;
  verifierMaxTokens?: number;
  relatedLimit?: number;
  /** Injectable clock (tests use a fake clock for expiry). */
  nowMs?: () => number;
}

export interface BrainLoopDeps {
  store: BrainStore;
  decision: DecisionEndpoint;
  llm: LlmEndpoint;
  config?: BrainLoopConfig;
}

export function emptyOutcome(): BatchOutcome {
  return { committed: 0, reinforced: 0, dropped: {}, conflicts: 0 };
}

export function bumpDropped(outcome: BatchOutcome, reason: string, by = 1): void {
  outcome.dropped[reason] = (outcome.dropped[reason] ?? 0) + by;
}
