import { Database } from 'bun:sqlite';
import {
  EVIDENCE_KINDS,
  LIFECYCLE_STATES,
  RELATION_KINDS,
  TRUST_TIERS,
} from '../contracts.js';
import type {
  BrainStore,
  Claim,
  ClaimVersion,
  CommitTransactionInput,
  CommitTransactionResult,
  EligibilityRecord,
  EvidenceInput,
  EvidenceRecord,
  ListRelatedQuery,
  MutationOp,
  ProjectResolution,
  RegisterProjectInput,
  Relationship,
  ResolveCheckoutInput,
  ScopeRef,
  SetEligibilityInput,
  SearchHit,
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

export class SqliteBrainStore implements BrainStore {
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

  async recordEvidence(input: EvidenceInput): Promise<EvidenceRecord> {
    const run = this.db.transaction(() => this.recordEvidenceInternal(input, {}));
    return run.immediate();
  }

  /** Test/inspection helper: committed index jobs (committed-only writes). */
  async listIndexJobs(): Promise<{ job_id: string; kind: string; claim_id: string | null; version_id: string | null; status: string }[]> {
    return this.db
      .prepare('SELECT job_id, kind, claim_id, version_id, status FROM index_jobs ORDER BY created_at ASC, job_id ASC')
      .all() as { job_id: string; kind: string; claim_id: string | null; version_id: string | null; status: string }[];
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
