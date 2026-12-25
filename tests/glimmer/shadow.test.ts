/**
 * Shadow-compare harness unit tests (Phase 2 Step A, task 10).
 * Deterministic: fake adapters + canned rows. No network.
 */
import { describe, expect, it } from 'bun:test';
import {
  SHADOW_EVENTS, SHADOW_GROUPS, toDecisionRequest, validateShadowFixtures,
} from '../../src/services/glimmer/shadow/fixtures.js';
import {
  confusionMatrix, errorCodeOf, explicitCorrectionByGroup, fmtPct, jaccard,
  latencyStats, normalizeUsage, percentile, sideMetrics, summarize,
  type ShadowRow, type SideOutcome,
} from '../../src/services/glimmer/shadow/metrics.js';
import {
  generateShadowReport, runShadow, type GenerativeCall, type ShadowAdapters,
} from '../../src/services/glimmer/shadow/runner.js';
import type { DecisionAction, DecisionRequest, DecisionResult, InfoFunction } from '../../src/services/glimmer/contracts.js';
import { DecisionError, InvalidDecisionError } from '../../src/services/glimmer/endpoints/errors.js';

function okOutcome(action: DecisionAction, functions: InfoFunction[], latencyMs: number, extra: Partial<SideOutcome> = {}): SideOutcome {
  return { ok: true, action, functions, latencyMs, usage: null, usageStatus: 'unavailable', ...extra };
}
function failOutcome(errorCode: string, latencyMs: number): SideOutcome {
  return { ok: false, latencyMs, errorCode, usage: null, usageStatus: 'unavailable' };
}
function row(id: string, group: string, expectedAction: DecisionAction, expectedFunctions: InfoFunction[], decisions: SideOutcome, generative: SideOutcome): ShadowRow {
  return { id, group, expected: { action: expectedAction, functions: expectedFunctions }, decisions, generative };
}

const CANNED: ShadowRow[] = [
  row('a', 'explicit_correction', 'PROCESS', ['correction', 'decision'],
    okOutcome('PROCESS', ['correction', 'decision'], 100, { explicitCorrection: 0.9, usage: { inputTokens: 10, outputTokens: 0 }, usageStatus: 'available' }),
    okOutcome('PROCESS', ['decision'], 200, { usage: { inputTokens: 20, outputTokens: 5 }, usageStatus: 'available' })),
  row('b', 'noise', 'IGNORE', [],
    okOutcome('IGNORE', [], 10, { explicitCorrection: 0.05, usage: { inputTokens: 5, outputTokens: 0 }, usageStatus: 'available' }),
    okOutcome('IGNORE', [], 30)),
  row('c', 'assistant_suggestion', 'ACCUMULATE', ['proposal'],
    okOutcome('PROCESS', ['proposal'], 20, { explicitCorrection: 0.1, usage: { inputTokens: 5, outputTokens: 0 }, usageStatus: 'available' }),
    okOutcome('ACCUMULATE', ['proposal'], 40)),
  row('d', 'tool_failure', 'PROCESS', ['failure'],
    failOutcome('timeout', 3000),
    okOutcome('PROCESS', ['failure'], 50, { usage: { inputTokens: 8, outputTokens: 2 }, usageStatus: 'available' })),
  row('e', 'question_proposal', 'INVESTIGATE', ['question'],
    okOutcome('INVESTIGATE', ['question'], 30, { explicitCorrection: 0.2, usage: { inputTokens: 6, outputTokens: 0 }, usageStatus: 'available' }),
    failOutcome('null_content', 60)),
];

describe('shadow fixtures', () => {
  it('N is 20..30, all groups present, ids unique, expected vocab valid', () => {
    expect(validateShadowFixtures()).toEqual([]);
    expect(SHADOW_EVENTS.length).toBeGreaterThanOrEqual(20);
    expect(SHADOW_EVENTS.length).toBeLessThanOrEqual(30);
    expect(new Set(SHADOW_EVENTS.map((f) => f.id)).size).toBe(SHADOW_EVENTS.length);
    for (const group of SHADOW_GROUPS) {
      expect(SHADOW_EVENTS.some((f) => f.group === group)).toBe(true);
    }
  });

  it('builds deterministic DecisionRequests preserving actor/tool', () => {
    const fixture = SHADOW_EVENTS.find((f) => f.id === 'shadow-14')!;
    const req = toDecisionRequest(fixture, 14);
    expect(req.event.event_id).toBe('shadow-14');
    expect(req.event.actor).toBe('tool');
    expect(req.event.tool).toEqual({ name: 'bun test', status: 'failure', tool_use_id: 'shadow-tu-14' });
    const quoted = SHADOW_EVENTS.find((f) => f.id === 'shadow-27')!;
    expect(toDecisionRequest(quoted, 27).event.actor).toBe('assistant');
  });
});

