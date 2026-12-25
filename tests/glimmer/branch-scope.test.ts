import { afterEach, describe, expect, it } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  DecisionEndpoint, DecisionResult, EnvelopeEvent,
  LlmEndpoint, LlmGenerateRequest, LlmGenerateResult, RouteQuestionResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import type { FlushBatch } from '../../src/services/glimmer/capture/types.js';
import { CaptureAccumulator } from '../../src/services/glimmer/capture/accumulator.js';
import {
  isValidEnvelopeEvent, normalizeV2Prompt, toEnvelope,
} from '../../src/services/glimmer/capture/envelope.js';
import {
  captureObservationEvent, captureUserPromptEvent,
} from '../../src/services/glimmer/capture/ingest.js';
import {
  getBranchResolutionFailures, resolveProject, type GitRunner,
} from '../../src/services/glimmer/capture/project-resolution.js';
import { BrainLoop, CLAIM_SCOPE_RULES } from '../../src/services/glimmer/brain/index.js';
import { CLAIM_TYPES } from '../../src/services/glimmer/brain/validate.js';
import { AskService } from '../../src/services/glimmer/ask/index.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';

const PROJECT = 'proj-branch-test';
const SESSION = 'session-branch-test';
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };
const globalScope: ScopeRef = { kind: 'global', project_id: null, key: null };
const branchScope = (key: string): ScopeRef => ({ kind: 'branch', project_id: PROJECT, key });
const checkoutScope = (key: string): ScopeRef => ({ kind: 'checkout', project_id: PROJECT, key });

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let checkoutId = '';

async function freshStore(): Promise<SqliteBrainStore> {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-branch-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  const root = path.join(tempDir, 'project');
  const res = await store.registerProject({
    root, git_common_dir: path.join(root, '.git'), project_id: PROJECT,
  });
  checkoutId = res.checkout_id;
  // The checkouts registry needs a branch for checkout-scope reads.
  await store.resolveCheckout({
    root, git_common_dir: path.join(root, '.git'), branch: 'experimental',
    head: 'a'.repeat(40), dirty_revision: 'x',
  });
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

let eventCounter = 0;
function makeEvent(overrides: Partial<EnvelopeEvent> = {}): EnvelopeEvent {
  eventCounter += 1;
  return {
    schema: 1,
    event_id: `branch-evt-${eventCounter}`,
    project_id: PROJECT,
    checkout_id: checkoutId,
    head: 'a'.repeat(40),
    branch: 'experimental',
    workspace_revision: 1,
    session_id: SESSION,
    sequence: eventCounter,
    agent: 'opencode',
    actor: 'user',
    kind: 'user_message',
    observed_at: '2026-12-25T08:00:00.000Z',
    content: 'hello',
    ...overrides,
  };
}

function batchOf(events: EnvelopeEvent[]): FlushBatch {
  return {
    project_id: PROJECT, checkout_id: checkoutId, session_id: SESSION,
    events, reason: 'manual', flushed_at: '2026-12-25T08:01:00.000Z',
  };
}

class FakeDecision implements DecisionEndpoint {
  async classifyEvent(): Promise<DecisionResult> {
    return { action: 'PROCESS', functions: [], scores: {}, model: 'mock', schema_revision: 1, latency_ms: 1 };
  }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(): Promise<RouteQuestionResult> {
    return { route: 'current', confidence: 0.9, model: 'mock', schema_revision: 1, latency_ms: 1 };
  }
}

class FakeLlm implements LlmEndpoint {
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    if (req.role === 'writer') {
      const eventId = req.user.match(/event_id=(\S+)/)?.[1] ?? '';
      return {
        text: JSON.stringify({ claims: [{
          type: (this as unknown as { claimType?: string }).claimType ?? 'decision',
          subject: (this as unknown as { subject?: string }).subject ?? 'thing',
          predicate: (this as unknown as { predicate?: string }).predicate ?? 'is',
          value: 'yes', statement: 'The claim holds.', scope_kind: (this as unknown as { scopeKind?: string }).scopeKind ?? 'project',
          evidence_event_ids: [eventId],
        }] }),
        finish_reason: 'stop', latency_ms: 1,
      };
    }
    return {
      text: JSON.stringify({ verdicts: [{ claim_index: 0, verdict: 'supported', reason: 'Evidence states it.' }] }),
      finish_reason: 'stop', latency_ms: 1,
    };
  }
}

