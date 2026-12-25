/**
 * Glimmer Phase 1 shared contracts — canonical, frozen by board contract #18.
 *
 * Owner: task 2 (@contracts-endpoints). Other Phase 1 workers IMPORT from
 * `../contracts.js`; they never edit this file. Needed changes go through
 * @coordinator first (see #20/#23). Shapes below follow #18 verbatim where
 * #18 specifies them; supporting types (record shapes for BrainStore inputs
 * and results, label tables) are defined here once so the store, capture,
 * brain, freshness/ask and integration tasks share one definition.
 *
 * Phase 2 Step A revision (board decision #4 / contract #5, task 8):
 * `GlimmerConfig.decision` only — `type` is now `'decisions' | 'generative-llm'`
 * (the provisional `'http'` stub is retired), with `timeoutMs` and
 * `functionThreshold` pinned. All other shapes are unchanged; in
 * particular `schema_revision` stays 1.
 *
 * Embeddings revision (Scope v2, task 15): `GlimmerConfig.embeddings`
 * (LiteLLM :4000, default `gemini-embedding-2` since unit 32) and `BrainStore`
 * vector methods `upsertEmbedding` / `searchVectors` (quantized BLOB).
 *
 * T8 revision: the task-14 `DependencyStore` port (folded in from
 * `store/types.ts`) now lives here canonically — `DEPENDENCY_KINDS`,
 * `RegisterDependencyInput`, `DependencyRecord`, `ListDependenciesQuery`
 * and `DependencyStore` — and `BrainStore extends DependencyStore`,
 * so every BrainStore implementor must provide
 * `registerDependency` / `listDependencies`.
 *
 * No-limits revision (Scope v2 amendment 8, task 12): all LLM generation
 * floors/caps are removed. `DEFAULT_MIN_MAX_TOKENS_BY_ROLE` and
 * `GlimmerConfig.llm.minMaxTokensByRole` are gone; `LlmGenerateRequest.maxTokens`
 * is optional and the client omits `max_tokens` when it is unset, so
 * generation runs to the model's own stopping/context bounds. Retained
 * guardrails are the client timeout and strict output-schema validation;
 * `content: null` is a typed failure only from context exhaustion. Ask
 * answer length is prompt shaping only. `schema_revision` stays 1.
 *
 * State rules (AGENTS.md / docs/architecture/state-machines.md): every
 * visible state has ONE definition here — a `as const` list whose derived
 * union is the type, plus a `Record<State, label>` table. Types, runtime
 * checks, label tables and tests import these; none re-types the values.
 * Adding a state fails the typecheck until its label is added.
 *
 * No imports: this module is loadable by every Phase 1 surface.
 */

// ---------------------------------------------------------------------------
// Envelope / project resolution
// ---------------------------------------------------------------------------

export const ENVELOPE_SCHEMA_VERSION = 1 as const;

export const ENVELOPE_ACTORS = ['user', 'assistant', 'tool', 'system'] as const;
export type EnvelopeActor = (typeof ENVELOPE_ACTORS)[number];

export const TOOL_STATUSES = ['success', 'failure', 'unknown'] as const;
export type ToolStatus = (typeof TOOL_STATUSES)[number];

/**
 * Ephemeral, client-agnostic capture event. Source actor is preserved:
 * assistant/quoted text is never relabelled `user`. Inputs stay in bounded
 * RAM and are discarded on inference outage (observer-lifecycle rules) —
 * this type is not a persistence shape.
 */
export interface EnvelopeEvent {
  schema: typeof ENVELOPE_SCHEMA_VERSION;
  event_id: string;
  project_id: string;
  checkout_id: string;
  head: string | null;
  /**
   * Branch the checkout was on at capture (`git branch --show-current`),
   * or `null` for a detached HEAD / non-Git enrolment. Optional for
   * backward compatibility with old producers that never set it; new
   * capture always sets it via `toEnvelope` from server-side
   * `ProjectResolution`. Brain scope rules treat a missing branch as
   * detached (`null`), never as `'main'`.
   */
  branch?: string | null;
  workspace_revision: number;
  session_id: string;
  sequence: number;
  agent: string;
  actor: EnvelopeActor;
  kind: string;
  /** ISO-8601 timestamp. */
  observed_at: string;
  content: string;
  tool?: {
    name: string;
    status?: ToolStatus;
    tool_use_id?: string;
  };
  causal_parent_id?: string;
}

