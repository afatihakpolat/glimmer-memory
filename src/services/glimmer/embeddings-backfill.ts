/**
 * Leased embeddings backfill (defect fix B).
 *
 * Committed-claims-only, per `docs/architecture/observer-lifecycle.md`:
 * this service reads ONLY claim versions that have already been
 * committed to the brain store (`listVersionsMissingEmbedding` =
 * current, active versions) and embeds their stored statements. It
 * never replays capture events, never persists raw event / inference
 * inputs, and never re-runs decision/writer inference. Claims
 * committed while the embeddings endpoint was down (BrainLoop's
 * post-commit embed only bumps `embedding_unavailable`) are found
 * again here, on the committed statement alone.
 *
 * Mechanism (V4 `index_jobs`, see store/schema.ts):
 * - Scan -> idempotent enqueue: one `embedding` job per
 *   `(version_id, model)`, keyed `embedding:<version_id>:<model>`
 *   (UNIQUE `job_key`); re-enqueue returns the existing job.
 * - Lease one job at a time via `claimNextEmbeddingJob`
 *   (BEGIN IMMEDIATE, `running` + `leased_by` + `lease_expires_at`
 *   = now + 120 s, `attempts + 1`). Jobs leased by another worker
 *   until expiry are skipped; expired leases are reclaimable.
 * - Success -> `upsertEmbedding` (dims from the response) and the
 *   job is marked `completed` with its lease cleared.
 * - Typed endpoint failure (e.g. `EmbeddingsUnavailableError`) ->
 *   `unavailable` counter and the lease is released back to
 *   `pending`; after `maxAttempts` (3) failures the job is `dead`.
 * - Dimension mismatch against dims already stored for the model
 *   is a typed `dims_mismatch` failure on the same budget (never
 *   stored, never silently re-dimensioned).
 *
 * A single run attempts each job at most once (jobs already
 * attempted in this run are excluded from further claims), so an
 * endpoint outage leaves jobs `pending` — not `dead` — until a
 * later run, and the retry budget is consumed across runs.
 * Counters are returned, never thrown: startup / operator callers
 * degrade typedly and asks are never blocked by this service.
 */
import type { ClaimVersion, EmbeddingsEndpoint, UpsertEmbeddingInput } from './contracts.js';
import {
  EMBEDDING_JOB_MAX_ATTEMPTS,
  EMBEDDING_LEASE_MS,
  type IndexJobRecord,
  type MissingEmbeddingVersion,
} from './store/sqlite-brain-store.js';

export interface EmbeddingBackfillCounters {
  filled: number;
  /** Jobs released back to `pending` after a failed attempt. */
  retried: number;
  /** Jobs whose attempt budget was exhausted in this run. */
  dead: number;
  /** Attempts whose embed call failed (typed endpoint failure). */
  unavailable: number;
  /** Attempts whose vector dims mismatched dims stored for the model. */
  dims_mismatch: number;
}

export interface EmbeddingBackfillStore {
  listVersionsMissingEmbedding(model: string, limit: number): Promise<MissingEmbeddingVersion[]>;
  getEmbeddingDimsForModel(model: string): Promise<number[]>;
  enqueueEmbeddingJob(input: { version_id: string; model: string }): Promise<IndexJobRecord>;
  claimNextEmbeddingJob(
    workerId: string,
    options?: { leaseMs?: number; maxAttempts?: number; excludeJobIds?: readonly string[] },
  ): Promise<IndexJobRecord | null>;
  completeEmbeddingJob(jobId: string, workerId: string): Promise<boolean>;
  failEmbeddingJob(jobId: string, workerId: string, maxAttempts?: number): Promise<'pending' | 'dead' | null>;
  upsertEmbedding(input: UpsertEmbeddingInput): Promise<void>;
  getClaimVersion(id: string): Promise<ClaimVersion | null>;
}

export interface EmbeddingBackfillDeps {
  store: EmbeddingBackfillStore;
  embeddings: EmbeddingsEndpoint;
  /** Configured embedding model; jobs and scans are keyed on it. */
  model: string;
  maxAttempts?: number;
  leaseMs?: number;
}

export interface RunEmbeddingBackfillOptions {
  /** Max distinct jobs attempted (and missing versions scanned) this run. */
  limit?: number;
  workerId?: string;
}

export const DEFAULT_EMBEDDING_BACKFILL_LIMIT = 100;