describe('shadow metrics math', () => {
  it('percentile uses nearest-rank', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([42], 50)).toBe(42);
    expect(percentile([42], 95)).toBe(42);
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
    expect(percentile([40, 10, 30, 20], 50)).toBe(20); // unsorted input
    expect(percentile([1, 2, 3, 4, 5], 95)).toBe(5);
  });

  it('latencyStats: empty -> nulls, otherwise p50/p95/mean', () => {
    expect(latencyStats([])).toEqual({ n: 0, p50: null, p95: null, mean: null });
    expect(latencyStats([10, 20, 30, 40])).toEqual({ n: 4, p50: 20, p95: 40, mean: 25 });
  });

  it('jaccard: both empty = 1, disjoint = 0, partial fraction', () => {
    expect(jaccard([], [])).toBe(1);
    expect(jaccard(['decision'], ['failure'])).toBe(0);
    expect(jaccard(['decision', 'correction'], ['decision'])).toBeCloseTo(0.5);
    expect(jaccard(['decision'], ['decision', 'correction'])).toBeCloseTo(0.5);
  });

  it('normalizeUsage handles both endpoint shapes and missing data', () => {
    expect(normalizeUsage({ input_tokens: 42, output_tokens: 0 })).toEqual({ inputTokens: 42, outputTokens: 0 });
    expect(normalizeUsage({ prompt_tokens: 7, completion_tokens: 3 })).toEqual({ inputTokens: 7, outputTokens: 3 });
    expect(normalizeUsage(undefined)).toBeNull();
    expect(normalizeUsage({})).toBeNull();
    expect(normalizeUsage({ input_tokens: 'x' })).toBeNull();
    expect(normalizeUsage({ input_tokens: 5 })).toEqual({ inputTokens: 5, outputTokens: null });
  });

  it('errorCodeOf extracts GlimmerError codes only, never message text', () => {
    expect(errorCodeOf(new DecisionError('timeout'))).toBe('timeout');
    expect(errorCodeOf(new InvalidDecisionError('invalid_probability'))).toBe('invalid_probability');
    expect(errorCodeOf(new Error('secret prompt text'))).toBe('untyped_error');
    expect(errorCodeOf('boom')).toBe('untyped_error');
  });

  it('confusion matrices: decisions-vs-expected and decisions-vs-generative differ; failures excluded', () => {
    const summary = summarize(CANNED);
    // decisions-vs-expected: ok decisions rows a,b,c,e -> PROCESS/IGNORE/PROCESS/INVESTIGATE
    expect(summary.confusion.decisionsVsExpected.counts).toEqual([
      [1, 0, 0, 0], // IGNORE row (b)
      [0, 0, 1, 0], // ACCUMULATE row (c predicted PROCESS)
      [0, 0, 1, 0], // PROCESS row (a)
      [0, 0, 0, 1], // INVESTIGATE row (e)
    ]);
    // decisions-vs-generative: both-ok rows a,b,c only (d decisions failed, e generative failed)
    expect(summary.confusion.decisionsVsGenerative.counts).toEqual([
      [1, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 1, 1, 0], // c: decisions PROCESS vs generative ACCUMULATE; a: PROCESS/PROCESS
      [0, 0, 0, 0],
    ]);
    expect(confusionMatrix(CANNED, (r) => r.expected.action, (r) => r.decisions.ok ? r.decisions.action : undefined).order)
      .toEqual(['IGNORE', 'ACCUMULATE', 'PROCESS', 'INVESTIGATE']);
  });

  it('agreement and accuracy exclude failure rows; failures counted by code', () => {
    const summary = summarize(CANNED);
    expect(summary.n).toBe(5);
    expect(summary.agreementN).toBe(3); // a,b,c only (d decisions failed, e generative failed)
    expect(summary.agreement).toBeCloseTo(2 / 3); // a,b agree; c disagrees
    expect(summary.decisions.ok).toBe(4);
    expect(summary.decisions.failed).toBe(1);
    expect(summary.decisions.failuresByCode).toEqual({ timeout: 1 });
    expect(summary.decisions.accuracy).toBeCloseTo(3 / 4); // a,b,e correct; c wrong
    expect(summary.generative.accuracy).toBeCloseTo(4 / 4); // a,b,c,d correct
    expect(fmtPct(summary.decisions.accuracy)).toBe('75.0%');
    expect(fmtPct(null)).toBe('n/a');
  });

  it('per-function agreement and latency exclude failure rows', () => {
    const d = sideMetrics(CANNED, 'decisions');
    // decision: a ok (both), b ok (neither), c predicted-no/expected-no, e predicted-no/expected-no -> 4/4
    expect(d.perFunction.decision).toEqual({ agreement: 1, predicted: 1, expected: 1 });
    expect(d.perFunction.correction).toEqual({ agreement: 1, predicted: 1, expected: 1 });
    // failure: expected only on d, but d failed -> ok rows all agree (none predicted, none expected)
    expect(d.perFunction.failure).toEqual({ agreement: 1, predicted: 0, expected: 0 });
    expect(d.latency).toEqual({ n: 4, p50: 20, p95: 100, mean: 40 });
    const g = sideMetrics(CANNED, 'generative');
    expect(g.latency).toEqual({ n: 4, p50: 40, p95: 200, mean: 80 });
    expect(g.perFunction.failure).toEqual({ agreement: 1, predicted: 1, expected: 1 });
    // mean Jaccard decisions: a=1, b=1, c=1, e=1 -> 1 (d excluded)
    expect(d.meanJaccard).toBe(1);
    expect(g.meanJaccard).toBeCloseTo(0.875); // a: {decision} vs {correction,decision} = 0.5; rest 1
  });

  it('usage totals only over ok rows with available usage', () => {
    const summary = summarize(CANNED);
    expect(summary.decisions.usage).toEqual({ available: 4, unavailable: 0, inputTokens: 26, outputTokens: 0 });
    expect(summary.generative.usage).toEqual({ available: 2, unavailable: 2, inputTokens: 28, outputTokens: 7 });
  });

  it('explicit_correction distribution by group, decisions only', () => {
    const groups = explicitCorrectionByGroup(CANNED);
    expect(groups.find((g) => g.group === 'explicit_correction')).toEqual({ group: 'explicit_correction', n: 1, mean: 0.9, p50: 0.9, min: 0.9, max: 0.9 });
    expect(groups.find((g) => g.group === 'tool_failure')).toEqual({ group: 'tool_failure', n: 0, mean: null, p50: null, min: null, max: null });
  });

  it('all-failed side yields null accuracy/latency, not zero', () => {
    const allFailed = CANNED.map((r) => ({ ...r, decisions: failOutcome('unavailable', 5) }));
    const m = sideMetrics(allFailed, 'decisions');
    expect(m.accuracy).toBeNull();
    expect(m.latency).toEqual({ n: 0, p50: null, p95: null, mean: null });
    expect(summarize(allFailed).agreement).toBeNull();
  });
});

