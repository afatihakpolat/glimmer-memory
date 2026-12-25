/**
 * Typed errors for the SQLite BrainStore (task 3, board contract #18).
 *
 * Error `code` values are stable, content-free identifiers for callers
 * (brain/ask/freshness, task 5/6) — messages never include claim content,
 * prompts, or raw evidence beyond IDs needed to debug a rejection.
 */

export type StoreErrorCode =
  | 'invalid_scope'
  | 'validation'
  | 'not_found'
  | 'duplicate'
  | 'stale_revision'
  | 'cross_project_reference'
  | 'invalid_transition'
  | 'supersession_cycle'
  | 'dependency_cycle'
  | 'idempotency_conflict'
  | 'schema_newer_than_binary';

export class StoreError extends Error {
  readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

export class InvalidScopeError extends StoreError {
  constructor(message: string) {
    super('invalid_scope', message);
  }
}

export class StoreValidationError extends StoreError {
  constructor(message: string) {
    super('validation', message);
  }
}

export class NotFoundError extends StoreError {
  constructor(message: string) {
    super('not_found', message);
  }
}

export class DuplicateError extends StoreError {
  constructor(message: string) {
    super('duplicate', message);
  }
}

export class StaleRevisionError extends StoreError {
  constructor(message: string) {
    super('stale_revision', message);
  }
}

export class CrossProjectError extends StoreError {
  constructor(message: string) {
    super('cross_project_reference', message);
  }
}

export class InvalidTransitionError extends StoreError {
  constructor(message: string) {
    super('invalid_transition', message);
  }
}

export class SupersessionCycleError extends StoreError {
  constructor(message: string) {
    super('supersession_cycle', message);
  }
}

export class DependencyCycleError extends StoreError {
  constructor(message: string) {
    super('dependency_cycle', message);
  }
}

export class IdempotencyConflictError extends StoreError {
  constructor(message: string) {
    super('idempotency_conflict', message);
  }
}

export class SchemaNewerThanBinaryError extends StoreError {
  constructor(message: string) {
    super('schema_newer_than_binary', message);
  }
}
