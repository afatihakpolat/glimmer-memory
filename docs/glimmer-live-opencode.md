# Live OpenCode verification — Glimmer project memory (unit 19)

Date: 2026-12-25. Worker: `@live-verify`, mission `sw_11e51b9a`, decision #4 / contract #5.
Workspace: `glimmer-memory`, branch `feature/glimmer-project-memory`, HEAD `27351356b`.
The pre-existing dirty tree (tasks 12–16, 61 `git status` lines) was **not** committed,
rebased, or cleaned. No `src/` files were edited. No re-sync of the host plugin was
performed. No push/PR was made (fork only).

Driver directory (all logs, driver scripts, isolated data, fixture repo):
`C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-live-verify-20261225-053124\`
Isolated `CLAUDE_MEM_DATA_DIR`: `<driver>\data`; isolated `GLIMMER_DATA_DIR`: `<driver>\data\glimmer`.
Fixture repo: `<driver>\fixture-repo` (temp git repo, branch `main`, HEAD `43140d2`).
Alternate worker port: **37877** (verified free before use; host port 37777 left down/as-found).
Fixture marker: `GLIMMER-LIVE-V8KW5L4JQ2`.

## Verdict

| Check | Result |
|---|---|
| Inventory (hashes, ports, processes, backup, settings key-presence) | PASS — see §1 |
| Isolated build `npm run build` + `typecheck:root` (HOME=phase0-home, abs bun, `BUN_INSTALL` unset) | PASS, exit 0 both; build is deterministic (plugin hashes unchanged pre/post) |
| Isolated worker OFF → health 200, MCP `tools/list` | PASS — `ask_project` absent, `search` present (26 tools) |
| Isolated worker ON → health 200, MCP `tools/list` | PASS — only `ask_project` (1 tool) |
| ON prompt 1 (real `opencode run`, explicit local model) → capture | **PASS** — claim `f24d2d39-46f6-4205-b7af-ed2d31cdb735` / version `ba40e758-ec85-469e-a2e8-ee7406676215`, statement contains marker, scope `project`, trust `solid`, active |
| ON prompt 2 via `ask_project` (in-session) | **DEFECT** — tool invoked 4× (auto/history/current/investigate) but every answer was `partial` / `pending_correction`, no sources. Root cause traced in §5/F1. |
| Direct `POST /api/glimmer/ask` cross-check (after first ask session, before further ask sessions polluted the store — `ask-direct1.log` 05:41:01, after prompt 2 at 05:39:59, before prompt2b/2c; `glimmer-query2.txt` 05:40:48 still showed 2 memories) | **PASS** — `answered`, echoes marker, cites both claim ids (see §5) |
| OFF rollback: restart env-unset + `tools/list` + `opencode run` OFF | PASS — ask absent / search present (26 tools); OFF session replied `OFF-SMOKE-OK` |
| End state | PASS — isolated worker stopped, 37777 and 37877 free, no worker processes, host trio identical to inventory, host plugin hash unchanged, host settings still have **no** `GLIMMER_PROJECT_MEMORY` key |

Two defects found live are reported in §7 for the coordinator (no source fixes made here):
**F1** in-session `ask_project` is blocked by its own pending capture buffer;
**F2** repeated ask sessions pollute capture, later turning the same ask into `conflict`.

## 1. Inventory (read-only, before any mutation)

- Synced host plugin `~/.config/opencode/plugins/claude-mem.js`:
  555,869 B, SHA-256 `1EEB165CC0864D04B539B7385A193839B0D3A7770A91B8E8B17BD3462AA7589A`.
- Fresh dist build `dist/opencode-plugin/index.js` at inventory: identical SHA-256
  `1EEB165C…`, 555,869 B. **No mismatch, and no re-sync was done** (and none was needed).
- `~/.config/opencode/opencode.json`: top-level keys `$schema,mcp`; `mcp.servers.claude-mem`
  is `type=local`, command `C:\Users\AFA\.bun\bin\bun.exe`, arg
  `C:\Users\AFA\Documents\GitHub\memory\glimmer-memory\plugin\scripts\mcp-server.cjs`
  (the live fork bundle), no `env` block.
- Processes: three `bun …\plugin\scripts\mcp-server.cjs` processes alive; **no**
  `worker-service.cjs` process. Ports: 37777 FREE, 37877 FREE (chosen),
  4000 LISTEN (LiteLLM), 8104 LISTEN (Glimmer LLM, `/health` and `/v1/models` HTTP 200),
  7999 LISTEN (zvec). `http://127.0.0.1:37777/api/health` unreachable (as-found: down).
  `http://127.0.0.1:4000/health` timed out at probe time (decision endpoint itself was
  exercised successfully by capture — see §5).
