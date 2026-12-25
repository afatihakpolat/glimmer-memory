/**
 * Compatibility re-exports only. All canonical Phase 1 types — including
 * the task-14 dependency port (`DEPENDENCY_KINDS`, `DependencyKind`,
 * `RegisterDependencyInput`, `DependencyRecord`, `ListDependenciesQuery`,
 * `DependencyStore`), folded into `../contracts.js` / `BrainStore` by
 * T8 — live in `../contracts.js` (#18) and are re-exported here for
 * existing importers; nothing is re-defined.
 */
export {
  DEPENDENCY_KINDS,
} from '../contracts.js';
export type {
  BrainStore,
  Claim,
  ClaimVersion,
  CommitTransactionInput,
  CommitTransactionResult,
  CreateClaimInput,
  DependencyKind,
  DependencyRecord,
  DependencyStore,
  EligibilityRecord,
  EvidenceInput,
  EvidenceKind,
  EvidenceRecord,
  ExpectedRevision,
  ListDependenciesQuery,
  ListRelatedQuery,
  MutationOp,
  MutationOpKind,
  ProjectResolution,
  RegisterDependencyInput,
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
