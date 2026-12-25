/**
 * Dashboard read port (board contract #5, decision #4, unit 28).
 *
 * Read-only, operator view. This is deliberately NOT the frozen
 * `BrainStore` (contracts.ts) and NOT ask visibility: every filter is an
 * exact match against the stored claim header (`memories`), so a
 * project/global/branch/checkout claim is listed under its own stored
 * scope even when another scope would not be visible to an ask. The
 * only mitigations are the viewer-origin guard on the routes and the
 * local loopback worker itself (see GlimmerRoutes).
 *
 * Field-name mapping forced by the actual store (flagged, contract #5
 * names are kept verbatim on the wire):
 * - `value` is the stored `object` column (`memories.object` /
 *   `memory_versions.object`) — there is no separate `value` column.
 * - `scope_kind` / `scope_key` / `project_id` come from the
 *   `memories` header row, which `revise` keeps in sync with the
 *   current version's scope columns.
 * - Detail `eligibility[].reason_code` is the store's free-text
 *   `eligibility.reason` verbatim (e.g. `'committed'`); the store has
 *   no reason-code enum, so none is invented here.
 * - `q` is an FTS5 `memories_fts` match (statement/subject/predicate/
 *   object/search_text) over *current* versions only, intersected with
 *   every other filter in SQL. `predicate` is a case-insensitive
 *   substring match on the stored predicate.
 * - Embedding presence in a list row is for the configured model when
 *   one is supplied (`listClaimsPage(..., embeddingModel)`), else for
 *   any stored embedding of the current version (model then reported
 *   deterministically: newest `embeddings.created_at`, then `model` ASC).
 * - `stats.decisions` is always `null` at store level: decision
 *   counters live on the runtime's decision endpoint, not in SQLite.
 *   GlimmerRoutes overwrites it with `runtime.getDecisionCounters()`.
 * - `stats.stale.ineligible_current` counts distinct current versions
 *   whose *latest* eligibility row (by `checked_at`, then rowid) is
 *   `eligible = 0`. A later eligible check clears the stale flag.
 * - `stats.by_scope_kind` / `by_trust` / `by_lifecycle` are
 *   zero-filled for every enum value (single definition in
 *   contracts.ts) so consumers never need presence checks.
 */
import type {
  LifecycleState,
  ScopeKind,
  TrustTier,
} from '../contracts.js';

export interface DashboardClaimFilters {
  scopeKind?: ScopeKind;
  /** Exact match on `memories.project_id`. */
  projectId?: string;
  /** Exact match on `memories.scope_key` (null-scopes never match a given key). */
  scopeKey?: string;
  trust?: TrustTier;
  lifecycle?: LifecycleState;
  /** Case-insensitive substring match on the stored predicate. */
  predicate?: string;
  /** FTS5 match over statement/subject/predicate/object of current versions. */
  q?: string;
}

export interface DashboardClaimSummary {
  claim_id: string;
  current_version_id: string;
  subject: string;
  predicate: string;
  /** Stored `object` column. */
  value: string;
  statement: string;
  trust_tier: TrustTier;
  lifecycle: LifecycleState;
  scope_kind: ScopeKind;
  project_id: string | null;
  scope_key: string | null;
  updated_at: string;
  has_embedding: boolean;
  embedding_model: string | null;
}

export interface DashboardClaimsPage {
  claims: DashboardClaimSummary[];
  total: number;
}

export interface DashboardClaimDetailClaim extends DashboardClaimSummary {
  created_at: string;
}

export interface DashboardClaimVersion {
  version_id: string;
  revision: number;
  statement: string;
  /** Stored `object` column for this version. */
  value: string;
  trust_tier: TrustTier;
  lifecycle: LifecycleState;
  recorded_at: string;
  effective_from: string | null;
  effective_to: string | null;
}

export interface DashboardClaimEvidence {
  evidence_id: string;
  kind: string;
  locator: string;
  digest: string | null;
  actor: string | null;
  observed_at: string;
}

export interface DashboardClaimRelation {
  relation_id: string;
  kind: string;
  direction: 'out' | 'in';
  other_claim_id: string;
  other_subject: string;
  other_statement: string;
}

export interface DashboardClaimDependency {
  path: string;
  fingerprint: string | null;
  dependency_kind: string;
  symbol: string | null;
  config_key: string | null;
}

export interface DashboardClaimEligibility {
  scope_kind: ScopeKind;
  scope_key: string | null;
  eligible: boolean;
  checked_revision: string;
  /** Store free-text `reason`, verbatim (no reason-code enum exists). */
  reason_code: string;
  checked_at: string;
}

export interface DashboardClaimDetail {
  claim: DashboardClaimDetailClaim;
  versions: DashboardClaimVersion[];
  /** Digest + locator only; evidence carries no raw content in the store. */
  evidence: DashboardClaimEvidence[];
  relations: DashboardClaimRelation[];
  dependencies: DashboardClaimDependency[];
  eligibility: DashboardClaimEligibility[];
}

export interface DashboardCheckout {
  checkout_id: string;
  root: string;
  branch: string | null;
  head: string | null;
  dirty_revision: string;
}

export interface DashboardCheckoutRecord extends DashboardCheckout {
  project_id: string;
}

export interface DashboardProject {
  project_id: string;
  root: string;
  checkouts: DashboardCheckout[];
}

export interface DashboardStats {
  claims: {
    total: number;
    by_scope_kind: Record<ScopeKind, number>;
    by_trust: Record<TrustTier, number>;
    by_lifecycle: Record<LifecycleState, number>;
  };
  projects: DashboardProject[];
  embeddings: {
    model: string | null;
    covered: number;
    missing: number;
  };
  stale: {
    ineligible_current: number;
  };
  /** Always `null` from the store; the route fills runtime counters. */
  decisions: Record<string, unknown> | null;
}

/**
 * Read-only dashboard port implemented by `SqliteBrainStore`.
 * Kept separate from the frozen `BrainStore` so dashboard reads never
 * widen the contract every existing store fake implements.
 */
export interface DashboardStore {
  listClaimsPage(
    filters: DashboardClaimFilters,
    limit: number,
    offset: number,
    embeddingModel?: string,
  ): Promise<DashboardClaimsPage>;
  getClaimDetail(claimId: string): Promise<DashboardClaimDetail | null>;
  getStats(model?: string | null): Promise<DashboardStats>;
  listScopes(): Promise<DashboardProject[]>;
  /** Server-side checkout lookup for `POST /api/glimmer/ask` `checkout_id`. */
  getCheckout(checkoutId: string): Promise<DashboardCheckoutRecord | null>;
}
