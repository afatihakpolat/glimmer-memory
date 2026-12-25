/**
 * Decision endpoints (board contract #18, Scope v2 amendment 1).
 *
 * GenerativeDecisionEndpoint is the Phase 1 teacher mode: it implements
 * DecisionEndpoint over the local LLM endpoint, instructing "JSON only"
 * in plain text and validating the parsed result strictly at runtime.
 * The 8104 endpoint 400s on `response_format` (Phase 0 section 4), so
 * there is no server-side structured-output guarantee — invalid output
 * is a typed InvalidDecisionError, never a silent fallback.
 *
 * The System-1 endpoint is `DecisionsDecisionEndpoint` in
 * `./decisions.js` (Phase 2 Step A, board decision #4 / contract #5).
 * The provisional `HttpDecisionEndpoint` stub is retired: its
 * full-URL `POST {operation, input}` shape was never a protocol
 * guarantee. The decisions client posts `{model, input, questions}`
 * to `{baseUrl}/decisions` instead.
 */
import {
  DECISION_ACTIONS,
  INFO_FUNCTIONS,
  RELATION_KINDS,
  ROUTE_KINDS,
  type ClassifyRelationInput,
  type ClassifyRelationResult,
  type DecisionEndpoint,
  type DecisionRequest,
  type DecisionResult,
  type LlmEndpoint,
  type RouteQuestionInput,
  type RouteQuestionResult,
} from '../contracts.js';
import { InvalidDecisionError } from './errors.js';

// ---------------------------------------------------------------------------
// Strict JSON extraction + runtime validation (shared by both endpoints)
// ---------------------------------------------------------------------------

/** Extract the first `{ … }` object from model text (fences/prose tolerated). */
export function extractJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new InvalidDecisionError('invalid_json');
  }
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown;
  } catch {
    throw new InvalidDecisionError('invalid_json');
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new InvalidDecisionError('unexpected_field');
  }
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new InvalidDecisionError(`invalid_${key}`);
  }
  return value;
}

function requireFiniteNumber(obj: Record<string, unknown>, key: string): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new InvalidDecisionError(`invalid_${key}`);
  }
  return value;
}

export interface DecisionMeta {
  model: string;
  schema_revision: number;
  latency_ms: number;
}

export function parseDecisionResult(text: string, meta: DecisionMeta): DecisionResult {
  const parsed = extractJsonObject(text);
  if (!isPlainObject(parsed)) throw new InvalidDecisionError('invalid_shape');
  rejectUnknownKeys(parsed, ['action', 'functions', 'scores']);

  if (
    typeof parsed.action !== 'string' ||
    !(DECISION_ACTIONS as readonly string[]).includes(parsed.action)
  ) {
    throw new InvalidDecisionError('invalid_action');
  }
  if (
    !Array.isArray(parsed.functions) ||
    !parsed.functions.every(
      (f) => typeof f === 'string' && (INFO_FUNCTIONS as readonly string[]).includes(f),
    )
  ) {
    throw new InvalidDecisionError('invalid_functions');
  }
  if (
    !isPlainObject(parsed.scores) ||
    !Object.entries(parsed.scores).every(
      ([key, value]) =>
        (INFO_FUNCTIONS as readonly string[]).includes(key) &&
        typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1,
    )
  ) {
    throw new InvalidDecisionError('invalid_scores');
  }

  return {
    action: parsed.action as DecisionResult['action'],
    functions: parsed.functions as DecisionResult['functions'],
    scores: parsed.scores as Record<string, number>,
    model: meta.model,
    schema_revision: meta.schema_revision,
    latency_ms: meta.latency_ms,
  };
}

export function parseClassifyRelationResult(
  text: string,
  meta: DecisionMeta,
): ClassifyRelationResult {
  const parsed = extractJsonObject(text);
  if (!isPlainObject(parsed)) throw new InvalidDecisionError('invalid_shape');
  rejectUnknownKeys(parsed, ['relation', 'confidence', 'rationale']);

  if (
    typeof parsed.relation !== 'string' ||
    !( [...RELATION_KINDS, 'NONE'] as readonly string[]).includes(parsed.relation)
  ) {
    throw new InvalidDecisionError('invalid_relation');
  }
  const confidence = requireFiniteNumber(parsed, 'confidence');
  if (confidence < 0 || confidence > 1) throw new InvalidDecisionError('invalid_confidence');
  if (parsed.rationale !== undefined && typeof parsed.rationale !== 'string') {
    throw new InvalidDecisionError('invalid_rationale');
  }

  return {
    relation: parsed.relation as ClassifyRelationResult['relation'],
    confidence,
    ...(typeof parsed.rationale === 'string' ? { rationale: parsed.rationale } : {}),
    model: meta.model,
    schema_revision: meta.schema_revision,
    latency_ms: meta.latency_ms,
  };
}

