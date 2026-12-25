/**
 * Benchmark metrics unit tests (unit 22). Canned rows only, no network.
 * Pins the contract failure semantics: failures count as wrong in
 * accuracy-over-all and as recall misses, but latency stays ok-only.
 */
import { describe, expect, it } from 'bun:test';
import { BENCH_SHADOW_EVENTS, expectedCounts, rawCorrectionSubset, validateBenchShadowFixtures } from '../../src/services/glimmer/benchmark/fixtures-shadow.js';
import { actorSetForLocators, actionPR, actionAgreement, confusionWithFailures, filePR, functionPR, matchBrainClaims, recallAtK, sideAccuracy, summarizeBrainRows, supersessionResults, tierExactStats } from '../../src/services/glimmer/benchmark/metrics.js';
import { ABLATION_BRAIN_TRANSCRIPTS, validateAblationFixtures } from '../../src/services/glimmer/benchmark/fixtures-brain-ablation.js';
import { percentile, type ShadowRow, type SideOutcome } from '../../src/services/glimmer/shadow/metrics.js';
import type { DecisionAction, InfoFunction } from '../../src/services/glimmer/contracts.js';

function ok(action: DecisionAction, functions: InfoFunction[], latencyMs = 10): SideOutcome {
  return { ok: true, action, functions, latencyMs, usage: null, usageStatus: 'unavailable' };
}
function fail(latencyMs = 10): SideOutcome {
  return { ok: false, latencyMs, errorCode: 'timeout', usage: null, usageStatus: 'unavailable' };
}
function row(id: string, expected: DecisionAction, fns: InfoFunction[], decisions: SideOutcome, generative: SideOutcome): ShadowRow {
  return { id, group: 'g', expected: { action: expected, functions: fns }, decisions, generative };
}

const CANNED: ShadowRow[] = [
  row('a', 'PROCESS', ['decision'], ok('PROCESS', ['decision']), ok('PROCESS', ['decision'])),
  row('b', 'IGNORE', [], ok('IGNORE', []), ok('IGNORE', [])),
  row('c', 'ACCUMULATE', ['proposal'], ok('PROCESS', ['proposal']), ok('ACCUMULATE', ['proposal'])),
  row('d', 'PROCESS', ['failure'], fail(), ok('PROCESS', ['failure'])), // decisions failed
  row('e', 'INVESTIGATE', ['question'], ok('INVESTIGATE', ['question']), fail()), // generative failed
  row('f', 'PROCESS', ['decision'], fail(), fail()), // both failed
];

describe('benchmark fixture freeze', () => {
  it('N in 100..120, per-action >= 15, key functions >= 10', () => {
    expect(validateBenchShadowFixtures()).toEqual([]);
    expect(BENCH_SHADOW_EVENTS.length).toBeGreaterThanOrEqual(100);
    expect(BENCH_SHADOW_EVENTS.length).toBeLessThanOrEqual(120);
    const counts = expectedCounts();
    for (const a of ['IGNORE', 'ACCUMULATE', 'PROCESS', 'INVESTIGATE']) expect(counts.actions[a]!).toBeGreaterThanOrEqual(15);
    for (const fn of ['decision', 'correction', 'failure']) expect(counts.functions[fn]!).toBeGreaterThanOrEqual(10);
    expect(new Set(BENCH_SHADOW_EVENTS.map((f) => f.id)).size).toBe(BENCH_SHADOW_EVENTS.length);
  });
  it('raw subset <= 28 and all correction-expected events included', () => {
    const subset = rawCorrectionSubset();
    expect(subset.length).toBeLessThanOrEqual(28);
    const correctionIds = BENCH_SHADOW_EVENTS.filter((f) => f.expected.functions.includes('correction')).map((f) => f.id);
    for (const id of correctionIds) expect(subset.map((f) => f.id)).toContain(id);
  });
});

