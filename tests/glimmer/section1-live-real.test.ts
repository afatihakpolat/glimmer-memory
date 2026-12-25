/**
 * Section-1 LIVE (unit 20): real endpoints only, no fakes.
 *
 * Temp git repo + worktree + merge + driver script through the real
 * composition (`createGlimmerRuntime` with the configured :4000
 * decisions head and :8104 LLM — no `decision`/`llm` injections),
 * isolated `GLIMMER_DATA_DIR` / `CLAUDE_MEM_DATA_DIR` under a temp
 * dir. Probes both endpoints first: when down, records a skip with
 * the reason; when up, every stage assertion fails loudly.
 *
 * Exercises the F1 flush barrier (asks flush pending capture instead
 * of polling a 2 s watermark) and the F2 ask-pollution guards (ask
 * traffic must create zero memories).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AskResponse, ScopeRef } from '../../src/services/glimmer/contracts.js';
import {
  createGlimmerRuntime, resetGlimmerRuntimeForTests,
  type GlimmerRuntime,
} from '../../src/services/glimmer/index.js';
import {
  ingestObservation, ingestUserPrompt,
} from '../../src/services/worker/http/shared.js';

const DECISIONS_BASE = 'http://127.0.0.1:4000/v1';
const LLM_BASE = 'http://127.0.0.1:8104/v1';
const QUESTION = 'Which database are we using and why?';
const HISTORY_QUESTION = 'Why did we move away from PostgreSQL?';

const ENV_KEYS = ['GLIMMER_PROJECT_MEMORY', 'GLIMMER_DATA_DIR', 'CLAUDE_MEM_DATA_DIR'] as const;
const savedEnv = new Map<string, string | undefined>(ENV_KEYS.map((k) => [k, process.env[k]]));

let base = '';
let repo = '';
let runtime: GlimmerRuntime | null = null;
let logLines: string[] = [];

function log(stage: string, data: unknown): void {
  const line = `[section1-live] ${stage} ${typeof data === 'string' ? data : JSON.stringify(data)}`;
  logLines.push(line);
  console.log(line);
}

async function probeEndpoints(): Promise<string | null> {
  try {
    const models = await (await fetch(`${DECISIONS_BASE}/models`, { signal: AbortSignal.timeout(5_000) })).json() as { data?: { id: string }[] };
    if (!models.data?.some((m) => m.id === 'gemini-decision-2')) return 'decisions endpoint up but gemini-decision-2 not listed';
  } catch (err) {
    return `decisions endpoint :4000 unreachable (${(err as Error).message})`;
  }
  try {
    const health = await fetch('http://127.0.0.1:8104/health', { signal: AbortSignal.timeout(5_000) });
    if (!health.ok) return `LLM endpoint :8104 health HTTP ${health.status}`;
    const models = await (await fetch(`${LLM_BASE}/models`, { signal: AbortSignal.timeout(5_000) })).json() as { data?: { id: string }[] };
    if (!models.data?.some((m) => m.id === 'muse-glimmer-1.5-30b')) return 'LLM endpoint up but muse-glimmer-1.5-30b not listed';
  } catch (err) {
    return `LLM endpoint :8104 unreachable (${(err as Error).message})`;
  }
  return null;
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

function writeConfig(dir: string, driver: string): void {
  writeFileSync(path.join(dir, 'config', 'db.toml'),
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

function runDriverScript(cwd: string): string {
  const result = spawnSync('node', [path.join(cwd, 'scripts', 'report-driver.mjs')], { encoding: 'utf8' });
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

interface FoundClaim {
  id: string;
  version_id: string;
  subject: string;
  predicate: string;
  object: string;
  statement: string;
  scope: ScopeRef;
  lifecycle: string;
}

async function findClaims(text: string): Promise<FoundClaim[]> {
  const resolved = await runtime!.resolveScope(repo);
  const scopes: ScopeRef[] = [
    { kind: 'project', project_id: resolved.project_id, key: null },
    { kind: 'checkout', project_id: resolved.project_id, key: resolved.checkout_id },
  ];
  const byId = new Map<string, FoundClaim>();
  for (const scope of scopes) {
    for (const hit of await runtime!.store.searchText(text, scope, 20)) {
      const version = await runtime!.store.getClaimVersion(hit.version_id);
      if (version && !byId.has(version.claim_id)) {
        byId.set(version.claim_id, {
          id: version.claim_id, version_id: version.id, subject: version.subject,
          predicate: version.predicate, object: version.object, statement: version.statement,
          scope: version.scope, lifecycle: version.lifecycle,
        });
      }
    }
  }
  return [...byId.values()];
}

function memoryCount(): number {
  return (runtime!.store as unknown as { db: { prepare: (sql: string) => { get: () => { n: number } } } })
    .db.prepare('SELECT COUNT(*) AS n FROM memories').get().n;
}

async function timedAsk(question: string, cwd: string, mode?: 'current' | 'history'): Promise<AskResponse> {
  const started = Date.now();
  const res = await runtime!.ask(mode ? { question, mode } : { question }, cwd);
  log(`ask ${mode ?? 'current'} cwd=${path.basename(cwd)} latency_ms=${Date.now() - started}`, {
    status: res.status, sources: res.sources.map((s) => `${s.id}@${s.locator}`), limitations: res.limitations,
  });
  return res;
}

async function askUntil(label: string, question: string, cwd: string, mode: 'current' | 'history' | undefined, predicate: (r: AskResponse) => boolean, attempts = 3): Promise<AskResponse> {
  let last: AskResponse | null = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    last = await timedAsk(question, cwd, mode);
    if (predicate(last)) {
      log(`askUntil ${label} ok attempt=${attempt}`);
      return last;
    }
    log(`askUntil ${label} predicate failed attempt=${attempt} answer=${last.answer.slice(0, 240)}`);
  }
  return last!;
}

/** Real synthesis is nondeterministic in which eligible sources it
 *  cites, so restart-repeat first tries exact citation-signature
 *  equality; falling back to identity of the decision claim ids and
 *  the live-file fingerprint (the citations that carry the stage's
 *  semantics), never prose. */
