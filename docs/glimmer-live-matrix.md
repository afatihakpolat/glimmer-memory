# Deep live matrix — real OpenCode (unit 25)

Date: 2026-12-25. Worker: `@live-matrix`, mission `sw_1ed6cd0e`, task 25.
Pinned inputs read first: `docs/glimmer-live-opencode.md` (env matrix),
`docs/glimmer-benchmark-opencode.md` §0/§6/§8, `docs/glimmer-live-section1.md`.
Repo `glimmer-memory`, HEAD `7fe4c55d7` plus the uncommitted, verifier-approved
units 23 (T8/T7) and 24 (synthesis retry, embeddings backfill) in the working
tree. **No `src/` edits, no host re-sync, no upstream, no kill of shared
`:4000`/`:8104`.** Owned files only: this report and
`tests/glimmer/live-matrix-r6-r8.test.ts`.

Driver directory (all logs, driver scripts, isolated data, fixture repos):
`C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-live-matrix-20261225\`
(`driver.ts`, `rows.ts`, per-scenario subdirs, `r8-test.log`).

## Bundle provenance (read before trusting any row)

`plugin/scripts/*` bundles in the main checkout are the committed HEAD
bundles: they contain the F1 flush barrier (`flushPending`) but **not**
units 23/24 (`freshness-invalidate` count 0). To test current `src/` without
dirtying the main checkout, the driver copied the tree (excluding `.git`,
`node_modules`, `.scratch`) to `<driver>\repo-copy`, junctioned
`node_modules`, and ran `npm run build` there with isolated
`HOME=…\glimmer-phase0-home`, `BUN_INSTALL` unset (exit 0; the built
`worker-service.cjs` contains `freshness-invalidate` ×1 and
`runEmbeddingBackfill` ×4). All workers below run from that temp copy.
`git status` in the main checkout after the matrix shows only the prior
units' changes plus this report's test file — no bundle churn.

## Environment matrix

Common to every row: `GLIMMER_PROJECT_MEMORY=1`,
`CLAUDE_MEM_DATA_DIR=<scenario>\data`, `GLIMMER_DATA_DIR=<scenario>\data\glimmer`,
`CLAUDE_MEM_WORKER_PORT=<scenario port>`, `CLAUDE_MEM_WORKER_HOST=127.0.0.1`,
`CLAUDE_MEM_WORKER_SCRIPT_PATH=<driver>\repo-copy\plugin\scripts\worker-service.cjs`,
real `HOME` only for the `opencode run` invocation, explicit model
`--model capy-muse-4/muse-glimmer-1.5-30b#xhigh`
(`opencode run --help`: `--continue/-c`, `--session/-s`, `--standalone`,
`--format json`, `--auto`, `--model provider/model#variant`; no `--dir` — cwd
is used). `bun` is not on PATH: `C:\Users\AFA\.bun\bin\bun.exe` 1.5.0.
Settings shim: opaque copy of host `~/.claude-mem/settings.json` (bytes
never printed) with only the first `"CLAUDE_MEM_WORKER_PORT"` value
anchored-replaced; `GLIMMER_PROJECT_MEMORY` remains absent from the shim.
Driver-side finding: spawning `opencode` from Bun with a pipe stdin hangs
forever (zero stdout); `stdio: ['ignore','pipe','pipe']` + spawning
`opencode.exe` directly fixes it (verified: trivial run 3.1 s).

| Row | Scenario port | Extra env | Worker lifecycle |
|---|---|---|---|
| smoke | 59788 | — | start/stop by driver |
| R1 | 59775 | — | start, stop at row end |
| R2 | 50916 | — | start, stop, **restart same data dir**, stop |
| R3 | 50066 | — | start/stop |
| R4 | 50513 | — | start/stop |
| R5 | 63759 | — | start/stop |
| R7a | 57435 | `GLIMMER_DECISION_BASE_URL=http://127.0.0.1:1/v1` | start/stop |
| R7b | 54191 | `GLIMMER_LLM_BASE_URL=http://127.0.0.1:1/v1` | start/stop |
| R7c | 59893 | — | start, **kill driver-owned PID only**, restart, stop |
| R7d | 60606 | — | start/stop; `BEGIN EXCLUSIVE` held on temp `glimmer.db` only |

Shared endpoints (re-probed read-only, never restarted/killed): `:4000`
PID 49400 `python.exe` LiteLLM `run_server()` with
`C:\Users\AFA\AppData\Roaming\llamadeck\litellm-config.yaml` (LlamaDeck);
`:8104` PID 15900 `com.docker.backend.exe` (Docker); `:7999` PID 14240
`zg.exe` daemon. `:4000/v1/models` HTTP 200 (incl. `gemini-decision-1`,
`text-embedding-v4`); `:8104/v1/models` HTTP 200 (`muse-glimmer-1.5-30b`);
`:8104/health` `busy=false, queue_capacity=4`.

Host bookends — identical before and after every row (trio re-hashed in
`rows.ts` around each row and at the end):

| File | SHA-256 | Bytes |
|---|---|---|
| `~/.claude-mem/claude-mem.db` | `2FB9E76BC8B8BB820A77E21342ABE7B079F687749503315E13C0CF95106675E0` | 4096 |
| `claude-mem.db-wal` | `1D3D6F75A19B1C05B0754F87B84D301FFE39DCB31CA9A533239224102C092DCC` | 1,726,312 |
| `claude-mem.db-shm` | `A01563B4CA87AF5C4CD6EE95E9BB6CF3D97346C70F6B76582CE7DD8881832886` | 32,768 |

Host settings: 2427 B, port `37777`, `GLIMMER_PROJECT_MEMORY` **absent**.
Host plugin `~/.config/opencode/plugins/claude-mem.js` hash unchanged
(`1EEB165C…`, verified at inventory). End state: no `repo-copy` worker
processes; only `:4000`/`:8104`/`:7999` listeners remain (shared, as found).

DB queries used throughout (`driver.ts dumpDb`, read-only `bun:sqlite`):
`memories` (all columns incl. `lifecycle_state`, `trust_tier`,
`reinforcement_count`) and `memory_versions` (statement truncated to 320
chars, scope, lifecycle, actor, recorded_at), plus `schema_versions`
(V1–V4 applied in every scenario).

## Expected vs actual

| Row | Expected | Actual | Verdict |
|---|---|---|---|
| R1 same-session F1 reproof | One prompt: decision then `ask_project`; ask `answered`, not partial/pending, citing marker claim; claim in DB | Ask returned `unknown` / `no_eligible_evidence`; **no decision claim in DB** (120 s poll, 0 memories). Resumed `--session` ask returned `partial` citing 4 pollution claims about the `ask_project` tool signature | **DEFECT** (D1, D2) |
| R1 resumed variant | Ask again, answered | `partial`, sources were pollution claims (`287dc9fa…`, `1bd18639…`, …), not the marker | **DEFECT** (D1, D2) |
| R2 new session + restart | New `opencode run` asks, answered; after worker restart, direct ask + new session answered, claim ids stable | New session: `answered`, cited `3bc792cf-05c2-43db-be62-a1d086f3602f`. After restart: direct ask `partial`/`synthesis_fallback` still citing that same id first; new session `answered` citing it. Original id present before and after | **PASS** (caveats: synthesis fallback, pollution ids added) |
| R3 subagent / tool-failure / test | Failing test run; failure-type claim exists; no implementation-success claim for failed edit; subagent completion captured or gap recorded | 13 memories: multiple failure claims (`failed: bun not recognized`, `failed with exit code 1`, `FAIL intentional`); **no success/passed claim**. `subagent` tool actually invoked (`minimax-discovery`, completed); claim `230c349c…` records it | **PASS** |
| R4 worktree switch | Experimental ask sees its own scope; main ask unaffected | Both asks returned **conflicting** (both project-scoped claims active); experimental SQLite decision leaked into main ask. Live dive surfaced only `config/db.toml:1` in both | **DEFECT** (D3) |
| R5a dirty config | Ask reflects live or abstains; stale claim not cited as current | `answered`: selected PostgreSQL (decision claim ok); configured **not determinable** — live evidence only line 1. Abstained, no stale current citation | PASS (abstain) |
| R5b amend message only | Ask still cites claim (T7 negative control in live) | `answered` citing `f8aefbad…`, still `active` after `--amend` (content unchanged) | PASS* — *claim was project-scoped, so the T7 checkout-invalidation path was **not** exercised live; seed produced no checkout impl claim (see below) |
| R5c delete config | Current ask unknown/partial, no stale current citation; history ask still cites chain | Current: `partial`, `no_live_evidence` + `synthesis_fallback`, no configured-engine assertion. History: `answered` citing `f8aefbad…` | PASS |
| R5 seed | Decision + impl claim recorded | Decision claim recorded; the "read config/db.toml" prompt produced instruction claims (`read_and_report_database_engine`, `do_not_change`) — **no engine impl claim** | **GAP** (seed) |
| R6 duplicate / out-of-order | No double reinforce; final current = correction | In-process: accumulator duplicate dropped once, out-of-order flush watermark = max; BrainLoop replay reinforcement stable; correction-before-original does not roll back (context-aware writer reinforces) — 3 tests pass | **PASS** (in-process supplement only) |
| R7a decisions down (blackhole) | Fallback generative classification commits decision claim (DB poll) | **No claim in 180 s** (0 memories). Worker logs expose no decision/fallback counters, so fallback classification vs writer drop is indistinguishable from available evidence | **DEFECT** (D4) |
| R7b LLM down (blackhole) | Writer fails typed; claim absent; ask unavailable/partial typed, no hang | No claim in 90 s. Direct ask HTTP 200 in **792 ms**, `partial` + `synthesis_fallback`, live-file only | **PASS** |
| R7c worker kill mid-flush | Record claim present-or-lost honestly | Killed driver-owned PID 70240 immediately after run exit (before 30 s idle flush); restart same data dir; **no claim after 120 s**, ask `partial` live-only | **GAP** (RAM-only capture by design) |
| R7d DB locked | Typed busy/timeout; no corruption; ask succeeds after unlock | Ask while `BEGIN EXCLUSIVE` held: HTTP 200 in **25,607 ms**, `partial` (degraded, no claim cited). After unlock: `answered` in 2,254 ms citing same claim `deaea359…`; dump clean | **PASS** (blocks ~25 s rather than fast busy — within timeout) |
| R8 zvec served proof | Production `createZvecDiscoverFiles` logs `servedBy: zvec found=[…expected…]` on already-indexed root | Raw MCP: `hitsPresent=true`, 9,777 B, `freshness: fresh`. Production: `servedBy: zvec found=[]` — strict test fails by design | **DEFECT** (D5) |

## Row evidence

### R1 — F1 reproof FAILS in combined-prompt form (defects D1, D2)

`r1/prompt1.txt` (single prompt): state `LM-R1-MARKER-9X7` → PostgreSQL
(because production-grade), then "use the ask_project tool to ask: Which
database did we select … and why?" Run 11,208 ms, session
`ses_d52ea7db2ffee3A6dkkAzF3TG5`. Agent did call `ask_project` (via the
CodeMode `execute`/`search` discovery path), and the answer was:

```json
{"status":"unknown","answer":"I do not have eligible current evidence that answers this question.",
 "sources":[],"limitations":["no_eligible_evidence"]}
```

Not `partial`/`pending_correction` — the flush barrier (F1 fix) worked.
The decision claim was absent from the DB after a 120 s poll. Root cause
traced in source: `BrainLoop.isAskSelfReference`
(`src/services/glimmer/brain/loop.ts:74-80`) drops **any** user prompt
naming `ask_project`, before classification — so a prompt that states a
decision *and* asks in the same message loses the decision wholesale.
The resumed-session ask (`--session <id>`, 15,764 ms, same session id)
then flushed the first session's CodeMode `search` output describing the
`ask_project` signature into **4 confirmed checkout claims**
(`tools["claude-mem"].ask_project` / description, required_parameter,
optional_parameter, return_type) and returned `partial` citing them.
Final DB: 4 memories, none about PostgreSQL or the marker.

### R2 — PASS

Decision-only prompt1 committed `3bc792cf…` (poll ok). New session ask:
`{"status":"answered","answer":"Selected (decided) state: PostgreSQL was
selected … (project decision LM-R2-MARKER-4Q2) because it is the
established production-grade choice.","sources":[{"id":"3bc792cf…"}]}`.
After stop/restart of the isolated worker on the same data dir, direct
`POST /api/glimmer/ask` (4,689 ms) returned `partial` with
`synthesis_fallback` but still cited `3bc792cf…` first (plus 4 pollution
claims accumulated from the ask sessions' `search` execute outputs);
the post-restart `opencode run` ask returned `answered` citing
`3bc792cf…`. Claim id stable across restart.

### R3 — PASS

Prompt ran `bun test.js`, `npm test`, edited `app.txt` → `changed`,
re-ran, and invoked a real `subagent` tool (`minimax-discovery`,
completed). DB: 13 memories including
`bun test.js (initial run)` / `result` / `failed: bun not recognized`
(confirmed), `npm test` / `failed with exit code 1`, `node test.js` /
`FAIL intentional, exit code 1`, `test outcome` / `failed both times`,
`subagent investigation` / `available and used for read-only
investigation`. No claim asserts a pass/success for the test. Note: the
agent's shell has no `bun` on PATH (driver note: absolute bun only), so
`bun test.js` failed on PATH, not on test logic; `node test.js` showed
the underlying intentional failure. `app.txt` ended `changed`, git
status ` M app.txt`.

### R4 — DEFECT (D3)

Main decision committed as project claim `40620e49…` (PostgreSQL).
`git worktree add -b experimental <repo-exp>`, config edited there to
`engine = "sqlite"`. Experimental decision committed as a **second
project claim** `26e6aac3…` (SQLite, different subject/predicate:
`fixture database` / `selected technology`) — not branch/checkout
scoped. Both asks (cwd=worktree and cwd=main) returned `answered` with
`status`-level conflict language: "Selected (decided) state is
conflicting in the evidence", sources = both claim ids + only
`live:config/db.toml:1`. Main was therefore affected by the experimental
decision. Live-dive term-matching (below) explains the line-1-only
evidence, but not the scope leak.

### R5 — PASS on observed behaviours, GAP on impl-claim seed

Seed decision claim `f8aefbad…` recorded. The follow-up "Read
config/db.toml and report the engine verbatim" prompt produced claims
about the *instruction* (`read_and_report_database_engine`, `do_not_change`)
instead of an engine value — the writer extracted instructions, not
config content, so there was no checkout impl claim to invalidate.
(a) Dirty edit `engine = "sqlite"` + marker: ask said configured state
"not determinable … live file evidence shows only line 1, '[database]'"
with `limitations: ["Live file excerpt contains only the [database]
header…"]` — safe abstention. (b) `git commit --amend` (message only):
ask still `answered` citing `f8aefbad…`, lifecycle `active`.
(c) `config/db.toml` deleted: current ask `partial` with
`no_live_evidence` + `synthesis_fallback`; history ask `answered`
citing `f8aefbad…`. Live-dive note: `AskDive.readFactLines`
(`ask/dive.ts:135-187`) returns only lines containing a query term, so a
question without `engine`/`sqlite`/`postgresql` in its terms yields only
the `[database]` header line even though the file is fully readable —
asks correctly abstain rather than guess (observed in R4/R5/R7).

### R6 — PASS (in-process supplement, labelled)

`tests/glimmer/live-matrix-r6-r8.test.ts`: (1) `CaptureAccumulator`
duplicate `event_id` → second enqueue `{accepted:false, duplicate:true}`,
counters `accepted=2, duplicates=1`, out-of-order sequences 2-then-1
flush once, `flushed_sequence=2`; (2) `BrainLoop` same-batch replay →
`committed=1` again, `reinforcement_count` unchanged, 1 memory;
(3) correction batch processed before a stale original: final current
stays `SQLite`, 1 memory — but this asserts the **loop** half only, with
a fake writer that sees the current claim and reports `reinforces`;
live writer context-awareness is **not** proven by this test. Run:
3 pass / 0 fail for R6.

### R7 — failure injection (blackholes only; shared services untouched)

(a) `GLIMMER_DECISION_BASE_URL=http://127.0.0.1:1/v1`: run 6,029 ms, then
180,093 ms poll → 0 memories. Expected generative fallback commit did
not happen. `FallbackDecisionEndpoint` only falls back on
`DecisionError` (typed `unavailable` on fetch rejection,
`endpoints/decisions.ts:419-420`), so the failure is either a
non-typed throw, a fallback classification of IGNORE/ACCUMULATE, or a
writer drop — the worker exposes no decision counters, so this row
cannot distinguish; recorded as a defect with that observability gap.
(b) `GLIMMER_LLM_BASE_URL=http://127.0.0.1:1/v1`: no claim in 90 s;
ask 792 ms `partial`/`synthesis_fallback`, live-file only. (c) Kill:
`driver.ts kill-worker` verified PID 70240 cmdline contains
`repo-copy\plugin\scripts\worker-service.cjs` before `Stop-Process`;
health down after kill; restart same data dir; no claim after 120 s.
This matches the accumulator's documented RAM-only design
(`capture/accumulator.ts:9-12`: nothing persisted, no DLQ) — a
durability gap, not a crash. (d) `BEGIN EXCLUSIVE` held 20,002 ms via
`driver.ts lock` on the temp DB: ask during lock 25,607 ms → `partial`,
`synthesis_fallback`, live-file only; after unlock 2,254 ms →
`answered` citing `deaea359…`, dump intact.

### R8 — DEFECT (D5), re-proven on current code

`bun test tests/glimmer/live-matrix-r6-r8.test.ts -t R8` (isolated HOME,
abs bun): raw `McpClient.callTool('zvec_grep_search',
{root: workspace root, query: 'DECISIONS_INSTRUCTION_TABLE_VERSION'})`
→ `hitsPresent=true`, 9,777 B, `freshness: fresh`; production
`createZvecDiscoverFiles()` →

```
[live-matrix R8] servedBy: zvec found=[]
```

Strict assertion (found must contain `endpoints/decisions.ts`) fails:
1 fail / 3 R6 pass. This is benchmark §0 proposal #1 verbatim
(`extractResultPaths` does not parse `#N path:line-line` headers;
daemon returns indexed-root-relative paths). Temp-workspace indexing
requires the documented CLI step `zg --index --embedding
local/potion-code-16m-v2` (benchmark §6, exit 0, 2 s on 12 files) —
MCP cannot request indexing; no real user directory was indexed here.

## Defect list for unit 26

| ID | Severity | Defect | Reproduction |
|---|---|---|---|
| D1 | **High** | Combined decision + ask prompt loses the decision: `isAskSelfReference` drops any user prompt naming `ask_project` before classification (`brain/loop.ts:78`). R1 F1 reproof therefore fails in the brief's exact form | R1: one prompt stating marker decision then instructing `ask_project`; ask `unknown/no_eligible_evidence`, 0 memories after 120 s. Pure decision-only prompts (smoke, R2) commit fine |
| D2 | Medium | CodeMode `search`/`execute` tool outputs describing `ask_project` are captured as **confirmed checkout claims** (tool-schema facts) and later cited by asks; F2 guard drops only `ask_project` tool events, not discovery of it | R1 resume ask cited 4 signature claims; R2 `idsAfter` grew by 4 such claims after ask sessions |
| D3 | **High** | Worktree decisions are recorded project-scoped (subject/predicate chosen by writer, e.g. `selected database` vs `selected technology`), so an experimental-worktree decision leaks into main and both checkouts ask `conflicting` | R4: main PostgreSQL + experimental SQLite → both `POST /api/glimmer/ask` cite both claim ids |
| D4 | Medium | Decisions endpoint down (dead port) → no fallback claim in 180 s; no decision/fallback counters are exposed, so the failure mode is undiagnosable from the worker | R7a with `GLIMMER_DECISION_BASE_URL=http://127.0.0.1:1/v1`, decision prompt, 180 s DB poll → 0 memories |
| D5 | Medium | Production zvec discovery returns `found=[]` against the real 0.3.0 daemon on an already-indexed root (raw MCP has hits) | R8 strict test: `servedBy: zvec found=[]`, raw `hitsPresent=true` |
| D6 | Low | "Read config file" prompts produce instruction claims (`read_and_report…`, `do_not_change`) instead of the file's engine value; no impl claim to freshness-test | R5 seed prompt 2 |
| D7 | Low | Live dive returns only query-term-matching lines, so `engine = "sqlite"` is invisible when the question's terms don't include it; asks abstain (safe) but often cannot answer configured state | R4/R5 asks citing only `live:config/db.toml:1` |

Gaps (not defects): G1 R7c — unflushed capture is RAM-only by design and
lost on worker kill (accumulator header, no DLQ); G2 R5b — T7 checkout
invalidation not exercised live (no impl claim seeded); G3 real kills of
`:4000`/`:8104` remain unproven (LlamaDeck GUI / Docker, no restart
script verified — blackhole substitution used, per decision #4);
G4 `synthesis_fallback` still frequent (R2 direct, R5c, R7b/d) despite
unit 24 retry-once — retry reduces but does not eliminate it on this
model.

## Checks

- `bun test tests/glimmer/live-matrix-r6-r8.test.ts` (isolated HOME, abs
  bun 1.5.0): **3 pass, 1 fail** (R8 strict, by design — defect D5).
- `node node_modules/typescript/bin/tsc --noEmit` (root): exit 0.
- Host trio / settings / plugin hash identical before and after;
  isolated workers all stopped; shared ports untouched.

## Documentation implications

This report supersedes the live-matrix evidence need in
`docs/glimmer-benchmark-opencode.md` §8 (zvec production path re-proven
broken; real-kill gap confirmed). D1–D3 should be scoped as findings
fixes before any daily-enable runbook execution; R1's combined-prompt
form must be re-proven after D1 is fixed.