- Host legacy DB trio, all matching backup `MANIFEST.txt` exactly:
  - `~/.claude-mem/claude-mem.db` 4,096 B — `2FB9E76BC8B8BB820A77E21342ABE7B079F687749503315E13C0CF95106675E0`
  - `claude-mem.db-wal` 1,726,312 B — `1D3D6F75A19B1C05B0754F87B84D301FFE39DCB31CA9A533239224102C092DCC`
  - `claude-mem.db-shm` 32,768 B — `A01563B4CA87AF5C4CD6EE95E9BB6CF3D97346C70F6B76582CE7DD8881832886`
- Host `~/.claude-mem/settings.json` (key-presence only, values never printed except
  port/data-dir): `GLIMMER_PROJECT_MEMORY` **ABSENT**,
  `CLAUDE_MEM_WORKER_PORT` present = `37777`,
  `CLAUDE_MEM_DATA_DIR` present = `C:\Users\AFA\.claude-mem`.
- Backup `Temp\opencode\backups\glimmer-live-20261225-052812` exists with
  `MANIFEST.txt` (2,905 B) plus `claude-mem/{claude-mem.db, -wal, -shm, settings.json}`,
  `opencode-config/{opencode.jsonc, AGENTS.md}`, `opencode-plugins/agent-configured-model.ts`.
  MANIFEST `OK=True` entries agree with the live trio hashes above.
  Restore commands (not needed — host files were never written by this task; do not
  whole-file-restore settings if a future smoke adds GLIMMER keys — remove those keys
  surgically instead):
  ```powershell
  Copy-Item 'C:\Users\AFA\AppData\Local\Temp\opencode\backups\glimmer-live-20261225-052812\claude-mem\claude-mem.db*'     -Destination "$env:USERPROFILE\.claude-mem\" -Force
  Copy-Item 'C:\Users\AFA\AppData\Local\Temp\opencode\backups\glimmer-live-20261225-052812\opencode-config\opencode.jsonc' -Destination "$env:USERPROFILE\.config\opencode\" -Force
  # settings.json / claude-mem.js: restore only if a future change is documented; verify MANIFEST hashes after.
  ```
- Toolchain: bun 1.5.0 at `C:\Users\AFA\.bun\bin\bun.exe` (not on PATH), node v24.19.0,
  npm 11.7.0, opencode v2.6.7. `opencode run --help` shows
  `--standalone --format json --auto --model provider/model#variant`; no `--dir` (cwd is used).

## 2. Build (serialized before all smokes)

```powershell
$env:HOME = 'C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home'
Remove-Item Env:BUN_INSTALL -ErrorAction SilentlyContinue
npm run build          # exit 0 — all build targets compiled
npm run typecheck:root # exit 0 (tsc --noEmit)
```

Plugin-bundle inventory: SHA-256 of every `plugin/scripts/*` file was taken before and
after the build — **identical** (build is deterministic from the dirty tree). `git status`
still shows exactly the same 10 modified `plugin/scripts/*` files as before the build
(pre-existing dirty-tree bundles, not build churn); nothing was restored or discarded.
Glimmer wiring present in the rebuilt bundles: `worker-service.cjs` contains
`GLIMMER_PROJECT_MEMORY` (3×), `api/glimmer/ask` (1×), `gemini-decision-1` (2×),
`text-embedding-v4` (1×); `mcp-server.cjs` contains `ask_project` (3×),
`GLIMMER_PROJECT_MEMORY`, `api/glimmer/ask`; `dist/opencode-plugin/index.js` contains
`GLIMMER_PROJECT_MEMORY` (7×). `dist` hash after build is still
`1EEB165C…` = host copy. `dist`/`plugin` output was **not** copied over the host.

