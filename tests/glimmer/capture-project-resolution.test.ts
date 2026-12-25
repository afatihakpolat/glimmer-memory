import { describe, expect, it } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  isPathInside, resolveProject, type GitRunner,
} from '../../src/services/glimmer/capture/project-resolution.js';

function fakeGit(porcelain: string, head = 'b'.repeat(40)): GitRunner {
  return (args) => {
    if (args.includes('--git-common-dir')) return { status: 0, stdout: '/repo/.git\n' };
    if (args.includes('--show-toplevel')) return { status: 0, stdout: '/repo\n' };
    if (args.includes('HEAD')) return { status: 0, stdout: `${head}\n` };
    if (args.includes('--show-current')) return { status: 0, stdout: 'main\n' };
    if (args.includes('--porcelain')) return { status: 0, stdout: porcelain };
    return { status: 1, stdout: '' };
  };
}

function makeDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

describe('resolveProject — git identity', () => {
  it('uses the common git dir as project identity across worktrees', async () => {
    const dir = makeDir('glimmer-res-');
    mkdirSync(path.join(dir, 'subdir'), { recursive: true });
    const first = await resolveProject(dir, { gitRunner: fakeGit('') });
    const second = await resolveProject(path.join(dir, 'subdir'), {
      gitRunner: (args, cwd) => {
        const result = fakeGit('')(args, cwd);
        // Second checkout: different toplevel, same common dir.
        if (args.includes('--show-toplevel')) return { status: 0, stdout: '/repo-worktree-2\n' };
        return result;
      },
    });
    expect(first?.project_id).toBe(second?.project_id);
    expect(first?.checkout_id).not.toBe(second?.checkout_id);
    expect(first).toMatchObject({ git_common_dir: path.resolve('/repo/.git'), branch: 'main', head: 'b'.repeat(40) });
    rmSync(dir, { recursive: true, force: true });
  });

  it('dirty revision hashes HEAD + porcelain and changes with status', async () => {
    const dir = makeDir('glimmer-dirty-');
    const clean = await resolveProject(dir, { gitRunner: fakeGit('') });
    const dirty = await resolveProject(dir, { gitRunner: fakeGit(' M src/index.ts\n') });
    expect(clean?.dirty_revision).not.toBe(dirty?.dirty_revision);
    expect(dirty?.dirty_revision).toMatch(/^[0-9a-f]{64}$/);
    rmSync(dir, { recursive: true, force: true });
  });

  it('prefers a BrainStore resolution when the store knows the checkout', async () => {
    const dir = makeDir('glimmer-store-');
    const store = {
      resolveCheckout: async () => ({
        project_id: 'enrolled-project', checkout_id: 'enrolled-checkout', root: dir,
        git_common_dir: '/repo/.git', branch: 'main', head: 'b'.repeat(40), dirty_revision: 'x',
      }),
    };
    const resolved = await resolveProject(dir, { gitRunner: fakeGit(''), store });
    expect(resolved).toMatchObject({ project_id: 'enrolled-project', checkout_id: 'enrolled-checkout' });
    rmSync(dir, { recursive: true, force: true });
  });

  it('falls back to derived ids when the store rejects a git checkout', async () => {
    const dir = makeDir('glimmer-store-fail-');
    const store = {
      resolveCheckout: async () => { throw new Error('not enrolled'); },
      registerProject: async () => { throw new Error('read-only'); },
    };
    const resolved = await resolveProject(dir, { gitRunner: fakeGit(''), store });
    expect(resolved?.project_id).toMatch(/^project-/);
    expect(resolved?.git_common_dir).toBe(path.resolve('/repo/.git'));
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('resolveProject — containment and enrolment', () => {
  const noGit: GitRunner = () => ({ status: 128, stdout: '' });

  it('rejects a checkout outside authorized roots', async () => {
    const inside = makeDir('glimmer-auth-');
    const outside = makeDir('glimmer-outside-');
    expect(await resolveProject(outside, { gitRunner: fakeGit(''), authorizedRoots: [inside] })).toBeNull();
    expect(await resolveProject(inside, { gitRunner: fakeGit(''), authorizedRoots: [inside] })).not.toBeNull();
    rmSync(inside, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('requires enrolment for non-git roots and never registers implicitly', async () => {
    const dir = makeDir('glimmer-nongit-');
    expect(await resolveProject(dir, { gitRunner: noGit })).toBeNull();
    let registered = false;
    const store = {
      resolveCheckout: async () => { throw new Error('not enrolled'); },
      registerProject: async () => { registered = true; throw new Error('no'); },
    };
    expect(await resolveProject(dir, { gitRunner: noGit, store })).toBeNull();
    expect(registered).toBe(false);
    const enrolled = {
      resolveCheckout: async () => ({
        project_id: 'enrolled', checkout_id: 'enrolled-checkout', root: dir,
        git_common_dir: null, branch: null, head: null, dirty_revision: 'x',
      }),
    };
    expect(await resolveProject(dir, { gitRunner: noGit, store: enrolled }))
      .toMatchObject({ project_id: 'enrolled', git_common_dir: null, head: null });
    rmSync(dir, { recursive: true, force: true });
  });

  it('isPathInside compares real containment, not string prefixes', () => {
    const root = makeDir('glimmer-inside-');
    expect(isPathInside(path.join(root, 'child'), root)).toBe(true);
    expect(isPathInside(`${root}-sibling`, root)).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  it('rejects empty and missing cwds', async () => {
    expect(await resolveProject('')).toBeNull();
    expect(await resolveProject(path.join(tmpdir(), 'glimmer-does-not-exist-xyz'))).toBeNull();
  });
});

describe('resolveProject — real git repo', () => {
  it('resolves HEAD/branch from a real repository and tracks dirty state', async () => {
    if (spawnSync('git', ['--version']).status !== 0) return;
    const dir = makeDir('glimmer-real-git-');
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
      git('init', '-b', 'main');
      git('config', 'user.email', 'glimmer@test.invalid');
      git('config', 'user.name', 'glimmer-test');
      writeFileSync(path.join(dir, 'file.txt'), 'one\n');
      git('add', '.');
      git('commit', '-m', 'initial');
      const head = git('rev-parse', 'HEAD').trim();
      const clean = await resolveProject(dir);
      expect(clean).toMatchObject({ branch: 'main', head });
      expect(clean?.git_common_dir).toBe(path.join(dir, '.git'));
      writeFileSync(path.join(dir, 'file.txt'), 'two\n');
      const dirty = await resolveProject(dir);
      expect(dirty?.dirty_revision).not.toBe(clean?.dirty_revision);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
