/**
 * Decisions endpoint client — the Phase 2 Step A System-1 decision head.
 *
 * Wire (probed live 25 Dec 2026 against http://127.0.0.1:4000,
 * model `gemini-decision-2` — switched from decision-1 after a latency
 * probe: median 155ms vs 254ms, same choices — mode `decisions`):
 *   POST {baseUrl}/decisions
 *     { model, input: string,
 *       questions: [{ type: 'choice', name, instructions,
 *                     choices: [{ value }] },
 *                    { type: 'predicate', name, instructions }] }
 *   -> { model, answers: [{ type: 'choice', name, choice,
 *                             probabilities: [{ value, probability }],
 *                             confidence },
 *                           { type: 'predicate', name, probability },
 *                           { type: 'refusal', ... } | ...],
 *         usage: { input_tokens, output_tokens: 0, ... } }
 *
 * Binding rules (board decision #4 / contract #5):
 * - NEVER call the chat-completions path and NEVER send `response_format`:
 *   this endpoint is a decisions-only head (chat 404s by design).
 * - HTTP error bodies ECHO request excerpts (input snippets / model
 *   names), so a non-2xx response is mapped to a content-free
 *   `DecisionError('http_<status>')` WITHOUT reading its body into
 *   errors or logs — the same rule as `llm.ts`.
 * - Abort via `AbortController` -> `DecisionError('timeout')`; any
 *   other fetch rejection -> `DecisionError('unavailable')`.
 * - Answers are validated strictly before mapping: exact answer
 *   name-set/length, choice membership, finite 0..1 probabilities,
 *   no duplicate names or probability values, refusals rejected.
 *   Failures are typed `InvalidDecisionError` carrying a code only —
 *   never event content, answers, or response bodies.
 * - `classifyEvent` makes ONE call with 15 questions in frozen order:
 *   1 choice (`action`) + 13 predicates (one per `InfoFunction`, in
 *   `INFO_FUNCTIONS` order) + 1 `explicit_correction` predicate.
 *   Predicate probabilities become `scores` (13 keys only);
 *   `explicit_correction` is EXCLUDED from `scores` and from the
 *   action — the BrainLoop's deterministic actor-gated correction
 *   override remains the sole upgrade path. Its raw probability is
 *   available to the shadow harness via `requestDecisions`.
 * - `classifyRelation` / `routeQuestion` use CONTRACT vocab on the
 *   wire (decision #4 deviation from the brief letter): choice over
 *   `RELATION_KINDS + NONE` and over `ROUTE_KINDS` respectively.
 * - Instruction strings are wording-sensitive (probe: the same
 *   correction scored 0.52 vs 0.86 under different wording), so they
 *   are frozen in the single table below. The shadow report must
 *   quote `DECISIONS_INSTRUCTION_TABLE_VERSION`.
 */
import {
  DECISION_ACTIONS,
  INFO_FUNCTIONS,
  RELATION_KINDS,
  ROUTE_KINDS,
  type ClassifyRelationInput,
  type ClassifyRelationResult,
  type ClassifiedRelation,
  type DecisionAction,
  type DecisionEndpoint,
  type DecisionRequest,
  type DecisionResult,
  type InfoFunction,
  type RouteQuestionInput,
  type RouteQuestionResult,
} from '../contracts.js';
import {
  DecisionError,
  DecisionNotConfiguredError,
  InvalidDecisionError,
} from './errors.js';

// ---------------------------------------------------------------------------
// Wire types
// ---------------------------------------------------------------------------

/** Hard cap from the decisions API (`questions[1..128]`). */
export const MAX_DECISIONS_QUESTIONS = 128 as const;

export type DecisionsChoiceQuestion = {
  type: 'choice';
  name: string;
  instructions: string;
  choices: Array<{ value: string }>;
};

export type DecisionsPredicateQuestion = {
  type: 'predicate';
  name: string;
  instructions: string;
};

export type DecisionsQuestion = DecisionsChoiceQuestion | DecisionsPredicateQuestion;

export interface DecisionsRequest {
  model: string;
  input: string;
  questions: DecisionsQuestion[];
}

