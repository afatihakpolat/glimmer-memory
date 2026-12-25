/**
 * PollWatcher (Scope v2 section 5): polls workspace fingerprints on an
 * interval (injectable, default 5000 ms, unref'd) and invokes the
 * callback with the root and changed paths when a fingerprint moves.
 * Task 14: multiple roots are supported — each root keeps its own
 * baseline and registered paths, and a single interval drives every
 * root. `start()` / `addRoot()` establish a baseline without firing;
 * `reconcile()` / `reconcileAll()` can also be called directly. The
 * watcher only reports changes — eligibility flips are the
 * FreshnessService's job via registered dependencies.
 */
import { WorkspaceFingerprinter } from './fingerprinter.js';
import type { WorkspaceSnapshot } from './types.js';

export interface WatcherTimers {
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

export interface PollWatcherDeps {
  fingerprinter?: WorkspaceFingerprinter;
  intervalMs?: number;
  timers?: WatcherTimers;
  /** Registered paths included in the fingerprint (global default). */
  registeredPaths?: readonly string[];
}

export type WatcherOnChange = (root: string, changedPaths: string[], snapshot: WorkspaceSnapshot) => void | Promise<void>;

export interface ReconcileResult {
  root: string;
  changed: boolean;
  changedPaths: string[];
  snapshot: WorkspaceSnapshot;
}

interface RootState {
  last: WorkspaceSnapshot | null;
  registeredPaths: readonly string[];
  onChange: WatcherOnChange | null;
}

const globalTimers: WatcherTimers = {
  setInterval: (fn, ms) => {
    const handle = setInterval(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

export function diffSnapshots(prev: WorkspaceSnapshot, next: WorkspaceSnapshot): string[] {
  const changed = new Set<string>();
  for (const p of prev.changedPaths) if (!next.changedPaths.includes(p)) changed.add(p);
  for (const p of next.changedPaths) if (!prev.changedPaths.includes(p)) changed.add(p);
  for (const p of Object.keys(next.fileFingerprints)) {
    if (prev.fileFingerprints[p] !== next.fileFingerprints[p]) changed.add(p);
  }
  for (const p of Object.keys(prev.fileFingerprints)) {
    if (!(p in next.fileFingerprints)) changed.add(p);
  }
  return [...changed].sort();
}

export class PollWatcher {
  private readonly fingerprinter: WorkspaceFingerprinter;
  private readonly intervalMs: number;
  private readonly timers: WatcherTimers;
  private globalPaths: readonly string[];
  private readonly roots = new Map<string, RootState>();
  private handle: unknown;

  constructor(deps: PollWatcherDeps = {}) {
    this.fingerprinter = deps.fingerprinter ?? new WorkspaceFingerprinter();
    this.intervalMs = deps.intervalMs ?? 5_000;
    this.timers = deps.timers ?? globalTimers;
    this.globalPaths = deps.registeredPaths ?? [];
  }

  setRegisteredPaths(paths: readonly string[]): void {
    this.globalPaths = [...paths];
    for (const state of this.roots.values()) state.registeredPaths = [...paths];
  }

  setRegisteredPathsForRoot(root: string, paths: readonly string[]): void {
    const state = this.roots.get(root);
    if (state) state.registeredPaths = [...paths];
  }

  /**
   * Register a root and establish its baseline (no callback). Returns
   * the baseline snapshot. Idempotent: re-adding an existing root only
   * updates its callback / paths, never its baseline.
   */
  addRoot(root: string, onChange?: WatcherOnChange, registeredPaths?: readonly string[]): WorkspaceSnapshot {
    const existing = this.roots.get(root);
    if (existing) {
      if (onChange) existing.onChange = onChange;
      if (registeredPaths) existing.registeredPaths = [...registeredPaths];
      if (existing.last) return existing.last;
    }
    const state: RootState = {
      last: null,
      registeredPaths: registeredPaths ? [...registeredPaths] : [...this.globalPaths],
      onChange: onChange ?? null,
    };
    this.roots.set(root, state);
    state.last = this.fingerprinter.fingerprintWorkspace(root, state.registeredPaths);
    return state.last;
  }

  removeRoot(root: string): boolean {
    const removed = this.roots.delete(root);
    if (removed && this.roots.size === 0) this.stop();
    return removed;
  }

  rootsList(): string[] {
    return [...this.roots.keys()];
  }

  /** Establish the baseline (no callback), then poll. Idempotent. */
  start(root: string, onChange?: WatcherOnChange): void {
    this.addRoot(root, onChange);
    if (this.handle !== undefined) return;
    this.handle = this.timers.setInterval(() => {
      void this.poll();
    }, this.intervalMs);
  }

  /** Recompute one root now; fire its callback only when it moved. */
  async reconcile(root?: string): Promise<ReconcileResult> {
    const effectiveRoot = root ?? (this.roots.size === 1 ? this.roots.keys().next().value! : undefined);
    if (!effectiveRoot) {
      throw new Error('PollWatcher.reconcile requires a root (call start(root) / addRoot(root) first, or reconcileAll())');
    }
    return this.reconcileRoot(effectiveRoot);
  }

  /** Recompute every registered root; each fires only on its own change. */
  async reconcileAll(): Promise<ReconcileResult[]> {
    const results: ReconcileResult[] = [];
    for (const root of [...this.roots.keys()]) {
      results.push(await this.reconcileRoot(root));
    }
    return results;
  }

  private async reconcileRoot(root: string): Promise<ReconcileResult> {
    let state = this.roots.get(root);
    if (!state) {
      // Legacy behaviour: reconcile(root) on an unregistered root
      // establishes its baseline first.
      const baseline = this.addRoot(root);
      return { root, changed: false, changedPaths: [], snapshot: baseline };
    }
    const snapshot = this.fingerprinter.fingerprintWorkspace(root, state.registeredPaths);
    if (!state.last) {
      state.last = snapshot;
      return { root, changed: false, changedPaths: [], snapshot };
    }
    if (snapshot.workspaceRevision === state.last.workspaceRevision) {
      state.last = snapshot;
      return { root, changed: false, changedPaths: [], snapshot };
    }
    const changedPaths = diffSnapshots(state.last, snapshot);
    state.last = snapshot;
    if (state.onChange) {
      try {
        await state.onChange(root, changedPaths, snapshot);
      } catch {
        // Watcher callbacks are observers only; never crash the poll loop.
      }
    }
    return { root, changed: true, changedPaths, snapshot };
  }

  private async poll(): Promise<void> {
    try {
      await this.reconcileAll();
    } catch {
      // A transient fingerprint failure keeps the previous baselines.
    }
  }

  stop(): void {
    if (this.handle !== undefined) {
      this.timers.clearInterval(this.handle);
      this.handle = undefined;
    }
  }

  /** Baseline snapshot for `root`, or the first root's when omitted. */
  get lastSnapshot(): WorkspaceSnapshot | null {
    for (const state of this.roots.values()) return state.last;
    return null;
  }

  getSnapshot(root: string): WorkspaceSnapshot | null {
    return this.roots.get(root)?.last ?? null;
  }
}
