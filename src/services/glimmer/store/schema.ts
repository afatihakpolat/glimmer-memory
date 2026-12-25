import type { Database } from 'bun:sqlite';
import { SchemaNewerThanBinaryError } from './errors.js';

/**
 * Versioned, transactional migrations for the Glimmer brain store.
 *
 * Each migration runs in its own BEGIN IMMEDIATE transaction together with
 * its `schema_versions` row, so a crash mid-migration leaves the previous
 * version intact. A database stamped newer than this binary's chain is
 * refused before any DDL (mirrors src/services/sqlite/connection.ts).
 *
 * Scope columns (scope_kind / scope_project_id / scope_key) are present on
 * every claim-bearing table, CHECK-constrained against the ScopeRef rules
 * in contracts.ts. `memory_versions` content is immutable: triggers reject
 * UPDATEs of every column except `lifecycle_state` and
 * `superseded_by_version_id`, and reject DELETEs outright.
 */

export const LATEST_BRAIN_SCHEMA_VERSION = 4;

export interface BrainMigration {
  version: number;
  name: string;
  statements: string[];
}

const SCOPE_CHECK = `
  CHECK (
    (scope_kind = 'global' AND scope_project_id IS NULL AND scope_key IS NULL)
    OR (scope_kind = 'project' AND scope_project_id IS NOT NULL AND scope_key IS NULL)
    OR (scope_kind IN ('branch', 'checkout', 'task') AND scope_project_id IS NOT NULL AND scope_key IS NOT NULL)
  )
`;

