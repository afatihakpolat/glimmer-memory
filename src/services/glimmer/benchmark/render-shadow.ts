/**
 * §2 shadow report rendering (unit 22). Every number is computed from
 * the raw rows rendered in the same section (per-event appendix), so a
 * verifier can hand-recompute. Decisions headline = classifyEvent only
 * (1 call/event, usage unavailable by design). The raw
 * explicit_correction subset table is separate and labelled.
 */
import { DECISION_ACTIONS, INFO_FUNCTIONS } from '../contracts.js';
import { latencyStats, type ShadowRow } from '../shadow/metrics.js';
import { actionPR, actionAgreement, confusionWithFailures, fmtMs, fmtNum, fmtPct, functionPR, sideAccuracy } from './metrics.js';
import type { BenchShadowMeta } from './runner-shadow.js';

function esc(v: string): string { return v.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }
function sideCell(o: ShadowRow['decisions']): string {
  if (!o.ok) return `ERROR (${o.errorCode ?? 'unknown'})`;
  return `${o.action ?? '?'} [${(o.functions ?? []).join(',') || '—'}]`;
}
function matrixTable(title: string, counts: number[][], failuresByExpected: number[], rowLabel: string, colLabel: string): string {
  const lines = [`### ${title}`, '', `| ${rowLabel} \\ ${colLabel} | ${DECISION_ACTIONS.join(' | ')} | FAILED | total |`, `|${'---|'.repeat(6)}`];
  counts.forEach((row, i) => lines.push(`| ${DECISION_ACTIONS[i]} | ${row.join(' | ')} | ${failuresByExpected[i]} | ${row.reduce((s, v) => s + v, 0) + (failuresByExpected[i] ?? 0)} |`));
  const colTotals = DECISION_ACTIONS.map((_, j) => counts.reduce((s, row) => s + (row[j] ?? 0), 0));
  lines.push(`| total | ${colTotals.join(' | ')} | ${failuresByExpected.reduce((s, v) => s + v, 0)} | ${colTotals.reduce((s, v) => s + v, 0) + failuresByExpected.reduce((s, v) => s + v, 0)} |`, '');
  return lines.join('\n');
}

