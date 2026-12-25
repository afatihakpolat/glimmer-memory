# Glimmer verifier gates — unit 33 final gates

Unit 33 gates for the verifier ablation decision (decision gate #14: verifier
**off by default**, owner override; `full`/`selective` retained) and the
`text-embedding-v4` → `gemini-embedding-2` default switch (unit 32).
This report is the only new doc produced by unit 33. No `src/` edits were
made by this unit (defects would have been reported as blockers; none were
found — see §6). No host deploy/sync, no commits, no upstream contact.
All runs were isolated: `HOME=C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-ablation-gates\phase0-home`,
absolute bun `C:\Users\AFA\.bun\bin\bun.exe` 1.5.0, `BUN_INSTALL` unset.
Live endpoints used were localhost only: `:4000` (decisions + embeddings)
and `:8104` (writer LLM; `/health` `status=ok`, `busy=true` at probe time).

Verdict: **PASS** — typecheck, build, all 24 touched suites (206 pass /
0 fail), and the §4 brain rerun all complete. Caveats below are
interpretive, not gate failures: the single §4 rerun does not by itself
re-confirm the ablation's supersession advantage (brain-02 still NO, §3),
and quality counts are single-pass, writer-nondeterministic.

## 1. Build and bundle inventory

`npm run typecheck:root` — exit 0. Viewer typecheck was not run this
mission (`typecheck:viewer` excluded per brief; the viewer is untouched
by units 31–33). Note `npm run build` itself rebuilds the viewer bundle
internally (`plugin/ui/viewer-bundle.js`, `plugin/ui/work-view/*`); no
tracked viewer file changed (see inventory).

`npm run build` — exit 0 (`sync-plugin-manifests` → `build-hooks.js` →
`build-cloud-work-view.mjs` → `gen-plugin-lockfile.cjs`). Advisory
warnings only, pre-existing budgets: worker-service 3425.22 KB (budget
2900), mcp-server 1014.91 KB (budget 600), transcript-watcher 762.28 KB
(budget 200). `bun not found on PATH — skipping regeneration; using
committed plugin/bun.lock` (expected under the brief's isolated env:
bun was invoked by absolute path and not put on PATH).

Pre-build, `git status --short -- plugin` was clean (301 tracked plugin
files hashed to temp `plugin-pre-build.csv`). After the build, 8 tracked
plugin files had changed; all other 293 were byte-identical.

| Bundle | Decision | Pre-build SHA-256 (HEAD) | Post-build SHA-256 | Size pre → post | Evidence |
|---|---|---|---|---|---|
| `plugin/scripts/worker-service.cjs` (+ `.map`) | **KEEP** | `464C897142D4E214…` | `74AFB0BEEE35AB99…` (map `B75DADE6B7EB9541…`) | 3,506,447 → 3,507,430 | `verifierMode??"off"` default, composition pin `verifierMode:"off"`, `gemini-embedding-2` default, `runEmbeddingBackfill` present; `text-embedding-v4` count 0 |
| `plugin/scripts/transcript-watcher.cjs` (+ `.map`) | **KEEP** | `C352BDDC6ABC…` | `1A68F0F35C7AA816…` (map `C9651BB4E3EB94DC…`) | 619,452 → 780,579 | Carries the same glimmer composition as worker-service: `verifierMode??"off"`, `verifierMode:"off"` pin, `gemini-embedding-2`, `runEmbeddingBackfill`. HEAD bundle had **zero** glimmer markers — stale relative to current `src/` (pre-existing, not unit 31/32), so restoring would have shipped a no-glimmer watcher |
| `plugin/scripts/mcp-server.cjs` (+ `.map`) | unchanged | `7718EAA37354C30C…` (map `7E38671E101DF040…`) | identical | 1,039,267 | Byte-identical pre/post build; no `verifierMode` / `gemini-embedding-2` / `runEmbeddingBackfill` (ask-proxy surface only, as expected) |
| `plugin/scripts/server-service.cjs` (+ `.map`) | **RESTORED** | `6AFC778C75C22CF9…` | restored to HEAD | 2,411,501 | No glimmer markers pre or post; diff is minifier identifier churn only. `git checkout --` |
| `plugin/scripts/worker-dependencies.cjs` (+ `.map`) | **RESTORED** | `B64BA1202426…` | restored to HEAD | 3,262,601 | Dependency-only bundle (`@anthropic-ai/claude-agent-sdk`, MCP SDK, express, posthog-node, zod); no glimmer markers pre or post; rename churn only. `git checkout --` |

