import { describe, expect, it } from 'bun:test';
import { SCOPE_PRECEDENCE } from '../../src/services/glimmer/contracts.js';
import type { ScopeRef } from '../../src/services/glimmer/contracts.js';
import {
  isScopeVisible,
  selectMostSpecific,
  validateScope,
  visibleScopes,
} from '../../src/services/glimmer/store/scope.js';
import { InvalidScopeError } from '../../src/services/glimmer/store/errors.js';

const globalScope: ScopeRef = { kind: 'global', project_id: null, key: null };
const projectScope: ScopeRef = { kind: 'project', project_id: 'proj-1', key: null };
const branchScope: ScopeRef = { kind: 'branch', project_id: 'proj-1', key: 'main' };
const checkoutScope: ScopeRef = { kind: 'checkout', project_id: 'proj-1', key: 'checkout-1' };

describe('scope validation', () => {
  it('accepts the five canonical scope shapes', () => {
    expect(validateScope(globalScope)).toBe(globalScope);
    expect(validateScope(projectScope)).toBe(projectScope);
    expect(validateScope(branchScope)).toBe(branchScope);
    expect(validateScope(checkoutScope)).toBe(checkoutScope);
    expect(validateScope({ kind: 'task', project_id: 'proj-1', key: 'task-9' })).toMatchObject({ kind: 'task' });
  });

  it('rejects global scopes carrying a project or key', () => {
    expect(() => validateScope({ kind: 'global', project_id: 'proj-1', key: null })).toThrow(InvalidScopeError);
    expect(() => validateScope({ kind: 'global', project_id: null, key: 'x' })).toThrow(InvalidScopeError);
  });

  it('rejects project-scoped kinds without project_id and keyed kinds without key', () => {
    expect(() => validateScope({ kind: 'project', project_id: null, key: null })).toThrow(InvalidScopeError);
    expect(() => validateScope({ kind: 'branch', project_id: 'proj-1', key: null })).toThrow(InvalidScopeError);
    expect(() => validateScope({ kind: 'project', project_id: 'proj-1', key: 'main' })).toThrow(InvalidScopeError);
  });
});

describe('scope precedence (contracts SCOPE_PRECEDENCE)', () => {
  it('orders checkout > branch > project > task > global as frozen in contracts.ts', () => {
    expect(SCOPE_PRECEDENCE.checkout).toBeGreaterThan(SCOPE_PRECEDENCE.branch);
    expect(SCOPE_PRECEDENCE.branch).toBeGreaterThan(SCOPE_PRECEDENCE.project);
    expect(SCOPE_PRECEDENCE.project).toBeGreaterThan(SCOPE_PRECEDENCE.global);
    const picked = selectMostSpecific([
      { scope: globalScope },
      { scope: projectScope },
      { scope: branchScope },
    ]);
    expect(picked?.scope).toBe(branchScope);
  });

  it('visibleScopes expands a checkout request to its branch, project and global', () => {
    const visible = visibleScopes(checkoutScope, 'main');
    expect(visible.map((s) => s.kind)).toEqual(['checkout', 'branch', 'project', 'global']);
    expect(visible[1]).toEqual(branchScope);
  });

  it('is fail-closed when the checkout branch is unknown', () => {
    const visible = visibleScopes(checkoutScope, null);
    expect(visible.map((s) => s.kind)).toEqual(['checkout', 'project', 'global']);
    expect(isScopeVisible(branchScope, checkoutScope, null)).toBe(false);
    expect(isScopeVisible(globalScope, checkoutScope, null)).toBe(true);
  });

  it('a project request never sees branch or checkout scopes', () => {
    expect(isScopeVisible(branchScope, projectScope)).toBe(false);
    expect(isScopeVisible(checkoutScope, projectScope)).toBe(false);
    expect(isScopeVisible(globalScope, projectScope)).toBe(true);
  });
});
