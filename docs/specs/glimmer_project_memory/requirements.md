# Glimmer project memory — requirements

Status: Phase 1 implemented and individually verified on 2026-12-25;
Phase 2 Step A (System-1 decisions endpoint) implemented and
individually approved on 2026-12-25 (swarm `sw_2224a9ab`, tasks 8–11:
#12/#13, #17/#18, #25/#26, #29/#31); the OpenCode completion
continuation implemented and individually approved on 2026-12-25
(swarm `sw_11e51b9a`, tasks 19–21: #13/#14, #16/#17, #20/#21);
the Glimmer dashboard (Viewer section + `/api/glimmer` data
routes) implemented and individually approved on 2026-12-25
(swarm `sw_6d241b95`, units 28–30: #12, #17 after the R2.1
repair, #22); the verifier ablation and verifier-off default
implemented and individually approved on 2026-12-25
(swarm `sw_5b97bd85`, units 31–33: #13, #19, #23).
**No phase is final-integrated-approved** (see `tasks.md` F1). Base:
branch feature/glimmer-project-memory at
`862d55d36a6231c0e78bf5361e5359b354ccdf19` (v17.20.1); all work,
including the continuation, is uncommitted in the working tree.

This folder is the incremental Subfide-style owner for the Glimmer feature
only. The upstream claude-mem repo has no top-level documentation index,
handoff, cross-feature tasks file, or specs folder, so no whole-repo
migration was attempted.
Entry points, in order:

1. This feature folder: `requirements.md` (this file), `design.md`,
   `tasks.md`, `implementation-notes.md`.
2. Operator truth: [`../../glimmer-operator.md`](../../glimmer-operator.md)
   (flag, endpoint, data dir, verify, rollback, limitations).
3. Baseline/audit evidence: [`../../glimmer-phase0-report.md`](../../glimmer-phase0-report.md)
   (152 KB; Appendix A failure list, Appendix B categorization).
4. Upstream spec: `../../../../Glimmer-Scope-v2.md` at the workspace root
   (amendments 1–6 override conflicting body text; DRAFT header approval is
   recorded in the decision record, not by editing the spec).
5. Durable decisions: [`../../DECISIONS.md`](../../DECISIONS.md) —
   Phase 1 gate:
   [`../../decisions/2026/12/decision_glimmer_phase1_gate_20261225.md`](../../decisions/2026/12/decision_glimmer_phase1_gate_20261225.md);
   Phase 2 Step A:
   [`../../decisions/2026/12/decision_glimmer_phase2_decisions_endpoint_20261225.md`](../../decisions/2026/12/decision_glimmer_phase2_decisions_endpoint_20261225.md).
6. Phase 2 Step A evidence: shadow comparison
   [`../../glimmer-shadow-phase2a.md`](../../glimmer-shadow-phase2a.md)
   (generated, report-only) and integration gates
   [`../../glimmer-phase2a-gates.md`](../../glimmer-phase2a-gates.md).
7. Continuation evidence (`sw_11e51b9a`): live smoke
   [`../../glimmer-live-opencode.md`](../../glimmer-live-opencode.md),
   live section-1 [`../../glimmer-live-section1.md`](../../glimmer-live-section1.md),
   final gates [`../../glimmer-opencode-completion-gates.md`](../../glimmer-opencode-completion-gates.md),
   and the live-verification decision
   [`../../decisions/2026/12/decision_glimmer_opencode_live_verification_20261225.md`](../../decisions/2026/12/decision_glimmer_opencode_live_verification_20261225.md).
8. Dashboard evidence (`sw_6d241b95`): final gates
   [`../../glimmer-dashboard-gates.md`](../../glimmer-dashboard-gates.md),
   dashboard decision
   [`../../decisions/2026/12/decision_glimmer_dashboard_20261225.md`](../../decisions/2026/12/decision_glimmer_dashboard_20261225.md),
   and the dashboard section of
   [`../../glimmer-operator.md`](../../glimmer-operator.md).
9. Verifier ablation evidence (`sw_5b97bd85`): ablation report
   [`../../glimmer-verifier-ablation.md`](../../glimmer-verifier-ablation.md)
   (unit 31, with the unit 32 Decision appendix), final gates
   [`../../glimmer-verifier-gates.md`](../../glimmer-verifier-gates.md)
   (unit 33), and decision record
   [`../../decisions/2026/12/decision_glimmer_verifier_off_20261225.md`](../../decisions/2026/12/decision_glimmer_verifier_off_20261225.md);
   operator Brain pipeline section in
   [`../../glimmer-operator.md`](../../glimmer-operator.md).

Do not copy facts from (2)–(6) into this folder; link to them. Board posts
`#4`, `#17`, `#18`, `#23`, `#28` in swarm `sw_73b57c85` are the originating
records for the Phase 1 decisions, and posts `#3`–`#5`, `#12`, `#17`,
`#25`, `#29` in swarm `sw_2224a9ab` for Phase 2 Step A.

## Goals

- G1. Ask-only project memory: capture coding work, decide what is worth
  remembering, store versioned claims with evidence, and answer only when
  an agent asks via `ask_project`. No auto-injection into session start
  or context.
- G2. OpenCode first, client-agnostic core: one envelope, one project
  identity (common Git dir), one knowledge graph regardless of entry
  client; Codex/Claude Code follow in later phases.
- G3. Separate, flag-gated storage: a dedicated SQLite database, never
  read/written by the legacy `~/.claude-mem` store, and no dual-write
  when the flag is on.
- G4. Freshness over staleness: current answers must distinguish
  *selected* (decided) from *configured* (live file) state, re-check
  file/Git fingerprints before ranking, and say `unknown`/`partial` /
  `conflict` instead of inventing or silently picking a fact.
- G5. Pluggable local endpoints only: the decision head defaults to
  the System-1 decisions endpoint `http://127.0.0.1:4000/v1`
  (`gemini-decision-1`, Phase 2 Step A) with the generative head over
  `http://127.0.0.1:8104/v1` (`muse-glimmer-1.5-30b`) as typed-only
  fallback; the LLM head itself is configuration. No external fallback,
  no embeddings in Phase 1 (endpoint returns 404).

## Constraints (binding)

- C1. Flag `GLIMMER_PROJECT_MEMORY=1|true` (case-insensitive) enables
  Glimmer; anything else is legacy mode, byte-identical behaviour, and
  the composition root returns `null` creating nothing.
- C2. Capture interception happens **before** legacy persistence
  (write-path inventory W1/W14/W15, Phase 0 report §2). Live capture
  inputs are RAM-only and bounded; drops are counters only — no replay,
  backlog, retry store, or startup sweep (repo `../../../AGENTS.md` observer
  rules).
- C3. Never send `response_format` to the 8104 endpoint (it returns
  400). Parse and runtime-validate JSON from `content`. Reasoning-token
  floors: decider ≥ 512, writer/verifier/researcher ≥ 1024.
  `content: null` is a typed `LlmUnavailableError`, not a retry loop.
- C4. SQLite (WAL, `bun:sqlite`, FTS5) behind the frozen `BrainStore`
  interface in `src/services/glimmer/contracts.ts`. No dense-vector
  dependence in Phase 1; the embeddings table is schema-only.
- C5. One definition per visible state (`Record<State, …>` tables in
  `src/services/glimmer/contracts.ts`); no re-typed state values elsewhere.
- C6. Edit `src/` only; generated `plugin/**` bundles change only as
  output of `npm run build`. A source-only change is not shipped.
- C7. Scope is schema-level: `global` = machine/user facts only
  (cross-project lessons layer deferred/off in Phase 1), project >
  global precedence, global claims cited as global. Scope/checkout are
  resolved server-side from `cwd`, never from question text.
- C8. Evidence persistence is locator + digest only (event/session/
  `tool_use_id`, SHA-256 of a redacted ≤500-char excerpt). Raw
  transcripts and credentials are never persisted as evidence.
- C9. (Phase 2 Step A) The decisions client posts only to
  `{baseUrl}/decisions` — never `/chat/completions` — and never
  surfaces an HTTP error body (they echo request excerpts): errors are
  content-free typed codes only (`http_<status>`, `timeout`,
  `unavailable`, `invalid_*`). No event content is logged. Default
  timeout is 3000 ms and the function threshold is 0.5; invalid
  decision env values fail fast at config load.
- C10. (Phase 2 Step A) Fallback from the decisions endpoint to the
  generative head happens **only** on typed `DecisionError`-family
  failures; untyped or non-decision throws propagate without a
  fallback call. `explicit_correction` is asked but excluded from
  `scores` and from the action — the BrainLoop `actor: user`
  deterministic override remains the sole upgrade path.

## Acceptance criteria (Phase 1 gate as narrowed, #17/#23/#28)

Phase 1 acceptance is **not** a clean full fast lane (accepted baseline
debt, see decision record). It is:

- A1. `npm run typecheck` (root + viewer) exits 0.
- A2. `npm run build` exits 0; kept bundle changes contain the Glimmer
  wiring (`getGlimmerRuntime`, `ask_project`); unrelated esbuild churn
  restored and listed.
- A3. OpenCode adapter lane: 288 pass / 0 fail.
- A4. Every Glimmer suite passes **run individually** in an isolated
  HOME with the absolute Bun 1.5.0 binary and `BUN_INSTALL` unset from
  test children: 130 tests at the #57/#58 recount (endpoints 25, store
  22, capture 42, brain 13, ask+freshness 18, integration/section-1 10).
  The post-#58 flake fixes added 2 store determinism tests, so the
  next recount is expected at 132. Multi-file runs leak the
  process-wide accumulator/runtime singleton and are not the gate.
- A5. Touched legacy suites enumerated per task and re-run individually
  against the Appendix B baseline; any failure outside the categorized
  waiver blocks the handoff.
- A6. Section-1 deterministic gate (`tests/glimmer/section1-e2e.test.ts`):
  PostgreSQL → SQLite decision supersedes the old decision while the
  implementation claim is unchanged; ask distinguishes configured
  (live file) from selected (decision) and reports migration
  outstanding; experimental worktree vs main isolation; merge +
  driver-script re-verify; history cites the supersede chain; restart
  on the same DB repeats asks identically; a fake credential canary is
  absent from DB bytes and evidence.
- A7. Flag-on: the MCP tools/list result is exactly `[ask_project]`; legacy
  recall tools are refused content-free; SearchRoutes injection
  endpoints return empty/no-injection responses. Flag-off: legacy
  registry and behaviour unchanged.
- A8. No-injection startup: plugin core suppresses semantic/memory
  context before fetch when the flag is on.

## Acceptance criteria (Phase 2 Step A, decision #4 / contract #5)

Individually approved per task (`#12/#13`, `#17/#18`, `#25/#26`,
`#29/#31`); final integrated approval still pending. Local and guarded
live checks only — not production evidence.

- A9. `DecisionsDecisionEndpoint` implements `DecisionEndpoint` via
  one `POST {baseUrl}/decisions` call for `classifyEvent`: a choice
  over the four `DECISION_ACTIONS`, 13 predicates (one per
  `InfoFunction`), plus an `explicit_correction` predicate, in frozen
  order under instruction-table `v1`. `scores` carries the 13 predicate
  probabilities only; `functions` are those at/above the configured
  threshold, in `INFO_FUNCTIONS` order; `schema_revision` stays 1.
  Malformed answers (name-set/length, duplicates, refusals, unknown
  choices, missing/NaN/out-of-range probabilities, incomplete choice
  probability sets) reject with typed, content-free errors.
- A10. `classifyRelation` is a choice over `RELATION_KINDS + NONE` and
  `routeQuestion` a choice over `ROUTE_KINDS` (contract vocabulary, a
  recorded deviation from the brief's relation/route shapes — no
  invented mapping tables). `requestDecisions()` exposes raw answers
  (including `explicit_correction`) for the shadow harness.
- A11. `FallbackDecisionEndpoint` routes primary-first and falls back
  only on `DecisionError`-family failures, with a codes-only
  `getCounters()` snapshot (`primary_ok`,
  `primary_typed_fail_by_code`, `fallback_ok`, `fallback_fail`).
  Composition: type `decisions` (default) wires decisions primary +
  generative fallback; type `generative-llm` (env `generative`) is
  generative-only. Invalid env fails fast. The brain-loop correction
  override still commits a user correction when both heads are down.
- A12. Shadow-compare harness (report-only, no threshold/promotion
  change) replays 28 synthetic events through both heads and records
  agreement, per-action confusion, latency p50/p95 and call/token
  counts, quoting instruction-table `v1` and small-N/wording caveats.
  Headline (regenerated report, #25): decisions 28/28 ok, 285/311 ms,
  accuracy 71.4%, mean Jaccard 0.533, over-predicts `PROCESS` (21/28);
  generative 4 ok / 24 typed `null_content` failures, agreement 75.0%
  at n=4 — not a quality signal.
- A13. Integration gates: `npm run typecheck` (root + viewer) and
  `npm run build` exit 0; all 28 Glimmer test files run individually
  pass (191 pass / 1045 expects), touched suites individually pass
  (OpenCode 288 + 128 other = 416), and the kept bundles
  (`worker-service`, `mcp-server`) contain / do not contain decisions
  wiring as recorded in
  [`../../glimmer-phase2a-gates.md`](../../glimmer-phase2a-gates.md).
  Six churn bundle paths were restored and listed there.

## Acceptance criteria (OpenCode completion continuation, `sw_11e51b9a`)

Individually approved per task (#13/#14, #16/#17, #20/#21); final
integrated approval still pending. Local live checks only, under the
isolation matrix in the decision record above — not production
evidence. A13's counts are the Phase 2 Step A gate; A16 is the
current-tree recount that supersedes them.

- A14. Real-`opencode run` live smoke in a temp workspace with an
  explicit local model: flag-ON capture is found by polling the
  isolated Glimmer DB (≤120 s) and a direct ask cites the captured
  claim id; flag-OFF tools/list shows `ask_project` absent and a
  named legacy tool present; end-state is no smoke worker running,
  ports free, host trio hashes unchanged, and no persistent
  `GLIMMER` key in host settings. Host plugin re-sync is not part
  of this gate.
- A15. Ask freshness and non-pollution: an ask flushes pending
  capture through an injected flush barrier (default 120 s) before
  answering, degrading to `partial` + `pending_correction` only on
  timeout/failure; `ask_project` tool events and ask-instruction
  prompts never create claims. Live section-1 on real `:4000` /
  `:8104` endpoints (no fakes) passes the §1 scenario, including
  restart-repeat with identical claim ids and citations and an
  ask-pollution count of zero.
- A16. Final gates: `npm run typecheck` (root + viewer) and
  `npm run build` exit 0; kept bundles are `worker-service` /
  `mcp-server` only with churn restored and listed; all 41 Glimmer
  files run individually pass (263 pass / 1,445 expects) and 24
  touched files pass individually (522 pass / 2,154 expects) —
  65 files, 785 pass, 0 fail — with host bookends identical
  pre/post.

## Acceptance criteria (Glimmer dashboard, `sw_6d241b95`, decision #4 / contract #5)

Individually approved per unit (backend #10 → #12, UI #13 →
R2.1 repair #16 → #17, gates #20 → #22); final integrated
approval still pending. Local and guarded-live checks only —
not production evidence. Decisions are recorded in
[`../../decisions/2026/12/decision_glimmer_dashboard_20261225.md`](../../decisions/2026/12/decision_glimmer_dashboard_20261225.md);
full evidence in
[`../../glimmer-dashboard-gates.md`](../../glimmer-dashboard-gates.md).

- A17. Data routes: `GET /api/glimmer/claims` (filters
  `scopeKind`, `projectId`, `scopeKey`, `trust`, `lifecycle`,
  `predicate` as case-insensitive substring, `q` over current
  versions, `limit` default 50 bounds 1–100, `offset`),
  `GET /api/glimmer/claims/:id` (claim, versions, evidence
  locators/digests only, relations both ways, dependencies,
  eligibility), and `GET /api/glimmer/stats` (counts by
  scope/trust/lifecycle, projects/checkouts, embedding
  coverage, stale count, decision counters). Invalid
  enum/limit/offset → `400 invalid_query`; unknown id →
  `404 not_found`; ordering `updated_at DESC, memory_id ASC`.
  No claim-`type` filter: type is validated at write time
  but not persisted (see decision 1).
- A18. Flag-off safety: all dashboard routes return `503
  glimmer_disabled` via a pure `isGlimmerEnabled()` peek,
  creating no runtime, database or directory; the
  `capabilities.glimmerProjectMemory` health bit is set at
  boot from the same check and its probing creates nothing.
  New GETs and dashboard asks reject foreign browser
  origins (viewer-origin guard precedent).
- A19. Operator view, not ask visibility: dashboard list,
  stats and detail match exactly on stored scope fields
  across all scopes including global, explicitly distinct
  from fail-closed ask `visibleScopes`; the UI and operator
  doc label it as an operator view. Dashboard `POST
  /api/glimmer/ask` accepts `checkout_id` only, resolved
  solely from the store registry (precedence over `cwd`);
  unknown `checkout_id` → `400 unknown_checkout`; MCP `cwd`
  behaviour unchanged.
- A20. Viewer mode gate: root App probes `/api/health`
  only; `unknown` mounts neither subtree (no legacy hooks,
  SSE or settings fetches), `true` renders the Glimmer
  section (Overview, Claims browser + detail drawer, Ask,
  Scopes), false/absent/error/timeout renders the legacy
  Viewer byte-identically. In Glimmer mode any non-Glimmer
  hash — including an in-app `hashchange` to a legacy hash
  or unknown `#/glimmer/` subpath — is replaced with
  `#/glimmer/overview` (R2.1).
- A21. Store access: a read-only dashboard port in
  `src/services/glimmer/dashboard/` plus `SqliteBrainStore`
  read methods; the frozen `BrainStore` interface is
  untouched and routes contain no raw SQL.
- A22. Gates: `npm run typecheck` (root + viewer) and
  `npm run build` exit 0; kept bundles are
  `worker-service.cjs` and `plugin/ui/viewer-bundle.js`
  only, unrelated churn restored, `mcp-server.cjs`
  byte-identical. All 50 Glimmer files run individually
  pass (366 pass / 0 fail, 2,032 expects); browser suites
  45 pass / 1 pre-existing `viewer-app-wiring` 1024 px
  harness artifact (not a dashboard defect); touched 17
  files 406 pass / 0 fail. Host bookends (plugin, DB trio,
  ports, no worker, no `GLIMMER_PROJECT_MEMORY` in host
  settings) identical pre/post; no host deploy/re-sync,
  no commit in the mission.

## Acceptance criteria (Verifier ablation, `sw_5b97bd85`)

Individually approved per unit (#13, #19, #23); final
integrated approval still pending. The preregistered gate
was recorded before any live run (decision #4) and
**failed for both `selective` and `off`** — the verifier-off
default is an owner override of that gate, not a gate pass.
Local and guarded-live checks only — not production
evidence. Decision record:
[`../../decisions/2026/12/decision_glimmer_verifier_off_20261225.md`](../../decisions/2026/12/decision_glimmer_verifier_off_20261225.md);
evidence in
[`../../glimmer-verifier-ablation.md`](../../glimmer-verifier-ablation.md)
and [`../../glimmer-verifier-gates.md`](../../glimmer-verifier-gates.md).

- A23. `BrainLoopConfig.verifierMode` is one `VerifierMode`
  (`'full' | 'off' | 'selective'`, defined once in
  `brain/types.ts`): `full` = one verifier call over the
  whole batch, whole-batch drop on failure; `off` = no
  verifier call, every claim synthesizes `supported` through
  the unchanged deterministic `admit()` guards; `selective`
  = per-claim `isVerifierSkippable` partition, one subset
  verifier call for the remainder, subset-only failure drop.
  Default is `'off'` and the production composition pins
  `'off'` explicitly — both must change together.
- A24. Ablation evidence: 20 transcripts (existing 10 +
  10 new frozen fixtures, `expected.trust` on every entry)
  × 3 modes on real `:4000` / `:8104`, failures in
  denominators, paired per-transcript table, calls/tokens
  by role, solid/high-trust pollution, supersession and
  tier-exact metrics. Result: `off` 41.4% / 66.7%
  precision/recall micro, supersession 2/2 vs `full` 0/2,
  high-trust pollution 15 vs 13 (accepted cost +2/20);
  `selective` 37.0% / 55.6%, tokens only −14%, supersession
  0/2 — not adopted.
- A25. Default embedding model is `gemini-embedding-2`
  (3072 dims, `GLIMMER_DEFAULT_EMBEDDING_MODEL`); old
  `text-embedding-v4` rows remain unqueried, startup
  backfill limit 100/run fills new-model rows. Gates:
  `npm run typecheck:root` and `npm run build` exit 0;
  24 touched suites individually 206 pass / 0 fail;
  §4 brain rerun under the new defaults (5/13 precision,
  5/9 recall, pollution 8, brain-02 NO — single-pass,
  writer-nondeterministic); live suites actually run
  (`embeddings-live` 3072, `brain-live`, `section1-live-real`).
  Viewer typecheck not run (viewer untouched). No host
  deploy, no commit.

## Explicitly not in Phase 1

- Embeddings / dense-vector retrieval (Phase 3); pinnable zvec-grep CLI
  (daemon/MCP present, no CLI — bounded `rg` fallback, `reduced_coverage`).
- Cross-project lessons layer; PostgreSQL/pgvector adapter (only if
  measured triggers fire); Linux 5080+5070Ti hardware target (Phase 4);
  Codex/Claude Code capture adapters (Phase 2); a real System-1
  decision service (interface-ready stub only — Phase 1 only;
  superseded by Phase 2 Step A, A9–A13 above); branch-scoped claims
  (envelope carries no branch — normalized to project scope).
- Full fast-lane repair: 706 baseline failures accepted as debt
  (Phase 5 / Linux re-baseline candidate), not a Phase 1 blocker.

## Explicitly not in Phase 2 Step A

- Codex/Claude Code adapters, embeddings, a status endpoint/state
  machine for decision counters, or any auto-promotion/threshold
  change from shadow results.
- Live evidence for `classifyRelation`/`routeQuestion` wire shape
  (mock-tested only), and a live worker process built from the new
  bundle against `:4000` (live coverage is source-level suites).
