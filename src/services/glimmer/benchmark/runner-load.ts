/**
 * Load runner (unit 22): concurrent asks on the §3 seeded store.
 * Levels 1 / 4 / 8 via Promise.all, distinct questions cycling the
 * §3 set. Completion = no throw and status != 'unavailable'.
 * Thresholds are preregistered in §1 and evaluated here verbatim.
 */
import type { SeededAskStore } from './runner-ask.js';
import { ASK_QUESTIONS } from './fixtures-ask.js';
import { latencyStats, percentile } from './metrics.js';

export interface LoadRow { level: number; index: number; questionId: string; status: string; latencyMs: number; completed: boolean }

export async function runLoad(seeded: SeededAskStore, serialMedianMs: number): Promise<{ rows: LoadRow[]; verdicts: string[] }> {
  const rows: LoadRow[] = [];
  const levels = [1, 4, 8];
  let cursor = 0;
  for (const level of levels) {
    const batch = Array.from({ length: level }, () => {
      const q = ASK_QUESTIONS[cursor % ASK_QUESTIONS.length]!; cursor += 1;
      return q;
    });
    const results = await Promise.all(batch.map(async (q, idx) => {
      const started = Date.now();
      try {
        const res = await Promise.race([
          seeded.askService.ask(q.mode ? { question: q.question, mode: q.mode } : { question: q.question }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('bench_timeout_120s')), 120_000)),
        ]);
        return { level, index: idx, questionId: q.id, status: res.status, latencyMs: Date.now() - started, completed: res.status !== 'unavailable' } satisfies LoadRow;
      } catch (err) {
        return { level, index: idx, questionId: q.id, status: err instanceof Error && err.message === 'bench_timeout_120s' ? 'timeout' : `thrown:${err instanceof Error ? err.name : 'error'}`, latencyMs: Date.now() - started, completed: false } satisfies LoadRow;
      }
    }));
    rows.push(...results);
  }
  const verdicts: string[] = [];
  for (const level of levels) {
    const rs = rows.filter((r) => r.level === level);
    const completion = rs.filter((r) => r.completed).length / rs.length;
    const lat = latencyStats(rs.map((r) => r.latencyMs));
    const minCompletion = level === 1 ? 1 : level === 4 ? 0.75 : 0.5;
    const maxP95 = level === 1 ? Number.POSITIVE_INFINITY : level === 4 ? 3 * serialMedianMs : 5 * serialMedianMs;
    const pass = completion >= minCompletion && (lat.p95 === null || lat.p95 <= maxP95);
    verdicts.push(`level ${level}: completion ${rs.filter((r) => r.completed).length}/${rs.length} (${(completion * 100).toFixed(0)}%, prereg >= ${(minCompletion * 100).toFixed(0)}%), p50 ${lat.p50 ?? 'n/a'} ms, p95 ${lat.p95 ?? 'n/a'} ms (prereg <= ${Number.isFinite(maxP95) ? `${Math.round(maxP95)} ms` : 'n/a'}), ${pass ? 'PASS' : 'FAIL'} (serial median ${serialMedianMs} ms)`);
  }
  void percentile;
  return { rows, verdicts };
}