export const MIGRATION_V1: BrainMigration = {
  version: 1,
  name: 'initial_brain_schema',
  statements: [
    `CREATE TABLE IF NOT EXISTS schema_versions (
       id INTEGER PRIMARY KEY,
       version INTEGER UNIQUE NOT NULL,
       applied_at TEXT NOT NULL
     )`,
    `CREATE TABLE IF NOT EXISTS projects (
       project_id TEXT PRIMARY KEY,
       git_common_dir TEXT,
       root TEXT NOT NULL,
       name TEXT,
       identity_kind TEXT NOT NULL CHECK (identity_kind IN ('git_common_dir', 'enrolled')),
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL,
       UNIQUE (git_common_dir)
     )`,
    `CREATE INDEX IF NOT EXISTS idx_projects_root ON projects (root)`,
    `CREATE TABLE IF NOT EXISTS checkouts (
       checkout_id TEXT PRIMARY KEY,
       project_id TEXT NOT NULL REFERENCES projects (project_id) ON DELETE RESTRICT,
       root TEXT NOT NULL,
       git_common_dir TEXT,
       branch TEXT,
       head TEXT,
       dirty_revision TEXT NOT NULL DEFAULT '',
       workspace_revision INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL,
       UNIQUE (project_id, root)
     )`,
    `CREATE INDEX IF NOT EXISTS idx_checkouts_project ON checkouts (project_id)`,
    `CREATE TABLE IF NOT EXISTS memories (
       memory_id TEXT PRIMARY KEY,
       project_id TEXT REFERENCES projects (project_id) ON DELETE RESTRICT,
       scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_key TEXT,
       subject TEXT NOT NULL,
       predicate TEXT NOT NULL,
       object TEXT NOT NULL,
       current_version_id TEXT,
       current_revision INTEGER NOT NULL DEFAULT 0,
       lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('active', 'superseded', 'invalidated', 'rejected', 'resolved', 'archived')),
       trust_tier TEXT NOT NULL CHECK (trust_tier IN ('tentative', 'solid', 'confirmed')),
       reinforcement_count INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL,
       CHECK (
         (scope_kind = 'global' AND project_id IS NULL AND scope_key IS NULL)
         OR (scope_kind = 'project' AND project_id IS NOT NULL AND scope_key IS NULL)
         OR (scope_kind IN ('branch', 'checkout', 'task') AND project_id IS NOT NULL AND scope_key IS NOT NULL)
       )
     )`,
    `CREATE INDEX IF NOT EXISTS idx_memories_subject_predicate ON memories (subject, predicate, scope_kind, project_id, scope_key)`,
    `CREATE TABLE IF NOT EXISTS memory_versions (
       version_id TEXT PRIMARY KEY,
       memory_id TEXT NOT NULL REFERENCES memories (memory_id) ON DELETE RESTRICT,
       revision INTEGER NOT NULL,
       subject TEXT NOT NULL,
       predicate TEXT NOT NULL,
       object TEXT NOT NULL,
       statement TEXT NOT NULL,
       scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_project_id TEXT,
       scope_key TEXT,
       trust_tier TEXT NOT NULL CHECK (trust_tier IN ('tentative', 'solid', 'confirmed')),
       lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('active', 'superseded', 'invalidated', 'rejected', 'resolved', 'archived')),
       superseded_by_version_id TEXT,
       effective_from TEXT,
       effective_to TEXT,
       recorded_at TEXT NOT NULL,
       actor TEXT NOT NULL,
       UNIQUE (memory_id, revision),
       ${SCOPE_CHECK}
     )`,
    `CREATE INDEX IF NOT EXISTS idx_memory_versions_memory ON memory_versions (memory_id, revision)`,
    `CREATE TRIGGER IF NOT EXISTS memory_versions_immutable_content
       BEFORE UPDATE OF memory_id, revision, subject, predicate, object, statement,
         scope_kind, scope_project_id, scope_key, trust_tier, effective_from,
         effective_to, recorded_at, actor ON memory_versions
     BEGIN
       SELECT RAISE (ABORT, 'memory_versions content is immutable');
     END`,
    `CREATE TRIGGER IF NOT EXISTS memory_versions_no_delete
       BEFORE DELETE ON memory_versions
     BEGIN
       SELECT RAISE (ABORT, 'memory_versions rows are immutable');
     END`,
    `CREATE TABLE IF NOT EXISTS evidence (
       evidence_id TEXT PRIMARY KEY,
       kind TEXT NOT NULL CHECK (kind IN ('file', 'commit', 'test', 'statement', 'observation')),
       locator TEXT NOT NULL,
       revision TEXT,
       digest TEXT,
       claim_id TEXT,
       version_id TEXT REFERENCES memory_versions (version_id) ON DELETE RESTRICT,
       scope_kind TEXT NOT NULL DEFAULT 'global' CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_project_id TEXT,
       scope_key TEXT,
       actor TEXT,
       observed_at TEXT NOT NULL,
       metadata_json TEXT NOT NULL DEFAULT '{}',
       ${SCOPE_CHECK}
     )`,
    `CREATE INDEX IF NOT EXISTS idx_evidence_claim ON evidence (claim_id)`,
    `CREATE INDEX IF NOT EXISTS idx_evidence_version ON evidence (version_id)`,
    `CREATE TABLE IF NOT EXISTS version_evidence (
       version_id TEXT NOT NULL REFERENCES memory_versions (version_id) ON DELETE RESTRICT,
       evidence_id TEXT NOT NULL REFERENCES evidence (evidence_id) ON DELETE RESTRICT,
       role TEXT NOT NULL DEFAULT 'support',
       created_at TEXT NOT NULL,
       PRIMARY KEY (version_id, evidence_id)
     )`,
    `CREATE TABLE IF NOT EXISTS relationships (
       relationship_id TEXT PRIMARY KEY,
       relation TEXT NOT NULL CHECK (relation IN ('SUPERSEDES', 'CONTRADICTS', 'SUPPORTS', 'DEPENDS_ON', 'DERIVED_FROM', 'MOTIVATED_BY', 'IMPLEMENTS', 'RESOLVES', 'BLOCKS', 'CAUSED_BY', 'PART_OF', 'ALTERNATIVE_TO')),
       source_claim_id TEXT NOT NULL,
       target_claim_id TEXT NOT NULL,
       source_version_id TEXT NOT NULL REFERENCES memory_versions (version_id) ON DELETE RESTRICT,
       target_version_id TEXT NOT NULL REFERENCES memory_versions (version_id) ON DELETE RESTRICT,
       scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_project_id TEXT,
       scope_key TEXT,
       actor TEXT NOT NULL,
       created_at TEXT NOT NULL,
       CHECK (source_version_id <> target_version_id),
       UNIQUE (relation, source_version_id, target_version_id),
       ${SCOPE_CHECK}
     )`,
    `CREATE INDEX IF NOT EXISTS idx_relationships_source ON relationships (source_version_id)`,
    `CREATE INDEX IF NOT EXISTS idx_relationships_target ON relationships (target_version_id)`,
    `CREATE TABLE IF NOT EXISTS dependencies (
       dependency_id TEXT PRIMARY KEY,
       kind TEXT NOT NULL DEFAULT 'DEPENDS_ON',
       source_claim_id TEXT NOT NULL,
       target_claim_id TEXT NOT NULL,
       source_version_id TEXT NOT NULL REFERENCES memory_versions (version_id) ON DELETE RESTRICT,
       target_version_id TEXT NOT NULL REFERENCES memory_versions (version_id) ON DELETE RESTRICT,
       scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_project_id TEXT,
       scope_key TEXT,
       actor TEXT NOT NULL,
       created_at TEXT NOT NULL,
       CHECK (source_version_id <> target_version_id),
       UNIQUE (source_version_id, target_version_id, kind)
     )`,
    `CREATE TABLE IF NOT EXISTS eligibility (
       eligibility_id TEXT PRIMARY KEY,
       claim_id TEXT NOT NULL,
       version_id TEXT NOT NULL REFERENCES memory_versions (version_id) ON DELETE RESTRICT,
       scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_project_id TEXT,
       scope_key TEXT,
       checked_revision TEXT NOT NULL,
       eligible INTEGER NOT NULL CHECK (eligible IN (0, 1)),
       reason TEXT NOT NULL,
       checked_at TEXT NOT NULL,
       UNIQUE (version_id, scope_kind, scope_project_id, scope_key, checked_revision),
       ${SCOPE_CHECK}
     )`,
    `CREATE INDEX IF NOT EXISTS idx_eligibility_claim ON eligibility (claim_id)`,
    `CREATE TABLE IF NOT EXISTS transactions (
       transaction_id TEXT PRIMARY KEY,
       idempotency_key TEXT NOT NULL UNIQUE,
       actor TEXT NOT NULL,
       expected_revisions_json TEXT NOT NULL DEFAULT '[]',
       ops_hash TEXT NOT NULL,
       result_json TEXT NOT NULL,
       created_at TEXT NOT NULL
     )`,
    `CREATE TABLE IF NOT EXISTS index_jobs (
       job_id TEXT PRIMARY KEY,
       kind TEXT NOT NULL,
       claim_id TEXT,
       version_id TEXT,
       payload_json TEXT NOT NULL DEFAULT '{}',
       status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
       scope_kind TEXT CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_project_id TEXT,
       scope_key TEXT,
       created_at TEXT NOT NULL
     )`,
    `CREATE INDEX IF NOT EXISTS idx_index_jobs_status ON index_jobs (status, created_at)`,
    `CREATE TABLE IF NOT EXISTS embeddings (
       embedding_id TEXT PRIMARY KEY,
       version_id TEXT NOT NULL REFERENCES memory_versions (version_id) ON DELETE RESTRICT,
       model TEXT NOT NULL DEFAULT '',
       dim INTEGER,
       vector BLOB,
       quantized INTEGER NOT NULL DEFAULT 0 CHECK (quantized IN (0, 1)),
       scope_kind TEXT CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_project_id TEXT,
       scope_key TEXT,
       created_at TEXT NOT NULL,
       UNIQUE (version_id, model)
     )`,
    // FTS5 over claim statements/search text. Scope columns are UNINDEXED:
    // they are stored on each row and used as exact WHERE filters, never as
    // search terms, so scope filtering happens in SQL before any LIMIT.
    `CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5 (
       version_id UNINDEXED,
       claim_id UNINDEXED,
       scope_kind UNINDEXED,
       scope_project_id UNINDEXED,
       scope_key UNINDEXED,
       subject,
       predicate,
       object,
       statement,
       search_text
     )`,
  ],
};

