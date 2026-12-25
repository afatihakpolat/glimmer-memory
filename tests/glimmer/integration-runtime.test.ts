/**
 * Task 7 composition-root integration: flag-off returns null and creates
 * nothing; flag-on builds store/accumulator/brain/ask, enrols projects via
 * setCaptureBrainStore, and capture through shared ingest flushes into the
 * BrainLoop. Fakes only for decision/LLM; everything else is real.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DecisionEndpoint, DecisionRequest, DecisionResult, LlmEndpoint, LlmGenerateRequest, LlmGenerateResult, RouteQuestionResult } from '../../src/services/glimmer/contracts.js';
import { createGlimmerRuntime, getGlimmerRuntime, resetGlimmerRuntimeForTests, setGlimmerRuntime } from '../../src/services/glimmer/index.js';
import { getCaptureBrainStore, setCaptureBrainStore } from '../../src/services/glimmer/capture/project-resolution.js';
import { resetCaptureAccumulator } from '../../src/services/glimmer/capture/accumulator.js';
import { ingestUserPrompt } from '../../src/services/worker/http/shared.js';
import { spawnSync } from 'node:child_process';

const originalFlag = process.env.GLIMMER_PROJECT_MEMORY;
const originalDataDir = process.env.GLIMMER_DATA_DIR;
let base: string;
let repo: string;

function git(args: string[], cwd: string): void {
  const result = spawnSync('git', args, {
    cwd, encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@test.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@test.invalid', GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
}

class FakeDecision implements DecisionEndpoint {
  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> {
    return { action: 'PROCESS', functions: ['decision'], scores: {}, model: 'fake', schema_revision: 1, latency_ms: 1 };
  }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(): Promise<RouteQuestionResult> { return { route: 'current', confidence: 1, model: 'fake', schema_revision: 1, latency_ms: 1 }; }
}

class FakeLlm implements LlmEndpoint {
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const text = req.role === 'writer'
      ? JSON.stringify({ claims: [{ type: 'decision', subject: 'database', predicate: 'selected', value: 'SQLite', statement: 'The database is SQLite.', scope_kind: 'project', evidence_event_ids: [req.user.match(/event_id=(\S+)/)?.[1] ?? ''] }] })
      : req.role === 'verifier'
        ? JSON.stringify({ verdicts: [{ claim_index: 0, verdict: 'supported', reason: 'ok' }] })
        : JSON.stringify({ answer: 'Selected: the database is SQLite.', used_source_ids: [], limitations: [] });
    return { text, finish_reason: 'stop', latency_ms: 1 };
  }
}

beforeEach(() => {
  resetCaptureAccumulator();
  base = mkdtempSync(path.join(tmpdir(), 'glimmer-runtime-'));
  repo = path.join(base, 'repo');
  mkdirSync(repo, { recursive: true });
  git(['init', '-b', 'main'], repo);
  git(['config', 'user.email', 't@test.invalid'], repo);
  git(['config', 'user.name', 'T'], repo);
});

afterEach(async () => {
  resetGlimmerRuntimeForTests();
  setCaptureBrainStore(undefined);
  if (originalFlag === undefined) delete process.env.GLIMMER_PROJECT_MEMORY; else process.env.GLIMMER_PROJECT_MEMORY = originalFlag;
  if (originalDataDir === undefined) delete process.env.GLIMMER_DATA_DIR; else process.env.GLIMMER_DATA_DIR = originalDataDir;
  Bun.gc(true);
  for (let attempt = 0; attempt < 5; attempt++) {
    try { rmSync(base, { recursive: true, force: true }); break; }
    catch { await new Promise((r) => setTimeout(r, 150)); }
  }
});

describe('getGlimmerRuntime', () => {
  it('flag off returns null and creates no data directory or DB', () => {
    delete process.env.GLIMMER_PROJECT_MEMORY;
    const dataDir = path.join(base, 'should-not-exist');
    expect(getGlimmerRuntime({ env: { ...process.env, GLIMMER_DATA_DIR: dataDir } })).toBeNull();
    expect(existsSync(dataDir)).toBe(false);
  });

  it('flag on builds the pipeline, enrols via setCaptureBrainStore, and ingest flushes to the brain', async () => {
    const env = { ...process.env, GLIMMER_PROJECT_MEMORY: '1', GLIMMER_DATA_DIR: path.join(base, 'data') };
    const runtime = createGlimmerRuntime({ env, llm: new FakeLlm(), decision: new FakeDecision() });
    expect(runtime).not.toBeNull();
    expect(existsSync(path.join(base, 'data', 'glimmer.db'))).toBe(true);
    expect(getCaptureBrainStore()).toBeDefined();
    // resolveScope enrols the real git repo through the store.
    const scope = await runtime!.resolveScope(repo);
    expect(scope.project_id).toBeTruthy();
    expect(scope.root).toBe(repo);

    process.env.GLIMMER_PROJECT_MEMORY = '1';
    process.env.GLIMMER_DATA_DIR = env.GLIMMER_DATA_DIR!;
    expect((await ingestUserPrompt({ contentSessionId: 'rt-s1', prompt: 'Use SQLite for the database.', cwd: repo, platformSource: 'opencode' })).handled).toBe(true);
    expect(runtime!.accumulator.getCounters().bufferedEvents).toBe(1);
    runtime!.accumulator.flush(scope.project_id, scope.checkout_id, 'rt-s1', 'manual');
    await runtime!.drain();
    expect(runtime!.accumulator.getCounters().bufferedEvents).toBe(0);
    const claim = await runtime!.store.getClaimCurrent('database', 'selected', { kind: 'project', project_id: scope.project_id, key: null });
    expect(claim?.object).toBe('SQLite');
    expect(claim?.trust_tier).toBe('solid');
  });

  it('setGlimmerRuntime installs a test runtime for the shared ingest seam', async () => {
    const runtime = createGlimmerRuntime({
      env: { ...process.env, GLIMMER_PROJECT_MEMORY: '1', GLIMMER_DATA_DIR: path.join(base, 'data2') },
      llm: new FakeLlm(), decision: new FakeDecision(),
    });
    expect(runtime).not.toBeNull();
    setGlimmerRuntime(runtime);
    expect(getGlimmerRuntime()).toBe(runtime);
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    const result = await ingestUserPrompt({ contentSessionId: 'rt-s2', prompt: 'Use SQLite.', cwd: repo, platformSource: 'opencode' });
    expect(result.handled).toBe(true);
    expect(runtime!.accumulator.getCounters().accepted).toBe(1);
  });
});
