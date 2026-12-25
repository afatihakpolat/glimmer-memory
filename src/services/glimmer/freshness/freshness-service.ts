/**
 * FreshnessService (Scope v2 section 5): recomputes dependency fingerprints
 * and writes the outcome through `BrainStore.setEligibility` only.
 *
 * - Mismatch / deleted dependency -> eligible=false (reason
 *   `workspace_changed` / `file_deleted`), checked_revision = new workspace
 *   fingerprint. The claim is excluded from CURRENT answers but retained
 *   historically — this service never deletes history and never mutates
 *   lifecycle.
 * - All dependencies match -> eligible=true, reason `fresh`, renewing
 *   checked_revision.
 * - Claims with no registered dependencies are untouched (no eligibility
 *   write): invalidation is only ever dependency-matched.
 *
 * Dependency *writes* are exposed here (`registerDependency`) because the
 * frozen BrainStore has no dependency-write method (#18 gap, see
 * ./dependency-registry.ts); eligibility writes are the persistence path.
 */
import type { BrainStore, Claim, ScopeRef } from '../contracts.js';
import { DependencyRegistry } from './dependency-registry.js';
import { WorkspaceFingerprinter } from './fingerprinter.js';
import type { CheckoutContext, FreshnessConfig, FreshnessOutcome } from './types.js';

export interface FreshnessServiceDeps {
  store: BrainStore;
  fingerprinter?: WorkspaceFingerprinter;
  registry?: DependencyRegistry;
  config?: FreshnessConfig;
  nowMs?: () => number;
}

export class FreshnessService {
  private readonly store: BrainStore;
  private readonly fingerprinter: WorkspaceFingerprinter;
  private readonly registry: DependencyRegistry;
  private readonly nowMs: () => number;