async function runClaim(s: SqliteBrainStore, input: {
  type: string; subject: string; predicate: string; scope_kind: string;
  branch?: string | null; actor?: EnvelopeEvent['actor']; kind?: string; tool?: EnvelopeEvent['tool'];
}): Promise<void> {
  const event = makeEvent({
    branch: input.branch === undefined ? 'experimental' : input.branch,
    actor: input.actor ?? 'user',
    kind: input.kind ?? 'user_message',
    ...(input.tool ? { tool: input.tool } : {}),
    content: `${input.subject} ${input.predicate} yes`,
  });
  const llm = new FakeLlm() as unknown as FakeLlm & { claimType: string; subject: string; predicate: string; scopeKind: string };
  llm.claimType = input.type; llm.subject = input.subject; llm.predicate = input.predicate; llm.scopeKind = input.scope_kind;
  const loop = new BrainLoop({ store: s, decision: new FakeDecision(), llm: llm as unknown as LlmEndpoint });
  const outcome = await loop.processFlushBatch(batchOf([event]));
  expect(outcome.committed).toBe(1);
}

function storedScope(s: SqliteBrainStore, subject: string, predicate: string) {
  const row = s.db.prepare(
    'SELECT scope_kind, scope_project_id, scope_key FROM memory_versions WHERE subject = ? AND predicate = ? ORDER BY recorded_at DESC, revision DESC LIMIT 1',
  ).get(subject, predicate) as { scope_kind: string; scope_project_id: string | null; scope_key: string | null } | undefined;
  return row ?? null;
}

// ---------------------------------------------------------------- capture

function gitRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'glimmer-branch-git-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 'glimmer@test.invalid');
  git('config', 'user.name', 'glimmer-test');
  writeFileSync(path.join(dir, 'file.txt'), 'one\n');
  git('add', '.');
  git('commit', '-m', 'initial');
  return dir;
}