Final `git status --short -- plugin` after restoration: only
`worker-service.cjs[.map]` and `transcript-watcher.cjs[.map]` modified.
`dist/` is gitignored and was not inventoried.

## 2. Brain benchmark rerun (§4, `BENCH_ONLY=4`)

Pre-rerun snapshot taken to temp only:
`C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-ablation-gates\pre-rerun-benchmark.md`
(SHA-256 `B8FD025C6B1DA70E3DDF70563445E06A309C7C35584417E67DA1F67C05502E85`,
identical to the pre-rerun working-tree file). `docs/glimmer-benchmark-baseline.md`
was **not** overwritten (SHA-256 `969C1648F3F950C7FC88974592CDA43C3C0824B5FAC25097916B640E3B348C44`,
unchanged). The rerun wrote `docs/glimmer-benchmark-opencode.md` with
`BENCH_ONLY=4`: `git diff --stat` = 25 insertions / 25 deletions, confined
to the generated-by header line (`BENCH_ONLY=all` → `BENCH_ONLY=4`) and
§4 (hunks at lines 402 and 441); all other sections preserved verbatim by
the runner. The rerun used the new defaults: `runner-brain.ts` constructs
`new BrainLoop({store, decision, llm, embeddings})` with no `verifierMode`
(now default `'off'`) and `loadGlimmerConfig` embeddings (now
`gemini-embedding-2`). Exit 0, 10/10 transcripts, `embedding_unavailable=0`
on all rows.

### Comparison table

| Metric | Hardening baseline (embedded appendix in HEAD §4) | Pre-rerun HEAD §4 (full + v4) | Ablation `off`, 20 transcripts (v4) | Ablation `off`, 10-transcript subset only* | Unit 33 rerun §4 (default-off + gemini-2) |
|---|---|---|---|---|---|
| Precision | 5/9 (55.6%) | 5/13 (38.5%) | 12/29 (41.4%) | 6/14 (42.9%) | 5/13 (38.5%) |
| Recall | 5/9 (55.6%) | 5/9 (55.6%) | 12/18 (66.7%) | 6/9 (66.7%) | 5/9 (55.6%) |
| Pollution | 4 | 8 | 17 (high-trust 15) | 8 | 8 |
| Supersession | brain-02 NO | brain-02 NO | 2/2 (brain-02 + abl-02) | brain-02 yes | brain-02 **NO** |
| Trust calibration (solid/confirmed matched) | 5/9 (55.6%) | 5/12 (41.7%) | tier-exact 7/7 (20-run) | — | 5/12 (41.7%); tentative 0/1 |
| Latency p50 / p95 | 4204 / 21970 ms | 4966 / 61575 ms | 3682 / 8243 ms | 3493 / 8243 ms† | 3068 / 15050 ms |

\* Derived by this unit from the paired per-transcript table in
`docs/glimmer-verifier-ablation.md` (`off` column, brain-01…brain-10
only), nearest-rank percentiles as in `shadow/metrics.ts`. The 20-run
column is the ablation report's headline; the subset column is the
like-for-like 10-transcript comparison for the §4 rerun.
† Subset latencies: 3306, 8243, 3224, 597, 3493, 5222, 4120, 2893, 4966,
3682 ms → sorted p50 = 5th = 3493, p95 = 10th = 8243.

Reading the table:

- **Precision/recall/pollution/trust are identical between pre-rerun
  HEAD §4 and the unit 33 rerun** (5/13, 5/9, 8, 5/12, tentative 0/1),
  despite verifier-off + embedding-model changes. That is consistent
  with the confound analysis below, but a single pass cannot prove
  embedding-independence: writer nondeterminism dominates at n=10.
- **The one count that moved vs the ablation `off` subset is brain-02:**
  ablation-`off` committed the superseded PostgreSQL claim *and* the
  active SQLite claim (3 committed, 2 matched, supersession yes);
  the rerun committed only the active SQLite claim (2 committed,
  1 matched, supersession NO). Same fixture, same `off` mode — the
  difference is writer output across runs, not the embedding model
  (embeddings run only after commit, §3).
