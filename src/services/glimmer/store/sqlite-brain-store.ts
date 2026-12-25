import { Database } from 'bun:sqlite';
import {
  DEPENDENCY_KINDS,
  EVIDENCE_KINDS,
  LIFECYCLE_STATES,
  RELATION_KINDS,
  SCOPE_KINDS,
  TRUST_TIERS,
} from '../contracts.js';
import type {
  DashboardCheckoutRecord,
  DashboardClaimDetail,
  DashboardClaimFilters,
  DashboardClaimSummary,
  DashboardClaimsPage,
  DashboardProject,
  DashboardStats,
  DashboardStore,
} from '../dashboard/types.js';
import type {
  BrainStore,
  Claim,
  ClaimVersion,
  LifecycleState,
  TrustTier,
  CommitTransactionInput,
  CommitTransactionResult,
  DependencyKind,
  DependencyRecord,
  EligibilityRecord,
  EvidenceInput,
  EvidenceRecord,
  ListDependenciesQuery,
  ListRelatedQuery,
  MutationOp,
  ProjectResolution,
  RegisterDependencyInput,
  RegisterProjectInput,
  Relationship,
  ResolveCheckoutInput,
  ScopeRef,
  SetEligibilityInput,
  SearchHit,
  SearchVectorsQuery,
  UpsertEmbeddingInput,
  VectorSearchHit,
  TraversalResult,
  UpsertCheckoutRevisionInput,
} from '../contracts.js';
import { applyBrainStorePragmas, BRAIN_SQLITE_BUSY_TIMEOUT_MS } from './connection.js';
import {
  CrossProjectError,
  DuplicateError,
  InvalidScopeError,
  InvalidTransitionError,
  NotFoundError,
  SchemaNewerThanBinaryError,
  StoreValidationError,
  StaleRevisionError,
  SupersessionCycleError,
  DependencyCycleError,
  IdempotencyConflictError,
} from './errors.js';
import { applyBrainMigrations } from './schema.js';
import { isScopeVisible, selectMostSpecific, validateScope, visibleScopes } from './scope.js';

/**
 * SQLite BrainStore (task 3). Implements the canonical `BrainStore` from
 * contracts.ts (#18, frozen by @contracts-endpoints). All state lives in
 * one WAL SQLite file via bun:sqlite; `commitTransaction` applies all ops
 * in one BEGIN IMMEDIATE transaction, so evidence + versions + edges +
 * eligibility + index_jobs commit or roll back together.
 *
 * Naming note (#18 mismatch, surfaced not hidden): contracts use
 * `claim_id` for claim identity in most BrainStore types but
 * `ExpectedRevision.memory_id` for the same value, and `ClaimVersion.id`
 * is the version id while `Claim.id` is the claim id. This store follows
 * contracts.ts verbatim and treats `memory_id` === `claim_id` throughout.
 *
 * Lock order: writers serialize on BEGIN IMMEDIATE; before applying ops
 * the store pre-reads every referenced claim in deterministic
 * (lexicographically sorted) claim-id order and validates
 * `expected_revisions` against that snapshot, then applies ops in caller
 * order (so `create` then `supersede` of the new claim in one commit works).
 */

export interface SqliteBrainStoreOptions {
  /** Inject a prepared Database (tests); pragmas + migrations still run. */
  database?: Database;
  /** Skip opening a file when `database` is supplied. */
  dbPath?: string;
}

/** One current, active claim version with no embedding for a model. */
export interface MissingEmbeddingVersion {
  claim_id: string;
  version_id: string;
  revision: number;
  statement: string;
  scope: ScopeRef;
}

/** One `index_jobs` row (V4 leased-job shape). */
export interface IndexJobRecord {
  job_id: string;
  kind: string;
  claim_id: string | null;
  version_id: string | null;
  payload_json: string;
  status: string;
  scope: ScopeRef | null;
  job_key: string | null;
  leased_by: string | null;
  lease_expires_at: string | null;
  attempts: number;
  created_at: string;
  updated_at: string | null;
}

export const EMBEDDING_JOB_KIND = 'embedding';
export const EMBEDDING_JOB_MAX_ATTEMPTS = 3;
export const EMBEDDING_LEASE_MS = 120_000;

export function embeddingJobKey(versionId: string, model: string): string {
  return `embedding:${versionId}:${model}`;
}

interface MemoryRow {
  memory_id: string;
  project_id: string | null;
  scope_kind: string;
  scope_key: string | null;
  subject: string;
  predicate: string;
  object: string;
  current_version_id: string | null;
  current_revision: number;
  lifecycle_state: string;
  trust_tier: string;
  reinforcement_count: number;
  created_at: string;
  updated_at: string;
}

interface VersionRow {
  version_id: string;
  memory_id: string;
  revision: number;
  subject: string;
  predicate: string;
  object: string;
  statement: string;
  scope_kind: string;
  scope_project_id: string | null;
  scope_key: string | null;
  trust_tier: string;
  lifecycle_state: string;
  superseded_by_version_id: string | null;
  effective_from: string | null;
  effective_to: string | null;
  recorded_at: string;
  actor: string;
}

interface ProjectRow {
  project_id: string;
  git_common_dir: string | null;
  root: string;
  name: string | null;
  identity_kind: string;
  created_at: string;
  updated_at: string;
}

interface CheckoutRow {
  checkout_id: string;
  project_id: string;
  root: string;
  git_common_dir: string | null;
  branch: string | null;
  head: string | null;
  dirty_revision: string;
  workspace_revision: number;
  created_at: string;
  updated_at: string;
}

interface RelationshipRow {
  relationship_id: string;
  relation: string;
  source_claim_id: string;
  target_claim_id: string;
  source_version_id: string;
  target_version_id: string;
  scope_kind: string;
  scope_project_id: string | null;
  scope_key: string | null;
  actor: string;
  created_at: string;
}

interface EligibilityRow {
  eligibility_id: string;
  claim_id: string;
  version_id: string;
  scope_kind: string;
  scope_project_id: string | null;
  scope_key: string | null;
  checked_revision: string;
  eligible: number;
  reason: string;
  checked_at: string;
}

interface FileDependencyRow {
  dependency_id: string;
  claim_id: string;
  version_id: string | null;
  project_id: string | null;
  checkout_id: string | null;
  path: string;
  symbol: string | null;
  config_key: string | null;
  fingerprint: string | null;
  dependency_kind: string;
  scope_kind: string;
  scope_project_id: string | null;
  scope_key: string | null;
  created_at: string;
}

interface EvidenceRow {
  evidence_id: string;
  kind: string;
  locator: string;
  revision: string | null;
  digest: string | null;
  claim_id: string | null;
  version_id: string | null;
  scope_kind: string;
  scope_project_id: string | null;
  scope_key: string | null;
  actor: string | null;
  observed_at: string;
}

function uuid(): string {
  return crypto.randomUUID();
}

function nowIso(): string {
  return new Date().toISOString();
}

function requireNonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new StoreValidationError(`${field} must be a non-empty string`);
  }
  return value;
}

function scopeFromColumns(kind: string, projectId: string | null, key: string | null): ScopeRef {
  return { kind: kind as ScopeRef['kind'], project_id: projectId, key };
}

