/**
 * Glimmer composition root (task 7).
 *
 * `getGlimmerRuntime()` builds the whole Phase 1 pipeline once, lazily:
 * config -> SqliteBrainStore -> LLM/decision endpoints -> BrainLoop fed by a
 * CaptureAccumulator's `onFlush` -> FreshnessService + PollWatcher ->
 * AskService. When `GLIMMER_PROJECT_MEMORY` is off it returns `null` and
 * creates nothing (no directory, no DB file, no watcher).
 *
 * Capture entry points in `worker/http/shared.ts` dynamically import this
 * module only when the flag is on, which binds this runtime's BrainLoop
 * into the process-wide capture accumulator (see `createGlimmerRuntime`:
 * the accumulator's `onFlush` is fixed at construction, so the runtime
 * rebinds it once per process — every capture entry point, including
 * the pre-existing task-4 tests, keeps using the one global
 * accumulator). `setCaptureBrainStore` wires project/checkout enrolment
 * for resolution calls that use the module-level default, without
 * clobbering an enrolment a test or caller installed first.
 *
 * The watcher gains a root (baseline snapshot, one unref'd interval for
 * all roots) on each distinct resolved scope, reconciling freshness for
 * that checkout on first sight — there is no checkout to watch before
 * then. Per-ask freshness (`FreshnessService.checkClaims`) is
 * authoritative; the watcher only reports workspace drift.
 *
 * Tests inject deterministic decision/LLM fakes via `createGlimmerRuntime`
 * options; production callers use the defaults (OpenAI-compatible endpoint
 * at the configured base URL, decisions-primary decision head with a
 * generative fallback, and the OpenAI-compatible embeddings endpoint
 * at the configured LiteLLM base URL).
 * `SqliteBrainStore` is Bun-only (`bun:sqlite`): this module must never be
 * statically imported by the Node-launched MCP server bundle. The MCP
 * `ask_project` tool reaches AskService through the worker's
 * `POST /api/glimmer/ask` endpoint instead.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  type AskRequest, type AskResponse, type DecisionEndpoint,
  type EmbeddingsEndpoint, type GlimmerConfig, type LlmEndpoint, type ProjectResolution,
} from './contracts.js';
import { loadGlimmerConfig } from './config.js';
import { captureAccumulator, type CaptureAccumulator } from './capture/accumulator.js';
import type { FlushBatch } from './capture/types.js';
import { getCaptureBrainStore, resolveProject, setCaptureBrainStore } from './capture/project-resolution.js';
import { BrainLoop } from './brain/index.js';
import { AskService } from './ask/index.js';
import type { ResolvedScope } from './ask/types.js';
import { questionTerms } from './ask/routing.js';
import { FreshnessService } from './freshness/index.js';
import { PollWatcher } from './freshness/watcher.js';
import { SqliteBrainStore } from './store/index.js';
import { EmbeddingBackfill, type EmbeddingBackfillCounters } from './embeddings-backfill.js';
import {
  DecisionsDecisionEndpoint,
  FallbackDecisionEndpoint,
  type FallbackDecisionCounters,
  GenerativeDecisionEndpoint,
  OpenAiCompatibleEmbeddingsEndpoint, OpenAiCompatibleLlmEndpoint,
} from './endpoints/index.js';

export interface GlimmerRuntimeOptions {
  /** Environment to load config from; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Test seam: deterministic decision head instead of the configured one. */
  decision?: DecisionEndpoint;
  /**
   * Alias for `decision` (task 9): a fake decision head that
   * short-circuits the configured composition exactly as
   * `decision` does. `decision` wins when both are supplied.
   */
  fakeDecisionEndpoint?: DecisionEndpoint;
  /**
   * Test seam: primary (decisions) head for the fallback
   * composition when `decision.type === 'decisions'`. Ignored
   * when a `decision` / `fakeDecisionEndpoint` short-circuit is
   * supplied or the type is `'generative-llm'`.
   */
  decisionPrimary?: DecisionEndpoint;
  /**
   * Test seam: fallback (generative) head for the fallback
   * composition when `decision.type === 'decisions'`. Defaults
   * to a `GenerativeDecisionEndpoint` over `llm`. Ignored as
   * above.
   */
  decisionFallback?: DecisionEndpoint;
  /** Test seam: deterministic LLM instead of the configured endpoint. */
  llm?: LlmEndpoint;
  /** Test seam: embeddings endpoint (defaults to the configured LiteLLM endpoint). */
  embeddings?: EmbeddingsEndpoint;
}

