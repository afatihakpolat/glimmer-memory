import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createCore,
  fetchSemanticForPrompt,
  glimmerProjectMemoryEnabled,
  semanticInjectionSettings,
} from '../../src/integrations/opencode-plugin/core.js';

const originalFetch = globalThis.fetch;
const originalFlag = process.env.GLIMMER_PROJECT_MEMORY;
const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
let tempDataDir: string;

beforeEach(() => {
  tempDataDir = mkdtempSync(join(tmpdir(), 'glimmer-core-'));
  process.env.CLAUDE_MEM_DATA_DIR = tempDataDir;
  writeFileSync(join(tempDataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_SEMANTIC_INJECT: 'true' }));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalFlag === undefined) delete process.env.GLIMMER_PROJECT_MEMORY;
  else process.env.GLIMMER_PROJECT_MEMORY = originalFlag;
  if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
  rmSync(tempDataDir, { recursive: true, force: true });
});

describe('core.ts Glimmer injection suppression', () => {
  it('semanticInjectionSettings pins injection off when GLIMMER_PROJECT_MEMORY is set', () => {
    expect(semanticInjectionSettings({ CLAUDE_MEM_SEMANTIC_INJECT: 'true', GLIMMER_PROJECT_MEMORY: '1' }).enabled)
      .toBe(false);
    expect(semanticInjectionSettings({ CLAUDE_MEM_SEMANTIC_INJECT: 'true' }).enabled).toBe(true);
  });

  it('memoryContext and semantic paths make no worker calls in Glimmer mode', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response('injected', { status: 200 });
    }) as unknown as typeof fetch;

    expect(glimmerProjectMemoryEnabled()).toBe(true);
    const core = createCore({ directory: '/repo' });
    expect(await core.memoryContext('s1')).toBeNull();
    core.primeSemanticContext('s1', 'A prompt long enough to trigger semantic recall');
    expect(await core.semanticContext('s1')).toBe('');
    expect(await fetchSemanticForPrompt('A prompt long enough to trigger semantic recall', '/repo',
      semanticInjectionSettings({ CLAUDE_MEM_SEMANTIC_INJECT: 'true' }), 'opencode')).toBe('');
    expect(calls).toBe(0);
  });

  it('injection stays enabled when the flag is off', async () => {
    delete process.env.GLIMMER_PROJECT_MEMORY;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response('recency', { status: 200 });
    }) as unknown as typeof fetch;
    expect(glimmerProjectMemoryEnabled()).toBe(false);
    expect(await createCore({ directory: '/repo' }).memoryContext('s1')).toBe('recency');
    expect(calls).toBe(1);
  });
});
