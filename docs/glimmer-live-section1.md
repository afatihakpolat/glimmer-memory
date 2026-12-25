# Live section 1 — real endpoints (unit 20)

Date: 2026-12-25. Worker: `@live-section1`, mission `sw_11e51b9a`, task 20.
Workspace: `glimmer-memory`, branch `feature/glimmer-project-memory`, HEAD `27351356b`.
Defects fixed first: **F1** (flush barrier) and **F2** (ask pollution), from
board #7 / verifier review #9 / #10. No bundle build (task 21), no host
plugin re-sync, no push/PR.

## 1. F1 fix — flush barrier replaces the 2 s watermark poll

Before: `AskService.waitForWatermark()` polled
`{ pending: accumulator.getCounters().bufferedEvents }`
(`index.ts:288`, all buffered events, not decision-only) for
`DEFAULT_ASK_CONFIG.deadlineMs = 2_000` ms, against a 30 s idle flush —
so any mid-session ask returned `partial` / `pending_correction`.

After:

- `AskServiceDeps.flushPending?: () => Promise<void>` (new
  `FlushPendingFn` in `ask/types.ts`) and `flushDeadlineMs`
  (config default **120_000 ms**, `deps.flushDeadlineMs` /
  `config.flushDeadlineMs` override).
- When injected, `ask()` snapshots the pending count (best-effort
  watermark probe, advisory only) and races `flushPending()` against
  `flushDeadlineMs` (`waitForFlushBarrier`). Success proceeds to
  retrieval regardless of events buffered after the snapshot; timeout
  or rejection degrades exactly as before: `partial` +
  `pending_correction`, no sources, no synthesis.
- Without `flushPending`, the legacy `captureWatermark` poll runs
  unchanged (fallback kept for tests / non-composition callers).
- Composition (`index.ts`): `AskService` gets
  `flushPending: accumulator.flushAll('manual')` + awaiting only the
  `pendingFlushes` registered by that call (the `onFlush` →
  `BrainLoop.processFlushBatch` promises). The same snapshot semantics
  are exposed as `GlimmerRuntime.flushPending()` for direct API
  callers. Events enqueued after `flushAll` do not block the barrier.

## 2. F2 fix — ask traffic is not claim evidence

Two guards, both counted drops (never enqueued / never classified):

