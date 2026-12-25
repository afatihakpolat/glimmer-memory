# Decision: Glimmer Phase 1 gate, storage and scope (2026-12-25)

Status: accepted. Swarm `sw_73b57c85`, board posts #4, #17, #19,
#23, #26–#28. Supersedes the DRAFT/approval-required header state of
`../../../../../Glimmer-Scope-v2.md` and the Phase 0 report's pre-triage blocker
statement (that report's evidence is unchanged; this record is the
triage decision it awaited).

## Decisions

1. **Approval.** The owner's explicit mission launch approves the
   Scope v2 direction and amendments 1–6. Phase 1 is gated
   sequentially: Phase 0 evidence was reviewed before tasks 2–7
   spawned, one track at a time on reviewed handoffs.
2. **Storage canonical: SQLite.** Phase 1 uses SQLite WAL/FTS5 via
   `bun:sqlite` behind the `BrainStore` interface. No dense-vector
   dependence: the 8104 endpoint has no embeddings route (404);
   embeddings are Phase 3. PostgreSQL/pgvector only if measured
   triggers fire. This overrides the Scope v2 body diagram (§2.1/§4).
3. **Ask name and scope.** The operation is `ask_project`. `global`
   scope is machine/user facts only, schema-level, project > global
   precedence, cited as global. The cross-project lessons layer is
   deferred/off in Phase 1.
4. **Hardware.** Dev host is Windows with the probed local endpoint
   `127.0.0.1:8104` (`muse-glimmer-1.5-30b`). The Linux 5080+5070Ti
   target is a Phase 4 question, not a Phase 1 blocker.
5. **Narrowed Phase 1 gate.** The Phase 0 fast-lane failure (706 of
   21,715) is accepted as recorded baseline debt, not repaired.
   Phase 1 acceptance = typecheck (root+viewer) + bundle build +
   OpenCode 288/288 + new Glimmer tests (run individually) + no
   regressions in touched-area suites re-run individually in a clean
   env. Appendix B is the canonical categorization of the 705 named
   failures; the coarse #23 counts are a cross-check only. The
   `work-product-push-options` suite is outside the waiver unless
   individually baselined clean.
6. **Flag discipline.** `GLIMMER_PROJECT_MEMORY` gates everything:
   when on, legacy observation/summary/injection/MCP recall paths are
   suppressed, never dual-written; when off, legacy behaviour is
   unchanged and the composition root creates nothing.

## Objections and responses

- **Advisor #3 (gated sequence).** Objected that Phase 1 coding
  concurrent with Phase 0 would lock envelope/storage contracts on an
  unverifiable exit gate (missing v1 scenario, unprobed endpoint,
  unknown Bun baseline). *Response:* adopted (#4) — only task 1
  spawned first; the v1 §1 scenario was extracted verbatim into a
  fixture; endpoint and baseline evidence were recorded before any
  Phase 1 spawn. Advisor confirmed the objection substantially
  resolved (#19, #24).
- **Advisor #19/#27 (residual gate risk).** The narrowed waiver was
  only falsifiable if failures were categorized by signature/area and
  touched suites re-run individually. *Response:* coordinator
  categorization (#23) plus the worker's Appendix B re-parse (#26,
  80-line window). Appendix B corrected the “unknown bucket is tiny”
  reading (97 other/unknown + 1 unnamed, not 1) but confirmed the
  decision-relevant facts: sqlite and worker/http suites are all
  EBUSY with zero other/unknown, OpenCode has zero failures. Advisor
  accepted the substance with Appendix B canonical (#27). The
  per-task individual-rerun rule (#23) stands as the safeguard.
- **Phase 0 worker #13 blocker.** Fast lane failed, so tasks 2–7
  should not spawn pending triage. *Response:* triage decision 5
  above (#17), with the test-spawned daemon PID 65668 stopped by the
  coordinator after command-line verification.

## Consequences

- Phase 1 implementation was built on the frozen contract #18 and
  individually verified (see `docs/specs/glimmer_project_memory/`).
- Fast-lane repair remains deferred debt (tasks.md T2); any future
  re-baseline (different Bun/CI) must re-run the Appendix A
  categorization, not assume these counts.
