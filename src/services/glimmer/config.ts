/**
 * Glimmer configuration loader (board contract #18, task 2).
 *
 * Pure: reads only the supplied environment object, writes nothing, and
 * contains no secrets — defaults point at the local 8104 endpoint only.
 * `GLIMMER_PROJECT_MEMORY=1` enables Glimmer mode; when off, callers must
 * leave legacy behaviour untouched (no dual-write).
 *
 * Env overrides (exactly these, plus the CLAUDE_MEM_DATA_DIR fallback for
 * the data dir named in #18):
 *   GLIMMER_PROJECT_MEMORY     flag ('1' or 'true', case-insensitive)
 *   GLIMMER_LLM_BASE_URL       default http://127.0.0.1:8104/v1
 *   GLIMMER_LLM_MODEL          default muse-glimmer-1.5-30b
 *   GLIMMER_DECISION_TYPE      default 'decisions' (Phase 2 Step A,
 *                              decision #4 / contract #5); 'generative'
 *                              maps to contract type 'generative-llm'
 *   GLIMMER_DECISION_BASE_URL  default http://127.0.0.1:4000/v1
 *   GLIMMER_DECISION_MODEL     default gemini-decision-1
 *   GLIMMER_DECISION_TIMEOUT_MS default 3000
 *   GLIMMER_DECISION_FUNCTION_THRESHOLD default 0.5
 *   GLIMMER_EMBEDDING_BASE_URL default http://127.0.0.1:4000/v1
 *   GLIMMER_EMBEDDING_MODEL    default gemini-embedding-2
 *   GLIMMER_EMBEDDING_TIMEOUT_MS default 10000
 *   GLIMMER_DATA_DIR           else CLAUDE_MEM_DATA_DIR/glimmer, else
 *                              ~/.claude-mem/glimmer (separate from the
 *                              legacy ~/.claude-mem database)
 *
 * Invalid decision env values (unknown type, NaN / out-of-range threshold,
 * non-positive / NaN timeout) FAIL FAST with a content-free
 * `GlimmerConfigError` code — never echoing the offending value, which
 * could itself be sensitive. This module stays pure: it imports no
 * endpoint/client module (the MCP bundle is Bun-free).
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { GlimmerConfig } from './contracts.js';

export type GlimmerEnv = Record<string, string | undefined>;

export const GLIMMER_DEFAULT_LLM_BASE_URL = 'http://127.0.0.1:8104/v1';
export const GLIMMER_DEFAULT_LLM_MODEL = 'muse-glimmer-1.5-30b';
export const GLIMMER_DEFAULT_LLM_TIMEOUT_MS = 60_000;
export const GLIMMER_DEFAULT_DECISION_BASE_URL = 'http://127.0.0.1:4000/v1';
export const GLIMMER_DEFAULT_DECISION_MODEL = 'gemini-decision-1';
export const GLIMMER_DEFAULT_DECISION_TIMEOUT_MS = 3_000;
export const GLIMMER_DEFAULT_DECISION_FUNCTION_THRESHOLD = 0.5;
export const GLIMMER_DEFAULT_EMBEDDING_BASE_URL = 'http://127.0.0.1:4000/v1';
export const GLIMMER_DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-2';
export const GLIMMER_DEFAULT_EMBEDDING_TIMEOUT_MS = 10_000;
export const GLIMMER_SQLITE_FILENAME = 'glimmer.db';

/** Content-free config failure: `code` only, never the env value. */
export class GlimmerConfigError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`glimmer_config: ${code}`);
    this.name = 'GlimmerConfigError';
    this.code = code;
  }
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

export function isGlimmerEnabled(env: GlimmerEnv = process.env): boolean {
  const flag = nonEmpty(env.GLIMMER_PROJECT_MEMORY)?.toLowerCase();
  return flag === '1' || flag === 'true';
}