## 3. Isolation setup

- Settings shim: a bun script copied the host `settings.json` **opaquely** (bytes never
  printed) and anchored-replaced only the first `"CLAUDE_MEM_WORKER_PORT"` value
  `"37777"` → `"37877"` (same length, 2,427 B in/out). Shim verification output was
  limited to: port `37877`, `CLAUDE_MEM_DATA_DIR` still the host value in the shim file,
  `GLIMMER_PROJECT_MEMORY` absent. Env `CLAUDE_MEM_DATA_DIR` takes precedence over the
  shim's data-dir value (`SettingsDefaultsManager.get` / `loadFromFile` env overrides,
  verified in source and by the isolated `claude-mem.db` being created in `<driver>\data`).
- Worker driver (`workerctl.ps1`): runs the fork bundle from the repo cwd with
  `CLAUDE_MEM_WORKER_SCRIPT_PATH=<repo>\plugin\scripts\worker-service.cjs`,
  `CLAUDE_MEM_DATA_DIR=<driver>\data`, `GLIMMER_DATA_DIR=<driver>\data\glimmer`,
  `CLAUDE_MEM_WORKER_PORT=37877`, `CLAUDE_MEM_WORKER_HOST=127.0.0.1`, and
  `GLIMMER_PROJECT_MEMORY=1` (ON) or unset (OFF). Decision/LLM/embedding overrides were
  cleared so defaults apply (`:4000` `gemini-decision-1`, `:8104` `muse-glimmer-1.5-30b`,
  embeddings `:4000` `text-embedding-v4`).
- **Driver finding (not a source defect):** the first `worker-service.cjs start` (run from
  the workspace root, no override) selected the marketplace copy
  `~\.claude\plugins\marketplaces\thedotmack\plugin\scripts\worker-service.cjs` (v13.4.0,
  incomplete dependency closure) and died on `Cannot find module 'zod/v3'`; a 2-minute
  Windows spawn-cooldown marker (`.worker-start-attempted`) then suppressed a retry with
  the stale error. Running from the repo cwd plus the `CLAUDE_MEM_WORKER_SCRIPT_PATH`
  override, and clearing that marker in the *isolated* data dir only, fixed it. The
  `start` then returned `{"continue":true,"status":"ready"}` and `/api/health` was HTTP 200
  on poll 0.

## 4. Env matrix (per process; no secret values)

| Process | `GLIMMER_PROJECT_MEMORY` | `CLAUDE_MEM_DATA_DIR` | `GLIMMER_DATA_DIR` | `CLAUDE_MEM_WORKER_PORT` | `HOME` |
|---|---|---|---|---|---|
| Build | — | — | — | — | `…\glimmer-phase0-home` (isolated) |
| Isolated worker, OFF probe | unset | `<driver>\data` | `<driver>\data\glimmer` | 37877 | real (inherited) |
| Isolated worker, ON smoke | `1` | `<driver>\data` | `<driver>\data\glimmer` | 37877 | real (inherited) |
| MCP `tools/list` probe | `1` (ON) / unset (OFF) | `<driver>\data` | (inherited) | 37877 | real (inherited) |
| `opencode run` prompt 1 & 2 | `1` | `<driver>\data` | `<driver>\data\glimmer` | 37877 | **real inherited** (so opencode finds user config/plugins) |
| `opencode run` OFF smoke | unset | `<driver>\data` | `<driver>\data\glimmer` | 37877 | real (inherited) |
| Direct `POST /api/glimmer/ask` | — (worker env fixed at start) | — | — | 37877 | — |

## 5. Smoke evidence

### Flag-OFF probe first (worker OFF, before any ON capture)
`bun mcp-tools.ts <repo> 0` (raw JSON-RPC `initialize` → `tools/list` against
`plugin/scripts/mcp-server.cjs`, `CLAUDE_MEM_WORKER_AUTOSTART=false`):
`tool_count=26`, `ask_project_present=false`, `search_present=true`.
Repeated after the ON phase (rollback) with identical result.

