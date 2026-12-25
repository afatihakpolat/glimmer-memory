# Handoff — current truth (2026-12-25)

Pointer-only summary. Evidence lives in the linked reports; do not
treat this file as a second copy of their numbers.

## State

- Branch `feature/glimmer-project-memory`, HEAD `5e13d2349`
  (dashboard decision, spec sync and gates evidence).
  **The verifier-ablation work (`sw_5b97bd85`) is uncommitted
  on top of it** (verified at the verifier gates). Nothing has
  been pushed, deployed, or enabled for daily use.
- Host end-state, unchanged pre/post verifier gates: host
  plugin `1EEB165C…` and legacy DB trio hashes identical,
  ports 37777/37877/8105/8106 free, no fork worker running,
  no `GLIMMER_PROJECT_MEMORY` key in host settings
  (`glimmer-verifier-gates.md` §4).
- Verifier ablation swarm `sw_5b97bd85` (units 31–33):
  **done, individually approved** (#13, #19, #23). Ablation
  (20 transcripts × 3 modes) showed the preregistered gate
  FAILED for both `selective` and `off`; the owner overrode
  it — verifier **off by default**, `full`/`selective`
  retained, embedding default `gemini-embedding-2`
  (`glimmer-verifier-ablation.md`, `glimmer-verifier-gates.md`,
  decision record in `DECISIONS.md`). Final gates: 24 suites,
  206 pass / 0 fail, typecheck + build exit 0. Final
  integrated review has **not** been requested/completed.
- Pre-daily hardening (`sw_1ed6cd0e`, units 22–27) and
  Glimmer dashboard (`sw_6d241b95`, units 28–30) are also
  done, individually approved — see `TASKS.md` for pointers.
- Daily-enable runbook (`glimmer-daily-enable-runbook.md`)
  was written, **not executed**. Enabling daily use requires
  owner acceptance of runbook §7 and gates §7, plus starting
  the fork worker — it is not a flag flip alone.

## Immediate resume path

1. Coordinator requests final integrated review (Phase 1 +
   Phase 2 Step A + continuation + hardening + dashboard +
   verifier ablation).
2. Coordinator decides the fork-only commit of the
   uncommitted verifier-ablation tree (OUR fork only; never
   upstream, no PR).
3. Owner accepts or rejects the runbook §7 limitations and
   the gates §7 findings before any daily-enable execution;
   the §7 code findings need separate reviewed fix units —
   the docs passes did not touch `src/`.
4. Carried verifier findings need their own units:
   `runner-brain.ts` checkout harness defect, embedding
   backfill drain count, composed-mode wiring test
   (`specs/glimmer_project_memory/tasks.md`).

## Owners

- Feature task state: `specs/glimmer_project_memory/tasks.md`
- Chronology: `specs/glimmer_project_memory/implementation-notes.md`
- Decisions: `DECISIONS.md` (latest:
  `decisions/2026/12/decision_glimmer_verifier_off_20261225.md`)
- Open work across features: `TASKS.md`
