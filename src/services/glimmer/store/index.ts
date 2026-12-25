export { SqliteBrainStore, openSqliteBrainStore, EMBEDDING_JOB_KIND, EMBEDDING_JOB_MAX_ATTEMPTS, EMBEDDING_LEASE_MS, embeddingJobKey } from './sqlite-brain-store.js';
export type { SqliteBrainStoreOptions, MissingEmbeddingVersion, IndexJobRecord } from './sqlite-brain-store.js';
export { applyBrainMigrations, BRAIN_MIGRATIONS, LATEST_BRAIN_SCHEMA_VERSION, MIGRATION_V1, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4 } from './schema.js';
export type { BrainMigration } from './schema.js';
export { DEPENDENCY_KINDS } from '../contracts.js';
export type { DependencyKind, DependencyRecord, DependencyStore, ListDependenciesQuery, RegisterDependencyInput } from '../contracts.js';
export { applyBrainStorePragmas, openBrainDatabase, BRAIN_SQLITE_BUSY_TIMEOUT_MS, BRAIN_SQLITE_JOURNAL_SIZE_LIMIT_BYTES } from './connection.js';
export { validateScope, visibleScopes, isScopeVisible, scopeEquals, selectMostSpecific } from './scope.js';
export {
  StoreError,
  InvalidScopeError,
  StoreValidationError,
  NotFoundError,
  DuplicateError,
  StaleRevisionError,
  CrossProjectError,
  InvalidTransitionError,
  SupersessionCycleError,
  DependencyCycleError,
  IdempotencyConflictError,
  SchemaNewerThanBinaryError,
} from './errors.js';
export type { StoreErrorCode } from './errors.js';
// Canonical BrainStore types are re-exported from ./types.js (which imports
// them from ../contracts.js); import them from there to avoid ambiguous
// re-exports of SqliteBrainStoreOptions.
