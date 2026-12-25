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

## Chronology — OpenCode completion continuation (2026-12-25, swarm `sw_11e51b9a`)

Continuation of the previous mission (interrupted when a live-install
sync killed host sessions); tasks 12–16 were done+approved there and
were not redone. Same isolated environment as above (phase0-home,
absolute Bun 1.5.0, `BUN_INSTALL` unset), plus the live-verification
isolation matrix recorded in
`../../decisions/2026/12/decision_glimmer_opencode_live_verification_20261225.md`
(alternate verified-free port 37877, isolated `CLAUDE_MEM_DATA_DIR` /
`GLIMMER_DATA_DIR`, env-only flag, trio-hash bookends, build before
smoke, no host re-sync). Board posts below are in `sw_11e51b9a`.

- **#3–#5 Planning.** Advisor #3 objected that the worker lifecycle /
  isolation matrix was unspecified (flag read from the worker process
  env at start; first starter wins; a flag-ON shared worker would
  invalidate the flag-OFF rollback) and that the synced host plugin
  could be stale. Coordinator adopted alternative (a) in #4 and
  pinned the acceptance detail in contract #5.
- **#7/#9/#13/#14 Task 19, live smoke.** Approved #14 after
  verifier changes **R1.1** (the F2 `conflict` response had no saved
  raw log — fixed by saving `ask-direct-conflict.log` verbatim in
  the driver dir) and **R1.2** (verdict-table timing parenthetical
  aligned with §5 mtimes). Evidence:
  `../../glimmer-live-opencode.md`. Real `opencode run` capture
  claim `f24d2d39-46f6-4205-b7af-ed2d31cdb735` verified in the
  isolated Glimmer DB; direct `POST /api/glimmer/ask` answered
  citing it and checkout claim `6e342112…`; flag-OFF rollback:
  tools/list 26 tools, `ask_project` absent, `search` present,
  OFF session `OFF-SMOKE-OK`. Two product defects were found and
  reported, not fixed: **F1** — in-session asks returned
  `partial`/`pending_correction` because the 2 s watermark poll
  (`ask-service.ts:230`, all buffered events at `index.ts:288`)
  raced the 30 s idle flush; **F2** — repeated ask sessions
  polluted capture (2 → 23 memories), later yielding `conflict`.
- **#16/#17 Task 20, F1/F2 fixes + live section-1.** Approved #17.
  F1: `AskServiceDeps.flushPending` + `flushDeadlineMs` (default
  120 s) — snapshot, race the injected flush against the deadline,
  timeout/failure degrades to `partial`/`pending_correction`; legacy
  watermark kept only when no `flushPending` is injected.
  Composition wires `accumulator.flushAll('manual')` and awaits
  only that call's `pendingFlushes`; `GlimmerRuntime.flushPending()`
  exposed for direct callers. F2: capture ingest drops
  `ask_project` tool events (`isAskProjectTool`, bare or
  `mcp__*__ask_project` trailing segment, counter
  `ask_project_tool`) and the brain loop guards ask-tool events and
  ask-instruction user prompts (`ask_self_reference`); declarative
  decision statements pass. Live `section1-live-real.test.ts`:
  1 pass on real `:4000`/`:8104` — decision
  `c3263646-48c0-40f0-a14d-e1198f02f769` (PostgreSQL), implementation
  `f3eb0bf6-edf1-4c9d-97ce-d640abe07c19`, SQLite-selected
  `3c4c4baf-0d89-449b-9e98-7e3fab0f30e6` superseding it;
  configured-vs-selected, worktree isolation, merge re-verify,
  history chain and restart-repeat citation signatures all exact;
  ask pollution memories 3→3. Evidence:
  `../../glimmer-live-section1.md`. Open gap (T7): the stale
  checkout implementation claim stays active post-merge.