describe('runShadow with fake adapters', () => {
  const fixtures = SHADOW_EVENTS.slice(0, 4); // corrections only
  function fakeResult(action: DecisionAction, functions: InfoFunction[]): DecisionResult {
    return { action, functions, scores: {}, model: 'fake', schema_revision: 1, latency_ms: 1 };
  }

  it('records both sides, captures raw explicit_correction, never crashes on failure', async () => {
    let decisionsCalls = 0;
    let rawCalls = 0;
    const adapters: ShadowAdapters = {
      decisions: {
        classifyEvent: async (req: DecisionRequest) => {
          decisionsCalls += 1;
          if (req.event.event_id === 'shadow-02') throw new DecisionError('timeout');
          return fakeResult('PROCESS', ['correction', 'decision']);
        },
        captureExplicitCorrection: async (req) => {
          rawCalls += 1;
          if (req.event.event_id === 'shadow-03') return { explicitCorrection: null, usage: null, usageStatus: 'unavailable', rawErrorCode: 'unavailable' };
          return { explicitCorrection: 0.85, usage: { inputTokens: 12, outputTokens: 0 }, usageStatus: 'available', rawErrorCode: null };
        },
      },
      generative: {
        classifyEvent: async (): Promise<GenerativeCall> => ({
          result: fakeResult('PROCESS', ['decision']),
          usage: { inputTokens: 9, outputTokens: 4 },
          usageStatus: 'available',
        }),
      },
    };
    const rows = await runShadow(fixtures, adapters);
    expect(rows).toHaveLength(4);
    expect(decisionsCalls).toBe(4);
    expect(rawCalls).toBe(4); // raw capture runs even when classify failed
    expect(rows[0]!.decisions).toMatchObject({ ok: true, action: 'PROCESS', explicitCorrection: 0.85, usageStatus: 'available' });
    expect(rows[1]!.decisions).toMatchObject({ ok: false, errorCode: 'timeout' });
    expect(rows[2]!.decisions.rawErrorCode).toBe('unavailable');
    expect(rows[2]!.decisions.explicitCorrection).toBeNull();
    expect(rows[1]!.generative.ok).toBe(true);
    const summary = summarize(rows);
    expect(summary.decisions.failed).toBe(1);
    expect(summary.generative.failed).toBe(0);
    expect(summary.agreement).toBe(1); // both-ok rows all PROCESS/PROCESS
  });

  it('untyped throws become untyped_error failure rows', async () => {
    const adapters: ShadowAdapters = {
      decisions: {
        classifyEvent: async () => { throw new Error('boom with content'); },
        captureExplicitCorrection: async () => { throw new Error('boom'); },
      },
      generative: {
        classifyEvent: async () => { throw new TypeError('nope'); },
      },
    };
    const rows = await runShadow(fixtures.slice(0, 1), adapters);
    expect(rows[0]!.decisions).toMatchObject({ ok: false, errorCode: 'untyped_error' });
    expect(rows[0]!.generative).toMatchObject({ ok: false, errorCode: 'untyped_error' });
    expect(JSON.stringify(rows[0])).not.toContain('boom');
  });
});

