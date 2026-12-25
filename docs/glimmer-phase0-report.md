# Glimmer Phase 0 — Baseline & Audit Report

- **Mission / task:** `sw_73b57c85`, task 1 — Phase 0 remainder (gate contract #5, assignment #6)
- **Author:** @phase0-baseline (worker)
- **Date:** 2026-12-25
- **Baseline under test:** `glimmer-memory/` on branch `feature/glimmer-project-memory` @ `862d55d36a6231c0e78bf5361e5359b354ccdf19` (`v17.20.1`, "Release 17.20.1"). Tracked tree was clean before work and is clean again after restoring build-regenerated bundles (see §1.4).
- **Deliverables (owned globs only):** this report (`docs/glimmer-phase0-report.md`) and `tests/glimmer/fixtures/section1-scenario.md`.
- **Exclusions honoured:** no `src/` changes, no hand edits to generated `plugin/`, no `claude-mem install`, no host-hook or settings changes, no cloud calls except `http://127.0.0.1:8104` (and the local zvec-grep daemon at `127.0.0.1:7999`, probed read-only via MCP). All baseline commands ran under an isolated temp HOME (see §0).

## Verdict — gate items (contract #5)

| # | Gate item | Result |
|---|---|---|
| 1 | Isolated-HOME Bun provision + baseline at 862d55d: root+viewer typecheck, `npm run build`, fast tests + OpenCode adapter tests | **FAIL — baseline is broken on this host (see §1.3).** Bun provisioned (isolated re-run; first attempt incident disclosed in §0.2). Typecheck PASS, build PASS, OpenCode adapter tests PASS (288/288). Fast lane: `npm test` exit 1 — **20,188 pass / 521 skip / 706 fail / 21,715 tests** across 4 batches (1,960 files). Every failure is named in Appendix A. Spot re-runs show the failure set is a mix of Windows-platform failures and batch-order/mock-leakage artefacts, with at least one file (`context-session-start`) passing alone — so "706 fail" is a batch-mode number, not 706 independent defects. Phase 1 spawning is **blocked until the coordinator triages this** (see §7). |
| 2 | Write-path inventory, every legacy persistent write classified intercept / isolate / disable | **PASS (static audit)** — §2. Method/limitations stated; no runtime tracing was done. |
| 3 | OpenCode capability matrix (core/v1/v2 → envelope; gaps; injection to keep OFF) | **PASS** — §3. |
| 4 | Endpoint probes vs 127.0.0.1:8104 (models, health, chat at realistic budgets, embeddings 404) | **PASS** — §4. |
| 5 | Zvec-Grep probe: availability / version / pinned revision or fallback | **PASS with limitation** — §5. Daemon+MCP present, models present, **no CLI binary and no version string discoverable**; fallback (rg 16.0.0 + direct reads) verified. |
| 6 | Fixture: v1 §1 scenario extracted read-only into `tests/glimmer/fixtures/section1-scenario.md` | **PASS** — §6. |

**Blocker status: BLOCKER — fast lane fails (706/21,715).** *Update (post-#13, responding to advisor #19): Appendix B now categorizes all 705 named failures by error signature + file area. The coordinator's triage (#17) accepted this as recorded baseline debt with a narrowed gate; Appendix B is the evidence check the advisor asked for — see §7 note 1 and Appendix B before relying on "no regressions in touched-area suites".* Per the brief, no unrelated breakage was fixed. The fast lane is **not** a clean baseline on this Windows host with Bun 1.5.0: §1.3 / Appendix A enumerate every failure by name, and spot re-runs classify the main causes (Windows `mkdir -p`/POSIX-exec-bit/EBUSY cleanup failures; `mock.module` leakage between files in a shared batch; my isolated `BUN_INSTALL`/`PATH` leaking into one test file — that one passes clean). Phase 1 tasks 2–7 must not spawn until the coordinator decides whether to (a) budget baseline repair, (b) accept a narrowed Phase 1 gate (typecheck + build + OpenCode adapter tests, which pass), or (c) re-baseline on a different Bun/CI environment. Separately, the first Bun-provision attempt installed into the pre-existing real `~/.bun` (disclosed, §0.2); the isolated re-provision succeeded and all baseline commands used it. This is a process incident, not a code blocker.

---

## 0. Isolation method

### 0.1 Intended setup

Temp HOME: `C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home`
Bun install root: `<temp HOME>\.bun` (`BUN_INSTALL`). Every baseline command was run after sourcing `C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-work\isolated-env.ps1`, which sets (process-scoped only):

```
BUN_INSTALL=<temp HOME>\.bun   HOME=<temp HOME>   USERPROFILE=<temp HOME>
APPDATA=<temp HOME>\AppData\Roaming   LOCALAPPDATA=<temp HOME>\AppData\Local
NPM_CONFIG_CACHE=<temp HOME>\.npm-cache   XDG_CACHE_HOME=<temp HOME>\.cache
PATH=<temp HOME>\.bun\bin;<original PATH>
CLAUDE_MEM_DATA_DIR=<temp HOME>\.claude-mem-phase0
```

`tests/runner-preload.ts` deletes `CLAUDE_MEM_DATA_DIR` for test processes anyway, so test data roots are per-run temp dirs regardless.

### 0.2 Bun provision — installer inspection and a disclosed first-attempt incident

Before running anything, the official Windows installer was downloaded to a temp file and read in full:
`https://bun.sh/install.ps1` → `…\glimmer-phase0-work\install.ps1` (12,715 bytes).
Findings from inspection:

- Install root is `$env:BUN_INSTALL` else `${Home}\.bun`; target `bun-windows-x64.zip` from `https://github.com/oven-sh/bun/releases/latest/download/`, downloaded with `curl.exe`, extracted with `Expand-Archive`, `bun.exe --revision` self-check, then `bun completions`.
- **No checksum verification in the installer** (unlike the repo's own `src/npx-cli/install/setup-runtime.ts:418-439`, which downloads `SHASUMS256.txt` and refuses unverified assets). Noted as a provisioning risk; the isolated binary was still verified by `--version`/`--revision` execution.
- Host side effects, all switchable: user `PATH` registry write (`Write-Env`, HKCU `Environment`), HKCU `Uninstall\Bun` registration, PowerShell completions/profile. All three were suppressed with `-NoPathUpdate -NoRegisterInstallation -NoCompletions`.

**First attempt went to the real home.** PowerShell's automatic variable `$HOME` is read-only, so my first script's `$home=…` assignment failed and the subsequent `$env:BUN_INSTALL="$home\.bun"` silently resolved to `C:\Users\AFA\.bun`. The installer therefore installed Bun 1.5.0 into the **pre-existing** `C:\Users\AFA\.bun` (dated 22 Mar 2026 before). Mitigating facts, verified after the fact: `-NoPathUpdate` and `-NoRegisterInstallation` did take effect (no PATH change, no new uninstall key — one already existed); the host `.claude-mem` directory was **not touched** (latest mtime still 8 Apr 2026, `claude-mem.db` untouched); no `claude-mem install` and no hook changes were run at any point. The pre-existing `.bun` was left as-is (deleting it would have removed a pre-existing install).

**Isolated re-provision (the one used for all baseline work):** same inspected script, variable renamed to `$ph`, all isolation env vars set. Result:

```
Bun 1.5.0 was installed successfully!
The binary is located at C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home\.bun\bin\bun.exe
Skipping adding '…\glimmer-phase0-home\.bun\bin' to the user's %PATH%
installer exit=0
$ bun --version    → 1.5.0
$ bun --revision   → 1.5.0+9749a871a
```

Satisfies `package.json` engines `bun >=1.2.16` (and Node v24.19.0 / npm 11.7.0, engines `^20.19.0 || >=22.12.0`).

### 0.3 Pre-flight state (before any install)

`bun: command not found`; `node_modules` absent; `git status` clean; `git log -1` = `862d55d… (HEAD -> feature/glimmer-project-memory, tag: v17.20.1)`. The root has **no committed lockfile** (`bun.lock` / `package-lock.json` are gitignored; only `plugin/bun.lock` is tracked), so `bun install` resolves fresh — a reproducibility note for Phase 1 pinning.

---

## 1. Baseline at 862d55d

All commands below ran under the isolated environment of §0.1 from `glimmer-memory/`. Raw logs are in the temp work dir (`…\glimmer-phase0-work\*.log`); excerpts below are the load-bearing lines.

### 1.1 Dependency install

```
bun install --frozen-lockfile        → exit 0
  bun install v1.5.0 (9749a871a)
  Resolved, downloaded and extracted [1515]
  warn: tree-sitter-cli's postinstall cost you 30.1s
  + @anthropic-ai/claude-agent-sdk@0.3.358, … (1515 packages)
```

`--frozen-lockfile` exited 0 (no root lockfile existed to freeze against; a gitignored `bun.lock` was generated). `git status` remained clean afterwards (`node_modules` + root `bun.lock` are gitignored). No `postinstall`/`prepare` script exists in `package.json`.

### 1.2 Typecheck — PASS

```
npm run typecheck                     → exit 0
  typecheck:root   → node node_modules/typescript/bin/tsc --noEmit            (clean)
  typecheck:viewer → node node_modules/typescript/bin/tsc --noEmit -p src/ui/viewer/tsconfig.json   (clean)
```

### 1.3 Tests

**OpenCode adapter tests — PASS (288/288):**

```
bun test tests/integrations/opencode-*.test.ts   (14 files, listed in §1.3 note)
  288 pass / 0 fail / 876 expect() calls / Ran 288 tests across 14 files. [5.82s]
```

Files: `opencode-config-atomic-writes`, `opencode-context-checkout-scope`, `opencode-live-handoff`, `opencode-local-api-token`, `opencode-plugin-compaction-save`, `opencode-plugin-contract`, `opencode-plugin-dropped-arguments`, `opencode-plugin-v2-contract`, `opencode-semantic-injection`, `opencode-smart-search`, `opencode-tool-missing-keys`, `opencode-v2-enrich-all-tools`, `opencode-v2-failed-evidence`, `opencode-v2-native-tools`.

**Fast lane — FAIL (exit 1).**

```
npm test   (= bun scripts/test-lanes.ts fast)
  [test-lanes] fast: 1960 files in 4 bun test run(s)
  batch 1:  7,190 pass / 177 skip / 285 fail   Ran 7,652 tests across 673 files. [472.04s]
  batch 2:  6,111 pass / 169 skip /  80 fail   Ran 6,360 tests across 632 files. [309.50s]
  batch 3:  6,867 pass / 134 skip / 255 fail   Ran 7,256 tests across 613 files. [422.69s]
  batch 4:    320 pass /  41 skip /  86 fail   Ran   447 tests across  42 files. [78.40s]
  TOTAL:    20,188 pass / 521 skip / 706 fail   21,715 tests, exit 1
```

Every failure is listed by file + test name in **Appendix A** (705 `(fail)` lines extracted from the raw log; batch summaries total 706 — one failure is unnamed/truncated in the log). The lane took ~21 min under the isolated environment. **No failures were fixed.**

Classification from spot re-runs in a *clean* environment (no `BUN_INSTALL`, no `CLAUDE_MEM_DATA_DIR`, no bun on `PATH`, empty temp HOME, isolated Bun invoked by absolute path) — done **after** the lane finished, one file at a time:

| Re-run | Result | Verdict |
|---|---|---|
| `tests/setup-runtime.test.ts` (alone, clean) | **95 pass / 6 skip / 0 fail** | **Environment-induced by my isolation.** In the lane, `BUN_INSTALL` (and the prepended bun `bin`) leaked into the test's `spawnSync(process.env)` child; `getBunPath` honours `BUN_INSTALL` first (`tool-path.ts:38`), so the fake `bun.cmd` echoing `1.2.16` lost to the real 1.5.0. The lane also failed its two sibling tests (`rejects Bun 1.1.42`, `rejects Bun 1.2.15`) for the same reason. Not a code defect. |
| `tests/cli/handlers/context-session-start.test.ts` (alone, clean) | **90 pass / 0 fail** | **Batch-order artefact.** In the lane it contributed 83 failures, including `getViewerBaseUrl is not a function` at `src/cli/handlers/context.ts:946` — the test's `mock.module` for `worker-utils.js` omits `getViewerBaseUrl`, and the failure only appears when a preceding file in the same batch leaks a partial mock (the file's own header warns about exactly this leak). Passes alone. |
| `tests/branch-scope/branch-visibility.test.ts` (alone, clean) | **24 fail** (all `resolveBranchScope`) | **Windows-platform failure, pre-existing on this host.** Every test dies at `execFileSync('mkdir', ['-p', dir])` (`branch-visibility.test.ts:26`): `Executable not found in $PATH: "mkdir"` (ENOENT). POSIX-ism in the test fixture, not in the code under test. |
| `tests/cli/handlers/context-session-start.test.ts` + `branch-visibility.test.ts` together (clean) | 93 pass / 24 fail | Confirms the above split: only the `mkdir` failures remain. |

The remaining failures (Appendix A) were **not** individually re-run — 706 names is a triage list for the coordinator, not a claim that each is an independent defect. Dominant visible patterns in the log: Windows `mkdir -p` / POSIX exec-bit / `EBUSY: resource busy or locked` temp-dir cleanup (`tests/year-review-2026/*`, `wrapped-lease-*`), macOS/Linux path expectations (`getAmpSettingsPath` macOS), and clusters in `work-view-*` / `context-session-start` consistent with batch mock leakage. A coordinator decision is required: repair the baseline, narrow the Phase 1 gate to the passing checks (typecheck + build + OpenCode adapter tests), or re-baseline elsewhere. This worker's brief forbids silently fixing unrelated breakage, so nothing was changed.

### 1.4 Bundle build — PASS

```
npm run build                         → exit 0
  ✓ hooks module built (36.66 KB) · npx-cli (2667.52 KB) · bug-report (1157.84 KB)
  ✓ openclaw plugin (16.49 KB) · eve memory provider (26.96 KB) · OpenCode plugin (542.05 KB)
  ✓ Pi / DeepSeek Harness plugins · distribution files verified · Rule A templates match
  🔒 Generating plugin/bun.lock … 91 packages installed [12.40s]
```

The build regenerated 8 tracked generated files (`plugin/scripts/{mcp-server,server-service,transcript-watcher,worker-dependencies}.cjs` + `.map`, 357 insertions / 357 deletions — rebuild churn only). These were restored with `git checkout -- plugin/` so the only tracked changes are the owned deliverables; the build evidence above stands. (A first `git checkout -- plugin/ dist/ openclaw/` failed atomically because `dist/` is untracked; the `plugin/`-only retry succeeded. `git status` clean.)

---

## 2. Legacy write-path inventory (static audit)

**Method:** grep/reading of `src/services/sqlite/*`, `src/services/worker/http/routes/*`, `src/shared/hook-spool.ts`, `src/services/worker/SessionManager.ts`, `src/servers/mcp-server.ts`, `src/shared/SettingsDefaultsManager.ts`, `src/storage/{postgres,sqlite}/schema.ts`, plus the architecture docs. No runtime tracing — a write path that only fires under a feature flag or a specific host is classified from its code path, and that uncertainty is noted. **Intercept-before-persistence** is the Phase 1 requirement: the Glimmer envelope must be produced upstream of every `intercept` row, and the legacy write must be suppressed in Glimmer mode (never dual-written — Scope v2 §7, AGENTS.md).

Classification: **intercept** = capture into the Glimmer envelope before this write, suppress the legacy write in Glimmer mode; **isolate** = keep in the legacy data dir/port, never read by or written by the Glimmer brain; **disable** = off in Glimmer mode entirely.

| # | Write path (evidence) | Persistent target | Glimmer disposition |
|---|---|---|---|
| W1 | `POST /api/sessions/init` → `SessionManager` → `SessionStore.createSDKSession` + `saveUserPrompt` (`SessionStore.ts:1539, 2022, 4622`) | `sdk_sessions`, `user_prompts` (+ FTS/satellites), `private_prompt_turns` (562), `workspace_prompt_sources` (623) | **INTERCEPT** — the user-prompt capture point. User messages with no following tool call arrive here and nowhere else (§3). Must be captured into the envelope and the legacy `user_prompts` write suppressed in Glimmer mode. |
| W2 | `POST /api/sessions/observations` → `SessionManager` → `SessionStore` observation ingest | `observations` (1559), `observation_files` (585), `observation_opens` (448), `committed_observation_tool_uses` (2506), dedup `token_df`/`dedup_meta`/`observation_dedup_candidates` (728-746), observation FTS | **INTERCEPT** — primary tool/assistant capture. Route into the decision head before observation generation; suppress legacy observation rows in Glimmer mode. |
| W3 | `POST /api/sessions/summarize` → provider dispatch → `SessionStore` summary write | `session_summaries` (1575) | **INTERCEPT event / DISABLE legacy write** — session-end/compaction signal is an envelope event; the legacy generative summary must not be written in Glimmer mode. |
| W4 | `POST /api/sessions/session-end` | session-close state, spool `session_end` | **INTERCEPT** (signal only) — no legacy session-close persistence needed by the brain. |
| W5 | Tool-use recording on observation ingest | `tool_uses` (tool-uses.ts:166) + `tool_uses_fts` / search index (`tool-use-search.ts`) | **INTERCEPT** at W2 (same event); the `tool_uses` + FTS tables themselves **ISOLATE** — legacy recall only. |
| W6 | Transcript archive watcher | `transcript_events` + FTS (`transcript-archive.ts:60,146`), `blocks` (239) | **ISOLATE** — preserve as source evidence only. The transcript-watched *observation generation* feeding it is **DISABLE** in Glimmer mode (no inference from archived transcripts; AGENTS.md: transcripts are not inference work). |
| W7 | Transcript segments / meta | `transcript_segments` (transcript-segments.ts:42), `transcript_meta*` + FTS (transcript-meta.ts:27) | **ISOLATE**. |
| W8 | Hook spool — durable metadata kinds: `session_end`, `subagent_stop`, `advisor_calls`, `deliverables`, `remote_deliverables`, `work_state_telemetry` (`hook-spool.ts:35,38`; one JSON file per event under the data dir) | spool directory → drained into `SessionStore`/`work_state_*` etc. | **ISOLATE** — metadata only; per `hook-spool.ts:11-18` and AGENTS.md, spool content must never become inference replay. Legacy inference kinds (`observation`/`file_edit`/`summarize`) are legacy wire shapes only (`DurableHookSpoolKind` excludes them) — **INTERCEPT** the live handoff instead. |
| W9 | Live observer handoff (`deliverLiveObserverHandoff`, 250 ms, at-most-once) → `SessionMessageBuffer` (RAM, ≤128/session, ≤1024/worker, 5-min expiry) | RAM only (no persistence) | **KEEP PATTERN** — not a persistent write. Glimmer capture must reuse this shape: bounded RAM, discard-on-outage, no replay store. |
| W10 | Loss ledger | `observer-loss.json` (atomic, locked, counts only) | **ISOLATE + replicate pattern** — counts/kinds only, no payloads. Glimmer needs its own ledger in its own data dir; do not read/write the legacy file. |
| W11 | Search vectors / embeddings | `search_vectors`, `search_vector_failures`, `search_index_*` (search-vectors.ts:40-99); `VectorIndexer`/`LocalEmbedder`/`RemoteEmbedder` | **DISABLE** in Phase 1 — no embeddings endpoint at 8104 (§4); retrieval is FTS/exact + graph only. |
| W12 | Cloud sync | `sync_outbox`, `sync_dead_letter`, `sync_pull_quarantine`, `sync_state`, `sync_content_outbox`, `sync_entity_heads`, `sync_launch_exclusions` (SessionStore.ts:97-1280); `src/services/sync/*` (CloudSync, SyncClient, …) | **DISABLE** — hub URL empty by default (`SettingsDefaultsManager.ts:865`) helps, but a device id is minted/persisted on start (866). Glimmer mode must not start CloudSync. Separate data dir/port is mandatory. |
| W13 | Hosted/server store | `src/storage/postgres/schema.ts` (teams, projects, `observations`, `observation_embeddings`, `server_sessions`, `agent_events`, `usage_events`…); `src/storage/sqlite/schema.ts` (`memory_items`, …) | **ISOLATE / reference only** — not the claim graph (Scope v2 §7). Phase 1 store is local SQLite behind an interface (decision #4). |
| W14 | Context injection | `ContextBuilder.ts` → `GET /api/context/inject`, `POST /api/context/semantic`, `POST /api/context/rules` (SearchRoutes.ts:475-479); plugin `experimental.chat.system.transform` (v1) / `session.hook("context")` (v2) | **DISABLE** — ask-only in Glimmer mode. Note the session-level injection has **no settings gate** (§3.4); it must be flag-gated before registration, not merely turned off by setting. |
| W15 | Agent-facing MCP tools | `src/servers/mcp-server.ts:679-931`: `dumb_search`, `save_memory`, `search`, `timeline`, `get_observations`, `get_tool_uses`, `get_transcript_segment` | **DISABLE / REPLACE** with the single `ask_project` operation in Glimmer mode. `save_memory` (no-evidence note saving) does not carry over. |
| W16 | OpenCode custom tools | `claude_mem_search` / `_timeline` / `_get_observations` (v1 `tool` map, v2 `ctx.tool.transform`) | **DISABLE** in Glimmer mode (same reason as W15). |
| W17 | Semantic per-prompt injection | `CLAUDE_MEM_SEMANTIC_INJECT` (default `'false'`, SettingsDefaultsManager.ts:821) → `POST /api/context/semantic` | **DISABLE explicitly** — default is off, but Glimmer config must pin it off; `primeSemanticContext` still runs and can attach a synthetic part on every user message when enabled. |
| W18 | Work state | `work_state_entries` (work-state.ts:42), `work_state_telemetry_receipts` (`src/services/telemetry/work-state.ts:17`); `CLAUDE_MEM_WORK_STATE_ENABLED` default `'true'` (782) | **ISOLATE** — legacy work-state tracking; Glimmer mode must not advertise `work_state_*` tools or write these rows. |
| W19 | Deliverables | `deliverables`, `remote_deliverable_reviews`, `deliverable_review_files` (deliverables.ts:58-94) + spool kinds (W8) | **ISOLATE** — deliverable-to-disk is excluded in Glimmer mode; the running service never writes project docs (Scope v2 §7, v1 §2). |
| W20 | Media capture | `src/services/media/store.ts` (writeFileSync+fsync), `converter.ts`, `MediaRoutes.ts` | **DISABLE** — no media capture in Phase 1. |
| W21 | Telemetry | PostHog via `src/services/telemetry/*`; **on by default** (`npx-cli/commands/telemetry.ts:3-5` — opt-out via `CLAUDE_MEM_TELEMETRY=0` / `DO_NOT_TRACK=1`) | **DISABLE** — set `CLAUDE_MEM_TELEMETRY=0` in Glimmer config. |
| W22 | Auto-update | `CLAUDE_MEM_AUTO_UPDATE` default `'true'` (1023) | **DISABLE** in Glimmer mode. |
| W23 | Provider dispatch + observer prompts/parser | `src/services/worker/provider-dispatch.ts` (Codex→OpenRouter→Gemini→OpenAI-compat→Claude), `src/sdk/prompts.ts`, `src/sdk/parser.ts` | **DISABLE / REPLACE** — single local endpoint (8104) behind a versioned interface, generative decision adapter, no external fallback. Prompts/parser retained as fixtures/test cases only. |
| W24 | Project-doc writes | `src/utils/claude-md-utils.ts` (CLAUDE.md regeneration), `scripts/regenerate-claude-md.ts`, Grok awareness markdown, `prompt-import/owner-prompts-file.ts` (owner-prompt files), `RulesAndToolsFile.ts` | **DISABLE** — service never writes project docs. |
| W25 | Usage / advisor / misc metadata | `observer_model_calls`, `observer_usage_tracking` (observer-usage-store.ts:24-46), `advisor_calls` (2961), `telegram_wrapups` (2721), `history_replay_receipts`/`history_replay_projects` (498-508), `deleted_*_sessions` | **ISOLATE** — counters/metadata only. Per AGENTS.md, replay receipts are **not** checkpoints and must never authorise backfill. |
| W26 | Settings file | `~/.claude-mem/settings.json` by default (`CLAUDE_MEM_DATA_DIR: join(homedir(), '.claude-mem')`, SettingsDefaultsManager.ts:762); `loadFromFile` may rewrite/migrate defaults | **ISOLATE** via a distinct `CLAUDE_MEM_DATA_DIR` + distinct worker port/identity. Flag: `core.ts:78-91` calls non-read-only `loadFromFile` at import to resolve the worker URL — a plugin load can rewrite the settings file; Phase 1 must route this through the isolated dir. |
| W27 | Backup / viewer / My Work / TeamBrain | `src/services/backup/*`, `src/ui/*`, `src/services/teambrain/*` | **ISOLATE** — separate data dir; TeamBrain sharing is off for Phase 1 (capture-tier gates only). |

**Gaps in this inventory (honest limits):** (i) static only — a write reachable only via a host-specific adapter (e.g. Cursor/Grok transcript watchers) is classified by its shared store, not re-traced per host; (ii) `SessionStore.ts` is ~6k lines and some satellite tables (e.g. prompt FTS, `promptCommitted` side effects at 4636) were seen by reference, not exhaustively enumerated table-by-table; (iii) whether a given legacy write can be *suppressed* cleanly vs. must be *intercepted-and-dropped* at the route is a Phase 1 implementation question this inventory frames but does not answer.

---

## 3. OpenCode capability matrix

Sources: `src/integrations/opencode-plugin/{core,v1,v2,contract,index}.ts` (read in full at 862d55d). `index.ts` serves both contracts from one default export: V1 `server()` (OpenCode ≥1.3.4) and V2 `{id, setup}` (2.x). All capture funnels through `createCore` (`core.ts`), which POSTs to the worker and stamps `platformSource: "opencode"`.

### 3.1 Event → envelope mapping

| Concern | V1 hook | V2 registration | Core call → worker endpoint | Envelope fields actually sent |
|---|---|---|---|---|
| User prompt | `chat.message` (`role==="user"`, text parts only, synthetic parts filtered except `opencodeComment` metadata) | `session.hook("prompt")` — `prompt.text` only | `captureUserPrompt` → `POST /api/sessions/init` (`core.ts:313-336`) | `contentSessionId` (= OpenCode session ID verbatim), `prompt`, `cwd` (checkout), `platform_source`, optional `observerModel`/`observerProvider`, `telemetryPromptEpochMs`. **No** `event_id`, sequence, timestamp, branch, HEAD, message id. |
| Tool execution | `tool.execute.after` (`input.tool`, `input.sessionID`, `input.callID`, `input.args`, `output.output`) | `tool.hook("execute.after")` (+ `execute.before` pre-validation *trace only*, local) | `captureTool` → `POST /api/sessions/observations` (`core.ts:482-509`) | `contentSessionId`, `tool_name` (canonicalised; `patch`→`apply_patch`, `shell`→`bash` in v2, `read.path`→`file_path` in v2), `native_tool_name` when renamed, `tool_input` (args; `apply_patch.patchText`→`patch`), `tool_response` (≤1000 chars, head-tail truncated, `<private>`-stripped), `cwd`, `platform_source`, `telemetryToolEpochMs`, `tool_use_id` (= callID / v2 `event.id`). |
| Tool failure | **No failure signal** — `tool.execute.after` carries no status; `captureTool` is called without `failed`. | `execute.after` with `status==="error"` → `tool_response = {is_error:true, error: …}`; error enrichment (`enrichValidationError`) applied to the model-visible event *after* capture. | Same observations endpoint; failure distinguishable only in V2. | V1: failure is indistinguishable from success output text. V2: `failed` flag → structured error response. |
| Assistant message | `chat.message` (`role==="assistant"`) → text parts | No direct hook: `session.text.ended` bus event stores last reply in a per-session map, used only as `last_assistant_message` for summaries. | V1: `captureAssistantMessage` → `POST /api/sessions/observations` with synthetic `tool_name: "assistant_message"`. V2: **not captured as an observation**. | V1 only. V2 assistant text reaches the worker only via summarize. |
| Turn finished / idle | `event` bus `session.idle` | Bus `session.execution.succeeded` | `captureSummary` → `POST /api/sessions/summarize` | `contentSessionId`, `cwd`, `platform_source`, optional `last_assistant_message` (V2: from `session.text.ended` map; V1: read back via `client.session.messages`). |
| Compaction | `experimental.session.compacting` → drop cached context + summarize | `session.hook("compaction")` drops caches only; bus `session.compaction.ended` → summarize + save-reminder mark. | `captureSummary` (as above). | As above. |
| Session deleted | `event` bus `session.deleted` | Bus `session.deleted` | Local cache eviction only (`forgetSession`); **no worker POST**. | — |
| Tool-called (raw keys) | — | Bus `session.tool.called` (`data.id`, `data.input` keys) | Dropped-arguments tracker only; no worker POST. | — |
| System-prompt injection | `experimental.chat.system.transform` → `core.memoryContext` → `GET /api/context/inject?cwd=…` | `session.hook("context")` → same `memoryContext`, plus per-turn semantic blocks appended to user messages | Read-only worker GET (no persistence). | `cwd`, optional `platformSource=opencode` unless `CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES`. |
| Per-prompt semantic recall | `chat.message` user → `primeSemanticContext` → synthetic part appended to the user message (or system prompt if no message id) | `prompt` → `primeSemanticContext`; bound to the turn in `context` | `POST /api/context/semantic` (only when `CLAUDE_MEM_SEMANTIC_INJECT` is `true`). | `q`, `cwd`, `limit`, `format`, `platformSource`. |
| Agent search tools | `tool` map: `claude_mem_search` / `_timeline` / `_get_observations` | `tool.transform` registering the same three | `GET /api/search/observations`, `GET /api/timeline`, `POST /api/observations/batch` | `query` / `anchor` / `ids` only. |

### 3.2 Gaps (must be honest about)

1. **User message with no tool call — captured, but only as session init.** Both V1 (`chat.message` user) and V2 (`prompt`) do POST `/api/sessions/init` before any tool runs, so the "explicit correction with no tool call" acceptance anchor (Scope v2 §9) *can* be captured. But it is **not** an observation: it carries no `event_id`/sequence/`observed_at`, no branch/HEAD, and the only persistence today is the legacy `user_prompts` row (W1). A Glimmer envelope needs a client-agnostic `user_message` event synthesised at this hook, with server-side project resolution from `cwd` (the plugin deliberately does not resolve project keys — `core.ts:305-311`).
2. **V1 tool failures are invisible as failures** (no status on `tool.execute.after`); V2 has them. A V1-only Phase 1 slice cannot reliably build "failed edit + agent said done" evidence.
3. **No session-start or session-end hook** in either contract. "Session start" is inferred from the first prompt; "session end" is proxied by `session.idle` (V1) / `session.execution.succeeded` (V2) — a turn finish, not a session close. `session.deleted` only evicts caches.
4. **No distinct file-edit event.** Edits are inferred from tool captures (`apply_patch`/`write`/`edit`/`read`); there is no `file.edited` bus event (the old code subscribed to one that never existed — `contract.ts:49-53`). V1 has no `execute.before` either.
5. **No subagent-completion event.** V2 detects child sessions only via `session.get()` `parentID`, and only when `CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT` / `_OBSERVATIONS` are on (both default off). V1 has no child detection at all.
6. **No Git context at capture.** Neither adapter sends branch or HEAD; the worker resolves project keys from `cwd` alone. Branch/worktree scope for Phase 1 must be resolved server-side (common Git dir) at ingest — the plugin cannot supply it.
7. **V2 prompt is text-only** (`prompt.text`); attachments and non-text parts have no V2 capture path (V1 filters parts but at least sees them). V1 assistant capture has no V2 equivalent.
8. **No ordering/watermark.** No sequence numbers, event IDs, or observed-at timestamps anywhere in the plugin → envelope; dedup today is worker-side prompt dedup within a time window and `toolUseId` in the RAM buffer. Duplicate/out-of-order handling is Phase 1's job, not inherited.

### 3.3 Contract allowlists (for Phase 1 tests)

`REAL_OPENCODE_EVENT_TYPES` (V1 bus): `session.idle`, `session.deleted` only. `REAL_OPENCODE_V2_EVENT_TYPES`: `session.text.ended`, `session.execution.succeeded`, `session.compaction.ended`, `session.deleted`, `session.tool.called`. `REGISTERED_OPENCODE_HOOKS` / `REGISTERED_OPENCODE_V2_HOOKS` in `contract.ts` — the contract tests (`opencode-plugin-contract`, `opencode-plugin-v2-contract`) assert the adapters only use these names.

### 3.4 Injection / capture settings that must be OFF in Glimmer mode

| Setting / path | Default (SettingsDefaultsManager) | Glimmer requirement |
|---|---|---|
| `CLAUDE_MEM_SEMANTIC_INJECT` (+ `_LIMIT`, `_FORMAT`, …) | `'false'` (821) | Pin `false`. It is the only gate on per-prompt semantic recall; when `true` a synthetic recall part is injected into every user message (V1) / turn (V2). |
| Session-level memory injection (`/api/context/inject` via `experimental.chat.system.transform` / `session.hook("context")`) | **No setting gates it** | **Must be flag-gated before hook registration** in Glimmer mode — there is no off-switch to set. This is the primary "no startup injection" risk. |
| `claude_mem_search` / `_timeline` / `_get_observations` tools (V1 `tool` map, V2 `tool.transform`) | Always registered | Do not register in Glimmer mode; replace with `ask_project` (flag-gated). |
| `CLAUDE_MEM_WORK_STATE_ENABLED` | `'true'` (782) | Set `false` (or do not register work-state tools) in Glimmer mode. |
| `CLAUDE_MEM_ENRICH_ALL_TOOLS` | `'false'` (785) | Keep `false`; error enrichment mutates model-visible tool errors. |
| `CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES` | `'false'` (646) | Keep `false` (source-scoping is the only cross-harness leak control in inject). |
| `CLAUDE_MEM_GROK_BOT_INJECT_ENABLED` | `'true'` (973) | Set `false` (Grok transcript-watcher injection; not OpenCode, but same injection class). |
| `CLAUDE_MEM_AUTO_UPDATE` / telemetry | `'true'` / on by default | Disable both in Glimmer config (§2 W21–W22). |

---

## 4. Endpoint probes vs http://127.0.0.1:8104

Synthetic prompts only (`"Say OK."`, a JSON-only request, a synthetic SQLite classification). No secrets, no raw user data, no prompt logging beyond the prompts named here. Probe script: `…\glimmer-phase0-work\probe8104.py` (temp); full raw log retained there. Model id in every request: `muse-glimmer-1.5-30b`.

### 4.1 `/health` and `/v1/models`

```
GET /health      → 200 in 0.03s
  {"status": "ok", "busy": false, "active": 0, "pending": 0, "queue_capacity": 4,
   "resident_slots": 4, "resident_hits": 300, …}   (full allocation/timing block present)
GET /v1/models   → 200 in 0.01s
  {"object": "list", "data": [{"id": "muse-glimmer-1.5-30b", "object": "model",
   "owned_by": "local", "max_model_len": 1048576}]}
```

Queue capacity is **4** (slots), with `active`/`pending` at 0 when probed — Phase 1 must treat the endpoint as a small bounded resource, not an unbounded pool.

### 4.2 `/v1/chat/completions` — the reasoning-token floor

Prompt `"Say OK."`, varying `max_tokens` (wall-clock = probe round-trip):

| `max_tokens` | HTTP | Wall | `content` | `finish_reason` | `completion_tokens` | `reasoning_tokens` | Note |
|---|---|---|---|---|---|---|---|
| 16 | 200 | 0.33s | **`null`** | `length` | 16 | 13 | Reasoning consumed the whole budget. |
| 64 | 200 | 0.30s | **`null`** | `length` | 64 | 61 | Same. |
| 256 | 200 | 1.08s | **`null`** | `length` | 256 | 253 | Same. |
| 512 | 200 | 0.58s | `"OK"` | `stop` | 133 | 123 | First non-null `content` observed. |
| 1024 | 200 | 1.12s | `"OK"` | `stop` | 298 | 288 | `reasoning_content` still present alongside `content`. |

`reasoning_content` is present in **every** response, including the successful ones. Typical timings: TTFT ≈ 0.05s (0.19s on the first call), generation ≈ 130–350 ms/token-scale figures in `timings` (do not over-read the unit — wall time above is the reliable figure). `prompt_tokens` was 155 for this prompt (128 cached), i.e. the server-side system prompt is substantial — budget accordingly.

**Implication (Phase 1 contract):** any generative decision call (`classify_event` / `classify_relation` / `route_question` / `generate`) must use a `max_tokens` floor **≥512** and treat `content === null` + `finish_reason === "length"` as *truncated reasoning, not an answer*. 512 was sufficient for the two short synthetic calls below; 1024 is the safer floor for JSON classification until Phase 1 measures real prompts. Never parse `reasoning_content` as the answer.

### 4.3 JSON behaviour — `response_format` is NOT supported

```
POST /v1/chat/completions  response_format: {"type": "json_object"}   → HTTP 400 {"error": {"message": "unsupported generation option"}} (0.02s)
POST /v1/chat/completions  response_format: {"type": "json_schema", …} → HTTP 400 {"error": {"message": "unsupported generation option"}} (0.00s)
```

Plain-text instruction works instead: `"Return JSON only: {"decision": "sqlite"}"` at `max_tokens: 512` returned `content: "{\"decision\": \"sqlite\"}"` with `finish_reason: stop` (233 completion tokens). **Phase 1 must validate parsed JSON strictly and retry/abstain on invalid output — there is no server-side structured-output guarantee.**

### 4.4 `/v1/embeddings` — confirmed absent

```
POST /v1/embeddings → HTTP 404 in 0.00s (HTML "Error code: 404 — Nothing matches the given URI.")
```

Confirms Scope v2 amendment 1: embeddings are a separate, not-yet-configured pluggable endpoint. Phase 1 retrieval must not depend on dense vectors (FTS/exact + graph only).

---

## 5. Zvec-Grep probe

| Check | Result |
|---|---|
| CLI binary on PATH (`where.exe zvec-grep`, `Get-Command zvec-grep`) | **Absent.** No `zvec-grep` executable on PATH. |
| Host state | `C:\Users\AFA\.zvec-grep\` present: daemon logs, `config.json` (defaults: embedding `local/potion-code-16m-v2`; providers: `local/qwen3-embedding-0.6b` CPU, `qwen/text-embedding-v4` → `http://127.0.0.1:4000/v1/embeddings`), models downloaded (`hf_Qwen_Qwen3-Embedding-0.6B-Q8_0.gguf`, 639 MB; `model2vec/minishlab--potion-code-16M-v2`). |
| Daemon | `http://127.0.0.1:7999/mcp` — `"zvec-grep daemon ready"` in `daemon/logs/server.log` (most recent 2026-12-24). |
| MCP tooling in this session | `tools.zvec_grep.zvec_grep_search` is available. One probe against the workspace root returned `{"status": "indexing", …}` — an index build was submitted and **no search was performed**; the probe was not retried (building a workspace index is a side effect the Phase 0 brief did not authorise beyond a probe). |
| Version / pinned revision | **Not discoverable** from the CLI (no binary), config, or daemon logs (logs carry no version field). Cannot pin a revision from this host. |

**Recommendation:** do not depend on zvec-grep for Phase 1 acceptance. Pin a revision only when a `zvec-grep` binary (or a version-reporting MCP call) is actually available on the dev host, and record `zvec-grep --version` output then. **Fallback (verified present):** `rg` (ripgrep) 16.0.0 (`C:\Users\AFA\.cache\opencode\bin\ripgrep\16.0.0-c9521cf41b313869\rg.exe`, features `+pcre2`) for exact search plus direct file reads — sufficient for Phase 1 live-code dives. Any zvec-grep use in Phase 1 must be labelled *simulated/unpinned* until the version is pinned.

---

## 6. Fixture

`glimmer-memory/tests/glimmer/fixtures/section1-scenario.md` — verbatim UTF-8 extraction of v1 §1 ("First end-to-end scenario", 1,575 bytes of section text) from the read-only source `C:/Users/AFA/Downloads/Chrome/Glimmer-Project-Memory-Spec.md`, preceded only by a provenance header (source path, extraction date, method). The source file was not modified. The scenario covers: Codex accepts PostgreSQL (decision + inspected config at commit A) → OpenCode switches to SQLite for single-user local use (supersede, keep implementation fact) → Claude Code asks "Which database are we using and why?" (config still PostgreSQL at A; migration outstanding) → experimental-worktree change, main worktree still PostgreSQL, merge + reverify → historical "why" chain after worker restart. It is the Phase 1/2 acceptance anchor (Scope v2 §9).

---

## 7. Decisions / blockers / Phase 1 implications

**Resolved by coordinator decision #4 (not re-opened here):** approval = owner mission launch; `ask_project` name retained; SQLite WAL/FTS5 via `bun:sqlite` canonical for Phase 1 (no dense-vector dependence); global scope = machine facts only, lessons layer deferred; Windows dev host + 8104 endpoint, Linux GPU target deferred to Phase 4.

**Findings Phase 1 must design around:**

1. **Fast lane fails (706/21,715, §1.3 / Appendix A) — Phase 1 tasks 2–7 are blocked until the coordinator triages this.** Spot re-runs prove part of the set is environment/batch-order artefact (setup-runtime, context-session-start pass clean/alone), part is genuine Windows-platform failure (branch-visibility `mkdir -p`), and the rest is unclassified. Do not assume the baseline is green on any other host either — re-running the lane without the isolated `BUN_INSTALL`/`PATH` leakage is the cheapest next check.
2. The OpenCode plugin has **no Glimmer flag**: injection (`/api/context/inject`) and the three search tools are unconditional, and `resolveWorkerBaseUrl` can rewrite settings at import. The feature flag must gate hook registration, not settings alone.
3. The endpoint's reasoning floor (§4.2) and `response_format` rejection (§4.3) are hard contract facts for the LLM/decision client: `max_tokens ≥ 512` (recommend 1024), `content === null` ⇒ truncated, JSON validated client-side.
4. Capture has no ordering, timestamps, branch/HEAD, or V1 failure signal (§3.2) — envelope fields must be synthesised server-side; V2-first failure evidence is the reliable path.
5. No zvec-grep version is pinnable on this host (§5); rg + direct reads are the Phase 1 fallback.
6. Bun is unpinned at the root (no committed lockfile) — Phase 1 should pin `bun install` output / Bun version in its manifest rather than re-resolving.

**What was not done:** no runtime tracing of write paths; no `claude-mem install`; no worker started against the real `~/.claude-mem`; no edits outside the two owned paths (build-regenerated `plugin/scripts/*` were restored, §1.4). Logs and probe scripts live only in `C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-work\`.

---

## Appendix A — Fast-lane failures by name (batch mode, isolated env)

Source: raw `npm test` log (UTF-16), `tests/...` header tracked per failure, `(fail)` lines extracted verbatim (705 lines; batch summaries total 706 — one failure unnamed/truncated in the log). Classification of the dominant causes is in §1.3; individual re-runs were done only for the three files named there. Format: `file :: (fail) test name [duration]`.

tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > hides the other live branch and shows this branch and shared history [3.95ms]
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > shows a branch once it is merged into this one [3.01ms]
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > shows a deleted branch (the usual end of a squash merge) [2.95ms]
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > shows a kept local branch whose upstream was deleted after a merge [3.91ms]
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > shows it once its pull request was 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > shows it once its pull request was 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > keeps an unmerged one hidden [3.37ms]
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > keeps one hidden when only part of 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > shows the landed commits even when 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > keeps a branch with no net change 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > keeps a conflicting branch hidden 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > keeps a conflicting branch hidden 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > still reports other branch work 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > shows a reverted experiment stacked 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > checks at most 16 branches for 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > keeps it hidden when git has no 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > checks without writing to the 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > a kept local branch with its upstream still present > keeps it hidden when merging it into 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > keeps only commits that some memory was stamped with [3.01ms]
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope > shows everything when off, detached, shallow, outside git, or with no cwd [2.96ms]
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope with a head from the asking hook > scopes to the given head, not to what the checkout has 
tests\branch-scope\branch-visibility.test.ts :: (fail) resolveBranchScope with a head from the asking hook > shows everything for a null head or an unreadable 
tests\branch-scope\branch-visibility.test.ts :: (fail) refs fingerprint for cached startup memory > changes when another branch is deleted or moves, and not otherwise 
tests\branch-scope\context-preview-branch-scope.test.ts :: (fail) GET /api/context/preview > never scopes to a branch, even when the project value leads into a checkout [4.29ms]
tests\branch-scope\search-branch-scope.test.ts :: (fail) search with a branch head > leaves out the other branch's unmerged work [4.60ms]
tests\branch-scope\search-branch-scope.test.ts :: (fail) search with a branch head > shows everything without a head, in the viewer, and ignores a scope in the request 
tests\branch-scope\search-branch-scope.test.ts :: (fail) search with a branch head > shows the feature branch its own work once checked out there [3.32ms]
tests\branch-scope\search-branch-scope.test.ts :: (fail) timeline with a branch head > leaves the other branch's rows out of the window [3.36ms]
tests\branch-scope\search-branch-scope.test.ts :: (fail) observation search with a branch head > leaves the other branch's rows out of a keyword observation search 
tests\branch-scope\search-branch-scope.test.ts :: (fail) observation search with a branch head > hands the scope it worked out to the meaning search [3.19ms]
tests\branch-scope\search-branch-scope.test.ts :: (fail) observation search with a branch head > leaves the other branch's rows out of interactive timeline anchors 
tests\bun-runner-empty-stdin-data-dir.test.ts :: (fail) records an empty stdin payload under a ~-relative CLAUDE_MEM_DATA_DIR in home, not the project [83.99ms]
tests\cli\adapters\muse-code.test.ts :: (fail) museCodeAdapter tool names and inputs > read_file with a relative path maps to Read with a file_path under cwd 
tests\cli\adapters\muse-code.test.ts :: (fail) museCodeAdapter tool names and inputs > a PreToolUse read_file maps to Read with a file_path under cwd [0.19ms]
tests\cli\adapters\muse-code.test.ts :: (fail) museCodeAdapter tool names and inputs > read_file with an absolute path keeps it as file_path [0.16ms]
tests\cli\adapters\muse-code.test.ts :: (fail) museCodeAdapter tool names and inputs > read_file with ~ is not expanded (Muse reads <cwd>/~/x) [0.15ms]
tests\cli\adapters\muse-code.test.ts :: (fail) museCodeAdapter tool names and inputs > read_file keeps offset and limit [0.16ms]
tests\cli\adapters\muse-code.test.ts :: (fail) museCodeAdapter tool names and inputs > write_file maps to Write with file_path and content kept [0.16ms]
tests\cli\adapters\muse-code.test.ts :: (fail) museCodeAdapter tool names and inputs > edit_file maps to Edit with file_path and find/replace kept [0.17ms]
tests\cli\antigravity-turns.test.ts :: (fail) Antigravity invocation counters > keeps shell patterns on mixed reads and dispatches even a pathless grep 
tests\cli\handlers\claude-mem-messages.test.ts :: (fail) Messages from Claude-Mem > does not report dispatch or acknowledgement when the receipt location is unavailable 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > brings an explicitly deferred install to the human on first use without 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > does not push existing installs or completed onboarding back through setup 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > keeps the deferred onboarding link visible even when the worker cannot 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > reads only this checkout by default and every project, this checkout last, 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > CLAUDE_MEM_CONTEXT_PROJECTS=all > cached all-project context without the 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > CLAUDE_MEM_CONTEXT_PROJECTS=all > cached all-project context without the 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > CLAUDE_MEM_CONTEXT_PROJECTS=all > cached all-project context without the 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > CLAUDE_MEM_CONTEXT_PROJECTS=all > cached all-project context without the 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > CLAUDE_MEM_CONTEXT_PROJECTS=all > asks the catalog with a bounded timeout 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > CLAUDE_MEM_CONTEXT_PROJECTS=all > keeps the projects param stable whatever 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > CLAUDE_MEM_CONTEXT_PROJECTS=all > drops catalog projects matched by 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > CLAUDE_MEM_CONTEXT_PROJECTS=all > skips the timeline when exclusions are 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > CLAUDE_MEM_CONTEXT_PROJECTS=all > skips both timeline renders when every 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > explicitly omits an oversized old-worker body without cutting its records 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > bounds an oversized stale reason without losing its login remedy [0.81ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > keeps the gateway notice when the body fills the budget [1.52ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > keeps model and terminal context on Claude startup [0.85ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > keeps model and terminal context on Claude clear [0.68ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > keeps model and terminal context on Claude compact [0.61ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Claude Code: asks 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Claude Code: asks 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Claude Code: asks 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Claude Code: names 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Claude Code: falls 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Codex: asks for 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Codex: asks for 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Codex: asks for 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Codex: names the 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Codex: falls back 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Devin: asks for 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Devin: asks for 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Devin: asks for 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Devin: names the 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > Devin: falls back 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > gives a child 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > after a compaction (CLAUDE_MEM_COMPACTION_NOTE_ENABLED) > changes no other 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > acknowledges a Codex compaction only after a real timeline, even with a 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > injects once when two compact starts read the same pending generation 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > keeps context injection for Codex resume [0.82ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > re-injects context after Devin compaction and names PostCompaction in the 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: codex with fallback off 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: openai-compatible with 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: openrouter with fallback 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: gemini with fallback off 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: claude [0.51ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: default [0.53ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: default fallback [0.54ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: Claude fallback [0.51ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: gateway fallback [0.87ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: source mapped to Claude 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: source mapped elsewhere 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > shows the Claude login hint exactly when needed: malformed source map 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > cmem fallback notice with a source mapped to the gateway > tells the user 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > cmem fallback notice with a source mapped to the gateway > delivers the 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > cmem fallback notice with a source mapped to the gateway > does not consume 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > cmem fallback notice with a source mapped to the gateway > stays silent for 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > injects Codex context with one bounded worker startup and request [0.64ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > saved rules (CLAUDE_MEM_RULES_INJECT_MODE) > asks exactly what it asked 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > saved rules (CLAUDE_MEM_RULES_INJECT_MODE) > asks exactly what it asked 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > saved rules (CLAUDE_MEM_RULES_INJECT_MODE) > asks exactly what it asked 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > saved rules (CLAUDE_MEM_RULES_INJECT_MODE) > names the session and its own 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > saved rules (CLAUDE_MEM_RULES_INJECT_MODE) > asks for no rules where a 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > saved rules (CLAUDE_MEM_RULES_INJECT_MODE) > asks for no rules where Claude 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > passes the Codex host budget to the server context renderer [1.57ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > keeps the existing worker lifecycle behavior for Claude [0.65ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > includes every source in both Claude startup renders when opted in [0.69ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > includes every source in Codex startup context when opted in [0.73ms]
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the hooks module named a file for the banner) > writes 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the hooks module named a file for the banner) > counts 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the hooks module named a file for the banner) > counts 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the hooks module named a file for the banner) > keeps a 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the hooks module named a file for the banner) > keeps 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the hooks module named a file for the banner) > sends 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the hooks module named a file for the banner) > writes 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the hooks module named a file for the banner) > writes 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the hooks module named a file for the banner) > leaves a 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the event names no file, and the card asked with a 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the event names no file, and the card asked with a 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the event names no file, and the card asked with a 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the event names no file, and the card asked with a 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > session-start card (the event names no file, and the card asked with a 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > context cache reserve (#5672) > treats a cached body over the 
tests\cli\handlers\context-session-start.test.ts :: (fail) contextHandler SessionStart path > context cache reserve (#5672) > still serves a cached body that fits the 
tests\cli\handlers\file-edit-observer-session-skip.test.ts :: (fail) fileEditHandler internal observer sessions > spools a tracked file edit and nudges the worker without awaiting 
tests\cli\handlers\file-edit-observer-session-skip.test.ts :: (fail) fileEditHandler internal observer sessions > stamps a live edit with its checkout, but not an edit the 
tests\cli\handlers\observation-subagent-skip.test.ts :: (fail) observationHandler ΓÇö subagent observation filtering (#2736) > spools native Codex tool IDs and agent 
tests\cli\handlers\observation-subagent-skip.test.ts :: (fail) observationHandler ΓÇö subagent observation filtering (#2736) > keeps a remote Codex observation without 
tests\cli\handlers\observation-subagent-skip.test.ts :: (fail) observationHandler ΓÇö subagent observation filtering (#2736) > spools a main-session observation for the 
tests\cli\handlers\observation-subagent-skip.test.ts :: (fail) observationHandler ΓÇö subagent observation filtering (#2736) > dispatches subagent observations by default (no 
tests\cli\handlers\observation-subagent-skip.test.ts :: (fail) observationHandler ΓÇö subagent observation filtering (#2736) > does NOT skip the main session when the global 
tests\cli\handlers\observation-subagent-skip.test.ts :: (fail) observationHandler ΓÇö subagent observation filtering (#2736) > does NOT skip an agent-id-only event 
tests\cli\handlers\observation-subagent-skip.test.ts :: (fail) observationHandler ΓÇö subagent observation filtering (#2736) > skips only the listed agent_type values [0.70ms]
tests\cli\handlers\observation-subagent-skip.test.ts :: (fail) observationHandler ΓÇö subagent observation filtering (#2736) > falls back to exactly one worker spool entry 
tests\cli\handlers\summarize-advisor-capture.test.ts :: (fail) Stop hook advisor-call capture > records nothing by default (opt-in) [6.48ms]
tests\cli\handlers\summarize-advisor-capture.test.ts :: (fail) Stop hook advisor-call capture > records the turn's advisor calls before queueing the summary when enabled 
tests\cli\handlers\summarize-deliverables.test.ts :: (fail) Stop hook deliverables capture > copies a declared file only from the checkout or the temp folders, never 
tests\cli\handlers\summarize-deliverables.test.ts :: (fail) Stop hook deliverables capture > copies the first 50 files of an over-full turn and reports the rest within the 
tests\cli\handlers\summarize-observed-fields.test.ts :: (fail) summarizeHandler ΓÇö observed model + billing in the spooled summarize payload > sends observedModel and 
tests\cli\handlers\summarize-observed-fields.test.ts :: (fail) summarizeHandler ΓÇö observed model + billing in the spooled summarize payload > skips billing detection on 
tests\cli\handlers\summarize-observed-fields.test.ts :: (fail) summarizeHandler ΓÇö observed model + billing in the spooled summarize payload > reads only the model (one 
tests\cli\handlers\summarize-observed-fields.test.ts :: (fail) summarizeHandler ΓÇö observed model + billing in the spooled summarize payload > falls back to the transcript 
tests\cli\handlers\summarize-observed-fields.test.ts :: (fail) summarizeHandler ΓÇö observed model + billing in the spooled summarize payload > treats a whitespace-only 
tests\cli\handlers\summarize-observed-fields.test.ts :: (fail) summarizeHandler ΓÇö observed model + billing in the spooled summarize payload > omits observedModel when there 
tests\cli\messages-command.test.ts :: (fail) records only a dispatched message, preserving the first receipt on retry [9.49ms]
tests\cli\observer-dream.test.ts :: (fail) previews only counts and omissions without loading a model or exposing evidence [74.59ms]
tests\cli\observer-dream.test.ts :: (fail) can re-observe a turn without any notes and answer a new question without saving it [82.63ms]
tests\cli\observer-dream.test.ts :: (fail) searches by question, includes nearby evidence late in a turn and merges overlapping hits [80.17ms]
tests\cli\observer-dream.test.ts :: (fail) isolates question windows and prior titles by session, even at the same prompt number [83.77ms]
tests\cli\observer-dream.test.ts :: (fail) does not infer without hits and rejects incomplete or ambiguous ranges [68.89ms]
tests\cli\observer-dream.test.ts :: (fail) can scan without keyword overlap, preview the cost, then save only the cited findings [85.86ms]
tests\cli\observer-dream.test.ts :: (fail) limits dynamic scans to one project, includes partial events, and resumes exclusively by event ID [74.57ms]
tests\cli\observer-dream.test.ts :: (fail) requires a question and withholds synthesis for incomplete or missing turns in an explicit range [85.49ms]
tests\cli\observer-dream.test.ts :: (fail) stops before the next call or save if the caller disconnects during dynamic observation [75.83ms]
tests\cli\observer-dream.test.ts :: (fail) keeps resumed ranges incomplete even when a page ended at a turn boundary [72.53ms]
tests\cli\observer-dream.test.ts :: (fail) saves only explicitly cited event and observation edges when requested [77.42ms]
tests\cli\observer-dream.test.ts :: (fail) requires a cited event from each turn whose prior observations informed the finding [79.87ms]
tests\cli\observer-dream.test.ts :: (fail) refuses bogus quotes, event IDs, unrelated observation IDs and partial saves [81.39ms]
tests\cli\observer-dream.test.ts :: (fail) refuses missing consent, broad scopes and excluded projects before querying a model [106.77ms]
tests\cli\observer-dream.test.ts :: (fail) fails closed if evidence disappears during local inference [72.22ms]
tests\cli\observer-dream.test.ts :: (fail) reports the model-call budget and stops if archiving is switched off between calls [71.36ms]
tests\cli\observer-dream.test.ts :: (fail) stops at one page and resumes explicitly without seeing any event twice [87.75ms]
tests\cli\observer-dream.test.ts :: (fail) changes the observation rule, ranks new findings and counts distinct participants with evidence [81.58ms]
tests\cli\observer-dream.test.ts :: (fail) falls back to temporary FTS and rejects out-of-range answer citations before saving [83.59ms]
tests\cli\observer-dream.test.ts :: (fail) replays, cites and saves the history of a project merged into the requested one [90.82ms]
tests\cli\observer-dream.test.ts :: (fail) honors the exclusion of the checkout it was asked about, not the process directory [80.23ms]
tests\cli\observer-dream.test.ts :: (fail) adds deployment facts, narrows a clarification and joins saved actions to quantities without replay [114.98ms]
tests\cli\observer-dream.test.ts :: (fail) keeps cross-turn notes out of a narrower question and refuses out-of-range extraction [67.63ms]
tests\cli\observer-dream.test.ts :: (fail) revisits an unrecorded turn for a total and withholds incomplete, duplicated or foreign quantities [118.44ms]
tests\cli\observer-dream.test.ts :: (fail) stops if a saved fact is deleted after planning even though the transcript still exists [72.93ms]
tests\cli\observer-dream.test.ts :: (fail) never saves an invented amount supported only by an unrelated exact quote [75.74ms]
tests\cli\observer-dream.test.ts :: (fail) withholds a total when a second tool result in the same turn has no finding [86.86ms]
tests\cli\observer-dream.test.ts :: (fail) checks every claimed amount before saving or reusing a finding, including non-count passes [104.83ms]
tests\cli\observer-dream.test.ts :: (fail) normalizes grouped integers while rejecting pieces of dates, decimals and identifiers [132.44ms]
tests\cli\observer-dream.test.ts :: (fail) requests explicit plan fields and an object of cited findings only for dynamic generation [85.53ms]
tests\cli\observer-dream.test.ts :: (fail) counts an original result once even when a saved assistant note repeats it [107.72ms]
tests\cli\observer-dream.test.ts :: (fail) withholds a partial total even when one citation covers the only tool result [108.86ms]
tests\cli\observer-dream.test.ts :: (fail) checks the full event behind a saved excerpt but preserves a qualified subtotal [80.11ms]
tests\cli\observer-dream.test.ts :: (fail) does not use the number in a source label as its contribution [85.44ms]
tests\cli\observer-dream.test.ts :: (fail) still totals conversational sources when a turn has no tool results [83.01ms]
tests\cli\observer-dream.test.ts :: (fail) derives sums and citations from one partition of sources, requiring support for every exclusion [147.19ms]
tests\cli\observer-dream.test.ts :: (fail) cannot exclude a positive quantity by quoting part or all of its own finding [94.98ms]
tests\cli\observer-dream.test.ts :: (fail) allows a trailing pronoun in an action finding but never uses it as a verified quantity [88.05ms]
tests\cli\observer-dream.test.ts :: (fail) accepts a numbered exclusion but not a negated exclusion or an adjective describing a counted group [295.65ms]
tests\cli\observer-dream.test.ts :: (fail) uses scoped title hints only for ordinary synthesis and withholds uncited prose [67.55ms]
tests\cli\observer-dream.test.ts :: (fail) never discards completed work when a different subject in the same event was excluded [100.16ms]
tests\cli\observer-gaps-args.test.ts :: (fail) reads --flag=value and refuses an unknown flag or a non-number instead of reporting every gap unfiltered 
tests\cli\observer-gaps-args.test.ts :: (fail) takes the value after --project verbatim, so a project named -repo is filtered as on main [64.62ms]
tests\cli\observer-gaps-args.test.ts :: (fail) refuses every value GET /api/observer/gaps answers 400 for, printing no report > (unnamed) [0.50ms]
tests\cli\observer-gaps-args.test.ts :: (fail) filters a normal call by project, time and limit exactly as before, in both spellings [63.83ms]
tests\cli\observer-gaps.test.ts :: (fail) observer gaps batching tip > emits CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE tip when openrouter batch size 
tests\cli\observer-gaps.test.ts :: (fail) observer gaps batching tip > emits CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE tip when openai-compatible 
tests\cli\observer-gaps.test.ts :: (fail) observer gaps batching tip > omits the batching tip when batch size is raised or provider does not use one 
tests\cowork\viewer-port.test.ts :: (fail) shows the local worker port for the configured data folder [141.68ms]
tests\env-model-isolation.test.ts :: (fail) observer model environment isolation (#5315) > drops parent gateway models when no gateway is configured 
tests\env-model-isolation.test.ts :: (fail) observer model environment isolation (#5315) > drops parent gateway models when no gateway is configured 
tests\examples\paperclip.test.mjs :: (fail) reports service status without echoing a response body or following redirects [0.57ms]
tests\helpers\hermetic.test.ts :: (fail) outsideTempDir > hands out an existing directory outside the given roots [0.41ms]
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö #2094 (no Read mutation) > does not skip when only agentType is present [36.15ms]
tests\hooks\file-context.test.ts :: (fail) PreToolUse memory lookups carry the calling platform source > retains numeric patterns in grep 2 >errors.log 
tests\hooks\file-context.test.ts :: (fail) PreToolUse memory lookups carry the calling platform source > retains numeric patterns in grep "2">errors.log 
tests\hooks\file-context.test.ts :: (fail) PreToolUse memory lookups carry the calling platform source > retains numeric patterns in grep 2>&1 2 test.md 
tests\hooks\file-context.test.ts :: (fail) PreToolUse memory lookups carry the calling platform source > scopes the memory-search worker request to the 
tests\hooks\file-context.test.ts :: (fail) PreToolUse memory lookups carry the calling platform source > recognizes autoMemoryDirectory from project 
tests\hooks\file-context.test.ts :: (fail) PreToolUse memory lookups carry the calling platform source > recognizes autoMemoryDirectory from project 
tests\hooks\file-context.test.ts :: (fail) PreToolUse memory lookups carry the calling platform source > scopes the by-file worker request to the calling 
tests\hooks\file-context.test.ts :: (fail) PreToolUse memory lookups carry the calling platform source > omits the platform source from both requests when 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö #4558 (server runtime) > never calls the worker in server runtime, so no local worker is 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö #4558 (server runtime) > still queries the worker when server runtime is incomplete and 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö File Read Gate > gives a Muse Code whole-file Read of a gated file the timeline as 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö File Read Gate > does not deny when CLAUDE_MEM_FILE_READ_GATE_ENABLED is false ΓÇö the 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö File Read Gate > checks the workspace (resolving symlinks) only for a Read every cheaper 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö File Read Gate > bounds the worker lookup with FILE_CONTEXT_WORKER_BUDGET_MS [49.62ms]
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > ends the row by state when every anchor found, with the Read hint 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > ends the row by state when one of two anchors gone, with the Read 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > ends the row by state when every anchor gone, with the Read hint 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > never guesses a line: after two lines were inserted above it 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > never guesses a line: after its code was removed [47.97ms]
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > never guesses a line: after its line now appears twice [46.82ms]
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > never guesses a line: after its line was re-indented [49.80ms]
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > puts the Read hint right after the smart_outline line, and leaves 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > lists only the rows with line anchors when the file changed after 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > never denies a whole-file Read on history of a file changed 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > keeps the deny marker line and adds the line hint and @L rows to 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > matches an anchor path spelled absolute to this file only 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > matches an anchor path spelled absolute, forward slashes to this 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > matches an anchor path spelled absolute, backslashes to this file 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > matches an anchor path spelled cwd-relative to this file only 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > matches an anchor path spelled ./-relative to this file only 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > matches an anchor path spelled .\-relative to this file only 
tests\hooks\file-context.test.ts :: (fail) fileContextHandler ΓÇö line anchors (#4943) > carries stored metadata through the real indexed lookup (`o.*`) 
tests\infrastructure\no-chroma.test.ts :: (fail) ships no Chroma sidecar code in src [64485.82ms]
tests\infrastructure\process-manager.test.ts :: (fail) ProcessManager > resolveWorkerRuntimePath > should resolve an npm-global Bun from npm_config_prefix [0.35ms]
tests\infrastructure\typescript-api-imports.test.ts :: (fail) TypeScript compiler API imports > go through the typescript-compiler-api alias, not the typescript package 
tests\infrastructure\work-view-benchmark.test.ts :: (fail) benchmark defaults to synthetic data and reports aggregate query equivalence [213.56ms]
tests\integrations\amp-mcp-config.test.ts :: (fail) getAmpSettingsPath > uses ~/.config/amp/settings.json on macOS and Linux [21.19ms]
tests\integrations\dsh-failed-tool-results.test.ts :: (fail) DSH plugin failed tool capture (opt-in ingest) > omits validationIssues for unknown error formats and strips 
tests\integrations\imessage-mac-source.test.ts :: (fail) ChatDbSource > starts at "now": messages already in the database are never read [67.82ms]
tests\integrations\imessage-mac-source.test.ts :: (fail) ChatDbSource > turns rows into observer events: text from attributedBody, attachments, tapbacks, renames, 
tests\integrations\imessage-mac-source.test.ts :: (fail) ChatDbSource > reads old seconds-based dates as well as nanoseconds [59.57ms]
tests\integrations\imessage-mac-source.test.ts :: (fail) ChatDbSource > skips chats that are not picked, without decoding them [64.97ms]
tests\integrations\imessage-mac-source.test.ts :: (fail) ChatDbSource > passes on edits and unsends of recent messages once each [66.41ms]
tests\integrations\imessage-mac-source.test.ts :: (fail) ChatDbSource > still finds a new edit when hundreds of recent messages were never edited [1905.68ms]
tests\integrations\imessage-mac-source.test.ts :: (fail) ChatDbSource > keeps its place when a read fails partway, so no message is lost [91.77ms]
tests\integrations\imessage-mac-source.test.ts :: (fail) ChatDbSource > looks up a chat for the observer [54.35ms]
tests\integrations\imessage-mac-source.test.ts :: (fail) Mac observer end to end > forgets the prior quiet window, its unsends, edits and already-read rows after 
tests\integrations\imessage-mac-source.test.ts :: (fail) Mac observer end to end > keeps the old pick revoked when reselected during /api/sessions/init with a frozen 
tests\integrations\imessage-mac-source.test.ts :: (fail) Mac observer end to end > keeps the old pick revoked when reselected during /api/sessions/observations with a 
tests\integrations\imessage-mac-source.test.ts :: (fail) Mac observer end to end > discards queued windows across a same-millisecond off/on while a different worker 
tests\integrations\imessage-mac-source.test.ts :: (fail) Mac observer end to end > sends picked chats to Claude-Mem with the owner's focus, and stops sending a chat 
tests\integrations\imessage-mac-source.test.ts :: (fail) Mac observer end to end > drops a waiting window when its chat is unticked before the worker takes it [117.06ms]
tests\integrations\imessage-mac-source.test.ts :: (fail) Mac observer end to end > checks the pick again after /api/sessions/init, including before a recap [63.38ms]
tests\integrations\imessage-mac-source.test.ts :: (fail) Mac observer end to end > checks the pick again after /api/sessions/observations, including before a recap 
tests\integrations\openclaw-memory-slot-restore.test.ts :: (fail) openclaw install.sh configure_memory_slot preserves the memory slot owner > records a displaced owner in 
tests\integrations\openclaw-memory-slot-restore.test.ts :: (fail) openclaw install.sh configure_memory_slot preserves the memory slot owner > adds no backup key when the slot 
tests\integrations\openclaw-memory-slot-restore.test.ts :: (fail) openclaw install.sh configure_memory_slot preserves the memory slot owner > keeps the original owner on 
tests\launcher\shell-rc-atomic-append.test.ts :: (fail) ensureLocalBinOnShellPath recognizes every common spelling of the directory > reports already-on-path when PATH 
tests\memory\memory-hook-transport.test.ts :: (fail) memory PreToolUse transport and platform output > registers scoped Bash memory reads through the actual codex 
tests\npx-cli\cursor-context-command.test.ts :: (fail) Cursor project recall command > reports mixed-scope capture without modifying either hook file [104.76ms]
tests\openclaw-install-host-compat.test.ts :: (fail) openclaw install.sh across OpenClaw versions > confirms the source and capabilities on hosts that ask for them 
tests\openclaw-install-host-compat.test.ts :: (fail) openclaw install.sh across OpenClaw versions > passes no confirmation flags to hosts that would reject them 
tests\openclaw-install-host-compat.test.ts :: (fail) openclaw install.sh across OpenClaw versions > does not read --dangerously-force-unsafe-install as --force 
tests\openclaw-install-host-compat.test.ts :: (fail) openclaw install.sh across OpenClaw versions > allows conversation hooks through OpenClaw config validation 
tests\openclaw-install-host-compat.test.ts :: (fail) openclaw install.sh across OpenClaw versions > accepts hosts that have no conversation-hook gate [219.38ms]
tests\openclaw-install-host-compat.test.ts :: (fail) openclaw install.sh across OpenClaw versions > stops the install when the grant fails for any other reason 
tests\openclaw-install-write-settings.test.ts :: (fail) openclaw install.sh write_settings > keeps every existing key on reinstall, including ones the installer has no 
tests\recovery\opencode-source.test.ts :: (fail) opencode-source & recovery registry > 
tests\recovery\opencode-source.test.ts :: (fail) opencode-source & recovery registry > 
tests\recovery\opencode-source.test.ts :: (fail) opencode-source & recovery registry > reads_v2_inline_and_v1_legacy_direct_work_state_write [68.32ms]
tests\recovery\opencode-source.test.ts :: (fail) opencode-source & recovery registry > skips_fork_inherited_parts_in_v2 [34.62ms]
tests\recovery\opencode-source.test.ts :: (fail) opencode-source & recovery registry > filters_by_status_session_message_and_time_window [50.45ms]
tests\recovery\opencode-source.test.ts :: (fail) opencode-source & recovery registry > skips_empty_or_string_truncated_input_without_throwing [38.78ms]
tests\recovery\opencode-source.test.ts :: (fail) opencode-source & recovery registry > opens_host_db_strictly_readonly_even_with_active_wal [33.03ms]
tests\recovery\recovery-cli.test.ts :: (fail) runWorkStateRecoverCli > outputs_valid_json_report_in_dry_run_and_apply_modes [113.16ms]
tests\recovery\recovery-cli.test.ts :: (fail) runWorkStateRecoverCli > prints_skip_reasons_with_their_labels_in_text_output [96.86ms]
tests\recovery\recovery-cli.test.ts :: (fail) runWorkStateRecoverCli > blocks_apply_when_remote_server_runtime_configured [37.43ms]
tests\recovery\recovery-engine.test.ts :: (fail) runWorkStateRecovery > dry_run_previews_five_tasks_without_writing_to_db_or_creating_receipts_table [90.16ms]
tests\recovery\recovery-engine.test.ts :: (fail) runWorkStateRecovery > apply_restores_five_tasks_and_second_apply_is_idempotent [85.28ms]
tests\recovery\recovery-engine.test.ts :: (fail) runWorkStateRecovery > preserves_causal_order_and_never_clobbers_newer_manual_closure [84.56ms]
tests\recovery\recovery-engine.test.ts :: (fail) runWorkStateRecovery > enforces_reserved_lists_excluded_projects_and_write_guard_using_project_alias_history 
tests\recovery\recovery-engine.test.ts :: (fail) runWorkStateRecovery > skips_missing_directory_instead_of_falling_back_to_process_cwd [85.70ms]
tests\recovery\recovery-engine.test.ts :: (fail) runWorkStateRecovery > keeps_report_bounded_when_session_has_many_unrelated_or_filtered_parts [482.56ms]
tests\recovery\recovery-engine.test.ts :: (fail) runWorkStateRecovery > keeps_report_bounded_for_code_mode_and_forked_sessions [14469.88ms]
tests\recovery\recovery-engine.test.ts :: (fail) runWorkStateRecovery > respects_limit_and_project_override [87.08ms]
tests\services\agent-runner\extraction-input.test.ts :: (fail) owner prompts from the prompt importer > writes every agent's typed prompts in the export script's format, and 
tests\services\auto-update\auto-update-apply.test.ts :: (fail) writeOrphanedMarker > reports any other write error instead of hiding it [0.65ms]
tests\services\auto-update\auto-update-launch.test.ts :: (fail) runAutoUpdateInstaller > reports an installer that cannot start: Bun returns no pid and emits ENOENT after 
tests\services\prompt-import\opencode-fork-history.test.ts :: (fail) stores new fork requests once without reimporting the copied parent history [129.49ms]
tests\services\prompt-import\opencode-fork-history.test.ts :: (fail) counts actual token activity once across nested forks and the scan window [101.59ms]
tests\services\prompt-import\opencode-fork-history.test.ts :: (fail) keeps inherited assistant evidence without claiming its prompts or spend as new fork activity [107.85ms]
tests\services\prompt-import\opencode-fork-history.test.ts :: (fail) keeps new activity at the fork timestamp and never deduplicates requests by text [92.40ms]
tests\services\prompt-import\opencode-fork-history.test.ts :: (fail) retains non-fork history and counts subagent usage without importing delegated prompts [90.98ms]
tests\services\prompt-import\opencode-fork-history.test.ts :: (fail) keeps V2 snapshots without fork columns readable [65.86ms]
tests\services\prompt-import\opencode-message-streaming.test.ts :: (fail) retains ordered multipart owner prompts at message boundaries without modifying history [704.33ms]
tests\services\prompt-import\opencode-message-streaming.test.ts :: (fail) retains complete multipart assistant evidence across equal timestamps [888.86ms]
tests\services\prompt-import\opencode-message-streaming.test.ts :: (fail) keeps tool-only messages and tool-input evidence when moving between messages [1144.72ms]
tests\services\prompt-import\opencode-message-streaming.test.ts :: (fail) releases the SQLite read cursor when the user consumer throws [872.39ms]
tests\services\prompt-import\opencode-message-streaming.test.ts :: (fail) releases the SQLite read cursor when the assistant consumer throws [801.15ms]
tests\services\prompt-import\opencode-message-streaming.test.ts :: (fail) closes the native history after a SQLite projection error so the source can be repaired [686.71ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: completed tool input [70.60ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: running tool input [65.58ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: failed subagent tool input [68.75ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: tool output is not agent-authored input [67.35ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: tool input emitted after the prompt is not earlier evidence [68.12ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: missing tool start is not evidence [72.69ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: invalid tool start is not evidence [70.74ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: nonfinite tool start is not evidence [70.67ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: negative tool start is not evidence [70.55ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: pending input is not completed model input [98.06ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: a user-role tool part is not assistant evidence [93.35ms]
tests\services\prompt-import\opencode-tool-provenance.test.ts :: (fail) OpenCode provenance: ordinary assistant text keeps its existing evidence [94.42ms]
tests\services\prompt-import\opencode-v2-history.test.ts :: (fail) imports V1 history when the session_message projection exists without session_v2 [89.21ms]
tests\services\prompt-import\opencode-v2-history.test.ts :: (fail) imports current V2 typed prompts and usage through SetupScan without changing native history [126.89ms]
tests\services\prompt-import\opencode-v2-history.test.ts :: (fail) prefers migrated V2 identities while retaining unmigrated V1 prompts and usage [198.36ms]
tests\services\prompt-import\opencode-v2-history.test.ts :: (fail) retains ordered inline V2 assistant text and tool-input provenance during setup [101.28ms]
tests\services\prompt-import\opencode-v2-history.test.ts :: (fail) retains ordered split V2 assistant text and tool-input provenance during setup [161.83ms]
tests\services\prompt-import\opencode-v2-history.test.ts :: (fail) retains ordered mixed V2 assistant text and tool-input provenance during setup [119.00ms]
tests\services\prompt-import\opencode-wal-window.test.ts :: (fail) reads committed current prompts and usage from a fresh WAL beside an old database file [48.86ms]
tests\services\prompt-import\opencode-wal-window.test.ts :: (fail) a fresh WAL does not include rows outside the requested event window [53.31ms]
tests\services\prompt-import\readers.test.ts :: (fail) prompt readers on recorded transcript lines > preserves owner and agent-written classification when JSON type 
tests\services\prompt-import\readers.test.ts :: (fail) prompt readers on recorded transcript lines > removes private transcript content before scan results and 
tests\services\prompt-import\token-usage.test.ts :: (fail) (unnamed) [13.02ms]
tests\services\prompt-import\tool-input-encoding.test.ts :: (fail) opencode: recognizes tab text in model tool input [92.39ms]
tests\services\prompt-import\tool-input-encoding.test.ts :: (fail) opencode: does not invent a phrase across distinct argument fields [89.61ms]
tests\services\prompt-import\tool-input-encoding.test.ts :: (fail) opencode: retains genuine serialized argument evidence [90.30ms]
tests\services\prompt-import\tool-input-encoding.test.ts :: (fail) opencode: does not recursively JSON-decode string field contents [90.87ms]
tests\services\setup\history-import-acknowledgements.test.ts :: (fail) keeps an unacknowledged final batch out of success and safely resends it on Continue [207.34ms]
tests\services\setup\history-import-acknowledgements.test.ts :: (fail) refuses an incomplete or invalid batch receipt: undefined [76.83ms]
tests\services\setup\history-import-acknowledgements.test.ts :: (fail) refuses an incomplete or invalid batch receipt: {"observationsImported":1} [78.56ms]
tests\services\setup\history-import-acknowledgements.test.ts :: (fail) refuses an incomplete or invalid batch receipt: {"observationsImported":"1","observationsSkipped":0} [70.90ms]
tests\services\setup\history-import-acknowledgements.test.ts :: (fail) refuses an incomplete or invalid batch receipt: {"observationsImported":-1,"observationsSkipped":2} [73.90ms]
tests\services\setup\history-import-acknowledgements.test.ts :: (fail) refuses an incomplete or invalid batch receipt: {"observationsImported":0.5,"observationsSkipped":0.5} [69.32ms]
tests\services\setup\history-import-acknowledgements.test.ts :: (fail) refuses an incomplete or invalid batch receipt: {"observationsImported":0,"observationsSkipped":0} [71.04ms]
tests\services\setup\history-import-acknowledgements.test.ts :: (fail) refuses an incomplete or invalid batch receipt: {"observationsImported":1,"observationsSkipped":1} [70.47ms]
tests\services\setup\history-import-live-writes.test.ts :: (fail) finishes the selected history while live writes continue, then includes new rows in a later run [220.18ms]
tests\services\setup\history-import-open-failure.test.ts :: (fail) allows Continue after the source database becomes available [80.62ms]
tests\services\sqlite\hybrid-keyword-recall.test.ts :: (fail) hybrid keyword recall fallback (PR 1: stopwords, stems & concept clusters) > stays fast without temp-B-tree 
tests\services\sqlite\observer-coverage.test.ts :: (fail) observer-coverage > dates, filters and orders legacy rows saved in seconds by the instant they name [69.98ms]
tests\services\sqlite\observer-coverage.test.ts :: (fail) observer-coverage > counts only the gaps inside --since-ms and --project, not the rest of a session that has 
tests\services\sqlite\search-fts-any-term-bounded.test.ts :: (fail) bounded any-term query on a read-only connection (#4804) > answers a long question without throwing [71.51ms]
tests\services\sqlite\search-fts-partial-setup.test.ts :: (fail) concurrent missing-index discovery > rechecks index ownership before backfill when another connection finishes 
tests\services\sqlite\search-fts-unicode-frequency.test.ts :: (fail) native long-query tokenization stays bounded and connection-local > reads a rare Unicode word after many absent 
tests\services\worker-spawner.test.ts :: (fail) ensureWorkerStarted startup readiness > reports why the daemon launch failed and sends it as launch_failed 
tests\setup-runtime.test.ts :: (fail) ensureBun validates the installer runtime > rejects Bun 1.1.42 before dependency installation and explains the 
tests\setup-runtime.test.ts :: (fail) ensureBun validates the installer runtime > rejects Bun 1.2.15 before dependency installation and explains the 
tests\setup-runtime.test.ts :: (fail) ensureBun validates the installer runtime > accepts the existing launcher minimum [205.78ms]
tests\sqlite\dedup-rebuild-snapshot.test.ts :: (fail) dedup rebuild snapshot > does not replace an intervening writer's IDF increments with an older snapshot 
tests\sqlite\observation-file-index.test.ts :: (fail) observation file path index > backfills the index for rows written before it existed [1904.87ms]
tests\sqlite\session-store-fts-triggers.test.ts :: (fail) FTS sync triggers survive table rebuilds and converge when missing (#3609) > the v9 rebuild converges rows 
tests\sqlite\session-store-fts-triggers.test.ts :: (fail) FTS sync triggers survive table rebuilds and converge when missing (#3609) > a fully provisioned database is 
tests\sqlite\session-store-fts-triggers.test.ts :: (fail) FTS sync triggers survive table rebuilds and converge when missing (#3609) > v54 still rescopes a legacy 
tests\sqlite\session-store-orphan-fk-repair.test.ts :: (fail) SessionStore migration chain over a legacy DB with orphaned FK children (#3378) > v9 observations rebuild 
tests\sqlite\session-store-orphan-fk-repair.test.ts :: (fail) SessionStore migration chain over a legacy DB with orphaned FK children (#3378) > v7 session_summaries rebuild 
tests\sqlite\session-store-orphan-fk-repair.test.ts :: (fail) SessionStore migration chain over a legacy DB with orphaned FK children (#3378) > boot sequence over a DB with 
tests\sqlite\session-store-orphan-fk-repair.test.ts :: (fail) SessionStore migration chain over a legacy DB with orphaned FK children (#3378) > repair is idempotent: 
tests\sqlite\session-store-v7-rebuild-keeps-columns.test.ts :: (fail) session_summaries v7 rebuild keeps post-v7 columns (#3890) > carries discovery_tokens, its values and its 
tests\sqlite\session-store-v7-rebuild-keeps-columns.test.ts :: (fail) session_summaries v7 rebuild keeps post-v7 columns (#3890) > re-adds discovery_tokens on a database where the 
tests\transcripts\processor-codex-context.test.ts :: (fail) TranscriptEventProcessor AGENTS context > still writes AGENTS context for non-native Codex transcript watches 
tests\transcripts\processor-subagent-gate.test.ts :: (fail) TranscriptEventProcessor subagent gating > ingests a subagent session under a subagent-only watch [1337.02ms]
tests\transcripts\processor-subagent-gate.test.ts :: (fail) TranscriptEventProcessor subagent gating > ingests every session when the watch is not scoped (opt-in) [10.36ms]
tests\transcripts\processor-subagent-gate.test.ts :: (fail) TranscriptEventProcessor subagent gating > keeps capturing a subagent rollout after its first turn ends 
tests\tree-sitter-executable.test.ts :: (fail) isExecutableFile > asks for the exec bit on POSIX, where existence alone is not enough [1.29ms]
tests\ui\my-work\class-merge.test.ts :: (fail) My Work cn() and its font sizes > is the one cn every My Work file uses: nothing imports the cn package but 
tests\ui\my-work\no-raw-buttons.test.ts :: (fail) My Work pages and components add no raw <button> or <motion.button> tags (G14) [56.43ms]
tests\utils\claude-md-utils.test.ts :: (fail) updateFolderClaudeMdFiles > should accept absolute paths when no projectRoot is provided [1.19ms]
tests\utils\claude-md-utils.test.ts :: (fail) issue #859 - skip folders with active CLAUDE.md > should process other folders even when one has active 
tests\utils\claude-md-utils.test.ts :: (fail) issue #859 - skip folders with active CLAUDE.md > should skip only the specific folder containing active 
tests\utils\claude-md-utils.test.ts :: (fail) CLAUDE.local.md support > should skip folder when either CLAUDE.md or CLAUDE.local.md was read [1.71ms]
tests\utils\weekly-digests-skill.test.ts :: (fail) weekly-digests Step 2 > saves a non-empty 200 response over the previous timeline [2675.58ms]
tests\utils\weekly-digests-skill.test.ts :: (fail) weekly-digests Step 2 > preserves the previous timeline on HTTP 401 [124.17ms]
tests\utils\weekly-digests-skill.test.ts :: (fail) weekly-digests Step 2 > leaves the timeline absent on HTTP 401 [119.90ms]
tests\utils\weekly-digests-skill.test.ts :: (fail) weekly-digests Step 2 > rejects an HTTP redirect [106.46ms]
tests\utils\weekly-digests-skill.test.ts :: (fail) weekly-digests Step 2 > rejects an HTTP server error [107.03ms]
tests\utils\weekly-digests-skill.test.ts :: (fail) weekly-digests Step 2 > rejects an empty HTTP 200 body [116.03ms]
tests\utils\weekly-digests-skill.test.ts :: (fail) weekly-digests Step 2 > rejects a connection refusal [111.45ms]
tests\viewer\one-definition.test.ts :: (fail) one definition each > one word-search rule for the timeline, a session page, the Sessions list, the project 
tests\viewer\one-definition.test.ts :: (fail) one definition each > one test for a plain left click on the viewer's own links [0.42ms]
tests\viewer\one-definition.test.ts :: (fail) one definition each > one short-time formatter, the logs page's seconds included [0.19ms]
tests\viewer\one-definition.test.ts :: (fail) one definition each > one delete hook for cards and Sessions rows, and one request path for their DELETE 
tests\viewer\one-definition.test.ts :: (fail) one definition each > one row-window threshold for the timeline, session pages, the Sessions list and the logs 
tests\work-view\auto-refresh-read-needs-offthread.test.ts :: (fail) auto refresh reads what is due off the event loop (#7003) > the real reader thread answers refreshNeeds against 
tests\work-view\refresh-needs-reader-reuse.test.ts :: (fail) the refresh reads share one kept thread per role (#7121, #7143) > reuses the reader thread, and a reused thread 
tests\work-view\refresh-needs-reader-reuse.test.ts :: (fail) the refresh reads share one kept thread per role (#7121, #7143) > gives each of two overlapping checks its own 
tests\work-view\refresh-needs-reader-reuse.test.ts :: (fail) the refresh reads share one kept thread per role (#7121, #7143) > answers a read waiting behind a timed-out one 
tests\work-view\refresh-needs-reader-reuse.test.ts :: (fail) the refresh reads share one kept thread per role (#7121, #7143) > retires a timed-out thread and opens a 
tests\work-view\refresh-needs-reader-reuse.test.ts :: (fail) the refresh reads share one kept thread per role (#7121, #7143) > reuses one refresh-cli thread for a refresh 
tests\work-view\refresh-task-reads-off-thread.test.ts :: (fail) the refresh job reads the database off the worker event loop (#7003) > sends every read-only request-groups 
tests\work-view\seed-focus-areas.test.ts :: (fail) seed rows and undo rows > writes suggested seed areas and router placements, never over an existing placement 
tests\work-view\seed-focus-areas.test.ts :: (fail) seed rows and undo rows > refuses a nav word in an area name, and needs an explicit match once areas are saved 
tests\work-view\seed-focus-areas.test.ts :: (fail) seed rows and undo rows > undo withdraws only areas the owner neither decided nor uses, and never empties an 
tests\work-view\seed-focus-areas.test.ts :: (fail) seed rows and undo rows > undo leaves a seed area live when the owner merged another area into it [20.22ms]
tests\work-view\skill-worker-port.test.ts :: (fail) packaged skill worker port > timeline-report uses the worker default when Windows has no UID [2599.62ms]
tests\work-view\skill-worker-port.test.ts :: (fail) packaged skill worker port > weekly-digests uses the worker default when Windows has no UID [218.38ms]
tests\work-view\skill-worker-port.test.ts :: (fail) packaged skill worker port > ccs-align uses the worker default when Windows has no UID [206.85ms]
tests\work-view\skill-worker-port.test.ts :: (fail) packaged skill worker port > cloud-sync uses the worker default when Windows has no UID [191.16ms]
tests\work-view\skill-worker-port.test.ts :: (fail) packaged skill worker port > timeline-report prefers environment then settings and retains the UID default 
tests\work-view\skill-worker-port.test.ts :: (fail) packaged skill worker port > weekly-digests prefers environment then settings and retains the UID default 
tests\work-view\skill-worker-port.test.ts :: (fail) packaged skill worker port > ccs-align prefers environment then settings and retains the UID default [187.08ms]
tests\work-view\skill-worker-port.test.ts :: (fail) packaged skill worker port > cloud-sync prefers environment then settings and retains the UID default [199.27ms]
tests\work-view\skill-worker-port.test.ts :: (fail) timeline-report selects the active database, not another installation with a valid database [222.65ms]
tests\work-view\skill-worker-port.test.ts :: (fail) timeline-report never derives a database or guesses a port from a relative data directory [198.67ms]
tests\worker\agents\response-processor-wrapup.test.ts :: (fail) ResponseProcessor Telegram wrap-up delivery > delivers once after a requested wrap-up summary is stored, 
tests\worker\codex-scoped-auth.test.ts :: (fail) syncScopedAuthCopy > publishes the observer's refresh back to the user's real file, atomically and without 
tests\worker\database-manager-settings-shape.test.ts :: (fail) DatabaseManager reads cloud sync from the settings claude-mem actually uses > starts keyword-only without a 
tests\worker\database-manager-settings-shape.test.ts :: (fail) DatabaseManager reads cloud sync from the settings claude-mem actually uses > indexes a saved observation 
tests\worker\database-manager-settings-shape.test.ts :: (fail) DatabaseManager reads cloud sync from the settings claude-mem actually uses > keeps sync on, and the queued 
tests\worker\database-manager-settings-shape.test.ts :: (fail) DatabaseManager reads cloud sync from the settings claude-mem actually uses > purges linked tool_uses past 
tests\worker\database-manager-settings-shape.test.ts :: (fail) DatabaseManager reads cloud sync from the settings claude-mem actually uses > keeps every tool_uses row when 
tests\worker\database-manager-settings-shape.test.ts :: (fail) DatabaseManager reads cloud sync from the settings claude-mem actually uses > starts with an unquoted numeric 
tests\worker\http\routes\data-routes-project-merge.test.ts :: (fail) POST /api/projects/merge (gate P2-4) > merges inside the worker [86.22ms]
tests\worker\http\routes\data-routes-project-merge.test.ts :: (fail) GET /api/prompts after a project merge > lists source prompts under the destination in stable pages [90.95ms]
tests\worker\http\routes\data-routes-project-merge.test.ts :: (fail) GET /api/prompts after a project merge > keeps unfiltered, source, and unrelated project listings scoped as 
tests\worker\http\routes\data-routes-project-merge.test.ts :: (fail) GET /api/prompts after a project merge > keeps platform and content session filters on merged prompt pages 
tests\worker\http\routes\data-routes-project-merge.test.ts :: (fail) GET /api/prompts after a project merge > follows chained whole-project merges like search [120.03ms]
tests\worker\http\routes\human-copy-request-removal.test.ts :: (fail) retires queued wording work when the actual session-delete route removes its request [241.52ms]
tests\worker\http\routes\human-copy-request-removal.test.ts :: (fail) retires paused wording work when the actual session-delete route removes its request [218.78ms]
tests\worker\http\routes\human-copy-request-removal.test.ts :: (fail) retires late-success wording work when the actual session-delete route removes its request [247.25ms]
tests\worker\http\routes\human-copy-request-removal.test.ts :: (fail) retires late-failure wording work when the actual session-delete route removes its request [267.67ms]
tests\worker\http\routes\observer-coverage-routes.test.ts :: (fail) ObserverCoverageRoutes & observer gaps CLI > CLI refuses exactly the gap queries the route answers 400 for, and 
tests\worker\http\routes\observer-coverage-routes.test.ts :: (fail) ObserverCoverageRoutes & observer gaps CLI > CLI opens SQLite readonly without mutating mtime, exits 0 on 
tests\worker\http\routes\setup-extraction-routes.test.ts :: (fail) setup extraction > finishes an empty-history setup without issuing credentials or calling Cloud [111.66ms]
tests\worker\http\routes\setup-extraction-routes.test.ts :: (fail) setup extraction > issues anonymous credentials and lands a mocked Cloud result in the live goals, rules and 
tests\worker\http\routes\setup-extraction-routes.test.ts :: (fail) setup extraction > work comes from the request groups, newest prompt first, with a percent only from a review 
tests\worker\http\routes\setup-state-routes.test.ts :: (fail) the funnel's work list > drops a conversation key it cannot read instead of failing the whole snapshot 
tests\worker\http\routes\sync-recovery-routes.test.ts :: (fail) HTTP preview is read-only, sample-free and never wakes uploads; create and resume are separate exact actions 
tests\worker\http\routes\sync-recovery-routes.test.ts :: (fail) rejects foreign origins, proxy hosts, malformed scope and arbitrary repair bodies without mutations [68.29ms]
tests\worker\http\routes\sync-recovery-routes.test.ts :: (fail) returns the supported bound error without truncating or uploading conflict evidence [107.35ms]
tests\worker\http\routes\transcript-archive-search.test.ts :: (fail) Layer 3 local recall on an ordinary search miss > previews a project or a series even when the question has no 
tests\worker\http\routes\transcript-archive-search.test.ts :: (fail) Layer 3 local recall on an ordinary search miss > reuses a separately saved finding through MemSearch without 
tests\worker\http\routes\transcript-archive-search.test.ts :: (fail) Layer 3 local recall on an ordinary search miss > previews, searches and saves findings from a project merged 
tests\worker\http\routes\transcript-archive-search.test.ts :: (fail) Layer 3 local recall on an ordinary search miss > does not apply an exclusion of the worker directory to a 
tests\worker\http\routes\work-view-agent-finished-routes.test.ts :: (fail) Mark finished > does not reuse a pending overview after an owner stop commits [119.99ms]
tests\worker\http\routes\work-view-agent-finished-routes.test.ts :: (fail) Mark finished > records the owner stop for a subagent no evidence covers, and the view shows it finished 
tests\worker\http\routes\work-view-agent-finished-routes.test.ts :: (fail) Mark finished > refuses requests from another origin, malformed bodies, unknown agents and main agents 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > accepts a matching Undo version and ignores unrelated focus activity [122.51ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > checks an Undo area version after the preceding write finishes [129.42ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > checks an Undo request placement version after the preceding write finishes [128.19ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > checks an Undo order version after the preceding write finishes [139.32ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > a read already running before an edit never answers that edit [118.62ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > two merges of the same pair cannot both save [110.92ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > a rename and a goal edit sent together both survive [113.79ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > shows the areas in priority order and the request as not sorted yet [111.48ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > refuses focus changes without the local viewer origin or a JSON body [124.75ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > rejects malformed focus changes [145.96ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > keeps, renames and edits the goal as owner rows under the home project, keeping the id 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > dismisses and finishes areas, and puts a decided suggestion back [132.19ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > merges an area, forwards its requests, refuses merging into a merged area, and undoes the 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > refuses a rename that reuses a nav word, with the rule the seed uses [116.40ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > reorders the kept areas by the owner's rank [138.42ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > orders kept areas only: a suggestion is never listed, never written as the owner's, and still 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > leaves dismissed, done and merged areas out of the order [212.56ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > moves a request to an area or Other, keyed by its anchor conversation, and a later router row 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > sub focuses > moves a request into a sub focus, renames and merges sub focuses as owner rows, 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > sub focuses > checks an Undo version of a sub focus edit, the same from the worker's snapshot 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > sub focuses > refuses an unknown action and sub focus edits that do not fit, writing nothing 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > sub focuses > the focus step writes a sub focus answer as the system through the router 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > owner-goals suggestions > a new area is a system suggestion under a generated id; a matched 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > owner-goals suggestions > never changes an area the owner decided, and never lets the body 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > owner-goals suggestions > refuses an unknown match, two areas matching one, and a browser 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > focus step (record-focus) > writes router placements and suggested areas as the system; the 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > focus step (record-focus) > a proposal that is a live area places its requests there; one 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > focus step (record-focus) > refuses an unknown or dismissed area, a malformed body and a 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > focus step (record-focus) > a row too long to save is a refusal before any write (400); a 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > focus step (record-focus) > the refresh writes in-process through the same check [166.67ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > rebuilds behind live activity (#5124) > a focus change rebuilds once, for the view it answers 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > rebuilds behind live activity (#5124) > a rule change rebuilds once, and the answer and 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > rebuilds behind live activity (#5124) > moving a request still checks against a fresh view, 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > rebuilds behind live activity (#5124) > a write with no My Work page open does not rebuild 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > rebuilds behind live activity (#5124) > an open My Work page still gets the write pushed 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus routes > is unavailable without a work-state writer [99.40ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus rows pulled through cloud sync > shows an area and a placement that SyncApply.applyOps wrote from 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus seed route > refuses foreign, forwarded, malformed and wrong-database writes without writing [159.19ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) My Focus seed route > undoes the fixture seed with system rows, then applies a new seed [186.84ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) checked owner-goals save keys > recovers after appending 1 of two focus areas and losing the response [179.46ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) checked owner-goals save keys > recovers after appending 2 of two focus areas and losing the response [175.23ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) checked owner-goals save keys > rejects the same complete key with different content before writing, including 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) checked owner-goals save keys > keeps owner renames, dismissal and merges when the original save is retried 
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) checked owner-goals save keys > refuses an already withdrawn generated id instead of resurrecting it [155.12ms]
tests\worker\http\routes\work-view-focus-routes.test.ts :: (fail) checked owner-goals save keys > does not share derived ids between different worker device scopes [196.22ms]
tests\worker\http\routes\work-view-focus-share-routes.test.ts :: (fail) focus share routes > refuses another local page reading /api/work-view/focus/shares [97.37ms]
tests\worker\http\routes\work-view-focus-share-routes.test.ts :: (fail) focus share routes > refuses another local page reading /api/work-view/focus/share/comments [69.61ms]
tests\worker\http\routes\work-view-focus-share-routes.test.ts :: (fail) focus share routes > lists links for the viewer with the worker's last update error [91.81ms]
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > returns compact cards and full detail with authoritative fingerprints; legacy 
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > refuses stale, missing and malformed detail requests instead of showing 
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > shares one concurrent bootstrap for four tabs and sends no full snapshot to 
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > does not reuse a pre-commit bootstrap after a committed change or for the 
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > does not schedule rules reads for unrelated sync pages and coalesces relevant 
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > fences a pending enriched overview before a review write [169.30ms]
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > fences a pending enriched overview during a review write [147.36ms]
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > does not reuse an enriched overview from an earlier generated-copy revision 
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > keeps compact and detail reads under the same loopback policy as the legacy 
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > publishes delete-session before the cached activity deadline [117.77ms]
tests\worker\http\routes\work-view-overview-routes.test.ts :: (fail) work view overview and detail > publishes project-merge before the cached activity deadline [111.49ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > answers another request while a real read is held open in the worker thread [218.39ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > reports bounded numeric diagnostics without reading or retaining source content [92.38ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > measures a queued read separately from a lock-held read [231.62ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > bounds invalid duration values [35.65ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > counts a disconnected source as a failed read without retaining its error [87.62ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > clears pending diagnostics when the reader closes [111.93ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > the reader answers in the order it was asked [91.97ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > never sends an older view after a newer one, with a write landing while a read is held 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > collapses reads while one is held, however often a publish or tick asks [217.61ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > ends a new event stream when its first read fails, so the page reconnects [35.02ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > serves a work-product file only through the work-state entry that attached it [108.48ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > projects explicit completion and evidence without inventing presence or altering source 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > persists a check across restart and undoes it without writing source work [174.01ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > rejects stale review versions and makes new work unreviewed [122.96ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > adopts a pre-product review once, including its override: false [185.30ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > adopts a pre-product review once, including its override: true [182.88ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > keeps a check made before a card with no recorded work named its agent, including its 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > keeps a check made before a card with no recorded work named its agent, including its 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > still counts the agents that recorded work names: a check for the same card without them does 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > adopts an explicit pre-product unchecked override without inventing a check [111.52ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > adopts a legacy check with no products before invalidating it on the first publication 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > rolls back both adoption writes if the override update fails and retries on the next read 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > does not adopt a check over output added before the first upgraded snapshot: 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > does not adopt a check over output added before the first upgraded snapshot: 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > does not adopt a check over output added before the first upgraded snapshot: 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > does not adopt a check over output added before the first upgraded snapshot: 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > preserves a current local decision instead of reviving an older check [142.94ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > requires another check when a new deliverable revision is recorded for the same request 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > requires another check when a publication is recorded without another work-state update 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > versions a recorded local Git commit without a remote URL [331.36ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > versions a recorded local Git branch without a remote URL [592.94ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > cannot mark completed child work checked without request completion [109.03ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > lets a request Jev confidently judged finished be checked, as the viewer offers [134.51ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > lets a request waiting for review be checked and unchecked [143.31ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > rejects foreign pages, proxy requests, rebound hosts and non-JSON writes [107.31ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > rejects malformed review payloads [52.86ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > keeps local work readable when the optional review database is damaged [114.99ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > keeps an older imported write from replacing newer completion [114.16ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > refreshes a replicated row revised in place [120.55ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > notices an external in-place observations correction without new IDs or rows [168.58ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > notices an external in-place session_summaries correction without new IDs or rows [150.73ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > notices an external in-place user_prompts correction without new IDs or rows [151.25ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > invalidates a checked version when only the full linked narrative changes [157.81ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > accepts bracketed IPv6 loopback authority only at the viewer port [121.77ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > hashes the full prompt beyond the displayed request excerpt [149.58ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > hashes the linked summary beyond its compact result text [135.84ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > preserves a human check when only sync bookkeeping changes [123.77ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > honors a later request_complete=false at the same timestamp as request_status=done [95.58ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > uses canonical device order for equal-time completion from a-device and reopening from 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > uses canonical device order for equal-time completion from z-device and reopening from 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > keeps origin-row ordering exact beyond the JavaScript safe integer range [113.46ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > serves a retained snapshot with unavailable-source health and refuses reviews [92.32ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > coalesces background activity without accepting stale evidence reviews [235.82ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) local work view > streams genuine external source changes and releases disconnected clients [285.51ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) review content versions > matches canonical device and origin-row ordering at the same timestamp [71.15ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) review content versions > ignores transport clocks and generated copy but includes recorded result changes 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) review content versions > attaches readable summaries without changing the reviewed fingerprint [211.10ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) review content versions > does not spend user tokens on display copy during hosted setup, then resumes after 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) review content versions > resumes display copy with saved pending setup when the installer has exited [136.84ms]
tests\worker\http\routes\work-view-routes.test.ts :: (fail) review content versions > reuses the recent snapshot source for SSE heartbeats without triggering extra 
tests\worker\http\routes\work-view-routes.test.ts :: (fail) review content versions > reads again instead of sending a heartbeat from before the poll stalled [928.48ms]
tests\worker\http\routes\work-view-rules-restore-after-story.test.ts :: (fail) Undo on Dismissed puts a rejected rule back in Suggestions with its words after a story that left it out 
tests\worker\http\routes\work-view-rules-restore-after-story.test.ts :: (fail) Undo on Dismissed puts back an owner-goals rule a later owner-goals save replaced, with its when [321.28ms]
tests\worker\http\routes\work-view-rules-restore-after-story.test.ts :: (fail) a story that still lists a restored rule supplies its evidence again [127.91ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > a read already running before a save never answers it or rewrites the rules file with old 
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > a rebuild reading while a save is in flight cannot put the old rules back [137.45ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > suggests rules from the build story and reports the rules file [155.08ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > refuses rule changes without the local viewer origin [131.44ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > rejects malformed rule changes [139.67ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > approves a suggestion, saves it as a my-rules row and writes MY-RULES.md [153.63ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > edits, turns off, adds and replaces rules; off rules leave MY-RULES.md [198.84ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > puts a decided suggestion back, and refuses toggling a suggestion [141.59ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > reports evidence omitted on save and clears the count when restoring the suggestion [142.90ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > recovers partially omitted local evidence when editing the rule to fit [123.68ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > adds the MY-RULES.md import to the user-level CLAUDE.md once [117.45ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > MY-RULES.md imports RULES-AND-TOOLS.md, so one CLAUDE.md line loads the rules and the tools 
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > brings an older MY-RULES.md up to date at startup, and creates none where there was none 
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > repairs an unescaped rules import through a directory containing spaces [110.79ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > loading rules rebuilds an existing MY-RULES.md from the saved rules [107.02ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > rebuilds MY-RULES.md when rule rows arrive through sync [117.34ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) My Rules routes > takes the latest decision when one rule is saved in several projects' my-rules lists 
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) rejects a stale merge after editing source 0, then accepts a fresh selection [124.21ms]
tests\worker\http\routes\work-view-rules-routes.test.ts :: (fail) rejects a stale merge after editing source 1, then accepts a fresh selection [113.20ms]
tests\worker\http\routes\work-view-shared-reviews-routes.test.ts :: (fail) real worker projections share review identity, retain explicit local uncheck, and never auto-export on enable 
tests\worker\http\routes\work-view-shared-reviews-routes.test.ts :: (fail) the review API refuses a pre-loser token and accepts a fresh all-head decision [274.98ms]
tests\worker\http\routes\work-view-suggestions-routes.test.ts :: (fail) request suggestions > acknowledges durable shared intent when the local compatibility file is still pending 
tests\worker\http\routes\work-view-suggestions-routes.test.ts :: (fail) request suggestions > does not reuse a pending overview after an external ledger writer finishes [129.65ms]
tests\worker\http\routes\work-view-suggestions-routes.test.ts :: (fail) request suggestions > does not reuse a pending overview after a suggestion changes the ledger [196.77ms]
tests\worker\http\routes\work-view-suggestions-routes.test.ts :: (fail) request suggestions > the snapshot carries the judge's suggestion on the conversation's own card [165.97ms]
tests\worker\http\routes\work-view-suggestions-routes.test.ts :: (fail) request suggestions > Join moves the conversation into the suggested request through the ledger [179.23ms]
tests\worker\http\routes\work-view-suggestions-routes.test.ts :: (fail) request suggestions > Not this keeps the conversation as its own request and records that the owner declined 
tests\worker\http\routes\work-view-suggestions-routes.test.ts :: (fail) request suggestions > refuses foreign pages, malformed bodies and unknown suggestions, and changes nothing 
tests\worker\search-read-worker.test.ts :: (fail) search reads through the context read worker > returns byte-identical FTS results through the worker readonly 
tests\worker\search\observation-project-scope.test.ts :: (fail) GET /api/search/observations project scope > (unnamed) [0.71ms]
tests\worker\search\vector-category-identity.test.ts :: (fail) semantic search identities across SQLite tables > keeps matching observations in a corpus when prompts share 
tests\worker\search\vector-category-identity.test.ts :: (fail) semantic search identities across SQLite tables > applies recency to each category even when the row IDs 
tests\worker\session-manager-wrapup.test.ts :: (fail) SessionManager SessionEnd wrap-up requests > takes and clears a SessionEnd request that arrives while awaited 
tests\worker\sync\local-device-identity.test.ts :: (fail) adopts configured or legacy native identity, preserving wrapped settings [71.36ms]
tests\worker\sync\local-device-identity.test.ts :: (fail) does not adopt a device writer from an authored version-like list name [66.24ms]
tests\worker\sync\mutation-sites.test.ts :: (fail) mutation sites > emitRemapProject (own connection) > computes R = 1 + MAX(sync_rev) across both tables, stamps 
tests\worker\sync\mutation-sites.test.ts :: (fail) mutation sites > emitRemapProject (own connection) > keeps replica rows stamped (synced_at intact) while still 
tests\worker\sync\mutation-sites.test.ts :: (fail) mutation sites > emitRemapProject (own connection) > supports the cwd-remap shape (where memory_session_id, set 
tests\worker\sync\mutation-sites.test.ts :: (fail) mutation sites > emitRemapProject (own connection) > hasSyncLane is true post-migration and false without the 
tests\worker\sync\mutation-sites.test.ts :: (fail) mutation sites > adoptMergedWorktrees emits remap_project through its own connection [684.31ms]
tests\worker\sync\mutation-sites.test.ts :: (fail) mutation sites > adopts branched and detached worktrees proven by a remote commit while preserving negative 
tests\worker\sync\mutation-sites.test.ts :: (fail) mutation sites > leaves the remap retryable if the snapshot fails its integrity check [101.10ms]
tests\worker\sync\mutation-sites.test.ts :: (fail) mutation sites > backs up committed WAL rows before emitting remap_project through its own connection [317.42ms]
tests\worker\sync\sync-apply-write-lock.test.ts :: (fail) SyncApply.applyOps and another connection holding the write lock > waits for the lock within busy_timeout and 
tests\worker\sync\sync-apply-write-lock.test.ts :: (fail) SyncApply.applyOps and another connection holding the write lock > still fails the page, leaving the cursor 
tests\worker\sync\sync-queue-evidence.test.ts :: (fail) returns unknown for in-memory and closed readers and collapses pending reads [178.75ms]
tests\worker\sync\sync-queue-evidence.test.ts :: (fail) serves cached status and HTTP while a queue inventory read is waiting on SQLite [241.09ms]
tests\worker\sync\sync-queue-evidence.test.ts :: (fail) retains its last observation as stale when a later inventory cannot be read [146.81ms]
tests\worker\sync\sync-queue-evidence.test.ts :: (fail) loads queue, recovery, and history roles through one packaged CJS worker entrypoint [410.27ms]
tests\worker\sync\sync-recovery-reader.test.ts :: (fail) runs conflict investigation off HTTP while its read-only SQLite connection is blocked [174.67ms]
tests\worker\sync\viewer-sync-status.test.ts :: (fail) viewer sync evidence > counts only current native revisions in the cached historical exclusion scope off-thread 
tests\worker\work-view\cloud-renderer.test.ts :: (fail) shared Cloud Work View rendering > uses the local review identity despite remapped integers and string wire 
tests\worker\work-view\cloud-renderer.test.ts :: (fail) shared Cloud Work View rendering > groups requests from Claude and Gemini and replays a synced focus placement 
tests\worker\work-view\rule-review-evidence.test.mjs :: (fail) refreshes a cached source after export changes and respects shared prompt exclusions [68.55ms]
tests\worker\work-view\shared-ledger-adapter.test.ts :: (fail) a failed activity publication is retried after an unchanged SQLite writer releases its lock [1913.28ms]
tests\worker\work-view\shared-ledger-adapter.test.ts :: (fail) a legacy human-copy file imports when only the copy file changes [1884.17ms]
tests\worker\work-view\shared-ledger-adapter.test.ts :: (fail) a pending write never replaces a newer intent from another connection [1872.86ms]
tests\worker\work-view\shared-ledger-write-order.test.ts :: (fail) of two writes of one file, the later commit survives in the shared record and the file when the earlier write 
tests\worker\work-view\shared-ledger-write-order.test.ts :: (fail) a write built from a file another writer replaced since, or while another write is still pending, is refused 
tests\worker\work-view\shared-projection.test.ts :: (fail) incompatible independent group memberships surface the same conflict in opposite canonical arrival orders 
tests\worker\work-view\shared-projection.test.ts :: (fail) cached reads avoid shared reference lookups and fresh reads resolve later canonical prompts [1885.83ms]
tests\worker\work-view\shared-projection.test.ts :: (fail) rules-only reads use shared story suggestions without requiring local story files [1859.87ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) a separate --repo supplies the link for a confirmed default push [2571.94ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) a inline --repo supplies the link for a confirmed default push [343.87ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect dry run after a file redirection [344.38ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect quiet dry run after a file redirection [361.43ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect dry run after an fd redirection [344.30ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect dry run after an input redirection [365.76ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect deletion after a redirection [457.01ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect push option after a redirection [339.62ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect flag-like output filename [355.03ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect quoted output filename [340.70ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect flag text in a here-string [350.05ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect delete text in an fd here-string [358.18ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect real dry run after a here-string [380.20ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect dry-run text in a shell comment [357.74ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect delete text in a shell comment [356.23ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect another command inside a shell comment [346.45ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect quoted hash in a push option [395.42ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect embedded hash in a push option [455.43ms]
tests\worker\work-view\work-product-push-options.test.mjs :: (fail) push products respect embedded hash in a redirected filename [348.06ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a real WAL store refreshes after first capture and privacy changes, without spending a reminder [304.95ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a privacy change while claiming a warm invitation cancels text and native delivery [266.57ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) older cache rows and lease stamps cannot mask a valid first scan or delay a retry [257.06ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a locked or incomplete database fails closed and releases the scan for the next check [2985.54ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a missing or unavailable database, a failed spawn and an empty scan stay distinct [430.33ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) the first local hour of the year changes eligibility when the time zone changes [220.00ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a memory at the exclusive cutoff becomes visible without a second write [189.63ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a replaced database and a future lease after clock correction use the current profile [186.11ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a slow verified text invitation omits counts and shares the reminder schedule [1323.44ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a closed text pipe does not block warming the full counts [294.87ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a native waiter shares a scan after the text timeout instead of starting a second one [678.74ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) an expired owner cannot publish or clear the replacement lease [734.36ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a closed profile with URL punctuation reads the same through the immutable fallback [112.02ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a live WAL journal prevents the immutable retry [83.79ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a live DELETE journal prevents the immutable retry [75.69ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) the final immutable snapshot check identifies a vanished history file [99.39ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a file removed after reading the snapshot is missing and cannot publish counts [180.89ms]
tests\year-review-2026\announcement-stats.test.mjs :: (fail) a write during a scan cannot cache or display the previous snapshot [284.97ms]
tests\year-review-2026\announcement.test.ts :: (fail) real local counts, user-only output, shared Claude/Codex suppression and compact [198.93ms]
tests\year-review-2026\announcement.test.ts :: (fail) renderer adds the CTA to one nonempty recap only and dismissal leaves review accessible [610.43ms]
tests\year-review-2026\announcement.test.ts :: (fail) only successful interactive recaps end reminders even with no thread or disabled announcements [452.44ms]
tests\year-review-2026\announcement.test.ts :: (fail) Windows menu hands the HTTPS thread to FileProtocolHandler as one argument [63.41ms]
tests\year-review-2026\announcement.test.ts :: (fail) a warm native launch never spends a separate hook line, even after an unreported exit [149.94ms]
tests\year-review-2026\announcement.test.ts :: (fail) a text invitation is counted as text in a desktop host, and a failed count is reported [258.55ms]
tests\year-review-2026\cloud.test.mjs :: (fail) prompt upload, unknown schema, replicated memory, quarantine and pre-launch stamps are insufficient [170.90ms]
tests\year-review-2026\cloud.test.mjs :: (fail) a locally written summary acknowledged by the hub is sufficient evidence [86.28ms]
tests\year-review-2026\cloud.test.mjs :: (fail) temporary folders alone cannot trigger a trial offer on the empty recap [59.49ms]
tests\year-review-2026\cloud.test.mjs :: (fail) no qualifying records means no marketing or setup, no asserted receipt without evidence [108.61ms]
tests\year-review-2026\cloud.test.mjs :: (fail) actual launcher goes from local to connected to verified using only a synthetic profile [648.34ms]
tests\year-review-2026\contract.test.mjs :: (fail) an open WAL includes recent commits and a cleanly closed WAL still opens without a worker [71.52ms]
tests\year-review-2026\contract.test.mjs :: (fail) empty history stays empty, with no nickname, no streak and no implied annual savings [44.65ms]
tests\year-review-2026\contract.test.mjs :: (fail) opening or replaying the review cannot create a first memory or a Cloud Sync offer [48.71ms]
tests\year-review-2026\contract.test.mjs :: (fail) only exact recap turns are excluded, even with several observations and later work in the same session [97.69ms]
tests\year-review-2026\contract.test.mjs :: (fail) three complete weeks end at local Monday even across DST and exclude the current partial week [206.96ms]
tests\year-review-2026\contract.test.mjs :: (fail) the local year is half open, legacy seconds normalize and late events are excluded [47.78ms]
tests\year-review-2026\contract.test.mjs :: (fail) the exact snapshot end is excluded and the review has no future dates [48.01ms]
tests\year-review-2026\contract.test.mjs :: (fail) midnight and DST boundaries use local dates, with the earliest tied run [54.00ms]
tests\year-review-2026\contract.test.mjs :: (fail) local origin, private session, two deletion markers and resumed sessions [49.05ms]
tests\year-review-2026\contract.test.mjs :: (fail) manual, imported, unknown, sensitive, malformed and unmatched have distinct exclusions [48.65ms]
tests\year-review-2026\contract.test.mjs :: (fail) prompt links require an eligible local key, matching turn and order, never a join multiplier [48.63ms]
tests\year-review-2026\contract.test.mjs :: (fail) approval metadata is optional on older databases with complete origin and privacy evidence [49.90ms]
tests\year-review-2026\contract.test.mjs :: (fail) one session can produce many memories without changing which tool has the most sessions [48.54ms]
tests\year-review-2026\contract.test.mjs :: (fail) eligible activity from six tools shares one recap with no platform gate [51.28ms]
tests\year-review-2026\contract.test.mjs :: (fail) explicit skill mentions and terminal commands cannot add to the next recap [49.08ms]
tests\year-review-2026\contract.test.mjs :: (fail) the main-thread sentinel and empty tags do not hide actual local activity [49.95ms]
tests\year-review-2026\contract.test.mjs :: (fail) delayed observations cannot revive a deleted prompt or its title after a conversation resumes [50.47ms]
tests\year-review-2026\contract.test.mjs :: (fail) count rows once per occurrence, deduplicate sessions, turns and overlapping tags [48.66ms]
tests\year-review-2026\contract.test.mjs :: (fail) recognized temp roots, descendants and platform spellings are optional, no name-based guess [49.20ms]
tests\year-review-2026\contract.test.mjs :: (fail) custom system temp location is matched literally and only by directory boundaries [118.14ms]
tests\year-review-2026\contract.test.mjs :: (fail) the nickname is absent when two big sessions would distort the result [49.83ms]
tests\year-review-2026\contract.test.mjs :: (fail) a nickname requires distinct support and disappears for ties or small samples [49.84ms]
tests\year-review-2026\contract.test.mjs :: (fail) content never enters the default data, even if the memory title resembles script [50.54ms]
tests\year-review-2026\contract.test.mjs :: (fail) explicitly requested moments are chronological, with common sensitive titles suppressed [49.19ms]
tests\year-review-2026\contract.test.mjs :: (fail) missing, unsupported, or damaged databases produce a safe recovery message and no empty database [51.29ms]
tests\year-review-2026\contract.test.mjs :: (fail) settings respect overrides, BOM, nested env and fail closed on invalid paths [11.69ms]
tests\year-review-2026\contract.test.mjs :: (fail) local report is atomically replaced and rejects a non-directory [4.95ms]
tests\year-review-2026\contract.test.mjs :: (fail) node to bun handoff works in an isolated profile with spaces and never prints statistics [382.61ms]
tests\year-review-2026\contract.test.mjs :: (fail) only the bundled script can execute, independently of profile content [55.76ms]
tests\year-review-2026\shared-invitation.test.mjs :: (fail) a full Claude response still hands one lease to a detached helper and only Codex offers the retry [306.36ms]
tests\year-review-2026\shared-invitation.test.mjs :: (fail) an unavailable runner leaves a bounded request without assuming history exists [125.04ms]
tests\year-review-2026\shared-invitation.test.mjs :: (fail) only a proven pre-display failure requests text, with retries for background and ambiguous exits [1738.75ms]
tests\year-review-2026\shared-invitation.test.mjs :: (fail) a confirmed frame, expired owner, opt-out, stop or bad scan can never arm a fallback [851.04ms]
tests\year-review-2026\shared-invitation.test.mjs :: (fail) a slow failure cannot displace a later lease or arm text for a later reminder [151.44ms]
tests\year-review-2026\shared-invitation.test.mjs :: (fail) two clients racing for one compact fallback use the current command and one slot [180.15ms]
tests\year-review-2026\shared-invitation.test.mjs :: (fail) an armed fallback checks changed history, preferences, expiry and owner again before claiming [166.94ms]
tests\year-review-2026\shared-invitation.test.mjs :: (fail) a full text response is unchanged, diagnostics are consent gated and the next eligible host can claim [212.67ms]
tests\year-review-2026\shared-invitation.test.mjs :: (fail) legacy menu and panel records spend a shared slot, retaining the latest cooldown and stop [226.76ms]

---

## Appendix B — Appendix A categorized by error signature + file area (added post-#13, per advisor #19)

**Method (no rerun):** the raw UTF-16 `npm test` log was re-parsed. For each of the 705 `(fail)` lines, the preceding 80 log lines were taken as its evidence window and the first matching signature below was assigned. This is a *signature* classification, not a proof of root cause for every line: an `afterEach` cleanup error (EBUSY) legitimately appears immediately before its `(fail)` line (verified by hand for `tests/worker/http/routes/work-view-routes.test.ts:60-63`), so EBUSY attribution is sound; the `other/unknown` bucket is explicitly **not** claimed as platform/mock — it is unclassified by signature and listed by file. The 706th failure (batch-summary total 706 vs 705 extracted `(fail)` lines) is unnamed/truncated in the log and is carried as `unknown (1)` below.

### B.1 By signature (705 named + 1 unknown)

| Signature | Count | Meaning / evidence |
|---|---:|---|
| `windows-ebusy-temp-cleanup` | 475 | `EBUSY: resource busy or locked` on `rmSync` in `afterEach` / preload cleanup — a worker thread or open handle still holds a temp dir on Windows. The test assertions themselves are not shown failing; cleanup marks the test failed. |
| `other/unknown` | 97 | No signature marker in the window (assertion diffs, spawn status, etc.). **Unclassified.** Top files: `tests/hooks/file-context.test.ts` (33), `tests/worker/work-view/work-product-push-options.test.mjs` (16), `tests/cli/handlers/observation-subagent-skip.test.ts` (6), `tests/cli/adapters/muse-code.test.ts` (5), `tests/openclaw-install-host-compat.test.ts` (5), `tests/utils/claude-md-utils.test.ts` (4). Two clusters spot-checked by hand are also Windows-platform: `muse-code` expects POSIX `/Users/…` paths, receives `C:\Users\…`; `work-product-push-options` spawns `bash -o pipefail` and gets exit 128 on Windows. The remaining `other` lines were not individually classified. |
| `mock-leakage-undefined-fn` | 88 | `… is not a function` in the window. 83 are `tests/cli/handlers/context-session-start.test.ts` (verified: passes 90/90 alone in a clean env — batch mock leakage, §1.3). Remainder: `file-edit-observer-session-skip` (2), `observation-subagent-skip` (2), `openclaw-install-write-settings` (1). |
| `windows-mkdir-spawn` | 34 | `Executable not found in $PATH: "mkdir"` — POSIX `mkdir -p` spawned from a Windows test fixture (verified: `tests/branch-scope/branch-visibility.test.ts`, 23 of these, fails alone). |
| `timeout` | 7 | `Timeout` / `timed out` in window. |
| `platform-specific-path/exec-bit` | 2 | macOS/Linux path or POSIX exec-bit expectation (`getAmpSettingsPath`, `isExecutableFile`). |
| `missing-executable-on-path` | 1 | Other `Executable not found` spawn. |
| `bun-install-env-leak` | 1 | `tests/setup-runtime.test.ts` — verified clean-pass (95/0) with `BUN_INSTALL` unset, §1.3. (The other 2 `setup-runtime` failures in Appendix A fall in `other/unknown` by signature; same root cause by the `ensureBun`/`getBunPath` code path.) |
| `unknown` (706th) | 1 | No `(fail)` line in the log; batch summaries sum to 706. |
| **Total** | **706** | |

### B.2 By file area (top)

| Area | Count | Area | Count |
|---|---:|---|---:|
| `worker` | 237 | `hooks` | 33 |
| `cli` | 161 | `branch-scope` | 31 |
| `year-review-2026` | 67 | `integrations` | 21 |
| `services` | 59 | `work-view` | 21 |
|  |  | `recovery` | 18 |
|  |  | `sqlite` | 11 |
|  |  | `utils` | 11 |
|  |  | all other areas | 35 |

### B.3 Phase-1-sensitive areas (the advisor's falsifiability check)

Defined as files under `tests/sqlite*`, `tests/services/sqlite*`, `tests/worker/http*`, `tests/worker/*`, any `mcp` test, and any `opencode-plugin` test:

- **294 of 705** named failures fall in those areas — but **277 of the 294 are `windows-ebusy-temp-cleanup`**, i.e. Windows temp-dir cleanup, not assertion failures in the code Phase 1 will touch. `tests/sqlite/*` and `tests/services/sqlite/*` failures are **all** EBUSY (18 lines, zero `other/unknown`).
- **`tests/integrations/opencode-plugin*.test.ts`: zero failures** in Appendix A (the 14-file OpenCode set passed 288/288 standalone; the `opencode` failures in Appendix A are in `prompt-import` / `recovery` areas, not the plugin tests).
- **`tests/worker/http/*`: zero `other/unknown`** failures (all EBUSY cleanup).
- The 16 `other/unknown` failures inside the broad sensitive definition are all in `tests/worker/work-view/work-product-push-options.test.mjs` (spot-checked: `bash` spawn, Windows-platform) — not in sqlite / mcp-server / opencode-plugin.

**Conclusion for the narrowed gate (#17):** the `other/unknown` bucket is small (97/706), no unclassified failure was found in `tests/sqlite`, `tests/worker/http`, `mcp`, or `opencode-plugin` test files, and the dominant signatures are Windows cleanup/spawn and batch mock-leakage — consistent with, but not a complete proof of, the triage rationale. The advisor's proposed discipline still stands: **each Phase 1 task must enumerate its touched suites in advance and rerun them individually in a clean env** (`BUN_INSTALL` unset, isolated HOME) — Appendix B does not substitute for that, and the 97 `other/unknown` lines plus the 1 unnamed failure remain unclassified baseline debt.

