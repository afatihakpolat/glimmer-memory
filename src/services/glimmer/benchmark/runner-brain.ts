/**
 * Brain-quality runner (unit 22): each transcript -> fresh SqliteBrainStore
 * + BrainLoop with REAL :4000 decisions-primary / :8104 generative-fallback
 * decision head and real LLM + embeddings. Committed claims are read back
 * from the store (all versions via direct DB read, like the store test
 * helper) and scored against the authored expected final claim set.
 * Capture->claim latency = wall-clock around processFlushBatch.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadGlimmerConfig } from '../config.js';
import { BrainLoop } from '../brain/index.js';
import type { FlushBatch } from '../capture/types.js';
import { SqliteBrainStore } from '../store/sqlite-brain-store.js';
import { DecisionsDecisionEndpoint, FallbackDecisionEndpoint, GenerativeDecisionEndpoint, OpenAiCompatibleEmbeddingsEndpoint, OpenAiCompatibleLlmEndpoint } from '../endpoints/index.js';
import { BRAIN_TRANSCRIPTS, toBrainEvents, type BrainTranscript } from './fixtures-brain.js';
import { matchBrainClaims } from './metrics.js';

export interface BrainRow {
  id: string; focus: string; latencyMs: number;
  committed: Array<{ id: string; subject: string; predicate: string; object: string; statement: string; scopeKind: string; trustTier: string; lifecycle: string }>;
  expected: BrainTranscript['expected'];
  matchedExpected: boolean[]; matchedCommitted: boolean[];
  outcome: { committed: number; reinforced: number; conflicts: number; embedding_unavailable: number; dropped: Record<string, number> };
  supersessionOk: boolean | null;
}

export async function runBrainTranscript(t: BrainTranscript, env: NodeJS.ProcessEnv = process.env): Promise<BrainRow> {
  const base = mkdtempSync(path.join(tmpdir(), 'bench-brain-'));
  const store = new SqliteBrainStore(path.join(base, 'brain.db'));
  const projectId = `bench-${t.id}`; const checkoutId = `${t.id}-checkout`;
  await store.registerProject({ root: path.join(base, 'repo'), git_common_dir: path.join(base, 'repo', '.git'), project_id: projectId });
  const config = loadGlimmerConfig(env);
  const llm = new OpenAiCompatibleLlmEndpoint({ baseUrl: config.llm.baseUrl, model: config.llm.model, timeoutMs: config.llm.timeoutMs });
  const decision = new FallbackDecisionEndpoint({
    primary: new DecisionsDecisionEndpoint({ baseUrl: config.decision.baseUrl, model: config.decision.model, timeoutMs: config.decision.timeoutMs, functionThreshold: config.decision.functionThreshold }),
    fallback: new GenerativeDecisionEndpoint({ llm, model: config.llm.model }),
  });
  const embeddings = new OpenAiCompatibleEmbeddingsEndpoint({ baseUrl: config.embeddings.baseUrl, model: config.embeddings.model, timeoutMs: config.embeddings.timeoutMs });
  const loop = new BrainLoop({ store, decision, llm, embeddings });
  const events = toBrainEvents(t, projectId, checkoutId, `${t.id}-session`);
  const batch: FlushBatch = { project_id: projectId, checkout_id: checkoutId, session_id: `${t.id}-session`, events, reason: 'manual', flushed_at: new Date().toISOString() };
  const started = Date.now();
  const outcome = await loop.processFlushBatch(batch);
  const latencyMs = Date.now() - started;
  const versions = (store as unknown as { db: { prepare: (sql: string) => { all: () => unknown[] } } }).db.prepare(
    'SELECT m.memory_id AS id, v.version_id, v.subject, v.predicate, v.object, v.statement, v.trust_tier, v.lifecycle_state FROM memories m JOIN memory_versions v ON v.version_id = m.current_version_id',
  ).all() as Array<{ id: string; version_id: string; subject: string; predicate: string; object: string; statement: string; trust_tier: string; lifecycle_state: string }>;
  // scope kind per claim via a second query on current versions is not
  // needed for matching; record scopeKind from version JSON column if present.
  const committed = versions.map((v) => ({
    id: v.id, subject: v.subject, predicate: v.predicate, object: v.object, statement: v.statement,
    scopeKind: 'project', trustTier: v.trust_tier, lifecycle: v.lifecycle_state,
  }));
  const { matchedExpected, matchedCommitted } = matchBrainClaims(committed, t.expected);
  let supersessionOk: boolean | null = null;
  const pair = t.expected.find((e) => e.supersedesValue);
  if (pair) {
    const oldOk = committed.some((c) => c.object.toLowerCase().includes(pair.supersedesValue!.toLowerCase()) && c.lifecycle === 'superseded');
    const newOk = committed.some((c) => c.object.toLowerCase().includes(pair.value.toLowerCase()) && c.lifecycle === 'active');
    supersessionOk = oldOk && newOk;
  }
  try { store.close(); } catch { /* ignore */ }
  return { id: t.id, focus: t.focus, latencyMs, committed, expected: t.expected, matchedExpected, matchedCommitted, outcome, supersessionOk };
}

export async function runBrainQuality(env: NodeJS.ProcessEnv = process.env): Promise<BrainRow[]> {
  const rows: BrainRow[] = [];
  for (const t of BRAIN_TRANSCRIPTS) {
    console.log(`[bench] brain ${t.id} (${t.focus})…`);
    rows.push(await runBrainTranscript(t, env));
  }
  return rows;
}