/**
 * V2 — persistent file-dependency registry for freshness (task 14).
 *
 * The V1 `dependencies` table is a claim-to-claim graph edge: both
 * `source_version_id` and `target_version_id` are NOT NULL foreign keys
 * into `memory_versions`, so it cannot anchor a claim to a workspace
 * file, and it cannot represent synthetic `live:<path>` facts that have
 * no claim row at all. V2 therefore adds a dedicated `file_dependencies`
 * table and leaves `dependencies` untouched (existing link/DEPENDS_ON
 * rows and their traversal behaviour are preserved).
 *
 * `claim_id` / `version_id` are deliberately plain TEXT with no FK:
 * real claims are validated in `SqliteBrainStore.registerDependency`
 * (unknown non-`live:` claims -> NotFoundError, cross-project scope ->
 * CrossProjectError), while `live:<path>` synthetic ids from the ask
 * dive are accepted without polluting `memories` with fake claim rows.
 * `UNIQUE (claim_id, path, dependency_kind)` makes re-registration an
 * upsert of the stored fingerprint/scope rather than a duplicate row.
 * Only metadata (path, fingerprint, kind, scope) is persisted — never
 * file contents or inference inputs.
 */
export const MIGRATION_V2: BrainMigration = {
  version: 2,
  name: 'persistent_file_dependencies',
  statements: [
    `CREATE TABLE IF NOT EXISTS file_dependencies (
       dependency_id TEXT PRIMARY KEY,
       claim_id TEXT NOT NULL,
       version_id TEXT,
       project_id TEXT,
       checkout_id TEXT,
       path TEXT NOT NULL,
       symbol TEXT,
       config_key TEXT,
       fingerprint TEXT,
       dependency_kind TEXT NOT NULL DEFAULT 'file' CHECK (dependency_kind IN ('file', 'symbol', 'config')),
       scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_project_id TEXT,
       scope_key TEXT,
       created_at TEXT NOT NULL,
       UNIQUE (claim_id, path, dependency_kind)
     )`,
    `CREATE INDEX IF NOT EXISTS idx_file_dependencies_project ON file_dependencies (project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_file_dependencies_claim ON file_dependencies (claim_id)`,
    `CREATE INDEX IF NOT EXISTS idx_file_dependencies_checkout ON file_dependencies (checkout_id)`,
    `CREATE INDEX IF NOT EXISTS idx_file_dependencies_path ON file_dependencies (path)`,
  ],
};

