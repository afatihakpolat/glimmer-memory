# Glimmer project memory — implementation notes

Chronology for Phase 1, 25 December 2026, swarm `sw_73b57c85`. Board
sequence numbers (#…) are the evidence anchors. All checks below were
run by the owning worker and independently re-run by the verifier in
an isolated HOME
(`C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home`),
absolute Bun 1.5.0, `BUN_INSTALL` unset for test children — unless a
limitation is stated. No worker or verifier claim was promoted beyond
what was executed; local checks are not production evidence.

## Chronology

- **#1–#4 Planning and gate.** Advisor recommended a hard-gated
  sequence (Phase 0 gate → contracts/store → capture/decision → ask →
  acceptance) and objected to concurrent Phase 1 coding. Coordinator
  adopted the gate; owner launch closed the Scope v2 DRAFT approval.
  Resolved: v1 §1 scenario is extractable from the owner-attached
  read-only path; dev host is Windows with a probed 8104 endpoint,
  Linux GPU target deferred to Phase 4; `ask_project` name retained;
  SQLite canonical; global scope = machine facts only, lessons
  deferred; no dense vectors in Phase 1.
- **#5–#13 Phase 0.** Isolated Bun provision (one disclosed first
  attempt into the pre-existing real `~/.bun`, isolated re-provision
  used for all baseline work; host `~/.claude-mem` untouched),
  `bun install`, typecheck PASS, build PASS, OpenCode 288/288 PASS,
  fast lane FAIL: 20,188 pass / 521 skip / **706 fail** / 21,715.
  Write-path inventory, OpenCode capability matrix, 8104 probes
  (`content: null` at max_tokens 16/64/256, non-null at 512/1024;
  `response_format` → 400; the embeddings route → 404), zvec-grep probe
  (daemon+MCP present, no pinnable CLI), verbatim v1 §1 fixture.
  Verifier approved the deliverables (#15) while recording that gate
  item 1 **failed** — approval verified the record, it did not pass
  the gate.
- **#17/#23/#26–#28 Gate triage.** Fast-lane failures accepted as
  recorded baseline debt under a narrowed gate (typecheck + build +
  OpenCode 288 + new Glimmer tests + individually re-run touched
  suites). Advisor required per-task touched-suite enumeration; the
  Appendix B re-parse (80-line window) superseded the coordinator's
  coarse #23 counts for the record (other/unknown 97 + 1 unnamed, not
  1), while agreeing on the decision-relevant facts: sqlite and
  worker/http suites all EBUSY / zero other, OpenCode zero failures.
  The daemon PID 65668 spawned by the test lane was stopped by the
  coordinator after command-line verification.