describe('generateShadowReport', () => {
  it('quotes instruction table version, caveats, both confusion matrices, and per-event rows', () => {
    const report = generateShadowReport(CANNED, {
      generatedAt: '2026-12-25T00:00:00.000Z',
      instructionTableVersion: 'v1',
      decisions: { baseUrl: 'http://127.0.0.1:4000/v1', model: 'gemini-decision-1', timeoutMs: 3000, functionThreshold: 0.5 },
      generative: { baseUrl: 'http://127.0.0.1:8104/v1', model: 'muse-glimmer-1.5-30b' },
    }, SHADOW_EVENTS.slice(0, 4));
    expect(report).toContain('DECISIONS_INSTRUCTION_TABLE_VERSION');
    expect(report).toContain('v1');
    expect(report).toContain('Small N');
    expect(report).toContain('Wording-sensitive');
    expect(report).toContain('Decisions vs expected');
    expect(report).toContain('Generative vs expected');
    expect(report).toContain('Decisions vs generative');
    expect(report).toContain('explicit_correction raw probability by group');
    expect(report).toContain('shadow-01'); // fixture table (first 4 fixtures passed in)
    expect(report).toContain('timeout: 1');
    expect(report).toContain('unavailable');
  });

  it('confusion-table header and separator rows have equal cell counts (GFM)', () => {
    const report = generateShadowReport(CANNED, {
      generatedAt: '2026-12-25T00:00:00.000Z',
      instructionTableVersion: 'v1',
      decisions: { baseUrl: 'http://127.0.0.1:4000/v1', model: 'gemini-decision-1', timeoutMs: 3000, functionThreshold: 0.5 },
      generative: { baseUrl: 'http://127.0.0.1:8104/v1', model: 'muse-glimmer-1.5-30b' },
    }, SHADOW_EVENTS.slice(0, 4));
    const lines = report.split('\n');
    const cellCount = (line: string) => line.split('|').filter((c) => c.trim().length > 0).length;
    const headers = lines.filter((l) => /^\| (expected|decisions) \\ /.test(l));
    expect(headers).toHaveLength(3);
    for (const header of headers) {
      const idx = lines.indexOf(header);
      const sep = lines[idx + 1]!;
      expect(sep.startsWith('|---')).toBe(true);
      expect(cellCount(sep)).toBe(cellCount(header));
      expect(cellCount(header)).toBe(6); // label + 4 actions + total
      // Data rows under the separator share the same cell count.
      expect(cellCount(lines[idx + 2]!)).toBe(6);
    }
  });
});
