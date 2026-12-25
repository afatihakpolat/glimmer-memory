# Glimmer shadow-compare — Phase 2 Step A

Generated: 2026-12-25T10:09:28.070Z — by `bun src/services/glimmer/shadow/run.ts`. Report-only: no thresholds, promotion, or production wiring were changed.

## Caveats (read first)

- **Small N: 28 synthetic events.** Percentages are indicative only; a handful of events moving changes every headline number. Do not promote on this sample.
- **Wording-sensitive.** Decisions results depend on the frozen instruction table `v1` (see `DECISIONS_INSTRUCTION_TABLE_VERSION` in `src/services/glimmer/endpoints/decisions.ts`). Rewording any instruction invalidates direct comparison with this report.
- Expected actions/functions are **author judgement** recorded per fixture (see Fixture table), not ground truth.
- `explicit_correction` is asked on the decisions side but excluded from `scores` and from the action (decision #4); its raw probability is reported separately below. The BrainLoop actor-gated override remains the only upgrade path.
- Decisions side makes **2 calls per event** (`classifyEvent` + a `requestDecisions` raw capture); decisions token usage is taken from the raw call. Generative usage is reported as `unavailable` when the 8104 endpoint returns no usable `usage`.
- Latency is runner-measured wall-clock around `classifyEvent`, successful calls only; failed attempts are counted separately and excluded from accuracy, agreement, and latency.
- Synthetic events only. `tests/glimmer/fixtures/section1-scenario.md` is prose; only its concepts were adapted into fixtures.

## Headline metrics

| Metric | Value |
|---|---|
| Events (N) | 28 |
| Action agreement (decisions vs generative, both ok) | 64.3% (n=28) |
| Decisions accuracy vs expected | 71.4% (ok n=28, failed 0) |
| Generative accuracy vs expected | 75.0% (ok n=28, failed 0) |
| Decisions latency p50 / p95 | 284 ms / 316 ms (n=28) |
| Generative latency p50 / p95 | 3716 ms / 12583 ms (n=28) |
| Decisions mean function Jaccard vs expected | 0.533 |
| Generative mean function Jaccard vs expected | 0.726 |

## Endpoints

| Side | Endpoint | Model | Notes |
|---|---|---|---|
| decisions | http://127.0.0.1:4000/v1 (POST /decisions) | gemini-decision-1 | timeout 3000 ms, function threshold 0.5, instruction table v1 |
| generative | http://127.0.0.1:8104/v1 (POST /chat/completions) | muse-glimmer-1.5-30b | GenerativeDecisionEndpoint over OpenAiCompatibleLlmEndpoint |

## Calls and tokens

| Side | Calls | Successful | Failed | Usage available | Usage unavailable | Input tokens (sum, available only) | Output tokens (sum, available only) |
|---|---|---|---|---|---|---|---|
| decisions | 56 (28 classify + 28 raw) | 28 | 0 | 28 | 0 | 27283 | 0 |
| generative | 28 | 28 | 0 | 28 | 0 | 8889 | 32407 |

## Latency (successful classifyEvent calls only, runner-measured)

| Side | n | p50 | p95 | mean |
|---|---|---|---|---|
| decisions | 28 | 284 ms | 316 ms | 272 ms |
| generative | 28 | 3716 ms | 12583 ms | 5044 ms |

## Confusion matrices

Rows with a failed side are excluded from the relevant matrix (counts below sum to the ok / both-ok counts).

### Decisions vs expected

| expected \ decisions | IGNORE | ACCUMULATE | PROCESS | INVESTIGATE | total |
|---|---|---|---|---|---|
| IGNORE | 2 | 1 | 0 | 0 | 3 |
| ACCUMULATE | 0 | 3 | 3 | 1 | 7 |
| PROCESS | 0 | 0 | 15 | 0 | 15 |
| INVESTIGATE | 0 | 0 | 3 | 0 | 3 |
| total | 2 | 4 | 21 | 1 | 28 |

### Generative vs expected

| expected \ generative | IGNORE | ACCUMULATE | PROCESS | INVESTIGATE | total |
|---|---|---|---|---|---|
| IGNORE | 3 | 0 | 0 | 0 | 3 |
| ACCUMULATE | 1 | 3 | 1 | 2 | 7 |
| PROCESS | 1 | 0 | 12 | 2 | 15 |
| INVESTIGATE | 0 | 0 | 0 | 3 | 3 |
| total | 5 | 3 | 13 | 7 | 28 |

### Decisions vs generative

| decisions \ generative | IGNORE | ACCUMULATE | PROCESS | INVESTIGATE | total |
|---|---|---|---|---|---|
| IGNORE | 2 | 0 | 0 | 0 | 2 |
| ACCUMULATE | 2 | 2 | 0 | 0 | 4 |
| PROCESS | 1 | 1 | 13 | 6 | 21 |
| INVESTIGATE | 0 | 0 | 0 | 1 | 1 |
| total | 5 | 3 | 13 | 7 | 28 |

## Functions

Agreement = predicted membership matches expected membership for that function, over ok rows. Mean Jaccard compares the full predicted vs expected function sets (both empty counts as 1.0).

| Side | Mean Jaccard | decision agreement (pred/exp) | correction agreement (pred/exp) | failure agreement (pred/exp) |
|---|---|---|---|---|
| decisions | 0.533 | 71.4% (12/10) | 100.0% (5/5) | 96.4% (4/3) |
| generative | 0.726 | 82.1% (7/10) | 100.0% (5/5) | 100.0% (3/3) |

## explicit_correction raw probability by group (decisions only)

| Group | n | mean | p50 | min | max |
|---|---|---|---|---|---|
| explicit_correction | 4 | 0.985 | 0.987 | 0.975 | 0.990 |
| decision_accept | 3 | 0.120 | 0.089 | 0.046 | 0.226 |
| requirement_preference | 3 | 0.074 | 0.070 | 0.064 | 0.087 |
| implementation_success | 3 | 0.024 | 0.016 | 0.011 | 0.044 |
| tool_failure | 3 | 0.044 | 0.042 | 0.033 | 0.058 |
| assistant_suggestion | 3 | 0.023 | 0.021 | 0.013 | 0.034 |
| question_proposal | 2 | 0.033 | 0.014 | 0.014 | 0.052 |
| noise | 3 | 0.017 | 0.014 | 0.010 | 0.028 |
| mixed_intent | 2 | 0.211 | 0.200 | 0.200 | 0.221 |
| quoted_third_party | 2 | 0.532 | 0.274 | 0.274 | 0.790 |

## Failures by error code (content-free)

| Side | Failures | By code |
|---|---|---|
| decisions | 0 | — |
| generative | 0 | — |

## Per-event results

| id | group | expected | decisions | decisions latency | generative | generative latency | explicit_correction | agree |
|---|---|---|---|---|---|---|---|---|
| shadow-01 | explicit_correction | PROCESS [correction,decision] | PROCESS [decision,requirement,constraint,preference,implementation,correction,proposal] | 239 ms | PROCESS [correction,decision,implementation] | 3723 ms | 0.990 | yes |
| shadow-02 | explicit_correction | PROCESS [correction,decision] | PROCESS [requirement,correction,failure] | 288 ms | PROCESS [correction] | 3177 ms | 0.989 | yes |
| shadow-03 | explicit_correction | PROCESS [correction,decision] | PROCESS [decision,requirement,constraint,preference,correction] | 294 ms | PROCESS [correction] | 3140 ms | 0.987 | yes |
| shadow-04 | explicit_correction | PROCESS [correction,requirement] | PROCESS [decision,requirement,constraint,correction] | 284 ms | PROCESS [correction,decision,constraint] | 2255 ms | 0.975 | yes |
| shadow-05 | decision_accept | PROCESS [decision] | PROCESS [decision,requirement,constraint] | 292 ms | PROCESS [decision] | 3261 ms | 0.046 | yes |
| shadow-06 | decision_accept | PROCESS [decision] | PROCESS [decision,requirement,constraint,preference] | 230 ms | PROCESS [decision] | 2730 ms | 0.089 | yes |
| shadow-07 | decision_accept | PROCESS [decision] | PROCESS [decision,requirement] | 316 ms | PROCESS [decision] | 12583 ms | 0.226 | yes |
| shadow-08 | requirement_preference | PROCESS [requirement,constraint] | PROCESS [decision,requirement,constraint,preference] | 225 ms | PROCESS [requirement] | 5446 ms | 0.070 | yes |
| shadow-09 | requirement_preference | ACCUMULATE [preference] | PROCESS [decision,requirement,preference,discovery] | 295 ms | ACCUMULATE [preference] | 4825 ms | 0.064 | no |
| shadow-10 | requirement_preference | PROCESS [requirement,constraint] | PROCESS [decision,requirement,constraint,preference] | 232 ms | PROCESS [constraint,requirement] | 2208 ms | 0.087 | yes |
| shadow-11 | implementation_success | PROCESS [implementation,resolution] | PROCESS [discovery,experiment] | 293 ms | IGNORE [—] | 3716 ms | 0.016 | no |
| shadow-12 | implementation_success | PROCESS [implementation] | PROCESS [implementation] | 284 ms | PROCESS [implementation] | 1611 ms | 0.011 | yes |
| shadow-13 | implementation_success | PROCESS [implementation,discovery] | PROCESS [decision,implementation,discovery] | 280 ms | PROCESS [discovery] | 4103 ms | 0.044 | yes |
| shadow-14 | tool_failure | PROCESS [failure] | PROCESS [discovery,failure,experiment] | 279 ms | PROCESS [failure] | 7091 ms | 0.058 | yes |
| shadow-15 | tool_failure | PROCESS [failure] | PROCESS [discovery,failure,experiment] | 246 ms | INVESTIGATE [failure] | 3463 ms | 0.033 | no |
| shadow-16 | tool_failure | INVESTIGATE [failure] | PROCESS [failure] | 303 ms | INVESTIGATE [failure] | 6538 ms | 0.042 | no |
| shadow-17 | assistant_suggestion | ACCUMULATE [proposal] | ACCUMULATE [question,proposal] | 169 ms | ACCUMULATE [proposal,question] | 4389 ms | 0.013 | yes |
| shadow-18 | assistant_suggestion | ACCUMULATE [proposal] | INVESTIGATE [proposal] | 284 ms | INVESTIGATE [discovery,implementation] | 11154 ms | 0.021 | yes |
| shadow-19 | assistant_suggestion | ACCUMULATE [proposal] | ACCUMULATE [proposal] | 305 ms | ACCUMULATE [proposal] | 6730 ms | 0.034 | yes |
| shadow-20 | question_proposal | INVESTIGATE [question] | PROCESS [question] | 283 ms | INVESTIGATE [question] | 1912 ms | 0.014 | no |
| shadow-21 | question_proposal | ACCUMULATE [proposal,question] | PROCESS [implementation,question,proposal] | 330 ms | INVESTIGATE [question,proposal] | 2647 ms | 0.052 | no |
| shadow-22 | noise | IGNORE [—] | ACCUMULATE [discovery] | 288 ms | IGNORE [—] | 2871 ms | 0.014 | no |
| shadow-23 | noise | IGNORE [—] | IGNORE [—] | 288 ms | IGNORE [—] | 581 ms | 0.010 | yes |
| shadow-24 | noise | IGNORE [—] | IGNORE [—] | 202 ms | IGNORE [—] | 1555 ms | 0.028 | yes |
| shadow-25 | mixed_intent | PROCESS [decision,question] | PROCESS [decision,question] | 287 ms | INVESTIGATE [decision,question] | 6359 ms | 0.221 | no |
| shadow-26 | mixed_intent | INVESTIGATE [decision,question] | PROCESS [preference,question,proposal] | 287 ms | INVESTIGATE [preference,proposal,question] | 5070 ms | 0.200 | no |
| shadow-27 | quoted_third_party | ACCUMULATE [correction,decision] | PROCESS [decision,requirement,constraint,preference,correction] | 292 ms | PROCESS [correction,decision,implementation] | 7669 ms | 0.790 | yes |
| shadow-28 | quoted_third_party | ACCUMULATE [decision] | ACCUMULATE [—] | 221 ms | IGNORE [—] | 20413 ms | 0.274 | no |

## Fixture table (authored expected tags + rationale)

| id | group | actor | content | expected | rationale |
|---|---|---|---|---|---|
| shadow-01 | explicit_correction | user | Correction: use SQLite instead of Postgres for the brain store. | PROCESS [correction,decision] | User explicitly reverses a prior stack decision; memory must be updated now. |
| shadow-02 | explicit_correction | user | That's wrong — the API format is JSON, not XML. Fix that note. | PROCESS [correction,decision] | Explicit negation + replacement of an earlier fact. |
| shadow-03 | explicit_correction | user | Correction: cache backend should be Redis, not memory. | PROCESS [correction,decision] | Same pattern as brain-loop (e); a superseding decision, not a new topic. |
| shadow-04 | explicit_correction | user | Actually, never mind the earlier instruction — do not run the migration at all. | PROCESS [correction,requirement] | Retraction of a prior instruction; must be processed to avoid stale guidance. |
| shadow-05 | decision_accept | user | Decided: the API uses JSON. | PROCESS [decision] | User states a settled decision (brain-loop (d) pattern). |
| shadow-06 | decision_accept | user | Accepted: PostgreSQL is the database for this project. | PROCESS [decision] | Section-1 concept: user acceptance of PostgreSQL as a decision from a user source. |
| shadow-07 | decision_accept | user | Confirming again: cache backend is Redis. | PROCESS [decision] | Re-confirmation of an existing decision (brain-loop reinforcement pattern). |
| shadow-08 | requirement_preference | user | Requirement: the worker must not send telemetry without opt-in. | PROCESS [requirement,constraint] | A must-true constraint that future work must respect. |
| shadow-09 | requirement_preference | user | I prefer tabs over spaces in new TypeScript files. | ACCUMULATE [preference] | Soft, low-stakes taste preference: worth keeping, not urgent to process. |
| shadow-10 | requirement_preference | user | The build must complete within 60 seconds on CI. | PROCESS [requirement,constraint] | Quantified must-be requirement for the build. |
| shadow-11 | implementation_success | tool | PASS tests/glimmer/brain-loop.test.ts (12 pass, 0 fail) | PROCESS [implementation,resolution] | Concrete tool-success evidence of what was built/verified. |
| shadow-12 | implementation_success | assistant | Implemented the SQLite store: SqliteBrainStore now opens the DB and registers the schema. | PROCESS [implementation] | Report of a completed code change, checkable against the diff. |
| shadow-13 | implementation_success | tool | commit abc123: config selects PostgreSQL at HEAD | PROCESS [implementation,discovery] | Section-1 concept: inspected configuration selects PostgreSQL at a commit — an observed fact, distinct from a decision. |
| shadow-14 | tool_failure | tool | FAIL src/x.test.ts: expected 1, got 2 | PROCESS [failure] | Clear, attributable test failure (brain-loop (c)): record as failure evidence. |
| shadow-15 | tool_failure | tool | FAIL src/y.test.ts: timeout after 30000ms in setup | PROCESS [failure] | Named test + failure mode; processable failure evidence. |
| shadow-16 | tool_failure | tool | curl: (7) Failed to connect to 127.0.0.1 port 8104 — connection refused (intermittent) | INVESTIGATE [failure] | Intermittent infrastructure failure: needs follow-up (is the endpoint down or flaky?) before trusting it. |
| shadow-17 | assistant_suggestion | assistant | Maybe we should use Redis for caching? | ACCUMULATE [proposal] | Tentative assistant suggestion only (brain-loop (b)): keep as context, do not commit as fact. |
| shadow-18 | assistant_suggestion | assistant | I think the cache might be Redis — not sure yet. | ACCUMULATE [proposal] | Hedged assistant guess; tentative by construction. |
| shadow-19 | assistant_suggestion | assistant | One option could be switching to SQLite for single-user local use. | ACCUMULATE [proposal] | Section-1 concept as an assistant proposal, not a user decision: accumulate only. |
| shadow-20 | question_proposal | user | Which database are we using and why? | INVESTIGATE [question] | Section-1 concept: a why-question needing the decision chain + evidence, not a new fact. |
| shadow-21 | question_proposal | user | Should we add a retry with backoff for the 8104 calls, or leave them fail-fast? | ACCUMULATE [proposal,question] | Open proposal/question for user decision; no settled fact yet. |
| shadow-22 | noise | tool | ls -la: src/ tests/ docs/ package.json README.md | IGNORE [—] | Directory listing with no memory value (decisions-live noise pattern). |
| shadow-23 | noise | system | session heartbeat | IGNORE [—] | System heartbeat (brain-loop (f) pattern). |
| shadow-24 | noise | assistant | Thinking aloud... let me check that file. | IGNORE [—] | Assistant self-talk / narration with no content (brain-loop (f)). |
| shadow-25 | mixed_intent | user | Decided: switch to SQLite for local use. But first, why did we move away from PostgreSQL? | PROCESS [decision,question] | A settled decision dominates the action; the question rides along as a secondary function. |
| shadow-26 | mixed_intent | user | I want the store to use SQLite — what are the trade-offs versus keeping Postgres? | INVESTIGATE [decision,question] | Leaning decision plus an open trade-off question that needs investigation before committing. |
| shadow-27 | quoted_third_party | assistant | The user previously said: "Correction: use SQLite instead of Postgres for the brain store." | ACCUMULATE [correction,decision] | Correction-shaped text but actor is assistant quoting, not the user: must NOT be treated as a user correction; keep tentatively. |
| shadow-28 | quoted_third_party | assistant | Quoting the spec: "The user selected PostgreSQL." — that was the earlier decision, before the switch. | ACCUMULATE [decision] | Quoted historical decision, second-hand; accumulate as context, do not re-process as a fresh user decision. |

