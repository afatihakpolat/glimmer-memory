import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import {
  ingestObservation, ingestSessionEnd, ingestSummarize, ingestUserPrompt,
  setIngestContext,
} from '../../src/services/worker/http/shared.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import {
  CaptureAccumulator, getCaptureCounters, resetCaptureAccumulator,
} from '../../src/services/glimmer/capture/accumulator.js';
import { captureUserPromptEvent } from '../../src/services/glimmer/capture/ingest.js';
import { setCaptureBrainStore } from '../../src/services/glimmer/capture/project-resolution.js';

const originalFlag = process.env.GLIMMER_PROJECT_MEMORY;
let tempRoot: string | undefined;
let store: SessionStore | undefined;

function enrolledStore() {
  return {
    resolveCheckout: async () => ({
      project_id: 'enrolled-project', checkout_id: 'enrolled-checkout', root: tempRoot!,
      git_common_dir: null, branch: null, head: null, dirty_revision: 'enrolled',
    }),
  };
}

beforeEach(() => {
  resetCaptureAccumulator();
  setCaptureBrainStore(undefined);
  tempRoot = mkdtempSync(path.join(tmpdir(), 'glimmer-ingest-'));
});

afterEach(() => {
  try { store?.close(); } catch { /* already closed */ }
  store = undefined;
  setCaptureBrainStore(undefined);
  resetCaptureAccumulator();
  if (originalFlag === undefined) delete process.env.GLIMMER_PROJECT_MEMORY;
  else process.env.GLIMMER_PROJECT_MEMORY = originalFlag;
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  tempRoot = undefined;
});

describe('shared.ts Glimmer interception', () => {
  it('flag ON: ingestObservation captures into RAM and never touches the legacy context', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    setCaptureBrainStore(enrolledStore() as never);
    let legacyTouched = false;
    setIngestContext({
      sessionManager: { queueObservation: () => { legacyTouched = true; return 1; } } as never,
      dbManager: { getSessionStore: () => { legacyTouched = true; throw new Error('legacy must not be touched'); } } as never,
      eventBroadcaster: {} as never,
    });
    const result = await ingestObservation({
      contentSessionId: 'glimmer-s1', toolName: 'bash', toolInput: { command: 'ls' },
      toolResponse: { stdout: 'ok' }, cwd: tempRoot, platformSource: 'opencode', toolUseId: 'call-1',
    });
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'glimmer_capture' });
    expect(legacyTouched).toBe(false);
    expect(getCaptureCounters().accepted).toBe(1);
  });

  it('flag ON: V2-style failure response is captured as a failure', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    setCaptureBrainStore(enrolledStore() as never);
    setIngestContext({
      sessionManager: {} as never,
      dbManager: { getSessionStore: () => { throw new Error('legacy must not be touched'); } } as never,
      eventBroadcaster: {} as never,
    });
    await ingestObservation({
      contentSessionId: 'glimmer-s2', toolName: 'bash', toolResponse: { is_error: true, error: 'nope' },
      cwd: tempRoot, platformSource: 'opencode', toolUseId: 'call-fail',
    });
    expect(getCaptureCounters().accepted).toBe(1);
  });

  it('flag ON: summarize and session-end suppress legacy work without a legacy context', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    setCaptureBrainStore(enrolledStore() as never);
    expect(await ingestSummarize({
      contentSessionId: 'glimmer-s3', platformSource: 'opencode',
      lastAssistantMessage: 'Done.', cwd: tempRoot,
    })).toEqual({ status: 'skipped', reason: 'glimmer_capture' });
    // No setIngestContext() call at all: the Glimmer path needs no legacy deps.
    expect(await ingestSessionEnd({ contentSessionId: 'glimmer-s3', platformSource: 'opencode', cwd: tempRoot }))
      .toEqual({ status: 'accepted' });
    expect(getCaptureCounters().flushed).toBe(1); // session_end flushed the buffer
  });

  it('flag ON: unresolved project is a counted drop, still never legacy', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    // No BrainStore: a plain temp dir is non-Git and unenrolled.
    setIngestContext({
      sessionManager: {} as never,
      dbManager: { getSessionStore: () => { throw new Error('legacy must not be touched'); } } as never,
      eventBroadcaster: {} as never,
    });
    const result = await ingestObservation({
      contentSessionId: 'glimmer-s4', toolName: 'bash', toolResponse: 'x', cwd: tempRoot, platformSource: 'opencode',
    });
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'glimmer_capture' });
    expect(getCaptureCounters().dropped).toBe(1);
    expect(getCaptureCounters().accepted).toBe(0);
  });

  it('flag ON: user prompt with no tool call is captured as an authenticated user message', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    setCaptureBrainStore(enrolledStore() as never);
    const handedOff: string[] = [];
    const result = await ingestUserPrompt(
      { contentSessionId: 'glimmer-s5', prompt: 'Use SQLite instead', cwd: tempRoot, platformSource: 'opencode' },
      { markHandedOff: () => handedOff.push('yes') },
    );
    expect(result).toEqual({ handled: true, captured: true });
    expect(handedOff).toEqual(['yes']);
    expect(getCaptureCounters().accepted).toBe(1);
  });

  it('flag OFF: legacy observation path runs unchanged', async () => {
    delete process.env.GLIMMER_PROJECT_MEMORY;
    tempRoot = mkdtempSync(path.join(tmpdir(), 'glimmer-legacy-'));
    const dataDir = path.join(tempRoot, 'data');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(dataDir, { recursive: true });
    store = new SessionStore(path.join(dataDir, 'claude-mem.db'));
    const queued: unknown[] = [];
    setIngestContext({
      sessionManager: { queueObservation: (_id: number, data: unknown) => { queued.push(data); return 1; } } as never,
      dbManager: { getSessionStore: () => store } as never,
      eventBroadcaster: { broadcastObservationQueued: () => {}, broadcastSummarizeQueued: () => {} } as never,
    });
    const result = await ingestObservation({
      contentSessionId: 'legacy-s1', toolName: 'Bash', toolInput: { command: 'ls' },
      toolResponse: { stdout: '' }, cwd: tempRoot, platformSource: 'claude',
    });
    expect(result.ok).toBe(true);
    expect(queued).toHaveLength(1);
    expect(getCaptureCounters().accepted).toBe(0);
  });

  it('R4.1: unresolved project records exactly one drop, on the injected accumulator only', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    // No BrainStore: plain temp dir is non-Git and unenrolled.
    const injected = new CaptureAccumulator();
    const singletonBefore = getCaptureCounters().dropped;
    const result = await captureUserPromptEvent(
      { contentSessionId: 'r41-s1', prompt: 'hello', cwd: tempRoot },
      { accumulator: injected },
    );
    expect(result).toEqual({ handled: true, captured: false, reason: 'unresolved_project' });
    expect(injected.getCounters().dropped).toBe(1);
    expect(getCaptureCounters().dropped).toBe(singletonBefore);
  });

  it('flag OFF: ingestUserPrompt reports unhandled so session-init does the legacy write', async () => {
    delete process.env.GLIMMER_PROJECT_MEMORY;
    expect(await ingestUserPrompt({ contentSessionId: 's', prompt: 'hi', cwd: tempRoot }))
      .toEqual({ handled: false, captured: false, reason: 'glimmer_disabled' });
  });
});
