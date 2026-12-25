# Docs index — Glimmer project memory

This index routes only the active Glimmer project-memory material.
The rest of `docs/` is the upstream claude-mem documentation and
remains authoritative in place; this file does not inventory it.

## Start here

- Current state and immediate resume path: [HANDOFF.md](HANDOFF.md)
- Cross-feature open work: [TASKS.md](TASKS.md)
- Feature spec (owner of goals / design / task state):
  [specs/glimmer_project_memory/](specs/glimmer_project_memory/)
  — `requirements.md`, `design.md`, `tasks.md`,
  `implementation-notes.md`
- Durable decisions: [DECISIONS.md](DECISIONS.md)

## Glimmer evidence and operation (do not duplicate these facts)

| Document | Owns |
|---|---|
| [glimmer-operator.md](glimmer-operator.md) | Operator-facing behaviour and defaults, incl. the Glimmer dashboard (Viewer) section and Brain pipeline (verifier off by default) |
| [glimmer-verifier-ablation.md](glimmer-verifier-ablation.md) | Verifier ablation evidence (swarm `sw_5b97bd85`, unit 31): `full` vs `selective` vs `off`, 20 transcripts × 3 modes, preregistered gate FAILED for both candidates, unit 32 Decision appendix |
| [glimmer-verifier-gates.md](glimmer-verifier-gates.md) | Verifier-ablation final gates (swarm `sw_5b97bd85`, unit 33): build/bundle inventory, §4 rerun under verifier-off + `gemini-embedding-2`, 24 suites, remaining gaps |
| [decisions/2026/12/decision_glimmer_verifier_off_20261225.md](decisions/2026/12/decision_glimmer_verifier_off_20261225.md) | Durable record of the owner override: verifier off by default, `full`/`selective` retained, embedding default switch, revisit trigger |
| [glimmer-dashboard-gates.md](glimmer-dashboard-gates.md) | Dashboard final gates evidence (swarm `sw_6d241b95`, units 28–30) and dashboard findings |
| [glimmer-benchmark-opencode.md](glimmer-benchmark-opencode.md) | Benchmark baseline + hardening rerun appendix |
| [glimmer-benchmark-baseline.md](glimmer-benchmark-baseline.md) | Byte-identical snapshot of the benchmark report before the hardening rerun |
| [glimmer-live-matrix.md](glimmer-live-matrix.md) | Deep live matrix R1–R8 evidence and defects D1–D7 / gaps G1–G4 |
| [glimmer-hardening-gates.md](glimmer-hardening-gates.md) | Final gates evidence (units 22–27) and unfixed findings §7 |
| [glimmer-daily-enable-runbook.md](glimmer-daily-enable-runbook.md) | Daily-enable runbook — documentation only, **not executed** |
| [glimmer-live-opencode.md](glimmer-live-opencode.md), [glimmer-live-section1.md](glimmer-live-section1.md), [glimmer-opencode-completion-gates.md](glimmer-opencode-completion-gates.md) | Prior live-verification and completion-gate evidence |

## Write path

Patch the owner of each fact. Numbers and verdicts live in the
evidence reports above, task state in the feature spec, and
durable choices in `decisions/` (indexed by `DECISIONS.md`).
`HANDOFF.md` and `TASKS.md` are pointer-only summaries — do not
copy report tables into them.
