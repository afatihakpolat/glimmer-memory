/**
 * Store-local extras only. All canonical Phase 1 types (BrainStore,
 * MutationOp, Claim, ClaimVersion, Relationship, EvidenceInput/Record,
 * EligibilityRecord, SetEligibilityInput, ScopeRef, ...) live in
 * `../contracts.js` (#18, frozen by task 2) and are re-exported here for
 * store consumers; nothing is re-defined.
 */
export type {
  BrainStore,
  Claim,
  ClaimVersion,
  CommitTransactionInput,
  CommitTransactionRequest,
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
  SetEligibilityInput,
  TraversalResult,
  UpsertCheckoutRevisionInput,
} from '../contracts.js';

export type { SqliteBrainStoreOptions } from './sqlite-brain-store.js';