export function parseRouteQuestionResult(
  text: string,
  meta: DecisionMeta,
): RouteQuestionResult {
  const parsed = extractJsonObject(text);
  if (!isPlainObject(parsed)) throw new InvalidDecisionError('invalid_shape');
  rejectUnknownKeys(parsed, ['route', 'confidence']);

  if (
    typeof parsed.route !== 'string' ||
    !(ROUTE_KINDS as readonly string[]).includes(parsed.route)
  ) {
    throw new InvalidDecisionError('invalid_route');
  }
  const confidence = requireFiniteNumber(parsed, 'confidence');
  if (confidence < 0 || confidence > 1) throw new InvalidDecisionError('invalid_confidence');

  return {
    route: parsed.route as RouteQuestionResult['route'],
    confidence,
    model: meta.model,
    schema_revision: meta.schema_revision,
    latency_ms: meta.latency_ms,
  };
}

// ---------------------------------------------------------------------------
// Generative adapter (teacher mode)
// ---------------------------------------------------------------------------

export interface GenerativeDecisionEndpointOptions {
  llm: LlmEndpoint;
  /** Used when the LLM result carries no model; see contracts LlmGenerateResult. */
  model?: string;
  schema_revision?: number;
  /** Decision calls use the `decider` role floor; this is the floor value. */
  minMaxTokens?: number;
}

const DECISION_SYSTEM = [
  'You are a decision head for a project-memory brain.',
  'Reply with JSON only — no prose, no markdown fences, no explanation.',
  'Schema: {"action": "IGNORE"|"ACCUMULATE"|"PROCESS"|"INVESTIGATE",',
  '"functions": ["decision"|"requirement"|"constraint"|"preference"|"implementation"',
  '|"discovery"|"correction"|"failure"|"resolution"|"experiment"|"procedure"',
  '|"question"|"proposal"], "scores": {"<function>": <number 0..1>}}.',
  'Functions is a list (possibly empty); scores keys must be function names.',
].join('\n');

const RELATION_SYSTEM = [
  'You classify the relation between two candidate memory claims.',
  'Reply with JSON only — no prose, no markdown fences.',
  'Schema: {"relation": "SUPERSEDES"|"CONTRADICTS"|"SUPPORTS"|"DEPENDS_ON"',
  '|"DERIVED_FROM"|"MOTIVATED_BY"|"IMPLEMENTS"|"RESOLVES"|"BLOCKS"|"CAUSED_BY"',
  '|"PART_OF"|"ALTERNATIVE_TO"|"NONE", "confidence": <number 0..1>,',
  '"rationale": "<one short sentence, optional>"}.',
].join('\n');

const ROUTE_SYSTEM = [
  'You route a project-memory question.',
  'Reply with JSON only — no prose, no markdown fences.',
  'Schema: {"route": "current"|"history"|"investigate", "confidence": <number 0..1>}.',
  'Use "current" for what is true now, "history" for why/what-changed,',
  '"investigate" when the graph alone is likely insufficient.',
].join('\n');

export class GenerativeDecisionEndpoint implements DecisionEndpoint {
  private readonly llm: LlmEndpoint;
  private readonly fallbackModel: string;
  private readonly schemaRevision: number;
  private readonly minMaxTokens: number;

  constructor(options: GenerativeDecisionEndpointOptions) {
    this.llm = options.llm;
    this.fallbackModel = options.model ?? 'generative-llm';
    this.schemaRevision = options.schema_revision ?? 1;
    this.minMaxTokens = options.minMaxTokens ?? 512;
  }

  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> {
    const result = await this.llm.generate({
      role: 'decider',
      system: DECISION_SYSTEM,
      user: JSON.stringify({
        actor: req.event.actor,
        kind: req.event.kind,
        agent: req.event.agent,
        content: req.event.content,
        tool: req.event.tool ?? null,
        ...(req.task_context_hint ? { task_context_hint: req.task_context_hint } : {}),
      }),
      maxTokens: this.minMaxTokens,
    });
    // LlmUnavailableError (null content / HTTP / timeout) propagates typed.
    return parseDecisionResult(result.text, {
      model: result.model ?? this.fallbackModel,
      schema_revision: this.schemaRevision,
      latency_ms: result.latency_ms,
    });
  }

  async classifyRelation(input: ClassifyRelationInput): Promise<ClassifyRelationResult> {
    const result = await this.llm.generate({
      role: 'decider',
      system: RELATION_SYSTEM,
      user: JSON.stringify({
        source_claim_id: input.source_claim_id,
        candidate_claim_id: input.candidate_claim_id,
        source_statement: input.source_statement ?? null,
        candidate_statement: input.candidate_statement ?? null,
        ...(input.context_hint ? { context_hint: input.context_hint } : {}),
      }),
      maxTokens: this.minMaxTokens,
    });
    return parseClassifyRelationResult(result.text, {
      model: result.model ?? this.fallbackModel,
      schema_revision: this.schemaRevision,
      latency_ms: result.latency_ms,
    });
  }

  async routeQuestion(input: RouteQuestionInput): Promise<RouteQuestionResult> {
    const result = await this.llm.generate({
      role: 'decider',
      system: ROUTE_SYSTEM,
      user: JSON.stringify({
        question: input.question,
        mode: input.mode ?? 'auto',
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.context_hint ? { context_hint: input.context_hint } : {}),
      }),
      maxTokens: this.minMaxTokens,
    });
    return parseRouteQuestionResult(result.text, {
      model: result.model ?? this.fallbackModel,
      schema_revision: this.schemaRevision,
      latency_ms: result.latency_ms,
    });
  }
}
