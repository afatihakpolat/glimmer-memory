/**
 * F1 flush-barrier tests (live defect from unit 19, board #7/#9).
 *
 * The old watermark polled `pending = all bufferedEvents` for 2 s —
 * shorter than the 30 s idle flush — so mid-session asks always
 * returned partial/pending_correction. With an injected
 * `flushPending`, AskService must flush the snapshot and await the
 * brain processing instead; timeout/failure degrades typedly; without
 * `flushPending` the legacy watermark probe still runs.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  BrainStore, DecisionEndpoint, DecisionRequest, DecisionResult, LlmEndpoint,
  LlmGenerateRequest, LlmGenerateResult, RouteQuestionResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { AskService } from '../../src/services/glimmer/ask/index.js';
import { FreshnessService } from '../../src/services/glimmer/freshness/index.js';
import {
  createGlimmerRuntime, resetGlimmerRuntimeForTests,
} from '../../src/services/glimmer/index.js';
import { ingestUserPrompt } from '../../src/services/worker/http/shared.js';

const PROJECT = 'proj-flush';
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let workspace: string;
let keyCounter = 0;

function nextKey(prefix = 'flush'): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}`;
}

async function fresh(): Promise<SqliteBrainStore> {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-flush-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  workspace = path.join(tempDir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  await store.registerProject({ root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: PROJECT });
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

async function createClaim(s: BrainStore, statement: string) {
  await s.commitTransaction({
    idempotency_key: nextKey(), expected_revisions: [],
    ops: [{ kind: 'create', claim: { subject: 'database', predicate: 'uses', object: 'PostgreSQL', statement, scope: projectScope, trust_tier: 'solid', lifecycle: 'active' } }],
    actor: 'test',
  });
  const hits = await s.searchText('PostgreSQL', projectScope, 20);
  const hit = hits.find((h) => h.statement === statement);
  expect(hit).toBeDefined();
  const version = await s.getClaimVersion(hit!.version_id);
  expect(version).not.toBeNull();
  return version!;
}

class FakeDecision implements DecisionEndpoint {
  async classifyEvent(): Promise<never> { throw new Error('not used'); }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(): Promise<RouteQuestionResult> {
    return { route: 'current', confidence: 0.9, model: 'mock', schema_revision: 1, latency_ms: 1 };
  }
}

class ScriptedLlm implements LlmEndpoint {
  calls: LlmGenerateRequest[] = [];
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    this.calls.push(req);
    const ids: string[] = [];
    for (const line of req.user.split('\n')) {
      const m = line.match(/- \[SOURCE id=(\S+) kind=(\S+)/);
      if (m) ids.push(m[1]!);
    }
    return {
      text: JSON.stringify({ answer: 'Selected (decision): PostgreSQL is used for the database.', used_source_ids: ids, limitations: [] }),
      finish_reason: 'stop', latency_ms: 1,
    };
  }
}

function makeService(deps: {
  s: BrainStore; llm: LlmEndpoint;
  flushPending?: () => Promise<void>; flushDeadlineMs?: number;
  captureWatermark?: () => { pending: number };
}) {
  return new AskService({
    store: deps.s,
    llm: deps.llm,
    decision: new FakeDecision(),
    freshness: new FreshnessService({ store: deps.s }),
    resolveScope: () => ({ project_id: PROJECT, checkout_id: 'co-flush', root: workspace, branch: 'main', head: 'abc123', workspaceRevision: 'rev-1' }),
    discoverFiles: () => [],
    flushPending: deps.flushPending,
    flushDeadlineMs: deps.flushDeadlineMs ?? 5_000,
    captureWatermark: deps.captureWatermark,
    deadlineMs: 100,
    config: { maxRounds: 2, maxToolCalls: 6, maxGraphHops: 2, pollIntervalMs: 10, deadlineMs: 100 },
    nowMs: () => Date.now(),
    sleepMs: (ms) => new Promise((r) => setTimeout(r, ms)),
  });
}

describe('AskService flush barrier (F1)', () => {
  it('flush completes -> answered citing the claim the flush created', async () => {
    const s = await fresh();
    const llm = new ScriptedLlm();
    let flushCalls = 0;
    let createdId = '';
    const service = makeService({
      s, llm,
      flushPending: async () => {
        flushCalls += 1;
        // The brain processing the flush is what makes the claim visible.
        createdId = (await createClaim(s, 'We use PostgreSQL for the database.')).claim_id;
      },
    });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(flushCalls).toBe(1);
    expect(res.status).toBe('answered');
    expect(res.sources.map((x) => x.id)).toContain(createdId);
    expect(res.limitations).not.toContain('pending_correction');
  });

  it('flush timeout -> partial with pending_correction, no synthesis', async () => {
    const s = await fresh();
    const llm = new ScriptedLlm();
    const service = makeService({
      s, llm, flushDeadlineMs: 60,
      flushPending: () => new Promise<void>(() => { /* never settles */ }),
    });
    const started = Date.now();
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(res.status).toBe('partial');
    expect(res.limitations).toContain('pending_correction');
    expect(res.sources).toHaveLength(0);
    expect(llm.calls).toHaveLength(0);
  });

  it('flush failure -> partial with pending_correction, no synthesis', async () => {
    const s = await fresh();
    const llm = new ScriptedLlm();
    const service = makeService({
      s, llm,
      flushPending: async () => { throw new Error('brain boom'); },
    });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(res.status).toBe('partial');
    expect(res.limitations).toContain('pending_correction');
    expect(res.sources).toHaveLength(0);
    expect(llm.calls).toHaveLength(0);
  });

  it('flushPending present: a still-pending watermark does not block a completed flush', async () => {
    const s = await fresh();
    const llm = new ScriptedLlm();
    let createdId = '';
    const service = makeService({
      s, llm,
      captureWatermark: () => ({ pending: 5 }),
      flushPending: async () => {
        createdId = (await createClaim(s, 'We use PostgreSQL for the database.')).claim_id;
      },
    });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(res.status).toBe('answered');
    expect(res.sources.map((x) => x.id)).toContain(createdId);
  });

  it('no flushPending: legacy watermark probe clears after polling -> answered', async () => {
    const s = await fresh();
    const claim = await createClaim(s, 'We use PostgreSQL for the database.');
    const llm = new ScriptedLlm();
    let calls = 0;
    const service = makeService({
      s, llm,
      captureWatermark: () => ({ pending: ++calls <= 1 ? 1 : 0 }),
    });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(res.status).toBe('answered');
    expect(res.sources.map((x) => x.id)).toContain(claim.claim_id);
  });

  it('no flushPending: legacy watermark still pending -> partial', async () => {
    const s = await fresh();
    await createClaim(s, 'We use PostgreSQL for the database.');
    const llm = new ScriptedLlm();
    const service = makeService({ s, llm, captureWatermark: () => ({ pending: 2 }) });
    const res = await service.ask({ question: 'Which database are we using?' });
    expect(res.status).toBe('partial');
    expect(res.limitations).toContain('pending_correction');
    expect(llm.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Composition: runtime.flushPending flushes the global accumulator and
// awaits the BrainLoop processing it triggers (no manual flush/drain).
// ---------------------------------------------------------------------------

class RuntimeFakeDecision implements DecisionEndpoint {
  async classifyEvent(_req: DecisionRequest): Promise<DecisionResult> {
    return { action: 'PROCESS', functions: ['decision'], scores: { decision: 0.9 }, model: 'fake', schema_revision: 1, latency_ms: 1 };
  }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(): Promise<RouteQuestionResult> {
    return { route: 'current', confidence: 0.9, model: 'fake', schema_revision: 1, latency_ms: 1 };
  }
}

class RuntimeFakeLlm implements LlmEndpoint {
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    let text: string;
    if (req.role === 'writer') {
      const ids = [...req.user.matchAll(/event_id=(\S+)/g)].map((m) => m[1]!);
      text = JSON.stringify({ claims: [{
        type: 'decision', subject: 'database', predicate: 'selected', value: 'PostgreSQL',
        statement: 'The user selected PostgreSQL for the database.', scope_kind: 'project',
        evidence_event_ids: ids.slice(0, 1),
      }] });
    } else if (req.role === 'verifier') {
      text = JSON.stringify({ verdicts: [{ claim_index: 0, verdict: 'supported', reason: 'Evidence states the selection.' }] });
    } else {
      const ids = [...req.user.matchAll(/- \[SOURCE id=(\S+) kind=(\S+)/g)].map((m) => m[1]!);
      text = JSON.stringify({ answer: 'Selected (decision): PostgreSQL. Configured (live file): database_driver = "postgresql".', used_source_ids: ids, limitations: [] });
    }
    return { text, finish_reason: 'stop', latency_ms: 1 };
  }
}

function git(args: string[], cwd: string): void {
  const result = spawnSync('git', args, {
    cwd, encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Glimmer Test', GIT_AUTHOR_EMAIL: 'glimmer@test.invalid',
      GIT_COMMITTER_NAME: 'Glimmer Test', GIT_COMMITTER_EMAIL: 'glimmer@test.invalid',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

describe('GlimmerRuntime.flushPending composition (F1)', () => {
  it('runtime.flushPending() alone makes a buffered claim askable', async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'glimmer-flush-runtime-'));
    const repo = path.join(base, 'main');
    mkdirSync(path.join(repo, 'config'), { recursive: true });
    git(['init', '-b', 'main'], repo);
    writeFileSync(path.join(repo, 'config', 'db.toml'), '[database]\ndatabase_driver = "postgresql"\n');
    git(['add', '.'], repo);
    git(['commit', '-m', 'A'], repo);

    const previousFlag = process.env.GLIMMER_PROJECT_MEMORY;
    const previousDataDir = process.env.GLIMMER_DATA_DIR;
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    process.env.GLIMMER_DATA_DIR = path.join(base, 'data');
    let runtime: ReturnType<typeof createGlimmerRuntime> = null;
    try {
      runtime = createGlimmerRuntime({ env: { ...process.env }, llm: new RuntimeFakeLlm(), decision: new RuntimeFakeDecision() });
      expect(runtime).not.toBeNull();
      const ingested = await ingestUserPrompt(
        { contentSessionId: 'flush-rt-1', prompt: 'I accept PostgreSQL for the database.', cwd: repo, platformSource: 'codex' },
      );
      expect(ingested.captured).toBe(true);
      expect(runtime!.accumulator.getCounters().bufferedEvents).toBeGreaterThan(0);

      await runtime!.flushPending();

      expect(runtime!.accumulator.getCounters().bufferedEvents).toBe(0);
      const resolved = await runtime!.resolveScope(repo);
      const claim = await runtime!.store.getClaimCurrent('database', 'selected', { kind: 'project', project_id: resolved.project_id, key: null });
      expect(claim?.object).toBe('PostgreSQL');
      // The AskService barrier now flushes (no-op) and answers from the claim.
      const res = await runtime!.ask({ question: 'Which database are we using?' }, repo);
      expect(res.status).toBe('answered');
      expect(res.sources.map((x) => x.id)).toContain(claim!.id);
    } finally {
      runtime?.close();
      resetGlimmerRuntimeForTests();
      if (previousFlag === undefined) delete process.env.GLIMMER_PROJECT_MEMORY; else process.env.GLIMMER_PROJECT_MEMORY = previousFlag;
      if (previousDataDir === undefined) delete process.env.GLIMMER_DATA_DIR; else process.env.GLIMMER_DATA_DIR = previousDataDir;
      for (let attempt = 0; attempt < 5; attempt++) {
        try { rmSync(base, { recursive: true, force: true }); break; }
        catch { await new Promise((r) => setTimeout(r, 150)); }
      }
    }
  }, 30_000);
});
