/**
 * Shadow-compare runner (Phase 2 Step A, task 10). Report-only.
 *
 * Replays the same synthetic `DecisionRequest` through BOTH decision
 * heads and records, per event and per side, the action/functions,
 * runner-measured latency, token usage when the endpoint exposes it,
 * and typed failure codes. A failure on either side becomes a failure
 * row — the run never crashes on an endpoint error.
 *
 * Decisions side: `DecisionsDecisionEndpoint.classifyEvent` (one
 * `/decisions` call) plus a second `requestDecisions` call with the
 * same 15 questions to capture the raw `explicit_correction`
 * probability and the call's `usage` (both discarded by
 * `classifyEvent`). Decisions therefore make **2 calls per event**;
 * the report states this and takes decisions usage from the raw call.
 * Generative side: `GenerativeDecisionEndpoint.classifyEvent` over a
 * recording wrapper around `OpenAiCompatibleLlmEndpoint`, so the
 * LLM's `usage` (if the endpoint returns one) is captured without
 * changing the decision adapter's contract.
 *
 * No production wiring, no threshold or promotion changes.
 */
import { loadGlimmerConfig, type GlimmerEnv } from '../config.js';
import type { DecisionEndpoint, DecisionRequest, DecisionResult, LlmEndpoint, LlmGenerateRequest, LlmGenerateResult } from '../contracts.js';
import { GenerativeDecisionEndpoint } from '../endpoints/decision.js';
import {
  buildEventQuestions,
  DECISIONS_INSTRUCTION_TABLE_VERSION,
  DecisionsDecisionEndpoint,
  type DecisionsResponse,
} from '../endpoints/decisions.js';
import { OpenAiCompatibleLlmEndpoint } from '../endpoints/llm.js';
import { SHADOW_EVENTS, toDecisionRequest, type ShadowFixture } from './fixtures.js';
import {
  errorCodeOf,
  fmtMs,
  fmtNum,
  fmtPct,
  normalizeUsage,
  summarize,
  type ShadowRow,
  type ShadowSummary,
  type SideOutcome,
} from './metrics.js';

export type { ShadowRow, ShadowSummary } from './metrics.js';

export interface NormalizedUsage { inputTokens: number | null; outputTokens: number | null }

export interface RawCapture {
  explicitCorrection: number | null;
  usage: NormalizedUsage | null;
  usageStatus: 'available' | 'unavailable';
  rawErrorCode: string | null;
}

export interface GenerativeCall {
  result: DecisionResult;
  usage: NormalizedUsage | null;
  usageStatus: 'available' | 'unavailable';
}

/** Minimal adapter surface the runner needs (production builders + test fakes). */
export interface ShadowAdapters {
  decisions: {
    classifyEvent(req: DecisionRequest): Promise<DecisionResult>;
    captureExplicitCorrection(req: DecisionRequest): Promise<RawCapture>;
  };
  generative: {
    classifyEvent(req: DecisionRequest): Promise<GenerativeCall>;
  };
}

export interface ShadowRunMeta {
  generatedAt: string;
  instructionTableVersion: string;
  decisions: { baseUrl: string; model: string; timeoutMs: number; functionThreshold: number };
  generative: { baseUrl: string; model: string };
}

/** Recording wrapper: captures the inner LLM call's `usage` verbatim. */
class RecordingLlm implements LlmEndpoint {
  private hasUsage = false;
  private usageValue: unknown;
  constructor(private readonly inner: LlmEndpoint) {}
  reset(): void {
    this.hasUsage = false;
    this.usageValue = undefined;
  }
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const result = await this.inner.generate(req);
    this.hasUsage = 'usage' in result;
    this.usageValue = result.usage;
    return result;
  }
  capturedUsage(): NormalizedUsage | null {
    return this.hasUsage ? normalizeUsage(this.usageValue) : null;
  }
}

/** Replicates the input JSON `DecisionsDecisionEndpoint.classifyEvent` sends. */
function decisionsInput(req: DecisionRequest): string {
  return JSON.stringify({
    actor: req.event.actor,
    kind: req.event.kind,
    agent: req.event.agent,
    content: req.event.content,
    tool: req.event.tool ?? null,
    ...(req.task_context_hint ? { task_context_hint: req.task_context_hint } : {}),
  });
}

