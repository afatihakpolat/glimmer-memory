# Decision: BrainLoop verifier off by default, `gemini-embedding-2` default (2026-12-25)

Status: accepted (owner override of the preregistered gate).
Swarm `sw_5b97bd85`, advisor advice #3 and #16, coordinator
pre-registration decision #4, contract #5, decision gate #14.
Implementation and evidence: ablation report
`docs/glimmer-verifier-ablation.md` (unit 31, approved #13),
unit 32 implementation (approved #19), final gates
`docs/glimmer-verifier-gates.md` (unit 33, approved #23).
Operator behaviour: `docs/glimmer-operator.md` (Brain pipeline
and Embeddings sections). Units 31–33 were individually
approved by the verifier (#13, #19, #23); final integrated
review had not been requested at the time this record was
written. Nothing was deployed, pushed, or committed by this
swarm — the work is uncommitted on
`feature/glimmer-project-memory` on top of HEAD `5e13d2349`.

## Decision

1. **Verifier off by default.** `BrainLoopConfig.verifierMode`
   defaults to `'off'` (`src/services/glimmer/brain/loop.ts`,
   `config.verifierMode ?? 'off'`), and the production
   composition in `src/services/glimmer/index.ts` pins
   `verifierMode: 'off'` explicitly. **Both sources must change
   together** — the pin is the production authority; the
   default covers direct `BrainLoop` constructions such as
   benchmarks. In `off` mode every writer claim synthesizes
   `{verdict: "supported", reason: "verifier skipped"}` and
   goes through the unchanged deterministic `admit()` guards
   (failure-event drop, ask-signature, instruction-claim and
   scope rules, quoted-assistant tentative cap, user-correction
   override). No verifier LLM call is made.
2. **`full` and `selective` are retained, not adopted.**
   `VerifierMode` (`'full' | 'off' | 'selective'`) is defined
   once in `src/services/glimmer/brain/types.ts`. `full` is
   one verifier call over the whole batch (whole-batch drop on
   verifier failure, unchanged). `selective` partitions per
   claim: `isVerifierSkippable` claims (all evidence actors in
   `{user, tool}`, no explicit-correction evidence, no
   `relation_hint` / `supersedes_claim_id`, no quoted-assistant
   text, type not `proposal`/`question`) synthesize a verdict;
   the remainder get one verifier call over the subset claims
   and only their evidence, indices remapped, with failure
   dropping only the subset. Retained for benchmark
   reproducibility and future re-enablement via explicit
   config only.
3. **Embedding default switched in the same unit.**
   `GLIMMER_DEFAULT_EMBEDDING_MODEL` is now
   `gemini-embedding-2` (3072 dims, probed live at `:4000`
   before the run) instead of `text-embedding-v4` (4096).
   Stored vectors are model-filtered, so old `text-embedding-v4`
   rows remain unqueried under the new default; the startup
   leased backfill fills new-model rows for committed claims,
   fire-and-forget at a limit of 100 per run. Drain by calling
   `runEmbeddingBackfill` repeatedly; no drain count was
   measured in this mission.
4. **Revisit trigger.** Revisit this decision if a manual
   store audit finds assistant-sourced `solid` claims being
   committed in production — production outcome logging is
   counts-only and will not surface that on its own.

## Objections and responses

- **Preregistered gate failed for both candidates (advisor
  #16.1; coordinator gate #14).** The gate recorded before any
  live run required zero-tolerance high-trust pollution
  equality, supersession correct on every pair in both modes,
  precision within one non-solid claim, and verifier tokens
  −30% or paired p50 latency −15%. In the 20-transcript ×
  3-mode run, `selective` and `off` both **FAILED** (high-trust
  pollution 15 vs 13; solid-only 10 vs 8; `full` itself
  superseded 0/2 pairs). The owner overrode the failed gate
  and accepted the cost: **+2 high-trust pollution claims per
  20 transcripts**. The precision comparison in gate #14
  (41.4% vs 42.3%) uses different denominators (12/29 vs
  11/26 — `off` committed more and matched one more). This
  record states the fail, not a pass.
- **Supersession mechanism not established (advisor #16.1).**
  `off` 2/2 vs `full` 0/2 held in the worker run and the
  verifier's independent rerun (#13), but the `full`-mode
  failure mechanism differed between runs (SQLite committed
  without the superseded row vs `verifier_invalid`, 0
  committed). With n=2 pairs the direction is consistent, the
  mechanism is not established, and the unit 33 single §4
  rerun under `off` also scored brain-02 NO — supersession is
  nondeterministic in both modes. Do not read 2/2 as a
  production guarantee. For balance, `full` also committed
  assistant suggestions at `solid` (brain-03, abl-04, all
  modes); `off`'s incremental harm in this sample is
  concentrated in abl-09-type mixed-actor batches.
- **Dual source for `off` (advisor #16.2a).** Flipping the
  `BrainLoopConfig` default *and* pinning the composition
  invites silent drift. *Response:* both are set, the pin is
  declared the production authority, and this record plus the
  unit 32 Decision appendix state that both must change
  together. No wiring test asserting the composed mode was
  added; that remains an open hardening item (see
  Consequences).
- **Test constructions assumed default-`full` (advisor
  #16.2b).** Verdict-dependent tests in `brain-loop` and
  `findings-fixes` were pinned to explicit
  `verifierMode: 'full'` and new no-config default-`off`
  tests assert zero verifier calls (assistant suggestion
  commits `solid`, contradicted script ignored, correction
  still supersedes, quoted-assistant caps tentative, failure
  guard drops). The verifier re-checked the counts and found
  one extra harmless `full` pin (12, not 11, in
  `brain-loop`).
- **Embedding switch bundled into the verifier unit
  (advisor #16.2c).** It confounds unit 33: §4 deltas,
  `embedding_unavailable` counters and ask retrieval move for
  two reasons at once. *Response:* accepted as bundled for
  this mission; the gates report labels ask/§5 numbers
  non-comparable to the v4 baseline, argues by code path
  that claim outcomes are embedding-independent (FTS related
  retrieval; embeddings only via post-commit
  `embedAfterCommit`), and records that the requested
  isolation spot-run was not performed. The probe (2 texts)
  did not cover backfill drain; the limit-100/run startup
  backfill is recorded above and still unmeasured.
- **Subset-prompting confound (advisor #3, counterargument).**
  `selective` measures partition + subset prompt, not pure
  verifier removal: sibling claims disappear from the verifier
  prompt, so a contradiction between a skippable and a
  verified claim in one batch can commit both sides (probed
  by abl-09). Recorded as a confound in the ablation report;
  it does not affect the `off` default, which makes no
  verifier call at all.
- **No-verifier admission semantics.** Synthesizing
  `supported` (rather than `insufficient`) was preregistered
  before live runs; any other mapping would have tested a
  different policy. Deterministic guards still apply in `off`
  mode — it does not commit everything.

## Consequences

- Units 31–33 completed with individual verifier approval:
  ablation #10 → #13 (verifier-mode 16, brain-loop 12,
  findings-fixes 31, fallback 2, section1-e2e 2,
  benchmark-metrics 13, typecheck exit 0; independent
  3-transcript × 3-mode rerun reproduced the gate outcome),
  implementation #17 → #19 (14 suites individually green,
  incl. verifier-mode 21 tests and `embeddings-live`
  3072 dims), gates #21 →
  #23 (typecheck + build exit 0, 24 suites 206 pass / 0 fail,
  live suites actually run, host bookends unchanged, kept
  bundles `worker-service.cjs` + `transcript-watcher.cjs`,
  `mcp-server.cjs` byte-identical).
- The ablation headline numbers were collected on
  `text-embedding-v4`; the unit 33 §4 rerun under the new
  defaults scored 5/13 precision, 5/9 recall, pollution 8,
  brain-02 NO — identical counts to pre-rerun HEAD §4, with
  the brain-02 difference from the ablation `off` subset
  attributed to writer nondeterminism, not embeddings.
- Carried forward, not fixed by this mission: the
  `runner-brain.ts` made-up-checkout harness defect (fixed
  only in the ablation runner — `runner-brain-ablation.ts`
  uses a registered `checkout_id`); embedding backfill drain
  unmeasured; no wiring test for the composed `off` pin;
  viewer typecheck not run in unit 33 (viewer untouched);
  brain-02 supersession nondeterministic under both modes;
  `selective` retained but not adopted.
- Work is uncommitted on `feature/glimmer-project-memory`
  (HEAD `5e13d2349` at gate time) for the coordinator to
  commit to OUR fork only — never upstream, no PR, no host
  deploy/re-sync in this mission.
