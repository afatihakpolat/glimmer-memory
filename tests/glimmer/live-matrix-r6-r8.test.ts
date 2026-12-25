/**
 * DEEP LIVE MATRIX (unit 25) — in-process supplements R6 and R8.
 *
 * R6 is labelled IN-PROCESS SUPPLEMENT: it exercises CaptureAccumulator
 * dedupe/out-of-order and BrainLoop replay/correction-override with fake
 * endpoints (the shape used by capture-ingest/brain-loop tests). It does
 * NOT prove the live writer sees current claims in a real opencode
 * session; that limitation is recorded in docs/glimmer-live-matrix.md.
 *
 * R8 is a STRICT served-path proof: against the already-indexed workspace
 * root, the production createZvecDiscoverFiles must return the expected
 * file. A typed error or found=[] with raw MCP hits present is a FAILURE
 * here by design (benchmark proposal #1), never a pass.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  DecisionEndpoint, DecisionRequest, DecisionResult, EnvelopeEvent, LlmEndpoint,
  LlmGenerateRequest, LlmGenerateResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import type { FlushBatch } from '../../src/services/glimmer/capture/types.js';
import { CaptureAccumulator } from '../../src/services/glimmer/capture/accumulator.js';
import { BrainLoop } from '../../src/services/glimmer/brain/index.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import {
  McpClient, createZvecDiscoverFiles, isZvecError,
} from '../../src/services/glimmer/discovery/zvec.js';

const PROJECT = 'proj-live-matrix';
const CHECKOUT = 'checkout-live-matrix';
let registeredCheckout = CHECKOUT; // set from registerProject (D3 primary)
const SESSION = 'session-live-matrix';
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };
const WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..'); // C:\Users\AFA\Documents\GitHub\memory

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;

async function freshStore(): Promise<SqliteBrainStore> {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-live-matrix-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  const res = await store.registerProject({
    root: path.join(tempDir, 'project'),
    git_common_dir: path.join(tempDir, 'project', '.git'),
    project_id: PROJECT,
  });
  registeredCheckout = res.checkout_id;
  return store;
}
afterEach(() => {
  store?.close(); store = null;
  if (tempDir) { Bun.gc(true); rmSync(tempDir, { recursive: true, force: true }); tempDir = null; }
});

let counter = 0;
function makeEvent(overrides: Partial<EnvelopeEvent> = {}): EnvelopeEvent {
  counter += 1;
  return {
    schema: 1, event_id: `lm-evt-${counter}`, project_id: PROJECT, checkout_id: registeredCheckout,
    head: 'abc123', workspace_revision: 1, session_id: SESSION, sequence: counter,
    agent: 'opencode', actor: 'user', kind: 'user_message',
    observed_at: '2026-12-25T08:00:00.000Z', content: 'hello', ...overrides,
  };
}
function batchOf(events: EnvelopeEvent[]): FlushBatch {
  return { project_id: PROJECT, checkout_id: CHECKOUT, session_id: SESSION, events, reason: 'manual', flushed_at: '2026-12-25T08:01:00.000Z' };
}
class FakeDecision implements DecisionEndpoint {
  constructor(private readonly action: DecisionResult['action'] = 'PROCESS') {}
  async classifyEvent(_req: DecisionRequest): Promise<DecisionResult> {
    return { action: this.action, functions: [], scores: {}, model: 'mock-decision', schema_revision: 1, latency_ms: 1 };
  }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(): Promise<never> { throw new Error('not used'); }
}
class FakeLlm implements LlmEndpoint {
  constructor(private readonly handler: (req: LlmGenerateRequest) => string) {}
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    return { text: this.handler(req), finish_reason: 'stop', latency_ms: 1 };
  }
}
const writerJson = (claims: unknown[]) => JSON.stringify({ claims });
const verifierJson = (verdicts: unknown[]) => JSON.stringify({ verdicts });

describe('R6 duplicate / out-of-order (in-process supplement)', () => {
  it('accumulator: duplicate event_id is dropped once; out-of-order flush keeps max watermark', () => {
    const acc = new CaptureAccumulator();
    const late = makeEvent({ event_id: 'lm-dup', sequence: 2, content: 'second (arrives first)' });
    const early = makeEvent({ event_id: 'lm-early', sequence: 1, content: 'first (arrives second)' });
    expect(acc.enqueue(late)).toMatchObject({ accepted: true });
    expect(acc.enqueue({ ...late, content: 'duplicate copy' })).toMatchObject({ accepted: false, duplicate: true });
    expect(acc.enqueue(early)).toMatchObject({ accepted: true });
    expect(acc.getCounters()).toMatchObject({ accepted: 2, duplicates: 1, bufferedEvents: 2 });
    const batches = acc.flushAll('manual');
    expect(batches).toHaveLength(1);
    expect(batches[0].events.map((e) => e.event_id)).toEqual(['lm-dup', 'lm-early']);
    const wm = acc.getWatermark(PROJECT, CHECKOUT, SESSION);
    expect(wm.flushed_sequence).toBe(2);
    expect(wm.pending_events).toBe(0);
  });

  it('BrainLoop: replaying the same batch does not double-reinforce', async () => {
    const s = await freshStore();
    const event = makeEvent({ actor: 'user', kind: 'decision', content: 'Decided: the API uses JSON.' });
    const makeLoop = () => new BrainLoop({
      store: s, decision: new FakeDecision(),
      llm: new FakeLlm((req) => req.role === 'writer'
        ? writerJson([{ type: 'decision', subject: 'api', predicate: 'format', value: 'JSON', statement: 'The API uses JSON.', scope_kind: 'project', evidence_event_ids: [event.event_id] }])
        : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'User decision.' }])),
    });
    expect((await makeLoop().processFlushBatch(batchOf([event]))).committed).toBe(1);
    const current = await s.getClaimCurrent('api', 'format', projectScope);
    expect(current).not.toBeNull();
    const before = (s.db.prepare('SELECT reinforcement_count AS n FROM memories WHERE memory_id = ?').get(current!.id) as { n: number }).n;
    expect((await makeLoop().processFlushBatch(batchOf([event]))).committed).toBe(1);
    const after = (s.db.prepare('SELECT reinforcement_count AS n FROM memories WHERE memory_id = ?').get(current!.id) as { n: number }).n;
    expect(after).toBe(before);
    expect((s.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n).toBe(1);
  });

  it('BrainLoop: correction processed before a stale original does not roll back when the writer reinforces the current claim', async () => {
    const s = await freshStore();
    const correction = makeEvent({ actor: 'user', kind: 'correction', content: 'Correction: use SQLite instead of Postgres for the database.' });
    const original = makeEvent({ actor: 'user', kind: 'decision', content: 'Decided: use Postgres for the database.' });
    // Correction first: creates the SQLite claim.
    const loop1 = new BrainLoop({
      store: s, decision: new FakeDecision('PROCESS'),
      llm: new FakeLlm((req) => req.role === 'writer'
        ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'SQLite', statement: 'We use SQLite for the database.', scope_kind: 'project', evidence_event_ids: [correction.event_id] }])
        : verifierJson([{ claim_index: 0, verdict: 'supported', reason: 'Explicit correction.' }])),
    });
    expect((await loop1.processFlushBatch(batchOf([correction]))).committed).toBe(1);
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('SQLite');
    // Stale original arrives late. A context-aware writer (it can see the
    // current SQLite claim) reports reinforces; the loop must not create a
    // second Postgres memory. This asserts the LOOP half only.
    const loop2 = new BrainLoop({
      store: s, decision: new FakeDecision('PROCESS'),
      llm: new FakeLlm((req) => req.role === 'writer'
        ? writerJson([{ type: 'decision', subject: 'database', predicate: 'uses', value: 'Postgres', statement: 'We use Postgres for the database.', scope_kind: 'project', evidence_event_ids: [original.event_id], relation_hint: 'reinforces' }])
        : verifierJson([{ claim_index: 0, verdict: 'supported', relation_hint: 'reinforces', reason: 'Stale duplicate of current claim.' }])),
    });
    await loop2.processFlushBatch(batchOf([original]));
    expect((await s.getClaimCurrent('database', 'uses', projectScope))?.object).toBe('SQLite');
    expect((s.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n).toBe(1);
  });
});

describe('R8 zvec served-path proof (strict)', () => {
  it('production createZvecDiscoverFiles returns expected file on the already-indexed workspace root', async () => {
    const client = new McpClient();
    const info = await client.initialize();
    expect(info.name).toBe('zvec-grep');
    const tools = await client.listTools();
    const tool = tools.find((t) => t.name === 'zvec_grep_search');
    expect(tool).toBeTruthy();
    const raw: any = await client.callTool(tool!.name, {
      root: WORKSPACE_ROOT, query: 'DECISIONS_INSTRUCTION_TABLE_VERSION', limit: 20,
    });
    const text = Array.isArray(raw?.content) ? String(raw.content[0]?.text ?? '') : JSON.stringify(raw).slice(0, 2000);
    const rawHit = /DECISIONS_INSTRUCTION_TABLE_VERSION/.test(text)
      && /endpoints[\\/]decisions\.ts/.test(text);
    console.log(`[live-matrix R8] raw MCP hitsPresent=${rawHit} textBytes=${text.length} firstLine=${text.split('\n')[0] ?? ''}`);
    expect(rawHit).toBe(true);

    const discover = createZvecDiscoverFiles();
    let found: string[] = [];
    try {
      found = await discover('DECISIONS_INSTRUCTION_TABLE_VERSION', WORKSPACE_ROOT);
      console.log(`[live-matrix R8] servedBy: zvec found=${JSON.stringify(found)}`);
    } catch (err) {
      console.log(`[live-matrix R8] servedBy: typed-error (${isZvecError(err) ? (err as any).code : 'untyped'})`);
      throw err;
    }
    // STRICT: typed-error/fallback does not pass; found=[] with raw hits is DEFECT.
    expect(found.some((f) => f.replace(/\\/g, '/').includes('endpoints/decisions.ts'))).toBe(true);
  }, 60_000);
});