- Latency p50/p95 fell (4966/61575 → 3068/15050 ms). Direction matches
  the ablation's paired off-vs-full delta, but `:8104` was `busy=true`
  (shared) and this is a single unpaired pass, so treat as indicative
  only.
- brain-03 `embedding_unavailable` went 1 → 0 and brain-02's
  `contradicted=1` drop disappeared (verifier off) — the only
  embedding/verifier-sensitive signals, both as expected.

### Confounds (labelled, per brief)

- **Verifier off + gemini-2 simultaneously.** No clean attribution
  between the two changes from this rerun alone; the ablation
  (v4, three modes) is the verifier evidence, this rerun is the
  "new defaults end-to-end" evidence.
- **Embedding model should not move claim outcomes:** related
  retrieval is FTS (`store.searchText` / `listRelated` in
  `brain/loop.ts:304,312`), and embeddings are applied only via
  `embedAfterCommit` (`loop.ts:628`) after a claim is committed, with
  failure only incrementing `embedding_unavailable`. Counts moving
  (brain-02) are therefore attributed to writer nondeterminism, not
  the embedding switch. This is a code-path argument, verified by
  inspection above — not an experimental isolation (advisor #16 (2c)
  asked for exactly that; it was not run in this unit).
- **n=10, single pass, shared `:8104`.** p95 is one transcript
  (brain-02, 15050 ms). Absolute precision/recall carry the
  existing `matchBrainClaims` rubric caveat (object-substring +
  lifecycle only).

## 3. Touched suites — individually, isolated