/**
 * Raw answer as received. Deliberately permissive beyond `type`/`name`:
 * `requestDecisions` is the raw surface for the shadow harness, and
 * strict validation lives in the classify* mappings. A refusal answer
 * is returned as-is here; classify* reject it with `InvalidDecisionError`.
 */
export interface DecisionsAnswer {
  type: string;
  name?: string;
  choice?: unknown;
  probability?: unknown;
  probabilities?: unknown;
  confidence?: unknown;
  [key: string]: unknown;
}

export interface DecisionsResponse {
  model: string;
  answers: DecisionsAnswer[];
  usage?: unknown;
  latency_ms: number;
}

// ---------------------------------------------------------------------------
// Canonical frozen instruction table (wording-sensitive — do not reword
// without bumping DECISIONS_INSTRUCTION_TABLE_VERSION and re-running the
// shadow comparison).
// ---------------------------------------------------------------------------

export const DECISIONS_INSTRUCTION_TABLE_VERSION = 'v2' as const;

export const DECISION_ACTION_INSTRUCTIONS =
  'Choose the attention action for this event: IGNORE for routine noise with no memory value, ' +
  'ACCUMULATE for context worth keeping without immediate processing, ' +
  'PROCESS only when the event makes a clear durable assertion (a decision, requirement, constraint, preference, failure, or implementation outcome) that can be extracted into memory now, or ' +
  'INVESTIGATE when the event is ambiguous, the evidence is missing, or it needs research/follow-up before it can be trusted.';

export const DECISION_FUNCTION_INSTRUCTIONS: Readonly<Record<InfoFunction, string>> =
  Object.freeze({
    decision:
      'Does this event state, record, or confirm a decision about what to do or what was chosen?',
    requirement:
      'Does this event state a requirement — something that must be true or must be done?',
    constraint:
      'Does this event state a constraint, limit, or restriction that limits what can be done?',
    preference:
      'Does this event express a preference, taste, or way the user wants things done?',
    implementation:
      'Does this event describe an implementation, code change, or how something was built?',
    discovery:
      'Does this event report a discovery — something learned, found, or observed that was not previously known?',
    correction:
      'Does this event correct an earlier statement, assumption, or instruction?',
    failure:
      'Does this event report a failure, error, or broken behaviour?',
    resolution:
      'Does this event report that a prior problem, failure, or issue was fixed or resolved?',
    experiment:
      'Does this event describe an experiment, trial, or test of an approach?',
    procedure:
      'Does this event describe a procedure, step-by-step process, or how to do something?',
    question: 'Does this event ask a question?',
    proposal:
      'Does this event propose a suggestion, idea, or option for consideration?',
  } as const);

export const EXPLICIT_CORRECTION_INSTRUCTIONS =
  'Is this event an explicit correction of a previous statement, assumption, or instruction — ' +
  'for example, saying something earlier was wrong or should be replaced?';

export const DECISION_RELATION_INSTRUCTIONS =
  'Classify the relation of the candidate claim to the source claim, choosing exactly one of ' +
  'the listed relations, or NONE if no listed relation applies.';

export const DECISION_ROUTE_INSTRUCTIONS =
  'Choose the route for this question: current for what is true now, history for why something ' +
  'changed or what happened before, or investigate when the available knowledge graph alone ' +
  'is likely insufficient.';

// ---------------------------------------------------------------------------
// Question builders (frozen order; fresh arrays on every call)
// ---------------------------------------------------------------------------

/** The 15 questions for one `classifyEvent` call, in frozen order. */
export function buildEventQuestions(): DecisionsQuestion[] {
  return [
    {
      type: 'choice',
      name: 'action',
      instructions: DECISION_ACTION_INSTRUCTIONS,
      choices: [...DECISION_ACTIONS].map((value) => ({ value })),
    },
    ...INFO_FUNCTIONS.map((name) => ({
      type: 'predicate' as const,
      name,
      instructions: DECISION_FUNCTION_INSTRUCTIONS[name],
    })),
    { type: 'predicate' as const, name: 'explicit_correction', instructions: EXPLICIT_CORRECTION_INSTRUCTIONS },
  ];
}

