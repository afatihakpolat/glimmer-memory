/**
 * Guarded live shadow-compare (Phase 2 Step A, task 10).
 *
 * Runs at most 8 synthetic events through BOTH live endpoints to bound
 * Glimmer latency. Each side is probed independently: a down side is
 * recorded as a skip for that side and its rows become typed failure
 * rows — the test passes when the runner completes and records the
 * outcome honestly. Synthetic events only; never sends secrets.
 */
import { describe, expect, it } from 'bun:test';
import { SHADOW_EVENTS } from '../../src/services/glimmer/shadow/fixtures.js';
import { buildLiveShadowAdapters, runShadow } from '../../src/services/glimmer/shadow/runner.js';
import { summarize } from '../../src/services/glimmer/shadow/metrics.js';

const LIVE_IDS = [
  'shadow-01', // explicit correction (user)
  'shadow-05', // decision accept
  'shadow-08', // requirement
  'shadow-11', // tool success
  'shadow-14', // tool failure
  'shadow-17', // assistant suggestion
  'shadow-22', // noise
  'shadow-25', // mixed intent
];

async function endpointUp(baseUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const response = await fetch(`${baseUrl}/models`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

describe('shadow live (127.0.0.1:4000 decisions, 127.0.0.1:8104 generative)', () => {
  it('compares <=8 synthetic events through both endpoints, recording per-side skips', async () => {
    const decisionsUp = await endpointUp('http://127.0.0.1:4000/v1');
    const generativeUp = await endpointUp('http://127.0.0.1:8104/v1');
    if (!decisionsUp) console.log('[shadow-live] decisions 127.0.0.1:4000 down — decisions side recorded as unavailable');
    if (!generativeUp) console.log('[shadow-live] generative 127.0.0.1:8104 down — generative side recorded as unavailable');
    if (!decisionsUp && !generativeUp) {
      console.log('[shadow-live] both endpoints down — skipping live shadow compare');
      expect(true).toBe(true);
      return;
    }

    const fixtures = SHADOW_EVENTS.filter((f) => LIVE_IDS.includes(f.id));
    expect(fixtures.length).toBeLessThanOrEqual(8);
    expect(fixtures.length).toBe(8);

    const { adapters, meta } = buildLiveShadowAdapters(process.env);
    console.log(`[shadow-live] decisions ${meta.decisions.baseUrl} up=${decisionsUp}; generative ${meta.generative.baseUrl} up=${generativeUp}`);
    const rows = await runShadow(fixtures, adapters);
    expect(rows).toHaveLength(8);

    const summary = summarize(rows);
    // `/models` up does not guarantee classify success: the 8104 head
    // returns typed `null_content` only from context exhaustion
    // (amendment 8 — no generation budget is sent). So per side: either
    // some ok rows, or every row is a typed failure (never a crash /
    // untyped throw). A probed-down side must be all typed failures.
    for (const [label, probedUp, side, outcomes] of [
      ['decisions', decisionsUp, summary.decisions, rows.map((r) => r.decisions)],
      ['generative', generativeUp, summary.generative, rows.map((r) => r.generative)],
    ] as const) {
      if (!probedUp) {
        expect(side.ok).toBe(0);
        expect(side.failed).toBe(8);
      }
      for (const outcome of outcomes) {
        if (!outcome.ok) expect(typeof outcome.errorCode).toBe('string');
      }
      if (side.ok === 0) {
        console.log(`[shadow-live] ${label} side produced no ok rows (typed failures only) — recorded, not a crash`);
      }
    }
    if (summary.agreementN > 0) {
      expect(summary.agreement).not.toBeNull();
      expect(summary.agreement!).toBeGreaterThanOrEqual(0);
      expect(summary.agreement!).toBeLessThanOrEqual(1);
    }
    console.log(
      `[shadow-live] agreement=${summary.agreement === null ? 'n/a' : `${(summary.agreement * 100).toFixed(1)}%`} (n=${summary.agreementN}) `
      + `decisions ok=${summary.decisions.ok} failed=${summary.decisions.failed} p50=${summary.decisions.latency.p50 ?? 'n/a'}ms p95=${summary.decisions.latency.p95 ?? 'n/a'}ms `
      + `generative ok=${summary.generative.ok} failed=${summary.generative.failed} p50=${summary.generative.latency.p50 ?? 'n/a'}ms p95=${summary.generative.latency.p95 ?? 'n/a'}ms`,
    );
  }, 300_000);
});
