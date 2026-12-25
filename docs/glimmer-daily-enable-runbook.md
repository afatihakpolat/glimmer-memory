# Glimmer daily-enable runbook (NOT executed — final gates, unit 27)

Status: **documentation only**. This runbook was written during final gates
(`docs/glimmer-hardening-gates.md`) and was **not executed** in this mission.
Do not run it until the coordinator accepts the known limitations in §7 and
commits the hardening work to the fork (`afatihakpolat/glimmer-memory`,
branch `feature/glimmer-project-memory`). No host plugin sync, worker start,
or flag change was performed by the gates work.

As-found host state (verified by host bookends before and after final
gates): host plugin `~/.config/opencode/plugins/claude-mem.js`
SHA-256 `1EEB165CC0864D04B539B7385A193839B0D3A7770A91B8E8B17BD3462AA7589A`,
legacy DB trio unchanged, ports 37777/37877 free, **no GLIMMER key in
`~/.claude-mem/settings.json`**, and the host fork worker is **down**.
Enabling daily use therefore requires starting the fork worker — it is not
a flag flip alone.

## 1. Prerequisites (verify all before any deploy)

1. **Endpoints up (localhost only).** `:4000/v1/models` HTTP 200
   (LiteLLM; includes `gemini-decision-1` and `text-embedding-v4`) and
   `:8104/v1/models` HTTP 200 (`muse-glimmer-1.5-30b`), `:8104/health`
   `status: ok`. If either is down, Glimmer degrades (see §6) — do not
   enable daily use on a down endpoint. Restart methods are via LlamaDeck
   (GUI) for :4000 and Docker for :8104; neither was verified by script
   in this mission.
2. **Bundles current.** `npm run typecheck` and `npm run build` exit 0 in
   an isolated environment (see §4), and `plugin/scripts/worker-service.cjs`
   carries the completion wiring (decisions / fallback / embeddings /
   discovery / shadow / brain / ask / store / freshness markers). The
   gates build kept only `worker-service.cjs` (+ map); `mcp-server.cjs`
   was byte-identical. `dist/opencode-plugin/index.js` must be checked
   against the host plugin hash and synced only as an explicit deploy step
   (§3) — gates did **not** re-sync.
3. **Backup current host state first** using the existing backup-dir
   procedure: `C:\Users\AFA\AppData\Local\Temp\opencode\backups\glimmer-live-20261225-052812`
   (see its `MANIFEST.txt` — `opencode.jsonc`, `AGENTS.md`,
   `~/.claude-mem/settings.json`, legacy DB trio, plugin files, with
   SHA-256 recorded). Take a fresh backup with the same manifest format
   before deploying; the 052812 backup is the rollback source cited in §5.
4. **Choose the worker port and data-dir decision (owner decision).**
   Host default port is 37777 (in `~/.claude-mem/settings.json`).
   Decide explicitly: (a) host data dir `~/.claude-mem/glimmer` (default
   when `GLIMMER_DATA_DIR`/`CLAUDE_MEM_DATA_DIR` unset), or (b) an
   isolated `GLIMMER_DATA_DIR`. The gates F1 reproof used an isolated
   temp data dir on an alt port; daily use has not been proven on the
   host data dir. **Flag this decision for the owner before §3.**

## 2. Environment matrix

All processes (worker, MCP server / OpenCode plugin) must agree on the flag.

| Variable | Value | Applies to |
|---|---|---|
| `GLIMMER_PROJECT_MEMORY` | `1` | worker + MCP/OpenCode processes |
| `CLAUDE_MEM_WORKER_PORT` | chosen port (default 37777) | worker + settings shim / client |
| `CLAUDE_MEM_WORKER_HOST` | `127.0.0.1` | worker |
| `GLIMMER_DATA_DIR` | chosen data dir, or unset for default | worker |
| `CLAUDE_MEM_DATA_DIR` | if set, Glimmer falls back to `<dir>/glimmer` | worker |
| `GLIMMER_LLM_BASE_URL` / `GLIMMER_LLM_MODEL` | `http://127.0.0.1:8104/v1` / `muse-glimmer-1.5-30b` (defaults) | worker |
| `GLIMMER_DECISION_BASE_URL` / `GLIMMER_DECISION_MODEL` | `http://127.0.0.1:4000/v1` / `gemini-decision-1` (defaults) | worker |
| `GLIMMER_EMBEDDING_BASE_URL` / `GLIMMER_EMBEDDING_MODEL` | `http://127.0.0.1:4000/v1` / `text-embedding-v4` (defaults) | worker |
| `CLAUDE_MEM_WORKER_SCRIPT_PATH` | path to built `plugin/scripts/worker-service.cjs` | worker launcher (if used) |
| OpenCode model | `capy-muse-4/muse-glimmer-1.5-30b#xhigh` (explicit, local) | `opencode run --model` |

Defaults are from `docs/glimmer-operator.md`; do not set cloud endpoints.
Accepted flag values are `1` or `true` (case-insensitive); anything else
is legacy mode.

## 3. Deploy steps (owner-executed; not run in gates)

1. With the worker stopped and ports free, sync the built
   `dist/opencode-plugin/index.js` to
   `~/.config/opencode/plugins/claude-mem.js` and the built
   `plugin/scripts/worker-service.cjs` to the worker deployment location
   used by the launcher. Record both SHA-256 hashes before/after.
   **Worker-bundle deployment decision:** the host currently runs no
   fork worker; enabling daily use requires starting the fork
   `worker-service.cjs` (see §4) with `GLIMMER_PROJECT_MEMORY=1` on the
   chosen port. Decide whether the worker runs from the checkout
   `plugin/scripts/` or a synced copy, and record it.