- **#20/#21 Task 21, final gates.** Approved #21. Typecheck
  (root + viewer) and `npm run build` exit 0; kept bundles
  `worker-service`/`mcp-server` only, three churn bundles restored
  (`server-service`, `transcript-watcher`, `worker-dependencies`);
  dist plugin hash equal to host copy, so no re-sync. Every Glimmer
  file individually: 41 files, 263 pass / 0 fail / 1,445 expects.
  Touched suites individually: 24 files, 522 pass / 0 fail /
  2,154 expects (OpenCode lane 288 as expected). Combined 65 files,
  785 pass, 3,599 expects. Host bookends identical pre/post (plugin
  `1EEB165C…`, trio `2FB9E76B…`/`1D3D6F75…`/`A01563B4…`, ports
  free, GLIMMER key absent). Evidence:
  `../../glimmer-opencode-completion-gates.md`. Verifier re-ran
  spot suites and `section1-live-real` independently.

## Chronology — Pre-daily hardening (2026-12-25, swarm `sw_1ed6cd0e`)

Sequencing and benchmark pins were adopted from advisor #3 in
coordinator decision #5 (durable record:
`../../decisions/2026/12/decision_glimmer_predaily_hardening_20261225.md`).
Isolated environment as before (phase0-home, absolute Bun 1.5.0,
`BUN_INSTALL` unset); live work used the isolation matrix from the
continuation. No host sync, no shared `:4000`/`:8104` kills, no
deploy. Board posts below are in `sw_1ed6cd0e`.

- **#13/#20 Unit 22, benchmark baseline.** Approved #20 after
  verifier changes **R1.1** (superseded-claim scoring never fired
  for auto/current questions — extracted `scoreAskAnswer`, §3
  rows proven unchanged) and **R1.2** (§0 `freshness: fresh`
  contradicted the raw `possibly_stale` head — regenerated §0).
  Evidence: `../../glimmer-benchmark-opencode.md` (N=115 shadow,
  decisions 65.2% / generative 78.3%, agreement 56.5%; ask
  13/14; brain precision 5/9). Baseline snapshot preserved as
  `../../glimmer-benchmark-baseline.md` before the rerun.
- **#23/#25 Unit 23, T8 + T7.** Approved #25. `DependencyStore`
  folded into `contracts.ts` (`BrainStore extends
  DependencyStore`); `store/types.ts` re-export-only.
  Fingerprint-change invalidation for checkout-scoped claims via
  one idempotent `freshness-invalidate` commit (evidence digest
  only, no file contents); identical-fingerprint rebase stays
  active. Checkout scope is the persisted discriminator because
  `ClaimVersion` does not persist claim type — a documented
  superset (writer-local checkout kinds also qualify).
- **#28/#30 Unit 24, synthesis retry + embeddings backfill.**
  Approved #30. Synthesis retries exactly once on parse/schema
  failure only (content-free reason category; unavailable and
  semantic failures never retry). Leased, idempotent backfill
  for committed claims only, with a V4 `index_jobs` migration
  (lease/attempts/`job_key`, `done`→`completed`,
  `failed`→`dead`).
- **#36/#38 Unit 25, deep live matrix.** Approved #38 (report
  only; no `src/` edits). R2/R3/R7b/R7d pass; R5 pass-with-gap
  (T7 live path unproven, no impl claim seeded); defects D1–D7
  and gaps G1–G4 carried forward (combined-prompt drop, CodeMode
  pollution, worktree scope leak, decisions-down fallback,
  zvec `found=[]`, instruction claims, dive term filter).
  Evidence: `../../glimmer-live-matrix.md`.
- **#44/#51 Unit 26, findings fixes.** Approved #51 after
  verifier changes **R6.1** (quoted-assistant trust cap missed
  the assistant-actor brain-08 shape) and **R6.2**
  (`isInstructionClaim` over-broad — legitimate
  `open_source_project`/`search_index`/`run_tests` claims were
  dropped). D1 became sentence-level ask-instruction filtering
  (superseding the wholesale prompt drop noted above); D3 scopes
  non-primary-checkout intent to the checkout; D5 fixed the zvec
  extractor (`#N path:line-line` headers) so R8 passes live.
  Instruction table v2 (PROCESS vs INVESTIGATE) was kept on a
  subset with no INVESTIGATE-expected events — full-rerun
  evidence came in unit 27.