async function repeatUntilExact(label: string, first: AskResponse, question: string, cwd: string, mode: 'current' | 'history' | undefined): Promise<AskResponse> {
  const target = citationSignature(first);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await timedAsk(question, cwd, mode);
    if (citationSignature(res).join('\n') === target.join('\n')) {
      log(`restart-repeat ${label} exact attempt=${attempt}`);
      return res;
    }
    log(`restart-repeat ${label} signature differs attempt=${attempt} got=${citationSignature(res).join(' ; ')} want=${target.join(' ; ')}`);
  }
  const last = await timedAsk(question, cwd, mode);
  const decisionIds = (res: AskResponse) => res.sources.filter((s) => (s.kind === 'claim' || s.kind.startsWith('claim:')) && s.scope.kind === 'project').map((s) => s.id).sort();
  const liveSigs = (res: AskResponse) => res.sources.filter((s) => s.kind === 'live_file').map((s) => `${s.locator}|${s.revision ?? ''}`).sort();
  log(`restart-repeat ${label} semantic fallback decisionIds=${decisionIds(last)} live=${liveSigs(last)}`);
  expect(decisionIds(last)).toEqual(decisionIds(first));
  expect(liveSigs(last)).toEqual(liveSigs(first));
  return last;
}

const liveSource = (res: AskResponse) => res.sources.find((s) => s.locator.startsWith('config/db.toml'));
const citationSignature = (res: AskResponse) => res.sources.map((s) => `${s.id}|${s.locator}|${s.revision ?? ''}`).sort();

async function cleanup(): Promise<void> {
  runtime?.close();
  runtime = null;
  resetGlimmerRuntimeForTests();
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (base) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try { rmSync(base, { recursive: true, force: true }); break; }
      catch { await new Promise((r) => setTimeout(r, 200)); }
    }
    base = '';
  }
}

afterEach(cleanup);

