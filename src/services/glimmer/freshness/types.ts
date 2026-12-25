/**
 * Freshness local shapes. Canonical types (BrainStore, Claim, ScopeRef)
 * live in `../contracts.js` (#18, frozen) and are imported, never re-typed.
 */
import type { ScopeRef } from '../contracts.js';
import type { DependencyKind } from '../store/types.js';

/** Server-resolved checkout context for a freshness check (task 7 supplies it). */
export interface CheckoutContext {
  project_id: string;
  checkout_id: string;
  root: string;
  branch: string | null;
  head: string | null;
  workspaceRevision?: string | number;
}

export type FileFingerprintStatus = 'ok' | 'missing' | 'binary' | 'too_large' | 'outside_root';

export interface FileFingerprint {
  status: FileFingerprintStatus;
  /** sha256 hex when status === 'ok', otherwise null. */
  fingerprint: string | null;
  path: string;
}

export interface WorkspaceSnapshot {
  root: string;
  head: string | null;
  /** Paths from `git status --porcelain`, relative to root, sorted. */
  changedPaths: string[];
  /** Relative path -> fingerprint (null when missing/binary/too large). */
  fileFingerprints: Record<string, string | null>;
  /** Deterministic sha256 over head + changed paths + file fingerprints. */
  workspaceRevision: string;
}

export interface DependencyEntry {
  claim_id: string;
  version_id?: string | null;
  /** Root-relative, posix separators. */
  path: string;
  /** sha256 hex at registration; null when the file was binary/oversize/missing then. */
  fingerprint: string | null;
  scope: ScopeRef;
  registered_at: string;
  /** Store row id when loaded from / written to a DependencyStore. */
  id?: string;
  project_id?: string | null;
  checkout_id?: string | null;
  dependency_kind?: DependencyKind;
  symbol?: string | null;
  config_key?: string | null;
}

export interface FreshnessOutcome {
  claim_id: string;
  version_id?: string | null;
  eligible: boolean;
  reason: string;
  checked_revision: string;
  /** Root-relative dependency path that caused ineligibility, when any. */
  path?: string;
  previous_fingerprint?: string | null;
  new_fingerprint?: string | null;
}

export interface FreshnessConfig {
  /** Files larger than this are never fingerprinted (default 1 MiB). */
  maxFileBytes?: number;
  /** Timeout for each git subprocess (default 5000 ms). */
  gitTimeoutMs?: number;
  nowMs?: () => number;
}
