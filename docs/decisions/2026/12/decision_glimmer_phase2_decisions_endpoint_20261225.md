# Decision: Glimmer Phase 2 Step A — System-1 decisions endpoint (2026-12-25)

Status: accepted. Swarm `sw_2224a9ab`, board posts #3 (advisor
advice), #4 (decision), #5 (contract). Implementation and gates:
`docs/specs/glimmer_project_memory/` (requirements A9–A13,
implementation-notes Phase 2 Step A chronology),
`docs/glimmer-phase2a-gates.md`, `docs/glimmer-shadow-phase2a.md`.
Operator truth: `docs/glimmer-operator.md` (Decision endpoint).

## Decisions

1. **Default-on decisions-primary.** When Glimmer is enabled, event
   classification uses `POST http://127.0.0.1:4000/v1/decisions`
   with model `gemini-decision-1` first, because the owner explicitly
   designated this endpoint for the decision role. Safeguards:
   3000 ms default timeout (healthy latency ~0.2 s in the advisor's
   live probe), fallback to the generative head only on typed
   failures, and outcome counters. Opt-out:
   `GLIMMER_DECISION_TYPE=generative`.
2. **Contract vocabulary on the wire for relation/route.** Despite
   the brief letter, `classifyRelation` is a choice over
   `RELATION_KINDS + NONE` and `routeQuestion` a choice over
   `ROUTE_KINDS`. Rationale: no invented mapping/precedence tables;
   existing parsers are reused; both decision heads emit identical
   output vocabulary, so shadow comparisons stay interpretable.
   Revisit when `classifyRelation` gains a production caller.
3. **`explicit_correction` is asked but discarded.** It is the 15th
   question in the single `classifyEvent` call and is type/range
   validated, but it is excluded from `DecisionResult.scores`
   (strict 13-function keys) and from the action. The BrainLoop
   deterministic `actor: user` correction override remains the sole
   upgrade path; an endpoint-driven upgrade could process
   assistant-quoted corrections.
4. **Config semantics and fail-fast.** Contract
   `GlimmerConfig.decision.type` is revised to
   `'decisions' | 'generative-llm'`; the provisional
   `HttpDecisionEndpoint` stub is retired and `baseUrl` means base +
   `/decisions`. Env `GLIMMER_DECISION_TYPE` accepts
   `decisions`|`generative` (`generative` → `generative-llm`),
   `GLIMMER_DECISION_FUNCTION_THRESHOLD` defaults to 0.5,
   `GLIMMER_DECISION_TIMEOUT_MS` defaults to 3000. Invalid values
   (unknown type, NaN/out-of-range threshold, non-positive timeout)
   fail fast at `loadGlimmerConfig` with content-free error codes.
   `schema_revision` stays 1.
5. **Typed-only fallback, counters only.** `FallbackDecisionEndpoint`
   falls back only on `DecisionError`-family errors (including
   `InvalidDecisionError`/`DecisionNotConfiguredError`); untyped and
   non-decision throws propagate with no fallback call. Counters are
   an internal `getCounters()` snapshot
   (`primary_ok`, `primary_typed_fail_by_code`, `fallback_ok`,
   `fallback_fail`); no status endpoint or state machine this step.
6. **Frozen instruction wording; report-only shadow.** Canonical
   instruction strings live in one table, version `v1`, because
   predicate probabilities are wording-sensitive. The shadow-compare
   harness reports agreement, confusion, latency and call/token
   counts only — no auto-promotion or threshold changes.

## Objections and responses

- **Advisor #3, default-on flip.** Objected that defaulting to
  `:4000` reverses the Phase 1 generative-primary behaviour and
  risks timeout stalls. *Response:* adopted with the owner's
  explicit designation of the endpoint for this role (#4 (1)) —
  bounded by the 3000 ms timeout, typed-only fallback, counters and
  the `generative` opt-out.
- **Advisor #3, vocabulary mismatch.** Objected that the brief's
  relation/route shapes contradict the frozen contracts
  (`RELATION_KINDS`/`ROUTE_KINDS`) and any mapping would be invented
  semantics. *Response:* adopted — contract vocabulary on the wire
  (#4 (2)), recorded as a deviation, revisit when a caller exists.
- **Advisor #3, `explicit_correction` has no consumer.** Objected
  that the predicate cannot go in `scores` and an endpoint upgrade
  would risk assistant-quoted corrections. *Response:* ask it,
  validate and discard it, keep the actor-gated BrainLoop override
  as the only upgrade path (#4 (3)).
- **Advisor #3, unspecified config semantics.** Objected that
  threshold, type literals, invalid-env behaviour, timeout and the
  `HttpDecisionEndpoint` shape were unpinned. *Response:* all pinned
  in #4 (4) and contract #5; `config.ts` stays pure.

## Consequences

- Phase 2 Step A was built on contract #5 and individually approved
  per task (#12/#13, #17/#18, #25/#26, #29/#31); final integrated
  approval is still pending (see spec `tasks.md` F1).
- The generative 8104 head intermittently returns typed
  `null_content` (24/28 in the regenerated shadow report), which
  limits fallback viability when the decisions endpoint also fails;
  the brain-loop correction override is the remaining safety path.
- Relation/route wire shape has mock-test evidence only; live
  evidence covers `classifyEvent`. Shadow conclusions are small-N
  (28 synthetic events) and wording-dependent (instruction table
  `v1`).
