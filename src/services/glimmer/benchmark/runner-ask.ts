/**
 * Ask suite runner (unit 22): Glimmer AskService with real :4000/:8104
 * endpoints on a directly store-committed seed, plus a legacy 3-step
 * baseline executed against real legacy store classes.
 *
 * Legacy attempt (honest): the worker HTTP API (`/api/search`,
 * `/api/timeline`, `/api/observations/batch`) requires starting the
 * legacy worker, which would touch host ports/state. Instead the
 * benchmark executes the same three steps at store level against a
 * temp legacy DB: `SessionStore.storeObservation` seeding,
 * `SessionSearch.searchObservations` (step 1), a ±2 observation
 * window around the first hit from the store DB (step 2, timeline),
 * `SessionStore.getObservationsByIds` (step 3). Labeled `legacy
 * (store-level, worker HTTP bypassed)` everywhere.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadGlimmerConfig } from '../config.js';
import { AskService } from '../ask/index.js';
import type { ResolvedScope } from '../ask/types.js';
import { FreshnessService } from '../freshness/index.js';
import { SqliteBrainStore } from '../store/sqlite-brain-store.js';
import { DecisionsDecisionEndpoint, FallbackDecisionEndpoint, GenerativeDecisionEndpoint, OpenAiCompatibleEmbeddingsEndpoint, OpenAiCompatibleLlmEndpoint } from '../endpoints/index.js';
import type { AskSource, ScopeRef } from '../contracts.js';
import { ASK_QUESTIONS, ASK_SEED_CLAIMS, type AskQuestion, type AskSeedClaim } from './fixtures-ask.js';
import { fmtMs } from './metrics.js';

/** Claim keys superseded at seed time. Citing one as *current* is wrong. */
export const SUPERSEDED_KEYS = ['db_postgres_old', 'api_xml_old'] as const;

/**
 * Pure ask scoring (unit 22, §1 rubric). A question is correct iff every
 * expected claim id is among the cited claim sources; for every
 * non-history question (mode undefined = auto/current, or 'current'),
 * citing a superseded claim also fails the row. Only history questions
 * may cite superseded claims. Unknown questions pass only on status
 * `unknown` with no sources.
 */
export function scoreAskAnswer(
  q: AskQuestion,
  status: string,
  sources: AskSource[],
  expectedClaimIds: string[],
  supersededIds: ReadonlySet<string>,
): { correct: boolean; citationPrecision: number | null } {
  const citedClaimIds = sources.filter((s) => s.kind.startsWith('claim')).map((s) => s.id);
  if (q.expectUnknown) {
    return { correct: status === 'unknown' && sources.length === 0, citationPrecision: null };
  }
  const expectedOk = expectedClaimIds.every((id) => citedClaimIds.includes(id));
  const supersededOk = q.mode === 'history' || !citedClaimIds.some((id) => supersededIds.has(id));
  return {
    correct: expectedOk && supersededOk,
    citationPrecision: citedClaimIds.length === 0 ? null : citedClaimIds.filter((id) => expectedClaimIds.includes(id)).length / citedClaimIds.length,
  };
}

export interface AskRow {
  id: string; category: string; question: string; mode?: string;
  status: string; latencyMs: number; answerTokensApprox: number;
  citedClaimIds: string[]; expectedClaimIds: string[]; correct: boolean;
  citationPrecision: number | null; liveLocatorOk: boolean | null;
  limitations: string[]; answerPreview: string;
}

export interface LegacyRow {
  id: string; question: string; step1Ids: number[]; step1Ms: number;
  step2Ids: number[]; step2Ms: number; step3Ids: number[]; step3Ms: number;
  expectedIds: number[]; correct: boolean; hitAt5: boolean; tokensApprox: number;
}

