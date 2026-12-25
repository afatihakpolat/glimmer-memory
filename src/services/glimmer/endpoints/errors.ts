/**
 * Typed, content-free endpoint errors.
 *
 * Messages carry a machine-readable `code` only — never prompts, model
 * content, response bodies, or secrets. Callers degrade typedly
 * (unavailable / partial) and never fall back to an external provider.
 */

export class GlimmerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

/** The local LLM endpoint is unavailable, timed out, or returned no usable content. */
export class LlmUnavailableError extends GlimmerError {
  constructor(code: string) {
    super(code, `llm_unavailable: ${code}`);
  }
}

/** A decision endpoint failed, or its output failed strict validation. */
export class DecisionError extends GlimmerError {
  constructor(code: string) {
    super(code, `decision_error: ${code}`);
  }
}

export class InvalidDecisionError extends DecisionError {
  constructor(code: string) {
    super(code);
  }
}

/** DecisionsDecisionEndpoint was used without a configured baseUrl. */
export class DecisionNotConfiguredError extends DecisionError {
  constructor() {
    super('not_configured');
  }
}

/** No embeddings endpoint exists (Phase 1: 8104 returns 404 for /v1/embeddings). */
export class EmbeddingsUnavailableError extends GlimmerError {
  constructor(code = 'unavailable') {
    super(code, `embeddings_unavailable: ${code}`);
  }
}