- **#31–#38 Task 2, contracts + endpoints.** Verifier requested
  changes: **R2.1** — `parseDecisionResult` accepted unknown score
  keys and out-of-range values (`{"banana":999}`, `{"decision":-5}`).
  Fixed in #36 (keys must be `InfoFunction`, values in [0,1], else
  `invalid_scores`); re-verified by direct execution (#37). Endpoints:
  25 pass / 0 fail.
- **#39–#46 Tasks 3–4, store + capture.** Store approved (#44) after
  executed probes (scope isolation, project > global, idempotent
  replay without double-reinforce, atomic rollback, immutability
  triggers). Capture: **R4.1** — `ingest.ts:43` used `??` on a
  `void`-returning `recordDrop`, double-counting drops when an
  accumulator was injected; fixed to
  `(deps.accumulator ?? captureAccumulator).recordDrop(...)` (#43),
  re-verified by execution (#46). Capture 42/0, OpenCode 288/0.
- **#49–#50 Task 5, brain loop.** 13 pass / 0 fail (incl. guarded
  live smoke, `committed=1`). Probes confirmed the correction
  override survives a decision-head outage and assistant-actor
  correction text never overrides.
- **#53–#55 Task 6, freshness + ask.** 18 pass / 0 fail / 107 expects
  (incl. live smoke). Dive probe confirmed `.env` skipping and
  symlink-escape containment.
- **#57–#58 Task 7, integration.** Typecheck (root+viewer) PASS;
  build PASS with only `worker-service` and `mcp-server` bundles kept;
  21 Glimmer files individually 130 pass; OpenCode 288/0; touched
  suites individually green. The operator doc was verified against
  the implementation with one nonblocking imprecision: it claimed
  LLM-down yields typed `unavailable` from `ask_project`, whereas
  `src/services/glimmer/ask/ask-service.ts` degrades synthesis failure
  to `partial`/`unknown` (corrected in `../../glimmer-operator.md` by
  @swarm-docs in this documentation pass, after re-reading
  `src/services/glimmer/ask/ask-service.ts` lines 73-211).
  **Integrated flake found in the verifier's recount** (#58/#60):
  `store-sqlite` 14/1 and `freshness-service` 5/2 in the loop run,
  both green on immediate rerun — same-millisecond
  `getClaimCurrent` tie-break collision in the test helpers.
- **#61–#66 Flake fixes, approved.** `@freshness-ask` #61 rewrote the
  helper with unique subjects/ids and exact-statement identification
  (7 pass, 3 consecutive runs) — approved #63.
  `@sqlite-store` #62 made `getClaimCurrent` a documented total order
  (scope precedence > `updated_at` > revision > claim-id DESC) and
  identified claims deterministically in the helper, adding 2
  determinism tests (store suites 24 pass, 3 consecutive runs, +
  brain consumer 12/0) — approved #65. A full 21-file recount after
  these fixes (expected 132) and the final integrated review are
  still outstanding; see `tasks.md` T1. The verifier did **not** re-run `npm run build` (read-only
  review; bundle evidence is diff/marker/subprocess corroboration).

## Chronology — Phase 2 Step A (2026-12-25, swarm `sw_2224a9ab`)

Same isolated environment as Phase 1 (phase0-home Bun 1.5.0,
`HOME`/`USERPROFILE` pointed there, `BUN_INSTALL` unset), unless a
limitation is stated. Local/guarded-live checks only — not production
evidence. Board posts below are in `sw_2224a9ab`.

- **#1–#5 Planning, advisor objections, decision #4, contract #5.**
  Advisor #3 verified the checkout and probed `:4000` live
  (choice + predicate answers, `output_tokens` 0, ~0.2–0.27 s; chat
  completions 404 by design) and objected to four unpinned points.
  Coordinator locked all four in decision #4: (1) default-on
  decisions-primary when Glimmer is enabled (3000 ms timeout,
  typed-only fallback, opt-out `GLIMMER_DECISION_TYPE=generative`);
  (2) relation/route wire vocabulary = contract vocabulary, a
  recorded deviation from the brief; (3) `explicit_correction`
  asked but excluded from `scores` and from the action;
  (4) config type `decisions`|`generative-llm`, threshold default
  0.5, timeout default 3000 ms, invalid env fails fast, `HttpDecisionEndpoint`
  retired with baseUrl + `/decisions` semantics. Sequencing: task 8
  alone, then tasks 9/10 in parallel, then gates.
- **#6–#14 Task 8, decisions client.** Approved #13 after verifier
  changes **R1.1** (`explicit_correction` was name-checked but never
  type/range-validated; fixed by validating and discarding its
  probability) and **R1.2** (incomplete choice probability sets and
  a confidence fallback were accepted; fixed by requiring exact
  probability-set equality and removing the fallback). Result:
  `decisions.test.ts` 19 pass, guarded `decisions-live.test.ts` 2 pass
  with real assertions vs `:4000`.
- **#15–#19 Task 9, fallback + composition.** `FallbackDecisionEndpoint`
  falls back only on `instanceof DecisionError`; untyped and
  non-decision throws propagate with no fallback call. Approved #18
  (fallback 14, composition 4, brain regression 2; regressions and
  typecheck green). Composition wires decisions-primary by default,
  generative-only on opt-out, preserving fake-head injection; the
  operator doc's decision section was updated here.
- **#16, #20–#27 Task 10, shadow harness.** Approved #26 after
  **R4.1**: confusion-table separator rows had 7 cells against
  6-cell headers (runner.ts), so the three matrices would not render
  as GFM tables. Fixed to `order.length + 2` cells, a cell-count
  assertion added, report regenerated (#25). Headline (regenerated
  report): N=28, decisions 28/28 ok, 285/311 ms, accuracy 71.4%,
  mean Jaccard 0.533, `PROCESS` over-predicted 21/28; generative
  4 ok / 24 typed `null_content` failures, agreement 75.0% at n=4.
  The 8104 `null_content` pattern was confirmed as endpoint behaviour,
  not a harness bug. Shadow is report-only; no thresholds changed.
- **#28–#33 Task 11, integration gates.** Approved #31: typecheck
  (root + viewer) and `npm run build` exit 0; all 28 Glimmer files
  run individually 191 pass / 0 fail / 1045 expects (live files ran
  with real assertions, no skip-if-down taken); touched suites
  individually 416 pass (OpenCode 288, context-session-start 90,
  sqlite pair 19, mcp/server spots 7, brain-loop 12 in the Glimmer
  loop). Kept bundles `worker-service`/`mcp-server` only (hashes and
  marker counts in `../../glimmer-phase2a-gates.md`); six churn
  bundle paths restored. Verifier did not re-run the build (mutating)
  and did not live-exercise the built `worker-service` bundle — those
  remain the stated limits. No `src/` edits in the gate.

## Deviations from plan (all disclosed in handoffs)

- Supersede is a follow-up commit, not same-transaction (store
  requires the superseding claim to exist first).
- Evidence excerpts are hashed only; no excerpt text persists.
- Branch/checkout scope kinds normalize to project/global (envelope
  has no branch).
- Dependency registry is in-memory (no `BrainStore` dependency-write
  method); only eligibility outcomes persist.
- MCP `ask_project` proxies to the worker over HTTP because the Node
  MCP bundle cannot load `bun:sqlite`.
- `resolveProject` runs up to 5 synchronous git spawns per capture
  event with no per-cwd cache (noted by verifier #41; no cache added).
- No cache was added to `src/services/glimmer/capture/project-resolution.ts` (task 7
  found none needed for the gate).
- Phase 2 Step A: relation/route use contract vocabulary
  (`RELATION_KINDS + NONE` / `ROUTE_KINDS`) instead of the brief's
  8-label relation choice and 5-predicate route — recorded deviation,
  decision #4 (2).
- Phase 2 Step A: `explicit_correction` is a 15th question but is
  validated and discarded, never in `scores` or the action (decision
  #4 (3)); the shadow harness reports its raw probability separately.
- Phase 2 Step A: `HttpDecisionEndpoint` retired; decision `baseUrl`
  changed from provisional full URL to base + `/decisions`, and env
  `generative` maps to contract type `generative-llm` (decision #4 (4)).
- Phase 2 Step A: the shadow decisions side makes 2 calls per event
  (classify + raw capture), so its token/call counts are not
  directly comparable to the generative side's single call.

## Reproducing the gate evidence

From `glimmer-memory/`, with the isolated Bun 1.5.0 binary and
`HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA` pointed at the temp
phase0 home and `BUN_INSTALL` unset:

```sh
npm run typecheck        # root + viewer
npm run build            # regenerates plugin/**; restore churn bundles
bun test <14 tests/integrations/opencode-*.test.ts>   # 288 pass
# each Glimmer file individually, e.g.:
bun test tests/glimmer/store-sqlite.test.ts
bun test tests/glimmer/section1-e2e.test.ts
```

The full fast lane (`npm test`, ~21 min) was run once at Phase 0 and
is **not** part of the Phase 1 gate; its failures are enumerated in
`../../glimmer-phase0-report.md` Appendix A. Live 8104 smoke tests are
guarded (skip if the endpoint is down) and use synthetic prompts only.

Phase 2 Step A gate commands (same isolated environment):

```sh
bun test src/services/glimmer/endpoints/decisions.test.ts   # 19 pass
bun test tests/glimmer/fallback.test.ts                    # 14 pass
bun test tests/glimmer/shadow.test.ts                      # 17 pass
bun src/services/glimmer/shadow/run.ts                     # regenerates ../../glimmer-shadow-phase2a.md
npm run typecheck   # root + viewer, exit 0
npm run build       # exit 0; restore churn bundles per gates §1.1
# every tests/glimmer/*.test.ts and src/services/glimmer/endpoints/*.test.ts individually: 191 pass
```

Full per-file evidence is in `../../glimmer-phase2a-gates.md`.
