# Decision: Glimmer pre-daily hardening — sequencing, benchmark pins, no shared-service kills (2026-12-25)

Status: accepted. Swarm `sw_1ed6cd0e`, advisor advice #3 (corrected
#4), coordinator decision #5, contract #6. Implementation and
evidence: `docs/specs/glimmer_project_memory/` (implementation-notes
hardening chronology), `docs/glimmer-benchmark-opencode.md` (baseline
+ rerun appendix; snapshot `docs/glimmer-benchmark-baseline.md`),
`docs/glimmer-live-matrix.md`, and `docs/glimmer-hardening-gates.md`.
Units 22–27 were individually approved by the verifier
(#20, #25, #30, #38, #52, #63); final integrated review had not been
requested at the time this record was written.

## Decision

1. **Sequence:** discovery probes inside the benchmark unit first,
   then frozen fixtures + scoring rubric + pre-registered load
   thresholds *before* baseline metrics; defect fixes in dependency
   order (T8 contracts fold-in, then T7; then embeddings leased
   backfill, then synthesis repair-retry); deep live matrix with no
   `src/` edits; findings fixes as a separate reviewed unit; final
   gates and benchmark rerun last. A post-fix-only benchmark run was
   rejected because it would destroy the rerun-vs-baseline comparison
   and invite post-hoc threshold gaming.
2. **Benchmark pins:** per-action minimums (≥15/class, aim 100–120
   events); headline shadow metrics use production call accounting
   (`classifyEvent` only, 1 call/event) with the raw
   `explicit_correction` capture measured separately on a subset;
   failures stay in denominators (accuracy-over-all alongside
   accuracy-over-ok, latency labelled over-ok); paired per-event
   deltas, not headline deltas alone; deterministic exact source-id
   citation scoring (no LLM judging itself); single-author labels
   recorded as an explicit caveat.
3. **Defect semantics:** T7 invalidates a checkout-scoped claim on
   fingerprint change (unchanged-fingerprint rebase is the negative
   control and must *not* invalidate); synthesis retries exactly
   once, only on parse/schema failure, never on unavailable/timeout;
   embeddings backfill covers committed claims only (observer-rule
   distinction — no capture replay), lease/idempotency keyed by
   `(version_id, model)`, dims-aware, typed degradation when the
   endpoint is down.
4. **Live matrix:** no literal kill of the shared `:4000`/`:8104`
   services — restart methods were unproven (LiteLLM via LlamaDeck
   GUI, `:8104` Docker, identified read-only only). Failure injection
   uses dead-port `GLIMMER_*` blackhole configs, killing only
   driver-owned isolated workers, and DB-lock on a temp copy. The
   zvec served-path proof requires a `servedBy: zvec` log line; a
   typed-error branch is a fail for this mission.
5. **Daily enable is not part of this mission.** The runbook
   (`docs/glimmer-daily-enable-runbook.md`) is documentation only,
   not executed; the host was left untouched (plugin/trio bookends,
   ports free, no `GLIMMER` key, host worker down).

## Objections and responses

- **Advisor #3, weak shadow baseline.** The N=28 baseline was
  PROCESS-heavy, excluded failures from accuracy/latency, and the
  decisions side made 2 calls/event versus 1 generative — a
  calls/tokens artifact. *Response:* expanded frozen fixtures,
  production call accounting, failures-in-denominators, and a
  paired rerun (§1–§2 above).
- **Advisor #3/#4, shared-service kills.** Killing the user's
  LiteLLM/Glimmer backends without an identified restart method,
  owner, and board-broadcast window could strand other members and
  the host with no recorded way back. *Response:* real kills were
  removed from the plan; blackhole configs and driver-owned kills
  only, with real kills recorded as a gap.
- **Advisor #3, vacuous zvec pass.** The prior `zvec-live` test
  accepted the typed-error branch as a pass. *Response:* served-path
  proof (`servedBy: zvec found=[...]`) is the pass condition;
  typed-error = FAIL for the matrix row (later fixed in unit 26, D5).

## Consequences

- All six units completed with individual verifier approval; the
  final gates report (72 files, 864 pass / 0 fail) and the benchmark
  rerun (agreement 65→80, decisions accuracy 75→85, INVESTIGATE
  recall 3/27→16/27 under instruction table v2) are the current
  evidence — see `docs/glimmer-hardening-gates.md` §4–§5.
- Carried forward, unfixed (no `src/` scope in the gate): stale
  benchmark §0/§6/§8 renderer narrative (`found=[]` vs raw
  `found=[20]`), `ask-live` 5 s timeout fragility, ask
  correctness/latency regression, brain precision worsening with
  brain-02 supersession still NO, and the F1 claim dropping the
  "why" (gates §7.1–§7.5).
- Work remains uncommitted on `feature/glimmer-project-memory`
  (HEAD `7fe4c55d7` at gate time) for the coordinator to commit to
  OUR fork only — never upstream, no PR, no deploy in this mission.
