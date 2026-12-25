/**
 * Pure metrics for the shadow-compare harness (Phase 2 Step A, task 10).
 *
 * No I/O, no endpoint knowledge: operates on `ShadowRow` records produced
 * by the runner. Latency percentiles are over *successful* `classifyEvent`
 * calls only (measured wall-clock by the runner); failed attempts are
 * counted separately and never enter accuracy / agreement / latency math.
 * Nearest-rank percentile: `p50` of [10,20,30,40] is 20, `p95` is 40.
 */
import { DECISION_ACTIONS, type DecisionAction, type InfoFunction } from '../contracts.js';

export type SideName = 'decisions' | 'generative';

export interface SideOutcome {
  ok: boolean;
  /** Present when `ok`. */
  action?: DecisionAction;
  functions?: InfoFunction[];
  /** Endpoint-reported latency (ms), when available. */
  reportedLatencyMs?: number;
  /** Runner-measured wall-clock latency (ms) of the classifyEvent call. */
  latencyMs: number;
  /** Content-free error code when `!ok` (never message/body content). */
  errorCode?: string;
  /** Raw `explicit_correction` probability (decisions side only), else null. */
  explicitCorrection?: number | null;
  /** Token usage normalised from either endpoint's shape, else null. */
  usage?: { inputTokens: number | null; outputTokens: number | null } | null;
  usageStatus?: 'available' | 'unavailable';
  /** True when the side's raw/explicit-correction capture also failed (decisions only). */
  rawErrorCode?: string | null;
}

export interface ShadowRow {
  id: string;
  group: string;
  expected: { action: DecisionAction; functions: InfoFunction[] };
  decisions: SideOutcome;
  generative: SideOutcome;
}

export function errorCodeOf(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return 'untyped_error';
}

/** Normalise a decisions (`input_tokens`/`output_tokens`) or OpenAI (`prompt_tokens`/`completion_tokens`) usage object. */
export function normalizeUsage(raw: unknown): { inputTokens: number | null; outputTokens: number | null } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  const pick = (...keys: string[]): number | null => {
    for (const key of keys) {
      const value = rec[key];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
    return null;
  };
  const inputTokens = pick('input_tokens', 'prompt_tokens');
  const outputTokens = pick('output_tokens', 'completion_tokens');
  if (inputTokens === null && outputTokens === null) return null;
  return { inputTokens, outputTokens };
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1]!;
}

export function latencyStats(values: readonly number[]): {
  n: number; p50: number | null; p95: number | null; mean: number | null;
} {
  if (values.length === 0) return { n: 0, p50: null, p95: null, mean: null };
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  return { n: values.length, p50: percentile(values, 50), p95: percentile(values, 95), mean };
}

export function jaccard(a: readonly InfoFunction[], b: readonly InfoFunction[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  const union = new Set([...setA, ...setB]);
  if (union.size === 0) return 1; // both empty: perfect agreement on functions
  let intersection = 0;
  for (const fn of setA) if (setB.has(fn)) intersection += 1;
  return intersection / union.size;
}

/** 4x4 confusion matrix: rows = `rowOf`, cols = `colOf`, both over DECISION_ACTIONS order. */
export function confusionMatrix(
  rows: readonly ShadowRow[],
  rowOf: (row: ShadowRow) => DecisionAction | undefined,
  colOf: (row: ShadowRow) => DecisionAction | undefined,
): { order: readonly DecisionAction[]; counts: number[][] } {
  const index = new Map(DECISION_ACTIONS.map((a, i) => [a, i] as const));
  const counts: number[][] = DECISION_ACTIONS.map(() => DECISION_ACTIONS.map(() => 0));
  for (const row of rows) {
    const r = rowOf(row);
    const c = colOf(row);
    if (r === undefined || c === undefined) continue; // failed side: excluded
    const ri = index.get(r);
    const ci = index.get(c);
    if (ri !== undefined && ci !== undefined) counts[ri]![ci]! += 1;
  }
  return { order: DECISION_ACTIONS, counts };
}

export interface SideMetrics {
  ok: number;
  failed: number;
  /** Accuracy vs authored expected action, over ok rows only; null when no ok rows. */
  accuracy: number | null;
  /** Mean Jaccard (predicted vs expected functions) over ok rows; null when no ok rows. */
  meanJaccard: number | null;
  /** Per-function agreement (predicted membership === expected membership) over ok rows. */
  perFunction: Record<string, { agreement: number | null; predicted: number; expected: number }>;
  latency: ReturnType<typeof latencyStats>;
  failuresByCode: Record<string, number>;
  usage: {
    available: number;
    unavailable: number;
    inputTokens: number | null; // summed over available rows; null when none
    outputTokens: number | null;
  };
}

export function sideMetrics(rows: readonly ShadowRow[], side: SideName): SideMetrics {
  const outcomes = rows.map((r) => (side === 'decisions' ? r.decisions : r.generative));
  const okRows = rows.filter((r) => (side === 'decisions' ? r.decisions : r.generative).ok);
  const failuresByCode: Record<string, number> = {};
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      const code = outcome.errorCode ?? 'unknown';
      failuresByCode[code] = (failuresByCode[code] ?? 0) + 1;
    }
  }
  const accuracy = okRows.length === 0
    ? null
    : okRows.filter((r) => (side === 'decisions' ? r.decisions.action : r.generative.action) === r.expected.action).length / okRows.length;
  const meanJaccard = okRows.length === 0
    ? null
    : okRows.reduce((sum, r) => sum + jaccard(side === 'decisions' ? r.decisions.functions! : r.generative.functions!, r.expected.functions), 0) / okRows.length;

  const perFunction: SideMetrics['perFunction'] = {};
  for (const fn of ['decision', 'correction', 'failure'] as const) {
    const predicted = okRows.filter((r) => (side === 'decisions' ? r.decisions.functions! : r.generative.functions!).includes(fn)).length;
    const expected = okRows.filter((r) => r.expected.functions.includes(fn)).length;
    const agreement = okRows.length === 0
      ? null
      : okRows.filter((r) => (side === 'decisions' ? r.decisions.functions! : r.generative.functions!).includes(fn) === r.expected.functions.includes(fn)).length / okRows.length;
    perFunction[fn] = { agreement, predicted, expected };
  }

  let usageAvailable = 0;
  let usageUnavailable = 0;
  let inputSum = 0;
  let outputSum = 0;
  let hasInput = false;
  let hasOutput = false;
  for (const outcome of outcomes) {
    if (!outcome.ok) continue;
    if (outcome.usageStatus === 'available' && outcome.usage) {
      usageAvailable += 1;
      if (outcome.usage.inputTokens !== null) { inputSum += outcome.usage.inputTokens; hasInput = true; }
      if (outcome.usage.outputTokens !== null) { outputSum += outcome.usage.outputTokens; hasOutput = true; }
    } else {
      usageUnavailable += 1;
    }
  }

  return {
    ok: okRows.length,
    failed: outcomes.length - okRows.length,
    accuracy,
    meanJaccard,
    perFunction,
    latency: latencyStats(outcomes.filter((o) => o.ok).map((o) => o.latencyMs)),
    failuresByCode,
    usage: {
      available: usageAvailable,
      unavailable: usageUnavailable,
      inputTokens: hasInput ? inputSum : null,
      outputTokens: hasOutput ? outputSum : null,
    },
  };
}

