# Glimmer project memory — tasks

Status as of 2026-12-25. All seven Phase 1 implementation tasks are
**done and individually approved** by the verifier (swarm
`sw_73b57c85`, board #15, #37, #44, #46, #50, #54, #58). All four
Phase 2 Step A tasks are **done and individually approved** in swarm
`sw_2224a9ab` (tasks 8–11: #12/#13, #17/#18, #25/#26, #29/#31).
There are **no open Phase 1 or Phase 2 Step A implementation tasks**.
The remaining work is the coordinator-requested final integrated
review and deferred phases. Do not reopen completed tasks except on a
new verifier finding.

## Open — next acceptance gate

- [ ] **F1. Final integrated review (coordinator to request).** The
  Phase 1 recount portion is now covered by the Phase 2 Step A gate:
  all 28 Glimmer files run individually green (191 pass / 1045
  expects), including the previously flaky `store-sqlite` (17) and
  `freshness-service` (7), with typecheck (root + viewer) and build
  exit 0 (`../../glimmer-phase2a-gates.md` §1, §3; approved #29/#31).
  What remains is the verifier's integrated review of Phase 1 +
  Phase 2 Step A together. Do not mark either phase finally approved
  until that review happens. Background: the flake fixes were
  `@freshness-ask` #61 (approved #63) and `@sqlite-store` #62
  (total-order `getClaimCurrent`, approved #65, swarm `sw_73b57c85`).

## Deferred / known limitations (not Phase 1 blockers)

- [ ] **T2. Full fast-lane baseline debt.** 706 failures at the Phase 0
  baseline (Appendix A; Appendix B categorization: EBUSY 475,
  mock-leakage 88, mkdir 34, other/unknown 97 + 1 unnamed, timeout 7,
  platform 2, missing-executable 1, env-leak 1). Accepted by decision
  #17/#28; repair deferred to Phase 5 / Linux re-baseline. The narrowed
  gate (#23) remains binding: touched suites individually baselined,
  `work-product-push-options` outside the waiver unless baselined.
- [ ] **T3. Guarded live section-1 variant.** Deterministic fakes are
  the gate and passed; the live-8104 section-1 variant was not run
  (#57). Optional only.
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