- **Capture ingest** (`capture/ingest.ts` `captureRaw`): tool events
  whose tool name is `ask_project` are dropped with counter
  `ask_project_tool` before project resolution. Predicate
  `isAskProjectTool` (single definition in `capture/envelope.ts`):
  bare `ask_project`, or the trailing segment of an MCP-namespaced
  name (`mcp__<server>__ask_project`, mirroring
  `isRecursiveMemoryTool`'s `mcp__` handling). `ask_project_extra`
  and `my_ask_project` do not match.
- **Brain loop** (`brain/loop.ts` `processFlushBatch`, before
  classification): `ask_project` tool events → `ask_project_tool`;
  user prompts that are ask instructions → `ask_self_reference`.
  `isAskSelfReference`: actor `user` and content names
  `ask[_-]project`, or is interrogative (`?` + interrogative opener).
  Declarative decision statements ("I accept PostgreSQL…",
  "Switch to SQLite because…", corrections) pass through — verified
  by a mixed-batch test where only the ask prompt is dropped.

## 3. Unit tests (new)

| File | Tests | Covers |
|---|---|---|
| `tests/glimmer/ask-flush-barrier.test.ts` | 7 pass | flush creates claim → `answered` citing it; timeout → `partial`/`pending_correction`; rejection → same; pending watermark ignored after completed flush; legacy probe clears → `answered`; legacy probe stuck → `partial`; composition `runtime.flushPending()` alone (no manual `flush`/`drain`) makes a buffered claim askable |
| `tests/glimmer/ask-pollution.test.ts` | 7 pass | `isAskProjectTool` exact/namespaced/negative cases; capture drops bare + namespaced `ask_project` (`droppedByReason.ask_project_tool = 2`, accepted 0); ordinary `Read` still captured; `isAskSelfReference` decision vs question cases; brain drops ask prompt and `ask_project` tool before classification (0 decision/LLM calls, 0 memories); genuine decision in same batch still commits |

Regressions, run **individually** (isolated `HOME` =
`…\Temp\opencode\glimmer-phase0-home`, abs bun 1.5.0,
`BUN_INSTALL` unset):

| File | Result |
|---|---|
| `ask-service.test.ts` | 10 pass |
| `ask-flush-barrier.test.ts` | 7 pass |
| `ask-pollution.test.ts` | 7 pass |
| `capture-ingest.test.ts` | 8 pass |
| `capture-accumulator.test.ts` | 11 pass |
| `brain-loop.test.ts` | 12 pass |
| `section1-e2e.test.ts` (fake gate) | 2 pass |
| `section1-live-real.test.ts` (below) | 1 pass (69.03 s) |

`npm run typecheck:root` — exit 0.

## 4. Live section 1 — real :4000 + :8104, no fakes

`tests/glimmer/section1-live-real.test.ts` probes `:4000/v1/models`
(`gemini-decision-1` listed) and `:8104` health + models
(`muse-glimmer-1.5-30b`) first; when down it logs a skip with the
reason and returns. When up, stage assertions fail loudly. Passing
run: 2026-12-25, temp dir
`C:\Users\AFA\AppData\Local\Temp\glimmer-section1-live-qjdAq0`
(cleaned by the test's `afterEach`), isolated
`GLIMMER_DATA_DIR=<temp>\data`, `CLAUDE_MEM_DATA_DIR=<temp>\claude-data`,
in-process `createGlimmerRuntime` with **no** `decision`/`llm`
injections (configured decisions-primary + generative fallback over
the real LLM, real embeddings). Raw log:
`Temp\opencode\section1-live-run2.log` (run 1 failed on two
over-strict test predicates — literal "migration" wording and exact
citation equality after restart; both were test-side, fixed, and
run 2 passed every stage on its first attempt).

### Claims created (live writer/verifier)

| Stage | Claim id | Scope | Predicate / object | Lifecycle |
|---|---|---|---|---|
| A decision | `c3263646-48c0-40f0-a14d-e1198f02f769` | project | `selected_database` / PostgreSQL — "PostgreSQL was selected for the database because it is the established production-grade database for this project." | active → superseded in B |
| A implementation | `f3eb0bf6-edf1-4c9d-97ce-d640abe07c19` | checkout | `database_driver` / postgresql | active throughout (see gap §5) |
| B selected | `3c4c4baf-0d89-449b-9e98-7e3fab0f30e6` | project | object SQLite — "SQLite was selected for the database because the tool now runs locally for one person, replacing the earlier PostgreSQL decision." | active |

Memory count: 2 after stage A, 3 after stage B, 3 pre-restart,
3 after the ask-pollution traffic.

### Stage outcomes

- **A (Codex acceptance + `Read` config evidence, commit A):** both
  claims above on first attempt. Driver script printed
  `driver=postgresql`.
- **B (OpenCode SQLite switch):** SQLite claim created, PostgreSQL
  decision superseded on first attempt; implementation claim id
  unchanged (`f3eb0bf6…`).
- **C — "Which database are we using and why?"** (3,669 ms,
  `answered`): *"Selected: SQLite, because the tool now runs locally
  for one person, replacing the earlier PostgreSQL decision.
  Configured in the live checkout: database_driver is still
  "postgresql" in config/db.toml:3, so the configured state differs
  from the selected decision."* Sources: `3c4c4baf…` (selected),
  `f3eb0bf6…`, live `config/db.toml:3` with fingerprint
  `1e1e5a694d9835afd54fabedef762afa1e3b6627a28587ad2564b2e43d6f4076`.
- **D (experimental worktree, config→sqlite uncommitted):**
  experimental ask (2,244 ms) — *"Selected database is SQLite …
  The live configured file config/db.toml also sets
  database_driver = "sqlite"."* Main ask (2,978 ms) — *"Selected
  (decided): SQLite … Configured (live file): config/db.toml still
  sets database_driver = "postgresql"…"*. Isolation holds.
- **E (merge + driver output ingested as `Bash` tool evidence):**
  driver printed `driver=sqlite`; merged ask (6,502 ms) —
  *"Selected (decided): SQLite … Configured (live file):
  config/db.toml sets database_driver = "sqlite", consistent with
  the selection."* (limitation noted the stale checkout claim).
- **F (history, "Why did we move away from PostgreSQL?"):** sources
  included both `c3263646…` (superseded) and `3c4c4baf…` (active);
  the synthesized answer fell back to the deterministic template
  (`synthesis_fallback`, status `partial`) but still labelled the
  chain correctly. Same in the pre-restart history ask.
- **G (restart, same `GLIMMER_DATA_DIR`):** repeat current and
  history asks matched the pre-restart citation signatures
  **exactly** (claim ids + locators + revisions, including the live
  fingerprint `1e1e5a69…`) on first repeat attempt each
  (4,310 ms / 3,647 ms). The test also carries a semantic fallback
  (project-scope claim ids + live fingerprint) because real
  synthesis is nondeterministic in which eligible sources it cites;
  run 2 did not need it.
- **Pollution:** after ingesting an ask-instruction user prompt plus
  bare and `mcp__claude-mem__ask_project` tool events and flushing,
  then asking again, memory count stayed **3 → 3**.

Ask latencies (run 2): 2,244–6,502 ms per ask; whole live test
69.03 s.

## 5. Gaps / observations (not fixed here)

- The checkout implementation claim `f3eb0bf6…` (postgresql) stays
  **active** after the merge: ingesting only the driver-script
  output did not supersede it (the decisions head evidently did not
  turn that `Bash` output into a processable event). Asks stayed
  correct because the live dive is authoritative for configured
  state and synthesis flagged the stale claim in limitations.
  Superseding implementation claims on config-change tool evidence
  is a follow-up, not part of F1/F2.
- Real history synthesis occasionally falls back
  (`synthesis_fallback` / `partial`) while still citing the full
  supersede chain; current asks were consistently `answered`.
- Live test is inherently LLM-nondeterministic: claim predicates
  (`selected_database`, `database_driver`) are the real model's,
  so assertions search by content/object/lifecycle rather than
  fixing predicates, and claim creation retries with rephrased
  prompts (run 2 needed no retries).
- No bundle build, no host re-sync, no upstream push/PR.
  `docs/glimmer-live-opencode.md` (unit 19) was not edited.