export interface GlimmerRuntime {
  config: GlimmerConfig;
  store: SqliteBrainStore;
  llm: LlmEndpoint;
  decision: DecisionEndpoint;
  embeddings: EmbeddingsEndpoint;
  accumulator: CaptureAccumulator;
  /**
   * Outcome counters of the fallback decision composition, or
   * `undefined` when the decision head is not a
   * `FallbackDecisionEndpoint` (generative-only type, or a
   * fake-injected head).
   */
  getDecisionCounters(): FallbackDecisionCounters | undefined;
  brain: BrainLoop;
  freshness: FreshnessService;
  watcher: PollWatcher;
  askService: AskService;
  /** Resolve a cwd server-side to a project/checkout scope. */
  resolveScope(cwd?: string): Promise<ResolvedScope>;
  /** Ask for a checkout (the AskService resolves scope server-side from it). */
  ask(request: AskRequest, cwd?: string): Promise<AskResponse>;
  /** Wait for every brain flush started so far to settle. */
  drain(): Promise<void>;
  /**
   * Flush barrier (F1): flush every currently-buffered capture event
   * now (triggering `BrainLoop.processFlushBatch` via `onFlush`) and
   * await only the flushes started by this call. Events enqueued after
   * the snapshot do not block. Exposed for the direct API path and
   * injected into `AskService` as its flush barrier.
   */
  flushPending(): Promise<void>;
  /**
   * Operator/test entry point for the leased embeddings backfill
   * (committed claims only): enqueue + lease-process jobs for claims
   * missing an embedding for the configured model. Never blocks ask.
   */
  runEmbeddingBackfill(options?: { limit?: number; workerId?: string }): Promise<EmbeddingBackfillCounters>;
  close(): void;
}

let singleton: GlimmerRuntime | null = null;

/** Bounded `rg -l` discovery fallback (Phase 0 §5: no zvec CLI to pin). */
function rgDiscoverFiles(query: string, root: string): string[] {
  const terms = questionTerms(query);
  if (terms.length === 0) throw new Error('rg discovery: no search terms');
  const found = new Set<string>();
  for (const term of terms) {
    const result = spawnSync(
      'rg',
      ['-l', '--no-messages', '--glob', '!node_modules/**', '--glob', '!.git/**', '-e', term, root],
      { encoding: 'utf8', timeout: 5_000, maxBuffer: 256 * 1024, windowsHide: true },
    );
    if (result.error) throw result.error;
    if (typeof result.stdout !== 'string') continue;
    for (const line of result.stdout.split(/\r?\n/)) {
      const absolute = line.trim();
      if (!absolute) continue;
      const rel = path.relative(root, absolute);
      if (rel && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)) {
        found.add(rel.replace(/\\/g, '/'));
      }
      if (found.size >= 5) break;
    }
    if (found.size >= 5) break;
  }
  return [...found].slice(0, 5);
}

