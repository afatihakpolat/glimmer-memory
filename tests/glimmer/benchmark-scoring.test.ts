/**
 * Ask-scorer unit tests (unit 22, verifier finding R1.1). Pure canned
 * rows, no network. Pins the §1 rubric: superseded-claim exclusion
 * applies to every non-history question (mode undefined/auto and
 * 'current'), exempt only for mode 'history'.
 */
import { describe, expect, it } from 'bun:test';
import { scoreAskAnswer, SUPERSEDED_KEYS } from '../../src/services/glimmer/benchmark/runner-ask.js';
import type { AskQuestion } from '../../src/services/glimmer/benchmark/fixtures-ask.js';
import type { AskSource } from '../../src/services/glimmer/contracts.js';

const SUPERSEDED = new Set(['old-postgres', 'old-xml']);
const source = (id: string, kind = 'claim'): AskSource => ({ id, kind, locator: `memory:${id}@v1`, scope: { kind: 'project', project_id: 'p', key: null } });

function q(overrides: Partial<AskQuestion> = {}): AskQuestion {
  return { id: 't', category: 'current', question: 'q?', expectedKeys: [], ...overrides };
}

describe('scoreAskAnswer superseded exclusion (R1.1)', () => {
  it('auto (mode undefined) citing a superseded claim is incorrect, even with expected id cited', () => {
    const r = scoreAskAnswer(q({ expectedKeys: ['db_sqlite'] }), 'answered', [source('db_sqlite'), source('old-postgres')], ['db_sqlite'], SUPERSEDED);
    expect(r.correct).toBe(false);
  });
  it('mode current citing a superseded claim is incorrect', () => {
    const r = scoreAskAnswer(q({ mode: 'current', expectedKeys: ['api_json'] }), 'answered', [source('api_json'), source('old-xml')], ['api_json'], SUPERSEDED);
    expect(r.correct).toBe(false);
  });
  it('history citing superseded claims is correct when expected ids are cited', () => {
    const r = scoreAskAnswer(q({ mode: 'history', category: 'history', expectedKeys: ['db_sqlite', 'db_postgres_old'] }), 'answered', [source('db_sqlite'), source('old-postgres')], ['db_sqlite', 'old-postgres'], SUPERSEDED);
    expect(r.correct).toBe(true);
  });
  it('auto citing only expected (non-superseded) claims is correct', () => {
    const r = scoreAskAnswer(q({ expectedKeys: ['cache_redis'] }), 'answered', [source('cache_redis')], ['cache_redis'], SUPERSEDED);
    expect(r.correct).toBe(true);
    expect(r.citationPrecision).toBe(1);
  });
  it('missing expected id is incorrect regardless of superseded status', () => {
    const r = scoreAskAnswer(q({ expectedKeys: ['cache_redis'] }), 'answered', [source('other')], ['cache_redis'], SUPERSEDED);
    expect(r.correct).toBe(false);
  });
  it('unknown questions pass only on status unknown with no sources', () => {
    expect(scoreAskAnswer(q({ category: 'unknown', expectUnknown: true }), 'unknown', [], [], SUPERSEDED).correct).toBe(true);
    expect(scoreAskAnswer(q({ category: 'unknown', expectUnknown: true }), 'answered', [source('x')], [], SUPERSEDED).correct).toBe(false);
    expect(scoreAskAnswer(q({ category: 'unknown', expectUnknown: true }), 'unknown', [source('x')], [], SUPERSEDED).correct).toBe(false);
  });
  it('live_file sources do not count as claim citations for precision', () => {
    const r = scoreAskAnswer(q({ expectedKeys: ['db_sqlite'] }), 'answered', [source('db_sqlite'), source('live1', 'live_file')], ['db_sqlite'], SUPERSEDED);
    expect(r.correct).toBe(true);
    expect(r.citationPrecision).toBe(1);
  });
  it('SUPERSEDED_KEYS matches the seeded superseded claims', () => {
    expect([...SUPERSEDED_KEYS]).toEqual(['db_postgres_old', 'api_xml_old']);
  });
});
