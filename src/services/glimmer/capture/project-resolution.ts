import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type {
  BrainStore, ProjectResolution, RegisterProjectInput, ResolveCheckoutInput,
} from '../contracts.js';

/**
 * Server-side project/checkout resolution (#18, Scope v2 §3).
 *
 * Identity is the realpath of `git rev-parse --git-common-dir` (linked
 * worktrees share it) or, for non-Git roots, an enrolment record from the
 * BrainStore. Client-supplied project names are never trusted. A checkout
 * outside the authorized roots (when roots are configured) or a non-Git
 * root with no enrolment resolves to `null` — the caller drops and counts
 * it, never falls back to a basename guess.
 *
 * BrainStore contract (contracts.ts, task 2): `resolveCheckout` /
 * `registerProject` return `ProjectResolution` and signal "not enrolled"
 * by rejecting. Capture calls `resolveCheckout` first; for Git repos only,
 * a failed resolve falls back to `registerProject` and then to
 * common-dir-derived ids. Non-Git roots never register implicitly — that
 * would make every directory enrolled.
 */

export interface GitRunResult { status: number | null; stdout: string }
export type GitRunner = (args: string[], cwd: string) => GitRunResult;

export function defaultGitRunner(args: string[], cwd: string): GitRunResult {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) delete env[key];
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 2_000, windowsHide: true, env });
  return { status: result.status, stdout: typeof result.stdout === 'string' ? result.stdout : '' };
}

export interface EnrolmentLookup {
  resolveCheckout?: BrainStore['resolveCheckout'];
  registerProject?: BrainStore['registerProject'];
}

let captureBrainStore: EnrolmentLookup | undefined;

export function setCaptureBrainStore(store: EnrolmentLookup | undefined): void {
  captureBrainStore = store;
}

export function getCaptureBrainStore(): EnrolmentLookup | undefined {
  return captureBrainStore;
}

export function realPath(p: string): string {
  try { return realpathSync(p); } catch { return path.resolve(p); }
}

/** Containment on realpaths; case-insensitive on Windows. */
export function isPathInside(candidate: string, root: string): boolean {
  const realCandidate = realPath(candidate);
  const realRoot = realPath(root);
  const normalized = process.platform === 'win32'
    ? (value: string) => value.toLowerCase()
    : (value: string) => value;
  const relative = path.relative(normalized(realRoot), normalized(realCandidate));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function hashId(prefix: string, value: string): string {
  return `${prefix}-${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
}

function parseStoreIds(value: unknown): { project_id: string; checkout_id: string } | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.project_id === 'string' && record.project_id.length > 0
    && typeof record.checkout_id === 'string' && record.checkout_id.length > 0) {
    return { project_id: record.project_id, checkout_id: record.checkout_id };
  }
  return null;
}

async function lookupStoreIds(
  store: EnrolmentLookup | undefined,
  resolveInput: ResolveCheckoutInput,
  registerInput: RegisterProjectInput,
  allowRegister: boolean,
) {
  if (!store) return null;
  if (store.resolveCheckout) {
    try {
      const ids = parseStoreIds(await store.resolveCheckout(resolveInput));
      if (ids) return ids;
    } catch {
      // Not enrolled (or store fault): fall through to register for Git only.
    }
  }
  if (allowRegister && store.registerProject) {
    try {
      return parseStoreIds(await store.registerProject(registerInput));
    } catch {
      return null;
    }
  }
  return null;
}

function parseAuthorizedRoots(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(';').map((entry) => entry.trim()).filter(Boolean);
}

export interface ResolveProjectDeps {
  store?: EnrolmentLookup;
  authorizedRoots?: string[];
  gitRunner?: GitRunner;
}

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Branch lookups that failed outright (`git branch --show-current`
 * exited non-zero). An empty stdout on exit 0 is a detached HEAD, not
 * a failure, and is not counted. Resolution never guesses a branch
 * (never `'main'`) when the lookup fails; it stamps `null`.
 */
let branchResolutionFailures = 0;

export function getBranchResolutionFailures(): number {
  return branchResolutionFailures;
}

export async function resolveProject(cwd: unknown, deps: ResolveProjectDeps = {}): Promise<ProjectResolution | null> {
  if (typeof cwd !== 'string' || !cwd.trim()) return null;
  const root = realPath(cwd);
  if (!existsSync(root)) return null;
  const authorizedRoots = deps.authorizedRoots ?? parseAuthorizedRoots(process.env.GLIMMER_AUTHORIZED_ROOTS);
  if (authorizedRoots.length > 0 && !authorizedRoots.some((authorized) => isPathInside(root, authorized))) {
    return null;
  }
  const runGit = deps.gitRunner ?? defaultGitRunner;
  const store = deps.store !== undefined ? deps.store : captureBrainStore;

  const commonDirResult = runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], root);
  const gitCommonDir = commonDirResult.status === 0 && commonDirResult.stdout.trim()
    ? realPath(commonDirResult.stdout.trim())
    : null;

  if (!gitCommonDir) {
    // Non-Git roots have no server-side identity: enrolment only, never
    // implicit registration.
    const enrolled = await lookupStoreIds(
      store,
      { root, git_common_dir: null },
      { root, git_common_dir: null },
      false,
    );
    if (!enrolled) return null;
    return {
      ...enrolled,
      root,
      git_common_dir: null,
      branch: null,
      head: null,
      dirty_revision: createHash('sha256').update(`non-git:${root}`).digest('hex'),
    };
  }

  const toplevelResult = runGit(['rev-parse', '--show-toplevel'], root);
  const checkoutRoot = toplevelResult.status === 0 && toplevelResult.stdout.trim()
    ? realPath(toplevelResult.stdout.trim())
    : root;
  const headResult = runGit(['rev-parse', 'HEAD'], root);
  const head = headResult.status === 0 && SHA_RE.test(headResult.stdout.trim()) ? headResult.stdout.trim() : null;
  const branchResult = runGit(['branch', '--show-current'], root);
  if (branchResult.status !== 0) branchResolutionFailures++;
  const branch = branchResult.status === 0 && branchResult.stdout.trim() ? branchResult.stdout.trim() : null;
  const statusResult = runGit(['status', '--porcelain'], root);
  const porcelain = statusResult.status === 0 ? statusResult.stdout : '';
  const dirtyRevision = createHash('sha256').update(`${head ?? ''}\0${porcelain}`).digest('hex');

  const storeIds = await lookupStoreIds(
    store,
    { root: checkoutRoot, git_common_dir: gitCommonDir, branch, head, dirty_revision: dirtyRevision },
    { root: checkoutRoot, git_common_dir: gitCommonDir },
    true,
  );
  const ids = storeIds ?? {
    project_id: hashId('project', gitCommonDir),
    checkout_id: hashId('checkout', checkoutRoot),
  };
  return {
    ...ids,
    root: checkoutRoot,
    git_common_dir: gitCommonDir,
    branch,
    head,
    // Dirty revision = hash(HEAD + `git status --porcelain`).
    dirty_revision: dirtyRevision,
  };
}
