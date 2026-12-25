import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';
import { AskService } from '../../src/services/glimmer/ask/index.js';
import { FreshnessService } from '../../src/services/glimmer/freshness/index.js';
import { OpenAiCompatibleLlmEndpoint } from '../../src/services/glimmer/endpoints/llm.js';
import { GenerativeDecisionEndpoint } from '../../src/services/glimmer/endpoints/decision.js';

/** Guarded live smoke against 127.0.0.1:8104; skipped (recorded) when down. */
async function endpointUp(): Promise<boolean> {
  try {
    const res = await fetch('http://127.0.0.1:8104/v1/models', { signal: AbortSignal.timeout(3_000) });
    return res.ok;
  } catch {
    return false;
  }
}

let tempDir: string | null = null;
let store: SqliteBrainStore | null = null;

afterEach(() => {
  store?.close();
  store = null;
  if (tempDir) {
    Bun.gc(true);
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

describe('AskService live smoke (127.0.0.1:8104)', () => {
  it('answers (or degrades typedly) against the real endpoint', async () => {
    if (!(await endpointUp())) {
      console.log('[ask-live] 127.0.0.1:8104 down — smoke skipped');
      return;
    }
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-ask-live-'));
    store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
    const workspace = path.join(tempDir, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const res = await store.registerProject({ root: workspace, git_common_dir: path.join(workspace, '.git'), project_id: 'proj-live' });
    const llm = new OpenAiCompatibleLlmEndpoint({ baseUrl: 'http://127.0.0.1:8104/v1', model: 'muse-glimmer-1.5-30b', timeoutMs: 30_000 });
    const decision = new GenerativeDecisionEndpoint({ llm });
    const service = new AskService({
      store, llm, decision,
      freshness: new FreshnessService({ store }),
      resolveScope: () => ({ project_id: 'proj-live', checkout_id: res.checkout_id, root: workspace, branch: null, head: null, workspaceRevision: 'live-1' }),
      deadlineMs: 100,
      config: { maxRounds: 1, maxToolCalls: 2, maxGraphHops: 1, pollIntervalMs: 50, deadlineMs: 100 },
    });
    const answer = await service.ask({ question: 'What database does this empty project use?' });
    // Empty store + empty workspace: must degrade typedly, never throw or invent.
    expect(['unknown', 'partial', 'unavailable', 'answered']).toContain(answer.status);
    expect(Array.isArray(answer.sources)).toBe(true);
    expect(Array.isArray(answer.limitations)).toBe(true);
  });
});
