# Glimmer OpenCode completion — final integration gates (Task 21 / unit 21)

Evidence for the OpenCode completion continuation (mission `sw_11e51b9a`),
following approved live smoke #7/#13/#14 and live section-1 #16/#17.
Worker: `@completion-gates`. No `src/` edits were made for this gate;
defects found are reported, not fixed. Writes are only this report and
the generated `plugin/scripts/` bundles kept in §2 (`npm run build`
output only). No host plugin re-sync, no commits, no upstream push;
the only network use was guarded live tests against localhost
`127.0.0.1:4000` (decisions), `127.0.0.1:8104` (generative LLM) and
`127.0.0.1:7999` (zvec daemon, probe only). All work is uncommitted
on branch `feature/glimmer-project-memory` (HEAD `27351356b`) for the
coordinator to commit to OUR fork only.

## 0. Environment

Isolated environment for every build/test command below:

```sh
bun:   C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home\.bun\bin\bun.exe  (bun 1.5.0)
HOME:  C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home
USERPROFILE: same as HOME
BUN_INSTALL: unset
cwd:   C:\Users\AFA\Documents\GitHub\memory\glimmer-memory
```

Per-file test logs and runner CSVs:
`C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-gates-21\`
(`glimmer\`, `touched\`, `typecheck.log`, `build.log`).

Endpoint probes before the live files: `127.0.0.1:4000/v1/models`
HTTP 200 (incl. `capy-qwen4-35b-a3b`), `127.0.0.1:8104/v1/models`
HTTP 200 (`muse-glimmer-1.5-30b`), `127.0.0.1:8104/health` HTTP 200
(`status: ok, busy: false`). The zvec daemon port 7999 was listening
(zvec-live reached it; see §3 note).

## 1. Host bookends (pre- and post-gates)

Pre-gates snapshot taken 2026-12-25T05:55:14-05:00; post-gates snapshot
2026-12-25T05:59:47-05:00. Both are identical in every field below.

| Check | Pre-gates | Post-gates |
|---|---|---|
| Host plugin `~/.config/opencode/plugins/claude-mem.js` SHA-256 | `1EEB165CC0864D04B539B7385A193839B0D3A7770A91B8E8B17BD3462AA7589A` (555,869 B) | `1EEB165C…` — unchanged |
| `~/.claude-mem/claude-mem.db` SHA-256 | `2FB9E76BC8B8BB820A77E21342ABE7B079F687749503315E13C0CF95106675E0` (4,096 B) | `2FB9E76B…` — unchanged |
| `~/.claude-mem/claude-mem.db-wal` SHA-256 | `1D3D6F75A19B1C05B0754F87B84D301FFE39DCB31CA9A533239224102C092DCC` (1,726,312 B) | `1D3D6F75…` — unchanged |
| `~/.claude-mem/claude-mem.db-shm` SHA-256 | `A01563B4CA87AF5C4CD6EE95E9BB6CF3D97346C70F6B76582CE7DD8881832886` (32,768 B) | `A01563B4…` — unchanged |
| Ports 37777 / 37877 listening | FREE / FREE | FREE / FREE |
| Fork `worker-service.cjs` processes | none (only this shell's own command line matched the grep) | none |
| Host settings `GLIMMER*` key presence | ABSENT (key-presence only; contents never printed) | ABSENT |
| `dist/opencode-plugin/index.js` SHA-256 | `1EEB165C…` — **current, equal to host copy** | `1EEB165C…` — current |

Verdict: host untouched by this gate. The build in §2 did not stale
the host copy (dist build output is byte-identical to the synced
host plugin), and no re-sync was performed.

## 2. Typecheck and build

| Command | Exit code | Notes |
|---|---|---|
| `npm run typecheck` (`typecheck:root` then `typecheck:viewer`) | **0** | `tsc --noEmit` (root) and `tsc --noEmit -p src/ui/viewer/tsconfig.json` both clean. |
| `npm run build` | **0** | `sync-plugin-manifests`, `build-hooks`, `build-cloud-work-view`, `gen-plugin-lockfile` all succeeded. |

### 2.1 Bundle inventory (git status `plugin/**` before / after)

`git status --porcelain -- plugin/` **before** the build already
showed all five `plugin/scripts/{worker-service,mcp-server,
server-service,transcript-watcher,worker-dependencies}.cjs(+.map)`
modified (pre-existing dirty tree from tasks 12“20). Pre-build
SHA-256: worker-service `0AAD7761…`, mcp-server `7718EAA3…`,
server-service `F2F139A4…`, transcript-watcher `EF089B46…`,
worker-dependencies `7A9FDA59…`.

**After** the build only two hashes changed: worker-service
`0AAD7761…` → `DD825876…` (3,479,001 B) and transcript-watcher
`EF089B46…` → `B9E6E357…` (756,237 B). `mcp-server.cjs`
(`7718EAA3…`), `server-service.cjs` (`F2F139A4…`) and
`worker-dependencies.cjs` (`7A9FDA59…`) were rebuilt **byte-identical**
to their pre-build hashes. `git status` after the build therefore
showed the same five bundles as before — the build added no new
churn, it only refreshed the two hashes above.

Marker grep on the freshly built files (before any restore):

| Bundle | `gemini-decision-1` | `/decisions` | `ask_project` | `GLIMMER_PROJECT_MEMORY` | `GLIMMER_DECISION` | `primary_typed_fail_by_code` (minified Fallback) | `freshness` | `embeddings` | `discovery` | `branch` | `DependencyStore` | `brain` | `shadow` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `worker-service.cjs` | 2 | 5 | 5 | 3 | 5 | 1 | 16 | 56 | 142 | 314 | 8 | 147 | 2 |
| `mcp-server.cjs` | 0 | 0 | 3 | 1 | 0 | 0 | 0 | 0 | 3 | 15 | 0 | 19 | 2 |
| `server-service.cjs` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 15 | 8 | 10 | 0 | 8 | 2 |
| `transcript-watcher.cjs` | 2 | 1 | 5 | 3 | 5 | 1 | 14 | 27 | 36 | 83 | 8 | 43 | 2 |
| `worker-dependencies.cjs` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 16 | 16 | 0 | 2 | 6 |

(`isGlimmerEnabled` / `ask-service` literal counts are 0 in every
bundle — names are minified/renamed by the bundler; the functional
markers above are the observable wiring.)

### 2.2 Kept / restored decision

**KEEP (2 bundles + maps):**

- `plugin/scripts/worker-service.cjs` (+`.map`) — completion delivery
  bundle: all expected wiring present (decisions, fallback
  `primary_typed_fail_by_code`, embeddings, discovery, branch,
  freshness, store/`DependencyStore`, ask, brain, shadow). Post-build
  hash `DD82587670844DB6EDCC912691616FDCF5B07589D7DE66AF39EA00A8546EE0EF`.
- `plugin/scripts/mcp-server.cjs` (+`.map`) — ask_project proxy only
  (3 `ask_project` hits, 1 `GLIMMER_PROJECT_MEMORY` flag gate, zero
  decisions/fallback/embeddings wiring). Rebuilt **identical** to its
  pre-build hash `7718EAA37354C30C42076349588B74E4224FB18100C22F7B8210C24EB029A634`;
  no completion wiring added.

**RESTORE to HEAD (3 bundles + maps, `git checkout --`):**

```
plugin/scripts/server-service.cjs
plugin/scripts/server-service.cjs.map
plugin/scripts/transcript-watcher.cjs
plugin/scripts/transcript-watcher.cjs.map
plugin/scripts/worker-dependencies.cjs
plugin/scripts/worker-dependencies.cjs.map
```

`server-service` and `worker-dependencies` have zero glimmer-specific
markers (no `gemini-decision-1`, `/decisions`, `ask_project`,
`GLIMMER_*`, `DependencyStore`; their `embeddings`/`shadow`/`brain`
hits are generic words) and were byte-identical pre/post build —
pure pre-existing churn. `transcript-watcher` is the judgement call
documented in the Phase 2A gates (§1.1, same precedent): it
transitively bundles the Glimmer runtime through shared imports
(full marker set above), but its entry is the transcript CLI, not a
completion delivery bundle, and the brief's expected kept list is
`worker-service.cjs` (plus the unchanged `mcp-server.cjs` proxy).
Restoring it returns it to `HEAD`. Note its hash had changed during
this build (`EF089B46…` → `B9E6E357…`) because of those transitive
imports; the restore therefore also discards that refresh — accepted
per the precedent, since the transcript-watcher entry does not serve
Glimmer ask/capture routes.

Final `git status --porcelain -- plugin/`: only
`plugin/scripts/{worker-service,mcp-server}.cjs(+.map)` modified.

### 2.3 Bundle smoke

No new bundle-smoke test was needed. The existing
`tests/glimmer/integration-routes-mcp.test.ts` (5 pass, exit 0, §3)
was run **after** the build and restore against the freshly built
`plugin/scripts/mcp-server.cjs`, performing the subprocess Node MCP
smoke (flag-on tools/list, ask_project proxy). It passes unchanged.

## 3. All Glimmer test files, individually

Enumerated at runtime: **34** files in `tests/glimmer/*.test.ts`
plus **7** in `src/services/glimmer/endpoints/*.test.ts` =
**41 files**. Each file was run in its own `bun test <file>`
invocation with the §0 isolated environment (no multi-file runs).
All 41 exited 0.

**TOTAL (Glimmer enumeration): 41 files, 263 pass, 0 fail,
1,445 expect() calls.**

Live files (guarded; endpoints probed up first, §0) ran for real —
none was skipped for a down endpoint: `ask-live` (1 pass),
`brain-live` (1 pass), `decisions-live` (2 pass), `embeddings-live`
(1 pass), `llm-live` (1 pass), `section1-live-real` (1 pass,
78.84 s), `shadow-live` (1 pass, 48.54 s: agreement 50.0% n=8,
decisions ok=8 failed=0 p50=321 ms p95=331 ms, generative ok=8
failed=0 p50=4121 ms p95=11229 ms), `zvec-live` (2 pass — but see
the served-claim note below).

Notes on individual live results:

- `section1-live-real.test.ts` — this gates rerun (78.84 s, fresh
  temp data dir) produced decision `90499c25…`, implementation
  `a8d61d3e…`, SQLite-selected `dd494607…`, merge claim
  `c3121675…`; memory count 4 post-merge (an extra merged claim vs
  the unit-20 run's 3); restart-repeat current citations matched
  exactly on attempt 2 (attempt 1 differed only by source ordering),
  history on attempt 1; pollution check `before: 4, after: 4`.
  The stale checkout implementation claim `a8d61d3e…` (postgresql)
  stayed active post-merge and asks flagged it in `limitations` —
  the documented unit-20 gap, not a new defect. Compare unit-20
  headline in §5.
- `zvec-live.test.ts` — 2 pass, but the log shows
  `servedBy: typed-error (zvec_unavailable) — served-claim skipped`:
  the daemon answered, the served-claim assertion was skipped, so a
  successful zvec search shape was **not** observed live in this
  gate either (consistent with the outstanding limitation in §6).

The brain/ask/capture/store/freshness/fallback/decisions/shadow/
embeddings/branch/section1/integration files are all in the table
below (they are the enumeration); per the brief they were not
re-run again as "touched" suites in §4.


| File | Pass | Fail | Expects | Exit |
|---|---:|---:|---:|---:|
| `src/services/glimmer/endpoints/config.test.ts` | 7 | 0 | 52 | 0 |
| `src/services/glimmer/endpoints/contracts.test.ts` | 2 | 0 | 11 | 0 |
| `src/services/glimmer/endpoints/decision.test.ts` | 7 | 0 | 20 | 0 |
| `src/services/glimmer/endpoints/decisions.test.ts` | 19 | 0 | 134 | 0 |
| `src/services/glimmer/endpoints/embeddings.test.ts` | 8 | 0 | 21 | 0 |
| `src/services/glimmer/endpoints/llm.test.ts` | 7 | 0 | 26 | 0 |
| `src/services/glimmer/endpoints/llm-live.test.ts` | 1 | 0 | 2 | 0 |
| `tests/glimmer/ask-flush-barrier.test.ts` | 7 | 0 | 35 | 0 |
| `tests/glimmer/ask-live.test.ts` | 1 | 0 | 3 | 0 |
| `tests/glimmer/ask-pollution.test.ts` | 7 | 0 | 36 | 0 |
| `tests/glimmer/ask-service.test.ts` | 10 | 0 | 72 | 0 |
| `tests/glimmer/brain-live.test.ts` | 1 | 0 | 4 | 0 |
| `tests/glimmer/brain-loop.test.ts` | 12 | 0 | 73 | 0 |
| `tests/glimmer/branch-scope.test.ts` | 9 | 0 | 91 | 0 |
| `tests/glimmer/capture-accumulator.test.ts` | 11 | 0 | 34 | 0 |
| `tests/glimmer/capture-core.test.ts` | 3 | 0 | 10 | 0 |
| `tests/glimmer/capture-envelope.test.ts` | 11 | 0 | 21 | 0 |
| `tests/glimmer/capture-ingest.test.ts` | 8 | 0 | 20 | 0 |
| `tests/glimmer/capture-project-resolution.test.ts` | 9 | 0 | 21 | 0 |
| `tests/glimmer/decisions-live.test.ts` | 2 | 0 | 6 | 0 |
| `tests/glimmer/embeddings-brain-ask.test.ts` | 5 | 0 | 19 | 0 |
| `tests/glimmer/embeddings-config.test.ts` | 3 | 0 | 18 | 0 |
| `tests/glimmer/embeddings-live.test.ts` | 1 | 0 | 8 | 0 |
| `tests/glimmer/embeddings-store.test.ts` | 6 | 0 | 27 | 0 |
| `tests/glimmer/fallback.test.ts` | 14 | 0 | 46 | 0 |
| `tests/glimmer/fallback-brain-regression.test.ts` | 2 | 0 | 16 | 0 |
| `tests/glimmer/fallback-composition.test.ts` | 4 | 0 | 20 | 0 |
| `tests/glimmer/freshness-persistent.test.ts` | 5 | 0 | 18 | 0 |
| `tests/glimmer/freshness-service.test.ts` | 7 | 0 | 55 | 0 |
| `tests/glimmer/integration-routes-mcp.test.ts` | 5 | 0 | 36 | 0 |
| `tests/glimmer/integration-runtime.test.ts` | 3 | 0 | 16 | 0 |
| `tests/glimmer/section1-e2e.test.ts` | 2 | 0 | 43 | 0 |
| `tests/glimmer/section1-live-real.test.ts` | 1 | 0 | 35 | 0 |
| `tests/glimmer/shadow.test.ts` | 17 | 0 | 107 | 0 |
| `tests/glimmer/shadow-live.test.ts` | 1 | 0 | 6 | 0 |
| `tests/glimmer/store-dependencies.test.ts` | 5 | 0 | 30 | 0 |
| `tests/glimmer/store-migration.test.ts` | 3 | 0 | 10 | 0 |
| `tests/glimmer/store-scope.test.ts` | 7 | 0 | 22 | 0 |
| `tests/glimmer/store-sqlite.test.ts` | 17 | 0 | 173 | 0 |
| `tests/glimmer/zvec.test.ts` | 11 | 0 | 42 | 0 |
| `tests/glimmer/zvec-live.test.ts` | 2 | 0 | 6 | 0 |


## 4. Touched suites, individually

Each file run in its own `bun test <file>` invocation, §0 isolated
environment. Brain/ask/capture/store/freshness/fallback/decisions/
shadow/embeddings/branch/section1/integration files are covered by
the §3 enumeration and were **not** duplicated here.

- **OpenCode lane** — all 14 `tests/integrations/opencode-*.test.ts`
  files: **288 pass, 0 fail** (876 expects) — exactly the expected
  288.
- **Context session-start** — `tests/cli/handlers/context-session-start.test.ts`:
  90 pass, 0 fail, exit 0.
- **SQLite pair** — `tests/sqlite/session-store-writer-version.test.ts`
  (13 pass) and `tests/worker/http/ingest-committed-tool-use.test.ts`
  (6 pass), each individually, exit 0.
- **MCP spot suites** (Phase-1 gate names mapped to actual files):
  `mcp-http` → `tests/servers/mcp-http.test.ts` (13 pass);
  `local-api-token` → `tests/servers/mcp-http-local-api-token.test.ts`
  (11 pass); `http-server` → `tests/servers/mcp-http-server.test.ts`
  (15 pass); `project-cwd` → `tests/servers/mcp-project-cwd.test.ts`
  (1 pass, **3 skip**, 0 fail — pre-existing skips in that file);
  `runtime-visibility` → **no file found**: no `*runtime-visibility*`
  file under `tests/`/`src/` and no test content referencing
  `runtime-visibility`/`runtimeVisibility` — recorded as
  skip-if-renamed, not a pass claim;
  `tool-schemas` → `tests/servers/mcp-tool-schemas.test.ts`
  (50 pass); `text-format` → `tests/servers/mcp-text-format.test.ts`
  (30 pass); `stdio-cwd` → `tests/servers/mcp-stdio-cwd-resolver.test.ts`
  (5 pass).

**TOTAL (touched suites): 24 files run, 522 pass, 0 fail,
2,154 expect() calls** (all 24 exit 0; `opencode-live-handoff.test.ts`
reports no `expect() calls` line — 10 pass, 0 fail).
Plus 1 named suite skipped as renamed/not-found (`runtime-visibility`).

| File | Pass | Fail | Expects | Exit |
|---|---:|---:|---:|---:|
| `tests/integrations/opencode-config-atomic-writes.test.ts` | 2 | 0 | 7 | 0 |
| `tests/integrations/opencode-context-checkout-scope.test.ts` | 4 | 0 | 7 | 0 |
| `tests/integrations/opencode-live-handoff.test.ts` | 10 | 0 | 0 | 0 |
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
| `tests/cli/handlers/context-session-start.test.ts` | 90 | 0 | 425 | 0 |
| `tests/sqlite/session-store-writer-version.test.ts` | 13 | 0 | 46 | 0 |
| `tests/worker/http/ingest-committed-tool-use.test.ts` | 6 | 0 | 25 | 0 |
| `tests/servers/mcp-http.test.ts` | 13 | 0 | 77 | 0 |
| `tests/servers/mcp-http-local-api-token.test.ts` | 11 | 0 | 26 | 0 |
| `tests/servers/mcp-http-server.test.ts` | 15 | 0 | 53 | 0 |
| `tests/servers/mcp-project-cwd.test.ts` | 1 | 0 | 1 | 0 |
| `tests/servers/mcp-tool-schemas.test.ts` | 50 | 0 | 384 | 0 |
| `tests/servers/mcp-text-format.test.ts` | 30 | 0 | 222 | 0 |
| `tests/servers/mcp-stdio-cwd-resolver.test.ts` | 5 | 0 | 19 | 0 |

## 5. Headlines from the approved predecessor work

Shadow (post-no-limits regeneration, `docs/glimmer-shadow-phase2a.md`,
generated 2026-12-25T10:09:28Z, N=28 synthetic events): generative
`null_content` failures went **24/28 → 0/28** (generative ok 28,
failed 0; decisions ok 28, failed 0). Tradeoff: decisions latency
p50/p95 284/316 ms vs generative 3716/12583 ms (mean 272 vs 5044 ms),
while generative wins on accuracy (75.0% vs 71.4%) and mean function
Jaccard (0.726 vs 0.533); action agreement 64.3%. Small-N caveat in
the shadow doc stands — do not promote on 28 events.

Live smoke (#7/#13/#14, `docs/glimmer-live-opencode.md`): real
`opencode run` capture claim `f24d2d39-46f6-4205-b7af-ed2d31cdb735`
(version `ba40e758…`), direct `POST /api/glimmer/ask` answered citing
`f24d2d39…@v1` + checkout claim `6e342112…@v1`; flag-off rollback
tools/list 26 tools, ask absent/search present, `OFF-SMOKE-OK`.

Live section-1 (#16/#17, `docs/glimmer-live-section1.md`, real
:4000/:8104): 1 pass, 69.03 s; claims decision
`c3263646-48c0-40f0-a14d-e1198f02f769` (PostgreSQL), implementation
`f3eb0bf6-edf1-4c9d-97ce-d640abe07c19`, SQLite-selected
`3c4c4baf-0d89-449b-9e98-7e3fab0f30e6` superseding the PostgreSQL
decision; configured-vs-selected answered, worktree isolation and
merge re-verified, restart-repeat citation signatures exact,
pollution memories 3→3. This gate's own rerun of
`section1-live-real.test.ts` (§3) reproduced all stages on fresh ids.

## 6. Outstanding limitations (unchanged, for the coordinator)

- `DependencyStore` fold-in into `contracts` is pending (the kept
  `worker-service.cjs` still bundles it as a separate store module).
- Stale checkout implementation claim stays active post-merge
  (unit-20 gap; observed again in this gate's §3 rerun as
  `a8d61d3e…` with asks flagging the conflict in `limitations`).
- Embeddings have no backfill for pre-existing claims.
- Zvec successful-search shape still unobserved live: this gate's
  `zvec-live` pass came with `zvec_unavailable` served-claim skip
  (daemon up, but no successful search recorded on the temp
  workspace — indexing/not-found class, as before).
- Fast-lane 706 debt untouched (out of scope for this completion).
- Everything is uncommitted on `feature/glimmer-project-memory`;
  commit only to OUR fork (`afatihakpolat/glimmer-memory`), never
  upstream, never a PR.
- History synthesis occasionally returns `synthesis_fallback` /
  `partial` while still citing the chain (unit-20 note).
- `runtime-visibility` MCP spot suite could not be located (§4);
  its Phase-1 gate coverage is not re-proven here.

## 7. Verdict

- Typecheck (root + viewer): **pass** (exit 0).
- Build: **pass** (exit 0); kept bundles `worker-service.cjs` +
  `mcp-server.cjs` (identical hash), restored
  `server-service` / `transcript-watcher` / `worker-dependencies`;
  dist plugin current vs host (`1EEB165C…`), no re-sync.
- Glimmer enumeration: **41 files, 263 pass, 0 fail, 1,445 expects**.
- Touched suites: **24 files, 522 pass, 0 fail, 2,154 expects**
  (OpenCode lane 288/288 as expected; 1 suite not-found).
- Combined test evidence: **65 files, 785 pass, 0 fail, 3,599
  expect() calls**, every file run individually, exit 0.
- Host end-state: identical to pre-gates (plugin, DB trio, ports,
  no worker, GLIMMER key absent).
