/**
 * PollWatcher (Scope v2 section 5): polls the workspace fingerprint on an
 * interval (injectable, default 5000 ms, unref'd) and invokes the callback
 * with the changed paths when the fingerprint moves. `start()` reconciles
 * first (establishes the baseline); `reconcile()` can also be called
 * directly. The watcher only reports changes — eligibility flips are the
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
  /** Registered paths included in the fingerprint. */
  registeredPaths?: readonly string[];
}

export interface ReconcileResult {
  changed: boolean;
  changedPaths: string[];
  snapshot: WorkspaceSnapshot;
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
  private registeredPaths: readonly string[];
  private root: string | null = null;
  private last: WorkspaceSnapshot | null = null;
  private handle: unknown;
  private onChange: ((changedPaths: string[], snapshot: WorkspaceSnapshot) => void | Promise<void>) | null = null;

  constructor(deps: PollWatcherDeps = {}) {
    this.fingerprinter = deps.fingerprinter ?? new WorkspaceFingerprinter();
    this.intervalMs = deps.intervalMs ?? 5_000;
    this.timers = deps.timers ?? globalTimers;
    this.registeredPaths = deps.registeredPaths ?? [];
  }

  setRegisteredPaths(paths: readonly string[]): void {
    this.registeredPaths = [...paths];
  }

  /** Establish the baseline (no callback), then poll. Idempotent. */
  start(root: string, onChange?: (changedPaths: string[], snapshot: WorkspaceSnapshot) => void | Promise<void>): void {
    this.root = root;
    if (onChange) this.onChange = onChange;
    if (!this.last) {
      this.last = this.fingerprinter.fingerprintWorkspace(root, this.registeredPaths);
    }
    if (this.handle !== undefined) return;
    this.handle = this.timers.setInterval(() => {
      void this.poll();
    }, this.intervalMs);
  }

  /** Recompute now; fire the callback only when the fingerprint moved. */
  async reconcile(root?: string): Promise<ReconcileResult> {
    const effectiveRoot = root ?? this.root;
    if (!effectiveRoot) throw new Error('PollWatcher.reconcile requires a root (call start(root) first)');
    this.root = effectiveRoot;
    const snapshot = this.fingerprinter.fingerprintWorkspace(effectiveRoot, this.registeredPaths);
    if (!this.last) {
      this.last = snapshot;
      return { changed: false, changedPaths: [], snapshot };
    }
    if (snapshot.workspaceRevision === this.last.workspaceRevision) {
      this.last = snapshot;
      return { changed: false, changedPaths: [], snapshot };
    }
    const changedPaths = diffSnapshots(this.last, snapshot);
    this.last = snapshot;
    if (this.onChange) {
      try {
        await this.onChange(changedPaths, snapshot);
      } catch {
        // Watcher callbacks are observers only; never crash the poll loop.
      }
    }
    return { changed: true, changedPaths, snapshot };
  }

  private async poll(): Promise<void> {
    if (!this.root) return;
    try {
      await this.reconcile(this.root);
    } catch {
      // A transient fingerprint failure keeps the previous baseline.
    }
  }

  stop(): void {
    if (this.handle !== undefined) {
      this.timers.clearInterval(this.handle);
      this.handle = undefined;
    }
  }

  get lastSnapshot(): WorkspaceSnapshot | null {
    return this.last;
  }
}