export function renderShadowSection(rows: readonly ShadowRow[], meta: BenchShadowMeta): string {
  const out: string[] = ['## 2. Shadow — expanded, production-path (classifyEvent only)', ''];
  out.push(`Generated: ${meta.generatedAt}. Decisions endpoint ${meta.decisions.baseUrl} model \`${meta.decisions.model}\` (timeout ${meta.decisions.timeoutMs} ms, function threshold ${meta.decisions.functionThreshold}, instruction table \`${meta.instructionTableVersion}\`); generative endpoint ${meta.generative.baseUrl} model \`${meta.generative.model}\`.`);
  out.push('');
  out.push('**Accounting.** Headline: exactly 1 `classifyEvent` call per event on each head. Decisions `classifyEvent` discards endpoint usage by design, so headline decisions usage is `unavailable` on every ok row. The raw `explicit_correction` capture (second `requestDecisions` call) ran only on the labelled subset of ' + meta.rawSubsetIds.length + ' events listed below and is reported separately; its usage is never folded into headline calls/tokens.');
  out.push('');
  const dAcc = sideAccuracy(rows, 'decisions'); const gAcc = sideAccuracy(rows, 'generative');
  const dLat = latencyStats(rows.filter((r) => r.decisions.ok).map((r) => r.decisions.latencyMs));
  const gLat = latencyStats(rows.filter((r) => r.generative.ok).map((r) => r.generative.latencyMs));
  const agree = actionAgreement(rows);
  const dUsageAvail = rows.filter((r) => r.generative.ok && r.generative.usageStatus === 'available').length;
  const gInput = rows.filter((r) => r.generative.usage).reduce((s, r) => s + (r.generative.usage?.inputTokens ?? 0), 0);
  const gOutput = rows.filter((r) => r.generative.usage).reduce((s, r) => s + (r.generative.usage?.outputTokens ?? 0), 0);
  const gHasInput = rows.some((r) => r.generative.usage?.inputTokens !== null && r.generative.usage?.inputTokens !== undefined);
  out.push('| Metric | Value |', '|---|---|');
  out.push(`| Events (N) | ${rows.length} |`);
  out.push(`| Action agreement (both ok) | ${fmtPct(agree.agreeBothOk)} (n=${agree.bothOk}) |`);
  out.push(`| Action agreement over ALL events (failure = disagreement) | ${fmtPct(agree.agreementAll)} (n=${rows.length}, agree ${agree.agreeAllCount}) |`);
  out.push(`| Decisions accuracy over ALL (failures wrong) | ${fmtPct(dAcc.accuracyAll)} (ok ${dAcc.ok}, failed ${dAcc.failed}) |`);
  out.push(`| Decisions accuracy over ok only | ${fmtPct(dAcc.accuracyOk)} (n=${dAcc.ok}) |`);
  out.push(`| Generative accuracy over ALL (failures wrong) | ${fmtPct(gAcc.accuracyAll)} (ok ${gAcc.ok}, failed ${gAcc.failed}) |`);
  out.push(`| Generative accuracy over ok only | ${fmtPct(gAcc.accuracyOk)} (n=${gAcc.ok}) |`);
  out.push(`| Decisions latency p50 / p95 (ok only) | ${fmtMs(dLat.p50)} / ${fmtMs(dLat.p95)} (n=${dLat.n}, mean ${fmtMs(dLat.mean)}) |`);
  out.push(`| Generative latency p50 / p95 (ok only) | ${fmtMs(gLat.p50)} / ${fmtMs(gLat.p95)} (n=${gLat.n}, mean ${fmtMs(gLat.mean)}) |`);
  out.push(`| Decisions calls (headline) | ${rows.length} (1/event) |`);
  out.push(`| Decisions usage (headline) | unavailable (ok n=${dAcc.ok}) — classifyEvent discards usage |`);
  out.push(`| Generative calls | ${rows.length} (1/event) |`);
  out.push(`| Generative usage available / unavailable | ${dUsageAvail} / ${gAcc.ok - dUsageAvail} |`);
  out.push(`| Generative input tokens (available only) | ${gHasInput ? gInput : 'unavailable'} |`);
  out.push(`| Generative output tokens (available only) | ${rows.some((r) => r.generative.usage?.outputTokens !== null && r.generative.usage?.outputTokens !== undefined) ? gOutput : 'unavailable'} |`, '');
  out.push('### Per-action precision / recall / F1 (failures in denominators: recall denominator = all expected; precision denominator = ok predictions)');
  out.push('| Side | Action | TP | FP | FN | Precision | Recall | F1 |', '|---|---|---|---|---|---|---|---|');
  for (const [label, side] of [['decisions', 'decisions'], ['generative', 'generative']] as const) {
    const pr = actionPR(rows, side);
    for (const a of DECISION_ACTIONS) { const v = pr[a]; out.push(`| ${label} | ${a} | ${v.tp} | ${v.fp} | ${v.fn} | ${fmtPct(v.precision)} | ${fmtPct(v.recall)} | ${fmtPct(v.f1)} |`); }
  }
  out.push('');
  out.push('### Confusion matrices (rows = expected; FAILED column = side failed on that event)');
  out.push(matrixTable('Decisions vs expected', ...Object.values(confusionWithFailures(rows, 'decisions')) as [number[][], number[]], 'expected', 'decisions'));
  out.push(matrixTable('Generative vs expected', ...Object.values(confusionWithFailures(rows, 'generative')) as [number[][], number[]], 'expected', 'generative'));
  // Decisions vs generative: both-ok only, plus neither-ok / one-failed counts
  const bothOk = rows.filter((r) => r.decisions.ok && r.generative.ok);
  const dgCounts = DECISION_ACTIONS.map(() => DECISION_ACTIONS.map(() => 0));
  for (const r of bothOk) dgCounts[DECISION_ACTIONS.indexOf(r.decisions.action!)]![DECISION_ACTIONS.indexOf(r.generative.action!)] += 1;
  const oneFailed = rows.filter((r) => r.decisions.ok !== r.generative.ok).length;
  out.push('### Decisions vs generative (both-ok only)', '', `| decisions \\ generative | ${DECISION_ACTIONS.join(' | ')} | total |`, `|${'---|'.repeat(6)}`);
  dgCounts.forEach((row, i) => out.push(`| ${DECISION_ACTIONS[i]} | ${row.join(' | ')} | ${row.reduce((s, v) => s + v, 0)} |`));
  out.push(`| total | ${DECISION_ACTIONS.map((_, j) => dgCounts.reduce((s, row) => s + (row[j] ?? 0), 0)).join(' | ')} | ${bothOk.length} |`, '', `Rows excluded from this matrix: ${oneFailed} with exactly one side failed; ${rows.length - bothOk.length - oneFailed} with both sides failed.`, '');
  out.push('### Per-function precision / recall / F1 (all functions; failures = recall misses, no false positives)');
  out.push('| Side | Function | TP | FP | FN | Precision | Recall | F1 | Agreement (all) | Agreement (ok) | Pred(ok)/Exp(all) |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [label, side] of [['decisions', 'decisions'], ['generative', 'generative']] as const) {
    const fpr = functionPR(rows, side);
    for (const fn of INFO_FUNCTIONS) { const v = fpr[fn]; out.push(`| ${label} | ${fn} | ${v.tp} | ${v.fp} | ${v.fn} | ${fmtPct(v.precision)} | ${fmtPct(v.recall)} | ${fmtPct(v.f1)} | ${fmtPct(v.agreementAll)} | ${fmtPct(v.agreementOk)} | ${v.predictedOk}/${v.expectedAll} |`); }
  }
  out.push('');
  // Raw subset table
  const subsetRows = rows.filter((r) => meta.rawSubsetIds.includes(r.id));
  const subsetOk = subsetRows.filter((r) => typeof r.decisions.explicitCorrection === 'number');
  out.push(`### Raw explicit_correction subset (decisions only, ${subsetRows.length} events — SEPARATE from headline)`, '');
  out.push('| id | expected | decisions | explicit_correction | decisions latency |', '|---|---|---|---|---|');
  for (const r of subsetRows) out.push(`| ${r.id} | ${r.expected.action} [${r.expected.functions.join(',') || '—'}] | ${sideCell(r.decisions)} | ${r.decisions.explicitCorrection === null || r.decisions.explicitCorrection === undefined ? 'n/a' : fmtNum(r.decisions.explicitCorrection)} | ${fmtMs(r.decisions.latencyMs)} |`);
  out.push('', `Subset raw-capture failures (rawErrorCode): ${subsetRows.filter((r) => r.decisions.rawErrorCode).map((r) => `${r.id}=${r.decisions.rawErrorCode}`).join(', ') || 'none'}. Subset usage available: ${subsetRows.filter((r) => r.decisions.usageStatus === 'available').length}/${subsetRows.length} (subset only). Subset explicit_correction values present: ${subsetOk.length}/${subsetRows.length}.`, '');
  // Failures by code
  const codes = (side: 'decisions' | 'generative') => {
    const m: Record<string, number> = {};
    for (const r of rows) { const o = side === 'decisions' ? r.decisions : r.generative; if (!o.ok) m[o.errorCode ?? 'unknown'] = (m[o.errorCode ?? 'unknown'] ?? 0) + 1; }
    return Object.keys(m).length ? Object.entries(m).map(([k, v]) => `${k}: ${v}`).join(', ') : '—';
  };
  out.push('### Failures by error code', '', '| Side | Failures | By code |', '|---|---|---|', `| decisions | ${dAcc.failed} | ${codes('decisions')} |`, `| generative | ${gAcc.failed} | ${codes('generative')} |`, '');
  out.push('### Per-event appendix (paired)', '', '| id | group | expected | decisions | decisions latency | generative | generative latency | agree (both ok) |', '|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const ag = r.decisions.ok && r.generative.ok ? (r.decisions.action === r.generative.action ? 'yes' : 'no') : 'n/a (failure)';
    out.push(`| ${r.id} | ${r.group} | ${r.expected.action} [${r.expected.functions.join(',') || '—'}] | ${sideCell(r.decisions)} | ${fmtMs(r.decisions.latencyMs)} | ${sideCell(r.generative)} | ${fmtMs(r.generative.latencyMs)} | ${ag} |`);
  }
  out.push('');
  return out.join('\n');
}