export function buildRelationQuestions(): DecisionsQuestion[] {
  return [
    {
      type: 'choice',
      name: 'relation',
      instructions: DECISION_RELATION_INSTRUCTIONS,
      choices: [...RELATION_KINDS, 'NONE'].map((value) => ({ value })),
    },
  ];
}

export function buildRouteQuestions(): DecisionsQuestion[] {
  return [
    {
      type: 'choice',
      name: 'route',
      instructions: DECISION_ROUTE_INSTRUCTIONS,
      choices: [...ROUTE_KINDS].map((value) => ({ value })),
    },
  ];
}

// ---------------------------------------------------------------------------
// Strict answer validation (content-free InvalidDecisionError only)
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireProbability(value: unknown, code: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new InvalidDecisionError(code);
  }
  return value;
}

interface ExpectedAnswer {
  name: string;
  kind: 'choice' | 'predicate';
}

/**
 * Index answers by name, rejecting count / duplicate / unknown-name /
 * refusal mismatches. Order-independent: answers are name-mapped,
 * never position-mapped.
 */
function answersByName(answers: unknown[], expected: readonly ExpectedAnswer[]): Map<string, Record<string, unknown>> {
  if (answers.length !== expected.length) {
    throw new InvalidDecisionError('answer_count_mismatch');
  }
  const byName = new Map<string, Record<string, unknown>>();
  for (const answer of answers) {
    if (!isPlainObject(answer)) throw new InvalidDecisionError('invalid_shape');
    if (answer.type === 'refusal') throw new InvalidDecisionError('refusal');
    if (typeof answer.name !== 'string' || answer.name.length === 0) {
      throw new InvalidDecisionError('invalid_answer_name');
    }
    if (byName.has(answer.name)) throw new InvalidDecisionError('duplicate_answer');
    if (!expected.some((e) => e.name === answer.name)) {
      throw new InvalidDecisionError('unexpected_answer');
    }
    byName.set(answer.name, answer);
  }
  for (const e of expected) {
    if (!byName.has(e.name)) throw new InvalidDecisionError('missing_answer');
  }
  return byName;
}

function parseChoiceAnswer(
  answer: Record<string, unknown>,
  allowed: readonly string[],
): { choice: string; confidence: number } {
  if (answer.type !== 'choice') throw new InvalidDecisionError('invalid_answer_type');
  if (typeof answer.choice !== 'string' || !(allowed as readonly string[]).includes(answer.choice)) {
    throw new InvalidDecisionError('invalid_choice');
  }
  const chosen = answer.choice;
  if (!Array.isArray(answer.probabilities) || answer.probabilities.length === 0) {
    throw new InvalidDecisionError('invalid_probabilities');
  }
  const seenValues = new Set<string>();
  let chosenProbability: number | undefined;
  for (const entry of answer.probabilities) {
    if (!isPlainObject(entry) || typeof entry.value !== 'string') {
      throw new InvalidDecisionError('invalid_probabilities');
    }
    if (!(allowed as readonly string[]).includes(entry.value)) {
      throw new InvalidDecisionError('invalid_probabilities');
    }
    if (seenValues.has(entry.value)) throw new InvalidDecisionError('duplicate_probability');
    seenValues.add(entry.value);
    const probability = requireProbability(entry.probability, 'invalid_probability');
    if (entry.value === chosen) chosenProbability = probability;
  }
  // The probability set must cover exactly the allowed choices: a
  // partial set (membership + duplicate checks above make size
  // equality exact set equality) is not a complete calibrated answer.
  // No `confidence`-field fallback: with a complete set the chosen
  // value's probability is always present.
  if (seenValues.size !== allowed.length) throw new InvalidDecisionError('invalid_probabilities');
  // `confidence`, when present, is a probability too and must be sane
  // even though the chosen value's probability entry supplies the result.
  if (answer.confidence !== undefined) requireProbability(answer.confidence, 'invalid_confidence');
  if (chosenProbability !== undefined) return { choice: chosen, confidence: chosenProbability };
  throw new InvalidDecisionError('invalid_confidence');
}

function parsePredicateProbability(answer: Record<string, unknown>): number {
  if (answer.type !== 'predicate') throw new InvalidDecisionError('invalid_answer_type');
  return requireProbability(answer.probability, 'invalid_probability');
}

