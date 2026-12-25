export { WorkspaceFingerprinter, computeWorkspaceRevision, normalizeRelativePath, isInsideRoot, DEFAULT_MAX_FILE_BYTES, DEFAULT_GIT_TIMEOUT_MS } from './fingerprinter.js';
export { DependencyRegistry } from './dependency-registry.js';
export { FreshnessService } from './freshness-service.js';
export type { FreshnessServiceDeps } from './freshness-service.js';
export { PollWatcher, diffSnapshots } from './watcher.js';
export type { PollWatcherDeps, WatcherTimers, ReconcileResult, WatcherOnChange } from './watcher.js';
export type { CheckoutContext, FileFingerprint, FileFingerprintStatus, WorkspaceSnapshot, DependencyEntry, FreshnessOutcome, FreshnessConfig } from './types.js';