function emptyCounters(): EmbeddingBackfillCounters {
  return { filled: 0, retried: 0, dead: 0, unavailable: 0, dims_mismatch: 0 };
}

export class EmbeddingBackfill {
  private readonly store: EmbeddingBackfillStore;
  private readonly embeddings: EmbeddingsEndpoint;
  private readonly model: string;
  private readonly maxAttempts: number;
  private readonly leaseMs: number;

  constructor(deps: EmbeddingBackfillDeps) {
    if (!deps?.model?.trim()) throw new Error('embedding backfill requires a model');
    this.store = deps.store;
    this.embeddings = deps.embeddings;
    this.model = deps.model;
    this.maxAttempts = deps.maxAttempts ?? EMBEDDING_JOB_MAX_ATTEMPTS;
    this.leaseMs = deps.leaseMs ?? EMBEDDING_LEASE_MS;
  }

  async runEmbeddingBackfill(options: RunEmbeddingBackfillOptions = {}): Promise<EmbeddingBackfillCounters> {
    const counters = emptyCounters();
    const limit = options.limit ?? DEFAULT_EMBEDDING_BACKFILL_LIMIT;
    const workerId = options.workerId?.trim() ? options.workerId.trim() : 'embedding-backfill';
    if (!Number.isInteger(limit) || limit < 1) return counters;

    // 1. Enqueue idempotently: committed, current, active versions
    //    missing an embedding for the configured model.
    try {
      const missing = await this.store.listVersionsMissingEmbedding(this.model, limit);
      for (const version of missing) {
        try {
          await this.store.enqueueEmbeddingJob({ version_id: version.version_id, model: this.model });
        } catch {
          // One bad version must not abort the scan; its job (if any)
          // is not claimable this run and is retried on the next scan.
        }
      }
    } catch {
      // Scan failure: fall through to claim any already-enqueued jobs.
    }

    // 2. Lease and process one job at a time, each at most once per run.
    const attempted = new Set<string>();
    while (attempted.size < limit) {
      let job: IndexJobRecord | null;
      try {
        job = await this.store.claimNextEmbeddingJob(workerId, {
          leaseMs: this.leaseMs,
          maxAttempts: this.maxAttempts,
          excludeJobIds: [...attempted],
        });
      } catch {
        break;
      }
      if (!job) break;
      attempted.add(job.job_id);
      await this.processJob(job, workerId, counters);
    }
    return counters;
  }

  private async processJob(job: IndexJobRecord, workerId: string, counters: EmbeddingBackfillCounters): Promise<void> {
    const recordFailure = async (): Promise<void> => {
      try {
        const next = await this.store.failEmbeddingJob(job.job_id, workerId, this.maxAttempts);
        if (next === 'dead') counters.dead += 1;
        else if (next === 'pending') counters.retried += 1;
      } catch {
        // Lease state is best-effort on failure handling; the job
        // remains leased until expiry and is reclaimable then.
      }
    };

    let version: ClaimVersion | null;
    try {
      if (!job.version_id) return recordFailure();
      version = await this.store.getClaimVersion(job.version_id);
    } catch {
      return recordFailure();
    }
    if (!version || !version.statement) return recordFailure();

    let result: Awaited<ReturnType<EmbeddingsEndpoint['embed']>>;
    try {
      result = await this.embeddings.embed({ texts: [version.statement], model: this.model });
    } catch {
      counters.unavailable += 1;
      return recordFailure();
    }
    const vector = result?.vectors?.[0];
    if (
      !Array.isArray(vector) || vector.length === 0
      || !vector.every((v) => typeof v === 'number' && Number.isFinite(v))
      || (typeof result.dimensions === 'number' && result.dimensions !== vector.length)
    ) {
      counters.unavailable += 1;
      return recordFailure();
    }
    const dims = vector.length;

    let existingDims: number[];
    try {
      existingDims = await this.store.getEmbeddingDimsForModel(this.model);
    } catch {
      return recordFailure();
    }
    if (existingDims.length > 0 && !existingDims.includes(dims)) {
      counters.dims_mismatch += 1;
      return recordFailure();
    }

    try {
      await this.store.upsertEmbedding({ version_id: version.id, model: this.model, dims, vector });
    } catch {
      return recordFailure();
    }
    try {
      if (await this.store.completeEmbeddingJob(job.job_id, workerId)) counters.filled += 1;
    } catch {
      // Completion is idempotent-ish via lease ownership; a lost
      // lease leaves the job running until expiry, not double-counted.
    }
  }
}
