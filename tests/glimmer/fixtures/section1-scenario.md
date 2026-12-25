# Fixture: v1 Section 1 — First end-to-end scenario

- **Source (read-only):** `C:/Users/AFA/Downloads/Chrome/Glimmer-Project-Memory-Spec.md` (v1.0, owner-attached; NOT modified)
- **Extracted:** 2026-12-25, Phase 0 gate, task 1 (swarm sw_73b57c85, @phase0-baseline)
- **Extraction:** verbatim UTF-8 text between `## 1. First end-to-end scenario` and `## 2. Product contract` (exclusive), plus this provenance header. No wording changed.
- **Status:** fixture only — all names/decisions in the scenario are fixtures per the source. Phase 1/2 acceptance must replay this by asking only (see Glimmer-Scope-v2.md §9, §1).

---

## 1. First end-to-end scenario

Use a disposable repository with a configuration file selecting PostgreSQL and a test that reports the selected driver. All names and decisions in this scenario are fixtures.

1. In Codex, a user accepts PostgreSQL. Establish two separate memories from two sources. The user selected PostgreSQL. The inspected configuration selects PostgreSQL at commit A.
2. In OpenCode, the user says “Switch to SQLite because the tool now runs locally for one person.” Save the new decision, link the rationale and supersede the old decision. Keep the verified implementation fact intact.
3. In Claude Code, ask “Which database are we using and why?” Return “The configuration still selects PostgreSQL at A. SQLite was selected for single-user local use. The migration is outstanding.” Cite the current configuration and the user's decision. Do not claim runtime behavior from configuration alone.
4. Change the file in an experimental worktree. An immediate query there must see the change or report uncertainty. A query in the main worktree must still see PostgreSQL. Merge the change and run the test. Reverify against the target checkout before reporting the new behavior.
5. Ask “Why did we move away from PostgreSQL?” Return the historical decision chain with evidence. Restart the worker and repeat. No ranked list of chunks, generated project notes or cross-project leakage is acceptable.

This scenario tests the difference between a decision, an implementation, an observed result and a historical explanation. Preserve all four.
