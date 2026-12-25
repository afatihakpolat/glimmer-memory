import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  DecisionEndpoint, DecisionRequest, DecisionResult, EmbeddingsEndpoint, EmbedRequest, EmbedResult,
  LlmEndpoint, LlmGenerateRequest, LlmGenerateResult, RouteQuestionResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { EmbeddingBackfill } from '../../src/services/glimmer/embeddings-backfill.js';
import { EmbeddingsUnavailableError } from '../../src/services/glimmer/endpoints/errors.js';
import { createGlimmerRuntime, resetGlimmerRuntimeForTests } from '../../src/services/glimmer/index.js';

const PROJECT = 'proj-backfill';
const MODEL = 'text-embedding-v4';
const projectScope = (id: string): ScopeRef => ({ kind: 'project', project_id: id, key: null });

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let keyCounter = 0;

function fresh(): SqliteBrainStore {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-backfill-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  return store;
}

afterEach(() => {
  resetGlimmerRuntimeForTests();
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
  return `bf-${keyCounter}`;
}

async function createClaim(s: SqliteBrainStore, statement: string, subject = 'database') {
  await s.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [],
    ops: [{ kind: 'create', claim: { subject, predicate: 'uses', object: statement, statement, scope: projectScope(PROJECT), trust_tier: 'solid', lifecycle: 'active' } }],
    actor: 'test',
  });
  const row = s.db.prepare(
    'SELECT m.memory_id, m.current_version_id FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id WHERE v.statement = ?',
  ).get(statement) as { memory_id: string; current_version_id: string };
  return { claim_id: row.memory_id, version_id: row.current_version_id };
}

class FakeEmbeddings implements EmbeddingsEndpoint {
  calls: EmbedRequest[] = [];
  constructor(private readonly handler?: (req: EmbedRequest) => EmbedResult | Promise<EmbedResult>) {}
  async embed(req: EmbedRequest): Promise<EmbedResult> {
    this.calls.push(req);
    if (this.handler) return this.handler(req);
    return { vectors: req.texts.map(() => [1, 0]), model: req.model ?? MODEL, dimensions: 2 };
  }
}

const downEmbeddings = (): EmbeddingsEndpoint => ({
  async embed(): Promise<never> { throw new EmbeddingsUnavailableError('unavailable'); },
});