describe('Section 1 live (real :4000 decisions + :8104 LLM)', () => {
  it('configured vs selected, worktree isolation, merge, history, restart-repeat, ask pollution', async () => {
    const downReason = await probeEndpoints();
    if (downReason) {
      log('skip', downReason);
      console.log(`[section1-live] endpoints down — skipped: ${downReason}`);
      return;
    }
    log('endpoints', 'up: :4000 gemini-decision-2, :8104 muse-glimmer-1.5-30b');

    base = mkdtempSync(path.join(tmpdir(), 'glimmer-section1-live-'));
    repo = path.join(base, 'main');
    mkdirSync(path.join(repo, 'config'), { recursive: true });
    git(['init', '-b', 'main'], repo);
    writeConfig(repo, 'postgresql');
    writeDriverScript();
    git(['add', '.'], repo);
    git(['commit', '-m', 'A: initial database configuration'], repo);
    expect(runDriverScript(repo)).toBe('driver=postgresql');

    process.env.GLIMMER_PROJECT_MEMORY = '1';
    process.env.GLIMMER_DATA_DIR = path.join(base, 'data');
    process.env.CLAUDE_MEM_DATA_DIR = path.join(base, 'claude-data');
    runtime = createGlimmerRuntime({ env: { ...process.env } });
    expect(runtime).not.toBeNull();
    log('runtime', `dataDir=${process.env.GLIMMER_DATA_DIR}`);

    // ---- Stage A: Codex accepts PostgreSQL + config-read tool evidence.
    const stageAPrompts = [
      'I accept PostgreSQL for the database. We selected PostgreSQL for the database because it is the established production-grade database for this project.',
      'I accept PostgreSQL for the database. Decision: use PostgreSQL for the database, because it is the established production-grade database for this project.',
      'Decision: we selected PostgreSQL for the database because it is the established production-grade database for this project. I accept PostgreSQL.',
    ];
    let postgresClaims: FoundClaim[] = [];
    for (let attempt = 0; attempt < stageAPrompts.length; attempt++) {
      const session = `codex-s1-live-${attempt}`;
      expect((await ingestUserPrompt({ contentSessionId: session, prompt: stageAPrompts[attempt]!, cwd: repo, platformSource: 'codex' })).captured).toBe(true);
      expect((await ingestObservation({
        contentSessionId: session, toolName: 'Read',
        toolResponse: '# database driver selection\n[database]\ndatabase_driver = "postgresql"',
        cwd: repo, platformSource: 'codex', toolUseId: `tu-config-a-${attempt}`,
      })).ok).toBe(true);
      await runtime!.flushPending();
      postgresClaims = await findClaims('PostgreSQL');
      log(`stageA attempt=${attempt}`, postgresClaims.map((c) => ({ id: c.id, predicate: c.predicate, object: c.object, scope: c.scope.kind, lifecycle: c.lifecycle, statement: c.statement })));
      const hasProject = postgresClaims.some((c) => c.scope.kind === 'project' && /postgres/i.test(c.object));
      const hasCheckout = postgresClaims.some((c) => c.scope.kind === 'checkout' && /postgres/i.test(c.object));
      if (hasProject && hasCheckout) break;
    }
    expect(postgresClaims.length).toBeGreaterThanOrEqual(2);
    const stageADecision = postgresClaims.find((c) => c.scope.kind === 'project' && /postgres/i.test(c.object));
    const stageAImpl = postgresClaims.find((c) => c.scope.kind === 'checkout' && /postgres/i.test(c.object));
    expect(stageADecision).toBeDefined();
    expect(stageAImpl).toBeDefined();
    log('stageA', { decision: stageADecision!.id, implementation: stageAImpl!.id, memoryCount: memoryCount() });

    // ---- Stage B: OpenCode switches to SQLite; implementation unchanged.
    const switchPrompts = [
      'Switch to SQLite because the tool now runs locally for one person. This replaces the earlier PostgreSQL decision.',
      'Decision: switch from PostgreSQL to SQLite because the tool now runs locally for one person. Supersede the PostgreSQL decision with SQLite.',
      'We are switching the database from PostgreSQL to SQLite because the tool now runs locally for one person. SQLite replaces PostgreSQL as the selected database.',
    ];
    let sqliteClaims: FoundClaim[] = [];
    for (let attempt = 0; attempt < switchPrompts.length; attempt++) {
      const session = `opencode-s1-live-${attempt}`;
      expect((await ingestUserPrompt({ contentSessionId: session, prompt: switchPrompts[attempt]!, cwd: repo, platformSource: 'opencode' })).captured).toBe(true);
      await runtime!.flushPending();
      sqliteClaims = await findClaims('SQLite');
      const superseded = await findClaims('PostgreSQL');
      log(`stageB attempt=${attempt}`, {
        sqlite: sqliteClaims.map((c) => ({ id: c.id, object: c.object, lifecycle: c.lifecycle })),
        supersededPostgres: superseded.filter((c) => c.lifecycle === 'superseded').map((c) => c.id),
      });
      const hasSqlite = sqliteClaims.some((c) => /sqlite/i.test(c.object) && c.lifecycle === 'active');
      const hasSupersede = superseded.some((c) => c.id === stageADecision!.id && c.lifecycle === 'superseded');
      if (hasSqlite && hasSupersede) break;
    }
    const stageBDecision = sqliteClaims.find((c) => /sqlite/i.test(c.object) && c.lifecycle === 'active');
    expect(stageBDecision).toBeDefined();
    const oldDecisionNow = await runtime!.store.getClaimVersion(stageADecision!.id);
    expect(oldDecisionNow?.lifecycle).toBe('superseded');
    const implAfter = (await findClaims('PostgreSQL')).find((c) => c.scope.kind === 'checkout' && /postgres/i.test(c.object));
    expect(implAfter?.id).toBe(stageAImpl!.id);
    log('stageB', { selected: stageBDecision!.id, superseded: stageADecision!.id, implementationUnchanged: stageAImpl!.id });

    // ---- Stage C: configured=postgresql (live), selected=sqlite, migration outstanding.
    const current = await askUntil('configured-vs-selected', QUESTION, repo, undefined, (res) =>
      res.status === 'answered'
      && res.answer.toLowerCase().includes('sqlite')
      && res.answer.toLowerCase().includes('postgres')
      && res.sources.some((s) => s.id === stageBDecision!.id)
      && !!liveSource(res) && !!liveSource(res)!.revision
      // Migration outstanding, in the real model's own wording: a
      // mismatch between selected and live-configured state.
      && /migration|outstanding|differs|conflict|still (shows|sets)|not (yet )?(updated|changed)|no evidence confirms/i.test(`${res.answer} ${res.limitations.join(' ')}`));
    expect(current.answer.toLowerCase()).toContain('sqlite');
    expect(current.answer.toLowerCase()).toContain('postgres');
    expect(liveSource(current)!.revision).toBeTruthy();
    log('stageC', { answer: current.answer, sourceIds: current.sources.map((s) => s.id) });

    // ---- Stage D: experimental worktree sees sqlite; main still postgresql.
    const experimental = path.join(base, 'experimental');
    git(['worktree', 'add', '-b', 'experimental', experimental], repo);
    writeConfig(experimental, 'sqlite');
    const expAsk = await askUntil('experimental-worktree', QUESTION, experimental, undefined, (res) =>
      res.answer.toLowerCase().includes('sqlite') && !!liveSource(res));
    expect(expAsk.answer.toLowerCase()).toContain('sqlite');
    const mainAsk = await askUntil('main-unchanged', QUESTION, repo, undefined, (res) =>
      res.answer.toLowerCase().includes('postgres') && !!liveSource(res));
    expect(mainAsk.answer.toLowerCase()).toContain('postgres');
    log('stageD', { experimental: expAsk.answer, main: mainAsk.answer });

    // ---- Stage E: merge, ingest driver output, main configured=sqlite.
    git(['add', '.'], experimental);
    git(['commit', '-m', 'experimental: switch configured driver to sqlite'], experimental);
    git(['merge', '--no-ff', 'experimental', '-m', 'merge experimental driver switch'], repo);
    expect(runDriverScript(repo)).toBe('driver=sqlite');
    expect((await ingestObservation({
      contentSessionId: 'merge-s1-live', toolName: 'Bash',
      toolResponse: runDriverScript(repo), cwd: repo, platformSource: 'opencode', toolUseId: 'tu-driver-merged',
    })).ok).toBe(true);
    await runtime!.flushPending();
    const mergedAsk = await askUntil('merged-configured', QUESTION, repo, undefined, (res) =>
      res.answer.toLowerCase().includes('sqlite') && !!liveSource(res));
    expect(mergedAsk.answer.toLowerCase()).toContain('sqlite');
    expect(liveSource(mergedAsk)!.revision).toBeTruthy();
    log('stageE', { answer: mergedAsk.answer, limitations: mergedAsk.limitations });

    // ---- Stage F: history -> supersede chain.
    const history = await askUntil('history', HISTORY_QUESTION, repo, 'history', (res) =>
      res.sources.some((s) => s.id === stageADecision!.id)
      && res.sources.some((s) => s.id === stageBDecision!.id)
      && res.answer.toLowerCase().includes('postgres')
      && res.answer.toLowerCase().includes('sqlite'));
    expect(history.sources.map((s) => s.id)).toContain(stageADecision!.id);
    expect(history.sources.map((s) => s.id)).toContain(stageBDecision!.id);
    log('stageF', { answer: history.answer });

    // ---- Stage G: restart, repeat asks compare claim ids + citations.
    const firstCurrent = await timedAsk(QUESTION, repo);
    const firstHistory = await timedAsk(HISTORY_QUESTION, repo, 'history');
    expect(firstCurrent.status).toBe('answered');
    expect(firstHistory.sources.map((s) => s.id)).toContain(stageADecision!.id);
    const countBeforeRestart = memoryCount();
    log('pre-restart', { memoryCount: countBeforeRestart, currentCitations: citationSignature(firstCurrent), historyCitations: citationSignature(firstHistory) });

    runtime!.close();
    runtime = createGlimmerRuntime({ env: { ...process.env, GLIMMER_PROJECT_MEMORY: '1', GLIMMER_DATA_DIR: path.join(base, 'data') } });
    expect(runtime).not.toBeNull();
    const repeatCurrent = await repeatUntilExact('current', firstCurrent, QUESTION, repo, undefined);
    const repeatHistory = await repeatUntilExact('history', firstHistory, HISTORY_QUESTION, repo, 'history');
    expect(repeatCurrent.status).toBe(firstCurrent.status);
    expect(repeatHistory.sources.map((s) => s.id)).toContain(stageADecision!.id);
    log('post-restart', { currentCitations: citationSignature(repeatCurrent), historyCitations: citationSignature(repeatHistory) });

    // ---- Pollution: ask traffic creates zero memories.
    const countBeforePollution = memoryCount();
    expect((await ingestUserPrompt({
      contentSessionId: 'ask-pollution-live', prompt: 'Which database are we using and why? Use ask_project.', cwd: repo, platformSource: 'opencode',
    })).captured).toBe(true);
    expect((await ingestObservation({
      contentSessionId: 'ask-pollution-live', toolName: 'mcp__claude-mem__ask_project',
      toolResponse: '{"status":"answered","answer":"SQLite selected, postgresql configured"}',
      cwd: repo, platformSource: 'opencode', toolUseId: 'tu-ask-pollution-1',
    })).ok).toBe(true);
    expect((await ingestObservation({
      contentSessionId: 'ask-pollution-live', toolName: 'ask_project',
      toolResponse: '{"status":"answered"}', cwd: repo, platformSource: 'opencode', toolUseId: 'tu-ask-pollution-2',
    })).ok).toBe(true);
    await runtime!.flushPending();
    await timedAsk(QUESTION, repo);
    const countAfterPollution = memoryCount();
    log('pollution', { before: countBeforePollution, after: countAfterPollution });
    expect(countAfterPollution).toBe(countBeforePollution);
    expect(countBeforePollution).toBe(countBeforeRestart);
  }, 900_000);
});
