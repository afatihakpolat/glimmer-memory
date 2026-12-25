import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  DecisionEndpoint, DecisionRequest, DecisionResult, EmbedRequest, EmbedResult, EmbeddingsEndpoint,
  EnvelopeEvent, LlmEndpoint, LlmGenerateRequest, LlmGenerateResult, RouteQuestionResult, ScopeRef,
} from '../../src/services/glimmer/contracts.js';
import type { FlushBatch } from '../../src/services/glimmer/capture/types.js';
import { BrainLoop } from '../../src/services/glimmer/brain/index.js';
import { AskService } from '../../src/services/glimmer/ask/index.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { EmbeddingsUnavailableError } from '../../src/services/glimmer/endpoints/errors.js';

const PROJECT = 'proj-emb-ba';
const CHECKOUT = 'checkout-emb-ba';
let registeredCheckout = CHECKOUT; // set from registerProject (D3 primary)
const SESSION = 'session-emb-ba';
const projectScope: ScopeRef = { kind: 'project', project_id: PROJECT, key: null };

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;
let workspace: string;
let eventCounter = 0;
let keyCounter = 0;

function nextKey(): string {
  keyCounter += 1;
  return `emb-ba-${keyCounter}`;
}

async function fresh(): Promise<SqliteBrainStore> {
  tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-emb-ba-'));
  store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
  workspace = path.join(tempDir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const res = await store.registerProject({
    root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: PROJECT,
  });
  registeredCheckout = res.checkout_id;
  return store;
}

afterEach(() => {
  store?.close();
  store = null;
  if (tempDir) {
    Bun.gc(true);
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

function makeEvent(overrides: Partial<EnvelopeEvent> = {}): EnvelopeEvent {
  eventCounter += 1;
  return {
    schema: 1, event_id: `evt-emb-${eventCounter}`, project_id: PROJECT, checkout_id: registeredCheckout,
    head: 'abc123', workspace_revision: 1, session_id: SESSION, sequence: eventCounter,
    agent: 'opencode', actor: 'user', kind: 'user_message',
    observed_at: '2026-12-25T08:00:00.000Z', content: 'hello', ...overrides,
  };
}

function batchOf(events: EnvelopeEvent[]): FlushBatch {
  return { project_id: PROJECT, checkout_id: CHECKOUT, session_id: SESSION, events, reason: 'manual', flushed_at: '2026-12-25T08:01:00.000Z' };
}

class FakeDecision implements DecisionEndpoint {
  constructor(private readonly handler: (req: DecisionRequest) => DecisionResult) {}
  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> { return this.handler(req); }
  async classifyRelation(): Promise<never> { throw new Error('not used'); }
  async routeQuestion(req: { question: string }): Promise<RouteQuestionResult> {
    return { route: 'current', confidence: 0.9, model: 'mock', schema_revision: 1, latency_ms: 1 };
  }
}

class FakeLlm implements LlmEndpoint {
  constructor(private readonly handler: (req: LlmGenerateRequest) => string) {}
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    return { text: this.handler(req), finish_reason: 'stop', latency_ms: 1 };
  }
}

const decisionResult = (action: DecisionResult['action']): DecisionResult =>
  ({ action, functions: [], scores: {}, model: 'mock', schema_revision: 1, latency_ms: 1 });

function brainLlm(claim: unknown) {
  return new FakeLlm((req) => req.role === 'writer'
    ? JSON.stringify({ claims: [claim] })
    : JSON.stringify({ verdicts: [{ claim_index: 0, verdict: 'supported', reason: 'ok' }] }));
}

class FailingEmbeddings implements EmbeddingsEndpoint {
  async embed(_req: EmbedRequest): Promise<EmbedResult> {
    throw new EmbeddingsUnavailableError('http_503');
  }
}

class FixedEmbeddings implements EmbeddingsEndpoint {
  constructor(private readonly vector: number[]) {}
  async embed(req: EmbedRequest): Promise<EmbedResult> {
    return { vectors: req.texts.map(() => [...this.vector]), model: 'text-embedding-v4', dimensions: this.vector.length };
  }
}

class ScriptedLlm implements LlmEndpoint {
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const entries: { id: string; kind: string; lifecycle?: string; body: string }[] = [];
    for (const line of req.user.split('\n')) {
      const m = line.match(/- \[SOURCE id=(\S+) kind=(\S+)((?: (?:lifecycle|scope|locator)=\S+)*)\] ?(.*)/);
      if (m) entries.push({ id: m[1]!, kind: m[2]!, lifecycle: m[3]?.match(/lifecycle=(\S+)/)?.[1], body: m[4]! });
    }
    const current = entries.filter((e) => e.kind === 'claim' && (!e.lifecycle || e.lifecycle === 'active'));
    const live = entries.filter((e) => e.kind === 'live_file');
    const history = entries.filter((e) => e.kind === 'history' || (e.lifecycle && e.lifecycle !== 'active'));
    const parts: string[] = [];
    if (current.length) parts.push(`Selected (decision): ${current.map((e) => e.body).join(' ')}`);
    if (live.length) parts.push(`Configured (live file): ${live.map((e) => e.body).join(' ')}`);
    if (history.length) parts.push(`Historical (superseded): ${history.map((e) => e.body).join(' ')}`);
    if (!parts.length) parts.push('Observed: no evidence.');
    return {
      text: JSON.stringify({ answer: parts.join(' '), used_source_ids: entries.map((e) => e.id), limitations: [] }),
      finish_reason: 'stop', latency_ms: 1,
    };
  }
}

function makeAskService(s: SqliteBrainStore, embeddings?: EmbeddingsEndpoint): AskService {
  return new AskService({
    store: s, llm: new ScriptedLlm(), decision: new FakeDecision(() => decisionResult('PROCESS')),
    embeddings, embeddingModel: 'text-embedding-v4',
    resolveScope: () => ({
      project_id: PROJECT, checkout_id: CHECKOUT, root: workspace, branch: 'main', head: 'abc123', workspaceRevision: 'rev-1',
    }),
    discoverFiles: () => [], deadlineMs: 50,
    config: { maxRounds: 2, maxToolCalls: 6, maxGraphHops: 2, pollIntervalMs: 10, deadlineMs: 50 },
  });
}

describe('brain post-commit embeddings', () => {
  it('embedding failure does not fail the commit and counts embedding_unavailable; claim stays FTS-searchable', async () => {
    const s = await fresh();
    const event = makeEvent({ actor: 'user', content: 'Decided: the API uses JSON.' });
    const loop = new BrainLoop({
      store: s, decision: new FakeDecision(() => decisionResult('PROCESS')),
      llm: brainLlm({
        type: 'decision', subject: 'api', predicate: 'format', value: 'JSON',
        statement: 'The API uses JSON.', scope_kind: 'project',
        evidence_event_ids: [event.event_id],
      }),
      embeddings: new FailingEmbeddings(),
    });
    const outcome = await loop.processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
    expect(outcome.embedding_unavailable).toBe(1);
    expect(outcome.dropped.embedding_unavailable).toBe(1);
    const hits = await s.searchText('JSON', projectScope, 5);
    expect(hits.some((h) => h.statement === 'The API uses JSON.')).toBe(true);
    const rows = s.db.prepare('SELECT COUNT(*) AS n FROM embeddings').get() as { n: number };
    expect(rows.n).toBe(0);
  });

  it('successful embedding stores a quantized vector findable via searchVectors', async () => {
    const s = await fresh();
    const event = makeEvent({ actor: 'user', content: 'Decided: the API uses JSON.' });
    const loop = new BrainLoop({
      store: s, decision: new FakeDecision(() => decisionResult('PROCESS')),
      llm: brainLlm({
        type: 'decision', subject: 'api', predicate: 'format', value: 'JSON',
        statement: 'The API uses JSON.', scope_kind: 'project',
        evidence_event_ids: [event.event_id],
      }),
      embeddings: new FixedEmbeddings([1, 0]),
    });
    const outcome = await loop.processFlushBatch(batchOf([event]));
    expect(outcome.committed).toBe(1);
    expect(outcome.embedding_unavailable).toBe(0);
    const hits = await s.searchVectors({
      queryVector: [1, 0], scope: projectScope, model: 'text-embedding-v4', limit: 5,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.statement).toBe('The API uses JSON.');
    expect(hits[0]!.dims).toBe(2);
  });
});

describe('ask dense fusion', () => {
  it('embed 503 -> embedding_unavailable limitation, FTS-only answer, status unchanged', async () => {
    const s = await fresh();
    await s.commitTransaction({
      idempotency_key: nextKey(), expected_revisions: [],
      ops: [{ kind: 'create', claim: { subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'We use SQLite for the brain store.', scope: projectScope, trust_tier: 'solid', lifecycle: 'active' } }],
      actor: 'test',
    });
    const res = await makeAskService(s, new FailingEmbeddings()).ask({ question: 'Which database are we using?' });
    expect(res.status).toBe('answered');
    expect(res.limitations).toContain('embedding_unavailable');
    expect(res.answer.toLowerCase()).toContain('sqlite');
  });

  it('dense-only hit (no FTS overlap) is fused in and cited as a normal claim source', async () => {
    const s = await fresh();
    await s.commitTransaction({
      idempotency_key: nextKey(), expected_revisions: [],
      ops: [{ kind: 'create', claim: { subject: 'memcache-engine', predicate: 'choice', object: 'Redis', statement: 'Memcache-engine selection is Redis.', scope: projectScope, trust_tier: 'solid', lifecycle: 'active' } }],
      actor: 'test',
    });
    const version = s.db.prepare(
      'SELECT version_id FROM memory_versions WHERE statement = ?',
    ).get('Memcache-engine selection is Redis.') as { version_id: string };
    await s.upsertEmbedding({ version_id: version.version_id, model: 'text-embedding-v4', dims: 2, vector: [1, 0] });
    const res = await makeAskService(s, new FixedEmbeddings([1, 0])).ask({ question: 'Which session store did we pick?' });
    expect(res.status).toBe('answered');
    expect(res.limitations).not.toContain('embedding_unavailable');
    expect(res.sources.some((src) => src.kind === 'claim')).toBe(true);
    expect(res.answer).toContain('Redis');
  });

  it('no embeddings dep -> no embedding_unavailable limitation', async () => {
    const s = await fresh();
    await s.commitTransaction({
      idempotency_key: nextKey(), expected_revisions: [],
      ops: [{ kind: 'create', claim: { subject: 'database', predicate: 'uses', object: 'SQLite', statement: 'We use SQLite for the brain store.', scope: projectScope, trust_tier: 'solid', lifecycle: 'active' } }],
      actor: 'test',
    });
    const res = await makeAskService(s).ask({ question: 'Which database are we using?' });
    expect(res.status).toBe('answered');
    expect(res.limitations).not.toContain('embedding_unavailable');
  });
});
