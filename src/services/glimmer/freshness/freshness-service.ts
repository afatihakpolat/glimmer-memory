/**
 * FreshnessService (Scope v2 section 5): recomputes dependency
 * fingerprints, writes the outcome through `BrainStore.setEligibility`,
 * and — for checkout-scoped claims only — invalidates stale lifecycle
 * (T7).
 *
 * - Mismatch / deleted dependency -> eligible=false (reason
 *   `workspace_changed` / `file_deleted`), checked_revision = new workspace
 *   fingerprint. The claim is excluded from CURRENT answers but retained
 *   historically — this service never deletes history.
 * - All dependencies match -> eligible=true, reason `fresh`, renewing
 *   checked_revision.
 * - Claims with no registered dependencies are untouched (no eligibility
 *   write): invalidation is only ever dependency-matched.
 *
 * T7 lifecycle invalidation: when a registered dependency's fingerprint
 * changes (or its file is deleted) for a claim whose current version is
 * `active` and checkout-scoped, the claim is invalidated through one
 * `commitTransaction` (`invalidate` op, actor `freshness-reconciler`,
 * idempotency key `freshness-invalidate:<claim_id>:<newFingerprint|deleted>`)
 * carrying one `file` evidence row (locator = dependency path, digest =
 * sha256 of `<oldFingerprint>-><newFingerprint|deleted>`; no file
 * contents). Fingerprint equality decides: a head/branch change alone
 * (rebase with identical file content) leaves every registered
 * fingerprint matching, so nothing is invalidated. `ClaimVersion`
 * persists no claim `type` (BrainLoop drops `WriterClaim.type` at
 * create), and `brain/scope-rule.ts` maps
 * implementation/observation/failure/experiment unconditionally to
 * checkout scope, so checkout scope is the persisted discriminator for
 * exactly that set. Project/global/branch/task claims, claims with no
 * registered fingerprint baseline, non-`active` claims, and claims whose
 * version has moved on are eligibility-only. A replayed recheck hits
 * the lifecycle guard (or the idempotency key) and writes nothing new.
 *
 * Dependency *writes* go through the `DependencyStore` port, folded
 * into `BrainStore` by T8 (canonical in `../contracts.js`), and
 * `checkClaims` / `reconcile` load dependencies from that store per
 * claim / per project+checkout — the store is the source of truth, so
 * dependencies survive a restart with no process memory. A
 * `DependencyRegistry` cache is kept in parallel but never consulted
 * when a store is present. Synthetic `live:<path>` dependencies (ask
 * dive) are persisted the same way, but `setEligibility` / lifecycle
 * writes are skipped for them: they have no `memories` row.
 */
import { createHash } from 'node:crypto';
import type { BrainStore, Claim, DependencyStore, ScopeRef } from '../contracts.js';
import { DependencyRegistry } from './dependency-registry.js';
import { WorkspaceFingerprinter } from './fingerprinter.js';
import type { CheckoutContext, DependencyEntry, FreshnessConfig, FreshnessOutcome } from './types.js';

export interface FreshnessServiceDeps {
  store: BrainStore;
  /** Explicit dependency port; defaults to `store` (BrainStore extends DependencyStore, T8). */
  dependencyStore?: DependencyStore;
  fingerprinter?: WorkspaceFingerprinter;
  registry?: DependencyRegistry;
  config?: FreshnessConfig;
  nowMs?: () => number;
}

export class FreshnessService {
  private readonly store: BrainStore;
  private readonly dependencyStore: DependencyStore | null;
  private readonly fingerprinter: WorkspaceFingerprinter;
  private readonly registry: DependencyRegistry;
  private readonly nowMs: () => number;