function validateRequest(req: DecisionsRequest): void {
  if (!isPlainObject(req as unknown) || typeof req.model !== 'string' || req.model.length === 0) {
    throw new InvalidDecisionError('invalid_decisions_request');
  }
  if (typeof req.input !== 'string') throw new InvalidDecisionError('invalid_decisions_request');
  if (!Array.isArray(req.questions) || req.questions.length < 1 || req.questions.length > MAX_DECISIONS_QUESTIONS) {
    throw new InvalidDecisionError('invalid_questions');
  }
  for (const question of req.questions) {
    if (
      !isPlainObject(question) ||
      (question.type !== 'choice' && question.type !== 'predicate') ||
      typeof question.name !== 'string' || question.name.length === 0 ||
      typeof question.instructions !== 'string' || question.instructions.length === 0
    ) {
      throw new InvalidDecisionError('invalid_questions');
    }
    if (question.type === 'choice') {
      const choices = question.choices;
      if (
        !Array.isArray(choices) || choices.length < 2 ||
        !choices.every((c) => isPlainObject(c) && typeof c.value === 'string' && c.value.length > 0)
      ) {
        throw new InvalidDecisionError('invalid_questions');
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface DecisionsDecisionEndpointOptions {
  /** Base URL without the path (e.g. `http://127.0.0.1:4000/v1`); the
   *  client appends `/decisions`. Empty/omitted -> not configured. */
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  /** Predicate probability at/above which an info function is emitted. */
  functionThreshold?: number;
  schema_revision?: number;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

/** Pick recognised finite usage fields from a decisions response; null when none. */
function extractUsage(usage: unknown): { input_tokens?: number; output_tokens?: number; total_tokens?: number } | null {
  if (!isPlainObject(usage)) return null;
  const out: { input_tokens?: number; output_tokens?: number; total_tokens?: number } = {};
  for (const key of ['input_tokens', 'output_tokens', 'total_tokens'] as const) {
    const value = usage[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

const DEFAULT_MODEL = 'gemini-decision-2';
const DEFAULT_TIMEOUT_MS = 3_000;
const DEFAULT_FUNCTION_THRESHOLD = 0.5;

export class DecisionsDecisionEndpoint implements DecisionEndpoint {
  private readonly baseUrl?: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly functionThreshold: number;
  private readonly schemaRevision: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: DecisionsDecisionEndpointOptions = {}) {
    this.baseUrl = options.baseUrl?.trim()
      ? options.baseUrl.replace(/\/+$/, '')
      : undefined;
    this.model = options.model?.trim() ? options.model : DEFAULT_MODEL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new DecisionError('invalid_timeout');
    }
    this.functionThreshold = options.functionThreshold ?? DEFAULT_FUNCTION_THRESHOLD;
    if (
      !Number.isFinite(this.functionThreshold) ||
      this.functionThreshold < 0 ||
      this.functionThreshold > 1
    ) {
      throw new DecisionError('invalid_function_threshold');
    }
    this.schemaRevision = options.schema_revision ?? 1;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private requireBaseUrl(): string {
    if (!this.baseUrl) throw new DecisionNotConfiguredError();
    return this.baseUrl;
  }

  /**
   * Raw decisions call: POSTs `{ model, input, questions }` to
   * `{baseUrl}/decisions` and returns the envelope's answers as
   * received (plus model / usage / latency). No answer semantics are
   * interpreted here — classify* validate strictly, and the shadow
   * harness can read e.g. the `explicit_correction` probability.
   * Transport failures are typed and content-free (see header).
   */
  async requestDecisions(req: DecisionsRequest): Promise<DecisionsResponse> {
    validateRequest(req);
    const url = `${this.requireBaseUrl()}/decisions`;
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: req.model, input: req.input, questions: req.questions }),
        signal: controller.signal,
      });
    } catch {
      throw new DecisionError(controller.signal.aborted ? 'timeout' : 'unavailable');
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      // Body is intentionally not read: it may echo request data.
      throw new DecisionError(`http_${response.status}`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new InvalidDecisionError('invalid_json');
    }
    if (!isPlainObject(payload) || !Array.isArray(payload.answers)) {
      throw new InvalidDecisionError('invalid_shape');
    }
    for (const answer of payload.answers) {
      if (!isPlainObject(answer) || typeof answer.type !== 'string') {
        throw new InvalidDecisionError('invalid_shape');
      }
    }
    return {
      model: typeof payload.model === 'string' && payload.model.length > 0 ? payload.model : this.model,
      answers: payload.answers as DecisionsAnswer[],
      ...( 'usage' in payload ? { usage: payload.usage } : {}),
      latency_ms: Date.now() - startedAt,
    };
  }

  async classifyEvent(req: DecisionRequest): Promise<DecisionResult> {
    const questions = buildEventQuestions();
    const response = await this.requestDecisions({
      model: this.model,
      input: JSON.stringify({
        actor: req.event.actor,
        kind: req.event.kind,
        agent: req.event.agent,
        content: req.event.content,
        tool: req.event.tool ?? null,
        ...(req.task_context_hint ? { task_context_hint: req.task_context_hint } : {}),
      }),
      questions,
    });
    const byName = answersByName(response.answers as unknown[], [
      { name: 'action', kind: 'choice' },
      ...INFO_FUNCTIONS.map((name) => ({ name, kind: 'predicate' as const })),
      { name: 'explicit_correction', kind: 'predicate' as const },
    ]);
    const { choice: action } = parseChoiceAnswer(byName.get('action')!, DECISION_ACTIONS);
    // Validate `explicit_correction` strictly like the other
    // predicates (type + finite 0..1 probability) and then discard
    // it: it is deliberately not copied into scores and never
    // upgrades the action (decision #4). Its raw probability stays
    // available via requestDecisions for the shadow harness.
    parsePredicateProbability(byName.get('explicit_correction')!);
    // 13 function scores only, in INFO_FUNCTIONS order.
    const scores: Record<string, number> = {};
    for (const fn of INFO_FUNCTIONS) {
      scores[fn] = parsePredicateProbability(byName.get(fn)!);
    }
    return {
      action: action as DecisionAction,
      functions: INFO_FUNCTIONS.filter((fn) => scores[fn]! >= this.functionThreshold),
      scores,
      model: response.model,
      schema_revision: this.schemaRevision,
      latency_ms: response.latency_ms,
      ...(extractUsage(response.usage) !== null ? { usage: extractUsage(response.usage)! } : {}),
    };
  }

  async classifyRelation(input: ClassifyRelationInput): Promise<ClassifyRelationResult> {
    const allowed: readonly string[] = [...RELATION_KINDS, 'NONE'];
    const response = await this.requestDecisions({
      model: this.model,
      input: JSON.stringify({
        source_claim_id: input.source_claim_id,
        candidate_claim_id: input.candidate_claim_id,
        source_statement: input.source_statement ?? null,
        candidate_statement: input.candidate_statement ?? null,
        ...(input.context_hint ? { context_hint: input.context_hint } : {}),
      }),
      questions: buildRelationQuestions(),
    });
    const byName = answersByName(response.answers as unknown[], [
      { name: 'relation', kind: 'choice' },
    ]);
    const { choice, confidence } = parseChoiceAnswer(byName.get('relation')!, allowed);
    return {
      relation: choice as ClassifiedRelation,
      confidence,
      model: response.model,
      schema_revision: this.schemaRevision,
      latency_ms: response.latency_ms,
    };
  }

  async routeQuestion(input: RouteQuestionInput): Promise<RouteQuestionResult> {
    const response = await this.requestDecisions({
      model: this.model,
      input: JSON.stringify({
        question: input.question,
        mode: input.mode ?? 'auto',
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.context_hint ? { context_hint: input.context_hint } : {}),
      }),
      questions: buildRouteQuestions(),
    });
    const byName = answersByName(response.answers as unknown[], [
      { name: 'route', kind: 'choice' },
    ]);
    const { choice, confidence } = parseChoiceAnswer(byName.get('route')!, ROUTE_KINDS);
    return {
      route: choice as RouteQuestionResult['route'],
      confidence,
      model: response.model,
      schema_revision: this.schemaRevision,
      latency_ms: response.latency_ms,
    };
  }
}
