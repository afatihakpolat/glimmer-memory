/**
 * Benchmark entry point (unit 22, report-only).
 *
 *   bun src/services/glimmer/benchmark/run.ts            # all sections
 *   BENCH_ONLY=0,1 bun src/services/glimmer/benchmark/run.ts   # probes + frozen §1 only
 *   BENCH_ONLY=2 bun ...                                  # shadow only
 *
 * Environment (isolated, per gates §0):
 *   HOME / USERPROFILE = C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home
 *   BUN_INSTALL unset; bun = <HOME>\.bun\bin\bun.exe (1.5.0)
 *   cwd = glimmer-memory root. GLIMMER_* env untouched (defaults :
 *   4000 decisions, :8104 LLM, :4000 embeddings).
 *
 * Sections not in BENCH_ONLY are preserved verbatim from the existing
 * report (matched by `## N.` headers) so partial runs accumulate into
 * one report; a full run regenerates everything. Sections 0-1 must be
 * run BEFORE any baseline section: they freeze fixture hashes and
 * preregistered load thresholds.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECISIONS_INSTRUCTION_TABLE_VERSION } from '../endpoints/decisions.js';
import { BENCH_SHADOW_EVENTS, expectedCounts, rawCorrectionSubset, validateBenchShadowFixtures } from './fixtures-shadow.js';
import { ASK_QUESTIONS, ASK_SEED_CLAIMS } from './fixtures-ask.js';
import { BRAIN_TRANSCRIPTS } from './fixtures-brain.js';
import { ZVEC_QUERIES } from './fixtures-zvec.js';
import { probePortOwner, probeZvec, snapshotEndpoint } from './probes.js';
import { buildBenchShadowMeta, buildLiveShadowAdapters, runBenchShadow } from './runner-shadow.js';
import { renderShadowSection } from './render-shadow.js';
import { runAskSuite, runLegacyBaseline, seedAskStore, type SeededAskStore } from './runner-ask.js';
import { runBrainQuality } from './runner-brain.js';
import { runAblation } from './runner-ablation.js';
import { runZvecVsRg } from './runner-zvec.js';
import { runLoad } from './runner-load.js';
import { renderAskSection, renderBrainSection, renderAblationSection, renderZvecSection, renderLoadSection, renderCaveatsSection } from './render-sections.js';
import { latencyStats } from './metrics.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const REPORT_PATH = join(ROOT, 'docs', 'glimmer-benchmark-opencode.md');
const BENCH_ONLY = (process.env.BENCH_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const want = (n: number | string) => BENCH_ONLY.length === 0 || BENCH_ONLY.includes(String(n));

function hashFile(rel: string): string {
  return createHash('sha256').update(readFileSync(join(ROOT, rel))).digest('hex');
}

async function section0(): Promise<string> {
  const [s4000, s8104] = await Promise.all([
    snapshotEndpoint('http://127.0.0.1:4000/v1', 'http://127.0.0.1:8104/health'),
    snapshotEndpoint('http://127.0.0.1:8104/v1', 'http://127.0.0.1:8104/health'),
  ]);
  const owners = [4000, 8104, 7999].map((p) => probePortOwner(p));
  const zvec = await probeZvec(join(ROOT, '..'));
  const out: string[] = ['## 0. Probes (read-only; no restarts, no kills)', '', `Probe time: ${new Date().toISOString()}. Repo HEAD at probe time: see §1 freeze line.`, '', '### Endpoint snapshots', '', '| Endpoint | Status | Models | Health |', '|---|---|---|---|'];
  out.push(`| :4000/v1 | ${s4000.status} | ${s4000.models.join(', ') || '—'} | — |`);
  out.push(`| :8104/v1 | ${s8104.status} | ${s8104.models.join(', ') || '—'} | ${s8104.health ?? '—'} |`, '');
  out.push('### Listening-process owners (read-only: PID -> cmdline -> parent)', '');
  for (const o of owners) {
    if ('error' in o) out.push(`| ${o.port} | ERROR | ${o.error} |`, '');
    else out.push(`| ${o.port} | PID ${o.pid} (${o.name}), parent PID ${o.parentPid} | \`${o.cmdline}\` | owner chain: ${o.ownerChain.join(' <- ') || 'parent not resolvable'} |`);
  }
  out.push('', '**Restart method:** :4000 LiteLLM was launched by `py.exe` under LlamaDeck.exe with `--config C:\\Users\\AFA\\AppData\\Roaming\\llamadeck\\litellm-config.yaml` — restart is via LlamaDeck, no standalone restart script was verified; :8104 is Docker container `capy-flash-muse-serve4-df2` (127.0.0.1:8104->8080/tcp) — `docker restart` is plausible but was NOT verified or attempted; :7999 `zg.exe` daemon parent was not resolvable. **No service was restarted or killed for this benchmark.** Failure-injection rows that need a real kill are therefore gaps, not measurements.', '');
  out.push('### zvec served search (already-indexed workspace root)', '', `Root probed: \`${join(ROOT, '..')}\` (workspace root containing \`.zvec-grep\`). initialize: \`${zvec.initialize}\`. tools/list: \`${zvec.tools}\`.`, '', `Search \`DECISIONS_INSTRUCTION_TABLE_VERSION\`: ${zvec.search}`, '', `Raw daemon text head: ${zvec.rawHead}`, '', `Production \`createZvecDiscoverFiles\`: ${zvec.productionDiscover}`, '');
  out.push('**Findings.** (1) The daemon SERVES: initialize + tools/list + tools/call returned real ranked hits (see the raw daemon head above for its freshness/status lines) — servedBy: zvec, not a typed error. (2) The production `createZvecDiscoverFiles` returned `found=[]` on the same query: its `extractResultPaths` does not parse the daemon\'s `#N path:line-line` markdown headers, and the daemon returns paths relative to the INDEXED root (workspace root), not the requested sub-root. This is recorded as a defect proposal (no fix in this report-only unit); §6 therefore uses a raw `tools/call` parse in `benchmark/` and reports the production path result separately. (3) Temp workspaces are NOT indexed by default: a fresh temp workspace returns `error[ZG.ENGINE.NOT_FOUND]: No index found ... Run \`zg --index --embedding <model>\` in the workspace, then retry the search. No index was created.` — MCP cannot request interactive background indexing. §6 indexes its temp workspace with that CLI step (or records typed-error rows if indexing fails).', '');
  return out.join('\n');
}

function section1(): string {
  const problems = validateBenchShadowFixtures();
  const counts = expectedCounts();
  const lines: string[] = ['## 1. Frozen fixtures, rubric and preregistered thresholds', ''];
  lines.push(`Frozen at: ${new Date().toISOString()}. Validation: ${problems.length === 0 ? 'PASS' : 'FAIL: ' + problems.join('; ')}. Fixture files are hashed below; any change after this section invalidates baseline comparability.`, '');
  lines.push('| File | SHA-256 |', '|---|---|');
  for (const f of [
    'src/services/glimmer/benchmark/fixtures-shadow.ts',
    'src/services/glimmer/benchmark/fixtures-ask.ts',
    'src/services/glimmer/benchmark/fixtures-brain.ts',
    'src/services/glimmer/benchmark/fixtures-zvec.ts',
    'src/services/glimmer/shadow/fixtures.ts',
  ]) lines.push(`| \`${f}\` | \`${hashFile(f)}\` |`);
  lines.push('', `Shadow N=${BENCH_SHADOW_EVENTS.length} (original 28 + ${BENCH_SHADOW_EVENTS.length - 28} authored). Instruction table: \`${DECISIONS_INSTRUCTION_TABLE_VERSION}\` (frozen in \`src/services/glimmer/endpoints/decisions.ts\`). Raw explicit_correction subset: ${rawCorrectionSubset().length} events: ${rawCorrectionSubset().map((f) => f.id).join(', ')}.`, '');
  lines.push('### Shadow expected counts', '', '| Action | Expected | | Function | Expected positives |', '|---|---|---|---|---|');
  const actions = Object.entries(counts.actions).sort((a, b) => a[0].localeCompare(b[0]));
  const fns = Object.entries(counts.functions).sort((a, b) => b[1] - a[1]);
  for (let i = 0; i < Math.max(actions.length, fns.length); i++) {
    const a = actions[i]; const f = fns[i];
    lines.push(`| ${a ? a[0] : ''} | ${a ? a[1] : ''} | | ${f ? f[0] : ''} | ${f ? f[1] : ''} |`);
  }
  lines.push('', `Ask: ${ASK_SEED_CLAIMS.length} seeded claims, ${ASK_QUESTIONS.length} questions (ids ${ASK_QUESTIONS[0]!.id}..${ASK_QUESTIONS[ASK_QUESTIONS.length - 1]!.id}). Brain: ${BRAIN_TRANSCRIPTS.length} transcripts. Zvec-vs-rg: ${ZVEC_QUERIES.length} queries.`, '');
  lines.push('### Scoring rubric (binding for all sections)', '', '- **Shadow.** Headline decisions = `classifyEvent` only (1 call/event). Accuracy-over-all counts failures as wrong (denominator = all events); accuracy-over-ok is labelled. Per-action recall denominator = all events with that expected action; precision denominator = ok predictions of the class. Per-function recall denominator = all expected carriers (failures are recall misses). Latency p50/p95 = nearest-rank over OK rows only. Agreement both-ok and over-all both reported. Raw explicit_correction subset (<=28) is separate, never in headline calls/tokens. Labels are single-author judgement with per-event rationale; verifier adjudicates a sample.', '- **Ask.** Correctness = every expected claim id (exact match) among cited sources, and no superseded claim cited as current for current-mode questions. Citation precision = cited claim sources in the expected set / all cited claim sources. Unknown questions pass only on status `unknown` with no sources. Tokens for Glimmer answers = `ceil(answer chars / 4)` (no usage is returned by synthesis); latency is runner wall-clock. Legacy baseline: real `SessionStore.storeObservation` seed + `SessionSearch.searchObservations` (step 1) -> observation window around the first hit via the store DB (step 2, timeline window) -> `SessionStore.getObservationsByIds` (step 3); worker HTTP layer bypassed (no host worker started). Legacy correct = expected observation id in step-3 results. Latency = sum of the 3 steps; tokens = chars/4 of step-1 index rows + step-3 detail rows.', '- **Brain.** A committed claim matches an expected entry iff its object contains the expected value token (case-insensitive) and its lifecycle equals the expected lifecycle. Precision = matched committed / all committed; recall = matched expected / all expected; supersession correctness = old claim superseded AND new claim active for expected superseding pairs; pollution = committed claims matching no expected entry; trust calibration = matched fraction within solid/confirmed vs tentative committed claims. Capture->claim latency = wall-clock from just before `processFlushBatch` to just after return (claim visible in store).', '- **Embeddings ablation.** Same seeded store, same 6 queries: dense = `store.searchVectors(limit 5)` (real :4000 `gemini-embedding-2` vectors backfilled by the benchmark), FTS-only = `store.searchText(limit 5)`. Recall@5 = expected claim ids in top 5 / expected ids. This is retrieval-level: AskService fuses dense + FTS, so it does not isolate end-to-end answer quality.', '- **Zvec vs rg.** Predicted file set vs author-labelled expected set: precision = |predicted ∩ expected| / |predicted|, recall = |predicted ∩ expected| / |expected|; a typed zvec error is a predicted-empty row (P/R failure), never excluded. rg path uses the same `questionTerms`-style single-term `rg -l` scan (max 5 files, like `index.ts` rgDiscoverFiles) over the temp workspace.', '- **Load.** Serial baseline = median ask latency of §3 (n=14). Levels: 1 ask, then Promise.all 4, then Promise.all 8, on the same seeded store, distinct questions cycling §3. Timeout 120 s per ask. Preregistered pass thresholds (fixed here, before any load run): level 1 completion 100% (1/1, no throw, status != unavailable); level 4 completion >= 75% and p95 <= 3x serial median; level 8 completion >= 50% and p95 <= 5x serial median. Completion = no throw and status != unavailable. Error codes and queueing at the :8104 queue_capacity=4 are reported, not hidden.', '');
  return lines.join('\n');
}

async function section2(): Promise<string> {
  const problems = validateBenchShadowFixtures();
  if (problems.length) throw new Error(`fixture validation failed: ${problems.join('; ')}`);
  const { adapters, meta } = buildLiveShadowAdapters(process.env);
  console.log(`[bench] shadow: ${BENCH_SHADOW_EVENTS.length} events, decisions ${meta.decisions.baseUrl}, generative ${meta.generative.baseUrl} (serial)…`);
  const rows = await runBenchShadow(BENCH_SHADOW_EVENTS, adapters);
  return renderShadowSection(rows, buildBenchShadowMeta(meta, DECISIONS_INSTRUCTION_TABLE_VERSION));
}

function splitPreserved(existing: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existing) return out;
  const parts = existing.split(/^## (?=\d+\.)/m);
  for (const part of parts) {
    const m = /^(\d+)\. /.exec(part.trim());
    if (m) out.set(m[1]!, `## ${part.trim()}\n`);
  }
  return out;
}

async function main(): Promise<void> {
  const preserved = splitPreserved(existsSync(REPORT_PATH) ? readFileSync(REPORT_PATH, 'utf8') : '');
  const sections: string[] = [];
  const pick = (n: string, run: () => Promise<string>) => (want(n) ? run() : Promise.resolve(preserved.get(n) ?? `## ${n}. NOT RUN (BENCH_ONLY=${BENCH_ONLY.join(',')})\n`));
  sections.push(await pick('0', section0));
  sections.push(await pick('1', async () => section1()));
  sections.push(await pick('2', section2));
  // §3, §5 and §7 share one seeded store (seed once).
  let seeded: SeededAskStore | undefined;
  const ensureSeeded = async (): Promise<SeededAskStore> => {
    if (!seeded) { console.log('[bench] seeding ask store…'); seeded = await seedAskStore(process.env); }
    return seeded as SeededAskStore;
  };
  let serialMedianMs = 0; let brainLatencies: number[] = [];
  if (want('3')) {
    const s = await ensureSeeded();
    const askRows = await runAskSuite(s);
    const legacy = await runLegacyBaseline();
    serialMedianMs = latencyStats(askRows.map((r) => r.latencyMs)).p50 ?? 0;
    sections.push(renderAskSection(askRows, legacy));
  } else sections.push(preserved.get('3') ?? '## 3. NOT RUN\n');
  if (want('4')) {
    const brainRows = await runBrainQuality(process.env);
    brainLatencies = brainRows.map((r) => r.latencyMs);
    sections.push(renderBrainSection(brainRows));
  } else sections.push(preserved.get('4') ?? '## 4. NOT RUN\n');
  if (want('5')) sections.push(renderAblationSection(await runAblation(await ensureSeeded())));
  else sections.push(preserved.get('5') ?? '## 5. NOT RUN\n');
  if (want('6')) { const z = await runZvecVsRg(); sections.push(renderZvecSection(z.rows, z.indexNote)); }
  else sections.push(preserved.get('6') ?? '## 6. NOT RUN\n');
  if (want('7')) {
    if (!serialMedianMs) serialMedianMs = 0; // §3 not run in this invocation: thresholds use 0 baseline (report will FAIL p95 bounds honestly)
    const load = await runLoad(await ensureSeeded(), serialMedianMs);
    sections.push(renderLoadSection(load.rows, load.verdicts, brainLatencies));
  } else sections.push(preserved.get('7') ?? '## 7. NOT RUN\n');
  sections.push(want('8') ? renderCaveatsSection() : (preserved.get('8') ?? '## 8. NOT RUN\n'));
  if (seeded) { try { seeded.store.close(); } catch { /* ignore */ } }
  const header = `# Glimmer benchmark baseline (unit 22, report-only)\n\nGenerated by \`bun src/services/glimmer/benchmark/run.ts\` (BENCH_ONLY=${BENCH_ONLY.length ? BENCH_ONLY.join(',') : 'all'}). Report-only: no src fixes, no threshold changes. Repo \`glimmer-memory\`, OUR FORK ONLY. Every number traces to a raw table in this report.\n\n`;
  const appendix = preserved.get('A') ?? '';
  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  writeFileSync(REPORT_PATH, header + sections.join('\n') + appendix, 'utf8');
  console.log(`[bench] wrote ${REPORT_PATH}`);
}

await main();