/**
 * V3 — embedding quantization scale (task 15).
 *
 * The V1 `embeddings` table already stores `vector BLOB`, `dim`,
 * `quantized` and scope columns, but has no way to dequantize an int8
 * vector. This migration only adds a nullable `scale REAL` column and an
 * index; existing V1/V2 rows are preserved untouched (their `scale` is
 * NULL and they are skipped by `searchVectors`, which requires a
 * quantized row with a scale).
 */
export const MIGRATION_V3: BrainMigration = {
  version: 3,
  name: 'embedding_quantization_scale',
  statements: [
    `ALTER TABLE embeddings ADD COLUMN scale REAL`,
    `CREATE INDEX IF NOT EXISTS idx_embeddings_version_model ON embeddings (version_id, model)`,
  ],
};

/**
 * V4 — leased embedding backfill jobs (defect fix B).
 *
 * The V1 `index_jobs` table can only express `pending|done|failed` and
 * has no lease, attempt, or idempotency key, so a leased backfill
 * (one job at a time, `running` with `leased_by`/`lease_expires_at`,
 * `completed`/`dead` terminals, retry budget via `attempts`) cannot be
 * represented without rebuilding the table. V4 therefore rebuilds it:
 * legacy `done`/`failed` rows are mapped to `completed`/`dead` and
 * every pre-existing row is preserved (new columns default to NULL/0).
 * SQLite cannot ALTER a CHECK constraint, hence the rebuild.
 *
 * `job_key` is UNIQUE (NULLs stay distinct) and is the backfill
 * idempotency key: `embedding:<version_id>:<model>`. Commit-time
 * `fts` jobs keep a NULL `job_key`, as before.
 */