describe('capture: envelope branch', () => {
  it('toEnvelope stamps branch from resolution, including detached null', () => {
    const raw = normalizeV2Prompt({ sessionID: 's1', prompt: { text: 'q' } })!;
    const base = {
      project_id: 'p1', checkout_id: 'c1', root: '/repo', git_common_dir: '/repo/.git',
      head: 'a'.repeat(40), dirty_revision: 'deadbeef'.repeat(8),
    };
    expect(toEnvelope(raw, { ...base, branch: 'feature/x' }).branch).toBe('feature/x');
    expect(toEnvelope(raw, { ...base, branch: null }).branch).toBeNull();
    expect('branch' in toEnvelope(raw, { ...base, branch: null })).toBe(true);
    expect(isValidEnvelopeEvent(toEnvelope(raw, { ...base, branch: null }))).toBe(true);
    expect(isValidEnvelopeEvent({ ...toEnvelope(raw, base), branch: 42 })).toBe(false);
  });

  it('real git repo: branch stamped on a branch, null when detached', async () => {
    if (spawnSync('git', ['--version']).status !== 0) return;
    const dir = gitRepo();
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
      git('checkout', '-b', 'experimental');
      const onBranch = await resolveProject(dir);
      expect(onBranch?.branch).toBe('experimental');
      const raw = normalizeV2Prompt({ sessionID: 's-git', prompt: { text: 'decide' } })!;
      expect(toEnvelope(raw, onBranch!).branch).toBe('experimental');

      git('checkout', '--detach', 'HEAD');
      const detached = await resolveProject(dir);
      expect(detached?.branch).toBeNull();
      expect(toEnvelope(raw, detached!).branch).toBeNull();

      // End-to-end through both ingest normalizer paths on the branch.
      git('checkout', 'experimental');
      const accumulator = new CaptureAccumulator();
      const env = { GLIMMER_PROJECT_MEMORY: '1' };
      const user = await captureUserPromptEvent(
        { contentSessionId: 'cap-user', prompt: 'Use SQLite', cwd: dir },
        { env, accumulator },
      );
      expect(user).toMatchObject({ handled: true, captured: true });
      expect((user as { event: EnvelopeEvent }).event.branch).toBe('experimental');
      const obs = await captureObservationEvent(
        { contentSessionId: 'cap-obs', toolName: 'bash', toolResponse: 'ok', cwd: dir },
        { env, accumulator },
      );
      expect((obs as { event: EnvelopeEvent }).event.branch).toBe('experimental');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('branch lookup failure stamps null and counts, never guesses main', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'glimmer-branch-fail-'));
    try {
      const failing: GitRunner = (args) => {
        if (args.includes('--git-common-dir')) return { status: 0, stdout: '/repo/.git\n' };
        if (args.includes('--show-toplevel')) return { status: 0, stdout: '/repo\n' };
        if (args.includes('--show-current')) return { status: 1, stdout: '' };
        if (args.includes('HEAD')) return { status: 0, stdout: `${'b'.repeat(40)}\n` };
        if (args.includes('--porcelain')) return { status: 0, stdout: '' };
        return { status: 1, stdout: '' };
      };
      const before = getBranchResolutionFailures();
      const resolved = await resolveProject(dir, { gitRunner: failing });
      expect(resolved?.branch).toBeNull();
      expect(getBranchResolutionFailures()).toBe(before + 1);

      const detached: GitRunner = (args) => {
        if (args.includes('--show-current')) return { status: 0, stdout: '\n' };
        return failing(args);
      };
      expect((await resolveProject(dir, { gitRunner: detached }))?.branch).toBeNull();
      expect(getBranchResolutionFailures()).toBe(before + 1); // detached is not a failure
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- brain

describe('brain scope rule', () => {
  it('CLAIM_SCOPE_RULES is exhaustive over CLAIM_TYPES', () => {
    expect(Object.keys(CLAIM_SCOPE_RULES).sort()).toEqual([...CLAIM_TYPES].sort());
  });

  it('durable intent -> project; global only for requirement/preference under the guard', async () => {
    const s = await freshStore();
    await runClaim(s, { type: 'decision', subject: 'database', predicate: 'uses', scope_kind: 'checkout' });
    expect(storedScope(s, 'database', 'uses')).toMatchObject({ scope_kind: 'project', scope_key: null });
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('yes');
    // Project claims are visible from any branch / checkout of the project.
    expect((await s.getClaimCurrent('database', 'uses', branchScope('main')))?.object).toBe('yes');

    await runClaim(s, { type: 'requirement', subject: 'editor', predicate: 'theme', scope_kind: 'global' });
    expect(storedScope(s, 'editor', 'theme')).toMatchObject({ scope_kind: 'global', scope_project_id: null });
    expect((await s.getClaimCurrent('editor', 'theme', projectScope))?.object).toBe('yes');

    // Guard: a subject naming the project is not a machine/user fact.
    await runClaim(s, { type: 'requirement', subject: PROJECT, predicate: 'theme', scope_kind: 'global' });
    expect(storedScope(s, PROJECT, 'theme')).toMatchObject({ scope_kind: 'project' });

    await runClaim(s, { type: 'preference', subject: 'language', predicate: 'prefers', scope_kind: 'global' });
    expect(storedScope(s, 'language', 'prefers')).toMatchObject({ scope_kind: 'global' });

    // No global exception for constraint / decision.
    await runClaim(s, { type: 'constraint', subject: 'database', predicate: 'forbids', scope_kind: 'global' });
    expect(storedScope(s, 'database', 'forbids')).toMatchObject({ scope_kind: 'project' });
    await runClaim(s, { type: 'decision', subject: 'cache', predicate: 'uses', scope_kind: 'global' });
    expect(storedScope(s, 'cache', 'uses')).toMatchObject({ scope_kind: 'project' });
  });

  it('implementation/observation/failure/experiment -> checkout, invisible from project and other branches', async () => {
    const s = await freshStore();
    for (const type of ['implementation', 'observation', 'experiment'] as const) {
      await runClaim(s, { type, subject: `work-${type}`, predicate: 'done', scope_kind: 'project' });
      expect(storedScope(s, `work-${type}`, 'done')).toMatchObject({ scope_kind: 'checkout', scope_key: checkoutId });
      expect(await s.getClaimCurrent(`work-${type}`, 'done', projectScope)).toBeNull();
      expect(await s.getClaimCurrent(`work-${type}`, 'done', branchScope('experimental'))).toBeNull();
      expect((await s.getClaimCurrent(`work-${type}`, 'done', checkoutScope(checkoutId)))?.object).toBe('yes');
    }
    await runClaim(s, {
      type: 'failure', subject: 'test:src/x.test.ts', predicate: 'status', scope_kind: 'project',
      actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'failure', tool_use_id: 'tu-1' },
    });
    expect(storedScope(s, 'test:src/x.test.ts', 'status')).toMatchObject({ scope_kind: 'checkout', scope_key: checkoutId });
    expect(await s.getClaimCurrent('test:src/x.test.ts', 'status', projectScope)).toBeNull();

    // Detached HEAD: implementation-ish claims still land in checkout.
    await runClaim(s, { type: 'implementation', subject: 'detached-work', predicate: 'done', scope_kind: 'project', branch: null });
    expect(storedScope(s, 'detached-work', 'done')).toMatchObject({ scope_kind: 'checkout', scope_key: checkoutId });
  });

  it('proposal/question -> branch when present, project when detached', async () => {
    const s = await freshStore();
    await runClaim(s, { type: 'proposal', subject: 'cache', predicate: 'proposal', scope_kind: 'project' });
    expect(storedScope(s, 'cache', 'proposal')).toMatchObject({ scope_kind: 'branch', scope_key: 'experimental' });
    expect((await s.getClaimCurrent('cache', 'proposal', branchScope('experimental')))?.object).toBe('yes');
    expect(await s.getClaimCurrent('cache', 'proposal', branchScope('main'))).toBeNull();
    expect(await s.getClaimCurrent('cache', 'proposal', projectScope)).toBeNull();

    await runClaim(s, { type: 'question', subject: 'api', predicate: 'question', scope_kind: 'project' });
    expect(storedScope(s, 'api', 'question')).toMatchObject({ scope_kind: 'branch', scope_key: 'experimental' });

    await runClaim(s, { type: 'proposal', subject: 'detached-proposal', predicate: 'proposal', scope_kind: 'project', branch: null });
    expect(storedScope(s, 'detached-proposal', 'proposal')).toMatchObject({ scope_kind: 'project', scope_key: null });
  });

  it('remaining types default to project; writer checkout/branch needs tool evidence', async () => {
    const s = await freshStore();
    await runClaim(s, {
      type: 'procedure', subject: 'deploy', predicate: 'steps', scope_kind: 'checkout',
      actor: 'tool', kind: 'tool_result', tool: { name: 'bash', status: 'success', tool_use_id: 'tu-2' },
    });
    expect(storedScope(s, 'deploy', 'steps')).toMatchObject({ scope_kind: 'checkout', scope_key: checkoutId });

    await runClaim(s, { type: 'procedure', subject: 'release', predicate: 'steps', scope_kind: 'checkout' });
    expect(storedScope(s, 'release', 'steps')).toMatchObject({ scope_kind: 'project' });

    await runClaim(s, {
      type: 'issue', subject: 'login', predicate: 'bug', scope_kind: 'branch',
      actor: 'tool', kind: 'tool_result', tool: { name: 'bash', status: 'success', tool_use_id: 'tu-3' },
    });
    expect(storedScope(s, 'login', 'bug')).toMatchObject({ scope_kind: 'branch', scope_key: 'experimental' });

    for (const [type, subject] of [['discovery', 'docs'], ['task', 'todo'], ['milestone', 'v1']] as const) {
      await runClaim(s, { type, subject, predicate: 'state', scope_kind: 'checkout' });
      expect(storedScope(s, subject, 'state')).toMatchObject({ scope_kind: 'project' });
    }
  });
});

// ---------------------------------------------------------------- ask

class AskLlm implements LlmEndpoint {
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const entries: { id: string; body: string }[] = [];
    for (const line of req.user.split('\n')) {
      const m = line.match(/- \[SOURCE id=(\S+) kind=(\S+)[^\]]*\] (.*)/);
      if (m) entries.push({ id: m[1]!, body: m[3]! });
    }
    return {
      text: JSON.stringify({
        answer: `Selected: ${entries.map((e) => e.body).join(' ')}`,
        used_source_ids: entries.map((e) => e.id), limitations: [],
      }),
      finish_reason: 'stop', latency_ms: 1,
    };
  }
}

describe('ask branch scoping', () => {
  it('branch and checkout claims are visible only from their own branch/checkout; project claims everywhere', async () => {
    const s = await freshStore();
    const rootMain = path.join(tempDir!, 'main-work');
    const rootExp = path.join(tempDir!, 'exp-work');
    // Same git_common_dir freshStore registered PROJECT under, so both
    // new roots enrol as checkouts of the same project.
    const gitCommon = path.join(tempDir!, 'project', '.git');
    const mainRes = await s.registerProject({ root: rootMain, git_common_dir: gitCommon, project_id: PROJECT });
    const expRes = await s.registerProject({ root: rootExp, git_common_dir: gitCommon });
    expect(expRes.project_id).toBe(PROJECT);
    await s.resolveCheckout({ root: rootMain, git_common_dir: gitCommon, branch: 'main', head: 'a'.repeat(40), dirty_revision: 'm' });
    await s.resolveCheckout({ root: rootExp, git_common_dir: gitCommon, branch: 'experimental', head: 'b'.repeat(40), dirty_revision: 'e' });

    let key = 0;
    const seed = async (input: { subject: string; predicate: string; object: string; statement: string; scope: ScopeRef }) => {
      key += 1;
      await s.commitTransaction({
        idempotency_key: `branch-ask-${key}`, expected_revisions: [],
        ops: [{ kind: 'create', claim: { ...input, trust_tier: 'solid', lifecycle: 'active' } }],
        actor: 'test',
      });
      const row = s.db.prepare(
        'SELECT memory_id FROM memory_versions WHERE subject = ? AND predicate = ? AND object = ?',
      ).get(input.subject, input.predicate, input.object) as { memory_id: string };
      return row.memory_id;
    };
    const projectClaim = await seed({ subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'We use SQLite for the brain store.', scope: projectScope });
    const branchMain = await seed({ subject: 'cache', predicate: 'backend', object: 'redis', statement: 'On main the cache backend is redis.', scope: branchScope('main') });
    const branchExp = await seed({ subject: 'cache', predicate: 'backend', object: 'memcached', statement: 'On experimental the cache backend is memcached.', scope: branchScope('experimental') });
    const checkoutExp = await seed({ subject: 'build', predicate: 'target', object: 'exp-target', statement: 'The experimental checkout builds exp-target.', scope: checkoutScope(expRes.checkout_id) });
    const checkoutMain = await seed({ subject: 'build', predicate: 'target', object: 'main-target', statement: 'The main checkout builds main-target.', scope: checkoutScope(mainRes.checkout_id) });

    // Store-level visibility (fail-closed).
    expect((await s.getClaimCurrent('cache', 'backend', branchScope('experimental')))?.id).toBe(branchExp);
    expect((await s.getClaimCurrent('cache', 'backend', branchScope('main')))?.id).toBe(branchMain);
    expect(await s.getClaimCurrent('cache', 'backend', projectScope)).toBeNull();
    expect((await s.getClaimCurrent('build', 'target', checkoutScope(expRes.checkout_id)))?.id).toBe(checkoutExp);
    expect((await s.getClaimCurrent('build', 'target', checkoutScope(mainRes.checkout_id)))?.id).toBe(checkoutMain);

    const askFrom = (checkout_id: string, branch: string) => new AskService({
      store: s, llm: new AskLlm(), decision: new FakeDecision(),
      resolveScope: () => ({ project_id: PROJECT, checkout_id, root: tempDir!, branch, head: 'a'.repeat(40), workspaceRevision: 'rev' }),
      discoverFiles: () => [],
      config: { maxRounds: 2, maxToolCalls: 6, maxGraphHops: 2, pollIntervalMs: 10, deadlineMs: 50 },
      nowMs: () => Date.now(), sleepMs: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
    const question = 'What cache backend and build target do we use?';

    const fromExp = await askFrom(expRes.checkout_id, 'experimental').ask({ question });
    const expIds = fromExp.sources.map((x) => x.id);
    expect(expIds).toContain(projectClaim);
    expect(expIds).toContain(branchExp);
    expect(expIds).toContain(checkoutExp);
    expect(expIds).not.toContain(branchMain);
    expect(expIds).not.toContain(checkoutMain);
    expect(fromExp.answer).toContain('memcached');
    expect(fromExp.answer).not.toContain('redis');

    const fromMain = await askFrom(mainRes.checkout_id, 'main').ask({ question });
    const mainIds = fromMain.sources.map((x) => x.id);
    expect(mainIds).toContain(projectClaim);
    expect(mainIds).toContain(branchMain);
    expect(mainIds).toContain(checkoutMain);
    expect(mainIds).not.toContain(branchExp);
    expect(mainIds).not.toContain(checkoutExp);
  });
});
