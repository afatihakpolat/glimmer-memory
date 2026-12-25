/**
 * In-memory dependency registry for freshness.
 *
 * GAP (#18 / store API): the frozen `BrainStore` interface has no
 * dependency-write method. The store's `dependencies` table is only ever
 * written internally by a `link` op with relation DEPENDS_ON between two
 * existing claims — it cannot anchor a claim to a workspace file. So this
 * registry is the dependency record for file-backed claims; persistence of
 * the freshness *outcome* goes through `BrainStore.setEligibility` (see
 * FreshnessService). No SQL is used here.
 */
import type { DependencyEntry } from './types.js';
import { normalizeRelativePath } from './fingerprinter.js';

export class DependencyRegistry {
  private readonly entries = new Map<string, DependencyEntry>();

  private static key(claimId: string, path: string): string {
    return `${claimId}\0${normalizeRelativePath(path)}`;
  }

  register(entry: DependencyEntry): DependencyEntry {
    const stored: DependencyEntry = { ...entry, path: normalizeRelativePath(entry.path) };
    this.entries.set(DependencyRegistry.key(stored.claim_id, stored.path), stored);
    return stored;
  }

  registerDependency(input: {
    claim_id: string;
    version_id?: string | null;
    path: string;
    fingerprint: string | null;
    scope: DependencyEntry['scope'];
    registered_at?: string;
  }): DependencyEntry {
    return this.register({
      ...input,
      registered_at: input.registered_at ?? new Date().toISOString(),
    });
  }

  getForClaim(claimId: string): DependencyEntry[] {
    return [...this.entries.values()].filter((e) => e.claim_id === claimId);
  }

  forPath(path: string): DependencyEntry[] {
    const rel = normalizeRelativePath(path);
    return [...this.entries.values()].filter((e) => e.path === rel);
  }

  all(): DependencyEntry[] {
    return [...this.entries.values()];
  }

  has(claimId: string, path: string): boolean {
    return this.entries.has(DependencyRegistry.key(claimId, path));
  }

  remove(claimId: string, path: string): boolean {
    return this.entries.delete(DependencyRegistry.key(claimId, path));
  }

  clear(): void {
    this.entries.clear();
  }
}