describe('embeddings backfill', () => {
  it('fills missing embeddings for committed claims and makes them vector-searchable', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const a = await createClaim(s, 'We use SQLite for the brain store.');
    const b = await createClaim(s, 'We use Postgres for analytics.', 'analytics');

    const backfill = new EmbeddingBackfill({ store: s, embeddings: new FakeEmbeddings(), model: MODEL });
    const counters = await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    expect(counters).toEqual({ filled: 2, retried: 0, dead: 0, unavailable: 0, dims_mismatch: 0 });

    const hits = await s.searchVectors({ queryVector: [1, 0], scope: projectScope(PROJECT), model: MODEL, limit: 10 });
    expect(hits.map((h) => h.version_id).sort()).toEqual([a.version_id, b.version_id].sort());

    const jobs = await s.listIndexJobs();
    const embeddingJobs = jobs.filter((j) => j.kind === 'embedding');
    expect(embeddingJobs).toHaveLength(2);
    for (const job of embeddingJobs) {
      expect(job.status).toBe('completed');
      expect(job.leased_by).toBeNull();
      expect(job.lease_expires_at).toBeNull();
      expect(job.attempts).toBe(1);
    }
  });

  it('is idempotent on rerun: 0 new fills and no duplicate jobs', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    await createClaim(s, 'We use SQLite for the brain store.');
    const backfill = new EmbeddingBackfill({ store: s, embeddings: new FakeEmbeddings(), model: MODEL });
    expect((await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' })).filled).toBe(1);
    const jobsAfterFirst = await s.listIndexJobs();
    const second = await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    expect(second).toEqual({ filled: 0, retried: 0, dead: 0, unavailable: 0, dims_mismatch: 0 });
    expect(await s.listIndexJobs()).toHaveLength(jobsAfterFirst.length);
  });

  it('skips jobs leased by another worker until the lease expires, then reclaims', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const claim = await createClaim(s, 'We use SQLite for the brain store.');
    await s.enqueueEmbeddingJob({ version_id: claim.version_id, model: MODEL });
    const leased = await s.claimNextEmbeddingJob('other-worker');
    expect(leased?.status).toBe('running');
    expect(leased?.leased_by).toBe('other-worker');

    const backfill = new EmbeddingBackfill({ store: s, embeddings: new FakeEmbeddings(), model: MODEL });
    const skipped = await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    expect(skipped).toEqual({ filled: 0, retried: 0, dead: 0, unavailable: 0, dims_mismatch: 0 });
    expect((await s.getIndexJob(leased!.job_id))?.status).toBe('running');

    // Expire the lease (raw test SQL, as a crash would leave it).
    s.db.prepare("UPDATE index_jobs SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE job_id = ?").run(leased!.job_id);
    const reclaimed = await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    expect(reclaimed.filled).toBe(1);
    const done = await s.getIndexJob(leased!.job_id);
    expect(done?.status).toBe('completed');
    expect(done?.attempts).toBe(2);
    expect(done?.leased_by).toBeNull();
  });

  it('endpoint down: typed unavailable counters, jobs stay pending within attempts, then dead on 3rd run', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    await createClaim(s, 'We use SQLite for the brain store.');
    await createClaim(s, 'We use Postgres for analytics.', 'analytics');
    const backfill = new EmbeddingBackfill({ store: s, embeddings: downEmbeddings(), model: MODEL });

    const first = await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    expect(first).toEqual({ filled: 0, retried: 2, dead: 0, unavailable: 2, dims_mismatch: 0 });
    let jobs = (await s.listIndexJobs()).filter((j) => j.kind === 'embedding');
    expect(jobs).toHaveLength(2);
    expect(jobs.every((j) => j.status === 'pending' && j.attempts === 1 && j.leased_by === null)).toBe(true);

    const second = await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    expect(second).toEqual({ filled: 0, retried: 2, dead: 0, unavailable: 2, dims_mismatch: 0 });

    const third = await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    expect(third).toEqual({ filled: 0, retried: 0, dead: 2, unavailable: 2, dims_mismatch: 0 });
    jobs = (await s.listIndexJobs()).filter((j) => j.kind === 'embedding');
    expect(jobs.every((j) => j.status === 'dead' && j.attempts === 3)).toBe(true);
  });

  it('dims mismatch is a typed failure: not stored, dead after maxAttempts runs', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const base = await createClaim(s, 'Base claim stored at dims two.');
    await s.upsertEmbedding({ version_id: base.version_id, model: MODEL, dims: 2, vector: [1, 0] });
    const bad = await createClaim(s, 'Mismatch claim returns dims three.', 'mismatch');

    const embeddings = new FakeEmbeddings((req) => ({
      vectors: req.texts.map(() => [1, 0, 0]), model: req.model ?? MODEL, dimensions: 3,
    }));
    const backfill = new EmbeddingBackfill({ store: s, embeddings, model: MODEL });

    const first = await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    expect(first).toEqual({ filled: 0, retried: 1, dead: 0, unavailable: 0, dims_mismatch: 1 });
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM embeddings WHERE version_id = ?').get(bad.version_id) as { n: number }).toEqual({ n: 0 });

    await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    const third = await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' });
    expect(third).toEqual({ filled: 0, retried: 0, dead: 1, unavailable: 0, dims_mismatch: 1 });
    const job = await s.getEmbeddingJobByKey(`embedding:${bad.version_id}:${MODEL}`);
    expect(job?.status).toBe('dead');
    expect(job?.attempts).toBe(3);
  });

  it('only current+active versions are scanned: superseded versions are never enqueued', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const old = await createClaim(s, 'We used Postgres for the brain store.');
    const current = await createClaim(s, 'We use SQLite for the brain store.');
    await s.commitTransaction({
      idempotency_key: nextKey(), expected_revisions: [],
      ops: [{ kind: 'supersede', claim_id: old.claim_id, superseded_by_claim_id: current.claim_id }],
      actor: 'test',
    });
    const missing = await s.listVersionsMissingEmbedding(MODEL, 10);
    expect(missing.map((m) => m.version_id)).toEqual([current.version_id]);

    const backfill = new EmbeddingBackfill({ store: s, embeddings: new FakeEmbeddings(), model: MODEL });
    expect((await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' })).filled).toBe(1);
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM embeddings WHERE version_id = ?').get(old.version_id) as { n: number }).toEqual({ n: 0 });
  });

  it('model isolation: an embedding for another model does not satisfy the configured model', async () => {
    const s = fresh();
    await s.registerProject({ root: path.join(tempDir!, 'p'), git_common_dir: path.join(tempDir!, 'p', '.git'), project_id: PROJECT });
    const claim = await createClaim(s, 'We use SQLite for the brain store.');
    await s.upsertEmbedding({ version_id: claim.version_id, model: 'other-model', dims: 2, vector: [1, 0] });
    const backfill = new EmbeddingBackfill({ store: s, embeddings: new FakeEmbeddings(), model: MODEL });
    expect((await backfill.runEmbeddingBackfill({ limit: 10, workerId: 'w1' })).filled).toBe(1);
    const rows = s.db.prepare('SELECT model FROM embeddings WHERE version_id = ? ORDER BY model ASC').all(claim.version_id) as { model: string }[];
    expect(rows.map((r) => r.model)).toEqual(['other-model', MODEL]);
  });

  it('runtime exposes runEmbeddingBackfill and fills claims committed without vectors', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-backfill-runtime-'));
    class FakeDecision implements DecisionEndpoint {
      async classifyEvent(req: DecisionRequest): Promise<DecisionResult> {
        return { action: 'PROCESS', functions: ['decision'], scores: {}, model: 'fake', schema_revision: 1, latency_ms: 1 };
      }
      async classifyRelation(): Promise<never> { throw new Error('not used'); }
      async routeQuestion(): Promise<RouteQuestionResult> { return { route: 'current', confidence: 1, model: 'fake', schema_revision: 1, latency_ms: 1 }; }
    }
    class FakeLlm implements LlmEndpoint {
      async generate(_req: LlmGenerateRequest): Promise<LlmGenerateResult> {
        return { text: JSON.stringify({ answer: 'ok', used_source_ids: [], limitations: [] }), finish_reason: 'stop', latency_ms: 1 };
      }
    }
    const runtime = createGlimmerRuntime({
      env: { ...process.env, GLIMMER_PROJECT_MEMORY: '1', GLIMMER_DATA_DIR: path.join(tempDir, 'data') },
      llm: new FakeLlm(), decision: new FakeDecision(), embeddings: new FakeEmbeddings(),
    });
    expect(runtime).not.toBeNull();
    // Let the fire-and-forget startup scan settle on the empty store.
    await new Promise((r) => setTimeout(r, 50));
    const res = await runtime!.store.registerProject({ root: path.join(tempDir, 'repo'), git_common_dir: path.join(tempDir, 'repo', '.git'), project_id: PROJECT });
    void res;
    const claim = await createClaim(runtime!.store, 'Runtime claim committed without a vector.');
    const counters = await runtime!.runEmbeddingBackfill({ limit: 10, workerId: 'operator' });
    expect(counters.filled).toBe(1);
    // Backfill runs under the runtime's configured (default) model,
    // which changed from text-embedding-v4 to gemini-embedding-2 in
    // unit 32 — query the model the runtime actually filled.
    const hits = await runtime!.store.searchVectors({ queryVector: [1, 0], scope: projectScope(PROJECT), model: runtime!.config.embeddings.model, limit: 5 });
    expect(hits.map((h) => h.version_id)).toEqual([claim.version_id]);
    runtime!.close();
  });
});