- **#61/#63 Unit 27, final gates + rerun.** Approved #63.
  Typecheck and build exit 0; kept bundles `worker-service` +
  `mcp-server` only. F1 real-session reproof PASS (combined
  prompt, ask `answered` citing claim `918e75d8…`). Benchmark
  rerun: agreement 65→80, decisions accuracy 75→85,
  INVESTIGATE recall 3/27→16/27; ask 13/14→12/14 with latency
  worse; brain precision 5/9→5/13, brain-02 supersession still
  NO; zvec production served. 48 Glimmer files (342 pass) + 24
  touched files (522 pass) = 72 files, 864 pass / 0 fail.
  Host bookends identical; nothing deployed. Evidence:
  `../../glimmer-hardening-gates.md`. Unfixed findings are
  carried in its §7 (benchmark renderer narrative, `ask-live`
  timeout fragility, ask/brain regressions, F1 "why" dropped).

## Chronology — Glimmer dashboard (2026-12-25, swarm `sw_6d241b95`)

Same isolated environment as the earlier swarms (absolute Bun
1.5.0 under the temp phase0 home, `HOME`/`USERPROFILE`
pointed there, `BUN_INSTALL` unset), unless a limitation is
stated. Local and guarded-live checks only — not production
evidence. Board posts below are in `sw_6d241b95`.

- **#3/#4/#5 Planning, decision, contract.** Advisor #3
  verified the checkout and objected to three unpinned
  points: a literal claim-`type` filter would fabricate
  data (type is validated at write time but never
  persisted); operator-wide listing vs fail-closed ask
  visibility, with no `cwd` in the dashboard; and
  unconditional legacy hooks/SSE in `App.tsx`. Coordinator
  #4 locked predicate-not-type, local operator view with
  viewer-origin guard and `checkout_id`-only ask, and a
  capability-gated top-level Viewer branch; #5 froze the
  contract (routes, query params, error shapes, ordering,
  store port). Decision record:
  `../../decisions/2026/12/decision_glimmer_dashboard_20261225.md`.
- **#9/#10/#12 Unit 28, backend.** Checkpoint first: the
  dashboard port (`src/services/glimmer/dashboard/`) plus
  `SqliteBrainStore` `listClaimsPage` / `getClaimDetail` /
  `getStats` / `listScopes` / `getCheckout`, proven by
  seeded store tests (14 pass, 198 expects) before routes.
  Then `GlimmerRoutes.ts`, health capability wiring, and
  `checkout_id` ask resolution. Approved #12 (24 dashboard
  tests, 268 expects; verifier probed flag-off no-creation,
  invalid/unknown shapes, foreign-origin 403, FTS current
  versions only, detail relations both ways).