  constructor(deps: FreshnessServiceDeps) {
    this.store = deps.store;
    // T8: BrainStore now extends DependencyStore, so the store itself
    // always satisfies the port — no capability sniff / cast needed.
    this.dependencyStore = deps.dependencyStore ?? deps.store;
    this.fingerprinter = deps.fingerprinter ?? new WorkspaceFingerprinter(deps.config);
    this.registry = deps.registry ?? new DependencyRegistry(this.dependencyStore);
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  getRegistry(): DependencyRegistry {
    return this.registry;
  }

  getFingerprinter(): WorkspaceFingerprinter {
    return this.fingerprinter;
  }

  /**
   * Register a claim -> file dependency. When `fingerprint` is omitted
   * and `root` is given, it is computed from the current file (missing /
   * binary files register as `null`, which any later check treats as
   * stale). Returns a promise so store-backed callers can await
   * persistence; the underlying `SqliteBrainStore` write executes
   * synchronously under its async signature, so un-awaited callers
   * (e.g. `LiveDive`) still persist before their next await.
   */
  async registerDependency(input: {
    claim: Pick<Claim, 'id' | 'version_id' | 'scope'> | { claim_id: string; version_id?: string | null; scope: ScopeRef };
    path: string;
    fingerprint?: string | null;
    root?: string;
    checkout_id?: string | null;
    project_id?: string | null;
    dependency_kind?: DependencyEntry['dependency_kind'];
    symbol?: string | null;
    config_key?: string | null;
  }): Promise<DependencyEntry> {
    const claim = 'id' in input.claim
      ? { claim_id: input.claim.id, version_id: input.claim.version_id, scope: input.claim.scope }
      : input.claim;
    const fingerprint = input.fingerprint !== undefined
      ? input.fingerprint
      : input.root !== undefined
        ? this.fingerprinter.fingerprintFile(input.root, input.path).fingerprint
        : null;
    return this.registry.registerAndPersist({
      claim_id: claim.claim_id,
      version_id: claim.version_id ?? null,
      path: input.path,
      fingerprint,
      scope: claim.scope,
      registered_at: new Date(this.nowMs()).toISOString(),
      project_id: input.project_id ?? claim.scope.project_id,
      checkout_id: input.checkout_id ?? (claim.scope.kind === 'checkout' ? claim.scope.key : null),
      dependency_kind: input.dependency_kind,
      symbol: input.symbol,
      config_key: input.config_key,
    });
  }

  /** Fingerprint a single file at `root` (used by the live dive). */
  fingerprintFile(root: string, relPath: string) {
    return this.fingerprinter.fingerprintFile(root, relPath);
  }

  private async depsForClaim(claimId: string, ctx: CheckoutContext): Promise<DependencyEntry[]> {
    if (!this.dependencyStore) return this.registry.getForClaim(claimId);
    const records = await this.dependencyStore.listDependencies({ claim_id: claimId });
    // A dependency anchored to another project, or to a different
    // checkout than the one being checked, is not evidence for this
    // checkout. Checkout-less / project-less rows apply everywhere.
    return records
      .filter((r) => r.project_id === null || r.project_id === ctx.project_id)
      .filter((r) => r.checkout_id === null || r.checkout_id === ctx.checkout_id)
      .map((r) => ({
        id: r.id,
        claim_id: r.claim_id,
        version_id: r.version_id,
        path: r.path,
        fingerprint: r.fingerprint,
        scope: r.scope,
        registered_at: r.created_at,
        project_id: r.project_id,
        checkout_id: r.checkout_id,
        dependency_kind: r.dependency_kind,
        symbol: r.symbol,
        config_key: r.config_key,
      }));
  }

  private async depsForContext(ctx: CheckoutContext): Promise<DependencyEntry[]> {
    if (!this.dependencyStore) return this.registry.all();
    const records = await this.dependencyStore.listDependencies({
      project_id: ctx.project_id,
      checkout_id: ctx.checkout_id,
    });
    return records.map((r) => ({
      id: r.id,
      claim_id: r.claim_id,
      version_id: r.version_id,
      path: r.path,
      fingerprint: r.fingerprint,
      scope: r.scope,
      registered_at: r.created_at,
      project_id: r.project_id,
      checkout_id: r.checkout_id,
      dependency_kind: r.dependency_kind,
      symbol: r.symbol,
      config_key: r.config_key,
    }));
  }

  /**
   * Check claims against the current workspace. One snapshot is computed
   * for the whole batch; each dependency-matched claim gets exactly one
   * setEligibility write (plus, for stale checkout-scoped claims, one
   * idempotent lifecycle invalidation — see the module header).
   * Returns one outcome per input claim.
   */
  async checkClaims(claims: readonly Claim[], ctx: CheckoutContext): Promise<FreshnessOutcome[]> {
    const outcomes: FreshnessOutcome[] = [];
    if (claims.length === 0) return outcomes;
    const perClaim: { claim: Claim; deps: DependencyEntry[] }[] = [];
    for (const claim of claims) {
      perClaim.push({ claim, deps: await this.depsForClaim(claim.id, ctx) });
    }
    const paths = [...new Set(perClaim.flatMap((p) => p.deps.map((e) => e.path)))];
    const snapshot = this.fingerprinter.fingerprintWorkspace(ctx.root, paths);
    for (const { claim, deps } of perClaim) {
      if (deps.length === 0) {
        outcomes.push({
          claim_id: claim.id,
          version_id: claim.version_id,
          eligible: true,
          reason: 'no_registered_dependencies',
          checked_revision: snapshot.workspaceRevision,
        });
        continue;
      }
      outcomes.push(await this.evaluateAndPersist(claim.id, claim.version_id, claim.scope, deps, snapshot));
    }
    return outcomes;
  }

  /**
   * Reconcile every registered dependency for this project/checkout
   * (startup / watcher overflow). Only dependency-matched claims are
   * touched, via setEligibility (plus T7 lifecycle invalidation for
   * stale checkout-scoped claims); synthetic `live:` deps are
   * evaluated for reporting but never written to eligibility.
   */
  async reconcile(ctx: CheckoutContext): Promise<FreshnessOutcome[]> {
    const entries = await this.depsForContext(ctx);
    const grouped = new Map<string, { version_id: string | null | undefined; scope: ScopeRef; deps: DependencyEntry[] }>();
    for (const entry of entries) {
      const group = grouped.get(entry.claim_id) ?? { version_id: entry.version_id, scope: entry.scope, deps: [] as DependencyEntry[] };
      group.deps.push(entry);
      grouped.set(entry.claim_id, group);
    }
    if (grouped.size === 0) return [];
    const paths = [...new Set([...grouped.values()].flatMap((g) => g.deps.map((d) => d.path)))];
    const snapshot = this.fingerprinter.fingerprintWorkspace(ctx.root, paths);
    const outcomes: FreshnessOutcome[] = [];
    for (const [claimId, group] of grouped) {
      outcomes.push(await this.evaluateAndPersist(claimId, group.version_id ?? null, group.scope, group.deps, snapshot));
    }
    return outcomes;
  }

  private async evaluateAndPersist(
    claimId: string,
    versionId: string | null | undefined,
    scope: ScopeRef,
    deps: DependencyEntry[],
    snapshot: ReturnType<WorkspaceFingerprinter['fingerprintWorkspace']>,
  ): Promise<FreshnessOutcome> {
    for (const dep of deps) {
      const current = snapshot.fileFingerprints[dep.path];
      if (current === undefined) {
        // Defensive: path was requested but not present in the snapshot.
        const result = this.fingerprinter.fingerprintFile(snapshot.root, dep.path);
        if (result.status === 'missing') {
          return this.persistAndMaybeInvalidate(claimId, versionId, scope, false, 'file_deleted', snapshot.workspaceRevision, dep.path, dep.fingerprint, result.fingerprint);
        }
        if (result.status !== 'ok' || result.fingerprint !== dep.fingerprint) {
          return this.persistAndMaybeInvalidate(claimId, versionId, scope, false, 'workspace_changed', snapshot.workspaceRevision, dep.path, dep.fingerprint, result.fingerprint);
        }
        continue;
      }
      if (current === null) {
        // Fingerprint could not be computed now (missing, binary, oversize
        // or outside root). Distinguish deletion from other failures.
        const result = this.fingerprinter.fingerprintFile(snapshot.root, dep.path);
        const reason = result.status === 'missing' ? 'file_deleted' : 'workspace_changed';
        return this.persistAndMaybeInvalidate(claimId, versionId, scope, false, reason, snapshot.workspaceRevision, dep.path, dep.fingerprint, null);
      }
      if (current !== dep.fingerprint) {
        return this.persistAndMaybeInvalidate(claimId, versionId, scope, false, 'workspace_changed', snapshot.workspaceRevision, dep.path, dep.fingerprint, current);
      }
    }
    return this.persistAndMaybeInvalidate(claimId, versionId, scope, true, 'fresh', snapshot.workspaceRevision);
  }

  /** Persist eligibility, then (T7) invalidate stale checkout claims. */
  private async persistAndMaybeInvalidate(
    claimId: string,
    versionId: string | null | undefined,
    scope: ScopeRef,
    eligible: boolean,
    reason: string,
    checkedRevision: string,
    depPath?: string,
    previousFingerprint?: string | null,
    newFingerprint?: string | null,
  ): Promise<FreshnessOutcome> {
    const outcome = await this.persist(claimId, versionId, scope, eligible, reason, checkedRevision, depPath, previousFingerprint, newFingerprint);
    await this.maybeInvalidateCheckoutClaim(claimId, versionId, outcome);
    return outcome;
  }

  /**
   * T7: invalidate an active, checkout-scoped claim whose registered
   * dependency fingerprint changed or whose file was deleted. All
   * other claims (project/global/branch/task scope, no fingerprint
   * baseline, non-active lifecycle, version moved on) stay
   * eligibility-only. `EvidenceInput` carries no actor field, so the
   * evidence row is stamped with the commit actor
   * (`freshness-reconciler`) by the store's invalidate handling.
   * Failures are swallowed after eligibility is persisted: the next
   * check/reconcile re-attempts, and the lifecycle guard /
   * idempotency key make replays no-ops.
   */
  private async maybeInvalidateCheckoutClaim(
    claimId: string,
    versionId: string | null | undefined,
    outcome: FreshnessOutcome,
  ): Promise<void> {
    if (claimId.startsWith('live:') || outcome.eligible) return;
    if (outcome.reason !== 'workspace_changed' && outcome.reason !== 'file_deleted') return;
    if (!outcome.path) return;
    const previous = outcome.previous_fingerprint;
    if (typeof previous !== 'string' || previous.length === 0) return;
    let newToken: string;
    if (outcome.reason === 'file_deleted') {
      newToken = 'deleted';
    } else if (typeof outcome.new_fingerprint === 'string' && outcome.new_fingerprint.length > 0) {
      newToken = outcome.new_fingerprint;
    } else {
      // Unreadable now (binary / too large / outside root): no definite
      // new fingerprint to key on — eligibility only.
      return;
    }
    try {
      const current = await this.store.getClaimVersion(claimId);
      if (!current) return;
      if (versionId && current.id !== versionId) return;
      if (current.lifecycle !== 'active') return;
      if (current.scope.kind !== 'checkout') return;
      const digest = createHash('sha256').update(`${previous}->${newToken}`).digest('hex');
      await this.store.commitTransaction({
        idempotency_key: `freshness-invalidate:${claimId}:${newToken}`,
        expected_revisions: [{ memory_id: claimId, revision: current.revision }],
        ops: [{
          kind: 'invalidate',
          claim_id: claimId,
          expected_revision: current.revision,
          reason: outcome.reason,
          evidence: [{
            kind: 'file',
            locator: outcome.path,
            digest,
            claim_id: claimId,
            version_id: current.id,
            scope: current.scope,
          }],
        }],
        actor: 'freshness-reconciler',
      });
    } catch {
      // Eligibility already persisted; retry on the next reconcile.
    }
  }

  private async persist(
    claimId: string,
    versionId: string | null | undefined,
    scope: ScopeRef,
    eligible: boolean,
    reason: string,
    checkedRevision: string,
    depPath?: string,
    previousFingerprint?: string | null,
    newFingerprint?: string | null,
  ): Promise<FreshnessOutcome> {
    // Synthetic live: facts have no memories row, so setEligibility
    // would reject with NotFoundError; report the outcome without a
    // persistence write (the dependency itself is already durable).
    if (!claimId.startsWith('live:')) {
      await this.store.setEligibility({
        claim_id: claimId,
        version_id: versionId ?? undefined,
        scope,
        checked_revision: checkedRevision,
        eligible,
        reason,
      });
    }
    return {
      claim_id: claimId,
      version_id: versionId ?? undefined,
      eligible,
      reason,
      checked_revision: checkedRevision,
      ...(depPath !== undefined ? { path: depPath, previous_fingerprint: previousFingerprint, new_fingerprint: newFingerprint } : {}),
    };
  }
}