function defaultDataDir(env: GlimmerEnv): string {
  const explicit = nonEmpty(env.GLIMMER_DATA_DIR);
  if (explicit) return explicit;
  const legacy = nonEmpty(env.CLAUDE_MEM_DATA_DIR);
  if (legacy) return join(legacy, 'glimmer');
  return join(homedir(), '.claude-mem', 'glimmer');
}

function parseDecisionType(env: GlimmerEnv): GlimmerConfig['decision']['type'] {
  const raw = nonEmpty(env.GLIMMER_DECISION_TYPE)?.toLowerCase();
  if (raw === undefined) return 'decisions';
  if (raw === 'decisions') return 'decisions';
  // Env spelling per contract #5; 'generative-llm' accepted as the
  // contract spelling of the same value.
  if (raw === 'generative' || raw === 'generative-llm') return 'generative-llm';
  throw new GlimmerConfigError('invalid_decision_type');
}

function parseDecisionTimeoutMs(env: GlimmerEnv): number {
  const raw = nonEmpty(env.GLIMMER_DECISION_TIMEOUT_MS);
  if (raw === undefined) return GLIMMER_DEFAULT_DECISION_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new GlimmerConfigError('invalid_decision_timeout');
  }
  return value;
}

function parseDecisionFunctionThreshold(env: GlimmerEnv): number {
  const raw = nonEmpty(env.GLIMMER_DECISION_FUNCTION_THRESHOLD);
  if (raw === undefined) return GLIMMER_DEFAULT_DECISION_FUNCTION_THRESHOLD;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new GlimmerConfigError('invalid_decision_function_threshold');
  }
  return value;
}

function parseEmbeddingTimeoutMs(env: GlimmerEnv): number {
  const raw = nonEmpty(env.GLIMMER_EMBEDDING_TIMEOUT_MS);
  if (raw === undefined) return GLIMMER_DEFAULT_EMBEDDING_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new GlimmerConfigError('invalid_embedding_timeout');
  }
  return value;
}

export function loadGlimmerConfig(env: GlimmerEnv = process.env): GlimmerConfig {
  const dataDir = defaultDataDir(env);

  return {
    enabled: isGlimmerEnabled(env),
    dataDir,
    sqlitePath: join(dataDir, GLIMMER_SQLITE_FILENAME),
    embeddings: {
      baseUrl: stripTrailingSlashes(
        nonEmpty(env.GLIMMER_EMBEDDING_BASE_URL) ?? GLIMMER_DEFAULT_EMBEDDING_BASE_URL,
      ),
      model: nonEmpty(env.GLIMMER_EMBEDDING_MODEL) ?? GLIMMER_DEFAULT_EMBEDDING_MODEL,
      timeoutMs: parseEmbeddingTimeoutMs(env),
    },
    llm: {
      baseUrl: stripTrailingSlashes(
        nonEmpty(env.GLIMMER_LLM_BASE_URL) ?? GLIMMER_DEFAULT_LLM_BASE_URL,
      ),
      model: nonEmpty(env.GLIMMER_LLM_MODEL) ?? GLIMMER_DEFAULT_LLM_MODEL,
      timeoutMs: GLIMMER_DEFAULT_LLM_TIMEOUT_MS,
    },
    decision: {
      type: parseDecisionType(env),
      baseUrl: stripTrailingSlashes(
        nonEmpty(env.GLIMMER_DECISION_BASE_URL) ?? GLIMMER_DEFAULT_DECISION_BASE_URL,
      ),
      model: nonEmpty(env.GLIMMER_DECISION_MODEL) ?? GLIMMER_DEFAULT_DECISION_MODEL,
      timeoutMs: parseDecisionTimeoutMs(env),
      functionThreshold: parseDecisionFunctionThreshold(env),
    },
    capture: {
      idleFlushMs: 30_000,
      hardLifetimeMs: 900_000,
      maxTaskTokens: 8_192,
    },
    ask: {
      maxRounds: 4,
      maxToolCalls: 12,
      maxGraphHops: 2,
    },
  };
}
