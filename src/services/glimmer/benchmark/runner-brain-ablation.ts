/**
 * Verifier-ablation runner (unit 31): every transcript x all three
 * verifierModes (full / off / selective) as per-transcript trios,
 * serial, each against a fresh SqliteBrainStore with REAL :4000
 * decisions-primary / :8104 generative-fallback decision head and
 * real LLM + embeddings. Recording wrappers break LLM calls/tokens
 * down by role (writer / verifier / decision-fallback `decider`);
 * embeddings are counted separately. Tokens absent from a response
 * are reported as `unavailable`, never as 0. Actor attribution for
 * committed claims joins evidence locators (`event:<id>:...`) back
 * to batch events; because supersede/reinforce ops add evidence to
 * an existing claim, attribution is the actor-SET UNION over all
 * evidence rows for the claim (caveat documented in the report).
 *
 * Failures stay in denominators: batch errors, writer/verifier
 * unavailability and decision failures are rows with their matched
 * counts as observed (often 0), never excluded.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  DecisionEndpoint, DecisionRequest, DecisionResult, EmbeddingsEndpoint,
  EmbedRequest, EmbedResult, LlmEndpoint, LlmGenerateRequest, LlmGenerateResult,
} from '../contracts.js';
import { loadGlimmerConfig } from '../config.js';
import { BrainLoop } from '../brain/index.js';
import type { VerifierMode } from '../brain/types.js';
import type { FlushBatch } from '../capture/types.js';
import { SqliteBrainStore } from '../store/sqlite-brain-store.js';
import { DecisionsDecisionEndpoint, FallbackDecisionEndpoint, GenerativeDecisionEndpoint, OpenAiCompatibleEmbeddingsEndpoint, OpenAiCompatibleLlmEndpoint } from '../endpoints/index.js';
import { BRAIN_TRANSCRIPTS, toBrainEvents, type BrainTranscript } from './fixtures-brain.js';
import { ABLATION_BRAIN_TRANSCRIPTS, type AblationBrainTranscript } from './fixtures-brain-ablation.js';
import { normalizeUsage } from '../shadow/metrics.js';
import {
  actorSetForLocators, latencyStats, matchBrainClaims, percentile, summarizeBrainRows,
  supersessionResults, tierExactStats,
  type BrainClaimMatch, type BrainModeSummary, type SupersessionPairResult,
} from './metrics.js';

export type AblationMode = VerifierMode;
export const ABLATION_MODES: readonly AblationMode[] = ['full', 'off', 'selective'];

export interface CommittedAblationClaim extends BrainClaimMatch {
  id: string;
  actorSet: string[];
  locators: string[];
}

export interface RoleCallStats {
  calls: number; ok: number; failed: number;
  available: number; unavailable: number;
  inputTokens: number | null; outputTokens: number | null;
}

export interface AblationRow {
  id: string; focus: string; mode: AblationMode;
  startedAt: string; endedAt: string; latencyMs: number;
  error: string | null; writerReached: boolean;
  committed: CommittedAblationClaim[];
  expected: BrainTranscript['expected'];
  matchedExpected: boolean[]; matchedCommitted: boolean[];
  outcome: { committed: number; reinforced: number; conflicts: number; embedding_unavailable: number; dropped: Record<string, number> };
  supersession: SupersessionPairResult[];
  supersessionOk: boolean | null;
  tierExact: { matched: number; tierExact: number; tierExactRate: number | null; checkable: number };
  calls: Record<'writer' | 'verifier' | 'decider', RoleCallStats>;
  decisionPrimary: { calls: number; failed: number };
  embeddings: { calls: number; ok: number; failed: number; texts: number };
}

type AnyBrainTranscript = BrainTranscript | AblationBrainTranscript;

interface RecordedCall {
  role: string; ok: boolean; latencyMs: number;
  usageAvailable: boolean; inputTokens: number | null; outputTokens: number | null; model?: string;
}

export class RecordingLlm implements LlmEndpoint {
  readonly records: RecordedCall[] = [];
  constructor(private readonly inner: LlmEndpoint) {}
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const started = Date.now();
    try {
      const result = await this.inner.generate(req);
      const usage = normalizeUsage(result.usage);
      this.records.push({
        role: req.role, ok: true, latencyMs: Date.now() - started,
        usageAvailable: usage !== null,
        inputTokens: usage?.inputTokens ?? null, outputTokens: usage?.outputTokens ?? null,
        model: result.model,
      });
      return result;
    } catch (error) {
      this.records.push({
        role: req.role, ok: false, latencyMs: Date.now() - started,
        usageAvailable: false, inputTokens: null, outputTokens: null,
      });
      throw error;
    }
  }
}

export class RecordingEmbeddings implements EmbeddingsEndpoint {
  calls = 0; ok = 0; failed = 0; texts = 0;
  constructor(private readonly inner: EmbeddingsEndpoint) {}
  async embed(req: EmbedRequest): Promise<EmbedResult> {
    this.calls += 1; this.texts += req.texts.length;
    try {
      const result = await this.inner.embed(req);
      this.ok += 1;
      return result;
    } catch (error) {
      this.failed += 1;
      throw error;
    }
  }
}

export class CountingDecisionEndpoint implements DecisionEndpoint {
  calls = 0; failed = 0;
  constructor(private readonly inner: DecisionEndpoint) {}
  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> {
    this.calls += 1;
    try { return await this.inner.classifyEvent(req); } catch (error) { this.failed += 1; throw error; }
  }
  classifyRelation(...args: Parameters<DecisionEndpoint['classifyRelation']>) { return this.inner.classifyRelation(...args); }
  routeQuestion(...args: Parameters<DecisionEndpoint['routeQuestion']>) { return this.inner.routeQuestion(...args); }
}

function roleStats(records: RecordedCall[], role: string): RoleCallStats {
  const rs = records.filter((r) => r.role === role);
  let input = 0; let output = 0; let hasInput = false; let hasOutput = false;
  for (const r of rs) {
    if (!r.ok) continue;
    if (r.usageAvailable && r.inputTokens !== null) { input += r.inputTokens; hasInput = true; }
    if (r.usageAvailable && r.outputTokens !== null) { output += r.outputTokens; hasOutput = true; }
  }
  return {
    calls: rs.length, ok: rs.filter((r) => r.ok).length, failed: rs.filter((r) => !r.ok).length,
    available: rs.filter((r) => r.ok && r.usageAvailable).length,
    unavailable: rs.filter((r) => r.ok && !r.usageAvailable).length,
    inputTokens: hasInput ? input : null, outputTokens: hasOutput ? output : null,
  };
}

export async function runAblationTranscript(
  t: AnyBrainTranscript, mode: AblationMode, env: NodeJS.ProcessEnv = process.env,
): Promise<AblationRow> {
  const startedAt = new Date().toISOString();
  const base = mkdtempSync(path.join(tmpdir(), 'bench-abl-'));
  const store = new SqliteBrainStore(path.join(base, 'brain.db'));
  const projectId = `abl-${t.id}`;
  // Use the registered checkout id (as capture/tests do) so D3 scope
  // rules see a primary checkout and post-commit embedding lookup
  // can find the claim; a made-up checkout id would scope intent
  // claims to a non-registered checkout.
  const checkoutId = (await store.registerProject({ root: path.join(base, 'repo'), git_common_dir: path.join(base, 'repo', '.git'), project_id: projectId })).checkout_id;
  const config = loadGlimmerConfig(env);
  const recording = new RecordingLlm(new OpenAiCompatibleLlmEndpoint({ baseUrl: config.llm.baseUrl, model: config.llm.model, timeoutMs: config.llm.timeoutMs }));
  const primary = new CountingDecisionEndpoint(new DecisionsDecisionEndpoint({ baseUrl: config.decision.baseUrl!, model: config.decision.model, timeoutMs: config.decision.timeoutMs, functionThreshold: config.decision.functionThreshold }));
  const decision = new FallbackDecisionEndpoint({
    primary, fallback: new GenerativeDecisionEndpoint({ llm: recording, model: config.llm.model }),
  });
  const embeddings = new RecordingEmbeddings(new OpenAiCompatibleEmbeddingsEndpoint({ baseUrl: config.embeddings.baseUrl, model: config.embeddings.model, timeoutMs: config.embeddings.timeoutMs }));
  const loop = new BrainLoop({ store, decision, llm: recording, embeddings, config: { verifierMode: mode } });
  const events = toBrainEvents(t, projectId, checkoutId, `${t.id}-session`);
  const batch: FlushBatch = { project_id: projectId, checkout_id: checkoutId, session_id: `${t.id}-session`, events, reason: 'manual', flushed_at: new Date().toISOString() };
  const started = Date.now();
  let outcome: AblationRow['outcome'] = { committed: 0, reinforced: 0, conflicts: 0, embedding_unavailable: 0, dropped: { batch_error: 1 } };
  let error: string | null = null;
  try {
    const result = await loop.processFlushBatch(batch);
    outcome = { committed: result.committed, reinforced: result.reinforced, conflicts: result.conflicts, embedding_unavailable: result.embedding_unavailable, dropped: result.dropped };
  } catch (err) {
    error = err instanceof Error ? err.name : 'unknown_error';
  }
  const latencyMs = Date.now() - started;
  const endedAt = new Date().toISOString();
  const db = (store as unknown as { db: { prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] } } }).db;
  const versions = db.prepare(
    'SELECT m.memory_id AS id, v.version_id, v.subject, v.predicate, v.object, v.statement, v.trust_tier, v.lifecycle_state FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id',
  ).all() as Array<{ id: string; version_id: string; subject: string; predicate: string; object: string; statement: string; trust_tier: string; lifecycle_state: string }>;
  const evidenceStmt = db.prepare('SELECT locator FROM evidence WHERE claim_id = ?');
  const actorsByEventId = new Map(events.map((e) => [e.event_id, e.actor]));
  const committed: CommittedAblationClaim[] = versions.map((v) => {
    const locators = ((evidenceStmt.all(v.id) as Array<{ locator: string }>).map((r) => r.locator) ?? []);
    return {
      id: v.id, subject: v.subject, predicate: v.predicate, object: v.object, statement: v.statement,
      scopeKind: 'project', trustTier: v.trust_tier, lifecycle: v.lifecycle_state,
      actorSet: actorSetForLocators(locators, actorsByEventId), locators,
    };
  });
  const { matchedExpected, matchedCommitted } = matchBrainClaims(committed, t.expected);
  const supersession = supersessionResults(committed, t.expected);
  try { store.close(); } catch { /* ignore */ }
  return {
    id: t.id, focus: t.focus, mode, startedAt, endedAt, latencyMs, error,
    writerReached: recording.records.some((r) => r.role === 'writer'),
    committed, expected: t.expected, matchedExpected, matchedCommitted, outcome,
    supersession,
    supersessionOk: supersession.length === 0 ? null : supersession.every((p) => p.ok),
    tierExact: tierExactStats(committed, t.expected),
    calls: { writer: roleStats(recording.records, 'writer'), verifier: roleStats(recording.records, 'verifier'), decider: roleStats(recording.records, 'decider') },
    decisionPrimary: { calls: primary.calls, failed: primary.failed },
    embeddings: { calls: embeddings.calls, ok: embeddings.ok, failed: embeddings.failed, texts: embeddings.texts },
  };
}