export function buildLiveShadowAdapters(env: GlimmerEnv = process.env): {
  adapters: ShadowAdapters;
  meta: Omit<ShadowRunMeta, 'generatedAt' | 'instructionTableVersion'>;
} {
  const config = loadGlimmerConfig(env);
  const decisions = new DecisionsDecisionEndpoint({
    baseUrl: config.decision.baseUrl,
    model: config.decision.model,
    timeoutMs: config.decision.timeoutMs,
    functionThreshold: config.decision.functionThreshold,
  });
  const recording = new RecordingLlm(new OpenAiCompatibleLlmEndpoint({
    baseUrl: config.llm.baseUrl,
    model: config.llm.model,
    timeoutMs: config.llm.timeoutMs,
    minMaxTokensByRole: config.llm.minMaxTokensByRole,
  }));
  const generative = new GenerativeDecisionEndpoint({ llm: recording, model: config.llm.model });

  const adapters: ShadowAdapters = {
    decisions: {
      classifyEvent: (req) => decisions.classifyEvent(req),
      captureExplicitCorrection: async (req): Promise<RawCapture> => {
        try {
          const response: DecisionsResponse = await decisions.requestDecisions({
            model: config.decision.model!,
            input: decisionsInput(req),
            questions: buildEventQuestions(),
          });
          const explicit = response.answers.find((a) => a.name === 'explicit_correction');
          const probability = explicit?.type === 'predicate'
            && typeof explicit.probability === 'number'
            && Number.isFinite(explicit.probability)
            && explicit.probability >= 0 && explicit.probability <= 1
            ? explicit.probability
            : null;
          const usage = normalizeUsage(response.usage);
          return {
            explicitCorrection: probability,
            usage,
            usageStatus: usage ? 'available' : 'unavailable',
            rawErrorCode: null,
          };
        } catch (err) {
          return { explicitCorrection: null, usage: null, usageStatus: 'unavailable', rawErrorCode: errorCodeOf(err) };
        }
      },
    },
    generative: {
      classifyEvent: async (req): Promise<GenerativeCall> => {
        recording.reset();
        const result = await generative.classifyEvent(req);
        const usage = recording.capturedUsage();
        return { result, usage, usageStatus: usage ? 'available' : 'unavailable' };
      },
    },
  };
  return {
    adapters,
    meta: {
      decisions: {
        baseUrl: config.decision.baseUrl ?? 'unconfigured',
        model: config.decision.model ?? 'unconfigured',
        timeoutMs: config.decision.timeoutMs,
        functionThreshold: config.decision.functionThreshold,
      },
      generative: { baseUrl: config.llm.baseUrl, model: config.llm.model },
    },
  };
}

