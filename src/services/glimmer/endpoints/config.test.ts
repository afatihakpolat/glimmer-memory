import { describe, expect, it } from 'bun:test';
import { GlimmerConfigError, loadGlimmerConfig, isGlimmerEnabled } from '../config.js';
import { join } from 'node:path';

describe('loadGlimmerConfig', () => {
  it('produces the #18 defaults with no env', () => {
    const config = loadGlimmerConfig({ GLIMMER_DATA_DIR: '/tmp/glimmer-test' });
    expect(config.enabled).toBe(false);
    expect(config.dataDir).toBe('/tmp/glimmer-test');
    expect(config.sqlitePath).toBe(join('/tmp/glimmer-test', 'glimmer.db'));
    expect(config.llm.baseUrl).toBe('http://127.0.0.1:8104/v1');
    expect(config.llm.model).toBe('muse-glimmer-1.5-30b');
    expect(config.llm.timeoutMs).toBe(60_000);
    expect(config.llm.minMaxTokensByRole).toEqual({
      decider: 512, observer: 1024, writer: 1024, verifier: 1024, researcher: 1024,
    });
    // Phase 2 Step A (decision #4 / contract #5): decisions-primary
    // defaults — :4000/v1, gemini-decision-1, 3000ms, threshold 0.5.
    expect(config.decision).toEqual({
      type: 'decisions',
      baseUrl: 'http://127.0.0.1:4000/v1',
      model: 'gemini-decision-1',
      timeoutMs: 3_000,
      functionThreshold: 0.5,
    });
    expect(config.capture).toEqual({ idleFlushMs: 30_000, hardLifetimeMs: 900_000, maxTaskTokens: 8_192 });
    expect(config.ask).toEqual({ maxRounds: 4, maxToolCalls: 12, maxGraphHops: 2 });
  });

  it('applies the env overrides plus the enable flag', () => {
    const config = loadGlimmerConfig({
      GLIMMER_PROJECT_MEMORY: '1',
      GLIMMER_LLM_BASE_URL: 'http://127.0.0.1:8104/v1/',
      GLIMMER_LLM_MODEL: 'custom-model',
      GLIMMER_DECISION_TYPE: 'generative',
      GLIMMER_DECISION_BASE_URL: 'http://127.0.0.1:4000/v1/',
      GLIMMER_DECISION_MODEL: 'custom-decision-model',
      GLIMMER_DECISION_TIMEOUT_MS: '1500',
      GLIMMER_DECISION_FUNCTION_THRESHOLD: '0.25',
      GLIMMER_DATA_DIR: '/data/glimmer',
    });
    expect(config.enabled).toBe(true);
    expect(config.llm.baseUrl).toBe('http://127.0.0.1:8104/v1');
    expect(config.llm.model).toBe('custom-model');
    // Env 'generative' maps to the contract type 'generative-llm'.
    expect(config.decision).toEqual({
      type: 'generative-llm',
      baseUrl: 'http://127.0.0.1:4000/v1',
      model: 'custom-decision-model',
      timeoutMs: 1_500,
      functionThreshold: 0.25,
    });
    expect(config.dataDir).toBe('/data/glimmer');
  });

  it('accepts GLIMMER_DECISION_TYPE=decisions explicitly', () => {
    const config = loadGlimmerConfig({ GLIMMER_DECISION_TYPE: 'decisions' });
    expect(config.decision.type).toBe('decisions');
  });

  it('fails fast on invalid decision env values with content-free codes', () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ GLIMMER_DECISION_TYPE: 'SECRET-TYPE-CANARY' }, 'invalid_decision_type'],
      [{ GLIMMER_DECISION_FUNCTION_THRESHOLD: 'SECRET-THRESHOLD-CANARY' }, 'invalid_decision_function_threshold'],
      [{ GLIMMER_DECISION_FUNCTION_THRESHOLD: '1.5' }, 'invalid_decision_function_threshold'],
      [{ GLIMMER_DECISION_FUNCTION_THRESHOLD: '-0.1' }, 'invalid_decision_function_threshold'],
      [{ GLIMMER_DECISION_TIMEOUT_MS: '0' }, 'invalid_decision_timeout'],
      [{ GLIMMER_DECISION_TIMEOUT_MS: '-5' }, 'invalid_decision_timeout'],
      [{ GLIMMER_DECISION_TIMEOUT_MS: 'not-a-number' }, 'invalid_decision_timeout'],
    ];
    for (const [env, code] of cases) {
      try {
        loadGlimmerConfig(env);
        throw new Error('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(GlimmerConfigError);
        expect((err as GlimmerConfigError).code).toBe(code);
        // The offending env value is never echoed into the error.
        expect((err as Error).message).not.toContain('SECRET');
        expect((err as Error).message).not.toContain('not-a-number');
      }
    }
  });

  it('accepts threshold boundaries 0 and 1', () => {
    expect(loadGlimmerConfig({ GLIMMER_DECISION_FUNCTION_THRESHOLD: '0' }).decision.functionThreshold).toBe(0);
    expect(loadGlimmerConfig({ GLIMMER_DECISION_FUNCTION_THRESHOLD: '1' }).decision.functionThreshold).toBe(1);
  });

  it('falls back to CLAUDE_MEM_DATA_DIR/glimmer and only treats 1/true as enabled', () => {
    const config = loadGlimmerConfig({ CLAUDE_MEM_DATA_DIR: '/legacy-home', GLIMMER_PROJECT_MEMORY: '0' });
    expect(config.dataDir).toBe(join('/legacy-home', 'glimmer'));
    expect(config.enabled).toBe(false);
    expect(isGlimmerEnabled({ GLIMMER_PROJECT_MEMORY: 'true' })).toBe(true);
    expect(isGlimmerEnabled({ GLIMMER_PROJECT_MEMORY: 'yes' })).toBe(false);
    expect(isGlimmerEnabled({})).toBe(false);
  });

  it('does not mutate the shared token-floor defaults between loads', () => {
    const first = loadGlimmerConfig({ GLIMMER_DATA_DIR: '/a' });
    first.llm.minMaxTokensByRole.decider = 1;
    const second = loadGlimmerConfig({ GLIMMER_DATA_DIR: '/b' });
    expect(second.llm.minMaxTokensByRole.decider).toBe(512);
  });
});
