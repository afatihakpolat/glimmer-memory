/**
 * Benchmark shadow runner (unit 22). Production-path accounting:
 * headline decisions metrics come from `classifyEvent` ONLY — exactly
 * 1 call per event. `classifyEvent` discards endpoint usage by design,
 * so headline decisions usage is `unavailable` for every ok row (this
 * is a real property of the production path, not a harness shortcut).
 * The raw `explicit_correction` capture (a second `requestDecisions`
 * call) runs ONLY on the labelled subset (<= 28) and is reported
 * separately; its usage is never folded into headline calls/tokens.
 * Generative side: 1 `classifyEvent` call per event via the recording
 * wrapper in `shadow/runner.ts` (usage captured when the endpoint
 * returns one).
 */
import { buildLiveShadowAdapters, type ShadowAdapters } from '../shadow/runner.js';
import { errorCodeOf, normalizeUsage, type ShadowRow, type SideOutcome } from '../shadow/metrics.js';
import { toDecisionRequest, type ShadowFixture } from '../shadow/fixtures.js';
import { BENCH_SHADOW_EVENTS, rawCorrectionSubset } from './fixtures-shadow.js';

export interface BenchShadowMeta {
  generatedAt: string;
  instructionTableVersion: string;
  decisions: { baseUrl: string; model: string; timeoutMs: number; functionThreshold: number };
  generative: { baseUrl: string; model: string };
  rawSubsetIds: string[];
}

export async function runBenchShadow(
  fixtures: readonly ShadowFixture[] = BENCH_SHADOW_EVENTS,
  adapters: ShadowAdapters,
  rawSubset: readonly ShadowFixture[] = rawCorrectionSubset(fixtures),
): Promise<ShadowRow[]> {
  const rawIds = new Set(rawSubset.map((f) => f.id));
  const rows: ShadowRow[] = [];
  for (let i = 0; i < fixtures.length; i += 1) {
    const fixture = fixtures[i]!;
    const req = toDecisionRequest(fixture, i + 1);

    const dStart = Date.now();
    let decisions: SideOutcome;
    try {
      const result = await adapters.decisions.classifyEvent(req);
      decisions = {
        ok: true, action: result.action, functions: result.functions,
        reportedLatencyMs: result.latency_ms, latencyMs: Date.now() - dStart,
        explicitCorrection: null, usage: null, usageStatus: 'unavailable', rawErrorCode: null,
      };
    } catch (err) {
      decisions = { ok: false, latencyMs: Date.now() - dStart, errorCode: errorCodeOf(err), explicitCorrection: null, usage: null, usageStatus: 'unavailable', rawErrorCode: null };
    }
    if (rawIds.has(fixture.id)) {
      try {
        const raw = await adapters.decisions.captureExplicitCorrection(req);
        decisions.explicitCorrection = raw.explicitCorrection;
        decisions.rawErrorCode = raw.rawErrorCode;
        // Subset-only usage: keep on the row but renderers must treat
        // it as subset-only, never headline. Mark via rawErrorCode
        // sibling field by storing usage only when subset — headline
        // counters in the report use a dedicated subset table.
        if (decisions.ok) { decisions.usage = raw.usage; decisions.usageStatus = raw.usageStatus; }
      } catch (err) {
        decisions.rawErrorCode = errorCodeOf(err);
      }
    }

    const gStart = Date.now();
    let generative: SideOutcome;
    try {
      const call = await adapters.generative.classifyEvent(req);
      generative = {
        ok: true, action: call.result.action, functions: call.result.functions,
        reportedLatencyMs: call.result.latency_ms, latencyMs: Date.now() - gStart,
        usage: call.usage, usageStatus: call.usageStatus,
      };
    } catch (err) {
      generative = { ok: false, latencyMs: Date.now() - gStart, errorCode: errorCodeOf(err), usage: null, usageStatus: 'unavailable' };
    }
    rows.push({ id: fixture.id, group: fixture.group, expected: fixture.expected, decisions, generative });
  }
  return rows;
}

export function buildBenchShadowMeta(adaptersMeta: Omit<BenchShadowMeta, 'generatedAt' | 'instructionTableVersion' | 'rawSubsetIds'>, instructionTableVersion: string, fixtures: readonly ShadowFixture[] = BENCH_SHADOW_EVENTS): BenchShadowMeta {
  return {
    generatedAt: new Date().toISOString(),
    instructionTableVersion,
    ...adaptersMeta,
    rawSubsetIds: rawCorrectionSubset(fixtures).map((f) => f.id),
  };
}

export { buildLiveShadowAdapters, normalizeUsage };