export function createGlimmerRuntime(options: GlimmerRuntimeOptions = {}): GlimmerRuntime | null {
  const env = options.env ?? process.env;
  const config = loadGlimmerConfig(env);
  if (!config.enabled) return null;

  mkdirSync(config.dataDir, { recursive: true });
  const store = new SqliteBrainStore(config.sqlitePath);
  // Enrolment for resolution calls using the module-level default. Never
  // clobber an enrolment installed first (e.g. a test stub).
  if (!getCaptureBrainStore()) setCaptureBrainStore(store);

  const llm: LlmEndpoint = options.llm ?? new OpenAiCompatibleLlmEndpoint({
    baseUrl: config.llm.baseUrl,
    model: config.llm.model,
    timeoutMs: config.llm.timeoutMs,
  });
  // Decision composition (Phase 2 Step A, task 9): a fake-injected
  // head (`decision` / `fakeDecisionEndpoint`) short-circuits exactly
  // as before. Otherwise `decision.type === 'decisions'` (the
  // default) wires FallbackDecisionEndpoint(decisions primary,
  // generative fallback over `llm`); `'generative-llm'` keeps the
  // Phase 1 generative-only head.
  const generative: DecisionEndpoint = new GenerativeDecisionEndpoint({
    llm, model: config.llm.model,
  });
  const decision: DecisionEndpoint = options.decision ?? options.fakeDecisionEndpoint
    ?? (config.decision.type === 'decisions'
      ? new FallbackDecisionEndpoint({
        primary: options.decisionPrimary ?? new DecisionsDecisionEndpoint({
          baseUrl: config.decision.baseUrl,
          model: config.decision.model,
          timeoutMs: config.decision.timeoutMs,
          functionThreshold: config.decision.functionThreshold,
        }),
        fallback: options.decisionFallback ?? generative,
      })
      : generative);
  const decisionCounters = decision instanceof FallbackDecisionEndpoint
    ? () => decision.getCounters()
    : undefined;
  const embeddingApiKey = typeof env.GLIMMER_EMBEDDING_API_KEY === 'string'
    && env.GLIMMER_EMBEDDING_API_KEY.trim() ? env.GLIMMER_EMBEDDING_API_KEY.trim() : undefined;
  const embeddings: EmbeddingsEndpoint = options.embeddings ?? new OpenAiCompatibleEmbeddingsEndpoint({
    baseUrl: config.embeddings.baseUrl,
    model: config.embeddings.model,
    timeoutMs: config.embeddings.timeoutMs,
    ...(embeddingApiKey ? { apiKey: embeddingApiKey } : {}),
  });

  const brain = new BrainLoop({
    store, decision, llm, embeddings,
    // Unit 32 (owner override, decision gate #14): verifier OFF by
    // default in production; 'full'/'selective' retained for
    // benchmark/experiments via explicit BrainLoopConfig.
    config: { hardLifetimeMs: config.capture.hardLifetimeMs, verifierMode: 'off' },
  });

  // Leased embeddings backfill for claims committed while embeddings
  // were down. Fire-and-forget at init: a fresh scan only touches
  // already-committed store rows, failures are counters only, and
  // neither startup nor ask ever waits on it.
  const backfill = new EmbeddingBackfill({ store, embeddings, model: config.embeddings.model });
  void backfill
    .runEmbeddingBackfill({ limit: 100, workerId: 'embedding-backfill:startup' })
    .catch(() => { /* counters only; never blocks startup */ });

  const pendingFlushes = new Set<Promise<void>>();
  // The one process-wide accumulator every capture entry point already
  // uses. Its onFlush is set at construction (count-only default), so
  // bind this runtime's BrainLoop here once; a later runtime rebinds it.
  // The global accumulator's config is the #18 default set (30s idle,
  // 15min hard lifetime, 8192 tokens), matching loadGlimmerConfig.
  const accumulator: CaptureAccumulator = captureAccumulator;
  (accumulator as unknown as { onFlush?: (batch: FlushBatch) => void }).onFlush = (batch) => {
    let promise: Promise<void>;
    promise = brain.processFlushBatch(batch)
      .then(() => undefined)
      .catch(() => { /* brain drops are counters; never crash the accumulator */ })
      .finally(() => { pendingFlushes.delete(promise); });
    pendingFlushes.add(promise);
  };

  const freshness = new FreshnessService({ store });
  const watcher = new PollWatcher({ fingerprinter: freshness.getFingerprinter() });
  // Every distinct resolved checkout root gets its own watcher root
  // (one interval drives all of them). The first sight of a root also
  // reconciles freshness for that checkout; later resolutions reuse
  // the existing root without re-baselining it.
  const watchedRoots = new Set<string>();
  let currentCwd: string | undefined;
  let closed = false;

  async function ensureWatcherRoot(resolution: ProjectResolution): Promise<void> {
    if (watchedRoots.has(resolution.root)) return;
    watchedRoots.add(resolution.root);
    try {
      watcher.start(resolution.root, (root, _changedPaths) => {
        // The watcher reports drift; freshness reconcile is the
        // eligibility-flip path. Reconcile only this root's checkout.
        if (root === resolution.root) {
          void freshness.reconcile({
            project_id: resolution.project_id,
            checkout_id: resolution.checkout_id,
            root: resolution.root,
            branch: resolution.branch,
            head: resolution.head,
          }).catch(() => { /* best-effort; ask-time freshness is authoritative */ });
        }
      });
    } catch { /* watcher is best-effort; ask-time freshness is authoritative */ }
    // Reconcile on start, per root (best-effort).
    try {
      await freshness.reconcile({
        project_id: resolution.project_id,
        checkout_id: resolution.checkout_id,
        root: resolution.root,
        branch: resolution.branch,
        head: resolution.head,
      });
    } catch { /* best-effort */ }
    try {
      const deps = await store.listDependencies({ project_id: resolution.project_id, checkout_id: resolution.checkout_id });
      if (deps.length > 0) watcher.setRegisteredPathsForRoot(resolution.root, deps.map((d) => d.path));
    } catch { /* best-effort */ }
  }

  async function resolveScope(cwd?: string): Promise<ResolvedScope> {
    const target = cwd ?? currentCwd ?? process.cwd();
    const resolution = await resolveProject(target, { store });
    if (!resolution) throw new Error('scope_unavailable');
    await ensureWatcherRoot(resolution);
    return {
      project_id: resolution.project_id,
      checkout_id: resolution.checkout_id,
      root: resolution.root,
      branch: resolution.branch,
      head: resolution.head,
      workspaceRevision: resolution.dirty_revision,
    };
  }

  const askService = new AskService({
    store,
    llm,
    decision,
    embeddings,
    embeddingModel: config.embeddings.model,
    freshness,
    // AskService calls resolveScope() with no argument; the cwd is the one
    // the MCP/worker caller supplied to runtime.ask().
    resolveScope: () => resolveScope(),
    // Flush barrier (F1) replacing the bufferedEvents watermark probe:
    // an ask flushes the snapshot and awaits the brain processing it
    // triggers, so mid-session asks see freshly captured claims.
    flushPending: async () => {
      // Snapshot the buffered count, then flush only what is buffered
      // at this moment; flushAll synchronously fires onFlush for each
      // batch, registering its brain promise in pendingFlushes.
      void accumulator.getCounters().bufferedEvents;
      accumulator.flushAll('manual');
      const started = [...pendingFlushes];
      if (started.length > 0) await Promise.allSettled(started);
    },
    discoverFiles: rgDiscoverFiles,
    config: {
      maxRounds: config.ask.maxRounds,
      maxToolCalls: config.ask.maxToolCalls,
      maxGraphHops: config.ask.maxGraphHops,
    },
  });

  const runtime: GlimmerRuntime = {
    config,
    store,
    llm,
    decision,
    embeddings,
    accumulator,
    getDecisionCounters: () => decisionCounters?.(),
    brain,
    freshness,
    watcher,
    askService,
    resolveScope,
    async ask(request: AskRequest, cwd?: string): Promise<AskResponse> {
      if (cwd) currentCwd = cwd;
      return askService.ask(request);
    },
    async drain(): Promise<void> {
      while (pendingFlushes.size > 0) {
        await Promise.allSettled([...pendingFlushes]);
      }
    },
    async flushPending(): Promise<void> {
      // Same snapshot semantics as the AskService barrier above, for
      // direct API callers: flush what is buffered now and await only
      // the brain flushes this call started.
      void accumulator.getCounters().bufferedEvents;
      accumulator.flushAll('manual');
      const started = [...pendingFlushes];
      if (started.length > 0) await Promise.allSettled(started);
    },
    runEmbeddingBackfill(options?: { limit?: number; workerId?: string }): Promise<EmbeddingBackfillCounters> {
      return backfill.runEmbeddingBackfill(options);
    },
    close(): void {
      if (closed) return;
      closed = true;
      try { watcher.stop(); } catch { /* best-effort */ }
      try { store.close(); } catch { /* best-effort */ }
      if (singleton === runtime) {
        singleton = null;
        (accumulator as unknown as { onFlush?: unknown }).onFlush = undefined;
      }
      if (getCaptureBrainStore() === store) setCaptureBrainStore(undefined);
    },
  };
  singleton = runtime;
  return runtime;
}

/** Lazy singleton. Returns `null` (creating nothing) when the flag is off. */
export function getGlimmerRuntime(options: GlimmerRuntimeOptions = {}): GlimmerRuntime | null {
  if (singleton) return singleton;
  return createGlimmerRuntime(options);
}

/** Peek at the singleton without creating one (health probes). */
export function peekGlimmerRuntime(): GlimmerRuntime | null {
  return singleton;
}

/** Replace the singleton (tests installing a fake-endpoint runtime). */
export function setGlimmerRuntime(runtime: GlimmerRuntime | null): void {
  singleton = runtime;
}

/** Test-only teardown: close the singleton, if any, and clear enrolment. */
export function resetGlimmerRuntimeForTests(): void {
  singleton?.close();
  singleton = null;
  setCaptureBrainStore(undefined);
}
