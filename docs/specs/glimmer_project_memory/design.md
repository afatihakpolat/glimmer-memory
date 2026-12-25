# Glimmer project memory — design

Status: as implemented and individually verified on 2026-12-25
(Phase 1, Phase 2 Step A, the OpenCode completion continuation
`sw_11e51b9a` — tasks 19–21 individually approved — the
Glimmer dashboard `sw_6d241b95` — units 28–30 individually
approved — and the verifier ablation `sw_5b97bd85` — units
31–33 individually approved; none final-integrated-approved).
The continuation changed the ask freshness gate (flush barrier,
below) and excluded ask traffic from claim evidence; the
dashboard adds a read-only store port, `GlimmerRoutes`, and a
capability-gated Viewer branch (below); the verifier ablation
made the verifier off by default and switched the embedding
default to `gemini-embedding-2` (below); see
`implementation-notes.md`.
Requirements: `requirements.md`. Verification chronology:
`implementation-notes.md`. Operator-facing behaviour:
`../../glimmer-operator.md`. Phase 2 Step A decisions:
`../../decisions/2026/12/decision_glimmer_phase2_decisions_endpoint_20261225.md`.
This file records decisions and boundaries; it does not re-state the
Phase 0 evidence — see `../../glimmer-phase0-report.md` (§2 write-path
inventory, §3 OpenCode capability matrix, §4 endpoint probes, §5
zvec-grep, Appendix B).

## Shape