### ON prompt 1 — capture
```powershell
opencode run --standalone --format json --auto --model 'capy-muse-4/muse-glimmer-1.5-30b#xhigh' `
  "Project decision for this fixture repository: GLIMMER-LIVE-V8KW5L4JQ2 - we selected PostgreSQL for the fixture database. … Please acknowledge this decision and do not change any files."
# cwd=<driver>\fixture-repo, ON env (§4). Exit 0, session ses_d53392b7cffe4yewa4yyoaxwvL
```
Model text (redacted to the relevant line): “Acknowledged: **GLIMMER-LIVE-V8KW5L4JQ2** —
PostgreSQL is selected for the fixture database, as specified by `engine = postgresql`
in `config/db.toml`. No files have been changed.”

Polling the isolated Glimmer DB read-only (`bun:sqlite`, `memory_versions` — the schema
has no `claims` table) found, within the 120 s budget (recorded `2026-12-25T10:38:09.536Z`,
≈44 s after the prompt):
```json
{"version_id":"ba40e758-ec85-469e-a2e8-ee7406676215",
 "memory_id":"f24d2d39-46f6-4205-b7af-ed2d31cdb735","revision":1,
 "subject":"fixture database","predicate":"selected_engine","object":"PostgreSQL",
 "statement":"Decision GLIMMER-LIVE-V8KW5L4JQ2 selected PostgreSQL for the fixture database.",
 "scope_kind":"project","scope_project_id":"91a4781e-7455-4e8c-93bf-8220e618b87b",
 "trust_tier":"solid","lifecycle_state":"active","actor":"brain-loop"}
```
A second, checkout-scoped claim was also captured:
`6e342112-fdd4-4651-93e2-47584218928a` — `config/db.toml` / `engine` / `postgresql`
(“config/db.toml specifies engine = postgresql.”), scope `checkout`.
Project resolved server-side by git common dir (`identity_kind=git_common_dir`),
checkout `3de2f4dc-fbc7-4a6b-bc99-a61e110082c0`, branch `main`.

### ON prompt 2 — `ask_project` (in-session) and direct cross-check
New `opencode run` session `ses_d5336ec7effenVTTgZEb07t3Ap` with
“Which database did we select for this fixture and why? Use ask_project.”
The `--format json` log proves `ask_project` invocation (`tools["claude-mem"].ask_project`,
modes `auto`, then `history`/`current`/`investigate`) — but every response was:
`{"status":"partial","answer":"A pending capture correction is still being processed, so the current state is not settled yet.","sources":[],"limitations":["pending_correction"]}`.
A second session (`ses_d5335c056ffeWb9NS9chDb1dLK`) and a third that waited 45 s first
(`ses_d53354cc6ffefMDmaNZmIa7HUg`) behaved identically.

Direct cross-check (bun `fetch` POST `http://127.0.0.1:37877/api/glimmer/ask`,
`{question, mode:"auto", cwd:<fixture-repo>}`, saved as `ask-direct1.log` 05:41:01)
taken after the first ask session (05:39:59) and **before** further ask sessions
(prompt2b/2c) polluted the store — `glimmer-query2.txt` at 05:40:48 still showed
2 memories — returned:
```json
{"status":"answered",
 "answer":"The fixture database was selected as PostgreSQL under project decision GLIMMER-LIVE-V8KW5L4JQ2. The evidence gives no reason or rationale for the choice. Separately, the checkout configuration config/db.toml specifies engine = postgresql, which is the configured (live file) state, not the selection decision itself.",
 "sources":[{"id":"f24d2d39-46f6-4205-b7af-ed2d31cdb735","kind":"claim","locator":"memory:f24d2d39-46f6-4205-b7af-ed2d31cdb735@v1","scope":{"kind":"project",…}},
            {"id":"6e342112-fdd4-4651-93e2-47584218928a","kind":"claim","locator":"memory:6e342112-fdd4-4651-93e2-47584218928a@v1","scope":{"kind":"checkout",…}}],
 "limitations":["No rationale for the selection is provided in the evidence."]}
```
The honest “no rationale” is correct: prompt 1 stated the selection and the config, not a why.

