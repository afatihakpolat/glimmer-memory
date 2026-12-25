/**
 * Dependency registry for freshness (task 14): store-backed, with an
 * in-memory cache as a read-through convenience only.
 *
 * The source of truth is the `DependencyStore` port (canonical in
 * `../contracts.js`, implemented by `SqliteBrainStore` — via
 * `BrainStore` — against the V2 `file_dependencies` table). The previous implementation was a process-local `Map` that
 * was lost on restart; `registerAndPersist` / `loadFromStore` now go
 * through the store so a fresh process re-discovers every dependency
 * via `listDependencies`. The sync cache methods (`register`,
 * `getForClaim`, `forPath`, `all`, `has`, `remove`, `clear`) are
 * retained for callers that only need the in-process view; freshness
 * checks (`checkClaims` / `reconcile`) always reload from the store
 * when one is present. Synthetic `live:<path>` ids are stored the
 * same way as real claims (the store keeps `claim_id` FK-free).
 */
import type { DependencyRecord, DependencyStore, ListDependenciesQuery } from '../contracts.js';
import type { DependencyEntry } from './types.js';
import { normalizeRelativePath } from './fingerprinter.js';

export function dependencyRecordToEntry(record: DependencyRecord): DependencyEntry {
  return {
    id: record.id,
    claim_id: record.claim_id,
    version_id: record.version_id,
    path: record.path,
    fingerprint: record.fingerprint,
    scope: record.scope,
    registered_at: record.created_at,
    project_id: record.project_id,
    checkout_id: record.checkout_id,
    dependency_kind: record.dependency_kind,
    symbol: record.symbol,
    config_key: record.config_key,
  };
}

export class DependencyRegistry {
  private readonly entries = new Map<string, DependencyEntry>();
  private readonly store: DependencyStore | null;

  constructor(store?: DependencyStore | null) {
    this.store = store ?? null;
  }

  private static key(claimId: string, path: string, kind: string = 'file'): string {
    return `${claimId}\0${normalizeRelativePath(path)}\0${kind}`;
  }

  private cache(entry: DependencyEntry): DependencyEntry {
    const stored: DependencyEntry = { ...entry, path: normalizeRelativePath(entry.path) };
    this.entries.set(DependencyRegistry.key(stored.claim_id, stored.path, stored.dependency_kind ?? 'file'), stored);
    return stored;
  }

  /** Cache-only registration (no store write). Prefer `registerAndPersist`. */
  register(entry: DependencyEntry): DependencyEntry {
    return this.cache(entry);
  }

  registerDependency(input: {
    claim_id: string;
    version_id?: string | null;
    path: string;
    fingerprint: string | null;
    scope: DependencyEntry['scope'];
    registered_at?: string;
    project_id?: string | null;
    checkout_id?: string | null;
    dependency_kind?: DependencyEntry['dependency_kind'];
    symbol?: string | null;
    config_key?: string | null;
  }): DependencyEntry {
    return this.register({
      ...input,
      registered_at: input.registered_at ?? new Date().toISOString(),
    });
  }

  /**
   * Persist through the store (when present) and refresh the cache from
   * the stored record. The store call is awaited, but `SqliteBrainStore`
   * executes its transaction synchronously under the async signature, so
   * a caller that does not await still persists before its next await.
   * Without a store this degrades to the legacy cache-only behaviour.
   */
  async registerAndPersist(input: Parameters<DependencyRegistry['registerDependency']>[0]): Promise<DependencyEntry> {
    if (!this.store) return this.registerDependency(input);
    const record = await this.store.registerDependency({
      claim_id: input.claim_id,
      version_id: input.version_id ?? null,
      path: input.path,
      fingerprint: input.fingerprint,
      scope: input.scope,
      project_id: input.project_id,
      checkout_id: input.checkout_id,
      dependency_kind: input.dependency_kind,
      symbol: input.symbol,
      config_key: input.config_key,
      created_at: input.registered_at,
    });
    return this.cache(dependencyRecordToEntry(record));
  }

  /** Reload dependencies from the store into the cache (source of truth). */
  async loadFromStore(query: ListDependenciesQuery = {}): Promise<DependencyEntry[]> {
    if (!this.store) return this.all();
    const records = await this.store.listDependencies(query);
    // Replace cache contents with the store view for the queried scope
    // when the query is unfiltered; otherwise merge (additive) so a
    // per-claim load does not evict unrelated cached entries.
    if (query.claim_id === undefined && query.project_id === undefined && query.checkout_id === undefined && query.paths === undefined) {
      this.entries.clear();
    }
    const out: DependencyEntry[] = [];
    for (const record of records) out.push(this.cache(dependencyRecordToEntry(record)));
    return out;
  }

  async listFromStore(query: ListDependenciesQuery = {}): Promise<DependencyRecord[]> {
    if (!this.store) return [];
    return this.store.listDependencies(query);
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

  has(claimId: string, path: string, kind: string = 'file'): boolean {
    return this.entries.has(DependencyRegistry.key(claimId, path, kind));
  }

  remove(claimId: string, path: string): boolean {
    return this.entries.delete(DependencyRegistry.key(claimId, path));
  }

  clear(): void {
    this.entries.clear();
  }
}