All new code lives under `src/services/glimmer/`; tests under
`tests/glimmer/`. Wiring into existing code is flag-gated and limited to
`src/services/worker/http/shared.ts`,
`src/services/worker/http/routes/SessionRoutes.ts`,
`src/services/worker/http/routes/SearchRoutes.ts`,
`src/servers/mcp-server.ts`, and
`src/integrations/opencode-plugin/core.ts`. Generated `plugin/**`
bundles were changed only by `npm run build` (task 7, #57).

```
capture/ (envelope, project-resolution, accumulator, ingest)
    │  FlushBatch via onFlush (RAM only, bounded)
    ▼
brain/ (decision dispatch → writer → verifier (off by default) → admission → commit)
    │  BrainStore only — no SQL, no filesystem writes
    │  decision head (Phase 2 Step A): FallbackDecisionEndpoint
    │    primary DecisionsDecisionEndpoint (:4000 /decisions)
    │    fallback GenerativeDecisionEndpoint (8104, typed failures only)
    ▼
store/ (SqliteBrainStore: WAL, migrations, FTS5, scope checks)
    ▲
freshness/ (fingerprints, dependency registry, PollWatcher)
    │
ask/ (route → flush barrier → retrieve → freshness → live dive → synthesize)
    ▲
index.ts composition root (getGlimmerRuntime, null when flag off)
    ▲
worker HTTP /api/glimmer/ask  ←  MCP ask_project (Node bundle proxies)
```

## Frozen contract

`src/services/glimmer/contracts.ts` (task 2, #31/#36) is the canonical
interface owner. Other modules import from it; they never edit it.
Changes go through the coordinator. It freezes: `EnvelopeEvent`,
`ProjectResolution`, `ScopeRef` + `SCOPE_PRECEDENCE`
(checkout > branch > project > task > global), `TrustTier`,
`LifecycleState`, `AskStatus`, `DecisionAction` (each a single `as const`
list plus one `Record<State, …>` label table), `DecisionEndpoint`,
`LlmEndpoint` (roles + per-role token floors), `BrainStore` /
`MutationOp` (8 kinds) / `CommitTransactionRequest` (alias;
`expected_revisions: { memory_id, revision }[]`), `AskOperation`, and
`GlimmerConfig`. `src/services/glimmer/config.ts` implements the #18
defaults exactly, with the Phase 2 Step A decision revision
(board decision #4 / contract #5, task 8) applied to
`GlimmerConfig.decision` only — every other shape is unchanged and
`schema_revision` stays 1:
capture 30 s idle / 15 min hard lifetime / 8192 tokens; ask 4 rounds /
12 tool calls / 2 graph hops; LLM `http://127.0.0.1:8104/v1`,
`muse-glimmer-1.5-30b`, 60 s timeout; env overrides
`GLIMMER_LLM_BASE_URL`, `GLIMMER_LLM_MODEL`, `GLIMMER_DATA_DIR` (else
the `glimmer` subdir of `CLAUDE_MEM_DATA_DIR`, else
`~/.claude-mem/glimmer`); `glimmer.db` inside the data dir.
Decision config is now `{type: 'decisions' | 'generative-llm',
baseUrl?, model?, timeoutMs, functionThreshold}` with defaults
`http://127.0.0.1:4000/v1`, `gemini-decision-1`, type `decisions`,
3000 ms, threshold 0.5. Env `GLIMMER_DECISION_TYPE` accepts
`decisions` or `generative` (→ `generative-llm`); unknown types,
NaN/out-of-range thresholds and non-positive timeouts fail fast in
`loadGlimmerConfig` with content-free error codes. The provisional
`'http'` type and `HttpDecisionEndpoint` stub are retired; `baseUrl`
is now a base to which `/decisions` is appended, not a full URL.
`config.ts` stays pure — no endpoint/client imports.

## Pipeline decisions

- **Capture first, legacy suppressed.** `ingestUserPrompt` runs before
  any legacy `createSDKSession`/`saveUserPrompt` (W1); observations,
  summarize and session-end route Glimmer-first in
`src/services/worker/http/shared.ts` (W2);
  SearchRoutes injection endpoints return empty in Glimmer mode (W14).
  Flag off → `handled: false`, legacy path unchanged. Project identity
  is the common Git dir resolved server-side from `cwd`; non-Git roots
  need enrolment and never register implicitly. `dirty_revision` is
  `sha256(HEAD + porcelain status)`.
- **Bounded RAM accumulator.** 256 events/buffer, 32 buffers, 1000
  seen/session, 8192-token cap; flush on decision/correction/outcome/
  task boundary, 30 s idle, session end, 15 min hard lifetime. Dedup by
  `event_id`/`tool_use_id` (first wins); watermark never rolls back;
  drops are counters only. Zero persistence APIs in `capture/**`.
  V1 tool status is always `unknown` (never invented success); V2
  error → failure, completed → success; assistant text is never
  relabelled `user`.
- **Brain loop.** Decision dispatch: IGNORE → drop counter only;
  ACCUMULATE → bounded RAM hold with expiry; PROCESS/INVESTIGATE →
  writer. Deterministic override: an `actor: user` correction/decision
  event processes even when the classifier says IGNORE (assistant
  correction-shaped text never overrides). Writer produces strict-JSON
  atomic claims, runtime-validated; admission then runs by
  `verifierMode` (see Verifier modes below). Under the default `off`
  mode no verifier judges the claims: every claim synthesizes a
  `supported` verdict through the same deterministic guards. Under
  `full`, the verifier judges each claim supported / contradicted /
  insufficient against the original redacted evidence and admission
  is: supported → `solid` (`confirmed` only with tool/file/test
  evidence); insufficient + user/tool → `tentative`; insufficient +
  assistant-only or contradicted → drop.
  Commits go only through `commitTransaction` with deterministic
  idempotency keys (sorted event ids + claim index); a stale-revision
  error triggers one refetch-and-retry, then a conflict counter.
- **Store.** `SqliteBrainStore` (bun:sqlite, WAL, `busy_timeout` 5000,
  foreign keys on): versioned transactional migrations with a
  newer-schema refusal, scope CHECKs on every claim-bearing table,
  content-immutable version triggers (only lifecycle state /
  `superseded_by` mutable), exact version endpoints for relationships
  with SUPERSEDES/DEPENDS_ON cycle guards, `transactions` idempotency
  (`idempotency_key` UNIQUE + ops hash; replay returns prior result
  without double-reinforce), FTS5 with UNINDEXED scope columns
  filtered in SQL before the limit, embeddings table schema-only.
  `commitTransaction` is a single `BEGIN IMMEDIATE`: evidence,
  versions, edges, eligibility and index jobs commit atomically or
  not at all. Visibility is fail-closed (checkout branch only from the
  registry).
- **Freshness and ask.** `WorkspaceFingerprinter` uses `spawnSync` arg
  arrays (no shell), timeouts, realpath containment, SHA-256 content
  fingerprints (1 MiB cap, binary-skipped). `checkClaims` flips only
  dependency-matched claims ineligible (`workspace_changed` /
  `file_deleted`) via `setEligibility`; history is retained and never
  lifecycle-mutated. `PollWatcher` (default 5000 ms, unref, baseline on
  start) watches the first resolved checkout only; per-ask
  `checkClaims` is authoritative.
  `AskService` routes via `DecisionEndpoint` with a keyword
  `route_fallback`. Before retrieval it awaits an injected flush
  barrier (`flushPending`, default deadline 120 s): snapshot the
  pending count, flush the accumulator now, and await only the
  `pendingFlushes` registered by that flush; events buffered after
  the snapshot do not block. Timeout or flush failure degrades as
  before — `partial` + `pending_correction`, no sources. The
  legacy 2 s watermark poll (all buffered events, against a 30 s
  idle flush) remains only when no `flushPending` is injected.
  Ask traffic is never claim evidence: capture ingest drops
  `ask_project` tool events (`isAskProjectTool` — bare or
  `mcp__*__ask_project` trailing segment, counter
  `ask_project_tool`) and the brain loop drops ask-tool events and
  ask-instruction user prompts (`ask_self_reference`); declarative
  decision statements are unaffected. Retrieval is
  scope-first, freshness-checked **before** ranking; project claims
  override global ones; same-scope disagreement is `conflict`, never a
  silent pick. The live dive (bounded rounds/tool calls, injected
  discovery or bounded `rg`, realpath-contained reads skipping
  binary/secret/ignored paths) runs only for configured-state
  questions or when no eligible claim answers. Synthesis uses only
  eligible claims + live facts, strict JSON, with a deterministic
  template fallback (`synthesis_fallback`, `partial`). History mode
  includes superseded/ineligible claims with lifecycle labels.
  `unavailable` is returned only for scope resolution failure (and,
  at the HTTP/MCP boundary, flag-off / worker-down); LLM failure
  degrades to `partial`/`unknown`, not `unavailable`.
- **Composition root.** `getGlimmerRuntime()` is a lazy singleton:
  `null` and creates nothing when the flag is off. It binds `BrainLoop`
  into the one process-wide `CaptureAccumulator.onFlush`, wires
  `setCaptureBrainStore` only if no enrolment exists first, and builds
  `AskService` with capture-based `resolveScope`, a flush barrier
  (`accumulator.flushAll('manual')`, awaiting only that call's
  `pendingFlushes`; also exposed as `GlimmerRuntime.flushPending()`)
  and an `rg -l` discovery fallback (no pinnable zvec CLI). The Node
  MCP bundle cannot load `bun:sqlite`, so `ask_project` proxies to the
  worker's `POST /api/glimmer/ask` with a server-side `cwd`.
  Decision composition (Phase 2 Step A): an injected `decision` /
  `fakeDecisionEndpoint` head short-circuits as before; otherwise
  type `decisions` wires `FallbackDecisionEndpoint` (decisions primary,
  generative fallback over the same `llm` endpoint, with
  `decisionPrimary`/`decisionFallback` test seams) and
  `generative-llm` keeps the generative-only head. The runtime exposes
  `getDecisionCounters()` only for the fallback composition.

## System-1 decisions endpoint (Phase 2 Step A)

`src/services/glimmer/endpoints/decisions.ts`
(`DecisionsDecisionEndpoint`) implements `DecisionEndpoint` against
`POST {baseUrl}/decisions` only — never `/chat/completions`, never
`response_format`. Canonical instruction strings are frozen in one
table (`DECISIONS_INSTRUCTION_TABLE_VERSION` `v1`); predicate
probabilities are wording-sensitive, so shadow results are only
comparable under the same table version.

- **classifyEvent — one call, 15 questions, frozen order:** a choice
  over `DECISION_ACTIONS`, 13 predicates named by `InfoFunction`, then
  an `explicit_correction` predicate. `scores` = the 13 predicate
  probabilities only (strict name-set, finite 0..1, no duplicates);
  `functions` = predicates at/above `functionThreshold` in
  `INFO_FUNCTIONS` order. `explicit_correction` is validated the same
  way but its result is discarded: excluded from `scores` and from the
  action (decision #4), because an assistant quoting a correction must
  not upgrade it — the BrainLoop `actor: user` override is the sole
  upgrade path. `requestDecisions()` returns raw answers for the shadow
  harness's separate `explicit_correction` reporting.
- **classifyRelation / routeQuestion:** single choice calls over
  contract vocabulary — `RELATION_KINDS + NONE` and `ROUTE_KINDS` —
  reusing the existing parsers, so both decision heads emit identical
  output vocabulary. This is a recorded deviation from the brief's
  8-label relation / 5-predicate route shapes: inventing mapping or
  precedence tables would have made shadow confusion uninterpretable.
  Revisit when `classifyRelation` gains a production caller (it has
  none today).
- **Errors:** non-2xx → `DecisionError(http_<status>)` without reading
  the body (error bodies echo request excerpts); abort → `timeout`;
  fetch rejection → `unavailable`; malformed/refusal/unknown/
  incomplete answers → `InvalidDecisionError`, all content-free.
- **Fallback:** `FallbackDecisionEndpoint` tries the primary once and
  falls back once, **only** on `instanceof DecisionError` (including
  `InvalidDecisionError` and `DecisionNotConfiguredError`). Untyped
  and non-decision throws propagate with no fallback call, so a buggy
  primary cannot gain a fresh send budget by changing path. Counters
  are a codes-only in-memory snapshot via `getCounters()`; no status
  endpoint or state machine was added.
- **Shadow harness (report-only):** `src/services/glimmer/shadow/`
  (`run.ts` → `docs/glimmer-shadow-phase2a.md`) replays 28 synthetic
  events through both heads — the decisions side makes 2 calls per
  event (classify + raw capture) — and reports agreement, both
  confusion views, latency, calls/tokens and `explicit_correction`
  by group. No thresholds or promotion rules were changed. Headline:
  decisions 28/28 ok (285/311 ms, 71.4%, Jaccard 0.533, over-predicts
  `PROCESS`); generative mostly typed `null_content` failures, so
  agreement is computable only at n=1–4 and fallback viability is
  limited by 8104 reliability, not by the wrapper.

## Glimmer dashboard (swarm `sw_6d241b95`)

Decisions: `../../decisions/2026/12/decision_glimmer_dashboard_20261225.md`
(board decision #4, contract #5). The dashboard is a read
surface over the existing store, not a new write path.

- **Store port.** `src/services/glimmer/dashboard/`
  (`types.ts`, `index.ts`) defines the dashboard shapes;
  `SqliteBrainStore` implements `listClaimsPage(filters,
  limit, offset) -> {claims, total}`, `getClaimDetail(id) ->
  detail | null`, `getStats(model?)`, `listScopes()`, and
  `getCheckout(id)`. The frozen `BrainStore` interface in
  `contracts.ts` is untouched and routes contain no raw SQL.
  List semantics are operator exact-match on the stored
  header (`scope_kind`, `project_id`, `scope_key`, trust,
  lifecycle, `predicate` case-insensitive substring), not
  `visibleScopes`; ordering is `updated_at DESC, memory_id
  ASC`. `q` uses FTS5 `memories_fts` intersected with the
  other filters, current versions only. `by_*` maps in
  stats are zero-filled; stale is the latest eligibility
  row per current version being ineligible.
- **Routes.** New `src/services/worker/http/routes/GlimmerRoutes.ts`,
  registered in `worker-service.ts` beside `SearchRoutes`:
  `GET /api/glimmer/claims`, `GET /api/glimmer/claims/:id`,
  `GET /api/glimmer/stats`. Validation is against the
  `contracts.ts` enum lists (`SCOPE_KINDS`, `TRUST_TIERS`,
  `LIFECYCLE_STATES`): invalid enum/limit/offset →
  `400 invalid_query`, unknown id → `404 not_found`. Every
  handler peeks `isGlimmerEnabled()` first — flag-off is
  `503 glimmer_disabled` with no runtime/DB/directory
  creation — and applies the viewer-origin guard
  (`isForeignBrowserRead` / `isOwnViewerOrigin`). The
  existing `POST /api/glimmer/ask` in `SearchRoutes.ts`
  gains `checkout_id`: resolved only from the store
  registry (`getCheckout`), precedence over `cwd`, unknown →
  `400 unknown_checkout`; the `cwd` path for MCP is kept.
  Health: `capabilities.glimmerProjectMemory` is an
  optional `ServerOptions` field set once at boot in
  `worker-service.ts` from `isGlimmerEnabled(process.env)`;
  the handler is `src/services/server/Server.ts` (the
  brief's `src/services/worker/http/Server.ts` does not
  exist).
- **Viewer.** `App.tsx` now only probes `/api/health` via
  `hooks/useGlimmerCapability.ts` (`true` → Glimmer,
  false/absent/error/2 s timeout → legacy, initial
  `unknown` → neutral skeleton mounting neither subtree).
  The former `App` body was extracted byte-identical into
  `components/legacy-viewer.tsx` (`LegacyViewer`), so legacy
  hooks run only in legacy mode. `glimmer/GlimmerApp.tsx`
  owns hash routes `#/glimmer/overview|claims|ask|scopes`
  and its own tabs; a single `syncFromHash`, run on mount
  and on every `hashchange`, replaces any unparseable hash
  (legacy hash or unknown subpath) with
  `#/glimmer/overview` (verifier finding R2.1). Pages:
  Overview (stats cards + 10 recent claims), ClaimsBrowser
  (scope/project/trust/lifecycle/`Predicate contains`/`q`
  filters, pagination, row → ClaimDetail drawer with
  versions, evidence locator + truncated digest, relations,
  dependencies, eligibility), AskPanel (required checkout
  select from the stats registry, mode select, optional
  max tokens; sends `checkout_id`, never `cwd`), ScopesView
  (per-scope counts + projects/checkouts table). Labels are
  local `Record`s in `glimmer/labels.ts` copied from
  `contracts.ts` values with a sync-risk comment: the
  viewer bundle cannot import server contracts.
- **Adaptations forced by actual store fields** (flagged in
  `dashboard/types.ts`, not drift): `value` is the stored
  object column as-is; eligibility `reason_code` is the
  free-text reason verbatim (no enum in the store);
  `stats.decisions` is `null` at store level and is filled
  from runtime counters at the route; `has_embedding` is
  model-scoped when a model is supplied, and detail accepts
  any stored model (the port carries no model for detail);
  evidence `digest`/`actor` and dependency `fingerprint`
  are nullable in the UI render.

## Verifier modes and embedding default (swarm `sw_5b97bd85`)

Decision: `../../decisions/2026/12/decision_glimmer_verifier_off_20261225.md`
(owner override of the preregistered ablation gate, which
failed for both `selective` and `off`; coordinator
pre-registration #4, gate #14). Evidence:
`../../glimmer-verifier-ablation.md` (unit 31) and
`../../glimmer-verifier-gates.md` (unit 33).

- **`VerifierMode` defined once** in `src/services/glimmer/brain/types.ts`
  (`VERIFIER_MODES` + `Record<VerifierMode, …>` labels);
  `BrainLoopConfig.verifierMode` defaults to `'off'`
  (`loop.ts: config.verifierMode ?? 'off'`) and
  `src/services/glimmer/index.ts` pins `verifierMode: 'off'`
  in the production composition — both must change together.
- **`off` (default):** no verifier call; every writer claim
  synthesizes `{verdict: "supported", reason: "verifier
  skipped"}` through the unchanged deterministic `admit()`
  (failure-event, ask-signature, instruction-claim and scope
  guards, quoted-assistant tentative cap, correction
  override). Accepted cost, recorded as the override:
  assistant-sourced suggestions can commit at `solid`
  (ablation high-trust pollution 15 vs 13 for `full` over
  20 transcripts). Revisit trigger: a manual store audit
  finds assistant-sourced `solid` claims in production.
- **`full` (retained):** one verifier call over the whole
  batch; failure drops the whole batch (unchanged from
  before unit 31). **`selective` (retained, not adopted):**
  per-claim partition via the pure exported
  `isVerifierSkippable` (all evidence actors in
  `{user, tool}`; no explicit-correction evidence; no
  `relation_hint` / `supersedes_claim_id`; no quoted-assistant
  text; type not `proposal`/`question`); skippable claims
  synthesize a verdict, the remainder get one verifier call
  over the subset claims and only their evidence (indices
  remapped); subset failure drops only the remainder.
  Confound: subset prompting loses sibling-claim context
  (abl-09 probe). The ablation's `selective` token saving
  was only −14% and supersession 0/2.
- **Embedding default:** `GLIMMER_DEFAULT_EMBEDDING_MODEL`
  is `gemini-embedding-2` (3072 dims; previously
  `text-embedding-v4`, 4096). Stored vectors are
  model-filtered, so old rows remain unqueried; the startup
  leased backfill fills new-model rows at a limit of 100
  per run (drain by repeated `runEmbeddingBackfill` calls;
  no drain count measured). The ablation numbers were
  collected on `text-embedding-v4`; the unit 33 §4 rerun
  under the new defaults is single-pass and
  writer-nondeterministic (brain-02 NO under `off` in that
  pass), so supersession is not a proven advantage of the
  default. Ask/§5 numbers are not comparable to the v4
  baseline.

## Known deviations from the #18 sketch (accepted, not drift)

Recorded in the owning handoffs and re-verified; do not “fix” them
silently — they follow from the frozen contract:

1. Create returns no `claim_id` (`CommitTransactionResult` is frozen
   to `committed_op_ids`); callers rediscover via `getClaimCurrent`.
2. Supersede requires the superseding claim to exist first, so the
   brain does create, then a follow-up supersede commit (not
   same-transaction).
3. `EvidenceInput` has no excerpt field: the redacted ≤500-char
   excerpt is hashed (SHA-256 digest only) and never persisted.
4. Envelope carries no branch, so branch/checkout scope kinds
   normalize to project/global.
5. `BrainStore` has no dependency-write or list-eligibility method:
   the dependency registry is in-memory; only eligibility outcomes
   persist. Live-dive facts register under synthetic `live:<path>`
   ids.
6. `AskService.resolveScope` takes no `cwd` argument (`AskRequest`
   carries none); the composition root supplies it.
7. (Phase 1, superseded by Phase 2 Step A) `HttpDecisionEndpoint`
   was a stub with a provisional full-URL POST shape. It was retired
   in task 8 and replaced by `DecisionsDecisionEndpoint` with
   baseUrl + `/decisions` semantics — a breaking change only to a
   shape that was never a shipped guarantee.
8. `revise`/`invalidate`/`resolve` ops exist in the contract but the
   current writer/verifier schema demands no such verdict, so the
   brain does not invent those transitions.

## Boundaries

- No SQL outside `src/services/glimmer/store/`; no filesystem writes
  in `src/services/glimmer/brain/`, `src/services/glimmer/ask/`, or
  `src/services/glimmer/freshness/` (except contained reads);
  no `response_format` sends;
  no injection/context-export APIs in the Glimmer modules.
- No cloud calls except guarded `127.0.0.1:4000` / `:8104` live smoke
  tests. Tests use isolated HOME + `CLAUDE_MEM_DATA_DIR` temp dirs; the
  host `~/.claude-mem` is never written.
- Work through the dashboard is committed on branch
  `feature/glimmer-project-memory` (HEAD `5e13d2349`); the
  verifier-ablation work (`sw_5b97bd85`, units 31–33) is
  uncommitted on top of it. Verifier kept bundles
  (`../../glimmer-verifier-gates.md` §1):
  `plugin/scripts/worker-service.cjs(.map)` and
  `plugin/scripts/transcript-watcher.cjs(.map)` only;
  `server-service` and `worker-dependencies` bundles were
  restored as unrelated churn and `mcp-server.cjs` was
  byte-identical.
