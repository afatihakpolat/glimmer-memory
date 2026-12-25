/**
 * OpenAI-compatible LLM client for the local 8104 endpoint.
 *
 * Phase 0 report section 4 is binding:
 * - POST {baseUrl}/chat/completions only. NEVER send `response_format`:
 *   the endpoint answers HTTP 400 "unsupported generation option" for both
 *   `json_object` and `json_schema`. Parse/validate JSON from `content`.
 * - No generation limits (Scope v2 amendment 8): `maxTokens` is
 *   optional and `max_tokens` is OMITTED from the request when it is
 *   unset, so generation runs to the model's own stopping/context
 *   bounds. An explicitly supplied `maxTokens` is sent verbatim — no
 *   role floor raises it. (Phase 0 observed `content: null` when
 *   reasoning consumed a small `max_tokens` budget; removing the
 *   budget removes that failure mode.)
 * - Never parse `reasoning_content` as an answer; `content: null` is a
 *   typed LlmUnavailableError (now only from context exhaustion), not a
 *   retry against another provider.
 * - The client timeout is retained; no external fallback ever. No
 *   logging of prompts or content; errors carry codes only.
 */
import type {
  LlmEndpoint,
  LlmGenerateRequest,
  LlmGenerateResult,
} from '../contracts.js';
import { LlmUnavailableError } from './errors.js';

export interface OpenAiCompatibleLlmEndpointOptions {
  baseUrl: string;
  model: string;
  timeoutMs?: number;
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
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleLlmEndpointOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const startedAt = Date.now();

    const body: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
    };
    // Amendment 8: omit `max_tokens` entirely when unset; send an
    // explicitly supplied value verbatim (no floor, no cap).
    if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;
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
      // Covers `content: null` — with no generation budget sent, only
      // from context exhaustion (amendment 8) — and any missing/empty
      // message.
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