### OFF rollback
Worker stopped (`port 37877 FREE`), restarted env-unset (`status: ready`, health 200,
pid 77452). `tools/list` again: 26 tools, `ask_project` absent, `search` present.
OFF `opencode run` (same model, prompt “Reply with exactly: OFF-SMOKE-OK …”, exit 0,
session `ses_d5332f7b1ffeUC1OUTQGoVN4jK`) replied exactly `OFF-SMOKE-OK` with no tool use.

## 6. End state (verified after stopping the isolated worker)

- `workerctl stop`: `port 37877 FREE`; 37777 also FREE; no `worker-service.cjs` processes.
- Host trio re-hash **identical** to §1 (main `2FB9E76B…`, WAL `1D3D6F75…`, SHM `A01563B4…`;
  lengths/mtimes unchanged — no WAL drift, because all worker traffic used the isolated data dir).
- Host plugin `~/.config/opencode/plugins/claude-mem.js` still
  `1EEB165CC0864D04B539B7385A193839B0D3A7770A91B8E8B17BD3462AA7589A` (untouched, no re-sync).
- Host settings: `GLIMMER_PROJECT_MEMORY` still ABSENT; port still `37777`.
- Repo: only the pre-existing dirty tree (61 status lines); this task added only
  `docs/glimmer-live-opencode.md`. The isolated driver/fixture state lives under
  `Temp\opencode\glimmer-live-verify-20261225-053124\` and may be discarded.

## 7. Findings (defects — reported, not fixed; no `src/` edits)

- **F1 — In-session `ask_project` self-blocks.** `AskService.waitForWatermark()`
  (`src/services/glimmer/ask/ask-service.ts:230-247`) polls for up to
  `DEFAULT_ASK_CONFIG.deadlineMs = 2_000` ms, while the capture watermark is
  `{ pending: accumulator.getCounters().bufferedEvents }`
  (`src/services/glimmer/index.ts:288`) — *all* buffered events, not only
  decision/correction ones, against a 30 s idle flush. Any ask issued from inside a
  live session therefore sees its own (and the session's) unflushed prompt and returns
  `partial` / `pending_correction` with no sources — observed in 3 independent ON
  sessions, including one that waited 45 s first. Only asks issued *after* the session
  ended and the buffer flushed answered. This breaks the §1 scenario's “agent asks
  during work” expectation and should be re-scoped (e.g. watermark per-ask-session
  exclusion, or decision/correction-only pending) before unit 20/21 rely on in-session asks.
- **F2 — Ask sessions pollute capture and create conflicts.** After the prompt-2
  sessions, the isolated store grew from 2 memories to 23 (evidence 2 → 80), and a
  later direct ask returned `status: conflict` over two branch-scoped claims derived
  from the asking sessions themselves
  (`2c9bf5f6-4297-4f45-8ad1-e910e6eff84d` vs `7eb855da-480a-49c9-972d-7cd5ff1aab20`).
  Raw artifact: driver-dir `ask-direct-conflict.log` (05:43:51, copied verbatim from
  the retained shell output of that run — HTTP 200, `status: conflict`,
  `limitations: ["conflicting_claims"]`, both claim ids in `sources`).
  The original marker claim `f24d2d39…@v1` remained unchanged and active throughout.
  Ask/question traffic should not manufacture competing `selected_engine_and_reason`
  decisions; this needs a capture-side guard (see F1 — the pending question is likely
  being classified as a decision).
- **F3 (minor, driver-side, worked around):** `worker-service.cjs start` from a
  non-repo cwd selects the marketplace worker (v13.4.0) instead of the fork bundle, and
  the 2-minute Windows spawn-cooldown marker then masks retries with the stale
  `zod/v3` error. The documented workaround (repo cwd + `CLAUDE_MEM_WORKER_SCRIPT_PATH`
  override) worked reliably; worth a note in operator docs, not a code change on this evidence.

## 8. Limits

- The “why” was not in the fixture decision, so ask answers correctly report no rationale.
- Live section-1 (unit 20) and final gates (unit 21) were out of scope for this unit;
  this report covers inventory, build, isolated worker, MCP probes, ON capture/ask, and
  OFF rollback only.
- Full transcripts/logs are in the driver directory (§ header); excerpts above are
  redacted to status/ids/answers and contain no settings contents or secret values.
