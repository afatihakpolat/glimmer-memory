/**
 * Ask local shapes. Canonical types (AskOperation, AskRequest/Response,
 * BrainStore, DecisionEndpoint, LlmEndpoint, Claim, ScopeRef) live in
 * `../contracts.js` (#18, frozen) and are imported, never re-typed.
 */
import type { BrainStore, Claim, DecisionEndpoint, EmbeddingsEndpoint, LlmEndpoint, ScopeRef } from '../contracts.js';
import type { FreshnessService } from '../freshness/freshness-service.js';

/** Server-resolved scope for one ask. Task 7 supplies this from capture resolution.
 *  `branch` is the server-resolved checkout branch (`null` when detached);
 *  AskService adds an explicit branch retrieval tier for it. */
export interface ResolvedScope {
  project_id: string;
  checkout_id: string;
  root: string;
  branch: string | null;
  head: string | null;
  workspaceRevision: string;
}

export type ScopeResolver = (cwd?: string) => ResolvedScope | Promise<ResolvedScope>;

/** zvec-grep adapter seam (Phase 0 section 5: daemon+MCP present, no CLI). */
export type DiscoverFilesFn = (query: string, root: string) => string[] | Promise<string[]>;

export interface CaptureWatermarkLike {
  pending?: number;
  pending_events?: number;
  pending_correction?: boolean;
}
export type CaptureWatermarkFn = () => CaptureWatermarkLike | Promise<CaptureWatermarkLike>;

/** Flush all buffered capture events now and await their brain processing. */
export type FlushPendingFn = () => Promise<void>;

export interface AskConfig {
  maxRounds: number;
  maxToolCalls: number;
  maxGraphHops: number;
  maxAnswerTokens: number;
  /** How long to wait for a pending capture watermark to clear (legacy probe only). */
  deadlineMs: number;
  /**
   * How long to await the injected flush barrier (`flushPending`) before
   * degrading to `partial` / `pending_correction`. Generous by default
   * (120 s): a flush runs the brain loop (decisions + writer/verifier),
   * unlike the 2 s legacy watermark poll. Ignored when no `flushPending`
   * is injected.
   */
  flushDeadlineMs: number;
  pollIntervalMs: number;
  maxFileBytes: number;
  maxLinesPerFile: number;
  maxFactLinesPerFile: number;
  maxSearchResults: number;
  searchTimeoutMs: number;
  /** Skip this many common words when deriving dive search terms. */
}

export const DEFAULT_ASK_CONFIG: AskConfig = {
  maxRounds: 4,
  maxToolCalls: 12,
  maxGraphHops: 2,
  maxAnswerTokens: 500,
  deadlineMs: 2_000,
  flushDeadlineMs: 120_000,
  pollIntervalMs: 100,
  maxFileBytes: 1_048_576,
  maxLinesPerFile: 200,
  maxFactLinesPerFile: 5,
  maxSearchResults: 5,
  searchTimeoutMs: 5_000,
};

export interface AskServiceDeps {
  store: BrainStore;
  llm: LlmEndpoint;
  decision: DecisionEndpoint;
  /** Optional dense retrieval; absent => FTS-only, no embedding limitation. */
  embeddings?: EmbeddingsEndpoint;
  /** Model filter for `store.searchVectors`; defaults to the embed result's model. */
  embeddingModel?: string;
  freshness?: FreshnessService;
  resolveScope: ScopeResolver;
  captureWatermark?: CaptureWatermarkFn;
  /**
   * Flush barrier (F1 fix): flush all buffered capture events now and
   * await the resulting brain processing, so an ask issued mid-session
   * sees claims extracted from events buffered before the call. Events
   * arriving after the barrier's snapshot do not block the ask. When
   * injected, this replaces the legacy `captureWatermark` poll; when
   * absent, the watermark probe is kept as the fallback. Timeout or
   * failure degrades to `partial` / `pending_correction`.
   */
  flushPending?: FlushPendingFn;
  /** Overrides `config.flushDeadlineMs` for the flush barrier. */
  flushDeadlineMs?: number;
  discoverFiles?: DiscoverFilesFn;
  config?: Partial<AskConfig>;
  deadlineMs?: number;
  nowMs?: () => number;
  sleepMs?: (ms: number) => Promise<void>;
}

/** One fact extracted from a live file during a dive. */
export interface LiveFact {
  id: string;
  path: string;
  line: number;
  text: string;
  fingerprint: string | null;
  locator: string;
}

export interface DiveResult {
  facts: LiveFact[];
  toolCalls: number;
  rounds: number;
  /** Discovery backend was unavailable (no discoverFiles, rg missing/error). */
  discoveryUnavailable: boolean;
}

export interface SynthesisInput {
  question: string;
  effectiveMode: string;
  claims: Claim[];
  liveFacts: LiveFact[];
  historyClaims: Claim[];
  sources: import('../contracts.js').AskSource[];
}
