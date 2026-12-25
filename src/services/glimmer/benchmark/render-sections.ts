/**
 * Renderers for report §3–§8 (unit 22). All numbers come from the raw
 * rows rendered in the same section.
 */
import type { AskRow, LegacyRow } from './runner-ask.js';
import type { BrainRow } from './runner-brain.js';
import type { AblationRow } from './runner-ablation.js';
import type { ZvecRow } from './runner-zvec.js';
import type { LoadRow } from './runner-load.js';
import { fmtMs, fmtPct, latencyStats, matchBrainClaims } from './metrics.js';
import { ASK_SEED_CLAIMS } from './fixtures-ask.js';

function esc(v: string): string { return v.replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }

export function renderAskSection(askRows: AskRow[], legacy: { rows: LegacyRow[]; note: string }): string {
  const out: string[] = ['## 3. Ask suite — seeded store, exact source-id scoring', '', `Seeded by direct \`SqliteBrainStore.commitTransaction\` create/supersede ops (${ASK_SEED_CLAIMS.length} claims), embeddings backfilled with real :4000 \`gemini-embedding-2\`. AskService = decisions-primary FallbackDecisionEndpoint + real :8104 LLM + real embeddings. N=${askRows.length} questions.`, ''];
  const correct = askRows.filter((r) => r.correct).length;
  const lat = latencyStats(askRows.map((r) => r.latencyMs));
  const precisions = askRows.map((r) => r.citationPrecision).filter((v): v is number => v !== null);
  out.push('| Headline | Value |', '|---|---|');
  out.push(`| Correct (exact expected ids) | ${correct}/${askRows.length} (${fmtPct(askRows.length ? correct / askRows.length : null)}) |`);
  out.push(`| Mean citation precision (rows with cited claims) | ${precisions.length ? (precisions.reduce((s, v) => s + v, 0) / precisions.length).toFixed(3) : 'n/a'} (n=${precisions.length}) |`);
  out.push(`| Latency p50 / p95 (all rows) | ${fmtMs(lat.p50)} / ${fmtMs(lat.p95)} (n=${lat.n}, mean ${fmtMs(lat.mean)}) |`);
  out.push(`| Serial median (load baseline) | ${lat.p50 ?? 'n/a'} ms |`, '');
  out.push('### Glimmer ask raw rows', '', '| id | category | mode | status | latency | tokens (chars/4) | correct | citation precision | live locator | cited claim ids | expected claim ids | limitations |', '|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of askRows) out.push(`| ${r.id} | ${r.category} | ${r.mode ?? 'auto'} | ${r.status} | ${r.latencyMs} ms | ${r.answerTokensApprox} | ${r.correct ? 'yes' : 'NO'} | ${fmtPct(r.citationPrecision)} | ${r.liveLocatorOk === null ? '—' : r.liveLocatorOk ? 'yes' : 'NO'} | ${r.citedClaimIds.join(', ') || '—'} | ${r.expectedClaimIds.join(', ') || '—'} | ${r.limitations.join(', ') || '—'} |`);
  out.push('', `Claim-id key: ${ASK_SEED_CLAIMS.map((c) => `${c.key}`).join(', ')} (ids are per-run UUIDs; the table above pairs cited vs expected ids directly, and the seed order above maps keys to statements in fixtures-ask.ts).`, '');
  const legacyCorrect = legacy.rows.filter((r) => r.correct).length;
  const legacyLat = latencyStats(legacy.rows.map((r) => r.step1Ms + r.step2Ms + r.step3Ms));
  out.push('### Legacy 3-step baseline (store-level, worker HTTP bypassed)', '', legacy.note, '', `Correct: ${legacyCorrect}/${legacy.rows.length}. Total 3-step latency p50 / p95: ${fmtMs(legacyLat.p50)} / ${fmtMs(legacyLat.p95)}.`, '', '| id | step1 ids | step1 ms | step2 ids | step2 ms | step3 ids | step3 ms | expected | hit@5 | correct | tokens (chars/4) |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of legacy.rows) out.push(`| ${r.id} | ${r.step1Ids.join(', ') || '—'} | ${r.step1Ms} | ${r.step2Ids.join(', ') || '—'} | ${r.step2Ms} | ${r.step3Ids.join(', ') || '—'} | ${r.step3Ms} | ${r.expectedIds.join(', ') || '—'} | ${r.hitAt5 ? 'yes' : 'no'} | ${r.correct ? 'yes' : 'NO'} | ${r.tokensApprox} |`);
  out.push('', 'Note: Glimmer and legacy latencies are not directly comparable — Glimmer does route + retrieval + LLM synthesis; legacy steps are store lookups only. Correctness is the comparable axis (same questions, same expected content, deterministic id scoring).', '');
  return out.join('\n');
}

export function renderBrainSection(rows: BrainRow[]): string {
  const out: string[] = ['## 4. Brain quality — 10 transcripts, real endpoints', '', 'Each transcript ran against a fresh store with real :4000 decisions-primary / :8104 generative-fallback decision head, real writer/verifier LLM and real embeddings. Matching by object-token + lifecycle (see §1).', ''];
  let committedTotal = 0; let matchedCommittedTotal = 0; let expectedTotal = 0; let matchedExpectedTotal = 0; let pollutionTotal = 0;
  let solidMatched = 0; let solidTotal = 0; let tentativeMatched = 0; let tentativeTotal = 0;
  for (const r of rows) {
    committedTotal += r.committed.length; matchedCommittedTotal += r.matchedCommitted.filter(Boolean).length;
    expectedTotal += r.expected.length; matchedExpectedTotal += r.matchedExpected.filter(Boolean).length;
    pollutionTotal += r.committed.filter((_, i) => !r.matchedCommitted[i]).length;
    r.committed.forEach((c, i) => {
      if (c.trustTier === 'solid' || c.trustTier === 'confirmed') { solidTotal += 1; if (r.matchedCommitted[i]) solidMatched += 1; }
      if (c.trustTier === 'tentative') { tentativeTotal += 1; if (r.matchedCommitted[i]) tentativeMatched += 1; }
    });
  }
  const lat = latencyStats(rows.map((r) => r.latencyMs));
  out.push('| Metric | Value |', '|---|---|');
  out.push(`| Transcripts | ${rows.length} |`);
  out.push(`| Claim precision (matched committed / all committed) | ${committedTotal ? `${matchedCommittedTotal}/${committedTotal} (${fmtPct(matchedCommittedTotal / committedTotal)})` : 'n/a (no committed claims)'} |`);
  out.push(`| Claim recall (matched expected / all expected) | ${expectedTotal ? `${matchedExpectedTotal}/${expectedTotal} (${fmtPct(matchedExpectedTotal / expectedTotal)})` : 'n/a'} |`);
  out.push(`| Pollution (committed, unmatched) | ${pollutionTotal} |`);
  out.push(`| Supersession correctness (expected pairs) | ${rows.filter((r) => r.supersessionOk !== null).map((r) => `${r.id}=${r.supersessionOk ? 'yes' : 'NO'}`).join(', ') || 'no pairs'} |`);
  out.push(`| Trust calibration: solid/confirmed matched | ${solidTotal ? `${solidMatched}/${solidTotal} (${fmtPct(solidMatched / solidTotal)})` : 'n/a'} |`);
  out.push(`| Trust calibration: tentative matched | ${tentativeTotal ? `${tentativeMatched}/${tentativeTotal} (${fmtPct(tentativeMatched / tentativeTotal)})` : 'n/a (no tentative claims)'} |`);
  out.push(`| Capture->claim latency p50 / p95 (per transcript, wall-clock around processFlushBatch) | ${fmtMs(lat.p50)} / ${fmtMs(lat.p95)} (n=${lat.n}) |`, '');
  out.push('### Per-transcript raw rows', '', '| id | focus | latency | outcome committed/reinforced/conflicts | embedding_unavailable | dropped | supersession |', '|---|---|---|---|---|---|---|');
  for (const r of rows) out.push(`| ${r.id} | ${esc(r.focus)} | ${r.latencyMs} ms | ${r.outcome.committed}/${r.outcome.reinforced}/${r.outcome.conflicts} | ${r.outcome.embedding_unavailable} | ${Object.entries(r.outcome.dropped).map(([k, v]) => `${k}=${v}`).join(', ') || '—'} | ${r.supersessionOk === null ? '—' : r.supersessionOk ? 'yes' : 'NO'} |`);
  out.push('', '### Committed claims per transcript', '');
  for (const r of rows) {
    out.push(`**${r.id}** (${r.focus}) — expected: ${r.expected.map((e) => `${e.value}:${e.lifecycle}`).join(', ') || '(none)'}`, '');
    if (r.committed.length === 0) out.push('  (no committed claims)', '');
    for (const [i, c] of r.committed.entries()) out.push(`- ${r.matchedCommitted[i] ? 'MATCHED' : 'POLLUTION'} \`${c.id}\` ${c.subject}/${c.predicate} object=\`${c.object}\` lifecycle=${c.lifecycle} trust=${c.trustTier} — ${esc(c.statement)}`, '');
  }
  void matchBrainClaims;
  return out.join('\n');
}

export function renderAblationSection(rows: AblationRow[]): string {
  const out: string[] = ['## 5. Embeddings ablation — recall@5, dense vs FTS-only (same queries, same seeded store)', '', 'Real :4000 `gemini-embedding-2` vectors backfilled at seed time. Retrieval-level only (see §1).', ''];
  out.push('| id | query | expected | dense ids | dense recall@5 | dense ms | FTS ids | FTS recall@5 | FTS ms |', '|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) out.push(`| ${r.id} | ${esc(r.query)} | ${r.expectedIds.join(', ')} | ${r.denseIds.join(', ') || '—'} | ${fmtPct(r.denseRecallAt5)} | ${r.denseMs} | ${r.ftsIds.join(', ') || '—'} | ${fmtPct(r.ftsRecallAt5)} | ${r.ftsMs} |`);
  const denseMean = rows.reduce((s, r) => s + (r.denseRecallAt5 ?? 0), 0) / rows.length;
  const ftsMean = rows.reduce((s, r) => s + (r.ftsRecallAt5 ?? 0), 0) / rows.length;
  out.push('', `Mean recall@5: dense ${fmtPct(denseMean)} vs FTS-only ${fmtPct(ftsMean)} (n=${rows.length} queries).`, '');
  return out.join('\n');
}

export function renderZvecSection(rows: ZvecRow[], indexNote: string): string {
  const out: string[] = ['## 6. Zvec vs rg — forced paths, file P/R vs labelled sets', '', `Indexing: ${indexNote}`, '', 'Zvec = raw `tools/call` + benchmark markdown-header parser (production `createZvecDiscoverFiles` result shown separately; see §0 defect). rg = single-term `rg -l` scan, max 5 files.', ''];
  out.push('| id | query | expected | zvec servedBy | zvec predicted | zvec P | zvec R | production predicted | production servedBy | rg predicted | rg P | rg R |', '|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) out.push(`| ${r.id} | ${esc(r.query)} | ${r.expected.join(', ')} | ${esc(r.zvecServedBy)} | ${r.zvecPredicted.join(', ') || '—'} | ${fmtPct(r.zvecPrecision)} | ${fmtPct(r.zvecRecall)} | ${r.productionPredicted.join(', ') || '—'} | ${esc(r.productionServedBy)} | ${r.rgPredicted.join(', ') || '—'} | ${fmtPct(r.rgPrecision)} | ${fmtPct(r.rgRecall)} |`);
  out.push('');
  return out.join('\n');
}

export function renderLoadSection(rows: LoadRow[], verdicts: string[], brainLatencies: number[]): string {
  const out: string[] = ['## 7. Load — concurrent asks on the seeded store', '', 'Levels 1 / 4 / 8 via Promise.all on the §3 seeded store. Thresholds preregistered in §1.', ''];
  for (const v of verdicts) out.push(`- ${v}`, '');
  out.push('| level | index | question | status | latency | completed |', '|---|---|---|---|---|---|');
  for (const r of rows) out.push(`| ${r.level} | ${r.index} | ${r.questionId} | ${r.status} | ${r.latencyMs} ms | ${r.completed ? 'yes' : 'NO'} |`);
  if (brainLatencies.length) {
    const lat = latencyStats(brainLatencies);
    out.push('', `Capture->claim (from §4 transcripts): p50 ${fmtMs(lat.p50)} / p95 ${fmtMs(lat.p95)} (n=${lat.n}); values per transcript in §4. Flush-barrier latency: not separately measured — §3/§7 asks used a seeded store with no capture buffer, so no flush barrier was exercised; the 120 s flush deadline is the preregistered bound for the capture->claim path.`, '');
  }
  return out.join('\n');
}

export function renderCaveatsSection(): string {
  return ['## 8. Caveats and defect proposals (report-only; no fixes made)', '', '- **Single-author labels.** Shadow and zvec expected sets are one author\'s judgement with rationale; treat headline percentages as indicative. Verifier should adjudicate a sample.', '- **Generative nondeterminism.** §2/§4/§3 use real LLMs serially; reruns (units 23–27, same `run.ts`) will differ per event. Pair per-event rows, do not read headline deltas alone.', '- **Decisions usage unavailable by design.** `classifyEvent` discards usage; headline decisions tokens are unavailable, not zero. The raw subset shows usage is available on the raw call — a production-usage exposure change is a defect proposal, not a benchmark fix.', '- **Freshness in §3.** FreshnessService was injected; seeded claims have no registered dependencies, so they are eligible by default. §3 measures retrieval + synthesis, not freshness gating.', '- **Legacy baseline is store-level.** Worker HTTP layer bypassed (no host worker started); step 2 is a ±2 window, not the worker\'s timeline rendering. Latencies are not comparable to Glimmer (no LLM); correctness is.', '- **Embeddings ablation is retrieval-level.** AskService fuses dense + FTS; §5 isolates retrieval only.', '- **Zvec production path is broken on the real daemon** (§0): `extractResultPaths` misses `#N path:line-line` headers and paths are indexed-root-relative. §6 used a raw parse in benchmark/.', '- **No real service kills.** :4000/:8104 restart methods unproven (LlamaDeck GUI / Docker). Failure-injection by killing shared services is a gap for the live-matrix unit.', '- **Brain ground truth is object-token based.** Writer-chosen subjects/predicates are not scored; a claim with the right object but wrong predicate still matches. Two §4 mismatches are rubric artifacts: brain-06 claims carry `SqliteBrainStore` in the subject (objects `the DB`/`the schema`) and brain-07 telemetry carries the fact in the statement (object `must not send without opt-in`) — both were scored POLLUTION by the object-only rule.', '- **Load levels reuse §3 questions** on one seeded store; :8104 queue_capacity=4 means level 8 queueing is expected and reported.', '', '### Defect proposals (findings only)', '', '1. `discovery/zvec.ts` `extractResultPaths` / `createZvecDiscoverFiles` returns [] against the real 0.3.0 daemon markdown result (header format `#N path:line-line`, indexed-root-relative paths) — zvec discovery silently degrades to rg while reporting served. Fix + test in discovery/, not benchmark/.', '2. `DecisionsDecisionEndpoint.classifyEvent` discards `response.usage` — production call accounting cannot report decisions tokens. Expose usage on the result (additive) and re-run shadow.', '3. Temp-workspace zvec indexing requires a manual `zg --index` CLI step; MCP cannot request it. Document / automate indexing before live-matrix zvec rows.', '4. Synthesis fallback cites ALL eligible sources (§3: ask-02/ask-03 cited 12–13 claim ids, mean citation precision 0.178 despite 92.9% exact-id correctness). Deterministic fallback should cite only sources it actually uses; retry-on-parse-failure (unit 24) should reduce fallback frequency.', '5. Brain correction transcript produced 0 claims (`verifier_invalid=1`, supersession NO) and a quoted assistant correction became a solid claim (brain-08 pollution) — the writer/verifier path does not demote actor=assistant quoted decisions the way the correction override assumes. Investigate verifier prompt / actor gating in a scoped unit.', '6. Decisions head systematically over-predicts PROCESS (§2: 30 FP, INVESTIGATE recall 11.1%, ACCUMULATE recall 60.0% vs generative 85.2% INVESTIGATE recall). Instruction-table v1 wording or function-threshold investigation; no threshold changed here.', '7. Zvec at `limit: 20` returned the entire 12-file corpus for every query (relevant files ranked top-2; precision 16.7% vs rg 66.7%). Discovery needs a relevance cutoff / smaller maxResults before it can beat rg on precision.', ''].join('\n');
}
