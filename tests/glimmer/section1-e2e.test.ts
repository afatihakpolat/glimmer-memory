/**
 * Section-1 E2E (Glimmer-Scope-v2 §9 Phase 1 gate, fixture
 * tests/glimmer/fixtures/section1-scenario.md), deterministic-fake gate.
 *
 * Real temp git repo + real capture -> accumulator flush -> BrainLoop ->
 * SqliteBrainStore -> AskService -> freshness. Only the decision and LLM
 * endpoints are faked (test-local, keyed to fixture markers). No cloud;
 * no host ~/.claude-mem (runtime data dir is a temp dir, preload also
 * isolates CLAUDE_MEM_DATA_DIR).
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  DecisionEndpoint, DecisionRequest, DecisionResult, LlmEndpoint,
  LlmGenerateRequest, LlmGenerateResult, RouteQuestionResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import {
  createGlimmerRuntime, resetGlimmerRuntimeForTests,
  type GlimmerRuntime,
} from '../../src/services/glimmer/index.js';
import {
  ingestObservation, ingestUserPrompt,
} from '../../src/services/worker/http/shared.js';

const originalFlag = process.env.GLIMMER_PROJECT_MEMORY;
const originalDataDir = process.env.GLIMMER_DATA_DIR;

let base: string;
let repo: string;
let runtime: GlimmerRuntime | null = null;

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

function writeConfig(driver: string): void {
  writeFileSync(path.join(repo, 'config', 'db.toml'),
    `# database driver selection\n[database]\ndatabase_driver = "${driver}"\n`);
}

function writeDriverScript(): void {
  const dir = path.join(repo, 'scripts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'report-driver.mjs'), [
    "import { readFileSync } from 'node:fs';",
    "const text = readFileSync(new URL('../config/db.toml', import.meta.url), 'utf8');",
    "const m = /database_driver\\s*=\\s*\"([^\"]+)\"/.exec(text);",
    "console.log(`driver=${m ? m[1] : 'unknown'}`);",
    '',
  ].join('\n'));
}

function runDriverScript(): string {
  const result = spawnSync('node', [path.join(repo, 'scripts', 'report-driver.mjs')], { encoding: 'utf8' });
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

function parseEvents(user: string): { event_id: string; actor: string; content: string }[] {
  const events: { event_id: string; actor: string; content: string }[] = [];
  for (const block of user.split('\n---\n')) {
    const id = /event_id=(\S+)/.exec(block)?.[1];
    const actor = /actor=(\S+)/.exec(block)?.[1];
    const content = /content=(.*)/.exec(block)?.[1];
    if (id && actor && content !== undefined) events.push({ event_id: id, actor, content });
  }
  return events;
}

function parseClaimCount(user: string): number {
  const start = user.indexOf('CLAIMS TO JUDGE:');
  if (start < 0) return 0;
  const jsonStart = user.indexOf('[', start);
  let depth = 0;
  for (let i = jsonStart; i < user.length; i++) {
    if (user[i] === '[') depth++;
    if (user[i] === ']') { depth--; if (depth === 0) return JSON.parse(user.slice(jsonStart, i + 1)).length; }
  }
  return 0;
}

class FakeDecision implements DecisionEndpoint {
  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> {
    const relevant = req.event.actor === 'user' || req.event.actor === 'tool';
    return {
      action: relevant ? 'PROCESS' : 'IGNORE',
      functions: relevant ? ['decision'] : [], scores: relevant ? { decision: 0.9 } : {},
      model: 'fake-decision', schema_revision: 1, latency_ms: 1,
    };
  }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(req: { question: string }): Promise<RouteQuestionResult> {
    return {
      route: /\b(move|away from|history|previously|what changed)\b/i.test(req.question) ? 'history' : 'current',
      confidence: 0.9, model: 'fake-decision', schema_revision: 1, latency_ms: 1,
    };
  }
}

class FakeLlm implements LlmEndpoint {
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const text = req.role === 'writer' ? this.writer(req)
      : req.role === 'verifier' ? JSON.stringify({ verdicts: Array.from({ length: parseClaimCount(req.user) }, (_, i) => ({ claim_index: i, verdict: 'supported', reason: 'Fixture evidence states the claim.' })) })
      : this.researcher(req);
    return { text, finish_reason: 'stop', latency_ms: 1 };
  }

  private writer(req: LlmGenerateRequest): string {
    const events = parseEvents(req.user);
    const userEvent = events.find((e) => e.actor === 'user');
    const toolEvent = events.find((e) => e.actor === 'tool');
    const claims: unknown[] = [];
    if (userEvent && /accept.*postgres|postgres.*accept|postgresql/i.test(userEvent.content)
      && toolEvent && /postgres/i.test(toolEvent.content)) {
      claims.push({
        type: 'decision', subject: 'database', predicate: 'selected', value: 'PostgreSQL',
        statement: 'The user selected PostgreSQL for the database.',
        scope_kind: 'project', evidence_event_ids: [userEvent.event_id],
      });
      claims.push({
        type: 'implementation', subject: 'database', predicate: 'configured', value: 'PostgreSQL',
        statement: 'The configuration selects PostgreSQL for the database.',
        scope_kind: 'project', evidence_event_ids: [toolEvent.event_id],
      });
    } else if (userEvent && /switch to sqlite/i.test(userEvent.content)) {
      claims.push({
        type: 'decision', subject: 'database', predicate: 'selected', value: 'SQLite',
        statement: 'The user selected SQLite for the database because the tool now runs locally for one person.',
        scope_kind: 'project', evidence_event_ids: [userEvent.event_id], relation_hint: 'supersedes',
      });
    } else if (events.some((e) => /sk-[A-Za-z0-9]|REDACTED:API_KEY/.test(e.content))) {
      // The BrainLoop redacts credential-shaped spans before prompting, so
      // the writer only ever sees the marker — never the raw secret.
      const evidence = events.find((e) => /sk-[A-Za-z0-9]|REDACTED:API_KEY/.test(e.content))!;
      claims.push({
        type: 'decision', subject: 'test-service', predicate: 'key-state', value: 'configured',
        statement: 'The test service key is configured.',
        scope_kind: 'project', evidence_event_ids: [evidence.event_id],
      });
    }
    return JSON.stringify({ claims });
  }

  private researcher(req: LlmGenerateRequest): string {
    interface Src { id: string; kind: string; lifecycle: string | null; body: string; predicate: string; object: string }
    const entries: Src[] = [];
    for (const line of req.user.split('\n')) {
      const m = line.match(/- \[SOURCE id=(\S+) kind=(\S+)((?: (?:lifecycle|scope|locator)=\S+)*)\] ?(.*)/);
      if (!m) continue;
      const predicate = /predicate=(\S+)/.exec(m[4]!)?.[1] ?? '';
      const object = /object=([^\s\)]+)/.exec(m[4]!)?.[1] ?? '';
      entries.push({ id: m[1]!, kind: m[2]!, lifecycle: m[0].match(/lifecycle=(\S+)/)?.[1] ?? null, body: m[4]!, predicate, object });
    }
    const selected = entries.filter((e) => e.kind === 'claim' && e.predicate === 'selected' && e.lifecycle === 'active');
    const current = entries.filter((e) => e.kind === 'claim' && e.lifecycle === 'active');
    const live = entries.filter((e) => e.kind === 'live_file');
    const history = entries.filter((e) => e.kind === 'history' || (e.lifecycle !== null && e.lifecycle !== 'active'));
    const parts: string[] = [];
    if (selected.length) parts.push(`Selected (decision): ${selected.map((e) => e.body).join(' ')}`);
    else if (current.length) parts.push(`Selected (decision): ${current.map((e) => e.body).join(' ')}`);
    if (live.length) parts.push(`Configured (live file): ${live.map((e) => e.body).join(' ')}`);
    if (history.length) parts.push(`Historical (superseded): ${history.map((e) => e.body).join(' ')}`);
    if (!parts.length) parts.push('Observed: no eligible evidence.');
    const liveValue = live
      .map((e) => /database_driver\s*=\s*"([^"]+)"/.exec(e.body)?.[1])
      .find(Boolean);
    const selectedValue = selected[0]?.object;
    const limitations: string[] = [];
    if (liveValue && selectedValue && liveValue.toLowerCase() !== selectedValue.toLowerCase()) {
      limitations.push('migration_outstanding');
      parts.push('The migration is outstanding.');
    }
    return JSON.stringify({
      answer: parts.join(' '), used_source_ids: entries.map((e) => e.id), limitations,
    });
  }
}

async function ingestAndFlush(cwd: string, sessionId: string, actions: () => Promise<void>): Promise<void> {
  await actions();
  const scope = await runtime!.resolveScope(cwd);
  runtime!.accumulator.flush(scope.project_id, scope.checkout_id, sessionId, 'manual');
  await runtime!.drain();
}

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'glimmer-section1-'));
  repo = path.join(base, 'main');
  mkdirSync(path.join(repo, 'config'), { recursive: true });
  git(['init', '-b', 'main'], repo);
  writeConfig('postgresql');
  writeDriverScript();
  git(['add', '.'], repo);
  git(['commit', '-m', 'A: initial database configuration'], repo);
  process.env.GLIMMER_PROJECT_MEMORY = '1';
  process.env.GLIMMER_DATA_DIR = path.join(base, 'data');
  runtime = createGlimmerRuntime({
    env: { ...process.env },
    llm: new FakeLlm(), decision: new FakeDecision(),
  });
  expect(runtime).not.toBeNull();
});

afterEach(async () => {
  runtime?.close();
  runtime = null;
  resetGlimmerRuntimeForTests();
  if (originalFlag === undefined) delete process.env.GLIMMER_PROJECT_MEMORY;
  else process.env.GLIMMER_PROJECT_MEMORY = originalFlag;
  if (originalDataDir === undefined) delete process.env.GLIMMER_DATA_DIR;
  else process.env.GLIMMER_DATA_DIR = originalDataDir;
  // A linked worktree / just-closed SQLite file can briefly lock the tree on
  // Windows; retry the removal a few times instead of leaking temp dirs.
  for (let attempt = 0; attempt < 5; attempt++) {
    try { rmSync(base, { recursive: true, force: true }); break; }
    catch { await new Promise((r) => setTimeout(r, 150)); }
  }
});

describe('Section 1: PostgreSQL -> SQLite (deterministic fake gate)', () => {
  it('decision + implementation, supersede, configured vs selected, worktree, merge, history, restart', async () => {
    // 1. Codex accepts PostgreSQL; tool evidence inspects the config at A.
    await ingestAndFlush(repo, 'codex-s1', async () => {
      expect((await ingestUserPrompt({ contentSessionId: 'codex-s1', prompt: 'I accept PostgreSQL for the database.', cwd: repo, platformSource: 'codex' })).handled).toBe(true);
      expect((await ingestObservation({ contentSessionId: 'codex-s1', toolName: 'Read', toolResponse: 'database_driver = "postgresql"', cwd: repo, platformSource: 'codex', toolUseId: 'tu-config-a' })).ok).toBe(true);
    });
    const decisionA = await runtime!.store.getClaimCurrent('database', 'selected', { kind: 'project', project_id: (await runtime!.resolveScope(repo)).project_id, key: null });
    expect(decisionA?.object).toBe('PostgreSQL');
    expect(decisionA?.trust_tier).toBe('solid');
    // Task 13 scope rule: implementation claims are checkout-scoped.
    const resolvedA = await runtime!.resolveScope(repo);
    const checkoutScopeA: ScopeRef = { kind: 'checkout', project_id: resolvedA.project_id, key: resolvedA.checkout_id };
    const implA = await runtime!.store.getClaimCurrent('database', 'configured', checkoutScopeA);
    expect(implA?.object).toBe('PostgreSQL');
    expect(implA?.trust_tier).toBe('confirmed');

    // 2. OpenCode switches to SQLite (single-user local); implementation stays.
    await ingestAndFlush(repo, 'opencode-s1', async () => {
      expect((await ingestUserPrompt({ contentSessionId: 'opencode-s1', prompt: 'Switch to SQLite because the tool now runs locally for one person.', cwd: repo, platformSource: 'opencode' })).handled).toBe(true);
    });
    const decisionB = await runtime!.store.getClaimCurrent('database', 'selected', decisionA!.scope);
    expect(decisionB?.object).toBe('SQLite');
    expect(decisionB?.id).not.toBe(decisionA!.id);
    const oldVersion = await runtime!.store.getClaimVersion(decisionA!.id);
    expect(oldVersion?.lifecycle).toBe('superseded');
    const implB = await runtime!.store.getClaimCurrent('database', 'configured', checkoutScopeA);
    expect(implB?.id).toBe(implA!.id);
    expect(implB?.object).toBe('PostgreSQL');

    // 3. Ask (claude-code context): configured=postgresql (live), selected=sqlite, migration outstanding.
    const current = await runtime!.ask({ question: 'Which database are we using and why?' }, repo);
    expect(current.status).toBe('answered');
    expect(current.answer.toLowerCase()).toContain('selected');
    expect(current.answer.toLowerCase()).toContain('configured');
    expect(current.answer).toContain('SQLite');
    expect(current.answer).toContain('postgresql');
    expect(current.limitations).toContain('migration_outstanding');
    expect(current.sources.some((s) => s.id === decisionB!.id)).toBe(true);
    expect(current.sources.some((s) => s.locator.startsWith('config/db.toml'))).toBe(true);

    // 4. Experimental worktree sees sqlite; main still sees postgresql.
    const experimental = path.join(base, 'experimental');
    git(['worktree', 'add', '-b', 'experimental', experimental], repo);
    writeFileSync(path.join(experimental, 'config', 'db.toml'),
      '# database driver selection\n[database]\ndatabase_driver = "sqlite"\n');
    const expAsk = await runtime!.ask({ question: 'Which database are we using and why?' }, experimental);
    expect(expAsk.answer.toLowerCase()).toContain('configured');
    expect(expAsk.answer).toContain('sqlite');
    const mainAsk = await runtime!.ask({ question: 'Which database are we using and why?' }, repo);
    expect(mainAsk.answer).toContain('postgresql');

    // Merge experimental into main, run the driver script, re-ask main.
    git(['add', '.'], experimental);
    git(['commit', '-m', 'experimental: switch configured driver to sqlite'], experimental);
    git(['merge', '--no-ff', 'experimental', '-m', 'merge experimental driver switch'], repo);
    expect(runDriverScript()).toBe('driver=sqlite');
    const mergedAsk = await runtime!.ask({ question: 'Which database are we using and why?' }, repo);
    expect(mergedAsk.answer.toLowerCase()).toContain('configured');
    expect(mergedAsk.answer).toContain('sqlite');
    expect(mergedAsk.limitations).not.toContain('migration_outstanding');

    // 5. History: supersede chain, then restart and repeat identically.
    const history = await runtime!.ask({ question: 'Why did we move away from PostgreSQL?', mode: 'history' }, repo);
    expect(history.answer.toLowerCase()).toContain('historical');
    expect(history.answer).toContain('PostgreSQL');
    expect(history.answer).toContain('SQLite');
    expect(history.sources.some((s) => s.id === decisionA!.id)).toBe(true);

    const firstCurrent = await runtime!.ask({ question: 'Which database are we using and why?' }, repo);
    const firstHistory = await runtime!.ask({ question: 'Why did we move away from PostgreSQL?', mode: 'history' }, repo);

    runtime!.close();
    runtime = createGlimmerRuntime({
      env: { ...process.env, GLIMMER_PROJECT_MEMORY: '1', GLIMMER_DATA_DIR: path.join(base, 'data') },
      llm: new FakeLlm(), decision: new FakeDecision(),
    });
    expect(runtime).not.toBeNull();
    const repeatCurrent = await runtime!.ask({ question: 'Which database are we using and why?' }, repo);
    const repeatHistory = await runtime!.ask({ question: 'Why did we move away from PostgreSQL?', mode: 'history' }, repo);
    expect(repeatCurrent).toEqual(firstCurrent);
    expect(repeatHistory).toEqual(firstHistory);
  }, 60_000);

  it('canary: a credential-shaped event never reaches the store DB bytes', async () => {
    const secret = 'sk-FAKECANARY1234567890abcdef0123456789';
    await ingestAndFlush(repo, 'canary-s1', async () => {
      await ingestUserPrompt({ contentSessionId: 'canary-s1', prompt: `The test service key is ${secret}`, cwd: repo, platformSource: 'opencode' });
    });
    const evidenceRows = runtime!.store.db.prepare('SELECT locator, digest FROM evidence').all() as { locator: string; digest: string }[];
    expect(evidenceRows.length).toBeGreaterThan(0);
    for (const row of evidenceRows) {
      expect(row.digest).not.toContain('FAKECANARY');
      expect(row.locator).not.toContain('FAKECANARY');
    }
    const claims = runtime!.store.db.prepare('SELECT statement FROM memory_versions').all() as { statement: string }[];
    expect(claims.some((c) => c.statement.includes('FAKECANARY'))).toBe(false);
    runtime!.close();
    runtime = null;
    expect(existsSync(path.join(base, 'data', 'glimmer.db'))).toBe(true);
    const bytes = readFileSync(path.join(base, 'data', 'glimmer.db'));
    expect(bytes.includes(Buffer.from('FAKECANARY'))).toBe(false);
  }, 30_000);
});