function scopeSqlParams(visible: readonly ScopeRef[]): { clause: string; params: (string | null)[] } {
  const parts = visible.map(() => '(scope_kind = ? AND scope_project_id IS ? AND scope_key IS ?)');
  const params: (string | null)[] = [];
  for (const s of visible) {
    params.push(s.kind, s.project_id, s.key);
  }
  return { clause: parts.join(' OR '), params };
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

function claimFromRows(memory: MemoryRow, version: VersionRow): Claim {
  return {
    id: memory.memory_id,
    version_id: version.version_id,
    revision: version.revision,
    subject: memory.subject,
    predicate: memory.predicate,
    object: memory.object,
    statement: version.statement,
    scope: scopeFromColumns(version.scope_kind, version.scope_project_id, version.scope_key),
    trust_tier: memory.trust_tier as Claim['trust_tier'],
    lifecycle: memory.lifecycle_state as Claim['lifecycle'],
    created_at: memory.created_at,
    updated_at: memory.updated_at,
  };
}

interface IndexJobRow {
  job_id: string;
  kind: string;
  claim_id: string | null;
  version_id: string | null;
  payload_json: string;
  status: string;
  scope_kind: string | null;
  scope_project_id: string | null;
  scope_key: string | null;
  created_at: string;
  job_key: string | null;
  leased_by: string | null;
  lease_expires_at: string | null;
  attempts: number;
  updated_at: string | null;
}

function indexJobToRecord(row: IndexJobRow): IndexJobRecord {
  return {
    job_id: row.job_id,
    kind: row.kind,
    claim_id: row.claim_id,
    version_id: row.version_id,
    payload_json: row.payload_json,
    status: row.status,
    scope: row.scope_kind ? scopeFromColumns(row.scope_kind, row.scope_project_id, row.scope_key) : null,
    job_key: row.job_key,
    leased_by: row.leased_by,
    lease_expires_at: row.lease_expires_at,
    attempts: row.attempts,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function versionToClaimVersion(version: VersionRow): ClaimVersion {
  return {
    id: version.version_id,
    claim_id: version.memory_id,
    revision: version.revision,
    subject: version.subject,
    predicate: version.predicate,
    object: version.object,
    statement: version.statement,
    scope: scopeFromColumns(version.scope_kind, version.scope_project_id, version.scope_key),
    trust_tier: version.trust_tier as ClaimVersion['trust_tier'],
    lifecycle: version.lifecycle_state as ClaimVersion['lifecycle'],
    superseded_by: version.superseded_by_version_id ?? null,
    created_at: version.recorded_at,
  };
}

export class SqliteBrainStore implements BrainStore, DashboardStore {
  readonly db: Database;
  readonly dbPath: string | null;

  constructor(dbPath: string, options?: SqliteBrainStoreOptions);
  constructor(options: SqliteBrainStoreOptions);
  constructor(dbPathOrOptions: string | SqliteBrainStoreOptions, maybeOptions?: SqliteBrainStoreOptions) {
    const options: SqliteBrainStoreOptions = typeof dbPathOrOptions === 'string' ? (maybeOptions ?? {}) : dbPathOrOptions;
    if (options.database) {
      this.db = options.database;
      this.dbPath = null;
    } else {
      const path = typeof dbPathOrOptions === 'string' ? dbPathOrOptions : options.dbPath;
      if (!path) throw new StoreValidationError('SqliteBrainStore requires a dbPath or an injected database');
      this.db = new Database(path);
      this.dbPath = path;
    }
    try {
      applyBrainStorePragmas(this.db);
      applyBrainMigrations(this.db);
    } catch (error) {
      try {
        this.db.close();
      } catch {
        // Preserve original error.
      }
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  // ---------------------------------------------------------------------
  // Registry: projects + checkouts
  // ---------------------------------------------------------------------

  async registerProject(input: RegisterProjectInput): Promise<ProjectResolution> {
    const root = requireNonEmpty(input?.root, 'root');
    const gitCommonDir = input.git_common_dir ?? null;
    if (gitCommonDir !== null && typeof gitCommonDir !== 'string') {
      throw new StoreValidationError('git_common_dir must be a string or null');
    }
    if (gitCommonDir === '') throw new StoreValidationError('git_common_dir must be non-empty or null');
    const run = this.db.transaction((): ProjectResolution => {
      const ts = nowIso();
      let project: ProjectRow | null = null;
      if (gitCommonDir) {
        project = this.db
          .prepare('SELECT * FROM projects WHERE git_common_dir = ?')
          .get(gitCommonDir) as ProjectRow | null;
      }
      if (!project && input.project_id) {
        project = this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(input.project_id) as ProjectRow | null;
        if (project && gitCommonDir && project.git_common_dir !== null && project.git_common_dir !== gitCommonDir) {
          throw new DuplicateError(`project_id ${input.project_id} is bound to a different git_common_dir`);
        }
      }
      if (!project && !gitCommonDir) {
        project = this.db
          .prepare("SELECT * FROM projects WHERE identity_kind = 'enrolled' AND root = ?")
          .get(root) as ProjectRow | null;
      }
      if (!project) {
        const projectId = input.project_id ?? uuid();
        const existing = this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(projectId) as ProjectRow | null;
        if (existing) throw new DuplicateError(`project_id ${projectId} already exists`);
        this.db
          .prepare(
            `INSERT INTO projects (project_id, git_common_dir, root, name, identity_kind, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(projectId, gitCommonDir, root, input.name ?? null, gitCommonDir ? 'git_common_dir' : 'enrolled', ts, ts);
        project = this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(projectId) as ProjectRow;
      }
      return this.ensureCheckout(project, root, ts);
    });
    return run.immediate();
  }

  async resolveCheckout(input: ResolveCheckoutInput): Promise<ProjectResolution> {
    const root = requireNonEmpty(input?.root, 'root');
    const run = this.db.transaction((): ProjectResolution => {
      let project: ProjectRow | null = null;
      if (input.git_common_dir) {
        project = this.db.prepare('SELECT * FROM projects WHERE git_common_dir = ?').get(input.git_common_dir) as ProjectRow | null;
      }
      if (!project && input.project_id) {
        project = this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(input.project_id) as ProjectRow | null;
      }
      if (!project) {
        const checkout = this.db.prepare('SELECT * FROM checkouts WHERE root = ? ORDER BY created_at ASC LIMIT 1').get(root) as CheckoutRow | null;
        if (checkout) {
          project = this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(checkout.project_id) as ProjectRow | null;
        }
      }
      if (!project) throw new NotFoundError(`no enrolled project for root ${root}`);
      const checkout = this.db
        .prepare('SELECT * FROM checkouts WHERE project_id = ? AND root = ?')
        .get(project.project_id, root) as CheckoutRow | null;
      if (!checkout) throw new NotFoundError(`checkout for root ${root} is not registered for project ${project.project_id}`);
      const patch: Record<string, string | null> = {};
      if (input.branch !== undefined) patch.branch = input.branch;
      if (input.head !== undefined) patch.head = input.head;
      if (input.dirty_revision !== undefined) {
        if (typeof input.dirty_revision !== 'string') throw new StoreValidationError('dirty_revision must be a string');
        patch.dirty_revision = input.dirty_revision;
      }
      let updated = checkout;
      if (Object.keys(patch).length > 0) {
        const sets = Object.keys(patch).map((k) => `${k} = ?`).join(', ');
        this.db
          .prepare(`UPDATE checkouts SET ${sets}, updated_at = ? WHERE checkout_id = ?`)
          .run(...Object.values(patch), nowIso(), checkout.checkout_id);
        updated = this.db.prepare('SELECT * FROM checkouts WHERE checkout_id = ?').get(checkout.checkout_id) as CheckoutRow;
      }
      return toProjectResolution(project, updated);
    });
    return run.immediate();
  }

  async getPrimaryCheckoutId(projectId: string): Promise<string | null> {
    // rowid = insertion order: created_at ties at ms resolution for
    // rapid successive registrations, so it cannot define "first".
    const row = this.db.prepare(
      'SELECT checkout_id FROM checkouts WHERE project_id = ? ORDER BY rowid ASC LIMIT 1',
    ).get(projectId) as { checkout_id: string } | null;
    return row?.checkout_id ?? null;
  }

  async upsertCheckoutRevision(input: UpsertCheckoutRevisionInput): Promise<ProjectResolution> {
    const run = this.db.transaction((): ProjectResolution => {
      const project = this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(input.project_id) as ProjectRow | null;
      if (!project) throw new NotFoundError(`project ${input.project_id} not found`);
      const checkout = this.db.prepare('SELECT * FROM checkouts WHERE checkout_id = ?').get(input.checkout_id) as CheckoutRow | null;
      if (!checkout) throw new NotFoundError(`checkout ${input.checkout_id} not found`);
      if (checkout.project_id !== input.project_id) {
        throw new CrossProjectError(`checkout ${input.checkout_id} belongs to project ${checkout.project_id}, not ${input.project_id}`);
      }
      if (typeof input.workspace_revision !== 'number' || !Number.isInteger(input.workspace_revision)) {
        throw new StoreValidationError('workspace_revision must be an integer');
      }
      if (input.workspace_revision < checkout.workspace_revision) {
        throw new StaleRevisionError(
          `workspace_revision ${input.workspace_revision} is behind current ${checkout.workspace_revision} for checkout ${input.checkout_id}`,
        );
      }
      if (typeof input.dirty_revision !== 'string') throw new StoreValidationError('dirty_revision must be a string');
      this.db
        .prepare(
          `UPDATE checkouts SET branch = ?, head = ?, dirty_revision = ?, workspace_revision = ?, updated_at = ?
           WHERE checkout_id = ?`,
        )
        .run(input.branch ?? null, input.head ?? null, input.dirty_revision, input.workspace_revision, nowIso(), input.checkout_id);
      const updated = this.db.prepare('SELECT * FROM checkouts WHERE checkout_id = ?').get(input.checkout_id) as CheckoutRow;
      return toProjectResolution(project, updated);
    });
    return run.immediate();
  }

  // ---------------------------------------------------------------------
  // Transactions
  // ---------------------------------------------------------------------

  async commitTransaction(input: CommitTransactionInput): Promise<CommitTransactionResult> {
    if (!input || typeof input.idempotency_key !== 'string' || input.idempotency_key.length === 0) {
      throw new StoreValidationError('idempotency_key must be a non-empty string');
    }
    if (!Array.isArray(input.ops)) throw new StoreValidationError('ops must be an array');
    if (!Array.isArray(input.expected_revisions)) throw new StoreValidationError('expected_revisions must be an array');
    const actor = requireNonEmpty(input.actor, 'actor');
    const opsHash = canonicalStringify({ actor, expected_revisions: input.expected_revisions, ops: input.ops });

    const run = this.db.transaction((): CommitTransactionResult => {
      // Idempotent replay: prior result, no reapplication.
      const prior = this.db
        .prepare('SELECT * FROM transactions WHERE idempotency_key = ?')
        .get(input.idempotency_key) as
        | { transaction_id: string; ops_hash: string; result_json: string }
        | null;
      if (prior) {
        if (prior.ops_hash !== opsHash) {
          throw new IdempotencyConflictError(`idempotency_key ${input.idempotency_key} was already used for a different commit`);
        }
        return { ...(JSON.parse(prior.result_json) as CommitTransactionResult), replayed: true };
      }

      // Deterministic lock order: pre-read every referenced claim in sorted
      // claim-id order and validate expected_revisions against the snapshot.
      const lockKeys = new Set<string>();
      for (const er of input.expected_revisions) lockKeys.add(er.memory_id);
      for (const op of input.ops) collectOpClaimIds(op, lockKeys);
      const sortedKeys = [...lockKeys].sort();
      const snapshot = new Map<string, MemoryRow>();
      for (const key of sortedKeys) {
        const row = this.db.prepare('SELECT * FROM memories WHERE memory_id = ?').get(key) as MemoryRow | null;
        if (row) snapshot.set(key, row);
      }
      for (const er of input.expected_revisions) {
        const row = snapshot.get(er.memory_id);
        if (!row) throw new NotFoundError(`expected_revision references unknown claim ${er.memory_id}`);
        if (row.current_revision !== er.revision) {
          throw new StaleRevisionError(
            `claim ${er.memory_id} is at revision ${row.current_revision}, expected ${er.revision}`,
          );
        }
      }

      const transactionId = uuid();
      const committedOpIds: string[] = [];
      input.ops.forEach((op, index) => {
        this.applyOp(op, actor);
        committedOpIds.push(`${transactionId}:op-${index + 1}`);
      });

      const result: CommitTransactionResult = { committed_op_ids: committedOpIds, transaction_id: transactionId };
      this.db
        .prepare(
          `INSERT INTO transactions (transaction_id, idempotency_key, actor, expected_revisions_json, ops_hash, result_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          transactionId,
          input.idempotency_key,
          actor,
          JSON.stringify(input.expected_revisions),
          opsHash,
          JSON.stringify(result),
          nowIso(),
        );
      return result;
    });
    return run.immediate();
  }

  // ---------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------

  async getClaimCurrent(subject: string, predicate: string, scope: ScopeRef): Promise<Claim | null> {
    requireNonEmpty(subject, 'subject');
    requireNonEmpty(predicate, 'predicate');
    validateScope(scope);
    const branch = scope.kind === 'checkout' ? this.requireCheckoutBranch(scope.key as string) : null;
    const visible = visibleScopes(scope, branch);
    // Explicit aliases: memories and memory_versions share subject/
    // predicate/object/scope_kind names, and bun:sqlite collapses duplicate
    // column names in row objects, so `m.*, v.*` would lose one side.
    const scopeClause = visible.map(() => '(v.scope_kind = ? AND v.scope_project_id IS ? AND v.scope_key IS ?)').join(' OR ');
    const rows = this.db
      .prepare(
        `SELECT m.memory_id, m.project_id, m.scope_kind AS m_scope_kind, m.scope_key AS m_scope_key,
                m.subject AS m_subject, m.predicate AS m_predicate, m.object AS m_object,
                m.current_version_id, m.current_revision, m.lifecycle_state, m.trust_tier,
                m.reinforcement_count, m.created_at, m.updated_at,
                v.version_id, v.revision AS v_revision, v.statement,
                v.scope_kind AS v_scope_kind, v.scope_project_id AS v_scope_project_id, v.scope_key AS v_scope_key
         FROM memories m
         JOIN memory_versions v ON v.version_id = m.current_version_id
         WHERE m.subject = ? AND m.predicate = ? AND m.lifecycle_state = 'active'
           AND (${scopeClause})`,
      )
      .all(subject, predicate, ...visible.flatMap((s) => [s.kind, s.project_id, s.key])) as {
        memory_id: string;
        project_id: string | null;
        m_scope_kind: string;
        m_scope_key: string | null;
        m_subject: string;
        m_predicate: string;
        m_object: string;
        current_version_id: string;
        current_revision: number;
        lifecycle_state: string;
        trust_tier: string;
        reinforcement_count: number;
        created_at: string;
        updated_at: string;
        version_id: string;
        v_revision: number;
        statement: string;
        v_scope_kind: string;
        v_scope_project_id: string | null;
        v_scope_key: string | null;
      }[];
    // The OR-of-kinds AND OR-of-projects AND OR-of-keys above is a superset
    // (cross-product), so re-check each candidate against the exact visible
    // scope tuples in JS before precedence selection.
    const candidates: Claim[] = [];
    for (const r of rows) {
      const candidateScope = scopeFromColumns(r.v_scope_kind, r.v_scope_project_id, r.v_scope_key);
      if (!visible.some((s) => s.kind === candidateScope.kind && s.project_id === candidateScope.project_id && s.key === candidateScope.key)) {
        continue;
      }
      candidates.push({
        id: r.memory_id,
        version_id: r.version_id,
        revision: r.v_revision,
        subject: r.m_subject,
        predicate: r.m_predicate,
        object: r.m_object,
        statement: r.statement,
        scope: candidateScope,
        trust_tier: r.trust_tier as Claim['trust_tier'],
        lifecycle: r.lifecycle_state as Claim['lifecycle'],
        created_at: r.created_at,
        updated_at: r.updated_at,
      });
    }
    // Ordering semantics (deterministic, total): scope precedence first
    // (selectMostSpecific), then latest updated_at, then highest revision,
    // then highest claim id (lexicographic DESC) as the FINAL tie-break.
    // Two creates landing in the same millisecond with the same revision
    // otherwise tie on every key and the pick would depend on row order;
    // the id tie-break makes repeated calls on the same DB contents return
    // the same claim, always.
    return selectMostSpecific(candidates, (a, b) => {
      const byUpdated = b.updated_at.localeCompare(a.updated_at);
      if (byUpdated !== 0) return byUpdated;
      const byRevision = b.revision - a.revision;
      if (byRevision !== 0) return byRevision;
      return b.id.localeCompare(a.id);
    });
  }

  async getClaimVersion(id: string): Promise<ClaimVersion | null> {
    const version = this.db.prepare('SELECT * FROM memory_versions WHERE version_id = ?').get(id) as VersionRow | null;
    if (version) return versionToClaimVersion(version);
    const memory = this.db.prepare('SELECT * FROM memories WHERE memory_id = ?').get(id) as MemoryRow | null;
    if (memory?.current_version_id) {
      const current = this.db.prepare('SELECT * FROM memory_versions WHERE version_id = ?').get(memory.current_version_id) as VersionRow | null;
      if (current) return versionToClaimVersion(current);
    }
    return null;
  }

  async listRelated(scope: ScopeRef, query: string | ListRelatedQuery): Promise<Claim[]> {
    validateScope(scope);
    const branch = scope.kind === 'checkout' ? this.requireCheckoutBranch(scope.key as string) : null;
    const seeds = this.seedVersionIds(scope, branch, query);
    if (seeds.length === 0) return [];
    const placeholders = seeds.map(() => '?').join(', ');
    const relRows = this.db
      .prepare(
        `SELECT * FROM relationships WHERE source_version_id IN (${placeholders}) OR target_version_id IN (${placeholders}) ORDER BY created_at ASC`,
      )
      .all(...seeds, ...seeds) as RelationshipRow[];
    const out: Claim[] = [];
    const seen = new Set<string>();
    for (const rel of relRows) {
      const source = this.loadVersion(rel.source_version_id);
      const target = this.loadVersion(rel.target_version_id);
      if (!source || !target) continue;
      if (!isScopeVisible(versionScope(source), scope, branch) || !isScopeVisible(versionScope(target), scope, branch)) continue;
      for (const version of [source, target]) {
        const memory = this.loadMemory(version.memory_id);
        if (!memory || seen.has(memory.memory_id)) continue;
        seen.add(memory.memory_id);
        const current = memory.current_version_id ? this.loadVersion(memory.current_version_id) : null;
        if (current) out.push(claimFromRows(memory, current));
      }
    }
    const limit = typeof query === 'object' && typeof query.limit === 'number' ? query.limit : 50;
    return out.slice(0, limit);
  }

  async traverse(claimIds: string[], hops: number): Promise<TraversalResult> {
    if (!Array.isArray(claimIds)) throw new StoreValidationError('claimIds must be an array');
    if (!Number.isInteger(hops) || hops < 0) throw new StoreValidationError('hops must be a non-negative integer');
    if (claimIds.length === 0 || hops === 0) return { claims: [], relationships: [], hops };
    const startVersions = claimIds.map((id) => this.resolveToVersionId(id));
    const visited = new Set<string>(startVersions);
    const claims: Claim[] = [];
    const seenClaims = new Set<string>();
    const relationships: Relationship[] = [];
    const seenEdges = new Set<string>();
    let frontier = startVersions;
    for (let depth = 0; depth < hops; depth += 1) {
      const next: string[] = [];
      for (const versionId of frontier) {
        const edges = this.db
          .prepare('SELECT * FROM relationships WHERE source_version_id = ? OR target_version_id = ? ORDER BY created_at ASC')
          .all(versionId, versionId) as RelationshipRow[];
        for (const edge of edges) {
          if (!seenEdges.has(edge.relationship_id)) {
            seenEdges.add(edge.relationship_id);
            relationships.push(toRelationship(edge));
          }
          const neighbor = edge.source_version_id === versionId ? edge.target_version_id : edge.source_version_id;
          if (!visited.has(neighbor)) {
            visited.add(neighbor);
            next.push(neighbor);
          }
        }
        // Dependencies traverse too (stored as DEPENDS_ON edges).
        const deps = this.db
          .prepare('SELECT * FROM dependencies WHERE source_version_id = ? OR target_version_id = ? ORDER BY created_at ASC')
          .all(versionId, versionId) as (RelationshipRow & { dependency_id: string; kind: string })[];
        for (const dep of deps) {
          const depId = `dependency:${dep.dependency_id}`;
          if (!seenEdges.has(depId)) {
            seenEdges.add(depId);
            relationships.push({
              id: dep.dependency_id,
              relation: 'DEPENDS_ON',
              source_claim_id: dep.source_claim_id,
              target_claim_id: dep.target_claim_id,
              source_version_id: dep.source_version_id,
              target_version_id: dep.target_version_id,
              scope: scopeFromColumns(dep.scope_kind, dep.scope_project_id, dep.scope_key),
              created_at: dep.created_at,
            });
          }
          const neighbor = dep.source_version_id === versionId ? dep.target_version_id : dep.source_version_id;
          if (!visited.has(neighbor)) {
            visited.add(neighbor);
            next.push(neighbor);
          }
        }
      }
      for (const versionId of next) {
        const version = this.loadVersion(versionId);
        const memory = version ? this.loadMemory(version.memory_id) : null;
        const current = memory?.current_version_id ? this.loadVersion(memory.current_version_id) : null;
        if (memory && current && !seenClaims.has(memory.memory_id)) {
          seenClaims.add(memory.memory_id);
          claims.push(claimFromRows(memory, current));
        }
      }
      frontier = next;
      if (frontier.length === 0) break;
    }
    return { claims, relationships, hops };
  }

  async searchText(query: string, scopeFilter: ScopeRef, limit: number): Promise<SearchHit[]> {
    const q = requireNonEmpty(query, 'query');
    validateScope(scopeFilter);
    if (!Number.isInteger(limit) || limit < 1) throw new StoreValidationError('limit must be a positive integer');
    const branch = scopeFilter.kind === 'checkout' ? this.requireCheckoutBranch(scopeFilter.key as string) : null;
    const visible = visibleScopes(scopeFilter, branch);
    const { clause, params } = scopeSqlParams(visible);

    const hits: SearchHit[] = [];
    const seen = new Set<string>();
    // Exact identifier match, scope-filtered in SQL before any limit.
    const exactRows = this.db
      .prepare(
        `SELECT * FROM memory_versions
         WHERE (version_id = ? OR memory_id = ? OR subject = ? OR predicate = ?) AND (${clause})`,
      )
      .all(q, q, q, q, ...params) as VersionRow[];
    for (const row of exactRows) {
      if (seen.has(row.version_id)) continue;
      seen.add(row.version_id);
      hits.push(toSearchHit(row, 1));
    }
    // FTS5, scope-filtered in SQL before the final slice.
    const tokens = q.split(/[^A-Za-z0-9_-]+/).filter(Boolean);
    if (tokens.length > 0) {
      const matchExpr = tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ');
      const ftsRows = this.db
        .prepare(
          `SELECT version_id, rank FROM memories_fts WHERE memories_fts MATCH ? AND (${clause}) ORDER BY rank`,
        )
        .all(matchExpr, ...params) as { version_id: string; rank: number }[];
      for (const row of ftsRows) {
        if (seen.has(row.version_id)) continue;
        const version = this.loadVersion(row.version_id);
        if (!version || !isScopeVisible(versionScope(version), scopeFilter, branch)) continue;
        seen.add(row.version_id);
        hits.push(toSearchHit(version, row.rank));
      }
    }
    return hits.slice(0, limit);
  }

  // ---------------------------------------------------------------------
  // Dashboard (unit 28, contract #5): read-only operator view. Exact
  // matches on the stored `memories` header — never `visibleScopes`.
  // `q` is an FTS5 `memories_fts` match restricted to current versions
  // and intersected with every other filter; `predicate` is a
  // case-insensitive LIKE substring. Ordering is pinned:
  // `updated_at DESC, memory_id ASC`.
  // ---------------------------------------------------------------------

  async listClaimsPage(
    filters: DashboardClaimFilters = {},
    limit: number,
    offset: number,
    embeddingModel?: string,
  ): Promise<DashboardClaimsPage> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new StoreValidationError('limit must be an integer between 1 and 100');
    }
    if (!Number.isInteger(offset) || offset < 0) {
      throw new StoreValidationError('offset must be a non-negative integer');
    }
    if (filters.scopeKind !== undefined && !SCOPE_KINDS.includes(filters.scopeKind)) {
      throw new StoreValidationError(`invalid scopeKind: ${String(filters.scopeKind)}`);
    }
    if (filters.trust !== undefined && !TRUST_TIERS.includes(filters.trust)) {
      throw new StoreValidationError(`invalid trust: ${String(filters.trust)}`);
    }
    if (filters.lifecycle !== undefined && !LIFECYCLE_STATES.includes(filters.lifecycle)) {
      throw new StoreValidationError(`invalid lifecycle: ${String(filters.lifecycle)}`);
    }
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filters.scopeKind !== undefined) {
      clauses.push('m.scope_kind = ?');
      params.push(filters.scopeKind);
    }
    if (filters.projectId !== undefined) {
      if (typeof filters.projectId !== 'string' || filters.projectId.length === 0) {
        throw new StoreValidationError('projectId must be a non-empty string');
      }
      clauses.push('m.project_id = ?');
      params.push(filters.projectId);
    }
    if (filters.scopeKey !== undefined) {
      if (typeof filters.scopeKey !== 'string' || filters.scopeKey.length === 0) {
        throw new StoreValidationError('scopeKey must be a non-empty string');
      }
      clauses.push('m.scope_key = ?');
      params.push(filters.scopeKey);
    }
    if (filters.trust !== undefined) {
      clauses.push('m.trust_tier = ?');
      params.push(filters.trust);
    }
    if (filters.lifecycle !== undefined) {
      clauses.push('m.lifecycle_state = ?');
      params.push(filters.lifecycle);
    }
    if (filters.predicate !== undefined && filters.predicate.trim().length > 0) {
      const escaped = filters.predicate.toLowerCase().replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
      clauses.push(`LOWER(m.predicate) LIKE ? ESCAPE '\\'`);
      params.push(`%${escaped}%`);
    }
    if (filters.q !== undefined && filters.q.trim().length > 0) {
      const tokens = filters.q.split(/[^A-Za-z0-9_-]+/).filter(Boolean);
      if (tokens.length === 0) return { claims: [], total: 0 };
      const matchExpr = tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ');
      const ftsRows = this.db
        .prepare('SELECT version_id FROM memories_fts WHERE memories_fts MATCH ?')
        .all(matchExpr) as { version_id: string }[];
      if (ftsRows.length === 0) return { claims: [], total: 0 };
      clauses.push(`m.current_version_id IN (${ftsRows.map(() => '?').join(', ')})`);
      params.push(...ftsRows.map((r) => r.version_id));
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const fromJoin = 'FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id';
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS n ${fromJoin}${where}`)
      .get(...params) as { n: number };
    const rows = this.db
      .prepare(
        `SELECT m.memory_id, m.project_id, m.scope_kind, m.scope_key, m.subject, m.predicate, m.object,
                m.current_version_id, m.current_revision, m.lifecycle_state, m.trust_tier,
                m.reinforcement_count, m.created_at, m.updated_at,
                v.statement AS statement, v.object AS v_object
         ${fromJoin}${where}
         ORDER BY m.updated_at DESC, m.memory_id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as (MemoryRow & { statement: string; v_object: string })[];
    const embeddingByVersion = this.dashboardEmbeddingsFor(rows.map((r) => r.current_version_id as string), embeddingModel);
    return {
      claims: rows.map((r) => ({
        claim_id: r.memory_id,
        current_version_id: r.current_version_id as string,
        subject: r.subject,
        predicate: r.predicate,
        value: r.v_object,
        statement: r.statement,
        trust_tier: r.trust_tier as DashboardClaimSummary['trust_tier'],
        lifecycle: r.lifecycle_state as DashboardClaimSummary['lifecycle'],
        scope_kind: r.scope_kind as DashboardClaimSummary['scope_kind'],
        project_id: r.project_id,
        scope_key: r.scope_key,
        updated_at: r.updated_at,
        has_embedding: embeddingByVersion.has(r.current_version_id as string),
        embedding_model: embeddingByVersion.get(r.current_version_id as string) ?? null,
      })),
      total: totalRow.n,
    };
  }

  async getClaimDetail(claimId: string): Promise<DashboardClaimDetail | null> {
    const memory = this.loadMemory(requireNonEmpty(claimId, 'claim_id'));
    if (!memory?.current_version_id) return null;
    const current = this.loadVersion(memory.current_version_id);
    if (!current) return null;
    const versionRows = this.db
      .prepare('SELECT * FROM memory_versions WHERE memory_id = ? ORDER BY revision ASC, version_id ASC')
      .all(memory.memory_id) as VersionRow[];
    const versionIds = versionRows.map((v) => v.version_id);
    const evidenceRows = this.db
      .prepare(
        `SELECT * FROM evidence
         WHERE claim_id = ? OR version_id IN (${versionIds.map(() => '?').join(', ')})
         ORDER BY observed_at ASC, evidence_id ASC`,
      )
      .all(memory.memory_id, ...versionIds) as EvidenceRow[];
    const relationRows = this.db
      .prepare(
        'SELECT * FROM relationships WHERE source_claim_id = ? OR target_claim_id = ? ORDER BY created_at ASC, relationship_id ASC',
      )
      .all(memory.memory_id, memory.memory_id) as RelationshipRow[];
    // Self-claim edges (the `revise` SUPERSEDES version link) are version
    // history, already shown in `versions`; detail relations are to
    // other claims only.
    const relations = relationRows.filter((rel) => rel.source_claim_id !== rel.target_claim_id).flatMap((rel) => {
      const direction: 'out' | 'in' = rel.source_claim_id === memory.memory_id ? 'out' : 'in';
      const otherClaimId = direction === 'out' ? rel.target_claim_id : rel.source_claim_id;
      const otherMemory = this.loadMemory(otherClaimId);
      const otherCurrent = otherMemory?.current_version_id ? this.loadVersion(otherMemory.current_version_id) : null;
      const fallbackVersion = this.loadVersion(direction === 'out' ? rel.target_version_id : rel.source_version_id);
      const other = otherCurrent ?? fallbackVersion;
      if (!other) return [];
      return [{
        relation_id: rel.relationship_id,
        kind: rel.relation,
        direction,
        other_claim_id: otherClaimId,
        other_subject: other.subject,
        other_statement: other.statement,
      }];
    });
    const dependencyRows = this.db
      .prepare(
        'SELECT * FROM file_dependencies WHERE claim_id = ? ORDER BY created_at ASC, path ASC, dependency_kind ASC',
      )
      .all(memory.memory_id) as FileDependencyRow[];
    const eligibilityRows = this.db
      .prepare(
        'SELECT * FROM eligibility WHERE claim_id = ? ORDER BY checked_at ASC, scope_kind ASC, scope_key ASC, checked_revision ASC',
      )
      .all(memory.memory_id) as EligibilityRow[];
    const embeddingByVersion = this.dashboardEmbeddingsFor([current.version_id], undefined);
    return {
      claim: {
        claim_id: memory.memory_id,
        current_version_id: current.version_id,
        subject: memory.subject,
        predicate: memory.predicate,
        value: current.object,
        statement: current.statement,
        trust_tier: memory.trust_tier as DashboardClaimSummary['trust_tier'],
        lifecycle: memory.lifecycle_state as DashboardClaimSummary['lifecycle'],
        scope_kind: memory.scope_kind as DashboardClaimSummary['scope_kind'],
        project_id: memory.project_id,
        scope_key: memory.scope_key,
        updated_at: memory.updated_at,
        has_embedding: embeddingByVersion.has(current.version_id),
        embedding_model: embeddingByVersion.get(current.version_id) ?? null,
        created_at: memory.created_at,
      },
      versions: versionRows.map((v) => ({
        version_id: v.version_id,
        revision: v.revision,
        statement: v.statement,
        value: v.object,
        trust_tier: v.trust_tier as DashboardClaimSummary['trust_tier'],
        lifecycle: v.lifecycle_state as DashboardClaimSummary['lifecycle'],
        recorded_at: v.recorded_at,
        effective_from: v.effective_from,
        effective_to: v.effective_to,
      })),
      evidence: evidenceRows.map((e) => ({
        evidence_id: e.evidence_id,
        kind: e.kind,
        locator: e.locator,
        digest: e.digest,
        actor: e.actor,
        observed_at: e.observed_at,
      })),
      relations,
      dependencies: dependencyRows.map((d) => ({
        path: d.path,
        fingerprint: d.fingerprint,
        dependency_kind: d.dependency_kind,
        symbol: d.symbol,
        config_key: d.config_key,
      })),
      eligibility: eligibilityRows.map((e) => ({
        scope_kind: e.scope_kind as DashboardClaimSummary['scope_kind'],
        scope_key: e.scope_key,
        eligible: e.eligible === 1,
        checked_revision: e.checked_revision,
        // Store stores a free-text reason; no reason-code enum exists.
        reason_code: e.reason,
        checked_at: e.checked_at,
      })),
    };
  }

  async getStats(model?: string | null): Promise<DashboardStats> {
    const byScopeKind = Object.fromEntries(SCOPE_KINDS.map((k) => [k, 0])) as Record<string, number>;
    for (const row of this.db.prepare('SELECT scope_kind, COUNT(*) AS n FROM memories GROUP BY scope_kind').all() as { scope_kind: string; n: number }[]) {
      if (row.scope_kind in byScopeKind) byScopeKind[row.scope_kind] = row.n;
    }
    const byTrust = Object.fromEntries(TRUST_TIERS.map((k) => [k, 0])) as DashboardStats['claims']['by_trust'];
    for (const row of this.db.prepare('SELECT trust_tier, COUNT(*) AS n FROM memories GROUP BY trust_tier').all() as { trust_tier: string; n: number }[]) {
      if (row.trust_tier in byTrust) byTrust[row.trust_tier as TrustTier] = row.n;
    }
    const byLifecycle = Object.fromEntries(LIFECYCLE_STATES.map((k) => [k, 0])) as DashboardStats['claims']['by_lifecycle'];
    for (const row of this.db.prepare('SELECT lifecycle_state, COUNT(*) AS n FROM memories GROUP BY lifecycle_state').all() as { lifecycle_state: string; n: number }[]) {
      if (row.lifecycle_state in byLifecycle) byLifecycle[row.lifecycle_state as LifecycleState] = row.n;
    }
    const totalRow = this.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number };
    const currentRow = this.db.prepare('SELECT COUNT(*) AS n FROM memories WHERE current_version_id IS NOT NULL').get() as { n: number };
    const requestedModel = typeof model === 'string' && model.length > 0 ? model : null;
    const latestModelRow = requestedModel
      ? null
      : (this.db.prepare('SELECT model FROM embeddings ORDER BY created_at DESC, model ASC LIMIT 1').get() as { model: string } | null);
    const resolvedModel = requestedModel ?? latestModelRow?.model ?? null;
    let covered = 0;
    if (resolvedModel) {
      const coveredRow = this.db
        .prepare(
          `SELECT COUNT(DISTINCT m.current_version_id) AS n
           FROM memories m JOIN embeddings e ON e.version_id = m.current_version_id AND e.model = ?
           WHERE m.current_version_id IS NOT NULL`,
        )
        .get(resolvedModel) as { n: number };
      covered = coveredRow.n;
    }
    const staleRow = this.db.prepare(
      `SELECT COUNT(*) AS n FROM (
         SELECT e.version_id, e.eligible,
                ROW_NUMBER() OVER (PARTITION BY e.version_id ORDER BY e.checked_at DESC, e.rowid DESC) AS rn
         FROM eligibility e
         JOIN memories m ON m.current_version_id = e.version_id
       ) WHERE rn = 1 AND eligible = 0`,
    ).get() as { n: number };
    return {
      claims: { total: totalRow.n, by_scope_kind: byScopeKind, by_trust: byTrust, by_lifecycle: byLifecycle },
      projects: await this.listScopes(),
      embeddings: { model: resolvedModel, covered, missing: Math.max(0, currentRow.n - covered) },
      stale: { ineligible_current: staleRow.n },
      // Decision counters are runtime-level, not stored; the route fills this.
      decisions: null,
    };
  }

  async listScopes(): Promise<DashboardProject[]> {
    // rowid = insertion order (created_at ties at ms resolution, as in
    // getPrimaryCheckoutId); registry order is registration order.
    const projectRows = this.db
      .prepare('SELECT * FROM projects ORDER BY rowid ASC')
      .all() as ProjectRow[];
    return projectRows.map((project) => ({
      project_id: project.project_id,
      root: project.root,
      checkouts: (this.db
        .prepare('SELECT * FROM checkouts WHERE project_id = ? ORDER BY rowid ASC')
        .all(project.project_id) as CheckoutRow[]).map((c) => ({
        checkout_id: c.checkout_id,
        root: c.root,
        branch: c.branch,
        head: c.head,
        dirty_revision: c.dirty_revision,
      })),
    }));
  }

  async getCheckout(checkoutId: string): Promise<DashboardCheckoutRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM checkouts WHERE checkout_id = ?')
      .get(requireNonEmpty(checkoutId, 'checkout_id')) as CheckoutRow | null;
    if (!row) return null;
    return {
      checkout_id: row.checkout_id,
      project_id: row.project_id,
      root: row.root,
      branch: row.branch,
      head: row.head,
      dirty_revision: row.dirty_revision,
    };
  }

  /** First embedding (newest `created_at`, then `model` ASC) per version. */
  private dashboardEmbeddingsFor(
    versionIds: readonly string[],
    model?: string,
  ): Map<string, string> {
    const out = new Map<string, string>();
    if (versionIds.length === 0) return out;
    const rows = this.db
      .prepare(
        `SELECT version_id, model FROM embeddings
         WHERE version_id IN (${versionIds.map(() => '?').join(', ')})
           ${model ? 'AND model = ?' : ''}
         ORDER BY created_at DESC, model ASC`,
      )
      .all(...versionIds, ...(model ? [model] : [])) as { version_id: string; model: string }[];
    for (const row of rows) {
      if (!out.has(row.version_id)) out.set(row.version_id, row.model);
    }
    return out;
  }

  // ---------------------------------------------------------------------
  // Embeddings (task 15): int8-quantized BLOBs in the V1 `embeddings`
  // table, dequantized via the V3 `scale` column. Scope filtering happens
  // in SQL on the version's scope tuple before any cosine work; the
  // model filter is also SQL. Only quantized rows with a scale are read.
  // ---------------------------------------------------------------------

  async upsertEmbedding(input: UpsertEmbeddingInput): Promise<void> {
    const versionId = requireNonEmpty(input?.version_id, 'version_id');
    const model = requireNonEmpty(input?.model, 'model');
    if (!Array.isArray(input?.vector) || input.vector.length === 0) {
      throw new StoreValidationError('vector must be a non-empty array');
    }
    if (!Number.isInteger(input.dims) || input.dims <= 0 || input.dims !== input.vector.length) {
      throw new StoreValidationError('dims must equal vector.length');
    }
    if (!input.vector.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new StoreValidationError('vector entries must be finite numbers');
    }
    const run = this.db.transaction(() => {
      const version = this.loadVersion(versionId);
      if (!version) throw new NotFoundError(`version ${versionId} not found`);
      const { quantized, scale } = quantizeVector(input.vector);
      this.db
        .prepare(
          `INSERT INTO embeddings (embedding_id, version_id, model, dim, vector, quantized, scale, scope_kind, scope_project_id, scope_key, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
           ON CONFLICT (version_id, model) DO UPDATE SET
             dim = excluded.dim, vector = excluded.vector, quantized = 1,
             scale = excluded.scale, scope_kind = excluded.scope_kind,
             scope_project_id = excluded.scope_project_id, scope_key = excluded.scope_key,
             created_at = excluded.created_at`,
        )
        .run(
          uuid(), versionId, model, input.dims, Buffer.from(quantized), scale,
          version.scope_kind, version.scope_project_id, version.scope_key, nowIso(),
        );
    });
    run.immediate();
  }

  async searchVectors(query: SearchVectorsQuery): Promise<VectorSearchHit[]> {
    if (!Array.isArray(query?.queryVector) || query.queryVector.length === 0) {
      throw new StoreValidationError('queryVector must be a non-empty array');
    }
    if (!query.queryVector.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new StoreValidationError('queryVector entries must be finite numbers');
    }
    const model = requireNonEmpty(query?.model, 'model');
    if (!Number.isInteger(query.limit) || query.limit < 1) {
      throw new StoreValidationError('limit must be a positive integer');
    }
    const requestScopes = query.scopes && query.scopes.length > 0 ? query.scopes : [query.scope];
    // Dedup visible tuples across request scopes (checkout may expand
    // to its registered branch; a branch/project tier may overlap).
    const visibleByKey = new Map<string, ScopeRef>();
    for (const requestScope of requestScopes) {
      validateScope(requestScope);
      const branch = requestScope.kind === 'checkout'
        ? this.requireCheckoutBranch(requestScope.key as string)
        : null;
      for (const visible of visibleScopes(requestScope, branch)) {
        visibleByKey.set(`${visible.kind}\0${visible.project_id ?? ''}\0${visible.key ?? ''}`, visible);
      }
    }
    const visible = [...visibleByKey.values()];
    // Qualified with `v.` (memory_versions): embeddings and memories also
    // carry scope_* columns, so the unqualified helper clause would be
    // ambiguous in this join.
    const clause = visible.map(() => '(v.scope_kind = ? AND v.scope_project_id IS ? AND v.scope_key IS ?)').join(' OR ');
    const params: (string | null)[] = [];
    for (const s of visible) params.push(s.kind, s.project_id, s.key);
    const currentFilter = query.includeHistorical
      ? ''
      : `AND m.current_version_id = v.version_id AND v.lifecycle_state = 'active' AND m.lifecycle_state = 'active'`;
    const rows = this.db
      .prepare(
        `SELECT e.model AS e_model, e.dim AS e_dim, e.vector AS e_vector, e.scale AS e_scale,
                v.version_id, v.memory_id, v.revision, v.statement,
                v.scope_kind, v.scope_project_id, v.scope_key,
                v.trust_tier, v.lifecycle_state
         FROM embeddings e
         JOIN memory_versions v ON v.version_id = e.version_id
         JOIN memories m ON m.memory_id = v.memory_id
         WHERE e.model = ? AND e.quantized = 1 AND e.scale IS NOT NULL AND e.vector IS NOT NULL
           AND (${clause}) ${currentFilter}`,
      )
      .all(model, ...params) as {
        e_model: string; e_dim: number | null; e_vector: Uint8Array; e_scale: number;
        version_id: string; memory_id: string; revision: number; statement: string;
        scope_kind: string; scope_project_id: string | null; scope_key: string | null;
        trust_tier: string; lifecycle_state: string;
      }[];
    const scored: VectorSearchHit[] = [];
    for (const row of rows) {
      if (!Number.isInteger(row.e_dim) || (row.e_dim as number) <= 0) continue;
      // Dim inconsistency (e.g. same model name remapped behind the
      // proxy) is excluded, not scored 0: a stale row must not become
      // a cited candidate or displace genuine hits.
      if (row.e_dim !== query.queryVector.length) continue;
      if (!row.e_scale || !Number.isFinite(row.e_scale) || row.e_scale <= 0) continue;
      if (row.e_vector.length !== row.e_dim) continue;
      const stored = dequantizeVector(row.e_vector, row.e_scale);
      scored.push({
        claim_id: row.memory_id,
        version_id: row.version_id,
        revision: row.revision,
        statement: row.statement,
        score: cosineSimilarity(query.queryVector, stored),
        model: row.e_model,
        dims: row.e_dim as number,
        scope: scopeFromColumns(row.scope_kind, row.scope_project_id, row.scope_key),
        trust_tier: row.trust_tier as VectorSearchHit['trust_tier'],
        lifecycle: row.lifecycle_state as VectorSearchHit['lifecycle'],
      });
    }
    scored.sort((a, b) => (b.score - a.score) || a.version_id.localeCompare(b.version_id));
    return scored.slice(0, query.limit);
  }

  /**
   * Current, active claim versions with no embedding for `model`
   * (committed claims only — superseded/invalidated/non-current
   * versions are never returned). This is the backfill scan source:
   * it reads already-committed rows, never capture events.
   */
  async listVersionsMissingEmbedding(model: string, limit: number): Promise<MissingEmbeddingVersion[]> {
    const resolvedModel = requireNonEmpty(model, 'model');
    if (!Number.isInteger(limit) || limit < 1) throw new StoreValidationError('limit must be a positive integer');
    const rows = this.db
      .prepare(
        `SELECT m.memory_id AS claim_id, v.version_id, v.revision, v.statement,
                v.scope_kind, v.scope_project_id, v.scope_key
         FROM memories m
         JOIN memory_versions v ON v.version_id = m.current_version_id
         WHERE m.lifecycle_state = 'active' AND v.lifecycle_state = 'active' AND m.current_version_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.version_id = v.version_id AND e.model = ?)
         ORDER BY m.created_at ASC, m.memory_id ASC
         LIMIT ?`,
      )
      .all(resolvedModel, limit) as {
      claim_id: string; version_id: string; revision: number; statement: string;
      scope_kind: string; scope_project_id: string | null; scope_key: string | null;
    }[];
    return rows.map((r) => ({
      claim_id: r.claim_id,
      version_id: r.version_id,
      revision: r.revision,
      statement: r.statement,
      scope: scopeFromColumns(r.scope_kind, r.scope_project_id, r.scope_key),
    }));
  }

  /** Distinct stored dimensions for `model` (empty when none stored yet). */
  async getEmbeddingDimsForModel(model: string): Promise<number[]> {
    const resolvedModel = requireNonEmpty(model, 'model');
    const rows = this.db
      .prepare('SELECT DISTINCT dim FROM embeddings WHERE model = ? AND dim IS NOT NULL ORDER BY dim ASC')
      .all(resolvedModel) as { dim: number }[];
    return rows.map((r) => r.dim);
  }

  // ---------------------------------------------------------------------
  // Eligibility + evidence
  // ---------------------------------------------------------------------

  async setEligibility(input: SetEligibilityInput): Promise<void> {
    validateScope(input.scope);
    const claimId = requireNonEmpty(input.claim_id, 'claim_id');
    const checkedRevision = requireNonEmpty(input.checked_revision, 'checked_revision');
    const run = this.db.transaction(() => {
      const memory = this.loadMemory(claimId);
      if (!memory) throw new NotFoundError(`claim ${claimId} not found`);
      if (input.scope.project_id !== memory.project_id) {
        throw new CrossProjectError(`eligibility scope project ${input.scope.project_id} does not match claim project ${memory.project_id}`);
      }
      const versionId = input.version_id ?? memory.current_version_id;
      if (!versionId) throw new NotFoundError(`claim ${claimId} has no current version`);
      const version = this.loadVersion(versionId);
      if (!version || version.memory_id !== claimId) throw new NotFoundError(`version ${versionId} not found for claim ${claimId}`);
      this.db
        .prepare(
          `INSERT INTO eligibility (eligibility_id, claim_id, version_id, scope_kind, scope_project_id, scope_key, checked_revision, eligible, reason, checked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (version_id, scope_kind, scope_project_id, scope_key, checked_revision)
           DO UPDATE SET eligible = excluded.eligible, reason = excluded.reason, checked_at = excluded.checked_at`,
        )
        .run(
          uuid(),
          claimId,
          versionId,
          input.scope.kind,
          input.scope.project_id,
          input.scope.key,
          checkedRevision,
          input.eligible ? 1 : 0,
          input.reason ?? '',
          input.checked_at ?? nowIso(),
        );
    });
    run.immediate();
  }

  /** Store-only read: fields for one (claim, scope, checked_revision) row. */
  async getEligibility(claimId: string, scope: ScopeRef, checkedRevision: string): Promise<EligibilityRecord | null> {
    validateScope(scope);
    const row = this.db
      .prepare(
        'SELECT * FROM eligibility WHERE claim_id = ? AND scope_kind = ? AND scope_project_id IS ? AND scope_key IS ? AND checked_revision = ?',
      )
      .get(claimId, scope.kind, scope.project_id, scope.key, checkedRevision) as EligibilityRow | null;
    if (!row) return null;
    return {
      claim_id: row.claim_id,
      version_id: row.version_id,
      scope: scopeFromColumns(row.scope_kind, row.scope_project_id, row.scope_key),
      checked_revision: row.checked_revision,
      eligible: row.eligible === 1,
      reason: row.reason,
      checked_at: row.checked_at,
    };
  }

  // ---------------------------------------------------------------------
  // File dependencies (`DependencyStore`, folded into `BrainStore` by T8)
  // ---------------------------------------------------------------------

  /**
   * Persist a claim -> file dependency (V2 `file_dependencies`).
   * Upsert on `(claim_id, path, dependency_kind)`. Real claims must
   * exist and match the supplied project/scope; synthetic `live:<path>`
   * ids (ask dive) are accepted without a `memories` row — `claim_id`
   * is deliberately FK-free in V2 (see schema.ts).
   *
   * Async signature for `BrainStore` parity, but the body is
   * synchronous (single `BEGIN IMMEDIATE` transaction, no awaits), so
   * callers that do not await it (e.g. `LiveDive`) still persist.
   */
  async registerDependency(input: RegisterDependencyInput): Promise<DependencyRecord> {
    const run = this.db.transaction((): DependencyRecord => {
      const claimId = requireNonEmpty(input?.claim_id, 'claim_id');
      const rawPath = requireNonEmpty(input?.path, 'path');
      const relPath = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
      if (!relPath || relPath.split('/').includes('..')) {
        throw new StoreValidationError('path must be a non-empty root-relative path without .. segments');
      }
      const fingerprint = input.fingerprint ?? null;
      if (fingerprint !== null && typeof fingerprint !== 'string') {
        throw new StoreValidationError('fingerprint must be a string or null');
      }
      const symbol = input.symbol ?? null;
      const configKey = input.config_key ?? null;
      if (symbol !== null && (typeof symbol !== 'string' || symbol.length === 0)) {
        throw new StoreValidationError('symbol must be a non-empty string or null');
      }
      if (configKey !== null && (typeof configKey !== 'string' || configKey.length === 0)) {
        throw new StoreValidationError('config_key must be a non-empty string or null');
      }
      const kind: DependencyKind = input.dependency_kind ?? (symbol ? 'symbol' : configKey ? 'config' : 'file');
      if (!DEPENDENCY_KINDS.includes(kind)) throw new StoreValidationError(`invalid dependency_kind: ${kind}`);
      if (kind === 'symbol' && !symbol) throw new StoreValidationError('symbol dependency requires symbol');
      if (kind === 'config' && !configKey) throw new StoreValidationError('config dependency requires config_key');

      const synthetic = claimId.startsWith('live:');
      const explicitProject = input.project_id !== undefined ? input.project_id : undefined;
      if (explicitProject !== undefined && explicitProject !== null && (typeof explicitProject !== 'string' || explicitProject.length === 0)) {
        throw new StoreValidationError('project_id must be a non-empty string or null');
      }
      if (input.checkout_id !== undefined && input.checkout_id !== null && (typeof input.checkout_id !== 'string' || input.checkout_id.length === 0)) {
        throw new StoreValidationError('checkout_id must be a non-empty string or null');
      }
      if (input.scope) validateScope(input.scope);

      let memory: MemoryRow | null = null;
      if (!synthetic) {
        memory = this.loadMemory(claimId);
        if (!memory) throw new NotFoundError(`claim ${claimId} not found`);
        if (input.scope && input.scope.project_id !== memory.project_id) {
          throw new CrossProjectError(`dependency scope project ${input.scope.project_id} does not match claim project ${memory.project_id}`);
        }
        if (explicitProject !== undefined && explicitProject !== memory.project_id) {
          throw new CrossProjectError(`dependency project ${explicitProject} does not match claim project ${memory.project_id}`);
        }
        if (input.version_id) {
          const version = this.loadVersion(input.version_id);
          if (!version || version.memory_id !== claimId) throw new NotFoundError(`version ${input.version_id} not found for claim ${claimId}`);
        }
      } else if (input.version_id) {
        throw new StoreValidationError('synthetic live: dependencies have no version_id');
      }
      if (explicitProject !== undefined && input.scope && explicitProject !== null && input.scope.project_id !== null && explicitProject !== input.scope.project_id) {
        throw new CrossProjectError(`dependency project_id ${explicitProject} does not match scope project ${input.scope.project_id}`);
      }

      const effectiveProjectId = explicitProject ?? input.scope?.project_id ?? (memory ? memory.project_id : null);
      const effectiveCheckoutId = input.checkout_id ?? (input.scope?.kind === 'checkout' ? input.scope.key : null);
      if (effectiveCheckoutId && !effectiveProjectId) {
        throw new StoreValidationError('checkout_id requires a project_id');
      }
      if (input.scope?.kind === 'checkout' && input.checkout_id && input.checkout_id !== input.scope.key) {
        throw new StoreValidationError('checkout_id does not match scope key');
      }
      const scope: ScopeRef = input.scope ?? (effectiveCheckoutId
        ? { kind: 'checkout', project_id: effectiveProjectId, key: effectiveCheckoutId }
        : effectiveProjectId
          ? { kind: 'project', project_id: effectiveProjectId, key: null }
          : { kind: 'global', project_id: null, key: null });
      if (memory && input.scope === undefined && explicitProject === undefined) {
        // No scope given for a real claim: anchor at the claim's project.
        scope.project_id = memory.project_id;
        if (memory.project_id === null) scope.kind = 'global';
      }
      const effectiveVersionId = synthetic
        ? null
        : input.version_id ?? (memory?.current_version_id ?? null);
      const createdAt = input.created_at ?? nowIso();
      const dependencyId = uuid();
      this.db
        .prepare(
          `INSERT INTO file_dependencies (dependency_id, claim_id, version_id, project_id, checkout_id, path, symbol, config_key, fingerprint, dependency_kind, scope_kind, scope_project_id, scope_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (claim_id, path, dependency_kind) DO UPDATE SET
             version_id = excluded.version_id, project_id = excluded.project_id, checkout_id = excluded.checkout_id,
             symbol = excluded.symbol, config_key = excluded.config_key, fingerprint = excluded.fingerprint,
             scope_kind = excluded.scope_kind, scope_project_id = excluded.scope_project_id, scope_key = excluded.scope_key,
             created_at = excluded.created_at`,
        )
        .run(
          dependencyId, claimId, effectiveVersionId, effectiveProjectId, effectiveCheckoutId, relPath,
          symbol, configKey, fingerprint, kind, scope.kind, scope.project_id, scope.key, createdAt,
        );
      const row = this.db
        .prepare('SELECT * FROM file_dependencies WHERE claim_id = ? AND path = ? AND dependency_kind = ?')
        .get(claimId, relPath, kind) as FileDependencyRow;
      return fileDependencyToRecord(row);
    });
    return run.immediate();
  }

  async listDependencies(query: ListDependenciesQuery = {}): Promise<DependencyRecord[]> {
    const clauses: string[] = [];
    const params: (string | null)[] = [];
    if (query.claim_id !== undefined) {
      clauses.push('claim_id = ?');
      params.push(requireNonEmpty(query.claim_id, 'claim_id'));
    }
    if (query.project_id !== undefined) {
      if (query.project_id === null) {
        clauses.push('project_id IS NULL');
      } else {
        clauses.push('(project_id = ? OR project_id IS NULL)');
        params.push(requireNonEmpty(query.project_id, 'project_id'));
      }
    }
    if (query.checkout_id !== undefined) {
      clauses.push('(checkout_id = ? OR checkout_id IS NULL)');
      params.push(requireNonEmpty(query.checkout_id, 'checkout_id'));
    }
    if (query.paths !== undefined) {
      if (!Array.isArray(query.paths) || query.paths.length === 0) throw new StoreValidationError('paths must be a non-empty array');
      const normalized = query.paths.map((p) => requireNonEmpty(String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, ''), 'paths'));
      clauses.push(`path IN (${normalized.map(() => '?').join(', ')})`);
      params.push(...normalized);
    }
    const rows = this.db
      .prepare(`SELECT * FROM file_dependencies${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} ORDER BY created_at ASC, claim_id ASC, path ASC, dependency_kind ASC`)
      .all(...params) as FileDependencyRow[];
    return rows.map(fileDependencyToRecord);
  }

  async recordEvidence(input: EvidenceInput): Promise<EvidenceRecord> {
    const run = this.db.transaction(() => this.recordEvidenceInternal(input, {}));
    return run.immediate();
  }

  /** Test/inspection helper: committed index jobs (committed-only writes). */
  async listIndexJobs(): Promise<IndexJobRecord[]> {
    const rows = this.db
      .prepare('SELECT * FROM index_jobs ORDER BY created_at ASC, job_id ASC')
      .all() as (Record<string, unknown> & { job_id: string; kind: string; claim_id: string | null; version_id: string | null; status: string })[];
    return rows.map((r) => indexJobToRecord(r as never));
  }

  async getIndexJob(jobId: string): Promise<IndexJobRecord | null> {
    const row = this.db.prepare('SELECT * FROM index_jobs WHERE job_id = ?').get(jobId) as Record<string, unknown> | null;
    return row ? indexJobToRecord(row as never) : null;
  }

  async getEmbeddingJobByKey(jobKey: string): Promise<IndexJobRecord | null> {
    const row = this.db.prepare('SELECT * FROM index_jobs WHERE job_key = ?').get(requireNonEmpty(jobKey, 'job_key')) as Record<string, unknown> | null;
    return row ? indexJobToRecord(row as never) : null;
  }

  /**
   * Idempotently enqueue an `embedding` job for `(version_id, model)`.
   * The unique `job_key` makes a second enqueue return the existing
   * row (pending, running, completed or dead) instead of duplicating it.
   */
  async enqueueEmbeddingJob(input: { version_id: string; model: string }): Promise<IndexJobRecord> {
    const versionId = requireNonEmpty(input?.version_id, 'version_id');
    const model = requireNonEmpty(input?.model, 'model');
    const run = this.db.transaction((): IndexJobRecord => {
      const existing = this.db.prepare('SELECT * FROM index_jobs WHERE job_key = ?').get(embeddingJobKey(versionId, model)) as Record<string, unknown> | null;
      if (existing) return indexJobToRecord(existing as never);
      const version = this.loadVersion(versionId);
      if (!version) throw new NotFoundError(`version ${versionId} not found`);
      const ts = nowIso();
      this.db
        .prepare(
          `INSERT INTO index_jobs (job_id, kind, claim_id, version_id, payload_json, status, scope_kind, scope_project_id, scope_key, created_at, job_key, leased_by, lease_expires_at, attempts, updated_at)
           VALUES (?, 'embedding', ?, ?, ?, 'pending', ?, ?, ?, ?, ?, NULL, NULL, 0, NULL)`,
        )
        .run(uuid(), version.memory_id, versionId, JSON.stringify({ model }), version.scope_kind, version.scope_project_id, version.scope_key, ts, embeddingJobKey(versionId, model));
      const created = this.db.prepare('SELECT * FROM index_jobs WHERE job_key = ?').get(embeddingJobKey(versionId, model)) as Record<string, unknown>;
      return indexJobToRecord(created as never);
    });
    return run.immediate();
  }

  /**
   * Lease one claimable `embedding` job (BEGIN IMMEDIATE): the oldest
   * `pending` job, or a `running` job whose lease has expired, becomes
   * `running` with `leased_by = workerId`, `lease_expires_at = now +
   * leaseMs`, and `attempts + 1`. Expired `running` jobs already at
   * `maxAttempts` are swept to `dead` first. Returns null when nothing
   * is claimable (e.g. another worker holds the lease).
   */
  async claimNextEmbeddingJob(
    workerId: string,
    options?: { leaseMs?: number; maxAttempts?: number; now?: Date; excludeJobIds?: readonly string[] },
  ): Promise<IndexJobRecord | null> {
    const worker = requireNonEmpty(workerId, 'workerId');
    const leaseMs = options?.leaseMs ?? EMBEDDING_LEASE_MS;
    if (!Number.isFinite(leaseMs) || leaseMs <= 0) throw new StoreValidationError('leaseMs must be positive');
    const maxAttempts = options?.maxAttempts ?? EMBEDDING_JOB_MAX_ATTEMPTS;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new StoreValidationError('maxAttempts must be a positive integer');
    const excluded = [...new Set(options?.excludeJobIds ?? [])].filter(Boolean);
    const now = options?.now ?? new Date();
    const nowIsoValue = now.toISOString();
    const leaseExpiresAt = new Date(now.getTime() + leaseMs).toISOString();
    const run = this.db.transaction((): IndexJobRecord | null => {
      this.db
        .prepare(
          `UPDATE index_jobs SET status = 'dead', leased_by = NULL, lease_expires_at = NULL, updated_at = ?
           WHERE kind = 'embedding' AND status = 'running' AND lease_expires_at IS NOT NULL
             AND lease_expires_at <= ? AND attempts >= ?`,
        )
        .run(nowIsoValue, nowIsoValue, maxAttempts);
      const excludeClause = excluded.length > 0 ? ` AND job_id NOT IN (${excluded.map(() => '?').join(', ')})` : '';
      const candidate = this.db
        .prepare(
          `SELECT * FROM index_jobs
           WHERE kind = 'embedding' AND attempts < ?${excludeClause}
             AND (status = 'pending' OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))
           ORDER BY created_at ASC, job_id ASC LIMIT 1`,
        )
        .get(maxAttempts, ...excluded, nowIsoValue) as Record<string, unknown> | null;
      if (!candidate) return null;
      const changed = this.db
        .prepare(
          `UPDATE index_jobs SET status = 'running', leased_by = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
           WHERE job_id = ? AND attempts < ?
             AND (status = 'pending' OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))`,
        )
        .run(worker, leaseExpiresAt, nowIsoValue, candidate.job_id as string, maxAttempts, nowIsoValue);
      if (changed.changes !== 1) return null;
      const updated = this.db.prepare('SELECT * FROM index_jobs WHERE job_id = ?').get(candidate.job_id as string) as Record<string, unknown>;
      return indexJobToRecord(updated as never);
    });
    return run.immediate();
  }

  /** Mark a leased job completed, clearing its lease. False when not held by `workerId`. */
  async completeEmbeddingJob(jobId: string, workerId: string): Promise<boolean> {
    const id = requireNonEmpty(jobId, 'job_id');
    const worker = requireNonEmpty(workerId, 'workerId');
    const changed = this.db
      .prepare(
        `UPDATE index_jobs SET status = 'completed', leased_by = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE job_id = ? AND kind = 'embedding' AND status = 'running' AND leased_by = ?`,
      )
      .run(nowIso(), id, worker);
    return changed.changes === 1;
  }

  /**
   * Release a leased job after a failure: back to `pending` (lease
   * cleared) while attempts remain, or `dead` once `attempts >=
   * maxAttempts`. Returns the resulting status, or null when the job
   * is not currently leased by `workerId`.
   */
  async failEmbeddingJob(jobId: string, workerId: string, maxAttempts: number = EMBEDDING_JOB_MAX_ATTEMPTS): Promise<'pending' | 'dead' | null> {
    const id = requireNonEmpty(jobId, 'job_id');
    const worker = requireNonEmpty(workerId, 'workerId');
    const run = this.db.transaction((): 'pending' | 'dead' | null => {
      const row = this.db.prepare('SELECT * FROM index_jobs WHERE job_id = ?').get(id) as Record<string, unknown> | null;
      if (!row || row.kind !== 'embedding' || row.status !== 'running' || row.leased_by !== worker) return null;
      const next: 'pending' | 'dead' = (row.attempts as number) >= maxAttempts ? 'dead' : 'pending';
      this.db
        .prepare(
          `UPDATE index_jobs SET status = ?, leased_by = NULL, lease_expires_at = NULL, updated_at = ?
           WHERE job_id = ? AND status = 'running' AND leased_by = ?`,
        )
        .run(next, nowIso(), id, worker);
      return next;
    });
    return run.immediate();
  }

  // ---------------------------------------------------------------------
  // Op application (inside commitTransaction's transaction only)
  // ---------------------------------------------------------------------

  private applyOp(op: MutationOp, actor: string): void {
    switch (op.kind) {
      case 'create':
        this.applyCreate(op, actor);
        return;
      case 'reinforce':
        this.applyReinforce(op, actor);
        return;
      case 'revise':
        this.applyRevise(op, actor);
        return;
      case 'supersede':
        this.applySupersede(op, actor);
        return;
      case 'invalidate':
        this.applyInvalidate(op, actor);
        return;
      case 'resolve':
        this.applyResolve(op, actor);
        return;
      case 'link':
        this.applyLink(op, actor);
        return;
      case 'archive':
        this.applyArchive(op, actor);
        return;
      default:
        throw new StoreValidationError(`unknown mutation op kind: ${(op as { kind?: string }).kind}`);
    }
  }

  private applyCreate(op: Extract<MutationOp, { kind: 'create' }>, actor: string): void {
    const claim = op.claim;
    validateScope(claim.scope);
    requireNonEmpty(claim.subject, 'subject');
    requireNonEmpty(claim.predicate, 'predicate');
    requireNonEmpty(claim.object, 'object');
    requireNonEmpty(claim.statement, 'statement');
    const trustTier = claim.trust_tier ?? 'tentative';
    const lifecycle = claim.lifecycle ?? 'active';
    if (!TRUST_TIERS.includes(trustTier)) throw new StoreValidationError(`invalid trust_tier: ${trustTier}`);
    if (!LIFECYCLE_STATES.includes(lifecycle)) throw new StoreValidationError(`invalid lifecycle: ${lifecycle}`);
    const claimId = uuid();
    const versionId = uuid();
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO memories (memory_id, project_id, scope_kind, scope_key, subject, predicate, object,
         current_version_id, current_revision, lifecycle_state, trust_tier, reinforcement_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?)`,
      )
      .run(claimId, claim.scope.project_id, claim.scope.kind, claim.scope.key, claim.subject, claim.predicate, claim.object, versionId, lifecycle, trustTier, ts, ts);
    this.insertVersion({
      version_id: versionId,
      memory_id: claimId,
      revision: 1,
      subject: claim.subject,
      predicate: claim.predicate,
      object: claim.object,
      statement: claim.statement,
      scope: claim.scope,
      trust_tier: trustTier,
      lifecycle_state: lifecycle,
      actor,
      recorded_at: ts,
    });
    this.enqueueIndexJob('fts', claimId, versionId, claim.scope, ts);
    this.upsertEligibilityInternal(claimId, versionId, claim.scope, '1', true, 'committed', ts);
    for (const evidence of op.evidence ?? []) {
      this.recordEvidenceInternal(evidence, { claim_id: claimId, version_id: versionId, scope: claim.scope, actor });
    }
  }

  private applyReinforce(op: Extract<MutationOp, { kind: 'reinforce' }>, actor: string): void {
    const memory = this.requireMemory(op.claim_id);
    this.checkOpExpectedRevision(memory, op.expected_revision);
    if (op.claim_version && op.claim_version !== memory.current_version_id) {
      throw new StaleRevisionError(`claim ${memory.memory_id} current version is ${memory.current_version_id}, not ${op.claim_version}`);
    }
    if (memory.lifecycle_state !== 'active') {
      throw new InvalidTransitionError(`cannot reinforce claim ${memory.memory_id} in lifecycle ${memory.lifecycle_state}`);
    }
    const nextTrust = memory.trust_tier === 'tentative' ? 'solid' : 'confirmed';
    this.db
      .prepare('UPDATE memories SET trust_tier = ?, reinforcement_count = reinforcement_count + 1, updated_at = ? WHERE memory_id = ?')
      .run(nextTrust, nowIso(), memory.memory_id);
    const current = this.requireCurrentVersion(memory);
    for (const evidence of op.evidence ?? []) {
      this.recordEvidenceInternal(evidence, { claim_id: memory.memory_id, version_id: current.version_id, scope: versionScope(current), actor });
    }
  }

  private applyRevise(op: Extract<MutationOp, { kind: 'revise' }>, actor: string): void {
    const memory = this.requireMemory(op.claim_id);
    this.checkOpExpectedRevision(memory, op.expected_revision);
    const claim = op.claim;
    requireNonEmpty(claim.subject, 'subject');
    requireNonEmpty(claim.predicate, 'predicate');
    requireNonEmpty(claim.object, 'object');
    requireNonEmpty(claim.statement, 'statement');
    const scope = claim.scope ?? versionScope(this.requireCurrentVersion(memory));
    validateScope(scope);
    if (scope.project_id !== memory.project_id) {
      throw new CrossProjectError(`revise scope project ${scope.project_id} does not match claim project ${memory.project_id}`);
    }
    if (memory.lifecycle_state !== 'active') {
      throw new InvalidTransitionError(`cannot revise claim ${memory.memory_id} in lifecycle ${memory.lifecycle_state}`);
    }
    const oldVersion = this.requireCurrentVersion(memory);
    const newVersionId = uuid();
    const revision = memory.current_revision + 1;
    const trustTier = claim.trust_tier ?? (memory.trust_tier as (typeof TRUST_TIERS)[number]);
    if (!TRUST_TIERS.includes(trustTier)) throw new StoreValidationError(`invalid trust_tier: ${trustTier}`);
    const ts = nowIso();
    this.checkSupersessionCycle(newVersionId, oldVersion.version_id);
    this.insertVersion({
      version_id: newVersionId,
      memory_id: memory.memory_id,
      revision,
      subject: claim.subject,
      predicate: claim.predicate,
      object: claim.object,
      statement: claim.statement,
      scope,
      trust_tier: trustTier,
      lifecycle_state: 'active',
      actor,
      recorded_at: ts,
    });
    this.db
      .prepare('UPDATE memory_versions SET lifecycle_state = ?, superseded_by_version_id = ? WHERE version_id = ?')
      .run('superseded', newVersionId, oldVersion.version_id);
    this.db
      .prepare(
        `UPDATE memories SET subject = ?, predicate = ?, object = ?, scope_kind = ?, scope_key = ?,
         current_version_id = ?, current_revision = ?, lifecycle_state = 'active', trust_tier = ?, updated_at = ?
         WHERE memory_id = ?`,
      )
      .run(claim.subject, claim.predicate, claim.object, scope.kind, scope.key, newVersionId, revision, trustTier, ts, memory.memory_id);
    this.insertRelationship('SUPERSEDES', memory.memory_id, memory.memory_id, newVersionId, oldVersion.version_id, scope, actor, ts);
    this.enqueueIndexJob('fts', memory.memory_id, newVersionId, scope, ts);
    this.upsertEligibilityInternal(memory.memory_id, newVersionId, scope, String(revision), true, 'committed', ts);
    for (const evidence of op.evidence ?? []) {
      this.recordEvidenceInternal(evidence, { claim_id: memory.memory_id, version_id: newVersionId, scope, actor });
    }
  }

  private applySupersede(op: Extract<MutationOp, { kind: 'supersede' }>, actor: string): void {
    const oldMemory = this.requireMemory(op.claim_id);
    this.checkOpExpectedRevision(oldMemory, op.expected_revision);
    const newMemory = this.requireMemory(op.superseded_by_claim_id);
    if (newMemory.memory_id === oldMemory.memory_id) {
      throw new StoreValidationError('a claim cannot supersede itself');
    }
    this.assertSameProjectOrGlobal(oldMemory, newMemory, 'supersede');
    if (oldMemory.lifecycle_state !== 'active') {
      throw new InvalidTransitionError(`cannot supersede claim ${oldMemory.memory_id} in lifecycle ${oldMemory.lifecycle_state}`);
    }
    if (newMemory.lifecycle_state !== 'active') {
      throw new InvalidTransitionError(`superseding claim ${newMemory.memory_id} is not active`);
    }
    const oldVersion = this.requireCurrentVersion(oldMemory);
    const newVersion = this.requireCurrentVersion(newMemory);
    this.checkSupersessionCycle(newVersion.version_id, oldVersion.version_id);
    const ts = nowIso();
    this.insertRelationship('SUPERSEDES', newMemory.memory_id, oldMemory.memory_id, newVersion.version_id, oldVersion.version_id, versionScope(newVersion), actor, ts);
    this.db
      .prepare('UPDATE memory_versions SET lifecycle_state = ?, superseded_by_version_id = ? WHERE version_id = ?')
      .run('superseded', newVersion.version_id, oldVersion.version_id);
    this.db.prepare('UPDATE memories SET lifecycle_state = ?, updated_at = ? WHERE memory_id = ?').run('superseded', ts, oldMemory.memory_id);
    for (const evidence of op.evidence ?? []) {
      this.recordEvidenceInternal(evidence, { claim_id: newMemory.memory_id, version_id: newVersion.version_id, scope: versionScope(newVersion), actor });
    }
  }

  private applyInvalidate(op: Extract<MutationOp, { kind: 'invalidate' }>, actor: string): void {
    const memory = this.requireMemory(op.claim_id);
    this.checkOpExpectedRevision(memory, op.expected_revision);
    if (memory.lifecycle_state !== 'active') {
      throw new InvalidTransitionError(`cannot invalidate claim ${memory.memory_id} in lifecycle ${memory.lifecycle_state}`);
    }
    const current = this.requireCurrentVersion(memory);
    this.db.prepare('UPDATE memory_versions SET lifecycle_state = ? WHERE version_id = ?').run('invalidated', current.version_id);
    this.db.prepare('UPDATE memories SET lifecycle_state = ?, updated_at = ? WHERE memory_id = ?').run('invalidated', nowIso(), memory.memory_id);
    for (const evidence of op.evidence ?? []) {
      this.recordEvidenceInternal(evidence, { claim_id: memory.memory_id, version_id: current.version_id, scope: versionScope(current), actor });
    }
  }

  private applyResolve(op: Extract<MutationOp, { kind: 'resolve' }>, actor: string): void {
    const memory = this.requireMemory(op.claim_id);
    this.checkOpExpectedRevision(memory, op.expected_revision);
    if (memory.lifecycle_state !== 'active') {
      throw new InvalidTransitionError(`cannot resolve claim ${memory.memory_id} in lifecycle ${memory.lifecycle_state}`);
    }
    const current = this.requireCurrentVersion(memory);
    this.db.prepare('UPDATE memory_versions SET lifecycle_state = ? WHERE version_id = ?').run('resolved', current.version_id);
    this.db.prepare('UPDATE memories SET lifecycle_state = ?, updated_at = ? WHERE memory_id = ?').run('resolved', nowIso(), memory.memory_id);
    for (const evidence of op.evidence ?? []) {
      this.recordEvidenceInternal(evidence, { claim_id: memory.memory_id, version_id: current.version_id, scope: versionScope(current), actor });
    }
  }

  private applyArchive(op: Extract<MutationOp, { kind: 'archive' }>, actor: string): void {
    const memory = this.requireMemory(op.claim_id);
    this.checkOpExpectedRevision(memory, op.expected_revision);
    if (memory.lifecycle_state === 'archived') {
      throw new InvalidTransitionError(`claim ${memory.memory_id} is already archived`);
    }
    const current = this.requireCurrentVersion(memory);
    this.db.prepare('UPDATE memory_versions SET lifecycle_state = ? WHERE version_id = ?').run('archived', current.version_id);
    this.db.prepare('UPDATE memories SET lifecycle_state = ?, updated_at = ? WHERE memory_id = ?').run('archived', nowIso(), memory.memory_id);
  }

  private applyLink(op: Extract<MutationOp, { kind: 'link' }>, actor: string): void {
    const source = this.requireMemory(op.source_claim_id);
    const target = this.requireMemory(op.target_claim_id);
    this.assertSameProjectOrGlobal(source, target, 'link');
    if (!RELATION_KINDS.includes(op.relation)) throw new StoreValidationError(`invalid relation: ${op.relation}`);
    const sourceVersion = this.resolveLinkedVersion(source, op.source_version_id, 'source');
    const targetVersion = this.resolveLinkedVersion(target, op.target_version_id, 'target');
    if (sourceVersion.version_id === targetVersion.version_id) {
      throw new StoreValidationError('a version cannot be linked to itself');
    }
    const duplicate = this.db
      .prepare('SELECT relationship_id FROM relationships WHERE relation = ? AND source_version_id = ? AND target_version_id = ?')
      .get(op.relation, sourceVersion.version_id, targetVersion.version_id);
    if (duplicate) throw new DuplicateError(`relationship ${op.relation} ${sourceVersion.version_id} -> ${targetVersion.version_id} already exists`);
    if (op.relation === 'SUPERSEDES') {
      this.checkSupersessionCycle(sourceVersion.version_id, targetVersion.version_id);
    }
    if (op.relation === 'DEPENDS_ON') {
      if (this.hasDependsPath(targetVersion.version_id, sourceVersion.version_id)) {
        throw new DependencyCycleError(`DEPENDS_ON ${sourceVersion.version_id} -> ${targetVersion.version_id} would create a cycle`);
      }
    }
    const scope = versionScope(sourceVersion);
    this.insertRelationship(op.relation, source.memory_id, target.memory_id, sourceVersion.version_id, targetVersion.version_id, scope, actor, nowIso());
    if (op.relation === 'DEPENDS_ON') {
      this.db
        .prepare(
          `INSERT INTO dependencies (dependency_id, kind, source_claim_id, target_claim_id, source_version_id, target_version_id,
           scope_kind, scope_project_id, scope_key, actor, created_at)
           VALUES (?, 'DEPENDS_ON', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(uuid(), source.memory_id, target.memory_id, sourceVersion.version_id, targetVersion.version_id, scope.kind, scope.project_id, scope.key, actor, nowIso());
    }
    for (const evidence of op.evidence ?? []) {
      this.recordEvidenceInternal(evidence, { claim_id: source.memory_id, version_id: sourceVersion.version_id, scope, actor });
    }
  }

  // ---------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------

  private ensureCheckout(project: ProjectRow, root: string, ts: string): ProjectResolution {
    let checkout = this.db
      .prepare('SELECT * FROM checkouts WHERE project_id = ? AND root = ?')
      .get(project.project_id, root) as CheckoutRow | null;
    if (!checkout) {
      checkout = {
        checkout_id: uuid(),
        project_id: project.project_id,
        root,
        git_common_dir: project.git_common_dir,
        branch: null,
        head: null,
        dirty_revision: '',
        workspace_revision: 0,
        created_at: ts,
        updated_at: ts,
      };
      this.db
        .prepare(
          `INSERT INTO checkouts (checkout_id, project_id, root, git_common_dir, branch, head, dirty_revision, workspace_revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, NULL, '', 0, ?, ?)`,
        )
        .run(checkout.checkout_id, checkout.project_id, root, checkout.git_common_dir, ts, ts);
    }
    return toProjectResolution(project, checkout);
  }

  private requireCheckoutBranch(checkoutId: string): string | null {
    const checkout = this.db.prepare('SELECT * FROM checkouts WHERE checkout_id = ?').get(checkoutId) as CheckoutRow | null;
    if (!checkout) throw new NotFoundError(`checkout ${checkoutId} not found`);
    return checkout.branch;
  }

  private loadMemory(claimId: string): MemoryRow | null {
    return this.db.prepare('SELECT * FROM memories WHERE memory_id = ?').get(claimId) as MemoryRow | null;
  }

  private requireMemory(claimId: string): MemoryRow {
    const memory = this.loadMemory(claimId);
    if (!memory) throw new NotFoundError(`claim ${claimId} not found`);
    return memory;
  }

  private loadVersion(versionId: string): VersionRow | null {
    return this.db.prepare('SELECT * FROM memory_versions WHERE version_id = ?').get(versionId) as VersionRow | null;
  }

  private requireCurrentVersion(memory: MemoryRow): VersionRow {
    if (!memory.current_version_id) throw new NotFoundError(`claim ${memory.memory_id} has no current version`);
    const version = this.loadVersion(memory.current_version_id);
    if (!version) throw new NotFoundError(`current version ${memory.current_version_id} not found for claim ${memory.memory_id}`);
    return version;
  }

  private resolveToVersionId(id: string): string {
    const version = this.loadVersion(id);
    if (version) return version.version_id;
    const memory = this.loadMemory(id);
    if (memory?.current_version_id) return memory.current_version_id;
    throw new NotFoundError(`claim or version ${id} not found`);
  }

  private checkOpExpectedRevision(memory: MemoryRow, expected?: number): void {
    if (expected !== undefined && expected !== memory.current_revision) {
      throw new StaleRevisionError(`claim ${memory.memory_id} is at revision ${memory.current_revision}, expected ${expected}`);
    }
  }

  private assertSameProjectOrGlobal(a: MemoryRow, b: MemoryRow, opName: string): void {
    if (a.project_id !== null && b.project_id !== null && a.project_id !== b.project_id) {
      throw new CrossProjectError(`${opName} references claims from different projects: ${a.project_id} and ${b.project_id}`);
    }
  }

  private resolveLinkedVersion(memory: MemoryRow, versionId: string | undefined, label: string): VersionRow {
    if (!versionId) return this.requireCurrentVersion(memory);
    const version = this.loadVersion(versionId);
    if (!version) throw new NotFoundError(`${label} version ${versionId} not found`);
    if (version.memory_id !== memory.memory_id) {
      throw new StoreValidationError(`${label} version ${versionId} does not belong to claim ${memory.memory_id}`);
    }
    return version;
  }

  private insertVersion(v: {
    version_id: string;
    memory_id: string;
    revision: number;
    subject: string;
    predicate: string;
    object: string;
    statement: string;
    scope: ScopeRef;
    trust_tier: (typeof TRUST_TIERS)[number];
    lifecycle_state: (typeof LIFECYCLE_STATES)[number];
    actor: string;
    recorded_at: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO memory_versions (version_id, memory_id, revision, subject, predicate, object, statement,
         scope_kind, scope_project_id, scope_key, trust_tier, lifecycle_state, recorded_at, actor)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        v.version_id, v.memory_id, v.revision, v.subject, v.predicate, v.object, v.statement,
        v.scope.kind, v.scope.project_id, v.scope.key, v.trust_tier, v.lifecycle_state, v.recorded_at, v.actor,
      );
    this.db
      .prepare(
        `INSERT INTO memories_fts (version_id, claim_id, scope_kind, scope_project_id, scope_key, subject, predicate, object, statement, search_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(v.version_id, v.memory_id, v.scope.kind, v.scope.project_id, v.scope.key, v.subject, v.predicate, v.object, v.statement, `${v.subject} ${v.predicate} ${v.object} ${v.statement}`);
  }

  private insertRelationship(
    relation: (typeof RELATION_KINDS)[number],
    sourceClaimId: string,
    targetClaimId: string,
    sourceVersionId: string,
    targetVersionId: string,
    scope: ScopeRef,
    actor: string,
    ts: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO relationships (relationship_id, relation, source_claim_id, target_claim_id, source_version_id, target_version_id,
         scope_kind, scope_project_id, scope_key, actor, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(uuid(), relation, sourceClaimId, targetClaimId, sourceVersionId, targetVersionId, scope.kind, scope.project_id, scope.key, actor, ts);
  }

  private enqueueIndexJob(kind: string, claimId: string, versionId: string, scope: ScopeRef, ts: string): void {
    this.db
      .prepare(
        `INSERT INTO index_jobs (job_id, kind, claim_id, version_id, payload_json, status, scope_kind, scope_project_id, scope_key, created_at)
         VALUES (?, ?, ?, ?, '{}', 'pending', ?, ?, ?, ?)`,
      )
      .run(uuid(), kind, claimId, versionId, scope.kind, scope.project_id, scope.key, ts);
  }

  private upsertEligibilityInternal(
    claimId: string,
    versionId: string,
    scope: ScopeRef,
    checkedRevision: string,
    eligible: boolean,
    reason: string,
    checkedAt: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO eligibility (eligibility_id, claim_id, version_id, scope_kind, scope_project_id, scope_key, checked_revision, eligible, reason, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (version_id, scope_kind, scope_project_id, scope_key, checked_revision)
         DO UPDATE SET eligible = excluded.eligible, reason = excluded.reason, checked_at = excluded.checked_at`,
      )
      .run(uuid(), claimId, versionId, scope.kind, scope.project_id, scope.key, checkedRevision, eligible ? 1 : 0, reason, checkedAt);
  }

  private hasPath(fromVersionId: string, toVersionId: string, relation: 'SUPERSEDES' | 'DEPENDS_ON'): boolean {
    const visited = new Set<string>();
    const stack = [fromVersionId];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      if (current === toVersionId) return true;
      if (visited.has(current)) continue;
      visited.add(current);
      const rows = this.db
        .prepare('SELECT target_version_id FROM relationships WHERE relation = ? AND source_version_id = ?')
        .all(relation, current) as { target_version_id: string }[];
      for (const row of rows) stack.push(row.target_version_id);
    }
    return false;
  }

  private checkSupersessionCycle(newVersionId: string, oldVersionId: string): void {
    if (newVersionId === oldVersionId) throw new SupersessionCycleError('a version cannot supersede itself');
    // Adding new -> old closes a cycle iff old already (transitively) supersedes new.
    if (this.hasPath(oldVersionId, newVersionId, 'SUPERSEDES')) {
      throw new SupersessionCycleError(`supersession ${newVersionId} -> ${oldVersionId} would create a cycle`);
    }
  }

  private hasDependsPath(fromVersionId: string, toVersionId: string): boolean {
    return this.hasPath(fromVersionId, toVersionId, 'DEPENDS_ON');
  }

  private recordEvidenceInternal(
    input: EvidenceInput,
    defaults: { claim_id?: string; version_id?: string; scope?: ScopeRef; actor?: string },
  ): EvidenceRecord {
    if (!input || !EVIDENCE_KINDS.includes(input.kind)) {
      throw new StoreValidationError(`invalid evidence kind: ${(input as EvidenceInput)?.kind}`);
    }
    const locator = requireNonEmpty(input.locator, 'locator');
    const versionId = input.version_id ?? defaults.version_id ?? null;
    let claimId = input.claim_id ?? defaults.claim_id ?? null;
    let version: VersionRow | null = null;
    if (versionId) {
      version = this.loadVersion(versionId);
      if (!version) throw new NotFoundError(`evidence version ${versionId} not found`);
      if (claimId && version.memory_id !== claimId) {
        throw new StoreValidationError(`evidence version ${versionId} does not belong to claim ${claimId}`);
      }
      claimId = version.memory_id;
    }
    const scope = input.scope ?? defaults.scope ?? (version ? versionScope(version) : { kind: 'global', project_id: null, key: null });
    validateScope(scope);
    if (claimId) {
      const memory = this.loadMemory(claimId);
      if (!memory) throw new NotFoundError(`evidence claim ${claimId} not found`);
      if (scope.project_id !== null && memory.project_id !== null && scope.project_id !== memory.project_id) {
        throw new CrossProjectError(`evidence scope project ${scope.project_id} does not match claim project ${memory.project_id}`);
      }
    }
    const evidenceId = uuid();
    const observedAt = input.observed_at ?? nowIso();
    this.db
      .prepare(
        `INSERT INTO evidence (evidence_id, kind, locator, revision, digest, claim_id, version_id,
         scope_kind, scope_project_id, scope_key, actor, observed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(evidenceId, input.kind, locator, input.revision ?? null, input.digest ?? null, claimId, versionId, scope.kind, scope.project_id, scope.key, defaults.actor ?? null, observedAt);
    if (versionId) {
      this.db
        .prepare('INSERT OR IGNORE INTO version_evidence (version_id, evidence_id, role, created_at) VALUES (?, ?, ?, ?)')
        .run(versionId, evidenceId, 'support', nowIso());
    }
    return {
      id: evidenceId,
      kind: input.kind,
      locator,
      revision: input.revision,
      digest: input.digest,
      claim_id: claimId,
      version_id: versionId,
      scope,
      observed_at: observedAt,
    };
  }

  private seedVersionIds(scope: ScopeRef, branch: string | null, query: string | ListRelatedQuery): string[] {
    const visible = visibleScopes(scope, branch);
    const { clause, params } = scopeSqlParams(visible);
    const bySubjectPredicate = (subject: string, predicate?: string): string[] => {
      const rows = (predicate
        ? this.db.prepare(`SELECT version_id FROM memory_versions WHERE subject = ? AND predicate = ? AND (${clause})`).all(subject, predicate, ...params)
        : this.db.prepare(`SELECT version_id FROM memory_versions WHERE subject = ? AND (${clause})`).all(subject, ...params)) as { version_id: string }[];
      return rows.map((r) => r.version_id);
    };
    const byText = (text: string): string[] => {
      const like = `%${text}%`;
      const rows = this.db
        .prepare(`SELECT version_id FROM memory_versions WHERE (subject LIKE ? OR predicate LIKE ? OR object LIKE ? OR statement LIKE ?) AND (${clause}) LIMIT 50`)
        .all(like, like, like, like, ...params) as { version_id: string }[];
      return rows.map((r) => r.version_id);
    };
    if (typeof query === 'string') {
      // ListRelatedQuery has no version_id field; a bare version id is
      // accepted in the string overload, then subject, then free text.
      if (this.loadVersion(query)) return [query];
      const subjectSeeds = bySubjectPredicate(query);
      return subjectSeeds.length > 0 ? subjectSeeds : byText(query);
    }
    if (query.claim_id) {
      const rows = this.db.prepare('SELECT version_id FROM memory_versions WHERE memory_id = ?').all(query.claim_id) as { version_id: string }[];
      return rows.map((r) => r.version_id);
    }
    if (query.subject) return bySubjectPredicate(query.subject, query.predicate);
    if (query.query) return byText(query.query);
    return [];
  }
}

function fileDependencyToRecord(row: FileDependencyRow): DependencyRecord {
  return {
    id: row.dependency_id,
    claim_id: row.claim_id,
    version_id: row.version_id,
    path: row.path,
    fingerprint: row.fingerprint,
    scope: scopeFromColumns(row.scope_kind, row.scope_project_id, row.scope_key),
    project_id: row.project_id,
    checkout_id: row.checkout_id,
    dependency_kind: row.dependency_kind as DependencyKind,
    symbol: row.symbol,
    config_key: row.config_key,
    created_at: row.created_at,
  };
}

function versionScope(version: VersionRow): ScopeRef {
  return scopeFromColumns(version.scope_kind, version.scope_project_id, version.scope_key);
}

function toRelationship(row: RelationshipRow): Relationship {
  return {
    id: row.relationship_id,
    relation: row.relation as Relationship['relation'],
    source_claim_id: row.source_claim_id,
    target_claim_id: row.target_claim_id,
    source_version_id: row.source_version_id,
    target_version_id: row.target_version_id,
    scope: scopeFromColumns(row.scope_kind, row.scope_project_id, row.scope_key),
    created_at: row.created_at,
  };
}

function toSearchHit(version: VersionRow, score: number): SearchHit {
  return {
    claim_id: version.memory_id,
    version_id: version.version_id,
    revision: version.revision,
    statement: version.statement,
    scope: versionScope(version),
    trust_tier: version.trust_tier as SearchHit['trust_tier'],
    lifecycle: version.lifecycle_state as SearchHit['lifecycle'],
    score,
  };
}

/** int8 quantization: scale = maxAbs/127 (1 for the all-zero vector). */
function quantizeVector(vector: readonly number[]): { quantized: Uint8Array; scale: number } {
  const maxAbs = Math.max(...vector.map((v) => Math.abs(v)));
  const scale = maxAbs > 0 ? maxAbs / 127 : 1;
  const quantized = new Uint8Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) {
    quantized[i] = Math.max(-127, Math.min(127, Math.round(vector[i]! / scale))) & 0xff;
  }
  return { quantized, scale };
}

function dequantizeVector(quantized: Uint8Array, scale: number): number[] {
  return [...quantized].map((byte) => {
    const signed = byte >= 128 ? byte - 256 : byte;
    return signed * scale;
  });
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function toProjectResolution(project: ProjectRow, checkout: CheckoutRow): ProjectResolution {
  return {
    project_id: project.project_id,
    checkout_id: checkout.checkout_id,
    root: checkout.root,
    git_common_dir: project.git_common_dir,
    branch: checkout.branch,
    head: checkout.head,
    dirty_revision: checkout.dirty_revision,
  };
}

function collectOpClaimIds(op: MutationOp, into: Set<string>): void {
  switch (op.kind) {
    case 'create':
      return;
    case 'reinforce':
    case 'revise':
    case 'invalidate':
    case 'resolve':
    case 'archive':
      into.add(op.claim_id);
      return;
    case 'supersede':
      into.add(op.claim_id);
      into.add(op.superseded_by_claim_id);
      return;
    case 'link':
      into.add(op.source_claim_id);
      into.add(op.target_claim_id);
      return;
  }
}

export function openSqliteBrainStore(dbPath: string): SqliteBrainStore {
  return new SqliteBrainStore(dbPath);
}

export { BRAIN_SQLITE_BUSY_TIMEOUT_MS };
export { SchemaNewerThanBinaryError, InvalidScopeError };