/** Resolved server-side only (common Git dir = project identity). */
export interface ProjectResolution {
  project_id: string;
  checkout_id: string;
  root: string;
  git_common_dir: string | null;
  branch: string | null;
  head: string | null;
  dirty_revision: string;
}

// ---------------------------------------------------------------------------
// Scopes, trust, lifecycle
// ---------------------------------------------------------------------------

export const SCOPE_KINDS = ['global', 'project', 'branch', 'checkout', 'task'] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];

/** `global`: `project_id` is null. Precedence checkout > branch > project > global. */
export interface ScopeRef {
  kind: ScopeKind;
  project_id: string | null;
  key: string | null;
}

/** Higher wins for current answers. One definition; stores/ask import it. */
export const SCOPE_PRECEDENCE: Record<ScopeKind, number> = {
  checkout: 4,
  branch: 3,
  project: 2,
  task: 1,
  global: 0,
};

export function compareScopePrecedence(a: ScopeRef, b: ScopeRef): number {
  return SCOPE_PRECEDENCE[a.kind] - SCOPE_PRECEDENCE[b.kind];
}

export const TRUST_TIERS = ['tentative', 'solid', 'confirmed'] as const;
export type TrustTier = (typeof TRUST_TIERS)[number];

export const TRUST_TIER_LABELS: Record<TrustTier, string> = {
  tentative: 'Tentative',
  solid: 'Solid',
  confirmed: 'Confirmed',
};

/**
 * Claim lifecycle. One definition; the store writes it, ask/freshness read
 * it. No proposed/pending knowledge states (#18).
 */
export const LIFECYCLE_STATES = [
  'active',
  'superseded',
  'invalidated',
  'rejected',
  'resolved',
  'archived',
] as const;
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

export const LIFECYCLE_STATE_LABELS: Record<LifecycleState, string> = {
  active: 'Active',
  superseded: 'Superseded',
  invalidated: 'Invalidated',
  rejected: 'Rejected',
  resolved: 'Resolved',
  archived: 'Archived',
};

// ---------------------------------------------------------------------------
// Decision endpoint (System-1 head; Phase 1 = generative adapter over LLM)
// ---------------------------------------------------------------------------

export const DECISION_ACTIONS = ['IGNORE', 'ACCUMULATE', 'PROCESS', 'INVESTIGATE'] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];

export const DECISION_ACTION_LABELS: Record<DecisionAction, string> = {
  IGNORE: 'Ignore',
  ACCUMULATE: 'Accumulate',
  PROCESS: 'Process',
  INVESTIGATE: 'Investigate',
};

export const INFO_FUNCTIONS = [
  'decision',
  'requirement',
  'constraint',
  'preference',
  'implementation',
  'discovery',
  'correction',
  'failure',
  'resolution',
  'experiment',
  'procedure',
  'question',
  'proposal',
] as const;
export type InfoFunction = (typeof INFO_FUNCTIONS)[number];

export interface DecisionRequest {
  event: EnvelopeEvent;
  task_context_hint?: string;
}

export interface DecisionResult {
  action: DecisionAction;
  functions: InfoFunction[];
  scores: Record<string, number>;
  model: string;
  schema_revision: number;
  latency_ms: number;
  /** Additive (findings D4/proposal 2): endpoint usage when present. */
  usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
}

export const RELATION_KINDS = [
  'SUPERSEDES',
  'CONTRADICTS',
  'SUPPORTS',
  'DEPENDS_ON',
  'DERIVED_FROM',
  'MOTIVATED_BY',
  'IMPLEMENTS',
  'RESOLVES',
  'BLOCKS',
  'CAUSED_BY',
  'PART_OF',
  'ALTERNATIVE_TO',
] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

/** `NONE` is a decision outcome, not a stored relation. */
export type ClassifiedRelation = RelationKind | 'NONE';