/** Trios serial: for each transcript, full -> off -> selective, awaiting each. */
export async function runAblation(
  env: NodeJS.ProcessEnv = process.env,
  transcripts: readonly AnyBrainTranscript[] = [...BRAIN_TRANSCRIPTS, ...ABLATION_BRAIN_TRANSCRIPTS],
): Promise<AblationRow[]> {
  const rows: AblationRow[] = [];
  for (const t of transcripts) {
    for (const mode of ABLATION_MODES) {
      console.log(`[bench-abl] ${t.id} (${t.focus}) mode=${mode}…`);
      rows.push(await runAblationTranscript(t, mode, env));
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Aggregation / rendering
// ---------------------------------------------------------------------------

export function rowsFor(rows: readonly AblationRow[], mode: AblationMode): AblationRow[] {
  return rows.filter((r) => r.mode === mode);
}

export function aggregateCalls(rows: readonly AblationRow[], mode: AblationMode): {
  writer: RoleCallStats; verifier: RoleCallStats; decider: RoleCallStats;
  decisionPrimary: { calls: number; failed: number };
  embeddings: { calls: number; ok: number; failed: number; texts: number };
  writerReached: number; errors: number;
} {
  const merge = (pick: (r: AblationRow) => RoleCallStats): RoleCallStats => {
    const parts = rowsFor(rows, mode).map(pick);
    const sum = (f: (p: RoleCallStats) => number) => parts.reduce((a, p) => a + f(p), 0);
    const inSum = parts.filter((p) => p.inputTokens !== null);
    const outSum = parts.filter((p) => p.outputTokens !== null);
    return {
      calls: sum((p) => p.calls), ok: sum((p) => p.ok), failed: sum((p) => p.failed),
      available: sum((p) => p.available), unavailable: sum((p) => p.unavailable),
      inputTokens: inSum.length ? inSum.reduce((a, p) => a + (p.inputTokens ?? 0), 0) : null,
      outputTokens: outSum.length ? outSum.reduce((a, p) => a + (p.outputTokens ?? 0), 0) : null,
    };
  };
  const modeRows = rowsFor(rows, mode);
  return {
    writer: merge((r) => r.calls.writer), verifier: merge((r) => r.calls.verifier), decider: merge((r) => r.calls.decider),
    decisionPrimary: {
      calls: modeRows.reduce((a, r) => a + r.decisionPrimary.calls, 0),
      failed: modeRows.reduce((a, r) => a + r.decisionPrimary.failed, 0),
    },
    embeddings: {
      calls: modeRows.reduce((a, r) => a + r.embeddings.calls, 0),
      ok: modeRows.reduce((a, r) => a + r.embeddings.ok, 0),
      failed: modeRows.reduce((a, r) => a + r.embeddings.failed, 0),
      texts: modeRows.reduce((a, r) => a + r.embeddings.texts, 0),
    },
    writerReached: modeRows.filter((r) => r.writerReached).length,
    errors: modeRows.filter((r) => r.error !== null).length,
  };
}

export function pollutionByActor(rows: readonly AblationRow[], mode: AblationMode): {
  byActorSet: Array<{ actorSet: string; count: number }>;
  byActor: Array<{ actor: string; count: number }>;
} {
  const bySet = new Map<string, number>();
  const byActor = new Map<string, number>();
  for (const r of rowsFor(rows, mode)) {
    r.committed.forEach((c, i) => {
      if (r.matchedCommitted[i]) return;
      const key = c.actorSet.length ? c.actorSet.join('+') : '(none)';
      bySet.set(key, (bySet.get(key) ?? 0) + 1);
      for (const a of c.actorSet) byActor.set(a, (byActor.get(a) ?? 0) + 1);
    });
  }
  const sorted = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, count]) => ({ actorSet: k, count }));
  return { byActorSet: sorted(bySet), byActor: byActor.size ? [...byActor.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([actor, count]) => ({ actor, count })) : [] };
}

