/**
 * OpenAI-compatible LLM client for the local 8104 endpoint.
 *
 * Phase 0 report section 4 is binding:
 * - POST {baseUrl}/chat/completions only. NEVER send `response_format`:
 *   the endpoint answers HTTP 400 "unsupported generation option" for both
 *   `json_object` and `json_schema`. Parse/validate JSON from `content`.
 * - Reasoning models return `content: null` when reasoning consumes the
 *   whole `max_tokens` budget (observed at 16/64/256, non-null at 512).
 *   Requests below the role floor are raised to it (see
 *   DEFAULT_MIN_MAX_TOKENS_BY_ROLE / GlimmerConfig.llm.minMaxTokensByRole).
 * - Never parse `reasoning_content` as an answer; `content: null` is a
 *   typed LlmUnavailableError, not a retry against another provider.
 * - No external fallback ever. No logging of prompts or content; errors
 *   carry codes only.
 */
import {
  DEFAULT_MIN_MAX_TOKENS_BY_ROLE,
  type LlmEndpoint,
  type LlmGenerateRequest,
  type LlmGenerateResult,
  type LlmRole,
} from '../contracts.js';
import { LlmUnavailableError } from './errors.js';

export interface OpenAiCompatibleLlmEndpointOptions {
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  /** Overrides per role; merged over DEFAULT_MIN_MAX_TOKENS_BY_ROLE. */
  minMaxTokensByRole?: Partial<Record<LlmRole, number>>;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 60_000;

interface ChatCompletionChoice {
  message?: { content?: unknown };
  finish_reason?: unknown;
}

export class OpenAiCompatibleLlmEndpoint implements LlmEndpoint {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly minMaxTokensByRole: Record<LlmRole, number>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleLlmEndpointOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.minMaxTokensByRole = {
      ...DEFAULT_MIN_MAX_TOKENS_BY_ROLE,
      ...(options.minMaxTokensByRole ?? {}),
    };
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** The floor applied for `role`; exposed so callers/tests can assert it. */
  minMaxTokensFor(role: LlmRole): number {
    return this.minMaxTokensByRole[role];
  }

  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const startedAt = Date.now();
    const maxTokens = Math.max(req.maxTokens, this.minMaxTokensByRole[req.role]);

    const body: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
      max_tokens: maxTokens,
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    // Deliberately no `response_format` (see header) and no other
    // generation options the 8104 endpoint rejects.

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      // Network failure or AbortController timeout — indistinguishable
      // safely, and both are content-free. Report timeout when aborted.
      throw new LlmUnavailableError(
        controller.signal.aborted ? 'timeout' : 'unavailable',
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      // Body is intentionally not read: it may echo request data.
      throw new LlmUnavailableError(`http_${response.status}`);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new LlmUnavailableError('invalid_response');
    }

    const choice = (
      payload as { choices?: ChatCompletionChoice[] } | null
    )?.choices?.[0];
    if (!choice) throw new LlmUnavailableError('null_content');
    const content = choice.message?.content;
    if (typeof content !== 'string' || content.length === 0) {
      // Covers `content: null` from reasoning-token exhaustion (Phase 0
      // section 4) and any missing/empty message.
      throw new LlmUnavailableError('null_content');
    }

    return {
      text: content,
      finish_reason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
      usage: (payload as { usage?: unknown })?.usage,
      model: this.model,
      latency_ms: Date.now() - startedAt,
    };
  }
}
