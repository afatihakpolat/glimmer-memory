/**
 * Ask local shapes. Canonical types (AskOperation, AskRequest/Response,
 * BrainStore, DecisionEndpoint, LlmEndpoint, Claim, ScopeRef) live in
 * `../contracts.js` (#18, frozen) and are imported, never re-typed.
 */
import type { BrainStore, Claim, DecisionEndpoint, LlmEndpoint, ScopeRef } from '../contracts.js';
import type { FreshnessService } from '../freshness/freshness-service.js';

/** Server-resolved scope for one ask. Task 7 supplies this from capture resolution. */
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

export interface AskConfig {
  maxRounds: number;
  maxToolCalls: number;
  maxGraphHops: number;
  maxAnswerTokens: number;
  /** How long to wait for a pending capture watermark to clear. */
  deadlineMs: number;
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
  freshness?: FreshnessService;
  resolveScope: ScopeResolver;
  captureWatermark?: CaptureWatermarkFn;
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