2. Set `GLIMMER_PROJECT_MEMORY=1` in the worker and MCP/OpenCode process
   environments (and, if the settings file is used to carry the worker
   port, only the port value — keep the change port-only and opaque, as
   in the live-matrix shims).
3. Start the worker (§4) and confirm health + `ask_project` (§4 verify).

## 4. Start and verify

```sh
# Start (isolated example shape; use the chosen host values in §2):
GLIMMER_PROJECT_MEMORY=1 CLAUDE_MEM_WORKER_PORT=<port> \
  CLAUDE_MEM_WORKER_HOST=127.0.0.1 \
  <abs bun> plugin/scripts/worker-service.cjs start
```

Verify:

1. `GET http://127.0.0.1:<port>/api/health` returns 200. Inspect the
   `glimmer` section if present for decision/fallback counters
   (`primary_ok`, `primary_typed_fail_by_code`, `fallback_ok`,
   `fallback_fail`); `getDecisionCounters()` is `undefined` when the
   decision head is not the fallback composition.
2. In OpenCode, `tools/list` contains exactly one Glimmer tool:
   `ask_project` (legacy recall tools absent while the flag is on).
3. `ask_project` smoke: "Which database are we using and why?" — a
   healthy answer distinguishes selected vs configured state and cites
   claims. Equivalent HTTP check:
   `POST /api/glimmer/ask` with `{"question": "...", "cwd": "<repo>"}`.
   With the flag off this returns 503 `unavailable`.
4. Capture smoke: state a unique decision in a temp fixture repo, then
   ask for it; the claim must appear in `glimmer.db` (poll up to 120 s)
   and the ask must be `answered` citing it (F1 form proven in gates).

## 5. Rollback

Flag-off plus removal of the separate Glimmer database only — never touch
the legacy `claude-mem.db`:

```sh
# 1. Unset the flag everywhere it was set.
unset GLIMMER_PROJECT_MEMORY
# 2. Restart the worker and MCP servers (legacy tools return immediately).
# 3. Only if Glimmer memory should be discarded entirely:
rm -rf "$GLIMMER_DATA_DIR"          # or ~/.claude-mem/glimmer
```

To restore the pre-deploy host files, copy back from
`C:\Users\AFA\AppData\Local\Temp\opencode\backups\glimmer-live-20261225-052812`
(`opencode-config\`, `claude-mem\`, `opencode-plugins\`) and verify each
restored file against the SHA-256 in that backup's `MANIFEST.txt`.
Stop the fork worker first; confirm ports 37777/37877 are free and the
legacy trio hashes are unchanged after rollback.

## 6. Monitoring

- Decision/fallback counters (codes only, never event content) via the
  worker health / `getDecisionCounters()` surface; watch
  `primary_typed_fail_by_code` growth (timeout / `http_*` / unavailable).
- `embedding_unavailable` counts: embedding failures are best-effort
  (commit never fails); asks degrade to FTS-only with an
  `embedding_unavailable` limitation. Backfill now runs for claims
  committed while embeddings were down (unit 24).
- Brain batch logs: verifier drops, `synthesis_fallback` / `partial`
  frequency on asks (retry-once reduces but does not eliminate it).
- Worker crash = RAM-loss of unflushed capture (accumulator is RAM-only,
  no DLQ by design). A claim absent after restart is expected for
  unflushed input; flushed claims persist in `glimmer.db`.
- Generative latency: :8104 p95 ~12 s in benchmark shadow; ask p95
  ~6 s. Queue capacity is 4; concurrent asks queue.

## 7. Known limitations — require owner acceptance before daily use

- **T7 live path unproven:** fingerprint-change invalidation of
  checkout-scoped claims is implemented and unit-tested (unit 23,
  approved #25) — an unchanged-fingerprint rebase does not
  invalidate. Its live checkout-invalidation path was not exercised
  in the live matrix (R5 seeded no impl claim); re-proof live
  before relying on it for daily use.
- **Synthesis fallback partials:** history synthesis still occasionally
  returns `synthesis_fallback` / `partial` while citing the chain.
- **Zvec corpus cutoff:** production `createZvecDiscoverFiles` now
  serves against the real daemon (extraction fixed in unit 26, D5;
  final-gates rerun: `found=[20]`, `servedBy: zvec` — see
  `docs/glimmer-hardening-gates.md` §5). Remaining limitation is
  precision, not serving: the limit-20 result returns the whole
  corpus (16.7% vs rg 66.7%). Temp workspaces still need a manual
  `zg --index` CLI step; MCP cannot request indexing.
- **RAM-loss on worker crash:** unflushed capture is lost (see §6).
- **8104 generative latency p95 ~12 s:** shadow generative p95 in the
  benchmark; decisions head is the fast path (~300 ms).
- Worktree decisions are project-scoped (D3, fixed in unit 26 by
  non-primary checkout scope — re-verify live before relying on it).
- Dependency registry is in-memory; freshness re-derives from live
  files on ask after restart.

## 8. Documentation implications

This runbook supersedes the "enable for daily use" reading of
`docs/glimmer-operator.md` (which describes the ask-only slice only).
`docs/glimmer-hardening-gates.md` holds the final-gates evidence;
`docs/glimmer-benchmark-opencode.md` holds the rerun comparison.
