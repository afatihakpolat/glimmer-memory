/**
 * Benchmark metrics (unit 22, report-only). Pure math over canned rows —
 * no I/O, no endpoint knowledge. Failure semantics are the contract #6
 * pins and differ deliberately from `shadow/metrics.ts` (which excludes
 * failures from accuracy/agreement):
 *
 * - Action accuracy-over-all counts a failed side as wrong; the
 *   denominator is every event. Accuracy-over-ok is reported alongside
 *   and labelled as such.
 * - Per-action recall denominator = ALL events with that expected
 *   action (failures are recall misses). Precision denominator = ok
 *   predictions of that class only.
 * - Per-function recall denominator = ALL events expected to carry the
 *   function (a failed row is a recall miss and no false positive).
 *   Function agreement is reported over-all (failure = disagreement)
 *   and over-ok.
 * - Latency percentiles are nearest-rank over OK rows only, labelled
 *   `ok n=…` everywhere they are rendered.
 */
import { DECISION_ACTIONS, INFO_FUNCTIONS, type DecisionAction, type InfoFunction } from '../contracts.js';
import { latencyStats, percentile, type ShadowRow } from '../shadow/metrics.js';

export type BenchSide = 'decisions' | 'generative';

export function sideOutcome(row: ShadowRow, side: BenchSide): ShadowRow['decisions'] {
  return side === 'decisions' ? row.decisions : row.generative;
}

export function outcomeAction(row: ShadowRow, side: BenchSide): DecisionAction | undefined {
  const o = sideOutcome(row, side);
  return o.ok ? o.action : undefined;
}

export interface ClassPR {
  tp: number; fp: number; fn: number;
  precision: number | null; recall: number | null; f1: number | null;
}

function pr(tp: number, fp: number, fn: number): ClassPR {
  const precision = tp + fp === 0 ? null : tp / (tp + fp);
  const recall = tp + fn === 0 ? null : tp / (tp + fn);
  const f1 = precision === null || recall === null || precision + recall === 0 ? null : (2 * precision * recall) / (precision + recall);
  return { tp, fp, fn, precision, recall, f1 };
}

export function actionPR(rows: readonly ShadowRow[], side: BenchSide): Record<DecisionAction, ClassPR> {
  const out = {} as Record<DecisionAction, ClassPR>;
  for (const action of DECISION_ACTIONS) {
    let tp = 0; let fp = 0; let fn = 0;
    for (const row of rows) {
      const pred = outcomeAction(row, side);
      const expected = row.expected.action === action;
      if (pred === action && expected) tp += 1;
      else if (pred === action && !expected) fp += 1;
      else if (expected && pred !== action) fn += 1; // includes failures (pred undefined)
    }
    out[action] = pr(tp, fp, fn);
  }
  return out;
}

export function functionPR(rows: readonly ShadowRow[], side: BenchSide): Record<InfoFunction, ClassPR & { agreementAll: number | null; agreementOk: number | null; predictedOk: number; expectedAll: number }> {
  const out = {} as ReturnType<typeof functionPR>;
  for (const fn of INFO_FUNCTIONS) {
    let tp = 0; let fp = 0; let fnMiss = 0; let agreeAll = 0; let agreeOk = 0; let okN = 0; let predictedOk = 0; let expectedAll = 0;
    for (const row of rows) {
      const o = sideOutcome(row, side);
      const expected = row.expected.functions.includes(fn);
      if (expected) expectedAll += 1;
      const predicted = o.ok ? (o.functions ?? []).includes(fn) : false;
      if (o.ok) {
        okN += 1;
        if (predicted) predictedOk += 1;
        if (predicted === expected) agreeOk += 1;
      }
      if (o.ok && predicted && expected) tp += 1;
      else if (o.ok && predicted && !expected) fp += 1;
      else if (expected && (!o.ok || !predicted)) fnMiss += 1;
      // over-all agreement: a failed row never counts as agreeing.
      if (o.ok && predicted === expected) agreeAll += 1;
    }
    out[fn] = {
      ...pr(tp, fp, fnMiss),
      agreementAll: rows.length === 0 ? null : agreeAll / rows.length,
      agreementOk: okN === 0 ? null : agreeOk / okN,
      predictedOk, expectedAll,
    };
  }
  return out;
}

export interface SideAccuracy {
  ok: number; failed: number; total: number;
  accuracyAll: number | null; accuracyOk: number | null;
}

export function sideAccuracy(rows: readonly ShadowRow[], side: BenchSide): SideAccuracy {
  const okRows = rows.filter((r) => sideOutcome(r, side).ok);
  const correct = okRows.filter((r) => outcomeAction(r, side) === r.expected.action).length;
  return {
    ok: okRows.length,
    failed: rows.length - okRows.length,
    total: rows.length,
    accuracyAll: rows.length === 0 ? null : correct / rows.length,
    accuracyOk: okRows.length === 0 ? null : correct / okRows.length,
  };
}

