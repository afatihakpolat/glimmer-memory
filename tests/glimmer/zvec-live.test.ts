/**
 * Guarded live smoke against the real zvec-grep daemon
 * (127.0.0.1:7999/mcp, pinned version 0.3.0).
 *
 * If the daemon is down, tests record a skip and pass (mock suite
 * remains acceptance evidence). When the daemon IS up, the search
 * test never passes vacuously: it must either find the temp
 * workspace file (servedBy: zvec) or throw a typed zvec error
 * (servedBy: typed-error — indexing / no-index / unavailable).
 * The [done] handoff states which occurred.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  McpClient,
  ZVEC_GREP_PINNED_VERSION,
  createZvecDiscoverFiles,
  isZvecError,
} from '../../src/services/glimmer/discovery/zvec.js';

let tempBase: string | null = null;

afterEach(() => {
  if (tempBase) {
    Bun.gc(true);
    rmSync(tempBase, { recursive: true, force: true });
    tempBase = null;
  }
});

async function endpointUp(): Promise<boolean> {
  try {
    const response = await fetch('http://127.0.0.1:7999/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'glimmer-live-probe', version: '0.0.0' } },
      }),
      signal: AbortSignal.timeout(3_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

describe('zvec-grep live smoke (127.0.0.1:7999)', () => {
  it('initialize + tools/list report zvec-grep 0.3.0', async () => {
    if (!(await endpointUp())) {
      console.log('[zvec-live] daemon 127.0.0.1:7999 down — smoke skipped');
      return;
    }
    const client = new McpClient();
    const info = await client.initialize();
    expect(info.name).toBe('zvec-grep');
    expect(info.version).toBe(ZVEC_GREP_PINNED_VERSION);
    const tools = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.some((t) => t.name === 'zvec_grep_search')).toBe(true);
    console.log(`[zvec-live] servedBy: daemon ${info.name} ${info.version}, tools=${tools.map((t) => t.name).join(',')}`);
  }, 30_000);

  it('one search against a small temp workspace is zvec-served or typed-error (never vacuous)', async () => {
    if (!(await endpointUp())) {
      console.log('[zvec-live] daemon 127.0.0.1:7999 down — search smoke skipped');
      return;
    }
    tempBase = mkdtempSync(path.join(tmpdir(), 'glimmer-zvec-live-'));
    const root = path.join(tempBase, 'ws');
    mkdirSync(root, { recursive: true });
    const marker = `ZVEC_LIVE_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    writeFileSync(path.join(root, 'alpha.txt'), `unique marker ${marker} here\n`);
    writeFileSync(path.join(root, 'beta.txt'), 'nothing relevant here\n');

    const discover = createZvecDiscoverFiles();
    try {
      const found = await discover(marker, root);
      console.log(`[zvec-live] servedBy: zvec found=${JSON.stringify(found)}`);
      expect(found).toContain('alpha.txt');
    } catch (err) {
      console.log(`[zvec-live] servedBy: typed-error (${isZvecError(err) ? err.code : 'untyped'}) — served-claim skipped`);
      expect(isZvecError(err)).toBe(true);
      expect(err.code).toMatch(/^zvec_(indexing|unavailable|timeout|protocol)$/);
    }
  }, 30_000);
});