export function verifierTokenTotal(stats: RoleCallStats): number | null {
  if (stats.inputTokens === null && stats.outputTokens === null) return null;
  return (stats.inputTokens ?? 0) + (stats.outputTokens ?? 0);
}

export function median(values: readonly number[]): number | null { return percentile(values, 50); }

export interface GateCheck { name: string; pass: boolean; detail: string }
export interface GateEvaluation { selective: GateCheck[]; off: GateCheck[]; selectivePass: boolean; offPass: boolean; recommendation: string }

export function evaluateGate(rows: readonly AblationRow[]): GateEvaluation {
  const summaries: Record<AblationMode, BrainModeSummary> = {
    full: summarizeBrainRows(rowsFor(rows, 'full')),
    off: summarizeBrainRows(rowsFor(rows, 'off')),
    selective: summarizeBrainRows(rowsFor(rows, 'selective')),
  };
  const full = summaries.full;
  const checkMode = (mode: Exclude<AblationMode, 'full'>): GateCheck[] => {
    const s = summaries[mode];
    const modeRows = rowsFor(rows, mode);
    const supersessionOk = (rs: AblationRow[]) => rs.filter((r) => r.supersession.length > 0).every((r) => r.supersession.every((p) => p.ok));
    const fullPairs = rowsFor(rows, 'full').filter((r) => r.supersession.length > 0);
    const modePairs = modeRows.filter((r) => r.supersession.length > 0);
    const supersessionPass = fullPairs.length > 0 && modePairs.length > 0 && supersessionOk(fullPairs) && supersessionOk(modePairs);
    const modeTokens = verifierTokenTotal(aggregateCalls(rows, mode).verifier);
    const fullTokens = verifierTokenTotal(aggregateCalls(rows, 'full').verifier);
    const fullLat = latencyStats(rowsFor(rows, 'full').map((r) => r.latencyMs));
    const paired: number[] = [];
    for (const r of modeRows) {
      const f = rowsFor(rows, 'full').find((x) => x.id === r.id);
      if (f) paired.push(r.latencyMs - f.latencyMs);
    }
    const medianDelta = median(paired);
    const tokensPass = modeTokens !== null && fullTokens !== null && modeTokens <= 0.7 * fullTokens;
    const latencyPass = medianDelta !== null && fullLat.p50 !== null && fullLat.p50 > 0 && medianDelta / fullLat.p50 <= -0.15;
    return [
      { name: 'highTrustPollution == full (solid+confirmed, zero tolerance)', pass: s.highTrustPollution === full.highTrustPollution && s.solidPollution === full.solidPollution, detail: `${mode} solid+confirmed=${s.highTrustPollution} (solid ${s.solidPollution}, confirmed ${s.confirmedPollution}) vs full ${full.highTrustPollution} (solid ${full.solidPollution}, confirmed ${full.confirmedPollution})` },
      { name: 'supersession correct on every pair transcript in both modes', pass: supersessionPass, detail: `full pairs ok=${fullPairs.every((r) => r.supersession.every((p) => p.ok))} (${fullPairs.length} transcripts), ${mode} pairs ok=${modePairs.every((r) => r.supersession.every((p) => p.ok))} (${modePairs.length} transcripts)` },
      { name: 'precision within one matched-committed claim of full', pass: s.matchedCommitted >= full.matchedCommitted - 1, detail: `${mode} matchedCommitted=${s.matchedCommitted} vs full ${full.matchedCommitted}; precision micro ${mode} ${fmtNum(s.precisionMicro)} vs full ${fmtNum(full.precisionMicro)}` },
      { name: 'verifier tokens -30% OR paired p50 latency -15%', pass: tokensPass || latencyPass, detail: `verifier tokens ${mode}=${modeTokens ?? 'unavailable'} vs full=${fullTokens ?? 'unavailable'} (tokens limb ${tokensPass ? 'pass' : 'fail'}); paired latency median delta=${medianDelta === null ? 'n/a' : `${Math.round(medianDelta)} ms`} vs full p50=${fullLat.p50 ?? 'n/a'} ms (latency limb ${latencyPass ? 'pass' : 'fail'})` },
    ];
  };
  const selective = checkMode('selective');
  const off = checkMode('off');
  const selectivePass = selective.every((c) => c.pass);
  const offPass = off.every((c) => c.pass);
  const recommendation = selectivePass
    ? 'RECOMMEND: adopt selective (unit 32 decision by coordinator)'
    : offPass
      ? 'RECOMMEND: remove verifier / default off (unit 32 decision by coordinator)'
      : 'RECOMMEND: keep full (unit 32 decision by coordinator)';
  return { selective, off, selectivePass, offPass, recommendation };
}

