/**
 * Optional live smoke against the local 8104 endpoint. Guarded:
 * if the endpoint is down the test records a skip and passes without
 * making any inference call. Never sends secrets; synthetic prompts
 * only. This is the only brain test that touches the network.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FlushBatch } from '../../src/services/glimmer/capture/types.js';
import { BrainLoop } from '../../src/services/glimmer/brain/index.js';
import { GenerativeDecisionEndpoint } from '../../src/services/glimmer/endpoints/decision.js';
import { OpenAiCompatibleLlmEndpoint } from '../../src/services/glimmer/endpoints/llm.js';
import { SqliteBrainStore } from '../../src/services/glimmer/store/sqlite-brain-store.js';

const BASE_URL = 'http://127.0.0.1:8104/v1';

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

async function endpointUp(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const response = await fetch(`${BASE_URL}/models`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

describe('brain live smoke (127.0.0.1:8104)', () => {
  it('runs one synthetic batch end-to-end, or records a skip when down', async () => {
    if (!(await endpointUp())) {
      console.log('[brain-live] endpoint 127.0.0.1:8104 down — skipping live smoke');
      expect(true).toBe(true);
      return;
    }
    tempDir = mkdtempSync(path.join(tmpdir(), 'glimmer-brain-live-'));
    store = new SqliteBrainStore(path.join(tempDir, 'brain.db'));
    await store.registerProject({
      root: path.join(tempDir, 'project'),
      git_common_dir: path.join(tempDir, 'project', '.git'),
      project_id: 'proj-live-smoke',
    });
    const llm = new OpenAiCompatibleLlmEndpoint({
      baseUrl: BASE_URL, model: 'muse-glimmer-1.5-30b', timeoutMs: 60_000,
    });
    const decision = new GenerativeDecisionEndpoint({ llm, model: 'muse-glimmer-1.5-30b' });
    const loop = new BrainLoop({ store, decision, llm });
    const batch: FlushBatch = {
      project_id: 'proj-live-smoke',
      checkout_id: 'checkout-live-smoke',
      session_id: 'session-live-smoke',
      events: [{
        schema: 1,
        event_id: 'live-smoke-1',
        project_id: 'proj-live-smoke',
        checkout_id: 'checkout-live-smoke',
        head: null,
        workspace_revision: 1,
        session_id: 'session-live-smoke',
        sequence: 1,
        agent: 'opencode',
        actor: 'user',
        kind: 'user_message',
        observed_at: new Date().toISOString(),
        content: 'Decision: the live smoke project uses JSON for its API responses.',
      }],
      reason: 'manual',
      flushed_at: new Date().toISOString(),
    };
    const outcome = await loop.processFlushBatch(batch);
    // The live model may ignore/drop the synthetic event; the contract
    // under test is that the loop degrades typedly and never throws.
    expect(typeof outcome.committed).toBe('number');
    expect(typeof outcome.reinforced).toBe('number');
    expect(typeof outcome.conflicts).toBe('number');
    expect(outcome.dropped).toBeTypeOf('object');
    console.log(`[brain-live] outcome committed=${outcome.committed} reinforced=${outcome.reinforced} conflicts=${outcome.conflicts} dropped=${JSON.stringify(outcome.dropped)}`);
  }, 120_000);
});