export interface ExplicitCorrectionGroupStats {
  group: string;
  n: number;
  mean: number | null;
  p50: number | null;
  min: number | null;
  max: number | null;
}

/** Raw explicit_correction probability (decisions side only), grouped by fixture group. */
export function explicitCorrectionByGroup(rows: readonly ShadowRow[]): ExplicitCorrectionGroupStats[] {
  const groups: string[] = [];
  for (const row of rows) if (!groups.includes(row.group)) groups.push(row.group);
  return groups.map((group) => {
    const values = rows
      .filter((r) => r.group === group && typeof r.decisions.explicitCorrection === 'number')
      .map((r) => r.decisions.explicitCorrection as number);
    if (values.length === 0) return { group, n: 0, mean: null, p50: null, min: null, max: null };
    return {
      group,
      n: values.length,
      mean: values.reduce((s, v) => s + v, 0) / values.length,
      p50: percentile(values, 50),
      min: Math.min(...values),
      max: Math.max(...values),
    };
  });
}

export interface ShadowSummary {
  n: number;
  decisions: SideMetrics;
  generative: SideMetrics;
  /** Action agreement over rows where BOTH sides succeeded; null when no such rows. */
  agreement: number | null;
  agreementN: number;
  confusion: {
    decisionsVsExpected: ReturnType<typeof confusionMatrix>;
    generativeVsExpected: ReturnType<typeof confusionMatrix>;
    decisionsVsGenerative: ReturnType<typeof confusionMatrix>;
  };
  explicitCorrectionByGroup: ExplicitCorrectionGroupStats[];
}

export function summarize(rows: readonly ShadowRow[]): ShadowSummary {
  const bothOk = rows.filter((r) => r.decisions.ok && r.generative.ok);
  return {
    n: rows.length,
    decisions: sideMetrics(rows, 'decisions'),
    generative: sideMetrics(rows, 'generative'),
    agreement: bothOk.length === 0 ? null : bothOk.filter((r) => r.decisions.action === r.generative.action).length / bothOk.length,
    agreementN: bothOk.length,
    confusion: {
      decisionsVsExpected: confusionMatrix(rows, (r) => r.expected.action, (r) => r.decisions.ok ? r.decisions.action : undefined),
      generativeVsExpected: confusionMatrix(rows, (r) => r.expected.action, (r) => r.generative.ok ? r.generative.action : undefined),
      decisionsVsGenerative: confusionMatrix(rows, (r) => r.decisions.ok ? r.decisions.action : undefined, (r) => r.generative.ok ? r.generative.action : undefined),
    },
    explicitCorrectionByGroup: explicitCorrectionByGroup(rows),
  };
}

export function fmtPct(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

export function fmtNum(value: number | null, digits = 3): string {
  return value === null ? 'n/a' : value.toFixed(digits);
}

export function fmtMs(value: number | null): string {
  return value === null ? 'n/a' : `${Math.round(value)} ms`;
}
