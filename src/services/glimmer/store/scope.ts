import { SCOPE_PRECEDENCE } from '../contracts.js';
import type { ScopeRef } from '../contracts.js';
import { InvalidScopeError } from './errors.js';

/**
 * Scope validation, visibility and precedence helpers for the BrainStore.
 *
 * Single source of truth for precedence is `SCOPE_PRECEDENCE` in
 * contracts.ts (checkout > branch > project > task > global, #18); nothing
 * here re-defines ranks. Visibility is fail-closed: a stored scope is only
 * visible to a request scope if it is an ancestor of that request scope
 * (same project, plus the request's own branch/checkout when known).
 */

export function validateScope(scope: ScopeRef): ScopeRef {
  if (!scope || typeof scope !== 'object') {
    throw new InvalidScopeError('scope is required');
  }
  const { kind, project_id: projectId, key } = scope;
  if (!Object.prototype.hasOwnProperty.call(SCOPE_PRECEDENCE, kind)) {
    throw new InvalidScopeError(`unknown scope kind: ${String(kind)}`);
  }
  if (kind === 'global') {
    if (projectId !== null) {
      throw new InvalidScopeError('global scope must have project_id null');
    }
    if (key !== null) {
      throw new InvalidScopeError('global scope must have key null');
    }
    return scope;
  }
  if (typeof projectId !== 'string' || projectId.length === 0) {
    throw new InvalidScopeError(`${kind} scope requires a non-empty project_id`);
  }
  if (kind === 'project') {
    if (key !== null) {
      throw new InvalidScopeError('project scope must have key null');
    }
    return scope;
  }
  // branch | checkout | task
  if (typeof key !== 'string' || key.length === 0) {
    throw new InvalidScopeError(`${kind} scope requires a non-empty key`);
  }
  return scope;
}

export function scopeEquals(a: ScopeRef, b: ScopeRef): boolean {
  return a.kind === b.kind && a.project_id === b.project_id && a.key === b.key;
}

/**
 * Scopes visible from a request scope, most specific first.
 * `checkoutBranch` is the branch of the checkout named by a checkout
 * request scope (resolved from the checkouts registry by the store); when
 * it is unknown, branch scopes are not assumed visible (fail-closed).
 */
export function visibleScopes(request: ScopeRef, checkoutBranch?: string | null): ScopeRef[] {
  validateScope(request);
  const projectId = request.project_id;
  const out: ScopeRef[] = [];
  if (request.kind === 'checkout') {
    out.push({ kind: 'checkout', project_id: projectId, key: request.key });
    if (checkoutBranch) {
      out.push({ kind: 'branch', project_id: projectId, key: checkoutBranch });
    }
  } else if (request.kind === 'branch') {
    out.push({ kind: 'branch', project_id: projectId, key: request.key });
  } else if (request.kind === 'task') {
    out.push({ kind: 'task', project_id: projectId, key: request.key });
  } else if (request.kind === 'project') {
    out.push({ kind: 'project', project_id: projectId, key: null });
  }
  if (projectId !== null && request.kind !== 'global') {
    if (!out.some((s) => s.kind === 'project')) {
      out.push({ kind: 'project', project_id: projectId, key: null });
    }
  }
  out.push({ kind: 'global', project_id: null, key: null });
  return out;
}

export function isScopeVisible(stored: ScopeRef, request: ScopeRef, checkoutBranch?: string | null): boolean {
  return visibleScopes(request, checkoutBranch).some((s) => scopeEquals(s, stored));
}

/** Most-specific candidate wins; `tieBreak` decides among equal ranks. */
export function selectMostSpecific<T extends { scope: ScopeRef }>(
  candidates: readonly T[],
  tieBreak?: (a: T, b: T) => number,
): T | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => {
    const byRank = SCOPE_PRECEDENCE[b.scope.kind] - SCOPE_PRECEDENCE[a.scope.kind];
    if (byRank !== 0) return byRank;
    return tieBreak ? tieBreak(a, b) : 0;
  });
  return sorted[0] ?? null;
}
