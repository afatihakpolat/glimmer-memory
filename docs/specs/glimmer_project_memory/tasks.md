# Glimmer project memory — tasks

Status as of 2026-12-25. All seven Phase 1 implementation tasks are
**done and individually approved** by the verifier (swarm
`sw_73b57c85`, board #15, #37, #44, #46, #50, #54, #58). All four
Phase 2 Step A tasks are **done and individually approved** in swarm
`sw_2224a9ab` (tasks 8–11: #12/#13, #17/#18, #25/#26, #29/#31).
The OpenCode completion continuation (swarm `sw_11e51b9a`, tasks
19–21: live smoke, live section-1 with F1/F2 fixes, final gates) is
also **done and individually approved** (#13/#14, #16/#17, #20/#21).
The pre-daily hardening mission (swarm `sw_1ed6cd0e`, units 22–27:
benchmark baseline, defect fixes A/B, deep live matrix, findings
fixes, final gates + rerun) is also **done and individually
approved** (#20, #25, #30, #38, #52, #63). The Glimmer dashboard
mission (swarm `sw_6d241b95`, units 28–30: backend data routes,
Viewer Glimmer section, final gates) is also **done and
individually approved** (#12, #17 after the R2.1 repair, #22).
The verifier-ablation mission (swarm `sw_5b97bd85`, units
31–33: ablation harness + live run, verifier-off default +
`gemini-embedding-2`, final gates) is also **done and
individually approved** (#13, #19, #23).
There are **no open implementation tasks** in any of the six
swarms. The remaining work is the coordinator-requested final
integrated review, the fork-only commit decision for the
verifier-ablation work, and deferred phases/findings. Do not reopen
completed tasks except on a new verifier finding.

## Open — next acceptance gate

- [ ] **F1. Final integrated review (coordinator to request).** The
  Phase 1 recount portion is covered by the Phase 2 Step A gate:
  all 28 Glimmer files run individually green (191 pass / 1045
  expects), including the previously flaky `store-sqlite` (17) and
  `freshness-service` (7), with typecheck (root + viewer) and build
  exit 0 (`../../glimmer-phase2a-gates.md` §1, §3; approved #29/#31).
  The current-tree recount is the continuation gate in
  `sw_11e51b9a`: 41 Glimmer files (263 pass / 1,445 expects) + 24
  touched files (522 pass / 2,154 expects) = 65 files, 785 pass /
  0 fail, typecheck (root + viewer) and build exit 0
  (`../../glimmer-opencode-completion-gates.md`; approved #20/#21).
  The current-tree recount is the hardening gate in `sw_1ed6cd0e`:
  48 Glimmer files (342 pass / 1,764 expects) + 24 touched files
  (522 pass / 2,154 expects) = 72 files, 864 pass / 0 fail,
  typecheck (root + viewer) and build exit 0
  (`../../glimmer-hardening-gates.md`; approved #63), with the
  F1 real-session reproof PASS. The dashboard recount is the
  gates in `sw_6d241b95`: 50 Glimmer files (366 pass / 2,032
  expects) + 17 touched files (406 pass) + browser suites
  (45 pass / 1 pre-existing harness artifact) = 817 pass / 1
  fail, typecheck and build exit 0
  (`../../glimmer-dashboard-gates.md`; approved #22). The
  verifier-ablation recount is the gates in `sw_5b97bd85`:
  typecheck:root + build exit 0, 24 touched files 206 pass /
  0 fail, §4 rerun under verifier-off + `gemini-embedding-2`
  (`../../glimmer-verifier-gates.md`; approved #23). What
  remains is the verifier's integrated review of Phase 1 +
  Phase 2 Step A + the continuation + hardening + the
  dashboard + the verifier ablation together. Do not mark any phase finally approved
  until that review happens. Background: the flake fixes were
  `@freshness-ask` #61 (approved #63) and `@sqlite-store` #62
  (total-order `getClaimCurrent`, approved #65, swarm
  `sw_73b57c85`).

## Deferred / known limitations (not Phase 1 blockers)

- [ ] **T2. Full fast-lane baseline debt.** 706 failures at the Phase 0
  baseline (Appendix A; Appendix B categorization: EBUSY 475,
  mock-leakage 88, mkdir 34, other/unknown 97 + 1 unnamed, timeout 7,
  platform 2, missing-executable 1, env-leak 1). Accepted by decision
  #17/#28; repair deferred to Phase 5 / Linux re-baseline. The narrowed
  gate (#23) remains binding: touched suites individually baselined,
  `work-product-push-options` outside the waiver unless baselined.
- [x] **T3. Guarded live section-1 variant — done in the
  continuation.** `tests/glimmer/section1-live-real.test.ts` runs
  the §1 scenario against real `:4000` decisions + `:8104` LLM
  (no fakes), incl. restart-repeat citation equality and
  ask-pollution `3→3`; approved #16/#17 in `sw_11e51b9a`. Evidence:
  `../../glimmer-live-section1.md`. The deterministic
  `section1-e2e.test.ts` remains the offline gate.
- [ ] **T4. Phase 2+ scope:** Codex/Claude Code adapters,
  branch-scoped claims, dependency persistence via a `BrainStore`
  dependency-write method, embeddings (Phase 3), PostgreSQL adapter
  only on measured triggers, Linux hardware target (Phase 4),
  cross-project lessons layer (off in Phase 1). Each needs its own
  acceptance criteria before implementation. (The real System-1
  decision service landed as Phase 2 Step A, done below; further
  Step A follow-ups are T6.)
- [ ] **T6. Phase 2 Step A follow-ups (not blockers):** decide any
  shadow-based promotion/threshold change on a larger sample than
  N=28 with a reliable generative head — the current report is
  report-only and agreement is computable only at n=1–4; gain live
  evidence for `classifyRelation`/`routeQuestion` wire shape (mock
  only today); revisit contract-vocabulary relation/route when
  `classifyRelation` gains a production caller; improve 8104
  `null_content` reliability or fallback viability is limited when
  both heads fail (brain-loop correction override is the remaining
  safety path).
- [ ] **T5. Operational follow-ups recorded in the operator doc:**
  `ask_project` requires the Bun worker (else typed `unavailable`);
  dependency registrations do not survive a worker restart;
  `PollWatcher` watches the first resolved checkout only.
- [x] **T7. Stale checkout implementation claim post-merge — done
  in hardening unit 23** (approved #25): fingerprint-change
  invalidation for checkout-scoped claims (idempotent
  `freshness-invalidate` commit; unchanged-fingerprint rebase is
  the negative control). Residual live proof still open: the live
  matrix R5 seeded no impl claim, so the live path is unproven
  (`../../glimmer-hardening-gates.md` §7.6; runbook §7).
- [x] **T8. `DependencyStore` fold-in into `contracts` — done in
  hardening unit 23** (approved #25): dependency types and
  `registerDependency`/`listDependencies` moved into `BrainStore`;
  `store/types.ts` is re-export-only; the `Partial<>` sniff in
  `FreshnessService` was removed.
- [x] **T9. Embeddings backfill + zvec served-shape evidence —
  done in hardening units 24/26/27** (approved #30, #52, #63):
  leased, idempotent embeddings backfill for committed claims;
  synthesis repair-retry-once; zvec production path serves
  (`found=[20]`, `servedBy: zvec`) after the D5 extractor fix.
  Residual: brain-02 supersession still NO and ask/brain rerun
  regressions remain open findings (`../../glimmer-hardening-gates.md`
  §7.3–§7.5).
- [ ] **Hardening findings (gates §7, no `src/` scope in unit 27):**
  stale benchmark §0/§6/§8 renderer narrative (`found=[]` vs raw
  `found=[20]`); `ask-live` 5 s bun timeout vs 30 s endpoint
  timeout; ask correctness/latency regression with
  `embedding_unavailable` rows; brain precision worsening
  (5/9 → 5/13); F1 claim dropping the "why". Each needs its own
  reviewed fix unit; do not treat the individual approvals above
  as fixing these.
- [ ] **T10. Commit the verifier-ablation tree.** Work through
  the dashboard is committed (HEAD `5e13d2349`); the
  verifier-ablation work (`sw_5b97bd85`, units 31–33) is still
  uncommitted on `feature/glimmer-project-memory`, verified
  at the verifier gates (`../../glimmer-verifier-gates.md`).
  Commit only to OUR fork
  (`afatihakpolat/glimmer-memory`); never push upstream or open
  a PR. The `runtime-visibility` MCP spot suite named in the
  gates task was not found in the tree (re-searched at the
  hardening gates, still absent) and its Phase-1 coverage is not
  re-proven — re-locate or drop the name before citing it again.
- [ ] **Verifier findings carried forward (no `src/` scope in
  units 31–33):** brain-02 supersession is nondeterministic
  under both modes (ablation `off` 2/2, unit 33 §4 rerun
  under `off` NO — gates §5, not a code defect); `runner-brain.ts`
  made-up checkout ids scope intent claims to a non-registered
  checkout so `embedAfterCommit` misses (fixed only in
  `runner-brain-ablation.ts`); embedding backfill drain
  unmeasured (startup limit 100/run, fire-and-forget); no
  wiring test asserting the composed `verifierMode: 'off'`
  pin; ask/§5 numbers not comparable to the v4 baseline after
  the embedding switch. Each needs its own reviewed unit.
- [ ] **T11. Persist claim `type` (dashboard follow-up).** The
  dashboard filters on `predicate` because claim type is
  validated at write time but never persisted (decision:
  `../../decisions/2026/12/decision_glimmer_dashboard_20261225.md`
  decision 1). Persisting `claim_type` would need schema v5
  (`memories` + `memory_versions`), `Claim` /
  `CreateClaimInput` changes in the frozen `contracts.ts`,
  create/revise/supersede threading, and backfill of existing
  rows as unknown/null. Needs its own acceptance criteria
  before implementation; the predicate filter stays until then.
- [ ] **Dashboard findings (gates §8, no `src/` scope in
  unit 30):** pre-existing `viewer-app-wiring` 1024 px
  harness artifact (`innerWidth` 1002 under the
  Playwright-Chromium binary; legacy-only test, not a
  dashboard defect); served ask used the deterministic
  `synthesis_fallback` (retrieval and citations worked);
  `GlimmerRoutes` / `GlimmerApp` identifiers do not survive
  minification, so bundle checks must use functional strings;
  `/api/health` `glimmer` counters are lazy (appear after
  first runtime use; the capability bit is present from
  boot). None blocks the dashboard.

## Done (evidence links — do not re-do)

- Phase 0 remainder: `../../glimmer-phase0-report.md` +
  `../../../tests/glimmer/fixtures/section1-scenario.md` — approved #15.
- Contracts + endpoints: `src/services/glimmer/{contracts,config}.ts`,
  `endpoints/` — approved #37 after R2.1 fix (#36).
- SQLite store: `src/services/glimmer/store/` — approved #44.
- OpenCode capture: `src/services/glimmer/capture/` + wiring — approved
  #46 after R4.1 fix (#43).
- Brain loop: `src/services/glimmer/brain/` — approved #50.
- Freshness + ask: `src/services/glimmer/{freshness,ask}/` — approved #54.
- Integration: `src/services/glimmer/index.ts`, routes, MCP wiring,
  operator doc, section-1 E2E — approved #58 (individual review).
- Integrated flake fixes: freshness helper #61 (approved #63),
  store tie-break + helper #62 (approved #65). Full recount done in
  the Phase 2 Step A gate (#29/#31); final integrated approval still
  pending F1.
- Phase 2 Step A, swarm `sw_2224a9ab`: decisions client (task 8,
  approved #12/#13 after R1.1/R1.2 strict-validation fixes);
  fallback + composition + operator doc (task 9, approved #17/#18);
  shadow-compare harness (task 10, approved #25/#26 after R4.1
  confusion-table separator fix); integration gates (task 11,
  approved #29/#31 — typecheck/build exit 0, 28 Glimmer files
  191 pass individually, touched suites 416 pass, kept bundles
  `worker-service`/`mcp-server` only, 6 churn paths restored).
  Evidence: `../../glimmer-phase2a-gates.md`,
  `../../glimmer-shadow-phase2a.md`.
- OpenCode completion continuation, swarm `sw_11e51b9a` (tasks 19–21,
  all individually approved): live inventory + real `opencode run`
  smoke + flag-off rollback (task 19, approved #13/#14 after
  verifier R1.1/R1.2 doc-evidence corrections — evidence:
  `../../glimmer-live-opencode.md`, capture claim
  `f24d2d39-46f6-4205-b7af-ed2d31cdb735`; F1/F2 defects found, not
  fixed, in that task); F1 flush barrier + F2 ask-pollution guards
  and live section-1 on real `:4000`/`:8104` (task 20, approved
  #16/#17 — evidence: `../../glimmer-live-section1.md`, claims
  `c3263646…`/`f3eb0bf6…`/`3c4c4baf…`); final gates (task 21,
  approved #20/#21 — evidence:
  `../../glimmer-opencode-completion-gates.md`, 65 files / 785 pass
  / 0 fail). Live-verification isolation matrix recorded in
  `../../decisions/2026/12/decision_glimmer_opencode_live_verification_20261225.md`.
  Final integrated approval still pending F1 above.
- Pre-daily hardening, swarm `sw_1ed6cd0e` (units 22–27, all
  individually approved): benchmark baseline N=115 + rerun
  (unit 22, approved #20 after R1.1/R1.2; evidence:
  `../../glimmer-benchmark-opencode.md` and snapshot
  `../../glimmer-benchmark-baseline.md`); T8 fold-in + T7
  invalidation (unit 23, #25); synthesis repair-retry + leased
  embeddings backfill (unit 24, #30); deep live matrix R1–R8
  (unit 25, #38; evidence: `../../glimmer-live-matrix.md`);
  findings fixes D1–D7 + benchmark proposals (unit 26, #52 after
  R6.1/R6.2 repairs); final gates + rerun (unit 27, #63; evidence:
  `../../glimmer-hardening-gates.md`, 72 files / 864 pass,
  F1 reproof PASS). Daily-enable runbook written, **not executed**
  (`../../glimmer-daily-enable-runbook.md`). Sequencing and
  benchmark pins recorded in
  `../../decisions/2026/12/decision_glimmer_predaily_hardening_20261225.md`.
  Final integrated approval still pending F1 above.
- Glimmer dashboard, swarm `sw_6d241b95` (units 28–30, all
  individually approved): backend data routes — dashboard
  read port + `SqliteBrainStore` read methods, new
  `GlimmerRoutes.ts`, health capability bit, `checkout_id`
  ask resolution (unit 28, approved #12 — store 14 pass +
  routes 10 pass, 268 expects); Viewer Glimmer section —
  capability-gated `App` split, `legacy-viewer.tsx`
  byte-identical, Overview / Claims + detail drawer / Ask /
  Scopes (unit 29, approved #17 after verifier R2.1 on the
  in-app `hashchange` redirect, repaired #16 — 7 browser
  tests, 42 expects); final gates (unit 30, approved #22 —
  50 Glimmer files 366 pass, touched 17 files 406 pass,
  browser 45 pass / 1 pre-existing artifact, combined
  817 pass / 1 fail, 3,704 expects; kept bundles
  `worker-service.cjs` + `viewer-bundle.js`, `mcp-server.cjs`
  byte-identical, host bookends identical). Evidence:
  `../../glimmer-dashboard-gates.md`; decision:
  `../../decisions/2026/12/decision_glimmer_dashboard_20261225.md`;
  operator section in `../../glimmer-operator.md`.
  Final integrated approval still pending F1 above.
- Verifier ablation, swarm `sw_5b97bd85` (units 31–33, all
  individually approved): ablation harness + live run (unit
  31, approved #13 — `verifierMode` full/off/selective,
  10 new frozen fixtures, 20 × 3 live runs, preregistered
  gate FAILED for both `selective` and `off`, recommendation
  keep full; evidence `../../glimmer-verifier-ablation.md`);
  verifier-off default + `gemini-embedding-2` (unit 32,
  approved #19 — owner override #14, decision appendix
  appended to the ablation report); final gates (unit 33,
  approved #23 — typecheck:root + build exit 0, 24 suites
  206 pass, §4 rerun under the new defaults, host bookends
  identical; evidence `../../glimmer-verifier-gates.md`).
  Decision:
  `../../decisions/2026/12/decision_glimmer_verifier_off_20261225.md`;
  operator Brain pipeline section in
  `../../glimmer-operator.md`. Final integrated approval
  still pending F1 above.
