# Glimmer operator guide (Phase 1 + Phase 2 Step A)

Glimmer is the ask-only project-memory slice built on top of claude-mem.
It is **off by default**. When it is on, user prompts and tool results are
captured into a bounded in-memory accumulator, flushed through a local
brain loop into a separate SQLite claim store, and answered only through
the `ask_project` MCP tool. No memory is injected into a session start,
and the legacy `search` / `timeline` / `get_observations` recall tools are
not advertised.

This guide is for running the Phase 1 build with the Phase 2 Step A
decision endpoint (see [Decision endpoint](#decision-endpoint)). It is
not a description of the legacy claude-mem behaviour, which is unchanged
when the flag is off.

## Enabling Glimmer

Set the flag in the environment of the worker (and of the MCP server
process, so its tool list switches to ask-only):

```sh
GLIMMER_PROJECT_MEMORY=1
```

Accepted values are `1` or `true` (case-insensitive). Any other value,
or an unset variable, means legacy mode: the composition root returns
`null`, no Glimmer database is created, and every legacy path runs
unchanged.

## LLM endpoint

The brain (decision and writer, plus the verifier only when a caller
explicitly enables it — see [Brain pipeline](#brain-pipeline)) and ask
synthesis run against a local OpenAI-compatible endpoint. Defaults:

| Setting | Default |
|---|---|
| Base URL | `http://127.0.0.1:8104/v1` (`GLIMMER_LLM_BASE_URL`) |
| Model | `muse-glimmer-1.5-30b` (`GLIMMER_LLM_MODEL`) |
| Timeout | 60 s |

There is no external fallback. If the endpoint is down or returns an
empty response, inference is dropped (counted, never retried against a
cloud provider). Brain-loop drops are counted, and `ask_project`
degrades to a deterministic template answer with status `partial`
(`synthesis_fallback`) or `unknown` when there is no eligible
evidence — it does not invent facts. The typed `unavailable` status
is reserved for scope resolution failure, and for flag-off /
worker-down at the HTTP/MCP boundary. The 8104 endpoint does
not support embeddings (`/v1/embeddings` returns 404), so retrieval
also uses the separate embeddings endpoint below.

## Embeddings endpoint

Dense retrieval uses an OpenAI-compatible `/v1/embeddings` endpoint
via the local LiteLLM proxy. The brain loop embeds each committed
claim statement (best-effort; a failure counts `embedding_unavailable`
and never fails the commit), and `ask_project` fuses dense
scope-filtered vector hits with FTS5 / exact-match / graph candidates
before the usual freshness and eligibility checks. Vectors are stored
int8-quantized in the brain store, filtered by model and by visible
scope; superseded claims are excluded unless the ask is a history
ask. If the embeddings endpoint is unavailable, asks degrade to
FTS-only retrieval with an `embedding_unavailable` limitation and an
unchanged status.

| Setting | Default |
|---|---|
| Base URL | `http://127.0.0.1:4000/v1` (`GLIMMER_EMBEDDING_BASE_URL`) |
| Model | `gemini-embedding-2` (`GLIMMER_EMBEDDING_MODEL`) |
| Timeout | 10 s (`GLIMMER_EMBEDDING_TIMEOUT_MS`) |
| API key | none by default (`GLIMMER_EMBEDDING_API_KEY` if the proxy requires one) |

The default model probed live on 2026-12-25 returns 3072-dimensional
vectors (the previous default, `text-embedding-v4`, returned 4096;
`gemini-embedding-001` also returns 3072). Because the endpoint is a
local LiteLLM proxy, a cloud embedding model can be selected through
the proxy by changing `GLIMMER_EMBEDDING_MODEL` (and the proxy's own
routing) without code changes — stored vectors are filtered by model,
so vectors from a different model are never searched. Switching the
default therefore leaves existing `text-embedding-v4` rows in the
store, unqueried under the new default; at startup the leased
backfill fills `gemini-embedding-2` rows for already-committed claims
missing one (fire-and-forget, counters only, never blocking ask or
startup; limit 100 per startup run — drain by calling
`runEmbeddingBackfill` repeatedly until no new-model rows are
missing; no drain count was measured in unit 33). An invalid `GLIMMER_EMBEDDING_TIMEOUT_MS` fails fast at
config load with a content-free error code.

## Decision endpoint

By default, event classification, relation classification, and
question routing use the System-1 decisions endpoint first, with
the generative head over the LLM endpoint above as a typed-only
fallback (Phase 2 Step A):

| Setting | Default |
|---|---|
| Base URL | `http://127.0.0.1:4000/v1` (`GLIMMER_DECISION_BASE_URL`) |
| Model | `gemini-decision-2` (`GLIMMER_DECISION_MODEL`) |
| Type | `decisions` (`GLIMMER_DECISION_TYPE`) |
| Function threshold | `0.5` (`GLIMMER_DECISION_FUNCTION_THRESHOLD`) |
| Timeout | 3 s (`GLIMMER_DECISION_TIMEOUT_MS`) |

The decisions client posts only to `{baseUrl}/decisions`; it never
calls the chat-completions path. An info function is emitted when
its predicate probability is at or above the function threshold.

### Fallback semantics

When `GLIMMER_DECISION_TYPE=decisions` (the default), the runtime
wires a `FallbackDecisionEndpoint` with the decisions endpoint as
primary and the generative decision head as fallback. The fallback
is used **only** on typed decision failures — `DecisionError` and
its subclasses (`InvalidDecisionError`, `DecisionNotConfiguredError`),
including timeout, unavailable, and `http_<status>` codes. An
untyped or non-decision throw from the primary propagates without
calling the fallback. If the fallback also fails, its error
propagates. Outcome counters (codes only, never event content) are
exposed on the runtime as `getDecisionCounters()`:

```ts
{
  primary_ok: number,
  primary_typed_fail_by_code: Record<string, number>, // e.g. { timeout: 2 }
  fallback_ok: number,
  fallback_fail: number,
}
```

`getDecisionCounters()` returns `undefined` when the decision head
is not the fallback composition (generative-only type or a
fake-injected head).

To restore the Phase 1 generative-only decision head, opt out:

```sh
GLIMMER_DECISION_TYPE=generative
```

(`generative` maps to the `generative-llm` type; no decisions
endpoint is contacted.) Invalid decision environment values — an
unknown type, a non-positive/NaN timeout, or a threshold outside
`0..1` — fail fast at config load with a content-free error code
rather than silently falling back.

### Rollback

`GLIMMER_DECISION_TYPE=generative` is the decision-endpoint
rollback: it restores generative-only decisions without touching
stored Glimmer data. The full Glimmer rollback below (flag-off plus
removing the Glimmer database) is unchanged and still removes the
decision service from the path entirely.

## Brain pipeline

On each capture flush, the `BrainLoop` classifies each event with the
decision endpoint (explicit user corrections always process), asks the
writer LLM for atomic claims, and then admits them. **The verifier
step is off by default** (`verifierMode: 'off'`, pinned explicitly in
the production composition): every writer claim synthesizes a
`supported` verdict and goes through the same deterministic admission
guards as before — failure-event, ask-signature, instruction-claim and
scope rules, the quoted-assistant tentative cap, and the correction
override — but no verifier LLM call is made. `BrainLoopConfig`
still accepts `verifierMode: 'full'` (one verifier call over the whole
batch) or `'selective'` (verify only claims that are not
deterministically skippable from user/tool evidence) for benchmark
and experiment runs; the production composition does not use them.

Why off: the unit 31 ablation over 20 transcripts × 3 modes
(`docs/glimmer-verifier-ablation.md`) found `off` and `full` within
one claim on precision (41.4% vs 42.3%) with better recall for `off`
(66.7% vs 61.1%), supersession correct in `off` on both correction
pairs (2/2 vs 0/2 for `full` — the verifier actively broke correction
batches), and a paired latency median 3,301 ms lower. The accepted
cost, recorded as an owner override of the preregistered gate, is
more high-trust pollution (15 vs 13 claims across 20 transcripts):
assistant-sourced suggestions can commit at `solid` trust unless a
deterministic guard stops them. Re-enable a mode only by changing
the composition pin (or a test/benchmark `BrainLoopConfig`), not by
reintroducing a verifier call in the default path.

## Data directory

Glimmer state lives in its **own** SQLite file, separate from the legacy
`~/.claude-mem/claude-mem.db`:

- `GLIMMER_DATA_DIR` if set,
- otherwise `CLAUDE_MEM_DATA_DIR/glimmer` if set,
- otherwise `~/.claude-mem/glimmer`.

The database file is `glimmer.db` inside that directory. It is created
lazily on first use, only when the flag is on. Capture inputs stay in
RAM only; only decided claims, evidence anchors (locator + digest, never
raw transcripts or credentials) and eligibility rows are persisted.

## Verifying that ask works

1. Start the worker and an MCP client with `GLIMMER_PROJECT_MEMORY=1`.
2. In the MCP client, `tools/list` should contain exactly one tool:
   `ask_project`. Legacy recall tools must be absent.
3. Ask, for example: "Which database are we using and why?"
   A healthy answer distinguishes the **selected** (decided) state from
   the **configured** (live file) state and cites both. If the config
   still selects the old database after a decision changed, the answer
   says the migration is outstanding rather than claiming the new
   database is live.
4. `POST /api/glimmer/ask` with `{"question": "...", "cwd": "<repo>"}`
   on the worker port is the same operation over HTTP (this is what the
   MCP tool calls). With the flag off it returns `503` with a typed
   `unavailable` body.

## Glimmer dashboard (Viewer)

With the flag on and the worker restarted, the Viewer switches to a
Glimmer section instead of the legacy Memory pages. Open the Viewer on
the worker port (the `CLAUDE_MEM_WORKER_PORT` value in
`~/.claude-mem/settings.json`, commonly `37777`):

```text
http://127.0.0.1:37777/viewer#/glimmer/overview
```

The Viewer probes `GET /api/health` first:
`capabilities.glimmerProjectMemory` is `true` only while the flag was
on at worker start. Until that probe answers it shows a neutral
loading state and mounts neither the Glimmer nor the legacy pages;
with the flag off it renders the legacy Viewer unchanged.

Pages (hash routes under `#/glimmer/`):

| Page | What it shows |
|---|---|
| Overview (`#/glimmer/overview`) | Claim totals by scope, trust and lifecycle, embedding coverage, stale (ineligible) count, decision counters, and the 10 most recent claims. |
| Claims (`#/glimmer/claims`) | Filterable claim list (scope, project, trust, lifecycle, predicate-contains, search text) with a detail drawer showing versions, evidence locators and digests, relations, dependencies and eligibility. |
| Ask (`#/glimmer/ask`) | Ask a question against a registered checkout chosen from the Scopes registry (required). The browser sends only `checkout_id`; the server resolves the checkout root from its own registry, never from a browser-supplied path. |
| Scopes (`#/glimmer/scopes`) | Claim counts per scope kind and the registered projects/checkouts (root, branch, head, dirty revision). |

### Operator view, not ask visibility

The dashboard is a **local operator view**: list, stats and detail
queries match exactly on the stored scope (`scopeKind` / `projectId` /
`scopeKey`), trust, lifecycle, predicate and search text across all
scopes, including global claims. This is deliberately different from
ask visibility, which is fail-closed per resolved checkout
(`visibleScopes`). A claim visible on the dashboard is not necessarily
visible to an `ask_project` call from another checkout. The dashboard
routes are loopback/viewer-origin guarded and are only for the
single-user local worker; do not expose the worker port remotely
expecting ask-style scope isolation. The dashboard exposes claim
statements, evidence locators and digests only — never raw
transcripts.

### Counters

- `GET /api/glimmer/stats` returns claim counts by scope/trust/
  lifecycle, the project/checkout registry, embedding coverage and
  stale count, and the decision counters (or `null` when the decision
  head is not the fallback composition).
- `GET /api/health` carries `capabilities.glimmerProjectMemory` and,
  once the Glimmer runtime has been created, a `glimmer.decision`
  counters section. The capability bit itself never creates the
  Glimmer database or data directory.
- With the flag off, the dashboard routes return `503`
  `{"error": "glimmer_disabled"}` and nothing is created.

### Dashboard rollback

Unsetting `GLIMMER_PROJECT_MEMORY` and restarting the worker hides
the Glimmer section entirely: the Viewer returns to the legacy pages
and the dashboard routes return `503`. Legacy data, settings and
tools are unchanged. Removing the Glimmer database itself is the
full rollback in the next section.

## Rollback

Rollback is flag-off plus removal of the separate Glimmer database:

```sh
# 1. Unset the flag everywhere it was set.
unset GLIMMER_PROJECT_MEMORY

# 2. Restart the worker and MCP servers. Legacy tools return immediately;
#    no Glimmer database is opened while the flag is off.

# 3. Only if you want to discard Glimmer memory entirely:
rm -rf "$GLIMMER_DATA_DIR"          # or ~/.claude-mem/glimmer
```

Removing the Glimmer directory does **not** touch the legacy
`claude-mem.db`, settings, or transcripts. Do not delete the legacy
data directory expecting a Glimmer rollback — they are different files.

## Known limitations

- **Generative fallback viability is limited by 8104 reliability.**
  In the Phase 2 Step A shadow run the generative head failed
  24/28 calls with typed `null_content` (see
  `glimmer-shadow-phase2a.md`); when both decision heads fail the
  error propagates and the brain-loop deterministic correction
  override is the remaining safety path.

- **Embeddings require the LiteLLM proxy.** Dense retrieval degrades
  to FTS-only with an `embedding_unavailable` limitation when the
  embeddings endpoint is down; claims committed while it is down are
  not backfilled automatically.
- **No zvec-grep CLI.** The zvec-grep daemon/MCP is present on the dev
  host but has no pinnable CLI. Live-file discovery during an ask uses
  a bounded `rg` fallback, which reports `reduced_coverage` when `rg`
  is unavailable.
- **Dependency registry is in-memory.** The frozen `BrainStore`
  interface has no dependency-write method, so claim-to-file
  dependencies are kept in process memory and only eligibility
  outcomes are persisted. After a worker restart, freshness checks
  re-derive from live files on ask, but pre-restart dependency
  registrations are gone.
- **Branch scope normalises to project.** Envelope events carry no
  branch, so claims recorded from branch/worktree work land in project
  scope. Worktree isolation in Phase 1 comes from the resolved
  checkout root used for live-file reads, not from branch-scoped
  claims.
- **MCP asks go through the worker.** The MCP server runs under Node
  and cannot load the Bun-only SQLite store, so `ask_project` proxies
  to `POST /api/glimmer/ask`. If the worker is not running, the tool
  returns a content-free `unavailable` result.
- **Fast-lane baseline debt.** The pre-existing fast test lane had
  706 failures at the Phase 0 baseline (see
  `glimmer-phase0-report.md` §1.3 and Appendix A). Those are
  pre-existing, unattributed environment/lane failures, not Glimmer
  regressions; the Glimmer suites, OpenCode adapter lane (288 tests),
  and the individually baselined sqlite/worker/mcp suites are the
  Phase 1 gate evidence.