export async function runShadow(
  fixtures: readonly ShadowFixture[],
  adapters: ShadowAdapters,
): Promise<ShadowRow[]> {
  const rows: ShadowRow[] = [];
  for (let i = 0; i < fixtures.length; i += 1) {
    const fixture = fixtures[i]!;
    const req = toDecisionRequest(fixture, i + 1);

    // Decisions side: classify, then always capture raw explicit_correction.
    const decisionsStart = Date.now();
    let decisions: SideOutcome;
    try {
      const result = await adapters.decisions.classifyEvent(req);
      decisions = {
        ok: true,
        action: result.action,
        functions: result.functions,
        reportedLatencyMs: result.latency_ms,
        latencyMs: Date.now() - decisionsStart,
        explicitCorrection: null,
        usage: null,
        usageStatus: 'unavailable',
        rawErrorCode: null,
      };
    } catch (err) {
      decisions = {
        ok: false,
        latencyMs: Date.now() - decisionsStart,
        errorCode: errorCodeOf(err),
        explicitCorrection: null,
        usage: null,
        usageStatus: 'unavailable',
        rawErrorCode: null,
      };
    }
    let raw: RawCapture;
    try {
      raw = await adapters.decisions.captureExplicitCorrection(req);
    } catch (err) {
      // The raw capture must never sink the row: classify result stands.
      raw = { explicitCorrection: null, usage: null, usageStatus: 'unavailable', rawErrorCode: errorCodeOf(err) };
    }
    decisions.explicitCorrection = raw.explicitCorrection;
    decisions.rawErrorCode = raw.rawErrorCode;
    if (decisions.ok) {
      decisions.usage = raw.usage;
      decisions.usageStatus = raw.usageStatus;
    }

    // Generative side.
    const generativeStart = Date.now();
    let generative: SideOutcome;
    try {
      const call = await adapters.generative.classifyEvent(req);
      generative = {
        ok: true,
        action: call.result.action,
        functions: call.result.functions,
        reportedLatencyMs: call.result.latency_ms,
        latencyMs: Date.now() - generativeStart,
        usage: call.usage,
        usageStatus: call.usageStatus,
      };
    } catch (err) {
      generative = { ok: false, latencyMs: Date.now() - generativeStart, errorCode: errorCodeOf(err), usage: null, usageStatus: 'unavailable' };
    }

    rows.push({ id: fixture.id, group: fixture.group, expected: fixture.expected, decisions, generative });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Report rendering (human-readable markdown; written by run.ts only)
// ---------------------------------------------------------------------------

function escapeCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function sideCell(outcome: SideOutcome): string {
  if (!outcome.ok) return `ERROR (${outcome.errorCode ?? 'unknown'})`;
  return `${outcome.action ?? '?'} [${(outcome.functions ?? []).join(',') || '—'}]`;
}

function confusionTable(title: string, matrix: ReturnType<typeof summarize>['confusion']['decisionsVsExpected'], rowLabel: string, colLabel: string): string {
  const header = `| ${rowLabel} \\ ${colLabel} | ${matrix.order.join(' | ')} | total |`;
  // Separator must have exactly as many cells as the header
  // (row label + one per action + total) or GFM renders no table.
  const sep = `|${'---|'.repeat(matrix.order.length + 2)}`;
  const lines = [`### ${title}`, '', header, sep];
  matrix.counts.forEach((row, i) => {
    lines.push(`| ${matrix.order[i]} | ${row.join(' | ')} | ${row.reduce((s, v) => s + v, 0)} |`);
  });
  const totals = matrix.order.map((_, j) => matrix.counts.reduce((s, row) => s + (row[j] ?? 0), 0));
  lines.push(`| total | ${totals.join(' | ')} | ${totals.reduce((s, v) => s + v, 0)} |`, '');
  return lines.join('\n');
}

export function generateShadowReport(
  rows: readonly ShadowRow[],
  meta: ShadowRunMeta,
  fixtures: readonly ShadowFixture[] = SHADOW_EVENTS,
): string {
  const summary = summarize(rows);
  const out: string[] = [];
  out.push('# Glimmer shadow-compare — Phase 2 Step A');
  out.push('');
  out.push(`Generated: ${meta.generatedAt} — by \`bun src/services/glimmer/shadow/run.ts\`. Report-only: no thresholds, promotion, or production wiring were changed.`);
  out.push('');
  out.push('## Caveats (read first)');
  out.push('');
  out.push(`- **Small N: ${summary.n} synthetic events.** Percentages are indicative only; a handful of events moving changes every headline number. Do not promote on this sample.`);
  out.push(`- **Wording-sensitive.** Decisions results depend on the frozen instruction table \`${DECISIONS_INSTRUCTION_TABLE_VERSION}\` (see \`DECISIONS_INSTRUCTION_TABLE_VERSION\` in \`src/services/glimmer/endpoints/decisions.ts\`). Rewording any instruction invalidates direct comparison with this report.`);
  out.push('- Expected actions/functions are **author judgement** recorded per fixture (see Fixture table), not ground truth.');
  out.push('- `explicit_correction` is asked on the decisions side but excluded from `scores` and from the action (decision #4); its raw probability is reported separately below. The BrainLoop actor-gated override remains the only upgrade path.');
  out.push('- Decisions side makes **2 calls per event** (`classifyEvent` + a `requestDecisions` raw capture); decisions token usage is taken from the raw call. Generative usage is reported as `unavailable` when the 8104 endpoint returns no usable `usage`.');
  out.push('- Latency is runner-measured wall-clock around `classifyEvent`, successful calls only; failed attempts are counted separately and excluded from accuracy, agreement, and latency.');
  out.push('- Synthetic events only. `tests/glimmer/fixtures/section1-scenario.md` is prose; only its concepts were adapted into fixtures.');
  out.push('');
  out.push('## Headline metrics');
  out.push('');
  out.push(`| Metric | Value |`);
  out.push(`|---|---|`);
  out.push(`| Events (N) | ${summary.n} |`);
  out.push(`| Action agreement (decisions vs generative, both ok) | ${fmtPct(summary.agreement)} (n=${summary.agreementN}) |`);
  out.push(`| Decisions accuracy vs expected | ${fmtPct(summary.decisions.accuracy)} (ok n=${summary.decisions.ok}, failed ${summary.decisions.failed}) |`);
  out.push(`| Generative accuracy vs expected | ${fmtPct(summary.generative.accuracy)} (ok n=${summary.generative.ok}, failed ${summary.generative.failed}) |`);
  out.push(`| Decisions latency p50 / p95 | ${fmtMs(summary.decisions.latency.p50)} / ${fmtMs(summary.decisions.latency.p95)} (n=${summary.decisions.latency.n}) |`);
  out.push(`| Generative latency p50 / p95 | ${fmtMs(summary.generative.latency.p50)} / ${fmtMs(summary.generative.latency.p95)} (n=${summary.generative.latency.n}) |`);
  out.push(`| Decisions mean function Jaccard vs expected | ${fmtNum(summary.decisions.meanJaccard)} |`);
  out.push(`| Generative mean function Jaccard vs expected | ${fmtNum(summary.generative.meanJaccard)} |`);
  out.push('');
  out.push('## Endpoints');
  out.push('');
  out.push('| Side | Endpoint | Model | Notes |');
  out.push('|---|---|---|---|');
  out.push(`| decisions | ${meta.decisions.baseUrl} (POST /decisions) | ${meta.decisions.model} | timeout ${meta.decisions.timeoutMs} ms, function threshold ${meta.decisions.functionThreshold}, instruction table ${meta.instructionTableVersion} |`);
  out.push(`| generative | ${meta.generative.baseUrl} (POST /chat/completions) | ${meta.generative.model} | GenerativeDecisionEndpoint over OpenAiCompatibleLlmEndpoint |`);
  out.push('');
  out.push('## Calls and tokens');
  out.push('');
  out.push('| Side | Calls | Successful | Failed | Usage available | Usage unavailable | Input tokens (sum, available only) | Output tokens (sum, available only) |');
  out.push('|---|---|---|---|---|---|---|---|');
  const decisionsCalls = rows.length * 2; // classifyEvent + raw capture per event
  out.push(`| decisions | ${decisionsCalls} (${rows.length} classify + ${rows.length} raw) | ${summary.decisions.ok} | ${summary.decisions.failed} | ${summary.decisions.usage.available} | ${summary.decisions.usage.unavailable} | ${summary.decisions.usage.inputTokens ?? 'unavailable'} | ${summary.decisions.usage.outputTokens ?? 'unavailable'} |`);
  out.push(`| generative | ${rows.length} | ${summary.generative.ok} | ${summary.generative.failed} | ${summary.generative.usage.available} | ${summary.generative.usage.unavailable} | ${summary.generative.usage.inputTokens ?? 'unavailable'} | ${summary.generative.usage.outputTokens ?? 'unavailable'} |`);
  out.push('');
  out.push('## Latency (successful classifyEvent calls only, runner-measured)');
  out.push('');
  out.push('| Side | n | p50 | p95 | mean |');
  out.push('|---|---|---|---|---|');
  out.push(`| decisions | ${summary.decisions.latency.n} | ${fmtMs(summary.decisions.latency.p50)} | ${fmtMs(summary.decisions.latency.p95)} | ${fmtMs(summary.decisions.latency.mean)} |`);
  out.push(`| generative | ${summary.generative.latency.n} | ${fmtMs(summary.generative.latency.p50)} | ${fmtMs(summary.generative.latency.p95)} | ${fmtMs(summary.generative.latency.mean)} |`);
  out.push('');
  out.push('## Confusion matrices');
  out.push('');
  out.push('Rows with a failed side are excluded from the relevant matrix (counts below sum to the ok / both-ok counts).');
  out.push('');
  out.push(confusionTable('Decisions vs expected', summary.confusion.decisionsVsExpected, 'expected', 'decisions'));
  out.push(confusionTable('Generative vs expected', summary.confusion.generativeVsExpected, 'expected', 'generative'));
  out.push(confusionTable('Decisions vs generative', summary.confusion.decisionsVsGenerative, 'decisions', 'generative'));
  out.push('## Functions');
  out.push('');
  out.push('Agreement = predicted membership matches expected membership for that function, over ok rows. Mean Jaccard compares the full predicted vs expected function sets (both empty counts as 1.0).');
  out.push('');
  out.push('| Side | Mean Jaccard | decision agreement (pred/exp) | correction agreement (pred/exp) | failure agreement (pred/exp) |');
  out.push('|---|---|---|---|---|');
  for (const [label, side] of [['decisions', summary.decisions], ['generative', summary.generative]] as const) {
    const cell = (fn: string) => {
      const s = side.perFunction[fn]!;
      return `${fmtPct(s.agreement)} (${s.predicted}/${s.expected})`;
    };
    out.push(`| ${label} | ${fmtNum(side.meanJaccard)} | ${cell('decision')} | ${cell('correction')} | ${cell('failure')} |`);
  }
  out.push('');
  out.push('## explicit_correction raw probability by group (decisions only)');
  out.push('');
  out.push('| Group | n | mean | p50 | min | max |');
  out.push('|---|---|---|---|---|---|');
  for (const group of summary.explicitCorrectionByGroup) {
    out.push(`| ${group.group} | ${group.n} | ${fmtNum(group.mean)} | ${fmtNum(group.p50)} | ${fmtNum(group.min)} | ${fmtNum(group.max)} |`);
  }
  out.push('');
  out.push('## Failures by error code (content-free)');
  out.push('');
  out.push('| Side | Failures | By code |');
  out.push('|---|---|---|');
  const failureCell = (side: typeof summary.decisions) => Object.keys(side.failuresByCode).length === 0
    ? '—'
    : Object.entries(side.failuresByCode).map(([code, count]) => `${code}: ${count}`).join(', ');
  out.push(`| decisions | ${summary.decisions.failed} | ${failureCell(summary.decisions)} |`);
  out.push(`| generative | ${summary.generative.failed} | ${failureCell(summary.generative)} |`);
  out.push('');
  out.push('## Per-event results');
  out.push('');
  out.push('| id | group | expected | decisions | decisions latency | generative | generative latency | explicit_correction | agree |');
  out.push('|---|---|---|---|---|---|---|---|---|');
  for (const row of rows) {
    const agree = row.decisions.ok && row.generative.ok
      ? (row.decisions.action === row.generative.action ? 'yes' : 'no')
      : 'n/a';
    out.push(`| ${row.id} | ${row.group} | ${row.expected.action} [${row.expected.functions.join(',') || '—'}] | ${sideCell(row.decisions)} | ${fmtMs(row.decisions.latencyMs)} | ${sideCell(row.generative)} | ${fmtMs(row.generative.latencyMs)} | ${row.decisions.explicitCorrection === null || row.decisions.explicitCorrection === undefined ? 'n/a' : fmtNum(row.decisions.explicitCorrection)} | ${agree} |`);
  }
  out.push('');
  out.push('## Fixture table (authored expected tags + rationale)');
  out.push('');
  out.push('| id | group | actor | content | expected | rationale |');
  out.push('|---|---|---|---|---|---|');
  for (const fixture of fixtures) {
    out.push(`| ${fixture.id} | ${fixture.group} | ${fixture.actor} | ${escapeCell(fixture.content)} | ${fixture.expected.action} [${fixture.expected.functions.join(',') || '—'}] | ${escapeCell(fixture.rationale)} |`);
  }
  out.push('');
  return `${out.join('\n')}\n`;
}

export { DECISIONS_INSTRUCTION_TABLE_VERSION };