function scopeFor(kind: AskSeedClaim['scopeKind'], projectId: string, checkoutId: string): ScopeRef {
  switch (kind) {
    case 'global': return { kind: 'global', project_id: null, key: null };
    case 'checkout': return { kind: 'checkout', project_id: projectId, key: checkoutId };
    case 'branch': return { kind: 'branch', project_id: projectId, key: 'main' };
    default: return { kind: 'project', project_id: projectId, key: null };
  }
}

function findClaimByStatement(store: SqliteBrainStore, statement: string): { id: string; version_id: string } {
  const row = (store as unknown as { db: { prepare: (sql: string) => { get: (...a: unknown[]) => unknown } } })
    .db.prepare('SELECT m.memory_id AS id, m.current_version_id AS version_id FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id WHERE v.statement = ? ORDER BY m.updated_at DESC, m.current_revision DESC, m.memory_id DESC LIMIT 1')
    .get(statement) as { id: string; version_id: string } | undefined;
  if (!row) throw new Error(`seed claim not found: ${statement.slice(0, 40)}`);
  return row;
}

function rgDiscoverFiles(query: string, root: string): string[] {
  const terms = query.toLowerCase().split(/[^a-z0-9_-]+/).filter((t) => t.length > 3);
  const found = new Set<string>();
  for (const term of terms) {
    const result = spawnSync('rg', ['-l', '--no-messages', '--glob', '!node_modules/**', '--glob', '!.git/**', '-e', term, root], { encoding: 'utf8', timeout: 5_000, maxBuffer: 256 * 1024, windowsHide: true });
    if (result.error || typeof result.stdout !== 'string') continue;
    for (const line of result.stdout.split(/\r?\n/)) {
      const absolute = line.trim(); if (!absolute) continue;
      const rel = path.relative(root, absolute);
      if (rel && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)) found.add(rel.replace(/\\/g, '/'));
      if (found.size >= 5) break;
    }
    if (found.size >= 5) break;
  }
  return [...found].slice(0, 5);
}

export interface SeededAskStore {
  base: string; repo: string; store: SqliteBrainStore;
  claimIds: Map<string, string>; resolved: ResolvedScope; askService: AskService;
}

export async function seedAskStore(env: NodeJS.ProcessEnv = process.env): Promise<SeededAskStore> {
  const base = mkdtempSync(path.join(tmpdir(), 'bench-ask-'));
  const repo = path.join(base, 'repo');
  mkdirSync(path.join(repo, 'config'), { recursive: true });
  writeFileSync(path.join(repo, 'config', 'db.toml'), '[database]\ndatabase_driver = "postgresql"\n');
  const store = new SqliteBrainStore(path.join(base, 'brain.db'));
  const resolution = await store.registerProject({ root: repo, git_common_dir: path.join(repo, '.git') });
  const claimIds = new Map<string, string>();
  for (const claim of ASK_SEED_CLAIMS) {
    const scope = scopeFor(claim.scopeKind, resolution.project_id, resolution.checkout_id);
    await store.commitTransaction({
      idempotency_key: `bench-ask-${claim.key}`, expected_revisions: [],
      ops: [{ kind: 'create', claim: { subject: claim.subject, predicate: claim.predicate, object: claim.object, statement: claim.statement, scope, trust_tier: claim.trust, lifecycle: 'active' } }],
      actor: 'benchmark',
    });
    claimIds.set(claim.key, findClaimByStatement(store, claim.statement).id);
  }
  for (const claim of ASK_SEED_CLAIMS.filter((c) => c.supersedesKey)) {
    await store.commitTransaction({
      idempotency_key: `bench-ask-supersede-${claim.key}`, expected_revisions: [],
      ops: [{ kind: 'supersede', claim_id: claimIds.get(claim.supersedesKey!)!, superseded_by_claim_id: claimIds.get(claim.key)! }],
      actor: 'benchmark',
    });
  }
  // Real embeddings for every seeded version (mirrors BrainLoop post-commit).
  const config = loadGlimmerConfig(env);
  const embeddings = new OpenAiCompatibleEmbeddingsEndpoint({ baseUrl: config.embeddings.baseUrl, model: config.embeddings.model, timeoutMs: config.embeddings.timeoutMs });
  for (const claim of ASK_SEED_CLAIMS) {
    try {
      const { version_id } = findClaimByStatement(store, claim.statement);
      const result = await embeddings.embed({ texts: [claim.statement] });
      const vector = result.vectors[0];
      if (vector) await store.upsertEmbedding({ version_id, model: result.model, dims: vector.length, vector });
    } catch { /* embedding failure is reported via §5; ask still runs FTS-fused */ }
  }
  const llm = new OpenAiCompatibleLlmEndpoint({ baseUrl: config.llm.baseUrl, model: config.llm.model, timeoutMs: config.llm.timeoutMs });
  const decision = new FallbackDecisionEndpoint({
    primary: new DecisionsDecisionEndpoint({ baseUrl: config.decision.baseUrl, model: config.decision.model, timeoutMs: config.decision.timeoutMs, functionThreshold: config.decision.functionThreshold }),
    fallback: new GenerativeDecisionEndpoint({ llm, model: config.llm.model }),
  });
  const resolved: ResolvedScope = {
    project_id: resolution.project_id, checkout_id: resolution.checkout_id, root: repo,
    branch: 'main', head: 'bench-head', workspaceRevision: 'bench-head',
  };
  const askService = new AskService({
    store, llm, decision, embeddings, embeddingModel: config.embeddings.model,
    freshness: new FreshnessService({ store }), resolveScope: () => resolved,
    discoverFiles: rgDiscoverFiles,
  });
  return { base, repo, store, claimIds, resolved, askService };
}

