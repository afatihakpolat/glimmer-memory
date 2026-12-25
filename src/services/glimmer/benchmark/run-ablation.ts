/**
 * Verifier-ablation entry point (unit 31). Writes ONLY
 * docs/glimmer-verifier-ablation.md.
 *
 *   bun src/services/glimmer/benchmark/run-ablation.ts
 *   ABLATION_IDS=brain-01,abl-01 bun ...   # smoke subset only
 *
 * Environment (isolated, per gates §0):
 *   HOME / USERPROFILE = C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home
 *   BUN_INSTALL unset; bun = <HOME>\.bun\bin\bun.exe (1.5.0)
 *   cwd = glimmer-memory root. GLIMMER_* env untouched (defaults
 *   :4000 decisions, :8104 LLM, :4000 embeddings).
 * Fixture hashes are computed before the live run and rendered
 * before live results in the report. Runs are serial trios
 * (full -> off -> selective per transcript); do not run other
 * live LLM calls concurrently.
 */
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGlimmerConfig } from '../config.js';
import { ABLATION_BRAIN_TRANSCRIPTS, validateAblationFixtures } from './fixtures-brain-ablation.js';
import { BRAIN_TRANSCRIPTS } from './fixtures-brain.js';
import { renderAblationReport, runAblation } from './runner-brain-ablation.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const REPORT_PATH = join(ROOT, 'docs', 'glimmer-verifier-ablation.md');

function hashFile(rel: string): string {
  return createHash('sha256').update(readFileSync(join(ROOT, rel))).digest('hex');
}

function gitHead(): string {
  try { return execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
}
function gitBranch(): string {
  try { return execSync('git rev-parse --abbrev-ref HEAD', { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
}

async function fetchJson(url: string, timeoutMs = 5000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return { status: `http_${response.status}` };
    return await response.json();
  } catch {
    return { status: 'unavailable' };
  } finally { clearTimeout(timer); }
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  const config = loadGlimmerConfig(process.env);
  const models = await fetchJson(`${config.decision.baseUrl}/models`) as { data?: Array<{ id: string }> } | { status?: string };
  const health = await fetchJson('http://127.0.0.1:8104/health') as Record<string, unknown> | { status?: string };
  const probes: string[] = [];
  const modelList = (models as { data?: Array<{ id: string }> }).data;
  if (Array.isArray(modelList)) {
    probes.push(`:4000 /v1/models at ${startedAt}: ok, ${modelList.length} models: ${modelList.map((m) => m.id).join(', ')}.`);
  } else {
    probes.push(`:4000 /v1/models at ${startedAt}: ${(models as { status?: string }).status ?? 'unavailable'}.`);
  }
  const h = health as Record<string, unknown>;
  if (health && typeof health === 'object' && h.status === 'ok') {
    probes.push(`:8104 /health at ${startedAt}: status=ok busy=${String(h.busy)} active=${String(h.active)} pending=${String(h.pending)} queue_capacity=${String(h.queue_capacity)}.`);
  } else {
    probes.push(`:8104 /health at ${startedAt}: ${JSON.stringify(health).slice(0, 200)}.`);
  }
  // Freeze hashes BEFORE any live run.
  const fixtureHashes: Record<string, string> = {
    'src/services/glimmer/benchmark/fixtures-brain.ts': hashFile('src/services/glimmer/benchmark/fixtures-brain.ts'),
    'src/services/glimmer/benchmark/fixtures-brain-ablation.ts': hashFile('src/services/glimmer/benchmark/fixtures-brain-ablation.ts'),
  };
  console.log(`[bench-abl] fixture hashes: ${JSON.stringify(fixtureHashes)}`);
  const allTranscripts = [...BRAIN_TRANSCRIPTS, ...ABLATION_BRAIN_TRANSCRIPTS];
  const only = (process.env.ABLATION_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const transcripts = only.length ? allTranscripts.filter((t) => only.includes(t.id)) : allTranscripts;
  if (only.length) console.log(`[bench-abl] ABLATION_IDS filter: ${transcripts.map((t) => t.id).join(',')}`);
  const rows = await runAblation(process.env, transcripts);
  const finishedAt = new Date().toISOString();
  const report = renderAblationReport(rows, {
    startedAt, finishedAt, head: gitHead(), branch: gitBranch(),
    llmModel: config.llm.model, decisionModel: config.decision.model ?? 'unknown',
    embeddingModel: config.embeddings.model,
    llmBaseUrl: config.llm.baseUrl, decisionBaseUrl: config.decision.baseUrl ?? 'unknown',
    embeddingBaseUrl: config.embeddings.baseUrl,
    probes, fixtureHashes, ablationValidation: validateAblationFixtures(),
  });
  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  writeFileSync(REPORT_PATH, report, 'utf8');
  console.log(`[bench-abl] wrote ${REPORT_PATH} (${rows.length} rows)`);
  void existsSync;
}

await main();
