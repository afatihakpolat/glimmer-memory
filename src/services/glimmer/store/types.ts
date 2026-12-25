/**
 * Store-local extras only. All canonical Phase 1 types (BrainStore,
 * MutationOp, Claim, ClaimVersion, Relationship, EvidenceInput/Record,
 * EligibilityRecord, SetEligibilityInput, ScopeRef, ...) live in
 * `../contracts.js` (#18, frozen by task 2) and are re-exported here for
 * store consumers; nothing is re-defined.
 *
 * Task 14 deviation (reported on the board, #15): the dependency-write
 * port lives HERE rather than in `contracts.ts`, which was frozen for
 * this wave. `SqliteBrainStore` implements `DependencyStore` in
 * addition to `BrainStore`; final integration should fold these shapes
 * into `contracts.ts` / `BrainStore` when the contract is next revised.
 */
export type {
  BrainStore,
  Claim,
  ClaimVersion,
  CommitTransactionInput,
  CommitTransactionResult,
  CreateClaimInput,
  EligibilityRecord,
  EvidenceInput,
  EvidenceKind,
  EvidenceRecord,
  ExpectedRevision,
  ListRelatedQuery,
  MutationOp,
  MutationOpKind,
  ProjectResolution,
  RegisterProjectInput,
  Relationship,
  ResolveCheckoutInput,
  SearchHit,
  SearchVectorsQuery,
  SetEligibilityInput,
  UpsertEmbeddingInput,
  VectorSearchHit,
  TraversalResult,
  UpsertCheckoutRevisionInput,
} from '../contracts.js';

export type { SqliteBrainStoreOptions } from './sqlite-brain-store.js';

import type { ScopeRef } from '../contracts.js';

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

/** Dependency-write/read port (task 14; see header deviation note). */
export interface DependencyStore {
  registerDependency(input: RegisterDependencyInput): Promise<DependencyRecord>;
  listDependencies(query: ListDependenciesQuery): Promise<DependencyRecord[]>;
}