describe('failure-in-denominator metrics', () => {
  it('accuracy-over-all counts failures wrong; over-ok excludes them', () => {
    expect(sideAccuracy(CANNED, 'decisions')).toMatchObject({ ok: 4, failed: 2, total: 6, accuracyAll: 0.5, accuracyOk: 0.75 }); // a,b,e correct; c wrong
    expect(sideAccuracy(CANNED, 'generative')).toMatchObject({ ok: 4, failed: 2, total: 6, accuracyAll: 4 / 6, accuracyOk: 1 });
  });
  it('action recall denominator includes failures; precision uses ok predictions', () => {
    const d = actionPR(CANNED, 'decisions');
    // PROCESS expected: a, d, f -> TP a only; d,f failed = FN; c predicted PROCESS wrongly = FP
    expect(d.PROCESS).toMatchObject({ tp: 1, fp: 1, fn: 2, precision: 0.5, recall: 1 / 3 });
    expect(d.IGNORE).toMatchObject({ tp: 1, fp: 0, fn: 0, precision: 1, recall: 1 });
    expect(d.INVESTIGATE).toMatchObject({ tp: 1, fp: 0, fn: 0 });
  });
  it('function recall: failure is a miss, agreement-all < agreement-ok', () => {
    const d = functionPR(CANNED, 'decisions');
    expect(d.failure).toMatchObject({ tp: 0, fp: 0, fn: 1, precision: null, recall: 0 });
    expect(d.decision).toMatchObject({ tp: 1, fp: 0, fn: 1 }); // f failed
    expect(d.proposal.agreementAll!).toBeLessThan(d.proposal.agreementOk!);
  });
  it('agreement both-ok and over-all', () => {
    const a = actionAgreement(CANNED);
    expect(a.bothOk).toBe(3); // a,b,c
    expect(a.agreeBothOk).toBeCloseTo(2 / 3);
    expect(a.agreementAll).toBeCloseTo(2 / 6);
  });
  it('confusionWithFailures puts failures in FAILED column per expected class', () => {
    const m = confusionWithFailures(CANNED, 'decisions');
    expect(m.failuresByExpected).toEqual([0, 0, 2, 0]); // d,f both expected PROCESS
    expect(m.counts[2]).toEqual([0, 0, 1, 0]); // PROCESS row: only a ok-correct; c predicted PROCESS but row is ACCUMULATE
    expect(m.counts[1]).toEqual([0, 0, 1, 0]); // ACCUMULATE row c -> PROCESS
  });
  it('percentile nearest-rank (re-exported)', () => {
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
    expect(percentile([], 50)).toBeNull();
  });
  it('filePR and recallAtK', () => {
    expect(filePR(['a', 'b', 'c'], ['a', 'b'])).toMatchObject({ tp: 2, fp: 1, fn: 0, precision: 2 / 3, recall: 1 });
    expect(filePR([], ['a'])).toMatchObject({ tp: 0, fp: 0, fn: 1, precision: null, recall: 0 });
    expect(recallAtK(['x', 'a', 'b'], ['a', 'b', 'c'], 5)).toBeCloseTo(2 / 3);
    expect(recallAtK(['x'], [], 5)).toBeNull();
  });
  it('ablation fixtures: 10, valid, trust on every expected entry', () => {
    expect(ABLATION_BRAIN_TRANSCRIPTS).toHaveLength(10);
    expect(validateAblationFixtures()).toEqual([]);
    expect(new Set(ABLATION_BRAIN_TRANSCRIPTS.map((t) => t.id)).size).toBe(10);
    for (const t of ABLATION_BRAIN_TRANSCRIPTS) for (const e of t.expected) expect(e.trust).toBeTruthy();
    expect(ABLATION_BRAIN_TRANSCRIPTS.some((t) => t.expected.some((e) => e.supersedesValue))).toBe(true);
  });
  it('ablation pollution is split by tier (solid / confirmed / tentative)', () => {
    const summary = summarizeBrainRows([{
      committed: [
        { subject: 's', predicate: 'p', object: 'PostgreSQL', statement: '', scopeKind: 'project', trustTier: 'solid', lifecycle: 'active' },
        { subject: 's', predicate: 'p', object: 'Redis', statement: '', scopeKind: 'project', trustTier: 'solid', lifecycle: 'active' },
        { subject: 's', predicate: 'p', object: 'Kafka', statement: '', scopeKind: 'project', trustTier: 'confirmed', lifecycle: 'active' },
        { subject: 's', predicate: 'p', object: 'NATS', statement: '', scopeKind: 'project', trustTier: 'tentative', lifecycle: 'active' },
      ],
      expected: [{ value: 'PostgreSQL', lifecycle: 'active', trust: 'solid' }],
      matchedExpected: [true], matchedCommitted: [true, false, false, false],
    }]);
    expect(summary).toMatchObject({ pollution: 3, solidPollution: 1, confirmedPollution: 1, highTrustPollution: 2, tentativePollution: 1, precisionMicro: 0.25, recallMicro: 1 });
  });
  it('tierExactStats checks trust only on trust-labelled expected entries', () => {
    const stats = tierExactStats(
      [{ subject: 's', predicate: 'p', object: 'PostgreSQL', statement: '', scopeKind: 'project', trustTier: 'solid', lifecycle: 'active' }],
      [{ value: 'PostgreSQL', lifecycle: 'active', trust: 'tentative' }],
    );
    expect(stats).toMatchObject({ matched: 1, tierExact: 0, tierExactRate: 0, checkable: 1 });
    expect(supersessionResults(
      [{ subject: 's', predicate: 'p', object: 'Postgres', statement: '', scopeKind: 'project', trustTier: 'solid', lifecycle: 'superseded' },
       { subject: 's', predicate: 'p', object: 'SQLite', statement: '', scopeKind: 'project', trustTier: 'solid', lifecycle: 'active' }],
      [{ value: 'Postgres', lifecycle: 'superseded', trust: 'solid' }, { value: 'SQLite', lifecycle: 'active', trust: 'solid', supersedesValue: 'Postgres' }],
    )).toEqual([{ value: 'SQLite', supersedesValue: 'Postgres', ok: true }]);
    expect(actorSetForLocators(['event:e2:session:s', 'event:e1:session:s', 'event:e2:session:s'], new Map([['e1', 'user'], ['e2', 'tool']]))).toEqual(['tool', 'user']);
  });
  it('brain matching: object token + lifecycle, one-to-one', () => {
    const committed = [
      { subject: 's', predicate: 'p', object: 'SQLite', statement: '', scopeKind: 'project', trustTier: 'solid', lifecycle: 'active' },
      { subject: 's', predicate: 'p', object: 'PostgreSQL', statement: '', scopeKind: 'project', trustTier: 'solid', lifecycle: 'superseded' },
      { subject: 's', predicate: 'p', object: 'Redis', statement: '', scopeKind: 'project', trustTier: 'tentative', lifecycle: 'active' },
    ];
    const m = matchBrainClaims(committed, [
      { value: 'SQLite', lifecycle: 'active' },
      { value: 'PostgreSQL', lifecycle: 'superseded' },
      { value: 'PostgreSQL', lifecycle: 'active' }, // no active PostgreSQL claim
    ]);
    expect(m.matchedExpected).toEqual([true, true, false]);
    expect(m.matchedCommitted).toEqual([true, true, false]); // Redis = pollution
  });
});
