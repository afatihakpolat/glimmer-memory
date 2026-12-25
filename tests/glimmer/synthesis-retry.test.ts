import { describe, expect, it } from 'bun:test';
import type { AskSource, Claim, LlmEndpoint, LlmGenerateRequest, LlmGenerateResult } from '../../src/services/glimmer/contracts.js';
import { synthesize } from '../../src/services/glimmer/ask/index.js';
import { LlmUnavailableError } from '../../src/services/glimmer/endpoints/errors.js';

const CLAIM: Claim = {
  id: 'claim-db-1',
  version_id: 'ver-db-1',
  revision: 1,
  subject: 'database',
  predicate: 'uses',
  object: 'Postgres',
  statement: 'We use Postgres for the brain store.',
  scope: { kind: 'project', project_id: 'proj-1', key: null },
  trust_tier: 'solid',
  lifecycle: 'active',
  created_at: '2026-12-25T00:00:00.000Z',
  updated_at: '2026-12-25T00:00:00.000Z',
};

const SOURCES: AskSource[] = [{
  id: CLAIM.id,
  kind: 'claim',
  locator: `memory:${CLAIM.id}@v1`,
  revision: 'v1',
  scope: CLAIM.scope,
}];

const GOOD = JSON.stringify({
  answer: 'Selected (decision): We use Postgres for the brain store.',
  used_source_ids: [CLAIM.id],
  limitations: [],
});

class ScriptedLlm implements LlmEndpoint {
  calls: LlmGenerateRequest[] = [];
  constructor(private readonly script: (string | Error)[]) {}
  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    this.calls.push(req);
    const next = this.script[this.calls.length - 1];
    if (!next) throw new Error('unexpected_extra_call');
    if (next instanceof Error) throw next;
    return { text: next, finish_reason: 'stop', latency_ms: 1 };
  }
}

function run(llm: LlmEndpoint) {
  return synthesize(llm, {
    question: 'Which database do we use?',
    claims: [CLAIM],
    historyClaims: [],
    liveFacts: [],
    sources: SOURCES,
  });
}

describe('synthesis repair-retry-once', () => {
  it('fail-then-ok (invalid_json) answers with exactly 2 calls and a content-free repair prompt', async () => {
    const llm = new ScriptedLlm(['<<<LEAK_MARKER_XYZ not json>>>', GOOD]);
    const result = await run(llm);
    expect(llm.calls).toHaveLength(2);
    expect(result.fallback).toBe(false);
    expect(result.attempts).toBe(2);
    expect(result.usedSourceIds).toEqual([CLAIM.id]);
    // Same facts, plus ONLY the content-free category — never the raw output.
    expect(llm.calls[1]!.user.startsWith(llm.calls[0]!.user)).toBe(true);
    expect(llm.calls[1]!.user).toContain('reason: invalid_json');
    expect(llm.calls[1]!.user).not.toContain('LEAK_MARKER_XYZ');
    expect(llm.calls[1]!.system).not.toContain('LEAK_MARKER_XYZ');
  });

  it('fail-then-ok (schema) answers with exactly 2 calls and reason: schema', async () => {
    const badSchema = JSON.stringify({ answer: 'Selected: Postgres', used_source_ids: [CLAIM.id], limitations: 'oops-LEAK_SCHEMA' });
    const llm = new ScriptedLlm([badSchema, GOOD]);
    const result = await run(llm);
    expect(llm.calls).toHaveLength(2);
    expect(result.fallback).toBe(false);
    expect(result.attempts).toBe(2);
    expect(llm.calls[1]!.user).toContain('reason: schema');
    expect(llm.calls[1]!.user).not.toContain('oops-LEAK_SCHEMA');
  });

  it('fail-twice falls back deterministically with exactly 2 calls', async () => {
    const llm = new ScriptedLlm(['nope', '{"answer": 42}']);
    const result = await run(llm);
    expect(llm.calls).toHaveLength(2);
    expect(result.fallback).toBe(true);
    expect(result.attempts).toBe(2);
    expect(result.limitations).toEqual(['synthesis_fallback']);
    expect(result.answer).toContain('Postgres');
    expect(result.usedSourceIds).toEqual([CLAIM.id]);
  });

  it('typed unavailable (LlmUnavailableError) never retries: 1 call fallback', async () => {
    const llm = new ScriptedLlm([new LlmUnavailableError('timeout'), GOOD]);
    const result = await run(llm);
    expect(llm.calls).toHaveLength(1);
    expect(result.fallback).toBe(true);
    expect(result.attempts).toBe(1);
    expect(result.limitations).toEqual(['synthesis_fallback']);
  });

  it('semantic unknown cited id never retries: 1 call fallback', async () => {
    const bad = JSON.stringify({
      answer: 'Selected (decision): We use Postgres.',
      used_source_ids: ['bogus-id-123'],
      limitations: [],
    });
    const llm = new ScriptedLlm([bad, GOOD]);
    const result = await run(llm);
    expect(llm.calls).toHaveLength(1);
    expect(result.fallback).toBe(true);
    expect(result.attempts).toBe(1);
  });

  it('semantic kind-marker failure never retries: 1 call fallback', async () => {
    const bad = JSON.stringify({
      answer: 'Postgres is the database.',
      used_source_ids: [CLAIM.id],
      limitations: [],
    });
    const llm = new ScriptedLlm([bad, GOOD]);
    const result = await run(llm);
    expect(llm.calls).toHaveLength(1);
    expect(result.fallback).toBe(true);
    expect(result.attempts).toBe(1);
  });

  it('semantic no-sources-cited never retries: 1 call fallback', async () => {
    const bad = JSON.stringify({ answer: 'Selected (decision): Postgres.', used_source_ids: [], limitations: [] });
    const llm = new ScriptedLlm([bad, GOOD]);
    const result = await run(llm);
    expect(llm.calls).toHaveLength(1);
    expect(result.fallback).toBe(true);
    expect(result.attempts).toBe(1);
  });

  it('retry generate failure falls back with 2 calls total (no third attempt)', async () => {
    const llm = new ScriptedLlm(['not json', new LlmUnavailableError('unavailable'), GOOD]);
    const result = await run(llm);
    expect(llm.calls).toHaveLength(2);
    expect(result.fallback).toBe(true);
    expect(result.attempts).toBe(2);
  });

  it('first-attempt success makes exactly 1 call', async () => {
    const llm = new ScriptedLlm([GOOD]);
    const result = await run(llm);
    expect(llm.calls).toHaveLength(1);
    expect(result.fallback).toBe(false);
    expect(result.attempts).toBe(1);
  });
});