- **#13/#15/#16/#17 Unit 29, Viewer UI.** Approved #17
  after verifier changes **R2.1**: the legacy-hash redirect
  only ran on route change, so an in-app `hashchange` to
  `#/sessions` (or unknown `#/glimmer/bogus`) left the
  legacy URL in place. Repaired #16 by resolving every hash
  in one `syncFromHash` on mount and on `hashchange`;
  regression test added (7 browser tests, 42 expects,
  verifier re-ran). Legacy extraction independently
  confirmed byte-identical modulo imports/header/export
  rename; mode gate, `checkout_id`-only ask, and drawer
  focus/Escape verified. Screenshots inspected by the
  worker predated the final `ClaimDetail.tsx` edit by ~23 s
  (stale for one empty-state wording; code verified by the
  verifier's live run instead).
- **#20/#22 Unit 30, final gates.** Approved #22. Typecheck
  (root + viewer) and `npm run build` exit 0; kept bundles
  `worker-service.cjs` (464C8971…) and
  `plugin/ui/viewer-bundle.js` (C4C0C5B4…), unrelated churn
  restored, `mcp-server.cjs` byte-identical (7718EAA3…).
  Served smoke on isolated port 37879: health capability
  true, stats/claims matched the 3-claim seed, served
  bundle hash = disk, ask via `checkout_id` returned
  `partial`/`synthesis_fallback` with 3 sources, unknown
  checkout 400, flag-off 503 with no DB created. Totals:
  50 Glimmer files 366 pass / 0 fail (2,032 expects), 17
  touched files 406 pass / 0 fail (1,419 expects), browser
  7 files 45 pass / 1 fail (253 expects) — combined 74
  file-runs, 817 pass / 1 fail, 3,704 expects. The sole
  failure is the pre-existing `viewer-app-wiring` 1024 px
  harness artifact (`innerWidth` 1002), not a dashboard
  defect. Host bookends identical pre/post. Evidence:
  `../../glimmer-dashboard-gates.md`. No `src/` edits, no
  commits, no host deploy/re-sync in this unit.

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
- Continuation: the ask flush barrier replaces the watermark poll
  as the default freshness gate; the legacy 2 s watermark remains
  only as a fallback for non-composition callers that inject no
  `flushPending`. This is a behaviour change, not a tuning tweak —
  pre-fix live-smoke evidence (`glimmer-live-opencode.md` §5) shows
  the old behaviour.
- Continuation: `ask_project` traffic is never claim evidence.
  Ask-instruction user prompts are dropped by the brain loop
  (`ask_self_reference`), so an ask phrased as a question cannot
  become a claim; genuine declarative decision statements are
  unaffected (mixed-batch test). Hardening unit 26 (D1) replaced
  the wholesale drop with sentence-level ask-instruction
  filtering: a declarative remainder is processed, and only a
  prompt with no remainder is dropped.
- Continuation: the gates build rebuilt `transcript-watcher.cjs`
  with transitive Glimmer markers but it is a non-delivery entry
  point, so its refreshed hash was discarded and the bundle
  restored to HEAD — a recorded judgement call in
  `../../glimmer-opencode-completion-gates.md` §2.1, not a
  marker-only rule.
- Dashboard: the brief's health-handler path
  `src/services/worker/http/Server.ts` does not exist; the
  capability field landed in `src/services/server/Server.ts`
  (`ServerOptions` + `/api/health` capabilities only).
- Dashboard: `value` is the stored object column as-is;
  eligibility `reason_code` is the free-text reason verbatim
  (no enum in the store); `stats.decisions` is `null` at
  store level and is filled from runtime counters at the
  route; `has_embedding` is model-scoped when a model is
  supplied (detail accepts any stored model). Viewer labels
  are local `Record`s copied from `contracts.ts` values
  with a sync-risk comment, because the viewer bundle
  cannot import server contracts.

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

Continuation gate commands (same isolated environment; live files
probe `:4000`/`:8104` first and skip with a reason when down,
fail loudly when up):

```sh
bun test tests/glimmer/ask-flush-barrier.test.ts   # 7 pass
bun test tests/glimmer/ask-pollution.test.ts       # 7 pass
bun test tests/glimmer/section1-live-real.test.ts  # 1 pass, real endpoints
npm run typecheck   # root + viewer, exit 0
npm run build       # exit 0; keep worker-service/mcp-server only
# every tests/glimmer/*.test.ts and src/services/glimmer/endpoints/*.test.ts
# individually: 41 files, 263 pass (continuation gates §3)
```

Full per-file evidence is in `../../glimmer-opencode-completion-gates.md`.

Dashboard gate commands (same isolated environment):

```sh
bun test tests/glimmer/dashboard-api-store.test.ts   # 14 pass
bun test tests/glimmer/dashboard-api-routes.test.ts  # 10 pass
CLAUDE_MEM_BROWSER_TESTS=1 bun test tests/ui/viewer/glimmer.browser.test.ts  # 7 pass
npm run typecheck   # root + viewer, exit 0
npm run build       # exit 0; keep worker-service.cjs + viewer-bundle.js only
```

Full per-file evidence is in `../../glimmer-dashboard-gates.md`.

## Chronology — Verifier ablation (2026-12-25, swarm `sw_5b97bd85`)

Same isolated environment as the earlier swarms (absolute Bun
1.5.0 under the temp phase0 home, `HOME`/`USERPROFILE`
pointed there, `BUN_INSTALL` unset), unless a limitation is
stated. Local and guarded-live checks only — not production
evidence. Board posts below are in `sw_5b97bd85`.

- **#3/#4/#5 Planning, pre-registration, contract.** Advisor
  #3 verified BrainLoop (`loop.ts` verifier → `admit()`, trust
  keyed on verdict) and objected that the granularity,
  skippable predicate, no-verifier semantics, numeric
  Unit-2 thresholds and fixture set were undefined before
  live runs. Coordinator #4 adopted all five verbatim:
  per-claim partition with one subset verifier call;
  `isVerifierSkippable` predicate (all evidence actors in
  `{user, tool}`, no explicit correction, no relation/
  supersede hint, no quoted-assistant text, type not
  `proposal`/`question`); synthesize `supported` through
  unchanged `admit()`; selective failure drops only the
  subset; new frozen `fixtures-brain-ablation.ts` without
  mutating the hashed `BRAIN_TRANSCRIPTS`. Unit-2 numeric
  gate: solid/high-trust pollution equality (zero
  tolerance), supersession on every pair, precision within
  one non-solid claim, and tokens −30% or paired p50 −15%;
  otherwise keep full. Contract #5 froze the single-owner
  surface (`brain/{types,loop,prompts}.ts`,
  `benchmark/**`, `verifier-mode.test.ts`, ablation report).
