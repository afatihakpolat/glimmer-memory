# Glimmer Phase 2 Step A — final integration gates (Task 11 / unit 11)

Evidence for decision #4, contract #5, and approved tasks 8–10
(decisions client #12/#13, fallback/composition #17/#18,
shadow harness + R4.1 fix #25/#26). Worker: `@integration-gates`.
No `src/` edits were made for this gate. The only workspace writes are
this report and the generated `plugin/scripts/` bundles kept below
(`npm run build` output only; generated files were never hand-edited).
No new `tests/glimmer/decisions-bundle-*.test.ts` was needed — see §2.

## 0. Environment

Isolated environment for every command below:

```sh
bun:   C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home\.bun\bin\bun.exe  (bun 1.5.0)
HOME:  C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-phase0-home
USERPROFILE: same as HOME
BUN_INSTALL: unset
cwd:   C:\Users\AFA\Documents\GitHub\memory\glimmer-memory
```

No host `~/.claude-mem` writes. The only network use was the guarded
live tests against `127.0.0.1:4000` (decisions) and `127.0.0.1:8104`
(generative LLM). No cloud calls.

## 1. Typecheck and build

| Command | Exit code | Notes |
|---|---|---|
| `npm run typecheck` (`typecheck:root` then `typecheck:viewer`) | **0** | `tsc --noEmit` (root) and `tsc --noEmit -p src/ui/viewer/tsconfig.json` both clean. |
| `npm run build` | **0** | `sync-plugin-manifests`, `build-hooks`, `build-cloud-work-view`, `gen-plugin-lockfile`. Non-fatal warnings only: deprecated `@tsparticles/*` npm warnings; advisory bundle-size warnings (worker-service 3376.90 KB vs 2900 KB budget, mcp-server 1014.91 KB vs 600 KB, transcript-watcher 718.04 KB vs 200 KB); `bun not found on PATH — skipping regeneration; using committed plugin/bun.lock`. |

### 1.1 Bundle diff inventory

`git status --porcelain` **before** the build already showed
`plugin/scripts/{worker-service,mcp-server}.cjs(+.map)` modified
(Phase 1 kept bundles) plus Phase 1 `src/` modifications and untracked
`docs/`, `src/services/glimmer/`, `tests/glimmer/`. Pre-build SHA-256:
worker-service.cjs `B157864D…`, mcp-server.cjs `A52DC7CC…`.

`git status` **after** the build additionally showed
`plugin/scripts/{server-service,transcript-watcher,worker-dependencies}.cjs(+.map)`.
Marker grep on the freshly built files (before any restore):

| Bundle | `gemini-decision-1` | `/decisions` | `primary_typed_fail_by_code` (minified Fallback class) | `ask_project` | Decision |
|---|---|---|---|---|---|
| `worker-service.cjs` | 2 | 5 | 1 | 0 | **KEEP** (post-build hash `1DC46A98…`) |
| `transcript-watcher.cjs` | 2 | 1 | 1 | 0 | **RESTORE** (see below) |
| `server-service.cjs` | 0 | 0 | 0 | 0 | **RESTORE** |
| `worker-dependencies.cjs` | 0 | 0 | 0 | 0 | **RESTORE** |
| `mcp-server.cjs` | 0 | 0 | 0 | 3 | **KEEP** — Phase 1 kept bundle, rebuilt (post-build hash `57DDD019…`) |

Restored (6 paths, `git checkout --`):

```
plugin/scripts/server-service.cjs
plugin/scripts/server-service.cjs.map
plugin/scripts/transcript-watcher.cjs
plugin/scripts/transcript-watcher.cjs.map
plugin/scripts/worker-dependencies.cjs
plugin/scripts/worker-dependencies.cjs.map
```

`server-service` and `worker-dependencies` had zero decisions markers:
pure esbuild-renaming churn. `transcript-watcher` is the one judgement
call: it transitively bundles the Glimmer runtime through shared
imports (so it does carry decisions markers), but its entry is the
transcript CLI, not a decisions-wiring delivery bundle, and the brief's
expected kept list is `worker-service.cjs(+map)` only. Restoring it
follows the Phase 1 precedent and returns it to `HEAD`. `mcp-server`
was already a kept Phase 1 bundle before this build and its source
(`src/servers/mcp-server.ts`) was untouched in Phase 2; its post-build
hash differs from pre-build, but no pre-build copy was retained, so a
line-level before/after diff for it is unavailable. Marker checks
below show the rebuilt `mcp-server` gained no decisions wiring.

Final `git status` (bundle-relevant): only
`plugin/scripts/{worker-service,mcp-server}.cjs(+.map)` modified under
`plugin/`, plus the pre-existing Phase 1 `src/` modifications and
untracked Phase 1/2 work. This report is the only new tracked-path
addition by this gate.

### 1.2 Kept-bundle marker evidence (post-build, post-restore)

`worker-service.cjs` (class names are minified away, so the literal
`FallbackDecisionEndpoint` / `DecisionsDecisionEndpoint` counts are 0;
the minified equivalents are present):

- `gemini-decision-1`: **2** hits (lines 982 config default
  `hst="gemini-decision-1"`, line 1224 decisions-client default).
- `/decisions`: **5** hits (lines 1224, 3446, 3883, 5627), including
  the endpoint construction `` `${this.requireBaseUrl()}/decisions` ``
  in `requestDecisions` (line 1224).
- `GLIMMER_DECISION`: **5** hits (line 982: `GLIMMER_DECISION_TYPE`,
  `_TIMEOUT_MS`, `_FUNCTION_THRESHOLD`, `_BASE_URL`, `_MODEL`).
- `127.0.0.1:4000`: **1** hit (default base URL
  `http://127.0.0.1:4000/v1`, line 982).
- `primary_typed_fail_by_code`: **1** hit (line 1224) — the minified
  `FallbackDecisionEndpoint` class with `primaryOk` /
  `primaryTypedFailByCode` / `fallbackOk` / `fallbackFail` counters.
- `requestDecisions`: **4** hits; `explicit_correction`: **3** hits.

`mcp-server.cjs` (unchanged in role for Step A — ask proxy only):

- `ask_project`: **3** hits (lines 548, 593).
- `gemini-decision-1`: **0**; `/decisions`: **0**;
  `primary_typed_fail_by_code`: **0**.
- `bun:sqlite`: **1** string hit only — the error message
  “…The worker daemon requires Bun because it uses bun:sqlite.”
  `require("bun:sqlite")`: **0** hits (pre-existing string exception,
  as in Phase 1).

## 2. Bundle smoke

No new `decisions-bundle-*.test.ts` was created. The existing
`tests/glimmer/integration-routes-mcp.test.ts` (5 pass, run **after**
the build against the freshly built `plugin/scripts/mcp-server.cjs`)
already performs the subprocess Node MCP smoke: flag-on
`tools/list` = exactly `['ask_project']` with a stub worker, plus
flag-off legacy-registry check. Together with the §1.2 grep evidence
(decisions wiring in `worker-service`, none in `mcp-server`), this is
the build evidence for Step A.

## 3. All Glimmer test files, individually

Every file under `tests/glimmer/*.test.ts` (21) and
`src/services/glimmer/endpoints/*.test.ts` (7) was run as a separate
`bun test <file>` invocation in the isolated environment. Totals are
re-derived from each file's bun summary block (`N pass / 0 fail`);
diagnostic `failed=` counts printed inside live tests are endpoint
failure observations, not test failures.

| File | Pass | Fail | Expects |
|---|---:|---:|---:|
| tests/glimmer/ask-live.test.ts | 1 | 0 | 3 |
| tests/glimmer/ask-service.test.ts | 10 | 0 | 70 |
| tests/glimmer/brain-live.test.ts | 1 | 0 | 4 |
| tests/glimmer/brain-loop.test.ts | 12 | 0 | 68 |
| tests/glimmer/capture-accumulator.test.ts | 11 | 0 | 34 |
| tests/glimmer/capture-core.test.ts | 3 | 0 | 10 |
| tests/glimmer/capture-envelope.test.ts | 11 | 0 | 21 |
| tests/glimmer/capture-ingest.test.ts | 8 | 0 | 20 |
| tests/glimmer/capture-project-resolution.test.ts | 9 | 0 | 21 |
| tests/glimmer/decisions-live.test.ts | 2 | 0 | 6 |
| tests/glimmer/fallback-brain-regression.test.ts | 2 | 0 | 16 |
| tests/glimmer/fallback-composition.test.ts | 4 | 0 | 20 |
| tests/glimmer/fallback.test.ts | 14 | 0 | 46 |
| tests/glimmer/freshness-service.test.ts | 7 | 0 | 54 |
| tests/glimmer/integration-routes-mcp.test.ts | 5 | 0 | 36 |
| tests/glimmer/integration-runtime.test.ts | 3 | 0 | 16 |
| tests/glimmer/section1-e2e.test.ts | 2 | 0 | 43 |
| tests/glimmer/shadow-live.test.ts | 1 | 0 | 13 |
| tests/glimmer/shadow.test.ts | 17 | 0 | 107 |
| tests/glimmer/store-scope.test.ts | 7 | 0 | 22 |
| tests/glimmer/store-sqlite.test.ts | 17 | 0 | 172 |
| src/services/glimmer/endpoints/config.test.ts | 7 | 0 | 52 |
| src/services/glimmer/endpoints/contracts.test.ts | 2 | 0 | 11 |
| src/services/glimmer/endpoints/decision.test.ts | 7 | 0 | 19 |
| src/services/glimmer/endpoints/decisions.test.ts | 19 | 0 | 134 |
| src/services/glimmer/endpoints/embeddings.test.ts | 1 | 0 | 3 |
| src/services/glimmer/endpoints/llm-live.test.ts | 1 | 0 | 2 |
| src/services/glimmer/endpoints/llm.test.ts | 7 | 0 | 22 |
| **TOTAL (28 files)** | **191** | **0** | **1045** |

All 28 invocations exited 0; no file was skipped.

Guarded live files — recorded honestly, all actually ran (no
skip-if-down path taken):

- `decisions-live`: 2 pass vs `127.0.0.1:4000` (real assertions,
  0.8 s).
- `shadow-live`: 1 pass; diagnostic printed both endpoints
  `up=true`: decisions `ok=8 failed=0 p50=284ms p95=718ms`;
  generative `ok=1 failed=7 p50=1778ms p95=1778ms`; agreement
  100.0% at **n=1** (meaningless at this n — see §5).
- `brain-live`: 1 pass; diagnostic `committed=1 reinforced=0
  conflicts=0 dropped={}`.
- `llm-live`: 1 pass. `ask-live`: 1 pass.

## 4. Touched suites, individually (narrowed gate)

Run as separate `bun test <file>` invocations in the same isolated
environment.

**OpenCode lane — 14 files, 288 pass / 0 fail** (matches the brief's
288 baseline):

| File | Pass | Fail |
|---|---:|---:|
| tests/integrations/opencode-config-atomic-writes.test.ts | 2 | 0 |
| tests/integrations/opencode-context-checkout-scope.test.ts | 4 | 0 |
| tests/integrations/opencode-live-handoff.test.ts | 10 | 0 |
| tests/integrations/opencode-local-api-token.test.ts | 5 | 0 |
| tests/integrations/opencode-plugin-compaction-save.test.ts | 8 | 0 |
| tests/integrations/opencode-plugin-contract.test.ts | 54 | 0 |
| tests/integrations/opencode-plugin-dropped-arguments.test.ts | 35 | 0 |
| tests/integrations/opencode-plugin-v2-contract.test.ts | 100 | 0 |
| tests/integrations/opencode-semantic-injection.test.ts | 33 | 0 |
| tests/integrations/opencode-smart-search.test.ts | 1 | 0 |
| tests/integrations/opencode-tool-missing-keys.test.ts | 4 | 0 |
| tests/integrations/opencode-v2-enrich-all-tools.test.ts | 11 | 0 |
| tests/integrations/opencode-v2-failed-evidence.test.ts | 4 | 0 |
| tests/integrations/opencode-v2-native-tools.test.ts | 17 | 0 |

(`opencode-live-handoff` prints no `expect() calls` line; pass/fail
counts above are from its summary block.)

**Other touched suites:**

| File | Pass | Fail | Note |
|---|---:|---:|---|
| tests/glimmer/brain-loop.test.ts | 12 | 0 | rerun individually (also in §3) |
| tests/cli/handlers/context-session-start.test.ts | 90 | 0 | alone |
| tests/sqlite/session-store-writer-version.test.ts | 13 | 0 | sqlite pair |
| tests/worker/http/ingest-committed-tool-use.test.ts | 6 | 0 | sqlite pair |
| tests/servers/mcp-runtime-tool-visibility.test.ts | 6 | 0 | mcp/server spot |
| tests/servers/mcp-project-cwd.test.ts | 1 | 0 | mcp/server spot |

Task 9 touched no `tests/servers` / `tests/server` or
`src/servers/mcp-server.ts` source (its globs were the Glimmer
composition, fallback, operator doc, and `tests/glimmer/fallback-*`);
grep for `GLIMMER_PROJECT_MEMORY` in `tests/servers` and `tests/server`
returns no matches. The mcp/server spot files above are therefore
regression confirmation for the Phase 1 MCP surface, and the task-9
consumers that do exercise the composition root —
`integration-runtime` (3 pass), `integration-routes-mcp` (5 pass),
`section1-e2e` (2 pass), `fallback-composition` (4 pass) — are all
green in §3.

Touched-suite script total: 20 files, **416 pass / 0 fail**, all
exit 0.

## 5. Shadow headline summary

Quoting the regenerated `docs/glimmer-shadow-phase2a.md`
(generated 2026-12-25T09:16:14.603Z, approved in #25/#26; N = 28
synthetic events):

| Metric | Value |
|---|---|
| Events (N) | 28 |
| Action agreement (decisions vs generative, both ok) | **75.0% (n=4)** |
| Decisions accuracy vs expected | **71.4% (ok n=28, failed 0)** |
| Generative accuracy vs expected | 100.0% (ok n=4, failed 24) |
| Decisions latency p50 / p95 | **285 ms / 311 ms (n=28)** |
| Generative latency p50 / p95 | 1287 ms / 1871 ms (n=4) |
| Decisions mean function Jaccard vs expected | **0.533** |
| Generative mean function Jaccard vs expected | 1.000 (n=4 only) |
| Decisions calls / tokens | 56 calls (28 classify + 28 raw), input 27283, output 0 |
| Generative calls / tokens | 28 calls, 4 usage-available: input 1233, output 1523 |

Decisions over-predicts PROCESS (21/28 predicted PROCESS; expected
15). Generative failures were all typed `null_content` (24/28 in the
regenerated report; 27/28 in the first run #20, 24/28 in the
regenerated run #25, and `ok=1 failed=7` in this gate's cap-8
`shadow-live` run). Agreement is only computable on the small
both-ok subset (n=1–4 across runs) and must not be read as a
headline quality signal.

Caveats, stated exactly as in the report: small N (28 synthetic
events — a handful moving changes every percentage); wording-sensitive
(results depend on frozen instruction table `v1`); expected
actions/functions are author judgement, not ground truth;
`explicit_correction` is asked on the decisions side but excluded
from `scores` and from the action (decision #4) — raw probability
reported separately (corrections 0.975–0.990 vs noise 0.010–0.028);
decisions side makes 2 calls/event; latency is successful calls only,
with failed attempts excluded from accuracy, agreement, and latency.

## 6. Known limitations

- **8104 generative `null_content` intermittency affects fallback
  viability.** The `FallbackDecisionEndpoint` only helps when the
  generative head returns usable content; in the shadow runs it
  failed 24–27 of 28 calls with typed `null_content`, and 7 of 8 in
  this gate's `shadow-live` run. When both heads fail, the fallback
  error propagates and the brain loop's deterministic correction
  override is the remaining safety path (covered by
  `fallback-brain-regression`).
- **Embeddings / zvec unchanged.** The 8104 endpoint has no
  embeddings route (`/v1/embeddings` → 404); retrieval remains
  FTS5 + exact + graph traversal. Embeddings stay Phase 3.
- **Fast-lane debt untouched.** The pre-existing fast lane had 706
  failures at the Phase 0 baseline (operator guide §Known Phase 1
  limitations); this gate never gated on `npm test` and changed
  nothing there.
- Relation/route live wire shape is mock-tested only; live evidence
  covers `classify_event` (decisions-live, shadow). Shadow
  conclusions are small-N and wording-dependent (instruction table
  `v1`); no thresholds or promotion rules were changed.
- Bundle-size advisory warnings (worker-service, mcp-server,
  transcript-watcher) pre-date this gate and were not raised by it.
- This gate verified `worker-service` and `mcp-server` marker
  evidence only; it did not exercise a live worker process built
  from the new bundle against `127.0.0.1:4000` (live coverage is via
  the source-level decisions-live / shadow-live suites).
