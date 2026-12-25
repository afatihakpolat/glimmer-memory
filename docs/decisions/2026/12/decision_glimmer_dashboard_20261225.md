# Decision: Glimmer dashboard — predicate filter, operator view, capability-gated Viewer (2026-12-25)

Status: accepted. Swarm `sw_6d241b95`, advisor advice #3,
coordinator decision #4, contract #5. Implementation and
evidence: `docs/specs/glimmer_project_memory/` (dashboard
chronology in `implementation-notes.md`), final gates
`docs/glimmer-dashboard-gates.md`, operator section in
`docs/glimmer-operator.md`. Units 28–30 were individually
approved by the verifier (#12, #17 after the R2.1 repair, #22);
final integrated review had not been requested at the time
this record was written.

## Decision

1. **Predicate, not claim `type`.** Claim type is validated at
   write time (`CLAIM_TYPES` in `brain/validate.ts`) but is not
   persisted — no field on `Claim` / `CreateClaimInput` in
   `contracts.ts`, no column in the schema, and the create op
   carries no type. A dashboard `type` filter over existing
   rows would therefore be fabricated. The filter is
   case-insensitive substring match on the stored `predicate`,
   labelled "Predicate contains" in the UI. Persisting
   `claim_type` (schema v5) is a separate follow-up (T11
   candidate), not part of this mission.
2. **Operator view, distinct from ask visibility.** The
   dashboard is a local, single-user, loopback-worker operator
   view: exact-match filters on stored `scope_kind` /
   `project_id` / `scope_key` plus trust, lifecycle, predicate
   and `q`, across all scopes including global. This is
   deliberately not the fail-closed `visibleScopes` rule used
   by asks. Mitigations: viewer-origin guard
   (`isOwnViewerOrigin` / `isForeignBrowserRead`) on the new
   GETs and on dashboard asks, no server-runtime registration,
   and "operator view" labelling in the UI and operator doc.
   A claim visible on the dashboard is not necessarily
   visible to an `ask_project` call from another checkout.
3. **Ask from the dashboard takes `checkout_id` only.** The
   stats endpoint returns registered checkouts
   (`checkout_id`, `project_id`, root, branch, head); the Ask
   panel sends `checkout_id` and the server resolves the root
   only from the store registry, with precedence over `cwd`.
   The browser never invents a `cwd` path. Unknown
   `checkout_id` → typed `400 {error: "unknown_checkout"}`.
   The MCP `cwd` path is unchanged.
4. **Capability-gated Viewer branch.** `GET /api/health`
   gains `capabilities.glimmerProjectMemory`, set once at boot
   from `isGlimmerEnabled(process.env)` — a pure check that
   creates no database or directory. The Viewer root only
   probes: `unknown` renders a neutral loading state mounting
   neither subtree (no legacy hooks, SSE or settings fetches);
   `true` renders `GlimmerApp`; false/absent/error/timeout
   renders the existing legacy body, extracted byte-identical
   into `components/legacy-viewer.tsx`. Any non-Glimmer hash
   in Glimmer mode is `history.replaceState`-redirected to
   `#/glimmer/overview`, resolved on mount and on every
   `hashchange` (verifier finding R2.1, repaired #16). Legacy
   `MEMORY_TABS` / `ViewTabs` stay legacy-only; Glimmer has
   its own tabs and `#/glimmer/overview|claims|ask|scopes`
   routes.
5. **Read-only dashboard port; frozen `BrainStore` untouched.**
   New `src/services/glimmer/dashboard/` (`types.ts`,
   `index.ts`) plus `SqliteBrainStore` read methods
   `listClaimsPage` / `getClaimDetail` / `getStats` /
   `listScopes` / `getCheckout`. No raw SQL in routes, no
   change to the frozen `BrainStore` interface. Routes live
   in the new `GlimmerRoutes.ts` (GET claims, claims/:id,
   stats), registered beside `SearchRoutes` in
   `worker-service.ts`; the existing `POST /api/glimmer/ask`
   stays and gains `checkout_id` resolution. Query contract:
   `scopeKind`, `projectId`, `scopeKey`, `trust`, `lifecycle`,
   `predicate`, `q`, `limit` (default 50, bounds 1–100),
   `offset`; invalid enum/limit/offset → `400 invalid_query`,
   unknown claim id → `404 not_found`, flag-off → `503
   glimmer_disabled` without creating runtime, DB or
   directory. Ordering is `updated_at DESC, memory_id ASC`.
   Detail exposes statements, versions, evidence
   locators/digests, relations, dependencies and eligibility
   only — never raw transcripts.
6. **Sequencing and gates.** Backend store-level checkpoint
   first (seeded `dashboard-api-store` tests green before
   routes), UI against the frozen contract in parallel, gates
   last. Only `npm run build` — never `build-and-sync`,
   `dev`, or host worker start/stop; kept bundles were
   `worker-service.cjs` and `plugin/ui/viewer-bundle.js`,
   unrelated churn restored, `mcp-server.cjs` byte-identical.
   Commit/push, when taken, is to OUR fork only
   (`afatihakpolat/glimmer-memory`); no host deploy/re-sync,
   no upstream push/PR.

## Objections and responses

- **Advisor #3, fabricated `type` filter.** The brief asked
  for a type filter, but type is validated, not stored, so
  filtering on it would invent data. *Response:* predicate
  filter (decision 1); schema-v5 type persistence deferred
  as a separate follow-up.
- **Advisor #3, scope trust domain.** Operator-wide listing
  weakens the fail-closed scope story enforced on the ask
  path; a future shared/remote viewer could leak
  cross-project statements. *Response:* operator view scoped
  to the local single-user loopback worker only, viewer-origin
  guarded, labelled as such, and explicitly distinguished
  from ask visibility (decision 2). If remote/shared viewing
  is ever required, the per-checkout `visibleScopes` variant
  must be chosen explicitly instead.
- **Advisor #3, legacy flash/fetches.** Hiding tabs alone
  would still mount legacy hooks, SSE and settings fetches.
  *Response:* top-level capability branch with the legacy
  subtree unmounted in Glimmer mode and hash redirects
  (decision 4), including the in-app `hashchange` path
  caught by verifier finding R2.1.
- **Advisor #3, browser-supplied `cwd`.** The dashboard has
  no meaningful `cwd`, and concurrent asks race on the
  process-global `currentCwd`. *Response:* server-issued
  `checkout_id` resolved only from the store registry
  (decision 3); MCP `cwd` behaviour unchanged.

## Consequences

- All three units completed with individual verifier
  approval: backend #10 → #12 (24 dashboard tests, 268
  expects, spot-reverified), UI #13 → R2.1 repair #16 → #17
  (7 browser tests, 42 expects), gates #20 → #22 (50 Glimmer
  files 366 pass / 0 fail, browser 45 pass / 1 pre-existing
  harness artifact, touched 17 files 406 pass / 0 fail;
  combined 817 pass / 1 fail, 3,704 expects).
- Recorded adaptations, not drift: the health handler is
  `src/services/server/Server.ts` (the brief's
  `src/services/worker/http/Server.ts` does not exist);
  `value` is the stored object column; eligibility
  `reason_code` is the free-text reason verbatim (no enum in
  the store); `stats.decisions` is `null` at store level and
  filled from runtime counters at the route; `has_embedding`
  is model-scoped when a model is supplied (detail accepts
  any stored model, as the port carries no model for
  detail); viewer labels are local `Record`s copied from
  `contracts.ts` with a sync-risk comment, because the
  viewer bundle cannot import server contracts.
- Carried forward: the pre-existing `viewer-app-wiring`
  1024 px harness artifact (`innerWidth` 1002 under the
  Playwright-Chromium binary; legacy-only test, not a
  dashboard defect); the served ask used the deterministic
  `synthesis_fallback` (retrieval/citations worked);
  persisted `claim_type` (T11) remains unimplemented.
- Work is uncommitted on `feature/glimmer-project-memory`
  (HEAD `7d37d4776` at gate time) for the coordinator to
  commit to OUR fork only — never upstream, no PR, no deploy
  in this mission.
