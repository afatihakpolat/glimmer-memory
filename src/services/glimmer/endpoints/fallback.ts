/**
 * FallbackDecisionEndpoint — decisions primary, generative fallback
 * (Phase 2 Step A, board decision #4 / contract #5, task 9).
 *
 * Routing rule, for every `DecisionEndpoint` method:
 *   1. Try `primary` (the System-1 `DecisionsDecisionEndpoint`).
 *   2. Fall back to `fallback` (the generative teacher-mode adapter
 *      over the local LLM endpoint) ONLY when the primary throws a
 *      typed `DecisionError`-family error: `DecisionError` itself,
 *      including its subclasses `InvalidDecisionError` and
 *      `DecisionNotConfiguredError`, and therefore including the
 *      timeout code (`DecisionError('timeout')`), `unavailable`,
 *      and `http_<status>` codes. `instanceof DecisionError` is
 *      exactly that family — `DecisionNotConfiguredError` and
 *      `InvalidDecisionError` both extend `DecisionError` (see
 *      `./errors.js`).
 *   3. NEVER catch untyped / non-decision throws: a plain `Error`,
 *      a `GlimmerError` outside the decision family (e.g.
 *      `LlmUnavailableError`), or any other non-`DecisionError`
 *      propagates unchanged and the fallback is not called. An
 *      ambiguous or buggy primary failure must not gain a fresh
 *      send budget by silently changing path.
 *
 * The primary is called at most once and the fallback at most once
 * per request. If the fallback throws, its error propagates as-is
 * (the primary error is superseded by the fallback attempt).
 *
 * Counters are a codes-only snapshot via `getCounters()`:
 *   `{ primary_ok, primary_typed_fail_by_code, fallback_ok, fallback_fail }`.
 * No event content, prompts, answers, or response bodies are logged
 * or recorded — only the machine-readable error code of a typed
 * primary failure. State is plain in-memory numbers mutated
 * synchronously between awaits, which is sufficient for
 * single-threaded JS.
 */
import type {
  ClassifyRelationInput,
  ClassifyRelationResult,
  DecisionEndpoint,
  DecisionRequest,
  DecisionResult,
  RouteQuestionInput,
  RouteQuestionResult,
} from '../contracts.js';
import { DecisionError } from './errors.js';

export interface FallbackDecisionEndpointOptions {
  /** Primary decision head, tried first (decisions endpoint). */
  primary: DecisionEndpoint;
  /** Generative decision head, used only on typed primary failure. */
  fallback: DecisionEndpoint;
}

/** Codes-only outcome snapshot; see header for semantics. */
export interface FallbackDecisionCounters {
  primary_ok: number;
  /** Typed primary failures, keyed by the `DecisionError` code. */
  primary_typed_fail_by_code: Record<string, number>;
  fallback_ok: number;
  fallback_fail: number;
}

export class FallbackDecisionEndpoint implements DecisionEndpoint {
  private readonly primary: DecisionEndpoint;
  private readonly fallback: DecisionEndpoint;
  private primaryOk = 0;
  private readonly primaryTypedFailByCode: Record<string, number> = {};
  private fallbackOk = 0;
  private fallbackFail = 0;

  constructor(options: FallbackDecisionEndpointOptions) {
    this.primary = options.primary;
    this.fallback = options.fallback;
  }

  /** Snapshot of outcome counters (a copy; mutating it is safe). */
  getCounters(): FallbackDecisionCounters {
    return {
      primary_ok: this.primaryOk,
      primary_typed_fail_by_code: { ...this.primaryTypedFailByCode },
      fallback_ok: this.fallbackOk,
      fallback_fail: this.fallbackFail,
    };
  }

  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> {
    return this.withFallback(
      () => this.primary.classifyEvent(req),
      () => this.fallback.classifyEvent(req),
    );
  }

  async classifyRelation(input: ClassifyRelationInput): Promise<ClassifyRelationResult> {
    return this.withFallback(
      () => this.primary.classifyRelation(input),
      () => this.fallback.classifyRelation(input),
    );
  }

  async routeQuestion(input: RouteQuestionInput): Promise<RouteQuestionResult> {
    return this.withFallback(
      () => this.primary.routeQuestion(input),
      () => this.fallback.routeQuestion(input),
    );
  }

  private async withFallback<T>(
    primaryCall: () => Promise<T>,
    fallbackCall: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await primaryCall();
      this.primaryOk += 1;
      return result;
    } catch (error) {
      // Typed decision-family failures only. Everything else —
      // untyped throws, LlmUnavailableError and other GlimmerError
      // subclasses outside DecisionError — propagates untouched
      // and never reaches the fallback.
      if (!(error instanceof DecisionError)) throw error;
      this.primaryTypedFailByCode[error.code] =
        (this.primaryTypedFailByCode[error.code] ?? 0) + 1;
      try {
        const result = await fallbackCall();
        this.fallbackOk += 1;
        return result;
      } catch (fallbackError) {
        this.fallbackFail += 1;
        throw fallbackError;
      }
    }
  }
}