export async function runAskSuite(seeded: SeededAskStore, questions: readonly AskQuestion[] = ASK_QUESTIONS): Promise<AskRow[]> {
  const rows: AskRow[] = [];
  for (const q of questions) {
    const started = Date.now();
    let res: Awaited<ReturnType<SeededAskStore['askService']['ask']>> | null = null; let thrown = '';
    try { res = await seeded.askService.ask(q.mode ? { question: q.question, mode: q.mode } : { question: q.question }); }
    catch (err) { thrown = err instanceof Error ? err.name : 'thrown'; }
    const latencyMs = Date.now() - started;
    const expectedClaimIds = q.expectedKeys.map((k) => seeded.claimIds.get(k)!).filter(Boolean);
    if (!res) {
      rows.push({ id: q.id, category: q.category, question: q.question, mode: q.mode, status: `thrown:${thrown}`, latencyMs, answerTokensApprox: 0, citedClaimIds: [], expectedClaimIds, correct: false, citationPrecision: null, liveLocatorOk: q.expectLiveLocator ? false : null, limitations: [], answerPreview: '' });
      continue;
    }
    const citedClaimIds = res.sources.filter((s) => s.kind.startsWith('claim')).map((s) => s.id);
    const liveLocatorOk = q.expectLiveLocator ? res.sources.some((s) => s.kind === 'live_file' && s.locator.includes(q.expectLiveLocator!)) : null;
    const supersededIds = new Set(SUPERSEDED_KEYS.map((k) => seeded.claimIds.get(k)).filter((v): v is string => Boolean(v)));
    const { correct, citationPrecision } = scoreAskAnswer(q, res.status, res.sources, expectedClaimIds, supersededIds);
    rows.push({
      id: q.id, category: q.category, question: q.question, mode: q.mode, status: res.status,
      latencyMs, answerTokensApprox: Math.ceil(res.answer.length / 4), citedClaimIds, expectedClaimIds,
      correct, citationPrecision, liveLocatorOk, limitations: res.limitations, answerPreview: res.answer.slice(0, 120),
    });
  }
  return rows;
}