export const MIGRATION_V4: BrainMigration = {
  version: 4,
  name: 'leased_embedding_backfill_jobs',
  statements: [
    `CREATE TABLE index_jobs_v4 (
       job_id TEXT PRIMARY KEY,
       kind TEXT NOT NULL,
       claim_id TEXT,
       version_id TEXT,
       payload_json TEXT NOT NULL DEFAULT '{}',
       status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'dead', 'done', 'failed')),
       scope_kind TEXT CHECK (scope_kind IN ('global', 'project', 'branch', 'checkout', 'task')),
       scope_project_id TEXT,
       scope_key TEXT,
       created_at TEXT NOT NULL,
       job_key TEXT UNIQUE,
       leased_by TEXT,
       lease_expires_at TEXT,
       attempts INTEGER NOT NULL DEFAULT 0,
       updated_at TEXT
     )`,
    `INSERT INTO index_jobs_v4 (job_id, kind, claim_id, version_id, payload_json, status, scope_kind, scope_project_id, scope_key, created_at, job_key, leased_by, lease_expires_at, attempts, updated_at)
       SELECT job_id, kind, claim_id, version_id, payload_json,
              CASE status WHEN 'done' THEN 'completed' WHEN 'failed' THEN 'dead' ELSE status END,
              scope_kind, scope_project_id, scope_key, created_at, NULL, NULL, NULL, 0, NULL
       FROM index_jobs`,
    `DROP TABLE index_jobs`,
    `ALTER TABLE index_jobs_v4 RENAME TO index_jobs`,
    `CREATE INDEX IF NOT EXISTS idx_index_jobs_status ON index_jobs (status, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_index_jobs_lease ON index_jobs (status, lease_expires_at, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_index_jobs_job_key ON index_jobs (job_key)`,
  ],
};

export const BRAIN_MIGRATIONS: readonly BrainMigration[] = [MIGRATION_V1, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4];

function readUserVersion(db: Database): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  return row?.user_version ?? 0;
}

function appliedVersions(db: Database): Set<number> {
  const rows = db
    .prepare('SELECT version FROM schema_versions')
    .all() as { version: number }[];
  return new Set(rows.map((r) => r.version));
}

export function applyBrainMigrations(db: Database): void {
  const stamp = readUserVersion(db);
  if (stamp > LATEST_BRAIN_SCHEMA_VERSION) {
    throw new SchemaNewerThanBinaryError(
      `Brain database has schema v${stamp}; this build knows up to v${LATEST_BRAIN_SCHEMA_VERSION}.`,
    );
  }
  db.run(`
    CREATE TABLE IF NOT EXISTS schema_versions (
      id INTEGER PRIMARY KEY,
      version INTEGER UNIQUE NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);
  const applied = appliedVersions(db);
  for (const migration of BRAIN_MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    const runMigration = db.transaction(() => {
      for (const sql of migration.statements) {
        db.run(sql);
      }
      db.prepare('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)').run(
        migration.version,
        new Date().toISOString(),
      );
      db.run(`PRAGMA user_version = ${migration.version}`);
    });
    runMigration.immediate();
    applied.add(migration.version);
  }
}
