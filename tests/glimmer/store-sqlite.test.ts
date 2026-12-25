import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Claim, CreateClaimInput, MutationOp, ScopeRef } from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import {
  CrossProjectError,
  InvalidTransitionError,
  NotFoundError,
  StaleRevisionError,
  SupersessionCycleError,
  DependencyCycleError,
} from '../../src/services/glimmer/store/errors.js';

const globalScope: ScopeRef = { kind: 'global', project_id: null, key: null };
const projectScope = (projectId: string): ScopeRef => ({ kind: 'project', project_id: projectId, key: null });

let tempDir: string | null = null;
let keyCounter = 0;
let store: SqliteBrainStore | null = null;

function freshStore(): SqliteBrainStore {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-brain-store-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  return store;
}

afterEach(() => {
  store?.close();
  store = null;
  if (tempDir) {
    Bun.gc(true);
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

function nextKey(): string {
  keyCounter += 1;
  return `test-tx-${keyCounter}`;
}

async function commit(s: SqliteBrainStore, ops: MutationOp[], expectedRevisions: { memory_id: string; revision: number }[] = [], key = nextKey()) {
  return s.commitTransaction({ idempotency_key: key, expected_revisions: expectedRevisions, ops, actor: 'test' });
}

async function createClaim(s: SqliteBrainStore, claim: CreateClaimInput): Promise<Claim> {
  const result = await commit(s, [{ kind: 'create', claim }]);
  expect(result.committed_op_ids).toHaveLength(1);
  // Identify the created claim deterministically by its unique statement
  // via a direct store.db read (test helper only). Rediscovery through
  // getClaimCurrent(subject, predicate, scope) is NOT safe here: when two
  // creates share subject/predicate/scope and land in the same millisecond
  // (updated_at + revision tie), it can return the *other* claim and make
  // callers supersede/reinforce themselves (verifier finding #58/#60).
  // Order mirrors getClaimCurrent's documented tie-break chain.
  const rows = s.db
    .prepare(
      `SELECT m.memory_id, m.current_version_id, m.current_revision, m.trust_tier, m.lifecycle_state, m.created_at, m.updated_at
       FROM memories m
       JOIN memory_versions v ON v.version_id = m.current_version_id
       WHERE v.statement = ? AND v.subject = ? AND v.predicate = ?
       ORDER BY m.updated_at DESC, m.current_revision DESC, m.memory_id DESC`,
    )
    .all(claim.statement, claim.subject, claim.predicate) as {
      memory_id: string;
      current_version_id: string;
      current_revision: number;
      trust_tier: string;
      lifecycle_state: string;
      created_at: string;
      updated_at: string;
    }[];
  expect(rows.length).toBeGreaterThan(0);
  const row = rows[0]!;
  expect(row.memory_id).toBeTruthy();
  expect(row.current_version_id).toBeTruthy();
  return {
    id: row.memory_id,
    version_id: row.current_version_id,
    revision: row.current_revision,
    subject: claim.subject,
    predicate: claim.predicate,
    object: claim.object,
    statement: claim.statement,
    scope: claim.scope,
    trust_tier: row.trust_tier as Claim['trust_tier'],
    lifecycle: row.lifecycle_state as Claim['lifecycle'],
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function registerProject(s: SqliteBrainStore, root: string, gitCommonDir: string | null) {
  return s.registerProject({ root, git_common_dir: gitCommonDir });
}

describe('schema and registry', () => {
  it('opens a WAL database with versioned migrations and Phase 1 tables', async () => {
    const s = freshStore();
    const journal = s.db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    expect(journal.journal_mode).toBe('wal');
    const version = s.db.prepare('SELECT MAX(version) AS v FROM schema_versions').get() as { v: number };
    expect(version.v).toBe(4);
    const tables = (s.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all() as { name: string }[])
      .map((r) => r.name);
    for (const expected of ['projects', 'checkouts', 'memories', 'memory_versions', 'evidence', 'version_evidence', 'relationships', 'dependencies', 'eligibility', 'transactions', 'index_jobs', 'embeddings', 'memories_fts', 'file_dependencies']) {
      expect(tables).toContain(expected);
    }
    const embeddingsSql = (s.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'embeddings'").get() as { sql: string }).sql;
    expect(embeddingsSql).toContain('BLOB');
  });

  it('binds a project by git_common_dir across roots and tracks checkout revisions', async () => {
    const s = freshStore();
    const dir = tempDir!;
    const first = await registerProject(s, path.join(dir, 'alpha', 'memory'), path.join(dir, 'alpha', '.git'));
    const second = await registerProject(s, path.join(dir, 'alpha-worktree', 'memory'), path.join(dir, 'alpha', '.git'));
    expect(second.project_id).toBe(first.project_id);
    expect(second.checkout_id).not.toBe(first.checkout_id);

    const resolved = await s.resolveCheckout({ root: first.root, git_common_dir: path.join(dir, 'alpha', '.git') });
    expect(resolved.checkout_id).toBe(first.checkout_id);

    const updated = await s.upsertCheckoutRevision({
      project_id: first.project_id,
      checkout_id: first.checkout_id,
      branch: 'feature/x',
      head: 'abc123',
      dirty_revision: 'dirty-1',
      workspace_revision: 3,
    });
    expect(updated).toMatchObject({ branch: 'feature/x', head: 'abc123', dirty_revision: 'dirty-1' });
    await expect(
      s.upsertCheckoutRevision({
        project_id: first.project_id,
        checkout_id: first.checkout_id,
        branch: 'feature/x',
        head: 'abc123',
        dirty_revision: 'dirty-1',
        workspace_revision: 2,
      }),
    ).rejects.toBeInstanceOf(StaleRevisionError);
    await expect(s.resolveCheckout({ root: path.join(dir, 'never-registered') })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses to resolve an unregistered root (no basename guessing)', async () => {
    const s = freshStore();
    await expect(s.resolveCheckout({ root: path.join(tempDir!, 'ghost', 'memory') })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('commitTransaction atomicity and idempotency', () => {
  it('rolls back the whole transaction when a later op is invalid', async () => {
    const s = freshStore();
    await expect(
      commit(s, [
        { kind: 'create', claim: { subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'We use SQLite locally.', scope: globalScope } },
        { kind: 'invalidate', claim_id: 'does-not-exist' },
      ]),
    ).rejects.toBeInstanceOf(NotFoundError);

    expect(await s.getClaimCurrent('database', 'uses', globalScope)).toBeNull();
    expect(await s.listIndexJobs()).toHaveLength(0);
    const txCount = (s.db.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number }).n;
    expect(txCount).toBe(0);
    const versionCount = (s.db.prepare('SELECT COUNT(*) AS n FROM memory_versions').get() as { n: number }).n;
    expect(versionCount).toBe(0);
  });

  it('rolls back when an op carries a stale expected_revision', async () => {
    const s = freshStore();
    const claim = await createClaim(s, {
      subject: 'cache', predicate: 'backend', object: 'memory', statement: 'Cache is in-memory.', scope: globalScope,
    });
    await expect(
      commit(s, [
        { kind: 'revise', claim_id: claim.id, expected_revision: 99, claim: { subject: 'cache', predicate: 'backend', object: 'redis', statement: 'Cache is Redis.' } },
      ]),
    ).rejects.toBeInstanceOf(StaleRevisionError);
    expect((await s.getClaimCurrent('cache', 'backend', globalScope))?.statement).toBe('Cache is in-memory.');
  });

  it('replayed idempotency_key returns the prior result without double-reinforcing', async () => {
    const s = freshStore();
    const claim = await createClaim(s, {
      subject: 'build', predicate: 'tool', object: 'bun', statement: 'Builds run on Bun.', scope: globalScope,
    });
    expect(claim.trust_tier).toBe('tentative');
    const key = 'reinforce-once';
    const first = await commit(s, [{ kind: 'reinforce', claim_id: claim.id }], [], key);
    const replay = await commit(s, [{ kind: 'reinforce', claim_id: claim.id }], [], key);
    expect(replay.replayed).toBe(true);
    expect(replay.committed_op_ids).toEqual(first.committed_op_ids);

    const after = await s.getClaimCurrent('build', 'tool', globalScope);
    expect(after?.trust_tier).toBe('solid'); // one bump only, not confirmed
    const row = s.db.prepare('SELECT reinforcement_count FROM memories WHERE memory_id = ?').get(claim.id) as { reinforcement_count: number };
    expect(row.reinforcement_count).toBe(1);
    const txCount = (s.db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE idempotency_key = ?').get(key) as { n: number }).n;
    expect(txCount).toBe(1);
  });
});

describe('scope isolation and precedence', () => {
  it('keeps same-basename projects fully isolated', async () => {
    const s = freshStore();
    const dir = tempDir!;
    const a = await registerProject(s, path.join(dir, 'a', 'memory'), path.join(dir, 'a', '.git'));
    const b = await registerProject(s, path.join(dir, 'b', 'memory'), path.join(dir, 'b', '.git'));
    expect(a.project_id).not.toBe(b.project_id);

    await createClaim(s, { subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'Project A uses SQLite.', scope: projectScope(a.project_id) });
    await createClaim(s, { subject: 'database', predicate: 'uses', object: 'PostgreSQL', statement: 'Project B uses PostgreSQL.', scope: projectScope(b.project_id) });

    const forA = await s.getClaimCurrent('database', 'uses', projectScope(a.project_id));
    const forB = await s.getClaimCurrent('database', 'uses', projectScope(b.project_id));
    expect(forA?.statement).toBe('Project A uses SQLite.');
    expect(forB?.statement).toBe('Project B uses PostgreSQL.');
    expect(forA?.scope.project_id).toBe(a.project_id);

    expect(await s.searchText('SQLite', projectScope(b.project_id), 10)).toHaveLength(0);
    expect(await s.searchText('PostgreSQL', projectScope(a.project_id), 10)).toHaveLength(0);
    expect(await s.searchText('database', globalScope, 10)).toHaveLength(0);

    // Cross-project link is rejected and rolled back.
    const claimA = forA!;
    const claimB = forB!;
    await expect(
      commit(s, [{ kind: 'link', source_claim_id: claimA.id, target_claim_id: claimB.id, relation: 'SUPPORTS' }]),
    ).rejects.toBeInstanceOf(CrossProjectError);
    expect((s.db.prepare('SELECT COUNT(*) AS n FROM relationships').get() as { n: number }).n).toBe(0);
  });

  it('project claims take precedence over global claims and preserve citation scope', async () => {
    const s = freshStore();
    const dir = tempDir!;
    const proj = await registerProject(s, path.join(dir, 'work', 'memory'), path.join(dir, 'work', '.git'));
    await createClaim(s, { subject: 'editor', predicate: 'default', object: 'vim', statement: 'The default editor on this machine is vim.', scope: globalScope });
    await createClaim(s, { subject: 'editor', predicate: 'default', object: 'helix', statement: 'This project uses helix.', scope: projectScope(proj.project_id) });

    const projectAnswer = await s.getClaimCurrent('editor', 'default', projectScope(proj.project_id));
    expect(projectAnswer?.statement).toBe('This project uses helix.');
    expect(projectAnswer?.scope).toEqual(projectScope(proj.project_id));

    const globalAnswer = await s.getClaimCurrent('editor', 'default', globalScope);
    expect(globalAnswer?.statement).toBe('The default editor on this machine is vim.');
    expect(globalAnswer?.scope).toEqual(globalScope);

    // A checkout request sees the project claim (project > global), still cited as project scope.
    const checkoutScope: ScopeRef = { kind: 'checkout', project_id: proj.project_id, key: proj.checkout_id };
    const checkoutAnswer = await s.getClaimCurrent('editor', 'default', checkoutScope);
    expect(checkoutAnswer?.statement).toBe('This project uses helix.');
    expect(checkoutAnswer?.scope.kind).toBe('project');
  });

  it('getClaimCurrent is deterministic when creates tie on updated_at and revision', async () => {
    const s = freshStore();
    const first = await createClaim(s, { subject: 'db', predicate: 'uses', object: 'SQLite', statement: 'First SQLite claim.', scope: globalScope });
    const second = await createClaim(s, { subject: 'db', predicate: 'uses', object: 'SQLite', statement: 'Second SQLite claim.', scope: globalScope });
    expect(first.id).not.toBe(second.id);
    // Force the exact flake condition from #58/#60: same updated_at,
    // same revision (1) — only the claim-id tie-break can decide.
    const sameTs = '2026-12-25T00:00:00.000Z';
    s.db.prepare('UPDATE memories SET updated_at = ? WHERE memory_id IN (?, ?)').run(sameTs, first.id, second.id);

    const expectedId = [first.id, second.id].sort().reverse()[0]!;
    const pick1 = await s.getClaimCurrent('db', 'uses', globalScope);
    const pick2 = await s.getClaimCurrent('db', 'uses', globalScope);
    expect(pick1?.id).toBe(expectedId);
    expect(pick2?.id).toBe(expectedId);
    expect(pick1).toEqual(pick2);
  });

  it('scope precedence still beats timestamps: newer global claim does not override older project claim', async () => {
    const s = freshStore();
    const dir = tempDir!;
    const proj = await registerProject(s, path.join(dir, 'work', 'memory'), path.join(dir, 'work', '.git'));
    const projectClaim = await createClaim(s, { subject: 'editor', predicate: 'default', object: 'helix', statement: 'This project uses helix.', scope: projectScope(proj.project_id) });
    const globalClaim = await createClaim(s, { subject: 'editor', predicate: 'default', object: 'vim', statement: 'The default editor on this machine is vim.', scope: globalScope });
    // Make the global claim strictly newer; rank must still win.
    s.db.prepare('UPDATE memories SET updated_at = ? WHERE memory_id = ?').run('2026-12-26T00:00:00.000Z', globalClaim.id);
    s.db.prepare('UPDATE memories SET updated_at = ? WHERE memory_id = ?').run('2026-12-24T00:00:00.000Z', projectClaim.id);
    const answer = await s.getClaimCurrent('editor', 'default', projectScope(proj.project_id));
    expect(answer?.id).toBe(projectClaim.id);
    expect(answer?.scope).toEqual(projectScope(proj.project_id));
  });
});

describe('supersede, revise and lifecycle', () => {
  it('supersede creates a SUPERSEDES edge on exact versions and flips lifecycle', async () => {
    const s = freshStore();
    const oldClaim = await createClaim(s, {
      subject: 'database', predicate: 'uses', object: 'PostgreSQL', statement: 'We use PostgreSQL.', scope: globalScope,
    });
    const newClaim = await createClaim(s, {
      subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'We use SQLite for single-user local use.', scope: globalScope,
    });
    await commit(s, [{ kind: 'supersede', claim_id: oldClaim.id, superseded_by_claim_id: newClaim.id }]);

    const oldVersion = await s.getClaimVersion(oldClaim.version_id);
    expect(oldVersion?.lifecycle).toBe('superseded');
    expect(oldVersion?.superseded_by).toBe(newClaim.version_id);
    expect(await s.getClaimCurrent('database', 'uses', globalScope)).toMatchObject({ id: newClaim.id, lifecycle: 'active' });

    const related = await s.listRelated(globalScope, { claim_id: newClaim.id });
    expect(related.map((c) => c.id)).toContain(oldClaim.id);
    const traversed = await s.traverse([newClaim.id], 1);
    expect(traversed.claims.map((c) => c.id)).toContain(oldClaim.id);
    expect(traversed.relationships).toHaveLength(1);
    expect(traversed.relationships[0]).toMatchObject({ relation: 'SUPERSEDES', source_version_id: newClaim.version_id, target_version_id: oldClaim.version_id });
  });

  it('revise creates a new immutable version and an edge from new to old', async () => {
    const s = freshStore();
    const claim = await createClaim(s, {
      subject: 'port', predicate: 'llm', object: '8104', statement: 'The LLM endpoint is on port 8104.', scope: globalScope,
    });
    await commit(s, [
      { kind: 'revise', claim_id: claim.id, expected_revision: 1, claim: { subject: 'port', predicate: 'llm', object: '8105', statement: 'The LLM endpoint moved to port 8105.' } },
    ]);
    const current = await s.getClaimCurrent('port', 'llm', globalScope);
    expect(current?.revision).toBe(2);
    expect(current?.statement).toContain('8105');
    const oldVersion = await s.getClaimVersion(claim.version_id);
    expect(oldVersion?.lifecycle).toBe('superseded');

    // memory_versions content is immutable through raw SQL as well.
    expect(() => s.db.prepare('UPDATE memory_versions SET statement = ? WHERE version_id = ?').run('tampered', claim.version_id)).toThrow(/immutable/);
    expect(() => s.db.prepare('DELETE FROM memory_versions WHERE version_id = ?').run(claim.version_id)).toThrow(/immutable/);
  });

  it('rejects invalid lifecycle transitions and supersession cycles', async () => {
    const s = freshStore();
    const a = await createClaim(s, { subject: 'claim-a', predicate: 'value', object: '1', statement: 'A is 1.', scope: globalScope });
    const b = await createClaim(s, { subject: 'claim-b', predicate: 'value', object: '2', statement: 'B is 2.', scope: globalScope });
    await commit(s, [{ kind: 'invalidate', claim_id: a.id }]);
    await expect(commit(s, [{ kind: 'invalidate', claim_id: a.id }])).rejects.toBeInstanceOf(InvalidTransitionError);

    await commit(s, [{ kind: 'link', source_claim_id: a.id, target_claim_id: b.id, relation: 'SUPERSEDES' }]);
    await expect(
      commit(s, [{ kind: 'link', source_claim_id: b.id, target_claim_id: a.id, relation: 'SUPERSEDES' }]),
    ).rejects.toBeInstanceOf(SupersessionCycleError);
  });

  it('rejects DEPENDS_ON cycles', async () => {
    const s = freshStore();
    const a = await createClaim(s, { subject: 'dep-a', predicate: 'value', object: '1', statement: 'A.', scope: globalScope });
    const b = await createClaim(s, { subject: 'dep-b', predicate: 'value', object: '2', statement: 'B.', scope: globalScope });
    await commit(s, [{ kind: 'link', source_claim_id: a.id, target_claim_id: b.id, relation: 'DEPENDS_ON' }]);
    expect((s.db.prepare('SELECT COUNT(*) AS n FROM dependencies').get() as { n: number }).n).toBe(1);
    await expect(
      commit(s, [{ kind: 'link', source_claim_id: b.id, target_claim_id: a.id, relation: 'DEPENDS_ON' }]),
    ).rejects.toBeInstanceOf(DependencyCycleError);
  });
});

describe('searchText and eligibility', () => {
  it('searches FTS5 plus exact identifiers, scope-filtered before limit', async () => {
    const s = freshStore();
    const first = await createClaim(s, { subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'SQLite is the local database.', scope: globalScope });
    await createClaim(s, { subject: 'database', predicate: 'fts', object: 'FTS5', statement: 'FTS5 indexes claim statements.', scope: globalScope });
    await createClaim(s, { subject: 'database', predicate: 'third', object: 'x', statement: 'A third SQLite note.', scope: globalScope });

    const hits = await s.searchText('SQLite', globalScope, 10);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.every((h) => h.scope.kind === 'global')).toBe(true);

    const byId = await s.searchText(first.version_id, globalScope, 10);
    expect(byId).toHaveLength(1);
    expect(byId[0]?.version_id).toBe(first.version_id);

    const limited = await s.searchText('SQLite', globalScope, 1);
    expect(limited).toHaveLength(1);
  });

  it('setEligibility / getEligibility round-trip every check field', async () => {
    const s = freshStore();
    const claim = await createClaim(s, { subject: 'file', predicate: 'path', object: 'a.ts', statement: 'The file lives at a.ts.', scope: globalScope });

    // commitTransaction seeds an eligibility row for the new version.
    const seeded = await s.getEligibility(claim.id, globalScope, '1');
    expect(seeded).toMatchObject({ claim_id: claim.id, version_id: claim.version_id, eligible: true, reason: 'committed', scope: globalScope });

    await s.setEligibility({ claim_id: claim.id, scope: globalScope, checked_revision: 'head-abc', eligible: false, reason: 'file changed since check' });
    const checked = await s.getEligibility(claim.id, globalScope, 'head-abc');
    expect(checked).toMatchObject({
      claim_id: claim.id,
      version_id: claim.version_id,
      scope: globalScope,
      checked_revision: 'head-abc',
      eligible: false,
      reason: 'file changed since check',
    });
    expect(typeof checked?.checked_at).toBe('string');
    expect(await s.getEligibility(claim.id, globalScope, 'never-checked')).toBeNull();
  });

  it('recordEvidence stores anchors linked to the exact version', async () => {
    const s = freshStore();
    const claim = await createClaim(s, {
      subject: 'config', predicate: 'key', object: 'port', statement: 'Port is configured in config.ts.', scope: globalScope,
      trust_tier: 'solid',
    });
    const evidence = await s.recordEvidence({
      kind: 'file', locator: 'config.ts', revision: 'abc123', digest: 'sha256:deadbeef',
      claim_id: claim.id, version_id: claim.version_id, scope: globalScope,
    });
    expect(evidence).toMatchObject({ kind: 'file', locator: 'config.ts', revision: 'abc123', claim_id: claim.id, version_id: claim.version_id });
    const links = s.db.prepare('SELECT * FROM version_evidence WHERE version_id = ? AND evidence_id = ?').all(claim.version_id, evidence.id) as unknown[];
    expect(links).toHaveLength(1);
  });
});