  constructor(deps: FreshnessServiceDeps) {
    this.store = deps.store;
    this.fingerprinter = deps.fingerprinter ?? new WorkspaceFingerprinter(deps.config);
    this.registry = deps.registry ?? new DependencyRegistry();
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  getRegistry(): DependencyRegistry {
    return this.registry;
  }

  getFingerprinter(): WorkspaceFingerprinter {
    return this.fingerprinter;
  }

  /**
   * Register a claim -> file dependency. When `fingerprint` is omitted and
   * `root` is given, it is computed from the current file (missing/binary
   * files register as `null`, which any later check treats as stale).
   */
  registerDependency(input: {
    claim: Pick<Claim, 'id' | 'version_id' | 'scope'> | { claim_id: string; version_id?: string | null; scope: ScopeRef };
    path: string;
    fingerprint?: string | null;
    root?: string;
  }) {
    const claim = 'id' in input.claim
      ? { claim_id: input.claim.id, version_id: input.claim.version_id, scope: input.claim.scope }
      : input.claim;
    const fingerprint = input.fingerprint !== undefined
      ? input.fingerprint
      : input.root !== undefined
        ? this.fingerprinter.fingerprintFile(input.root, input.path).fingerprint
        : null;
    return this.registry.registerDependency({
      claim_id: claim.claim_id,
      version_id: claim.version_id ?? null,
      path: input.path,
      fingerprint,
      scope: claim.scope,
      registered_at: new Date(this.nowMs()).toISOString(),
    });
  }

  /** Fingerprint a single file at `root` (used by the live dive). */
  fingerprintFile(root: string, relPath: string) {
    return this.fingerprinter.fingerprintFile(root, relPath);
  }

  /**
   * Check claims against the current workspace. One snapshot is computed
   * for the whole batch; each dependency-matched claim gets exactly one
   * setEligibility write. Returns one outcome per input claim.
   */
  async checkClaims(claims: readonly Claim[], ctx: CheckoutContext): Promise<FreshnessOutcome[]> {
    const outcomes: FreshnessOutcome[] = [];
    if (claims.length === 0) return outcomes;
    const paths = [...new Set(claims.flatMap((c) => this.registry.getForClaim(c.id).map((e) => e.path)))];
    const snapshot = this.fingerprinter.fingerprintWorkspace(ctx.root, paths);
    const byClaim = new Map<string, { claim: Claim; deps: ReturnType<DependencyRegistry['getForClaim']> }>();
    for (const claim of claims) {
      const deps = this.registry.getForClaim(claim.id);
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
      byClaim.set(claim.id, { claim, deps });
    }
    for (const { claim, deps } of byClaim.values()) {
      outcomes.push(await this.evaluateAndPersist(claim.id, claim.version_id, claim.scope, deps, ctx, snapshot));
    }
    return outcomes;
  }

  /**
   * Reconcile every registered dependency (startup / watcher overflow).
   * Only registered claims are touched, only via setEligibility.
   */
  async reconcile(ctx: CheckoutContext): Promise<FreshnessOutcome[]> {
    const grouped = new Map<string, { version_id: string | null | undefined; scope: ScopeRef; deps: ReturnType<DependencyRegistry['getForClaim']> }>();
    for (const entry of this.registry.all()) {
      const group = grouped.get(entry.claim_id) ?? { version_id: entry.version_id, scope: entry.scope, deps: [] as ReturnType<DependencyRegistry['getForClaim']> };
      group.deps.push(entry);
      grouped.set(entry.claim_id, group);
    }
    if (grouped.size === 0) return [];
    const paths = [...new Set([...grouped.values()].flatMap((g) => g.deps.map((d) => d.path)))];
    const snapshot = this.fingerprinter.fingerprintWorkspace(ctx.root, paths);
    const outcomes: FreshnessOutcome[] = [];
    for (const [claimId, group] of grouped) {
      outcomes.push(await this.evaluateAndPersist(claimId, group.version_id ?? null, group.scope, group.deps, ctx, snapshot));
    }
    return outcomes;
  }

  private async evaluateAndPersist(
    claimId: string,
    versionId: string | null | undefined,
    scope: ScopeRef,
    deps: ReturnType<DependencyRegistry['getForClaim']>,
    _ctx: CheckoutContext,
    snapshot: ReturnType<WorkspaceFingerprinter['fingerprintWorkspace']>,
  ): Promise<FreshnessOutcome> {
    for (const dep of deps) {
      const current = snapshot.fileFingerprints[dep.path];
      if (current === undefined) {
        // Defensive: path was requested but not present in the snapshot.
        const result = this.fingerprinter.fingerprintFile(snapshot.root, dep.path);
        if (result.status === 'missing') {
          return this.persist(claimId, versionId, scope, false, 'file_deleted', snapshot.workspaceRevision, dep.path, dep.fingerprint, result.fingerprint);
        }
        if (result.status !== 'ok' || result.fingerprint !== dep.fingerprint) {
          return this.persist(claimId, versionId, scope, false, 'workspace_changed', snapshot.workspaceRevision, dep.path, dep.fingerprint, result.fingerprint);
        }
        continue;
      }
      if (current === null) {
        // Fingerprint could not be computed now (missing, binary, oversize
        // or outside root). Distinguish deletion from other failures.
        const result = this.fingerprinter.fingerprintFile(snapshot.root, dep.path);
        const reason = result.status === 'missing' ? 'file_deleted' : 'workspace_changed';
        return this.persist(claimId, versionId, scope, false, reason, snapshot.workspaceRevision, dep.path, dep.fingerprint, null);
      }
      if (current !== dep.fingerprint) {
        return this.persist(claimId, versionId, scope, false, 'workspace_changed', snapshot.workspaceRevision, dep.path, dep.fingerprint, current);
      }
    }
    return this.persist(claimId, versionId, scope, true, 'fresh', snapshot.workspaceRevision);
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
    await this.store.setEligibility({
      claim_id: claimId,
      version_id: versionId ?? undefined,
      scope,
      checked_revision: checkedRevision,
      eligible,
      reason,
    });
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