export function actionAgreement(rows: readonly ShadowRow[]): { bothOk: number; agreeBothOk: number | null; agreementAll: number | null; agreeAllCount: number } {
  const bothOk = rows.filter((r) => r.decisions.ok && r.generative.ok);
  const agreeBoth = bothOk.filter((r) => r.decisions.action === r.generative.action).length;
  const agreeAll = rows.filter((r) => r.decisions.ok && r.generative.ok && r.decisions.action === r.generative.action).length;
  return {
    bothOk: bothOk.length,
    agreeBothOk: bothOk.length === 0 ? null : agreeBoth / bothOk.length,
    agreementAll: rows.length === 0 ? null : agreeAll / rows.length,
    agreeAllCount: agreeAll,
  };
}

/** 4x4 ok-only confusion plus, per expected class, how many rows failed on this side. */
export function confusionWithFailures(rows: readonly ShadowRow[], side: BenchSide): { counts: number[][]; failuresByExpected: number[] } {
  const index = new Map(DECISION_ACTIONS.map((a, i) => [a, i] as const));
  const counts: number[][] = DECISION_ACTIONS.map(() => DECISION_ACTIONS.map(() => 0));
  const failuresByExpected = DECISION_ACTIONS.map(() => 0);
  for (const row of rows) {
    const pred = outcomeAction(row, side);
    if (pred === undefined) { failuresByExpected[index.get(row.expected.action)!] += 1; continue; }
    counts[index.get(row.expected.action)!]![index.get(pred)!] += 1;
  }
  return { counts, failuresByExpected };
}

export interface SetPR { tp: number; fp: number; fn: number; precision: number | null; recall: number | null }

export function filePR(predicted: readonly string[], expected: readonly string[]): SetPR {
  const p = new Set(predicted); const e = new Set(expected);
  const tp = [...e].filter((x) => p.has(x)).length;
  return { tp, fp: p.size - tp, fn: e.size - tp, precision: p.size === 0 ? null : tp / p.size, recall: e.size === 0 ? null : tp / e.size };
}

export function recallAtK(retrievedIds: readonly string[], expectedIds: readonly string[], k: number): number | null {
  if (expectedIds.length === 0) return null;
  const top = new Set(retrievedIds.slice(0, k));
  return expectedIds.filter((id) => top.has(id)).length / expectedIds.length;
}

export interface BrainClaimMatch {
  subject: string; predicate: string; object: string; statement: string;
  scopeKind: string; trustTier: string; lifecycle: string;
}

export interface BrainExpected {
  value: string; lifecycle: 'active' | 'superseded'; trust?: 'solid' | 'confirmed' | 'tentative';
  supersedesValue?: string;
}

export function matchBrainClaims(committed: readonly BrainClaimMatch[], expected: readonly BrainExpected[]): {
  matchedExpected: boolean[]; matchedCommitted: boolean[];
} {
  const used = new Set<number>();
  const matchedExpected = expected.map((exp) => {
    for (let i = 0; i < committed.length; i += 1) {
      if (used.has(i)) continue;
      const c = committed[i]!;
      if (c.lifecycle === exp.lifecycle && c.object.toLowerCase().includes(exp.value.toLowerCase())) {
        used.add(i); return true;
      }
    }
    return false;
  });
  return { matchedExpected, matchedCommitted: committed.map((_, i) => used.has(i)) };
}

// ---------------------------------------------------------------------------
// Unit 31 verifier-ablation metrics (additive; matchBrainClaims unchanged)
// ---------------------------------------------------------------------------

export interface BrainRowLike {
  committed: readonly BrainClaimMatch[];
  expected: readonly BrainExpected[];
  matchedExpected: readonly boolean[];
  matchedCommitted: readonly boolean[];
}

export interface BrainModeSummary {
  transcripts: number;
  expectedTotal: number;
  matchedExpected: number;
  committedTotal: number;
  matchedCommitted: number;
  precisionMicro: number | null;
  recallMicro: number | null;
  /** Mean of per-transcript precision over transcripts with >=1 committed. */
  precisionMacro: number | null;
  precisionMacroN: number;
  /** Mean of per-transcript recall over transcripts with >=1 expected. */
  recallMacro: number | null;
  recallMacroN: number;
  pollution: number;
  /** Unmatched committed claims with trustTier 'solid' only. */
  solidPollution: number;
  /** Unmatched committed claims with trustTier 'confirmed' only. */
  confirmedPollution: number;
  /** High-trust pollution: solid + confirmed unmatched (gate definition). */
  highTrustPollution: number;
  /** Unmatched committed claims with trustTier 'tentative'. */
  tentativePollution: number;
}