export interface ClassifyRelationInput {
  source_claim_id: string;
  candidate_claim_id: string;
  source_statement?: string;
  candidate_statement?: string;
  context_hint?: string;
  [key: string]: unknown;
}

export interface ClassifyRelationResult {
  relation: ClassifiedRelation;
  confidence: number;
  rationale?: string;
  model: string;
  schema_revision: number;
  latency_ms: number;
}

export const ROUTE_KINDS = ['current', 'history', 'investigate'] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

export interface RouteQuestionInput {
  question: string;
  mode?: AskMode;
  scope?: ScopeRef;
  context_hint?: string;
}

export interface RouteQuestionResult {
  route: RouteKind;
  confidence: number;
  model: string;
  schema_revision: number;
  latency_ms: number;
}

export interface DecisionEndpoint {
  classifyEvent(req: DecisionRequest): Promise<DecisionResult>;
  classifyRelation(input: ClassifyRelationInput): Promise<ClassifyRelationResult>;
  routeQuestion(input: RouteQuestionInput): Promise<RouteQuestionResult>;
}

// ---------------------------------------------------------------------------
// LLM endpoint (OpenAI-compatible, local only)
// ---------------------------------------------------------------------------

export const LLM_ROLES = ['observer', 'writer', 'verifier', 'researcher', 'decider'] as const;
export type LlmRole = (typeof LLM_ROLES)[number];

/**
 * No generation floors or caps (Scope v2 amendment 8): `maxTokens` is
 * optional, and when unset the client omits `max_tokens` entirely so the
 * model generates to its own stopping/context bounds. A caller may still
 * pass an explicit `maxTokens`, which is sent verbatim. Never parse
 * `reasoning_content`. With no budget to consume, `content: null` now
 * signals context exhaustion only (still a typed failure, see llm.ts).
 */
export interface LlmGenerateRequest {
  role: LlmRole;
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
}

export interface LlmGenerateResult {
  text: string;
  finish_reason: string | null;
  usage?: unknown;
  model?: string;
  latency_ms: number;
}

export interface LlmEndpoint {
  generate(req: LlmGenerateRequest): Promise<LlmGenerateResult>;
}

// ---------------------------------------------------------------------------
// Embeddings (no endpoint at 8104 in Phase 1 — see endpoints/embeddings.ts)
// ---------------------------------------------------------------------------

export interface EmbedRequest {
  texts: string[];
  model?: string;
}

export interface EmbedResult {
  vectors: number[][];
  model: string;
  dimensions?: number;
}

export interface EmbeddingsEndpoint {
  embed(req: EmbedRequest): Promise<EmbedResult>;
}

/** OpenAI-compatible embeddings endpoint (LiteLLM, default :4000). */
export interface EmbeddingsConfig {
  baseUrl: string;
  model: string;
  timeoutMs: number;
}

// ---------------------------------------------------------------------------
// Brain store (SQLite in Phase 1; Postgres only behind this interface later)
// ---------------------------------------------------------------------------

export interface RegisterProjectInput {
  root: string;
  git_common_dir: string | null;
  project_id?: string;
  name?: string;
}

export interface ResolveCheckoutInput {
  root: string;
  git_common_dir?: string | null;
  branch?: string | null;
  head?: string | null;
  dirty_revision?: string;
  project_id?: string;
}

export interface UpsertCheckoutRevisionInput {
  project_id: string;
  checkout_id: string;
  branch: string | null;
  head: string | null;
  dirty_revision: string;
  workspace_revision: number;
}

/** A claim as currently selected for an answer. */
export interface Claim {
  id: string;
  version_id: string;
  revision: number;
  subject: string;
  predicate: string;
  object: string;
  statement: string;
  scope: ScopeRef;
  trust_tier: TrustTier;
  lifecycle: LifecycleState;
  created_at: string;
  updated_at: string;
}

/** One immutable version of a claim. */
export interface ClaimVersion {
  id: string;
  claim_id: string;
  revision: number;
  subject: string;
  predicate: string;
  object: string;
  statement: string;
  scope: ScopeRef;
  trust_tier: TrustTier;
  lifecycle: LifecycleState;
  superseded_by?: string | null;
  created_at: string;
}