24 files, each run separately with abs bun, isolated HOME,
`BUN_INSTALL` unset. Raw logs in
`C:\Users\AFA\AppData\Local\Temp\opencode\glimmer-ablation-gates\tests\`
(`SUMMARY.txt` + one log per file). **Total: 206 pass, 0 fail, 0 skip,
24/24 files exit 0.**

| File | Pass | Fail | Exit | Notes |
|---|---|---|---|---|
| `tests/glimmer/verifier-mode.test.ts` | 21 | 0 | 0 | incl. 5 no-config default-off tests |
| `tests/glimmer/brain-loop.test.ts` | 12 | 0 | 0 | |
| `tests/glimmer/findings-fixes.test.ts` | 31 | 0 | 0 | |
| `tests/glimmer/fallback-brain-regression.test.ts` | 2 | 0 | 0 | |
| `tests/glimmer/ask-service.test.ts` | 10 | 0 | 0 | |
| `tests/glimmer/ask-flush-barrier.test.ts` | 7 | 0 | 0 | |
| `tests/glimmer/ask-pollution.test.ts` | 7 | 0 | 0 | |
| `tests/glimmer/embeddings-config.test.ts` | 3 | 0 | 0 | default `gemini-embedding-2` |
| `tests/glimmer/embeddings-store.test.ts` | 6 | 0 | 0 | |
| `tests/glimmer/embeddings-backfill.test.ts` | 8 | 0 | 0 | |
| `tests/glimmer/embeddings-brain-ask.test.ts` | 5 | 0 | 0 | |
| `tests/glimmer/embeddings-live.test.ts` | 1 | 0 | 0 | **ran live**: `model=gemini-embedding-2 dims=3072 selfCos=1.0000000000000002` |
| `src/services/glimmer/endpoints/embeddings.test.ts` | 8 | 0 | 0 | |
| `src/services/glimmer/endpoints/decisions.test.ts` | 19 | 0 | 0 | |
| `src/services/glimmer/endpoints/decision.test.ts` | 7 | 0 | 0 | |
| `src/services/glimmer/endpoints/config.test.ts` | 7 | 0 | 0 | |
| `src/services/glimmer/endpoints/llm.test.ts` | 7 | 0 | 0 | |
| `tests/glimmer/benchmark-metrics.test.ts` | 13 | 0 | 0 | |
| `tests/glimmer/benchmark-scoring.test.ts` | 8 | 0 | 0 | |
| `tests/glimmer/shadow.test.ts` | 17 | 0 | 0 | |
| `tests/glimmer/integration-runtime.test.ts` | 3 | 0 | 0 | |
| `tests/glimmer/section1-e2e.test.ts` | 2 | 0 | 0 | 8.6 s |
| `tests/glimmer/brain-live.test.ts` | 1 | 0 | 0 | **ran live** (7.3 s): `[brain-live] outcome committed=1 …` — not a skip |
| `tests/glimmer/section1-live-real.test.ts` | 1 | 0 | 0 | **ran live** (147.9 s): `endpoints up: :4000 gemini-decision-1, :8104 muse-glimmer-1.5-30b`, stages A–F + restart-repeat all logged |

Live suites were not skipped: endpoints were up for the whole run
(see §4). No live suite was recorded as skip-if-down.

## 4. Host bookends (before and after)

| Check | Before | After |
|---|---|---|
| `~/.config/opencode/plugins/claude-mem.js` SHA-256 | `1EEB165CC0864D04B539B7385A193839B0D3A7770A91B8E8B17BD3462AA7589A` (555,869 B) | identical |
| `~/.claude-mem/claude-mem.db` | `2FB9E76BC8B8BB820A77E21342ABE7B079F687749503315E13C0CF95106675E0` | identical |
| `~/.claude-mem/claude-mem.db-wal` | `1D3D6F75A19B1C05B0754F87B84D301FFE39DCB31CA9A533239224102C092DCC` | identical |
| `~/.claude-mem/claude-mem.db-shm` | `A01563B4CA87AF5C4CD6EE95E9BB6CF3D97346C70F6B76582CE7DD8881832886` | identical |
| Ports 37777 / 37877 / 8105 / 8106 | free | free |
| Ports 4000 / 8104 | LISTEN (external LlamaDeck endpoints used by live suites) | LISTEN |
| `GLIMMER*` env | absent | absent |
| `worker-service` bun procs | none | none |

The dist plugin was not re-synced to the host (by design; the host
plugin hash above is the pre-mission one). Six pre-existing
`plugin/scripts/mcp-server.cjs` bun processes (host OpenCode MCP
sessions, present before this unit started) were left untouched.

## 5. Remaining gaps

- **Full-mode supersession mechanism, n=2.** Direction (off 2/2,
  full 0/2) held in the ablation and the independent rerun (#13), but
  the full-mode failure mechanism differed between runs
  (`verifier_invalid`/0 committed vs SQLite committed without the
  superseded row). Recorded in the unit 32 Decision appendix; this
  unit's single §4 rerun (brain-02 NO under off) adds a third
  observation that single-run supersession is nondeterministic in
  *both* modes. Do not read the ablation's 2/2 as a production
  guarantee.
- **`selective` retained, not adopted.** The full/selective code
  paths remain (benchmark reproducibility + future re-enable via
  explicit `BrainLoopConfig`); selective failed the preregistered
  gate (tokens only −14%, pollution 15, supersession 0/2). The
  production composition pins `'off'`; the `BrainLoopConfig` default
  is also `'off'` — both sources must change together (unit 32
  Decision note).
- **Embeddings model switch comparability.** Unit 31/32 numbers were
  collected on `text-embedding-v4`; unit 33 on `gemini-embedding-2`
  (3072 dims, live-verified by `embeddings-live`). §4 claim counts
  are embedding-path-independent by code inspection (§2), but
  ask/§5 retrieval numbers from this mission are not directly
  comparable to the v4 baseline, and existing v4 vector rows remain
  in stores unqueried under the new default until the startup
  backfill (limit 100/run, fire-and-forget) drains them. No
  backfill-drain count was measured in this unit.
- **Latency evidence is single-pass on a shared `:8104`.** The §4
  rerun's p50/p95 improvement is consistent with, not proof of,
  the ablation's paired latency delta.
- **Viewer typecheck not run** (`typecheck:viewer` excluded per
  brief; viewer untouched by units 31–33).

## 6. Defects found

None. No `src/` defect was observed in any gate; no `src/` file was
edited by this unit. Build advisory budget warnings (§1) and the
`plugin/bun.lock` skip under the isolated env are pre-existing /
brief-imposed, not defects. The brain-02 supersession variance
(§2) is writer nondeterminism on a real LLM, already recorded as a
caveat in the ablation/decision docs, not a code defect.