export async function runLegacyBaseline(questions: readonly AskQuestion[] = ASK_QUESTIONS): Promise<{ rows: LegacyRow[]; note: string }> {
  process.env.CLAUDE_MEM_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'bench-legacy-data-'));
  const { SessionStore } = await import('../../sqlite/SessionStore.js');
  const { SessionSearch } = await import('../../sqlite/SessionSearch.js');
  const dbPath = path.join(process.env.CLAUDE_MEM_DATA_DIR!, 'claude-mem.db');
  const legacy = new SessionStore(dbPath);
  // Parent session row (FK target for observations), mirroring the
  // store's own orphan-repair insert shape.
  legacy.db.prepare(
    "INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, platform_source, started_at, started_at_epoch, status) VALUES (?, ?, ?, ?, ?, ?, 'completed')",
  ).run('bench-legacy-session', 'bench-legacy-session', 'bench-ask', 'opencode', new Date(1_766_600_000_000).toISOString(), 1_766_600_000_000);
  const observationIds = new Map<string, number>();
  const baseEpoch = 1_766_600_000_000;
  ASK_SEED_CLAIMS.forEach((claim, i) => {
    const { id } = legacy.storeObservation('bench-legacy-session', 'bench-ask', {
      type: 'decision', title: `${claim.predicate}: ${claim.object}`, subtitle: claim.subject,
      facts: [claim.statement], narrative: claim.statement, concepts: [], files_read: [], files_modified: [],
    }, i + 1, 0, baseEpoch + i * 60_000);
    observationIds.set(claim.key, id);
  });
  const search = new SessionSearch(legacy.db);
  const rows: LegacyRow[] = [];
  for (const q of questions) {
    const expectedIds = q.expectedKeys.map((k) => observationIds.get(k)!).filter(Boolean);
    let t0 = Date.now(); let step1Ids: number[] = []; let step1Chars = 0;
    try {
      const hits = search.searchObservations(q.question, { limit: 5 });
      step1Ids = hits.map((h) => h.id); step1Chars = JSON.stringify(hits.map((h) => ({ title: h.title, facts: h.facts }))).length;
    } catch { /* step1 failure = empty */ }
    const step1Ms = Date.now() - t0;
    let step2Ids: number[] = []; let step2Ms = 0;
    if (step1Ids.length > 0) {
      t0 = Date.now();
      const all = (legacy.db.prepare('SELECT id FROM observations ORDER BY created_at_epoch ASC, id ASC').all() as Array<{ id: number }>).map((r) => r.id);
      const idx = all.indexOf(step1Ids[0]!);
      step2Ids = idx >= 0 ? all.slice(Math.max(0, idx - 2), idx + 3) : step1Ids;
      step2Ms = Date.now() - t0;
    }
    let step3Ids: number[] = []; let step3Chars = 0; let step3Ms = 0;
    if (step2Ids.length > 0) {
      t0 = Date.now();
      try {
        const rows3 = legacy.getObservationsByIds(step2Ids, { orderBy: 'relevance' });
        step3Ids = rows3.map((r) => r.id); step3Chars = JSON.stringify(rows3).length;
      } catch { /* empty */ }
      step3Ms = Date.now() - t0;
    }
    const correct = q.expectUnknown ? step3Ids.length === 0 : expectedIds.length > 0 && expectedIds.every((id) => step3Ids.includes(id));
    rows.push({
      id: q.id, question: q.question, step1Ids, step1Ms, step2Ids, step2Ms, step3Ids, step3Ms,
      expectedIds, correct, hitAt5: expectedIds.length > 0 && expectedIds.every((id) => step1Ids.includes(id)),
      tokensApprox: Math.ceil((step1Chars + step3Chars) / 4),
    });
  }
  try { legacy.db.close(); } catch { /* ignore */ }
  return { rows, note: 'Store-level legacy baseline (worker HTTP bypassed); step 2 is a ±2 observation window around the first step-1 hit, step 3 fetches full observations by id.' };
}

export { fmtMs };
