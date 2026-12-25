# Tasks — cross-feature priorities (2026-12-25)

Pointer-only. Feature-level detail lives in
`specs/glimmer_project_memory/tasks.md`; do not duplicate it here.

## Next acceptance gate

- [ ] **Final integrated review** (coordinator to request) of
  Phase 1 + Phase 2 Step A + OpenCode completion continuation +
  pre-daily hardening (`sw_1ed6cd0e`, units 22–27 individually
  approved #20/#25/#30/#38/#52/#63) + Glimmer dashboard
  (`sw_6d241b95`, units 28–30 individually approved
  #12/#17/#22) + verifier ablation (`sw_5b97bd85`, units 31–33
  individually approved #13/#19/#23).
- [ ] **Commit decision (T10):** verifier-ablation work
  uncommitted on `feature/glimmer-project-memory` (HEAD
  `5e13d2349`) — commit to OUR fork only, never upstream / no PR.

## Open findings from hardening (need reviewed fix units)

Source: `glimmer-hardening-gates.md` §7. No `src/` fixes were in
scope for the gate or the docs pass.

- [ ] Benchmark §0/§6/§8 renderer narrative stale
  (`found=[]` vs raw `found=[20]`) — fix in `benchmark/**`.
- [ ] `ask-live` bun default 5 s timeout vs 30 s endpoint timeout.
- [ ] Ask correctness/latency regression vs baseline
  (ask-02 flip; `embedding_unavailable` on rerun rows).
- [ ] Brain precision worsened (5/9 → 5/13); brain-02
  supersession nondeterministic under both modes (ablation
  `off` 2/2, unit 33 §4 rerun under `off` NO).
- [ ] F1 committed claim dropped the "why" (capture fidelity).
- [ ] Live re-proof of T7 checkout invalidation (R5 gap: no impl
  claim seeded) and of D3 worktree scoping before daily reliance.

## Open findings from verifier ablation (need reviewed fix units)

Source: `glimmer-verifier-gates.md` §5 and
`specs/glimmer_project_memory/tasks.md`.

- [ ] `runner-brain.ts` made-up checkout ids break
  `embedAfterCommit` (fixed only in `runner-brain-ablation.ts`).
- [ ] Embedding backfill drain unmeasured after the
  `gemini-embedding-2` switch (startup limit 100/run).
- [ ] No wiring test asserting the composed
  `verifierMode: 'off'` pin; ask/§5 numbers not comparable
  to the `text-embedding-v4` baseline.

## Owner decisions before daily use

- [ ] Accept or reject `glimmer-daily-enable-runbook.md` §7
  limitations (not executed; host worker currently down).
- [ ] Worker port and data-dir decision (runbook §1.4).

## Deferred / known

- [ ] Full fast-lane baseline debt (706 failures at Phase 0) —
  accepted, deferred; touched suites remain individually gated.
- [ ] `runtime-visibility` MCP spot suite: not found in the tree
  at the hardening gates either; re-locate or drop the name
  before citing it again.
- [ ] Persist claim `type` (T11, dashboard follow-up): the
  dashboard filters on `predicate` because type is validated
  but never persisted; schema-v5 persistence needs its own
  acceptance criteria first.
- [ ] `viewer-app-wiring` 1024 px harness artifact
  (`innerWidth` 1002; legacy-only test, not a dashboard
  defect) — see `glimmer-dashboard-gates.md` §8.
