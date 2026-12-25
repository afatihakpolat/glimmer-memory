import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { MIGRATION_V1 } from '../../src/services/glimmer/store/schema.js';
import { SchemaNewerThanBinaryError } from '../../src/services/glimmer/store/errors.js';
import type { ScopeRef } from '../../src/services/glimmer/contracts.js';

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;

afterEach(() => {
  store?.close();
  store = null;
  if (tempDir) {
    Bun.gc(true);
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

const projectScope: ScopeRef = { kind: 'project', project_id: 'proj-v1', key: null };

/** Build a genuine V1 database: only MIGRATION_V1 DDL, user_version=1. */
function buildV1Database(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.run('PRAGMA foreign_keys = ON');
    for (const sql of MIGRATION_V1.statements) db.run(sql);
    db.prepare('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)').run(1, '2026-12-25T00:00:00.000Z');
    const ts = '2026-12-25T00:00:00.000Z';
    db.prepare('INSERT INTO projects (project_id, git_common_dir, root, name, identity_kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('proj-v1', '/tmp/v1/.git', '/tmp/v1', null, 'git_common_dir', ts, ts);
    db.prepare(
      `INSERT INTO memories (memory_id, project_id, scope_kind, scope_key, subject, predicate, object, current_version_id, current_revision, lifecycle_state, trust_tier, reinforcement_count, created_at, updated_at)
       VALUES (?, ?, 'project', NULL, 'db', 'uses', 'Postgres', ?, 1, 'active', 'solid', 0, ?, ?)`,
    ).run('claim-v1', 'proj-v1', 'ver-v1', ts, ts);
    db.prepare(
      `INSERT INTO memory_versions (version_id, memory_id, revision, subject, predicate, object, statement, scope_kind, scope_project_id, scope_key, trust_tier, lifecycle_state, recorded_at, actor)
       VALUES (?, ?, 1, 'db', 'uses', 'Postgres', 'V1 claim survives migration.', 'project', 'proj-v1', NULL, 'solid', 'active', ?, 'test')`,
    ).run('ver-v1', 'claim-v1', ts);
    db.prepare(
      `INSERT INTO eligibility (eligibility_id, claim_id, version_id, scope_kind, scope_project_id, scope_key, checked_revision, eligible, reason, checked_at)
       VALUES ('elig-v1', 'claim-v1', 'ver-v1', 'project', 'proj-v1', NULL, '1', 1, 'committed', ?)`,
    ).run(ts);
    db.run('PRAGMA user_version = 1');
  } finally {
    db.close();
  }
}

describe('brain schema V1 -> V2 migration', () => {
  it('upgrades a seeded V1 database preserving claim and eligibility data', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-migration-'));
    const dbPath = path.join(tempDir, 'brain.db');
    buildV1Database(dbPath);

    store = new SqliteBrainStore(dbPath);
    expect((store.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(4);
    expect((store.db.prepare('SELECT MAX(version) AS v FROM schema_versions').get() as { v: number }).v).toBe(4);
    const version = await store.getClaimVersion('ver-v1');
    expect(version).toMatchObject({ claim_id: 'claim-v1', statement: 'V1 claim survives migration.', lifecycle: 'active' });
    const eligibility = await store.getEligibility('claim-v1', projectScope, '1');
    expect(eligibility).toMatchObject({ eligible: true, reason: 'committed' });
    const tables = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toContain('file_dependencies');
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM file_dependencies').get() as { n: number }).n).toBe(0);
    // The new dependency API works on the migrated database.
    const record = await store.registerDependency({ claim_id: 'claim-v1', path: 'config.yaml', fingerprint: 'fp', scope: projectScope });
    expect(record).toMatchObject({ claim_id: 'claim-v1', version_id: 'ver-v1', project_id: 'proj-v1' });
  });

  it('refuses a database stamped newer than this binary', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-migration-'));
    const dbPath = path.join(tempDir, 'brain.db');
    store = new SqliteBrainStore(dbPath);
    store.close();
    store = null;
    const raw = new Database(dbPath);
    raw.run('PRAGMA user_version = 99');
    raw.close();
    expect(() => new SqliteBrainStore(dbPath)).toThrow(SchemaNewerThanBinaryError);
  });

  it('reopening a V2 database is idempotent and preserves file dependencies', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-migration-'));
    const dbPath = path.join(tempDir, 'brain.db');
    store = new SqliteBrainStore(dbPath);
    await store.registerDependency({ claim_id: 'live:config.yaml', path: 'config.yaml', fingerprint: 'fp', scope: { kind: 'global', project_id: null, key: null } });
    store.close();
    store = null;
    store = new SqliteBrainStore(dbPath);
    expect((store.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(4);
    expect(await store.listDependencies({ claim_id: 'live:config.yaml' })).toHaveLength(1);
  });
});
