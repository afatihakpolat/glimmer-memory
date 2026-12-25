/**
 * Unit 28 routes: GlimmerRoutes (claims/detail/stats), SearchRoutes ask
 * checkout_id, and the Server health capability. Express mount pattern
 * from integration-routes-mcp.test.ts; a real SqliteBrainStore seeded
 * directly, with a fake GlimmerRuntime (no LLM/network) installed via
 * setGlimmerRuntime.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GlimmerRoutes } from '../../src/services/worker/http/routes/GlimmerRoutes.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { Server } from '../../src/services/server/Server.js';
import type { CreateClaimInput, ScopeRef } from '../../src/services/glimmer/contracts.js';
import { loadGlimmerConfig } from '../../src/services/glimmer/config.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import {
  createGlimmerRuntime, resetGlimmerRuntimeForTests, setGlimmerRuntime,
} from '../../src/services/glimmer/index.js';
void createGlimmerRuntime; void resetGlimmerRuntimeForTests;

const MODEL = 'text-embedding-v4';
const globalScope: ScopeRef = { kind: 'global', project_id: null, key: null };
const projectScope = (id: string): ScopeRef => ({ kind: 'project', project_id: id, key: null });

const originalFlag = process.env.GLIMMER_PROJECT_MEMORY;
const originalDataDir = process.env.GLIMMER_DATA_DIR;

let base: string;
let dataDir: string;
let store: SqliteBrainStore;
let askCalls: { question: string; cwd?: string }[];
let ids: Record<string, { claim_id: string; version_id: string }>;
let checkoutA: string;
let repoA: string;
let keyCounter = 0;

function nextKey(): string {
  keyCounter += 1;
  return `dash-routes-${keyCounter}`;
}

async function createClaim(claim: CreateClaimInput, evidence?: { kind: 'file' | 'test'; locator: string; digest?: string }[]) {
  await store.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [],
    ops: [{ kind: 'create', claim, ...(evidence ? { evidence } : {}) }],
    actor: 'test',
  });
  const row = store.db.prepare(
    'SELECT m.memory_id, m.current_version_id FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id WHERE v.statement = ?',
  ).get(claim.statement) as { memory_id: string; current_version_id: string };
  return { claim_id: row.memory_id, version_id: row.current_version_id };
}

async function seed(): Promise<void> {
  keyCounter = 0;
  ids = {};
  repoA = path.join(base, 'repo-a');
  const a = await store.registerProject({ root: repoA, git_common_dir: path.join(base, 'a.git'), project_id: 'proj-a' });
  await store.registerProject({ root: path.join(base, 'repo-b'), git_common_dir: path.join(base, 'b.git'), project_id: 'proj-b' });
  checkoutA = a.checkout_id;
  await store.upsertCheckoutRevision({ project_id: 'proj-a', checkout_id: checkoutA, branch: 'main', head: 'abc123', dirty_revision: 'dirty-1', workspace_revision: 1 });

  ids.global = await createClaim({ subject: 'database', predicate: 'Uses', object: 'SQLite', statement: 'Global guidance prefers SQLite.', scope: globalScope, trust_tier: 'tentative' });
  ids.projA = await createClaim({ subject: 'database', predicate: 'selected', object: 'PostgreSQL', statement: 'Project A selected PostgreSQL for the database.', scope: projectScope('proj-a'), trust_tier: 'solid' });
  ids.projB = await createClaim({ subject: 'database', predicate: 'selected', object: 'MySQL', statement: 'Project B selected MySQL for the database.', scope: projectScope('proj-b'), trust_tier: 'tentative' });
  ids.branch = await createClaim({ subject: 'cache', predicate: 'Backend', object: 'Redis', statement: 'Branch feature/x uses Redis cache.', scope: { kind: 'branch', project_id: 'proj-a', key: 'feature/x' }, trust_tier: 'confirmed' });
  ids.checkout = await createClaim({ subject: 'driver', predicate: 'Configured', object: 'sqlite', statement: 'Checkout A main configures sqlite driver.', scope: { kind: 'checkout', project_id: 'proj-a', key: checkoutA }, trust_tier: 'solid' });
  ids.api = await createClaim(
    { subject: 'api', predicate: 'uses', object: 'express-4', statement: 'API uses Express v1.', scope: projectScope('proj-a'), trust_tier: 'tentative' },
    [{ kind: 'file', locator: 'src/api.ts', digest: 'sha256:aaa' }],
  );
  ids.queue = await createClaim({ subject: 'queue', predicate: 'uses', object: 'BullMQ', statement: 'Project A queue uses BullMQ.', scope: projectScope('proj-a'), trust_tier: 'solid' });

  await store.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [{ memory_id: ids.api.claim_id, revision: 1 }],
    ops: [{ kind: 'revise', claim_id: ids.api.claim_id, expected_revision: 1, claim: { subject: 'api', predicate: 'uses', object: 'express-5', statement: 'API uses Express v2.', trust_tier: 'solid' }, evidence: [{ kind: 'test', locator: 'tests/api.test.ts', digest: 'sha256:bbb' }] }],
    actor: 'test',
  });
  const revised = store.db.prepare('SELECT current_version_id FROM memories WHERE memory_id = ?').get(ids.api.claim_id) as { current_version_id: string };
  ids.api = { claim_id: ids.api.claim_id, version_id: revised.current_version_id };
  await store.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [],
    ops: [{ kind: 'link', source_claim_id: ids.api.claim_id, target_claim_id: ids.projA.claim_id, relation: 'SUPPORTS' }],
    actor: 'test',
  });
  await store.registerDependency({ claim_id: ids.api.claim_id, path: 'src/api.ts', fingerprint: 'fp1', dependency_kind: 'file', scope: projectScope('proj-a') });
  await store.setEligibility({ claim_id: ids.queue.claim_id, scope: projectScope('proj-a'), checked_revision: '1', eligible: false, reason: 'dependency_changed' });
  await store.upsertEmbedding({ version_id: ids.global.version_id, model: MODEL, dims: 2, vector: [1, 0] });
  await store.upsertEmbedding({ version_id: ids.branch.version_id, model: MODEL, dims: 2, vector: [0, 1] });

  ['global', 'projA', 'projB', 'branch', 'checkout', 'api', 'queue'].forEach((name, index) => {
    store.db.prepare('UPDATE memories SET updated_at = ? WHERE memory_id = ?')
      .run(`2026-01-${String(20 - index).padStart(2, '0')}T00:00:00.000Z`, ids[name]!.claim_id);
  });
}

async function listen(app: express.Express): Promise<{ server: ReturnType<express.Express['listen']>; port: number }> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return { server, port: (server.address() as { port: number }).port };
}

async function closeServer(server: ReturnType<express.Express['listen']>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function mountApp(): express.Express {
  const app = express();
  app.use(express.json());
  new GlimmerRoutes().setupRoutes(app);
  new SearchRoutes({ getSessionStore: () => { throw new Error('legacy store must not be touched'); } } as never, null).setupRoutes(app);
  return app;
}

function installFakeRuntime(): void {
  askCalls = [];
  const fake = {
    config: loadGlimmerConfig({ GLIMMER_PROJECT_MEMORY: '1', GLIMMER_DATA_DIR: dataDir }),
    store,
    getDecisionCounters: () => ({ primary_ok: 2, primary_typed_fail_by_code: {}, fallback_ok: 0, fallback_fail: 0 }),
    ask: async (request: { question: string }, cwd?: string) => {
      askCalls.push({ question: request.question, cwd });
      return {
        status: 'answered', answer: `asked:${request.question}`,
        as_of: { checkout: 'fake', revision: 'rev-1' }, sources: [], limitations: [],
      };
    },
  };
  setGlimmerRuntime(fake as never);
}

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'glimmer-dashboard-routes-'));
  dataDir = path.join(base, 'data');
  process.env.GLIMMER_PROJECT_MEMORY = '1';
  process.env.GLIMMER_DATA_DIR = dataDir;
  store = new SqliteBrainStore(path.join(base, 'brain.db'));
  return seed().then(() => installFakeRuntime());
});

afterEach(async () => {
  setGlimmerRuntime(null);
  store?.close();
  if (originalFlag === undefined) delete process.env.GLIMMER_PROJECT_MEMORY;
  else process.env.GLIMMER_PROJECT_MEMORY = originalFlag;
  if (originalDataDir === undefined) delete process.env.GLIMMER_DATA_DIR;
  else process.env.GLIMMER_DATA_DIR = originalDataDir;
  Bun.gc(true);
  for (let attempt = 0; attempt < 5; attempt++) {
    try { rmSync(base, { recursive: true, force: true }); break; }
    catch { await new Promise((r) => setTimeout(r, 150)); }
  }
});

describe('flag off', () => {
  it('returns 503 glimmer_disabled and creates no data dir/runtime for GETs or ask', async () => {
    delete process.env.GLIMMER_PROJECT_MEMORY;
    process.env.GLIMMER_DATA_DIR = dataDir;
    setGlimmerRuntime(null);
    const { server, port } = await listen(mountApp());
    try {
      for (const url of [`/api/glimmer/claims`, `/api/glimmer/claims/${ids.global.claim_id}`, '/api/glimmer/stats']) {
        const response = await fetch(`http://127.0.0.1:${port}${url}`);
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'glimmer_disabled' });
      }
      const ask = await fetch(`http://127.0.0.1:${port}/api/glimmer/ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Which database?', cwd: repoA }),
      });
      expect(ask.status).toBe(503);
      expect((await ask.json() as Record<string, unknown>).status).toBe('unavailable');
      expect(existsSync(dataDir)).toBe(false);
    } finally {
      await closeServer(server);
    }
  });
});

describe('GET /api/glimmer/claims', () => {
  it('lists claims with filters, pagination and defaults', async () => {
    const { server, port } = await listen(mountApp());
    try {
      const all = await (await fetch(`http://127.0.0.1:${port}/api/glimmer/claims`)).json() as { claims: { claim_id: string }[]; total: number; limit: number; offset: number };
      expect(all.total).toBe(7);
      expect(all.limit).toBe(50);
      expect(all.offset).toBe(0);
      expect(all.claims.map((c) => c.claim_id)).toEqual(['global', 'projA', 'projB', 'branch', 'checkout', 'api', 'queue'].map((n) => ids[n]!.claim_id));

      const page = await (await fetch(`http://127.0.0.1:${port}/api/glimmer/claims?limit=2&offset=2`)).json() as typeof all;
      expect(page.claims.map((c) => c.claim_id)).toEqual([ids.projB.claim_id, ids.branch.claim_id]);
      expect(page.total).toBe(7);

      const filtered = await (await fetch(`http://127.0.0.1:${port}/api/glimmer/claims?scopeKind=project&projectId=proj-a&trust=solid`)).json() as typeof all;
      expect(filtered.claims.map((c) => c.claim_id)).toEqual([ids.projA.claim_id, ids.api.claim_id, ids.queue.claim_id]);

      const predicate = await (await fetch(`http://127.0.0.1:${port}/api/glimmer/claims?predicate=USES`)).json() as typeof all;
      expect(predicate.claims.map((c) => c.claim_id)).toEqual([ids.global.claim_id, ids.api.claim_id, ids.queue.claim_id]);

      const searched = await (await fetch(`http://127.0.0.1:${port}/api/glimmer/claims?q=PostgreSQL`)).json() as typeof all;
      expect(searched.claims.map((c) => c.claim_id)).toEqual([ids.projA.claim_id]);
    } finally {
      await closeServer(server);
    }
  });

  it('rejects invalid enums and pagination with 400 invalid_query', async () => {
    const { server, port } = await listen(mountApp());
    try {
      for (const qs of ['scopeKind=bogus', 'trust=bogus', 'lifecycle=bogus', 'limit=0', 'limit=101', 'limit=abc', 'offset=-1', 'offset=1.5']) {
        const response = await fetch(`http://127.0.0.1:${port}/api/glimmer/claims?${qs}`);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalid_query' });
      }
    } finally {
      await closeServer(server);
    }
  });

  it('rejects a foreign browser origin but allows the own viewer origin', async () => {
    const { server, port } = await listen(mountApp());
    try {
      const foreign = await fetch(`http://127.0.0.1:${port}/api/glimmer/claims`, {
        headers: { Origin: 'http://127.0.0.1:9999' },
      });
      expect(foreign.status).toBe(403);
      expect(await foreign.json()).toEqual({ error: 'forbidden' });
      const own = await fetch(`http://127.0.0.1:${port}/api/glimmer/claims`, {
        headers: { Origin: `http://127.0.0.1:${port}` },
      });
      expect(own.status).toBe(200);
    } finally {
      await closeServer(server);
    }
  });
});

describe('GET /api/glimmer/claims/:id and /stats', () => {
  it('returns detail with versions/evidence/relations/dependencies/eligibility, 404 unknown', async () => {
    const { server, port } = await listen(mountApp());
    try {
      const detail = await (await fetch(`http://127.0.0.1:${port}/api/glimmer/claims/${ids.api.claim_id}`)).json() as Record<string, any>;
      expect(detail.claim).toMatchObject({ claim_id: ids.api.claim_id, value: 'express-5', statement: 'API uses Express v2.' });
      expect(detail.claim.created_at).toBeTruthy();
      expect(detail.versions.map((v: any) => [v.revision, v.statement])).toEqual([[1, 'API uses Express v1.'], [2, 'API uses Express v2.']]);
      expect(detail.evidence.map((e: any) => [e.locator, e.digest])).toEqual([['src/api.ts', 'sha256:aaa'], ['tests/api.test.ts', 'sha256:bbb']]);
      expect(detail.relations).toHaveLength(1);
      expect(detail.relations[0]).toMatchObject({ kind: 'SUPPORTS', direction: 'out', other_claim_id: ids.projA.claim_id });
      expect(detail.dependencies).toEqual([{ path: 'src/api.ts', fingerprint: 'fp1', dependency_kind: 'file', symbol: null, config_key: null }]);
      expect(detail.eligibility.map((e: any) => e.checked_revision)).toEqual(['1', '2']);

      const missing = await fetch(`http://127.0.0.1:${port}/api/glimmer/claims/no-such-claim`);
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: 'not_found' });
    } finally {
      await closeServer(server);
    }
  });

  it('returns stats counts, projects, embeddings, stale and decision counters', async () => {
    const { server, port } = await listen(mountApp());
    try {
      const stats = await (await fetch(`http://127.0.0.1:${port}/api/glimmer/stats`)).json() as Record<string, any>;
      expect(stats.claims.total).toBe(7);
      expect(stats.claims.by_scope_kind).toEqual({ global: 1, project: 4, branch: 1, checkout: 1, task: 0 });
      expect(stats.claims.by_trust).toEqual({ tentative: 2, solid: 4, confirmed: 1 });
      expect(stats.embeddings).toEqual({ model: MODEL, covered: 2, missing: 5 });
      expect(stats.stale).toEqual({ ineligible_current: 1 });
      expect(stats.decisions).toEqual({ primary_ok: 2, primary_typed_fail_by_code: {}, fallback_ok: 0, fallback_fail: 0 });
      const projA = stats.projects.find((p: any) => p.project_id === 'proj-a');
      expect(projA.checkouts).toHaveLength(1);
      expect(projA.checkouts[0]).toMatchObject({ checkout_id: checkoutA, root: repoA, branch: 'main', head: 'abc123', dirty_revision: 'dirty-1' });
    } finally {
      await closeServer(server);
    }
  });
});

describe('POST /api/glimmer/ask checkout_id', () => {
  it('resolves checkout_id from the store registry, precedence over cwd', async () => {
    const { server, port } = await listen(mountApp());
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/glimmer/ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Which database?', checkout_id: checkoutA, cwd: '/bogus/elsewhere' }),
      });
      expect(response.status).toBe(200);
      expect(askCalls).toEqual([{ question: 'Which database?', cwd: repoA }]);
    } finally {
      await closeServer(server);
    }
  });

  it('unknown checkout_id is 400 unknown_checkout and never reaches ask', async () => {
    const { server, port } = await listen(mountApp());
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/glimmer/ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Which database?', checkout_id: 'no-such-checkout' }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'unknown_checkout' });
      expect(askCalls).toEqual([]);
    } finally {
      await closeServer(server);
    }
  });

  it('keeps the cwd path for MCP-style calls and rejects foreign origins', async () => {
    const { server, port } = await listen(mountApp());
    try {
      const byCwd = await fetch(`http://127.0.0.1:${port}/api/glimmer/ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'By cwd?', cwd: repoA }),
      });
      expect(byCwd.status).toBe(200);
      expect(askCalls).toEqual([{ question: 'By cwd?', cwd: repoA }]);

      const foreign = await fetch(`http://127.0.0.1:${port}/api/glimmer/ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:9999' },
        body: JSON.stringify({ question: 'Foreign?', cwd: repoA }),
      });
      expect(foreign.status).toBe(403);
      expect(askCalls).toHaveLength(1);
    } finally {
      await closeServer(server);
    }
  });
});

describe('health capability', () => {
  function baseOptions(extra: Record<string, unknown> = {}) {
    return {
      getInitializationComplete: () => true,
      getMcpReady: () => true,
      onShutdown: async () => {},
      onRestart: async () => {},
      workerPath: '/test/worker-service.cjs',
      getAiStatus: () => ({ provider: 'claude', authMethod: 'cli', lastInteraction: null }),
      ...extra,
    } as never;
  }

  async function health(extra: Record<string, unknown>) {
    const server = new Server(baseOptions(extra));
    await server.listen(0, '127.0.0.1');
    try {
      const port = (server.getHttpServer()!.address() as { port: number }).port;
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      expect(response.status).toBe(200);
      return await response.json() as Record<string, any>;
    } finally {
      await server.close();
    }
  }

  it('reports glimmerProjectMemory true/false when set, absent when unset', async () => {
    expect((await health({ glimmerProjectMemory: true })).capabilities).toEqual({ glimmerProjectMemory: true });
    expect((await health({ glimmerProjectMemory: false })).capabilities).toEqual({ glimmerProjectMemory: false });
    expect((await health({})).capabilities).toBeUndefined();
  });
});
