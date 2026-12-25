/**
 * Workspace fingerprinter (Scope v2 section 5).
 *
 * Git state is read with `spawnSync` argument arrays only — never a shell —
 * with a timeout and cwd pinned to the (realpath-checked) root. Content
 * fingerprints are sha256 of file bytes, size-capped and binary-skipped.
 * Nothing here writes, and a non-git / git-less workspace degrades to
 * `head: null, changedPaths: []` rather than throwing.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { FileFingerprint, FreshnessConfig, WorkspaceSnapshot } from './types.js';

export const DEFAULT_MAX_FILE_BYTES = 1_048_576;
export const DEFAULT_GIT_TIMEOUT_MS = 5_000;

export function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/** True when `candidate` (absolute, resolved) is `root` or inside it. */
export function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

export class WorkspaceFingerprinter {
  readonly maxFileBytes: number;
  readonly gitTimeoutMs: number;

  constructor(config: FreshnessConfig = {}) {
    this.maxFileBytes = config.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.gitTimeoutMs = config.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  }

  private realRoot(root: string): string {
    try {
      return realpathSync(root);
    } catch {
      return path.resolve(root);
    }
  }

  private runGit(root: string, args: string[]): string | null {
    const realRoot = this.realRoot(root);
    let result;
    try {
      result = spawnSync('git', ['-C', realRoot, ...args], {
        encoding: 'utf8',
        timeout: this.gitTimeoutMs,
        windowsHide: true,
      });
    } catch {
      return null;
    }
    if (!result || result.error || result.status !== 0 || typeof result.stdout !== 'string') return null;
    return result.stdout;
  }

  getHead(root: string): string | null {
    const out = this.runGit(root, ['rev-parse', 'HEAD']);
    const head = out?.trim().split(/\s+/)[0];
    return head ? head : null;
  }

  getBranch(root: string): string | null {
    const out = this.runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = out?.trim();
    return branch && branch !== 'HEAD' ? branch : null;
  }

  getChangedPaths(root: string): string[] {
    const out = this.runGit(root, ['status', '--porcelain=v1', '--untracked-files=all']);
    if (out === null) return [];
    const paths: string[] = [];
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) continue;
      // Porcelain v1: XY + space + path (renames: "old -> new").
      const field = line.slice(3).trim();
      if (!field) continue;
      const renamed = field.includes(' -> ') ? field.split(' -> ').pop()! : field;
      const unquoted = renamed.startsWith('"') && renamed.endsWith('"') ? renamed.slice(1, -1) : renamed;
      paths.push(normalizeRelativePath(unquoted));
    }
    return [...new Set(paths)].sort();
  }

  fingerprintFile(root: string, relPath: string): FileFingerprint {
    const rel = normalizeRelativePath(relPath);
    const realRoot = this.realRoot(root);
    const candidate = path.resolve(realRoot, rel);
    if (!isInsideRoot(realRoot, candidate)) return { status: 'outside_root', fingerprint: null, path: rel };
    if (!existsSync(candidate)) return { status: 'missing', fingerprint: null, path: rel };
    let realCandidate: string;
    try {
      realCandidate = realpathSync(candidate);
    } catch {
      return { status: 'missing', fingerprint: null, path: rel };
    }
    if (!isInsideRoot(realRoot, realCandidate)) return { status: 'outside_root', fingerprint: null, path: rel };
    let size: number;
    try {
      size = statSync(realCandidate).size;
    } catch {
      return { status: 'missing', fingerprint: null, path: rel };
    }
    if (size > this.maxFileBytes) return { status: 'too_large', fingerprint: null, path: rel };
    let bytes: Buffer;
    try {
      bytes = readFileSync(realCandidate);
    } catch {
      return { status: 'missing', fingerprint: null, path: rel };
    }
    if (bytes.subarray(0, Math.min(bytes.length, 8192)).includes(0)) {
      return { status: 'binary', fingerprint: null, path: rel };
    }
    return { status: 'ok', fingerprint: createHash('sha256').update(bytes).digest('hex'), path: rel };
  }

  fingerprintWorkspace(root: string, registeredPaths: readonly string[] = []): WorkspaceSnapshot {
    const head = this.getHead(root);
    const changedPaths = this.getChangedPaths(root);
    const fileFingerprints: Record<string, string | null> = {};
    for (const rel of [...new Set(registeredPaths.map(normalizeRelativePath))].sort()) {
      fileFingerprints[rel] = this.fingerprintFile(root, rel).fingerprint;
    }
    return {
      root: path.resolve(root),
      head,
      changedPaths,
      fileFingerprints,
      workspaceRevision: computeWorkspaceRevision(head, changedPaths, fileFingerprints),
    };
  }
}

export function computeWorkspaceRevision(
  head: string | null,
  changedPaths: readonly string[],
  fileFingerprints: Record<string, string | null>,
): string {
  const hash = createHash('sha256');
  hash.update(`head=${head ?? ''}\n`);
  for (const p of [...changedPaths].sort()) hash.update(`changed=${p}\n`);
  for (const p of Object.keys(fileFingerprints).sort()) {
    hash.update(`file=${p}:${fileFingerprints[p] ?? 'null'}\n`);
  }
  return hash.digest('hex');
}