export function summarizeBrainRows(rows: readonly BrainRowLike[]): BrainModeSummary {
  let expectedTotal = 0; let matchedExpected = 0; let committedTotal = 0; let matchedCommitted = 0;
  let pollution = 0; let solidPollution = 0; let confirmedPollution = 0; let tentativePollution = 0;
  const precisions: number[] = []; const recalls: number[] = [];
  for (const r of rows) {
    expectedTotal += r.expected.length;
    matchedExpected += r.matchedExpected.filter(Boolean).length;
    committedTotal += r.committed.length;
    matchedCommitted += r.matchedCommitted.filter(Boolean).length;
    r.committed.forEach((c, i) => {
      if (!r.matchedCommitted[i]) {
        pollution += 1;
        if (c.trustTier === 'solid') solidPollution += 1;
        else if (c.trustTier === 'confirmed') confirmedPollution += 1;
        else if (c.trustTier === 'tentative') tentativePollution += 1;
      }
    });
    if (r.committed.length > 0) precisions.push(r.matchedCommitted.filter(Boolean).length / r.committed.length);
    if (r.expected.length > 0) recalls.push(r.matchedExpected.filter(Boolean).length / r.expected.length);
  }
  const mean = (xs: readonly number[]): number | null => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);
  return {
    transcripts: rows.length, expectedTotal, matchedExpected, committedTotal, matchedCommitted,
    precisionMicro: committedTotal === 0 ? null : matchedCommitted / committedTotal,
    recallMicro: expectedTotal === 0 ? null : matchedExpected / expectedTotal,
    precisionMacro: mean(precisions), precisionMacroN: precisions.length,
    recallMacro: mean(recalls), recallMacroN: recalls.length,
    pollution, solidPollution, confirmedPollution,
    highTrustPollution: solidPollution + confirmedPollution, tentativePollution,
  };
}

/** Re-run the matchBrainClaims greedy pairing and check trust tiers. */
export function tierExactStats(committed: readonly BrainClaimMatch[], expected: readonly BrainExpected[]): {
  matched: number; tierExact: number; tierExactRate: number | null; checkable: number;
  pairs: Array<{ committedIndex: number; expectedIndex: number; trustMatch: boolean }>;
} {
  const used = new Set<number>();
  const pairs: Array<{ committedIndex: number; expectedIndex: number; trustMatch: boolean }> = [];
  expected.forEach((exp, expectedIndex) => {
    for (let i = 0; i < committed.length; i++) {
      if (used.has(i)) continue;
      const c = committed[i]!;
      if (c.lifecycle === exp.lifecycle && c.object.toLowerCase().includes(exp.value.toLowerCase())) {
        used.add(i);
        pairs.push({ committedIndex: i, expectedIndex, trustMatch: exp.trust !== undefined && c.trustTier === exp.trust });
        return;
      }
    }
  });
  // Expected entries without a trust label cannot be tier-checked; they
  // count as matched but not tier-exact-checkable. Callers in unit 31
  // use fixtures where every entry has trust, so this is exact there.
  const checkable = pairs.filter((p) => expected[p.expectedIndex]?.trust !== undefined);
  return {
    matched: pairs.length,
    tierExact: checkable.filter((p) => p.trustMatch).length,
    tierExactRate: checkable.length === 0 ? null : checkable.filter((p) => p.trustMatch).length / checkable.length,
    checkable: checkable.length,
    pairs,
  };
}

export interface SupersessionPairResult { value: string; supersedesValue: string; ok: boolean }

export function supersessionResults(committed: readonly BrainClaimMatch[], expected: readonly BrainExpected[]): SupersessionPairResult[] {
  return expected.filter((e) => e.supersedesValue).map((pair) => {
    const oldOk = committed.some((c) => c.object.toLowerCase().includes(pair.supersedesValue!.toLowerCase()) && c.lifecycle === 'superseded');
    const newOk = committed.some((c) => c.object.toLowerCase().includes(pair.value.toLowerCase()) && c.lifecycle === 'active');
    return { value: pair.value, supersedesValue: pair.supersedesValue!, ok: oldOk && newOk };
  });
}

/** Parse the event id out of a `event:<id>:session:...` locator. */
export function eventIdFromLocator(locator: string): string | null {
  const parts = locator.split(':');
  return parts[0] === 'event' && parts[1] ? parts[1] : null;
}

/** Actor-set (sorted, unique) for a claim's evidence locators via event-id join. */
export function actorSetForLocators(locators: readonly string[], actorsByEventId: ReadonlyMap<string, string>): string[] {
  const actors = new Set<string>();
  for (const locator of locators) {
    const id = eventIdFromLocator(locator);
    const actor = id ? actorsByEventId.get(id) : undefined;
    if (actor) actors.add(actor);
  }
  return [...actors].sort();
}

export function fmtPct(v: number | null | undefined): string {
  return v === null || v === undefined ? 'n/a' : `${(v * 100).toFixed(1)}%`;
}

export function fmtNum(v: number | null | undefined, digits = 3): string {
  return v === null || v === undefined ? 'n/a' : v.toFixed(digits);
}

export function fmtMs(v: number | null | undefined): string {
  return v === null || v === undefined ? 'n/a' : `${Math.round(v)} ms`;
}

export { latencyStats, percentile };
export type { ShadowRow };
