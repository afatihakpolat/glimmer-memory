/**
 * Shadow-compare entry point (Phase 2 Step A, task 10). Report-only.
 *
 *   bun src/services/glimmer/shadow/run.ts
 *
 * Replays every fixture in `fixtures.ts` through both decision heads
 * and writes `docs/glimmer-shadow-phase2a.md` (relative to the
 * glimmer-memory root). Endpoint failures become failure rows in the
 * report — the script still exits 0 and writes the report when a side
 * is down.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLiveShadowAdapters, generateShadowReport, runShadow } from './runner.js';
import { SHADOW_EVENTS, validateShadowFixtures } from './fixtures.js';
import { DECISIONS_INSTRUCTION_TABLE_VERSION } from '../endpoints/decisions.js';
import { summarize } from './metrics.js';

async function main(): Promise<void> {
  const problems = validateShadowFixtures();
  if (problems.length > 0) {
    console.error(`[shadow] fixture validation problems:\n${problems.join('\n')}`);
    process.exitCode = 1;
    return;
  }
  const { adapters, meta } = buildLiveShadowAdapters(process.env);
  console.log(`[shadow] running ${SHADOW_EVENTS.length} synthetic events against decisions (${meta.decisions.baseUrl}) and generative (${meta.generative.baseUrl})…`);
  const rows = await runShadow(SHADOW_EVENTS, adapters);
  const summary = summarize(rows);
  const report = generateShadowReport(rows, {
    generatedAt: new Date().toISOString(),
    instructionTableVersion: DECISIONS_INSTRUCTION_TABLE_VERSION,
    ...meta,
  });
  const reportPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'docs', 'glimmer-shadow-phase2a.md');
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, report, 'utf8');
  console.log(`[shadow] wrote ${reportPath}`);
  console.log(
    `[shadow] N=${summary.n} agreement=${summary.agreement === null ? 'n/a' : `${(summary.agreement * 100).toFixed(1)}%`} `
    + `(n=${summary.agreementN}) decisions p50/p95=${summary.decisions.latency.p50 ?? 'n/a'}/${summary.decisions.latency.p95 ?? 'n/a'}ms `
    + `(n=${summary.decisions.latency.n}) generative p50/p95=${summary.generative.latency.p50 ?? 'n/a'}/${summary.generative.latency.p95 ?? 'n/a'}ms `
    + `(n=${summary.generative.latency.n}) failures decisions=${summary.decisions.failed} generative=${summary.generative.failed}`,
  );
}

await main();