export interface Relationship {
  id: string;
  relation: RelationKind;
  source_claim_id: string;
  target_claim_id: string;
  source_version_id?: string | null;
  target_version_id?: string | null;
  scope: ScopeRef;
  created_at: string;
}

export const EVIDENCE_KINDS = ['file', 'commit', 'test', 'statement', 'observation'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface EvidenceInput {
  kind: EvidenceKind;
  locator: string;
  revision?: string;
  digest?: string;
  claim_id?: string;
  version_id?: string;
  scope?: ScopeRef;
  observed_at?: string;
}

export interface EvidenceRecord {
  id: string;
  kind: EvidenceKind;
  locator: string;
  revision?: string;
  digest?: string;
  claim_id?: string | null;
  version_id?: string | null;
  scope?: ScopeRef;
  observed_at: string;
}

export interface EligibilityRecord {
  claim_id: string;
  version_id?: string;
  scope: ScopeRef;
  checked_revision: string;
  eligible: boolean;
  reason: string;
  checked_at: string;
}

export type SetEligibilityInput = Omit<EligibilityRecord, 'checked_at'> & { checked_at?: string };

export interface CreateClaimInput {
  subject: string;
  predicate: string;
  object: string;
  statement: string;
  scope: ScopeRef;
  trust_tier?: TrustTier;
  lifecycle?: LifecycleState;
}

export const MUTATION_OP_KINDS = [
  'create',
  'reinforce',
  'revise',
  'supersede',
  'invalidate',
  'resolve',
  'link',
  'archive',
] as const;
export type MutationOpKind = (typeof MUTATION_OP_KINDS)[number];

/**
 * Discriminated mutation operations. A transaction applies all ops
 * atomically or none; see BrainStore.commitTransaction.
 */
export type MutationOp =
  | { kind: 'create'; claim: CreateClaimInput; evidence?: EvidenceInput[] }
  | { kind: 'reinforce'; claim_id: string; claim_version?: string; expected_revision?: number; evidence?: EvidenceInput[] }
  | { kind: 'revise'; claim_id: string; expected_revision: number; claim: Omit<CreateClaimInput, 'scope'> & { scope?: ScopeRef }; evidence?: EvidenceInput[] }
  | { kind: 'supersede'; claim_id: string; superseded_by_claim_id: string; expected_revision?: number; evidence?: EvidenceInput[] }
  | { kind: 'invalidate'; claim_id: string; expected_revision?: number; reason?: string; evidence?: EvidenceInput[] }
  | { kind: 'resolve'; claim_id: string; expected_revision?: number; evidence?: EvidenceInput[] }
  | { kind: 'link'; source_claim_id: string; target_claim_id: string; relation: RelationKind; source_version_id?: string; target_version_id?: string; evidence?: EvidenceInput[] }
  | { kind: 'archive'; claim_id: string; expected_revision?: number };

export interface ExpectedRevision {
  memory_id: string;
  revision: number;
}

export interface CommitTransactionInput {
  idempotency_key: string;
  expected_revisions: ExpectedRevision[];
  ops: MutationOp[];
  actor: string;
}

/** Alias for callers that name the request after the operation. */
export type CommitTransactionRequest = CommitTransactionInput;

export interface CommitTransactionResult {
  committed_op_ids: string[];
  transaction_id?: string;
  /** True when `idempotency_key` replayed a prior commit without reapplying. */
  replayed?: boolean;
}

export interface ListRelatedQuery {
  claim_id?: string;
  subject?: string;
  predicate?: string;
  query?: string;
  limit?: number;
}

export interface TraversalResult {
  claims: Claim[];
  relationships: Relationship[];
  hops: number;
}

export interface SearchHit {
  claim_id: string;
  version_id: string;
  revision: number;
  statement: string;
  scope: ScopeRef;
  trust_tier: TrustTier;
  lifecycle: LifecycleState;
  score?: number;
}

/** Store a (quantized) vector for one claim version. Upsert by (version_id, model). */
export interface UpsertEmbeddingInput {
  version_id: string;
  model: string;
  /** Must equal `vector.length`. */
  dims: number;
  vector: number[];
}

export interface SearchVectorsQuery {
  queryVector: number[];
  /** Request scope; the store expands it to visible scope tuples. */
  scope: ScopeRef;
  /** Optional extra request scopes (union, e.g. checkout + branch + project). */
  scopes?: ScopeRef[];
  /** Only rows stored for this exact model are considered. Required. */
  model: string;
  limit: number;
  /** Include non-current / non-active (historical) versions. Default false. */
  includeHistorical?: boolean;
}

export interface VectorSearchHit {
  claim_id: string;
  version_id: string;
  revision: number;
  statement: string;
  /** Cosine similarity over dequantized vectors, in [-1, 1]. */
  score: number;
  model: string;
  dims: number;
  scope: ScopeRef;
  trust_tier: TrustTier;
  lifecycle: LifecycleState;
}

export const DEPENDENCY_KINDS = ['file', 'symbol', 'config'] as const;
export type DependencyKind = (typeof DEPENDENCY_KINDS)[number];

/**
 * Register a claim -> workspace-file dependency (freshness registry).
 *
 * `claim_id` may be a real claim id or a synthetic `live:<path>` id
 * produced by the ask dive (no `memories` row; `version_id` must then
 * be absent). Real claims are validated against `memories`: unknown
 * ids reject with `NotFoundError` and a scope/project that does not
 * match the claim rejects with `CrossProjectError`. Re-registering the
 * same `(claim_id, path, dependency_kind)` upserts the stored
 * fingerprint/scope instead of duplicating the row.
 *
 * Folded in from `store/types.ts` (task 14 deviation, contract #15)
 * by T8: this is the canonical definition now; `store/types.ts`
 * re-exports it for compatibility.
 */
export interface RegisterDependencyInput {
  claim_id: string;
  version_id?: string | null;
  /** Root-relative path, posix separators. */
  path: string;
  /** sha256 hex at registration; null when the file was binary/oversize/missing then. */
  fingerprint?: string | null;
  scope?: ScopeRef;
  project_id?: string | null;
  checkout_id?: string | null;
  dependency_kind?: DependencyKind;
  symbol?: string | null;
  config_key?: string | null;
  created_at?: string;
}

export interface DependencyRecord {
  id: string;
  claim_id: string;
  version_id: string | null;
  path: string;
  fingerprint: string | null;
  scope: ScopeRef;
  project_id: string | null;
  checkout_id: string | null;
  dependency_kind: DependencyKind;
  symbol: string | null;
  config_key: string | null;
  created_at: string;
}

/**
 * Scope-filtered dependency listing. Visibility-style filters (matching
 * `store/scope.ts` fail-closed rules): a `project_id` filter returns
 * rows for that project plus project-less (global / synthetic) rows,
 * never another project's rows; a `checkout_id` filter returns rows
 * for that checkout plus checkout-less rows. `claim_id` and `paths`
 * are exact filters. Omitting every filter lists all rows.
 */
export interface ListDependenciesQuery {
  project_id?: string | null;
  checkout_id?: string;
  claim_id?: string;
  paths?: readonly string[];
}

/** Dependency-write/read port, folded into `BrainStore` by T8. */
export interface DependencyStore {
  registerDependency(input: RegisterDependencyInput): Promise<DependencyRecord>;
  listDependencies(query: ListDependenciesQuery): Promise<DependencyRecord[]>;
}

export interface BrainStore extends DependencyStore {
  registerProject(input: RegisterProjectInput): Promise<ProjectResolution>;
  resolveCheckout(input: ResolveCheckoutInput): Promise<ProjectResolution>;
  upsertCheckoutRevision(input: UpsertCheckoutRevisionInput): Promise<ProjectResolution>;
  /** Earliest-registered checkout for a project (deterministic tie-break on
   *  checkout_id), or null when the project has no checkouts. Additive
   *  (findings D3): scope rules use it to tell primary from worktree
   *  checkouts from existing registry data only — no schema change. */
  getPrimaryCheckoutId(projectId: string): Promise<string | null>;

  /**
   * Atomic all-or-nothing commit: evidence + versions + edges + eligibility
   * + index jobs in one transaction. Rejects stale `expected_revisions`,
   * cross-project refs and invalid transitions with typed errors. A
   * replayed `idempotency_key` returns the prior result without
   * double-reinforcing.
   */
  commitTransaction(input: CommitTransactionInput): Promise<CommitTransactionResult>;

  getClaimCurrent(subject: string, predicate: string, scope: ScopeRef): Promise<Claim | null>;
  getClaimVersion(id: string): Promise<ClaimVersion | null>;
  listRelated(scope: ScopeRef, query: string): Promise<Claim[]>;
  listRelated(scope: ScopeRef, query: ListRelatedQuery): Promise<Claim[]>;
  traverse(claimIds: string[], hops: number): Promise<TraversalResult>;
  /** FTS5 + exact identifier match, scope-filtered BEFORE the limit. */
  searchText(query: string, scopeFilter: ScopeRef, limit: number): Promise<SearchHit[]>;
  /** Int8-quantized vector upsert for one version (V3 `scale` column). */
  upsertEmbedding(input: UpsertEmbeddingInput): Promise<void>;
  /** Dense cosine search over stored vectors, scope-filtered in SQL first. */
  searchVectors(query: SearchVectorsQuery): Promise<VectorSearchHit[]>;
  setEligibility(input: SetEligibilityInput): Promise<void>;
  recordEvidence(input: EvidenceInput): Promise<EvidenceRecord>;
}

// ---------------------------------------------------------------------------
// Ask (agent-facing surface; task 6 service, task 7 MCP wiring)
// ---------------------------------------------------------------------------

export const ASK_MODES = ['auto', 'current', 'history', 'investigate'] as const;
export type AskMode = (typeof ASK_MODES)[number];

export const ASK_STATUSES = ['answered', 'partial', 'unknown', 'conflict', 'unavailable'] as const;
export type AskStatus = (typeof ASK_STATUSES)[number];

export const ASK_STATUS_LABELS: Record<AskStatus, string> = {
  answered: 'Answered',
  partial: 'Partial',
  unknown: 'Unknown',
  conflict: 'Conflict',
  unavailable: 'Unavailable',
};

export interface AskRequest {
  question: string;
  mode?: AskMode;
  as_of?: string;
  max_answer_tokens?: number;
}

export interface AskSource {
  id: string;
  kind: string;
  locator: string;
  revision?: string;
  scope: ScopeRef;
}

export interface AskAsOf {
  checkout: string;
  revision: string;
}

export interface AskResponse {
  status: AskStatus;
  answer: string;
  as_of: AskAsOf;
  sources: AskSource[];
  limitations: string[];
}

/** Scope/checkout bound server-side, never from question text. */
export interface AskOperation {
  ask(request: AskRequest): Promise<AskResponse>;
}

// ---------------------------------------------------------------------------
// Configuration (#18 defaults; config.ts loads env overrides)
// ---------------------------------------------------------------------------

export interface GlimmerConfig {
  enabled: boolean;
  dataDir: string;
  sqlitePath: string;
  llm: {
    baseUrl: string;
    model: string;
    timeoutMs: number;
  };
  embeddings: EmbeddingsConfig;
  decision: {
    /** Phase 2 Step A (decision #4 / contract #5): `'decisions'` is the
     *  POST /v1/decisions System-1 endpoint; `'generative-llm'` is the
     *  generative teacher-mode adapter over the LLM endpoint. The
     *  provisional `'http'` type is retired. */
    type: 'decisions' | 'generative-llm';
    /** Decisions endpoint base (no trailing slash); the client appends
     *  `/decisions`. Present for both types so consumers never need a
     *  second default; only used when `type === 'decisions'`. */
    baseUrl?: string;
    model?: string;
    timeoutMs: number;
    /** Predicate probability at/above which an info function is emitted. */
    functionThreshold: number;
  };
  capture: {
    idleFlushMs: number;
    hardLifetimeMs: number;
    maxTaskTokens: number;
  };
  ask: {
    maxRounds: number;
    maxToolCalls: number;
    maxGraphHops: number;
  };
}