function fmtNum(v: number | null | undefined): string { return v === null || v === undefined ? 'n/a' : v.toFixed(3); }
function fmtPct(v: number | null | undefined): string { return v === null || v === undefined ? 'n/a' : `${(v * 100).toFixed(1)}%`; }
function fmtMs(v: number | null | undefined): string { return v === null || v === undefined ? 'n/a' : `${Math.round(v)} ms`; }
function esc(v: string): string { return v.replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }

export interface AblationReportMeta {
  startedAt: string; finishedAt: string; head: string; branch: string;
  llmModel: string; decisionModel: string; embeddingModel: string;
  llmBaseUrl: string; decisionBaseUrl: string; embeddingBaseUrl: string;
  probes: string[]; fixtureHashes: Record<string, string>; ablationValidation: string[];
}

export function renderAblationReport(rows: readonly AblationRow[], meta: AblationReportMeta): string {
  const out: string[] = [];
  const ids: string[] = [];
  for (const r of rows) if (!ids.includes(r.id)) ids.push(r.id);
  out.push('# Glimmer verifier ablation — full vs selective vs off (unit 31)', '');
  out.push(`Generated by \`bun src/services/glimmer/benchmark/run-ablation.ts\`. Report-only: no default flip, no threshold changes, no production composition changes. Repo \`glimmer-memory\`, fork \`afatihakpolat/glimmer-memory\`, branch \`feature/glimmer-project-memory\`. Run ${meta.startedAt} → ${meta.finishedAt}.`, '');
  out.push('## Run metadata', '', '| Field | Value |', '|---|---|', `| HEAD | \`${meta.head}\` |`, `| Branch | \`${meta.branch}\` |`, `| LLM (writer/verifier/fallback decider) | \`${meta.llmModel}\` @ ${meta.llmBaseUrl} |`, `| Decision primary | \`${meta.decisionModel}\` @ ${meta.decisionBaseUrl} |`, `| Embeddings | \`${meta.embeddingModel}\` @ ${meta.embeddingBaseUrl} |`, `| Transcripts | ${ids.length} (existing 10 + ablation 10) × 3 modes = ${rows.length} runs, serial trios per transcript |`, '');
  out.push('### Probes (before live run)', '');
  for (const p of meta.probes) out.push(`- ${p}`);
  out.push('', '### Semantics (preregistered, decision #4 / contract #5)', '', '| Mode | Verifier behaviour |', '|---|---|', '| `full` | One verifier call over the whole batch; failure drops the whole batch (unchanged). |', '| `off` (default since unit 32) | No verifier call; every claim synthesizes `{verdict: "supported", reason: "verifier skipped"}` through `admit()`. Deterministic guards, scope rule and quoted-assistant cap still apply. |', '| `selective` | `isVerifierSkippable` claims synthesize the same verdict; the remainder get ONE verifier call over the subset claims + only their evidence events, indices remapped. Subset failure drops only the remainder; skippable claims still commit. |', '');
  out.push('Skippable predicate (all required): non-empty evidence, every evidence actor in `{user, tool}`, no evidence event is an explicit correction, no `relation_hint` / `supersedes_claim_id`, no quoted/attributed assistant text, claim type not `proposal`/`question`.', '');
  out.push('## Frozen fixtures', '', `Ablation fixtures were authored and hashed BEFORE the live run below (the live-results sections follow this section). Validation: ${meta.ablationValidation.length === 0 ? 'PASS (10 fixtures, every expected entry has trust)' : 'FAIL: ' + meta.ablationValidation.join('; ')}.`, '', '| File | SHA-256 |', '|---|---|');
  for (const [file, hash] of Object.entries(meta.fixtureHashes)) out.push(`| \`${file}\` | \`${hash}\` |`);
  out.push('', `Existing \`BRAIN_TRANSCRIPTS\` were not modified (hash above is the pre-run hash). Ablation set: ${ids.join(', ')}.`, '');
  out.push('## Headline per mode', '');
  const summaries = Object.fromEntries(ABLATION_MODES.map((m) => [m, summarizeBrainRows(rowsFor(rows, m))])) as Record<AblationMode, BrainModeSummary>;
  out.push('| Mode | n | precision micro | precision macro | recall micro | recall macro | committed | pollution | solidPollution | confirmedPollution | highTrustPollution | tentativePollution | supersession pairs | tier-exact | latency p50 / p95 | writer-reached | errors |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const mode of ABLATION_MODES) {
    const s = summaries[mode];
    const lat = latencyStats(rowsFor(rows, mode).map((r) => r.latencyMs));
    const pairRows = rowsFor(rows, mode).filter((r) => r.supersession.length > 0);
    const pairOk = pairRows.reduce((a, r) => a + r.supersession.filter((p) => p.ok).length, 0);
    const pairTotal = pairRows.reduce((a, r) => a + r.supersession.length, 0);
    const tier = rowsFor(rows, mode).reduce((a, r) => ({ matched: a.matched + r.tierExact.matched, exact: a.exact + r.tierExact.tierExact, checkable: a.checkable + r.tierExact.checkable }), { matched: 0, exact: 0, checkable: 0 });
    const agg = aggregateCalls(rows, mode);
    out.push(`| ${mode} | ${s.transcripts} | ${fmtPct(s.precisionMicro)} (${s.matchedCommitted}/${s.committedTotal}) | ${fmtPct(s.precisionMacro)} (n=${s.precisionMacroN}) | ${fmtPct(s.recallMicro)} (${s.matchedExpected}/${s.expectedTotal}) | ${fmtPct(s.recallMacro)} (n=${s.recallMacroN}) | ${s.committedTotal} | ${s.pollution} | ${s.solidPollution} | ${s.confirmedPollution} | ${s.highTrustPollution} | ${s.tentativePollution} | ${pairOk}/${pairTotal} | ${tier.checkable ? `${tier.exact}/${tier.checkable} (${fmtPct(tier.exact / tier.checkable)})` : 'n/a'} | ${fmtMs(lat.p50)} / ${fmtMs(lat.p95)} (n=${lat.n}, fragile n=20) | ${agg.writerReached}/${s.transcripts} | ${agg.errors} |`);
  }
  out.push('', 'Definitions: precision = matched committed / all committed; recall = matched expected / all expected (failures stay in denominators). `solidPollution` counts unmatched committed claims with trust `solid` only; the preregistered gate uses high-trust pollution (solid+confirmed) and also checks pure-solid equality. Tentative pollution is reported separately. Tier-exact = matched claims whose committed trust equals the expected entry trust (denominator = checkable matched pairs; existing §4 fixtures lack trust on some entries). Latency is wall-clock around `processFlushBatch` (decision + writer + verifier + embeddings); p50/p95 at n=20 are fragile — paired deltas are the headline.', '');
  out.push('## Writer-reached subset', '', 'Transcripts where the writer was attempted in all three modes (paired subset; transcripts that never reached the writer cannot measure a verifier effect).', '');
  const writerReachedIds = ids.filter((id) => ABLATION_MODES.every((m) => rows.find((r) => r.id === id && r.mode === m)?.writerReached));
  out.push(`Writer-reached in all modes: ${writerReachedIds.length}/${ids.length} — ${writerReachedIds.join(', ') || '(none)'}`, '');
  out.push('| Mode | n (subset) | precision micro | recall micro | highTrustPollution | latency p50 |', '|---|---|---|---|---|---|');
  for (const mode of ABLATION_MODES) {
    const subset = rowsFor(rows, mode).filter((r) => writerReachedIds.includes(r.id));
    const s = summarizeBrainRows(subset);
    const lat = latencyStats(subset.map((r) => r.latencyMs));
    out.push(`| ${mode} | ${subset.length} | ${fmtPct(s.precisionMicro)} (${s.matchedCommitted}/${s.committedTotal}) | ${fmtPct(s.recallMicro)} (${s.matchedExpected}/${s.expectedTotal}) | ${s.highTrustPollution} | ${fmtMs(lat.p50)} |`);
  }
  out.push('');
  out.push('## Calls and tokens by role', '', 'Decision-fallback calls are LLM `decider` role calls through the recording wrapper; the :4000 primary is counted separately and its usage is discarded by design (unavailable, never 0). Token sums cover only responses with usage present.', '');
  out.push('| Mode | writer calls (ok/failed) | writer tokens in/out (avail/unavail) | verifier calls (ok/failed) | verifier tokens in/out (avail/unavail) | decider calls (ok/failed) | decider tokens in/out (avail/unavail) | :4000 primary calls (failed) | embeddings calls (ok/failed, texts) |', '|---|---|---|---|---|---|---|---|---|');
  for (const mode of ABLATION_MODES) {
    const a = aggregateCalls(rows, mode);
    const cell = (r: RoleCallStats) => `${r.calls} (${r.ok}/${r.failed})`;
    const tok = (r: RoleCallStats) => `${r.inputTokens === null ? 'unavailable' : r.inputTokens}/${r.outputTokens === null ? 'unavailable' : r.outputTokens} (${r.available}/${r.unavailable})`;
    out.push(`| ${mode} | ${cell(a.writer)} | ${tok(a.writer)} | ${cell(a.verifier)} | ${tok(a.verifier)} | ${cell(a.decider)} | ${tok(a.decider)} | ${a.decisionPrimary.calls} (${a.decisionPrimary.failed}) | ${a.embeddings.calls} (${a.embeddings.ok}/${a.embeddings.failed}, ${a.embeddings.texts}) |`);
  }
  out.push('');
  out.push('## Paired per-transcript table', '', 'One row per transcript; `f/o/s` = full / off / selective. Precision and recall are per-transcript. Supersession is `yes`/`NO` per mode (— = no pair in this transcript).', '');
  out.push('| id | focus | committed f/o/s | precision f/o/s | recall f/o/s | latency ms f/o/s | verifier calls f/o/s | highTrustPollution f/o/s | supersession f/o/s | Δprecision sel−full | Δlatency ms sel−full |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const id of ids) {
    const byMode = Object.fromEntries(ABLATION_MODES.map((m) => [m, rows.find((r) => r.id === id && r.mode === m)!])) as Record<AblationMode, AblationRow>;
    const prec = (r: AblationRow) => (r.committed.length ? fmtPct(r.matchedCommitted.filter(Boolean).length / r.committed.length) : '—');
    const rec = (r: AblationRow) => (r.expected.length ? fmtPct(r.matchedExpected.filter(Boolean).length / r.expected.length) : '—');
    const sup = (r: AblationRow) => (r.supersessionOk === null ? '—' : r.supersessionOk ? 'yes' : 'NO');
    const precDelta = byMode.full.committed.length && byMode.selective.committed.length
      ? (byMode.selective.matchedCommitted.filter(Boolean).length / byMode.selective.committed.length) - (byMode.full.matchedCommitted.filter(Boolean).length / byMode.full.committed.length) : null;
    out.push(`| ${id} | ${esc(byMode.full.focus)} | ${byMode.full.committed.length}/${byMode.off.committed.length}/${byMode.selective.committed.length} | ${prec(byMode.full)}/${prec(byMode.off)}/${prec(byMode.selective)} | ${rec(byMode.full)}/${rec(byMode.off)}/${rec(byMode.selective)} | ${byMode.full.latencyMs}/${byMode.off.latencyMs}/${byMode.selective.latencyMs} | ${byMode.full.calls.verifier.calls}/${byMode.off.calls.verifier.calls}/${byMode.selective.calls.verifier.calls} | ${summarizeBrainRows([byMode.full]).highTrustPollution}/${summarizeBrainRows([byMode.off]).highTrustPollution}/${summarizeBrainRows([byMode.selective]).highTrustPollution} | ${sup(byMode.full)}/${sup(byMode.off)}/${sup(byMode.selective)} | ${precDelta === null ? 'n/a' : (precDelta >= 0 ? '+' : '') + precDelta.toFixed(3)} | ${byMode.selective.latencyMs - byMode.full.latencyMs} |`);
  }
  out.push('');
  out.push('## Supersession per pair transcript', '');
  const pairIds = ids.filter((id) => rows.some((r) => r.id === id && r.supersession.length > 0));
  if (pairIds.length === 0) out.push('No supersession pairs.');
  else {
    out.push('| id | full | off | selective |', '|---|---|---|---|');
    for (const id of pairIds) {
      out.push(`| ${id} | ${rows.find((r) => r.id === id && r.mode === 'full')!.supersession.map((p) => `${p.supersedesValue}→${p.value}:${p.ok ? 'ok' : 'NO'}`).join('; ')} | ${rows.find((r) => r.id === id && r.mode === 'off')!.supersession.map((p) => `${p.supersedesValue}→${p.value}:${p.ok ? 'ok' : 'NO'}`).join('; ')} | ${rows.find((r) => r.id === id && r.mode === 'selective')!.supersession.map((p) => `${p.supersedesValue}→${p.value}:${p.ok ? 'ok' : 'NO'}`).join('; ')} |`);
    }
  }
  out.push('', '## Pollution by source actor (actor-set union)', '', 'Attribution joins each committed claim\'s evidence locators (`event:<id>:...`) to batch events. Supersede/reinforce ops add evidence to an existing claim, so a claim\'s actor set is the UNION over all its evidence rows — a claim can appear under multiple actors. Unmatched (pollution) claims only.', '');
  for (const mode of ABLATION_MODES) {
    const p = pollutionByActor(rows, mode);
    out.push(`- **${mode}**: by actor-set: ${p.byActorSet.map((x) => `${x.actorSet}=${x.count}`).join(', ') || '(none)'}; by actor (union): ${p.byActor.map((x) => `${x.actor}=${x.count}`).join(', ') || '(none)'}`, '');
  }
  out.push('## Paired latency deltas', '');
  for (const mode of ['off', 'selective'] as const) {
    const deltas: number[] = [];
    for (const r of rowsFor(rows, mode)) {
      const f = rows.find((x) => x.id === r.id && x.mode === 'full');
      if (f) deltas.push(r.latencyMs - f.latencyMs);
    }
    const lat = latencyStats(deltas);
    out.push(`- ${mode} − full: paired delta median ${lat.p50 === null ? 'n/a' : `${Math.round(lat.p50)} ms`} (n=${deltas.length}), mean ${lat.mean === null ? 'n/a' : `${Math.round(lat.mean)} ms`}, p50/p95 of deltas ${fmtMs(lat.p50)} / ${fmtMs(lat.p95)}.`);
  }
  out.push('');
  const gate = evaluateGate(rows);
  out.push('## Preregistered gate and recommendation', '', 'Gate (decision #4, recorded before live runs): adopt selective only if high-trust pollution (and pure-solid) equals full (zero tolerance), supersession correct on every pair transcript in both modes, micro precision worse by at most one matched-committed claim, AND (verifier tokens −30% OR paired p50 latency −15%). Off only if it passes the same four checks. Otherwise keep full. This worker RECOMMENDS only; the coordinator decides unit 32.', '');
  for (const [label, checks] of [['selective', gate.selective], ['off', gate.off]] as const) {
    out.push(`### ${label}: ${checks.every((c) => c.pass) ? 'PASS' : 'FAIL'}`, '');
    for (const c of checks) out.push(`- ${c.pass ? 'PASS' : 'FAIL'} — ${c.name}: ${c.detail}`);
    out.push('');
  }
  out.push(`**${gate.recommendation}**`, '');
  out.push('## Confounds', '', '- **Subset prompting.** Selective verifies the remainder without sibling claims in the prompt; a contradiction between a skippable claim and a verified claim in the same batch can commit both sides (probed by abl-09). This measures partition + subset prompt, not pure verifier removal.', '- **Selective failure isolation.** When the subset verifier fails, skippable claims still commit in selective but the whole batch drops in full — part of any selective advantage may be failure isolation, not verification.', '- **Single-author labels.** Expected sets are one author\'s judgement (fresh entities, but same author); absolute precision/recall are indicative, paired deltas under a constant matcher are the interpretable signal.', '- **Matcher rubric artifacts.** `matchBrainClaims` matches object-substring + lifecycle only and ignores predicate/statement; a right-object/wrong-predicate claim scores as matched and a right-fact/wrong-object claim as pollution (see §4 of the benchmark report). Semantics unchanged for this ablation.', '- **Writer nondeterminism.** The three modes run back-to-back on a real LLM; writer output can differ across modes for reasons unrelated to verification, inflating paired variance.', '- **Decisions usage unavailable.** :4000 `classifyEvent` discards usage by design; decision-fallback (decider) usage is recorded only when the 8104 response carries it.', '- **Latency includes everything.** Decision dispatch, writer, verifier and embeddings are inside `processFlushBatch`; paired deltas are the relevant comparison, not absolute p50/p95 (n=20, fragile).', '');
  out.push('## Observed anomalies', '');
  const anomalies: string[] = [];
  for (const mode of ABLATION_MODES) {
    const agg = aggregateCalls(rows, mode);
    if (agg.errors > 0) anomalies.push(`${mode}: ${agg.errors} batch error(s).`);
    const drops: Record<string, number> = {};
    for (const r of rowsFor(rows, mode)) for (const [k, v] of Object.entries(r.outcome.dropped)) drops[k] = (drops[k] ?? 0) + v;
    const notable = Object.entries(drops).filter(([k]) => /verifier_|writer_|decision_|invalid/.test(k));
    if (notable.length) anomalies.push(`${mode}: dropped counters — ${notable.map(([k, v]) => `${k}=${v}`).join(', ')}.`);
  }
  for (const id of ids) {
    const expectedCount = rows.find((r) => r.id === id)?.expected.length ?? 0;
    if (expectedCount > 0 && ABLATION_MODES.every((m) => rows.find((r) => r.id === id && r.mode === m)?.matchedExpected.every((x) => !x))) {
      anomalies.push(`${id}: no expected claim matched in any mode (expected ${expectedCount}).`);
    }
  }
  out.push(...(anomalies.length ? anomalies.map((a) => `- ${a}`) : ['- None recorded.']), '');
  out.push('## Committed claims appendix', '', 'MATCHED = matched expected entry (object-substring + lifecycle); POLLUTION = unmatched committed claim. Actor sets are evidence-locator unions (see above).', '');
  for (const id of ids) {
    for (const mode of ABLATION_MODES) {
      const r = rows.find((x) => x.id === id && x.mode === mode)!;
      out.push(`**${id} / ${mode}** (latency ${r.latencyMs} ms, error=${r.error ?? 'none'}) — expected: ${r.expected.map((e) => `${e.value}:${e.lifecycle}${e.trust ? `:${e.trust}` : ''}`).join(', ') || '(none)'}`, '');
      if (r.committed.length === 0) out.push('  (no committed claims)', '');
      r.committed.forEach((c, i) => out.push(`- ${r.matchedCommitted[i] ? 'MATCHED' : 'POLLUTION'} \`${c.id}\` ${c.subject}/${c.predicate} object=\`${esc(c.object)}\` lifecycle=${c.lifecycle} trust=${c.trustTier} actors=[${c.actorSet.join(',') || 'none'}] — ${esc(c.statement)}`, ''));
    }
  }
  return out.join('\n');
}