- **#9/#10/#13 Unit 31, ablation.** Approved #13 after
  independent verification, including a 3-transcript ×
  3-mode live rerun reproducing the gate outcome (abl-09
  selective/off commit both sides; brain-02 supersession
  FAIL in full/selective, PASS in off — mechanism differed
  between runs). `VerifierMode` defined once in
  `brain/types.ts` (default `'full'` at this stage);
  `isVerifierSkippable` + per-claim partition in
  `brain/loop.ts`; `prompts.ts` unchanged. Fixtures frozen
  and hashed before the live run (ablation
  `73c3d0ed…`, existing brain `85d3973a…` unchanged).
  Live: 20 transcripts × 3 modes, real `:4000`
  `gemini-decision-1` + `:8104` `muse-glimmer-1.5-30b` +
  `text-embedding-v4`, 0 batch errors. Headline micro
  precision/recall: full 42.3%/61.1%, off 41.4%/66.7%,
  selective 37.0%/55.6%; high-trust pollution 13/15/15;
  supersession 0/2, 2/2, 0/2; selective verifier tokens
  only −14%. **Preregistered gate FAILED for both
  `selective` and `off`**; worker recommended keep full.
  Defects found, unfixed: supersession broken in full and
  selective on both pairs; abl-09 mixed-contradiction
  commits both sides under selective/off; matcher
  object-substring artifacts on brain-05/06, abl-05/06;
  `runner-brain.ts` made-up checkout ids break
  `embedAfterCommit` (fixed only in the ablation runner).
  Checks: verifier-mode 16, brain-loop 12, findings-fixes
  31, fallback 2, section1-e2e 2, benchmark-metrics 13,
  typecheck:root exit 0.
