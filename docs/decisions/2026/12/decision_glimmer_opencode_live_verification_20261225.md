# Decision: Glimmer OpenCode live verification — isolated worker matrix (2026-12-25)

Status: accepted. Swarm `sw_11e51b9a`, board posts #3 (advisor
advice), #4 (decision), #5 (contract). Implementation and evidence:
`docs/specs/glimmer_project_memory/` (implementation-notes
continuation chronology), `docs/glimmer-live-opencode.md` (task 19),
`docs/glimmer-live-section1.md` (task 20), and
`docs/glimmer-opencode-completion-gates.md` (task 21). All three
tasks were individually approved by the verifier (#14, #17, #21);
final integrated approval is still pending (see spec `tasks.md` F1).

## Decision

Live verification runs against an **isolated, driver-owned worker**
— never the host worker — under this binding matrix:

1. **Alternate verified-free port** (37877 in task 19), not the host
   port 37777, which was down as-found and must stay down. The
   driver starts the isolated worker and stops it at the end; the
   end-state is no smoke worker running.
2. **Isolated data dirs:** `CLAUDE_MEM_DATA_DIR=<temp isolated>` and
   `GLIMMER_DATA_DIR=<temp isolated>/glimmer`. The isolated
   `CLAUDE_MEM_DATA_DIR` holds an opaque copy of the host settings
   with only `CLAUDE_MEM_WORKER_PORT` anchored-edited; settings
   contents beyond port/data-dir/flag-presence/model-name keys are
   never read into logs or reports.
3. **Env-only flag, per process:** `GLIMMER_PROJECT_MEMORY=1` in the
   environment of every spawned process (`opencode run` → plugin →
   MCP → worker) for flag-ON runs, env-unset for flag-OFF runs. No
   persistent `GLIMMER` keys are written to host settings; the
   end-state flag is OFF everywhere persistent.
4. **Trio-hash bookends:** SHA-256 of the legacy DB main + `-wal` +
   `-shm` before and after smokes, compared against the backup
   `MANIFEST.txt`. A main-file hash alone is not evidence (the main
   file was 4,096 B against a 1.7 MB WAL).
5. **Build before smoke, never in parallel:** `npm run build` is
   serialized before live smokes; a later gates rebuild happens only
   after smokes complete, with a bundle inventory. The synced host
   plugin copy is never re-synced during verification — a hash
   mismatch versus the fresh dist build is reported, not repaired
   (the prior mission's re-sync killed host sessions).
6. **Capture is async:** smoke drivers poll the isolated Glimmer DB
   (up to 120 s) for the fixture claim rather than asserting
   immediately; ask answers are checked against claim ids/citations,
   not prose.

## Objections and responses

- **Advisor #3, worker lifecycle unspecified.** Objected that
  `GLIMMER_PROJECT_MEMORY` is read from the worker process env at
  start (`config.ts` env-only gating; worker capture returns null if
  its own env is not on), that the first starter wins the shared
  port/data-dir, and that a flag-ON shared worker would invalidate
  the flag-OFF rollback smoke while a legacy-mode worker would still
  write the host legacy DB via the settings-pinned
  `CLAUDE_MEM_DATA_DIR`. *Response:* adopted alternative (a) — the
  isolated alternate-port worker + env matrix above (#4).
- **Advisor #3, stale live-plugin copy.** Objected that the synced
  `~/.config/opencode/plugins/claude-mem.js` is a copy that can
  silently go stale versus the dirty tree, and that rebuilding
  during smokes mutates `mcp-server.cjs`, which the live config
  executes. *Response:* hash recorded at inventory (it matched the
  dist build, `1EEB165C…`), build serialized before smokes, and no
  re-sync performed (#4, #5).
- **Advisor #3, unpinned acceptance detail.** Objected that capture
  poll timeout, the exact claim-verification query, flag-OFF tool
  enumeration, restart-repeat comparison and per-file gate
  enumeration were unpinned. *Response:* pinned in #4/#5 — 120 s
  poll, marker-statement query at fixture scope, tools/list with
  `ask_project` absent and a named legacy tool present, restart
  comparison on claim ids + source citations, and gate counts taken
  from the actual file list at runtime.

## Consequences

- Task 19 found two product defects under this matrix (F1: the
  2 s watermark poll against a 30 s idle flush; F2: ask traffic
  polluting capture). Both were fixed in task 20 (flush barrier,
  default 120 s; `ask_project` exclusions in capture ingest and the
  brain loop) and re-verified live on real `:4000`/`:8104`
  endpoints. The pre-fix live-smoke evidence in
  `docs/glimmer-live-opencode.md` therefore remains a record of
  the defect, not of current behaviour.
- Task 21's gates (65 files, 785 pass, 0 fail) are the current-tree
  recount; host bookends were identical pre/post, and the host
  plugin was current, so no re-sync was needed.
- Live verification is local-only evidence (localhost endpoints,
  temp workspaces, isolated data dirs). It is not production
  evidence, and the host `~/.claude-mem` store was never written
  by these runs.
