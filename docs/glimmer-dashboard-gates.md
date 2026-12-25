# Glimmer dashboard  --  final gates (unit 30)

Evidence for the dashboard mission (sw_6d241b95), contract #5 /
decision #4. Worker: `@dashboard-gates`. **No `src/` edits were
made for this gate**  --  defects found are reported, not fixed. Writes
are only the owned files: `plugin/scripts/worker-service.cjs(+.map)`
and `plugin/ui/viewer-bundle.js` (build output kept, Sec. 2),
`docs/glimmer-dashboard-gates.md` (this report), and the dashboard
section of `docs/glimmer-operator.md` (Sec. 7). No host plugin re-sync,
no host worker start, no commits, no upstream push/PR. The only
network use was localhost: `:4000`, `:8104` (endpoint probes /
live tests) and driver-owned isolated workers on `127.0.0.1:37879`.
Everything is uncommitted on branch `feature/glimmer-project-memory`
(HEAD `7d37d4776`) for the coordinator to commit to OUR fork only.

Logs and per-file CSVs:
`C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-dashboard-gates-30\`
(`typecheck.log`, `build.log`, `host-before.txt` /
`host-after.txt`, `plugin-before.txt` / `plugin-after.txt`,
`smoke/`, `smoke-off/`, `glimmer-nonlive/`, `glimmer-live/`,
`touched/`, `browser/`, `served-dom.html`,
`served-glimmer-overview.png`).

## 0. Environment

Isolated environment for every build/test command:

`sh
bun:   C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home\.bun\bin\bun.exe  (bun 1.5.0)
HOME:  C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home
USERPROFILE: same as HOME
BUN_INSTALL: unset
cwd:   C:\Users\AFA\Documents\GitHub\memory\glimmer-memory
`

Endpoint probes before the served smoke: `:4000/v1/models` HTTP 200,
`:8104/v1/models` HTTP 200, `:8104/health` HTTP 200. All test
files were run in their own `bun test <file>` invocation (no
multi-file runs). A first non-live batch was run from the parent
directory, which failed `integration-routes-mcp` on its
`process.cwd()/plugin/scripts/mcp-server.cjs` assertion; the runner
was fixed to `Set-Location` to the repo root and the whole batch
was rerun  --  the rerun results in Sec. 4 are the recorded ones.

## 1. Host bookends

Pre-gates and post-gates hashes are byte-identical (`Compare-Object`
empty). `GLIMMER_PROJECT_MEMORY` was absent from all three host
settings files checked (presence only; contents never printed).
`GLIMMER` as a substring occurs in the two OpenCode config files
but the `GLIMMER_PROJECT_MEMORY` flag itself is absent everywhere.

| Check | Pre-gates | Post-gates |
|---|---|---|
| Host plugin `~/.config/opencode/plugins/claude-mem.js` SHA-256 | `1EEB165CC0864D04B539B7385A193839B0D3A7770A91B8E8B17BD3462AA7589A` (555,869 B) | identical |
| `~/.claude-mem/claude-mem.db` SHA-256 | `2FB9E76BC8B8BB820A77E21342ABE7B079F687749503315E13C0CF95106675E0` (4,096 B) | identical |
| `~/.claude-mem/claude-mem.db-wal` SHA-256 | `1D3D6F75A19B1C05B0754F87B84D301FFE39DCB31CA9A533239224102C092DCC` (1,726,312 B) | identical |
| `~/.claude-mem/claude-mem.db-shm` SHA-256 | `A01563B4CA87AF5C4CD6EE95E9BB6CF3D97346C70F6B76582CE7DD8881832886` (32,768 B) | identical |
| `dist/opencode-plugin/index.js` SHA-256 | `1EEB165C...`  --  equal to host copy | identical; no re-sync performed |
| Ports 37777 / 37877 / 37879 listening | FREE / FREE / FREE | FREE / FREE / FREE |
| Fork `worker-service.cjs` processes | none | none |
| `GLIMMER_PROJECT_MEMORY` in `~/.claude-mem/settings.json` | ABSENT | ABSENT |
| `GLIMMER_PROJECT_MEMORY` in `~/.config/opencode/opencode.json` / `.jsonc` | ABSENT | ABSENT |

## 2. Typecheck and build

| Command | Exit code | Notes |
|---|---|---|
| `npm run typecheck` (root + viewer) | **0** | `tsc --noEmit` both clean. |
| `npm run build` | **0** | All targets compiled; `plugin/bun.lock` regeneration skipped (bun not on PATH for the build script's lookup  --  committed lock retained, as in prior gates). Only `build` was run  --  never `build-and-sync`, `dev`, or host worker start/stop commands. |

### 2.1 Bundle inventory before / after

Before the build, the shipped bundles were stale for this mission:
`worker-service.cjs` and `plugin/ui/viewer-bundle.js` both had
**0** hits for `/api/glimmer/claims`, `/api/glimmer/stats`,
`listClaimsPage`, `getClaimDetail` and `glimmerProjectMemory`.
After the build:

| Bundle | Before SHA-256 | After SHA-256 | Kept? |
|---|---|---|---|
| `plugin/scripts/worker-service.cjs` | `BB12A3A6C00AD876DF6AEACC7D93E908A5BF84F897781BF4531CAAF0E023B357` (3,494,748 B) | `464C897142D4E214C98FECF5DE29A0DF663C32C02DF6FF26A863CE8BC68EAE03` (3,506,447 B) | **KEEP** (+ .map `0FDC6A93...`) |
| `plugin/ui/viewer-bundle.js` | `98E7A46D4E264964F07B40783C7156105C461C884D661B6DB5D2A2CA0A8699DD` (2,739,964 B) | `C4C0C5B424B1A47BAAE6593184125B90141B713A291C7D8B4D06C0D0EAF919DC` (2,778,341 B) | **KEEP** |
| `plugin/ui/viewer.html` | `581362170FCE1E49F8A1C388F78800BC78B3D83951DABF54642551BB2271054B` | identical (template only; loads `viewer-bundle.js`) | unchanged |
| `plugin/scripts/mcp-server.cjs` (+ .map) | `7718EAA37354C30C42076349588B74E4224FB18100C22F7B8210C24EB029A634` | **byte-identical** | unchanged (ask_project proxy only: 3 hits, 1 `/api/glimmer/ask`) |
| `plugin/scripts/server-service.cjs` (+ .map) | `6AFC778C...` | rebuilt `2388F403...` | **RESTORED** to before-build hash |
| `plugin/scripts/transcript-watcher.cjs` (+ .map) | `C352BDDC...` | rebuilt `3F7891E9...` | **RESTORED** to before-build hash |
| `plugin/scripts/worker-dependencies.cjs` (+ .map) | `B64BA120...` | rebuilt `7A9FDA59...` | **RESTORED** to before-build hash |
| `dist/opencode-plugin/index.js` | `1EEB165C...` | identical | unchanged |
| `plugin/ui/work-view/*` and all other `plugin/` / `dist/` |  --  | rebuilt identical | no `git status` entries |

Final `git status --porcelain -- plugin/ dist/`: only
`plugin/scripts/worker-service.cjs(+.map)` and
`plugin/ui/viewer-bundle.js` modified.

Marker grep on the freshly built files:

| Bundle | `/api/glimmer/claims` | `/api/glimmer/stats` | `listClaimsPage` | `getClaimDetail` | `listScopes` | `glimmerProjectMemory` | `checkout_id` | `glimmer_disabled` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `worker-service.cjs` | 2 | 1 | 2 | 2 | 2 | 4 | 106 | 3 |
| `mcp-server.cjs` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `viewer-bundle.js` | 2 | 1 | 0 | 0 | 0 | 1 | 5 | 1 |

Viewer bundle additionally: `Glimmer` 40, `Overview` 14,
`Predicate contains` 2, `/api/glimmer/ask` 1. The identifiers
`GlimmerRoutes` / `GlimmerApp` are minified away in the emitted
bundles (`GlimmerRoutes` survives only in `worker-service.cjs.map`);
the functional strings above  --  routes, store methods, capability bit,
predicate label  --  are the kept-bundle evidence. `ask_project` is
**0** in the viewer bundle by design: the UI calls
`POST /api/glimmer/ask` with `checkout_id`; `ask_project` is the
MCP tool name (9 hits in `worker-service.cjs`, 3 in
`mcp-server.cjs`).

## 3. Served smoke (built bundle, isolated worker)

Alt port **37879** verified free before start. `CLAUDE_MEM_DATA_DIR`
was a temp dir containing only a settings shim: an opaque copy of the
host `settings.json` with the single anchored edit
`CLAUDE_MEM_WORKER_PORT` 37777 -> 37879 (`GLIMMER_PROJECT_MEMORY`
absent from the shim). `GLIMMER_DATA_DIR` was a fresh temp dir.
Worker started with the **built** bundle:
`bun plugin/scripts/worker-service.cjs start` with
`GLIMMER_PROJECT_MEMORY=1` (exit 0, `ready`).

Seed (before worker start, so the lazily-created runtime opens the
seeded DB): a temp bun script importing `SqliteBrainStore` from
`src/services/glimmer/store/sqlite-brain-store.ts` by absolute path
(`smoke/seed3.log`), into a fresh `glimmer.db` with a real git
fixture (`git init`, one commit `22647fbd...`, branch `master`):

| Seed | Claim id | Trust |
|---|---|---|
| Project `proj-smoke` selected PostgreSQL | `0a36d822-19c6-47f1-aae0-e9f6cf09ddc8` | solid |
| Project `proj-smoke` uses Redis cache | `daf20259-14c1-4a76-9015-9c566b7c24de` | tentative |
| Global guidance prefers SQLite | `0dd67ff6-dff8-4a5b-920e-979e382aeb70` | confirmed |

Checkout `223633d0-d35d-4ea5-9a67-7d263ed0e0d3` (branch `master`,
head `22647fbd...`) registered via `registerProject` +
`upsertCheckoutRevision`.

Results (all `127.0.0.1:37879`):

- `GET /api/health`  --  HTTP 200,
  `capabilities.glimmerProjectMemory: true`. First response had no
  `glimmer` counters section (runtime not yet created); after the
  first `/api/glimmer/stats` call, health additionally carried
  `"glimmer":{"decision":{"primary_ok":0,"primary_typed_fail_by_code":{},"fallback_ok":0,"fallback_fail":0}}`.
- `GET /api/glimmer/stats`  --  HTTP 200; `claims.total: 3`,
  `by_scope_kind` global 1 / project 2, `by_trust` tentative 1 /
  solid 1 / confirmed 1, `by_lifecycle` active 3, one project with
  the seeded checkout, `embeddings` covered 0 / missing 3.
- `GET /api/glimmer/claims?trust=solid`  --  HTTP 200, `total: 1`
  (the PostgreSQL claim). Unfiltered `/api/glimmer/claims`  -- 
  `total: 3`. `?trust=bogus`  --  HTTP 400 `{"error":"invalid_query"}`.
- `GET /viewer`  --  HTTP 200 (136,387 B, references
  `viewer-bundle.js`). Note: `GET /` serves the work-view app, not
  the Viewer; the Viewer root is `/viewer`. `GET /viewer-bundle.js`
   --  HTTP 200, SHA-256 `C4C0C5B4...` **identical to disk**; markers
  `Glimmer` 40, `Overview` 14, `Predicate contains` 2,
  `glimmerProjectMemory` 1, `/api/glimmer/stats` 1.
  `GET /assets/fonts/geist-latin-wght-normal.woff2`  --  HTTP 200.
- `POST /api/glimmer/ask` `{"question":"Which database did the
  smoke project select?","mode":"auto","checkout_id":"223633d0-..."}`
  (real `:4000` / `:8104` defaults)  --  HTTP 200 in **2,821 ms**,
  typed `status: "partial"`, `limitations: ["synthesis_fallback"]`
  (deterministic template answer, not LLM synthesis), 3 cited claim
  sources, `as_of.checkout` = the seeded checkout. `partial` is
  acceptable per the brief. Unknown `checkout_id`  --  HTTP 400
  `{"error":"unknown_checkout"}`.
- Rendered DOM: headless Chrome (`pw-bin`) `--dump-dom` on
  `/viewer#/glimmer/overview`  --  `Glimmer` 11, `Overview` 4,
  `total claims` 1, `Legacy Memory pages are hidden` 1,
  `operator view` 1, seeded `PostgreSQL` claim present; screenshot
  `served-glimmer-overview.png` (1280x900, 96,286 B) visually
  confirms the Overview cards (3 claims, by-scope/trust/lifecycle,
  embeddings, stale, decisions) and recent claims.
- First ask attempt returned typed `unavailable` /
  `scope_unavailable` because the first fixture pointed the
  registered checkout at a non-existent path (seed script used
  `.../glimmer-dashboard-gates-30/smoke-project` while the git repo
  was created under `.../smoke/smoke-project`). Fixture bug, fixed by
  correcting the seed path and reseeding; the second attempt is the
  recorded result above.

Flag-on worker stopped with `bun plugin/scripts/worker-service.cjs
stop` (exit 0, port free verified). **Flag-off spot:** fresh
`smoke-off` dirs (same settings shim, `GLIMMER_PROJECT_MEMORY`
unset)  --  start exit 0; `GET /api/health` capability
`glimmerProjectMemory: false`; `GET /api/glimmer/stats` and
`GET /api/glimmer/claims` both HTTP 503
`{"error":"glimmer_disabled"}`; the fresh `GLIMMER_DATA_DIR`
contained **0 files** (no DB/dir creation). Stopped, port free.

## 4. Glimmer enumeration, individually

Enumerated at runtime: **43** files in `tests/glimmer/*.test.ts`
plus **7** in `src/services/glimmer/endpoints/*.test.ts` =
**50 files**. Each in its own `bun test` invocation.

**TOTAL: 50 files, 366 pass, 0 fail, 2,032 expect() calls.**
All 50 exit 0.

Live files ran for real (endpoints up, Sec. 0): `ask-live` 1,
`brain-live` 1, `decisions-live` 2, `embeddings-live` 1,
`live-matrix-r6-r8` 4, `section1-live-real` 1 (109.53 s  --  slower
than the ~65 s brief estimate, still pass), `shadow-live` 1
(60.87 s), `zvec-live` 2, `llm-live` 1. None skipped.
`dashboard-api-store` 14 pass / 198 expects;
`dashboard-api-routes` 10 pass / 70 expects.

### 4.1 Non-live (41 files)

| File | Pass | Fail | Expects | Exit |
|---|---:|---:|---:|---:|
| `tests/glimmer/ask-flush-barrier.test.ts` | 7 | 0 | 35 | 0 |
| `tests/glimmer/ask-pollution.test.ts` | 7 | 0 | 36 | 0 |
| `tests/glimmer/ask-service.test.ts` | 10 | 0 | 72 | 0 |
| `tests/glimmer/benchmark-metrics.test.ts` | 10 | 0 | 52 | 0 |
| `tests/glimmer/benchmark-scoring.test.ts` | 8 | 0 | 12 | 0 |
| `tests/glimmer/brain-loop.test.ts` | 12 | 0 | 73 | 0 |
| `tests/glimmer/branch-scope.test.ts` | 9 | 0 | 91 | 0 |
| `tests/glimmer/capture-accumulator.test.ts` | 11 | 0 | 34 | 0 |
| `tests/glimmer/capture-core.test.ts` | 3 | 0 | 10 | 0 |
| `tests/glimmer/capture-envelope.test.ts` | 11 | 0 | 21 | 0 |
| `tests/glimmer/capture-ingest.test.ts` | 8 | 0 | 20 | 0 |
| `tests/glimmer/capture-project-resolution.test.ts` | 9 | 0 | 21 | 0 |
| `tests/glimmer/dashboard-api-routes.test.ts` | 10 | 0 | 70 | 0 |
| `tests/glimmer/dashboard-api-store.test.ts` | 14 | 0 | 198 | 0 |
| `tests/glimmer/embeddings-backfill.test.ts` | 8 | 0 | 41 | 0 |
| `tests/glimmer/embeddings-brain-ask.test.ts` | 5 | 0 | 19 | 0 |
| `tests/glimmer/embeddings-config.test.ts` | 3 | 0 | 18 | 0 |
| `tests/glimmer/embeddings-store.test.ts` | 6 | 0 | 27 | 0 |
| `tests/glimmer/fallback.test.ts` | 14 | 0 | 46 | 0 |
| `tests/glimmer/fallback-brain-regression.test.ts` | 2 | 0 | 16 | 0 |
| `tests/glimmer/fallback-composition.test.ts` | 4 | 0 | 20 | 0 |
| `tests/glimmer/findings-fixes.test.ts` | 31 | 0 | 101 | 0 |
| `tests/glimmer/freshness-persistent.test.ts` | 5 | 0 | 18 | 0 |
| `tests/glimmer/freshness-service.test.ts` | 7 | 0 | 55 | 0 |
| `tests/glimmer/integration-routes-mcp.test.ts` | 5 | 0 | 36 | 0 |
| `tests/glimmer/integration-runtime.test.ts` | 3 | 0 | 16 | 0 |
| `tests/glimmer/section1-e2e.test.ts` | 2 | 0 | 43 | 0 |
| `tests/glimmer/shadow.test.ts` | 17 | 0 | 107 | 0 |
| `tests/glimmer/stale-claim-invalidation.test.ts` | 8 | 0 | 53 | 0 |
| `tests/glimmer/store-dependencies.test.ts` | 5 | 0 | 30 | 0 |
| `tests/glimmer/store-migration.test.ts` | 3 | 0 | 10 | 0 |
| `tests/glimmer/store-scope.test.ts` | 7 | 0 | 22 | 0 |
| `tests/glimmer/store-sqlite.test.ts` | 17 | 0 | 173 | 0 |
| `tests/glimmer/synthesis-retry.test.ts` | 9 | 0 | 38 | 0 |
| `tests/glimmer/zvec.test.ts` | 12 | 0 | 43 | 0 |
| `src/services/glimmer/endpoints/config.test.ts` | 7 | 0 | 52 | 0 |
| `src/services/glimmer/endpoints/contracts.test.ts` | 2 | 0 | 11 | 0 |
| `src/services/glimmer/endpoints/decision.test.ts` | 7 | 0 | 20 | 0 |
| `src/services/glimmer/endpoints/decisions.test.ts` | 19 | 0 | 134 | 0 |
| `src/services/glimmer/endpoints/embeddings.test.ts` | 8 | 0 | 21 | 0 |
| `src/services/glimmer/endpoints/llm.test.ts` | 7 | 0 | 26 | 0 |


### 4.2 Live (9 files)

| File | Pass | Fail | Expects | Exit |
|---|---:|---:|---:|---:|
| `tests/glimmer/ask-live.test.ts` | 1 | 0 | 3 | 0 |
| `tests/glimmer/brain-live.test.ts` | 1 | 0 | 4 | 0 |
| `tests/glimmer/decisions-live.test.ts` | 2 | 0 | 6 | 0 |
| `tests/glimmer/embeddings-live.test.ts` | 1 | 0 | 8 | 0 |
| `tests/glimmer/live-matrix-r6-r8.test.ts` | 4 | 0 | 21 | 0 |
| `tests/glimmer/section1-live-real.test.ts` | 1 | 0 | 35 | 0 |
| `tests/glimmer/shadow-live.test.ts` | 1 | 0 | 6 | 0 |
| `tests/glimmer/zvec-live.test.ts` | 2 | 0 | 6 | 0 |
| `src/services/glimmer/endpoints/llm-live.test.ts` | 1 | 0 | 2 | 0 |


## 5. Viewer browser suites, individually

`CLAUDE_MEM_BROWSER_TESTS=1` with the `pw-bin` PATH shim
(`C:\Users\AFA\AppData\Local\Temp\opencode\phase0-home\pw-bin`  -- 
verified present, contains `google-chrome.exe`; no recreation
needed). Each file in its own invocation.

**TOTAL: 7 files, 45 pass, 1 fail, 253 expect() calls.** The single
failure is the pre-existing `viewer-app-wiring` 1024 px artifact
(Sec. 5.1), also reported by unit 29 (#13); all other suites pass fully,
including `memory-search` 19/19 on the first run.

| File | Pass | Fail | Expects | Exit |
|---|---:|---:|---:|---:|
| `tests/ui/viewer/glimmer.browser.test.ts` | 7 | 0 | 42 | 0 |
| `tests/ui/viewer/viewer-shell.browser.test.ts` | 3 | 0 | 61 | 0 |
| `tests/ui/viewer/timeline-rows.browser.test.ts` | 5 | 0 | 40 | 0 |
| `tests/ui/viewer/session-list-and-page.browser.test.ts` | 5 | 0 | 20 | 0 |
| `tests/ui/viewer/viewer-app-wiring.browser.test.ts` | 4 | 1 | 20 | 1 |
| `tests/ui/viewer/settings-load-gate.browser.test.ts` | 2 | 0 | 12 | 0 |
| `tests/ui/viewer/memory-search.browser.test.ts` | 19 | 0 | 58 | 0 |


### 5.1 Known artifact: viewer-app-wiring 1024 px

`viewer-app-wiring.browser.test.ts`: 4 pass, 1 fail  --  the 1024 px
test expects `innerWidth` 1024 but the headless harness reports
**1002** (`--window-size=1024,800` minus 22 px); the companion
`logsButton: false` assertion passes. This exercises the legacy
App wiring, which the verifier confirmed byte-identical after the
unit-29 extraction (#15); it is not a dashboard behaviour. A second
isolated rerun reproduced 4/1 identically. Copying the installed
Google Chrome `chrome.exe` into a shim dir to test the real binary
fails at spawn (`EUNKNOWN uv_spawn`  --  Chrome needs its install
tree), so the real-Chrome cross-check from unit 29 could not be
reproduced here; recorded as an environment limitation, not a
dashboard defect. No EBUSY `finally` flakes occurred in this run.

## 6. Touched non-Glimmer suites, individually

Each in its own invocation. `integration-routes-mcp` is listed
here per the brief and also appears in Sec. 4 (run twice, 5 pass both
times; the Sec. 6 run is the one against the built `mcp-server.cjs`
after restore).

**TOTAL: 17 files, 406 pass, 0 fail, 1,419 expect() calls.**
OpenCode lane: 14 files, **288 pass**  --  exactly as expected.
`tests/server/server.test.ts` (health capability surface):
23 pass, 82 expects. `tests/cli/handlers/context-session-start.test.ts`
(alone): 90 pass, 425 expects.

| File | Pass | Fail | Expects | Exit |
|---|---:|---:|---:|---:|
| `tests/integrations/opencode-config-atomic-writes.test.ts` | 2 | 0 | 7 | 0 |
| `tests/integrations/opencode-context-checkout-scope.test.ts` | 4 | 0 | 7 | 0 |
| `tests/integrations/opencode-live-handoff.test.ts` | 10 | 0 |  | 0 |
| `tests/integrations/opencode-local-api-token.test.ts` | 5 | 0 | 22 | 0 |
| `tests/integrations/opencode-plugin-compaction-save.test.ts` | 8 | 0 | 22 | 0 |
| `tests/integrations/opencode-plugin-contract.test.ts` | 54 | 0 | 182 | 0 |
| `tests/integrations/opencode-plugin-dropped-arguments.test.ts` | 35 | 0 | 69 | 0 |
| `tests/integrations/opencode-plugin-v2-contract.test.ts` | 100 | 0 | 267 | 0 |
| `tests/integrations/opencode-semantic-injection.test.ts` | 33 | 0 | 167 | 0 |
| `tests/integrations/opencode-smart-search.test.ts` | 1 | 0 | 5 | 0 |
| `tests/integrations/opencode-tool-missing-keys.test.ts` | 4 | 0 | 7 | 0 |
| `tests/integrations/opencode-v2-enrich-all-tools.test.ts` | 11 | 0 | 44 | 0 |
| `tests/integrations/opencode-v2-failed-evidence.test.ts` | 4 | 0 | 20 | 0 |
| `tests/integrations/opencode-v2-native-tools.test.ts` | 17 | 0 | 57 | 0 |
| `tests/server/server.test.ts` | 23 | 0 | 82 | 0 |
| `tests/cli/handlers/context-session-start.test.ts` | 90 | 0 | 425 | 0 |
| `tests/glimmer/integration-routes-mcp.test.ts` | 5 | 0 | 36 | 0 |


## 7. Operator documentation

`docs/glimmer-operator.md` gained one section,
`## Glimmer dashboard (Viewer)` (+62 lines, nothing else touched):
enable flag + worker restart, Viewer URL on the worker port,
Overview / Claims / Ask / Scopes pages, operator-view semantics
(exact-match across scopes, explicitly distinct from fail-closed
ask visibility; loopback/viewer-origin guarded; statements +
locators/digests only), counters locations (`/api/glimmer/stats`,
`/api/health` capability + `glimmer.decision` after runtime
creation), and dashboard rollback (flag off hides Glimmer, routes
503, legacy unchanged).

## 8. Findings (no src/ fixes in this gate)

1. **`viewer-app-wiring` 1024 px width artifact** (Sec. 5.1)  -- 
   pre-existing harness behaviour on this box (innerWidth 1002);
   legacy-only test, unrelated to dashboard changes.
2. **Served ask used synthesis fallback** (Sec. 3)  --  retrieval,
   eligibility and citations worked (3 sources, correct checkout),
   but the answer was the deterministic template
   (`partial` / `synthesis_fallback`) rather than LLM synthesis,
   consistent with the operator doc's known 8104 reliability limits.
   No dashboard defect implied.
3. **Minified identifiers** (Sec. 2.1)  --  `GlimmerRoutes` / `GlimmerApp`
   do not survive minification in the emitted bundles; gate checks
   must use functional strings (routes, store methods, capability).
4. **Health counters are lazy** (Sec. 3)  --  `glimmer` counters appear
   on `/api/health` only after the runtime's first use; the
   capability bit is present from boot without creating anything.
5. **Test-runner cwd sensitivity** (Sec. 0)  --  `integration-routes-mcp`
   resolves the built bundle via `process.cwd()`; test batches
   must run from the repo root (runner fixed, batch rerun).

## 9. Verdict

- Typecheck (root + viewer): **pass** (exit 0).
- Build: **pass** (exit 0); kept bundles `worker-service.cjs`
  (new hash `464C8971...`) + `viewer-bundle.js` (`C4C0C5B4...`);
  restored `server-service` / `transcript-watcher` /
  `worker-dependencies`; `mcp-server.cjs` byte-identical;
  `dist/opencode-plugin` unchanged vs host, no re-sync.
- Served smoke: **pass**  --  health capability true + counters after
  first use; stats/claims match the 3-claim seed; `/viewer` and
  served bundle (hash = disk) 200 with dashboard markers; ask
  `partial` with 3 sources in 2.82 s, unknown checkout 400;
  flag-off 503 + capability false + no DB creation; rendered
  Overview DOM + screenshot confirmed.
- Glimmer enumeration: **50 files, 366 pass, 0 fail, 2,032 expects**
  (all live files real).
- Browser suites: **7 files, 45 pass, 1 fail, 253 expects**  --  the
  one failure is the pre-existing 1024 px harness artifact (Sec. 5.1),
  not a dashboard defect.
- Touched suites: **17 files, 406 pass, 0 fail, 1,419 expects**
  (OpenCode lane 288/288).
- Combined: **74 file-runs (73 distinct files), 817 pass, 1 fail,
  3,704 expect() calls**; every file run individually.
- Host end-state: identical to pre-gates (plugin, DB trio, ports
  free, no worker, `GLIMMER_PROJECT_MEMORY` absent). No `src/`
  edits, no commits, no host sync/deploy.

**Verdict: PASS**  --  no dashboard blockers. The only open item is
the pre-existing browser-harness width artifact in Sec. 5.1, carried
from unit 29. Coordinator: commit the kept bundles + docs to OUR
fork only after final review.