- **#14/#16/#17/#19 Unit 32, owner override + embedding
  switch.** Coordinator #14 overrode the failed gate by
  owner decision: verifier off by default (precision within
  one claim, better recall, supersession 2/2 vs 0/2,
  paired latency −3,301 ms; accepted cost +2 high-trust
  pollution/20) and switched the embedding default to
  `gemini-embedding-2` (probed 3072d). Advisor #16
  required recording the fail not a pass, the dual-source
  drift risk, a full `BrainLoop` construction audit, and
  flagged the bundled embedding switch as confounding
  unit 33. Approved #19: default flipped
  (`loop.ts: config.verifierMode ?? 'off'`, composition
  pin in `index.ts`), `full`/`selective` retained, verdict-
  dependent tests pinned to explicit `'full'`, 5 new
  no-config default-off tests (all assert 0 verifier
  calls), `GLIMMER_DEFAULT_EMBEDDING_MODEL =
  'gemini-embedding-2'`, operator Brain pipeline section,
  Decision appendix appended to the ablation report
  (results untouched). Verifier noted one extra harmless
  `full` pin (12, not 11) and the operator doc's missing
  backfill limit-100 caveat (added in this docs pass).
  Checks: 14 suites individually green (incl. verifier-mode
  21 tests) including `embeddings-live` (3072 dims).
- **#20/#21/#23 Unit 33, final gates.** Approved #23.
  `typecheck:root` + `npm run build` exit 0; kept bundles
  `worker-service.cjs` and `transcript-watcher.cjs`
  (HEAD watcher bundle had zero glimmer markers — stale,
  pre-existing), `mcp-server.cjs` byte-identical, churn
  restored. `BENCH_ONLY=4` §4 rerun under the new
  defaults: 5/13 precision, 5/9 recall, pollution 8,
  brain-02 NO, p50/p95 3068/15050 ms — identical counts
  to pre-rerun HEAD §4; the brain-02 difference from the
  ablation `off` subset is writer nondeterminism (FTS
  related retrieval; embeddings post-commit only). 24
  suites individually 206 pass / 0 fail; live suites
  actually ran (`embeddings-live` 3072, `brain-live`
  committed=1, `section1-live-real` stages A–F).
  Host bookends identical. Verifier did not re-run the
  build or the benchmark rerun (mutating) and did not
  recheck DB-trio hashes; viewer typecheck excluded per
  brief. Evidence: `../../glimmer-verifier-gates.md`.
  No `src/` defects found; remaining gaps are in its §5
  (see `tasks.md`).

## Deviations added by the verifier ablation (all disclosed)

- The owner override ships a default that failed the
  preregistered gate — recorded as such in the decision
  record, not as a gate pass.
- `off` is set in two places (`BrainLoopConfig` default
  and the `index.ts` composition pin); both must change
  together. No wiring test asserts the composed mode.
- The embedding switch shipped in the same unit as the
  verifier flip, so unit 33 §4/ask numbers are not cleanly
  attributable; the embedding-independence argument is by
  code path, not by an isolation rerun.
- Selective mode measures partition + subset prompt, not
  pure verifier removal, and its failure isolation
  (subset-only drop) is a confound/benefit separate from
  verification.
- The unit 33 build kept `transcript-watcher.cjs`, which
  the continuation gates had restored as non-delivery
  churn — here the HEAD bundle carried no glimmer markers
  at all, so keeping the rebuilt bundle was the
  marker-correct choice.

Verifier gate commands (same isolated environment):

```sh
bun test tests/glimmer/verifier-mode.test.ts   # 21 pass
bun test tests/glimmer/brain-loop.test.ts      # 12 pass
bun test tests/glimmer/findings-fixes.test.ts  # 31 pass
npm run typecheck:root  # exit 0
npm run build           # exit 0; keep worker-service + transcript-watcher only
BENCH_ONLY=4 bun src/services/glimmer/benchmark/run.ts  # §4 rerun
```

Full per-file evidence is in `../../glimmer-verifier-gates.md`.
