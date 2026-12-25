/**
 * Task 7 route + MCP integration:
 * - SessionRoutes W1: Glimmer init returns the glimmer ack and never calls
 *   the legacy DB/session manager.
 * - SearchRoutes W14: inject/semantic/rules return empty in Glimmer mode.
 * - POST /api/glimmer/ask: 503 typed unavailable when flag off.
 * - MCP subprocess smoke (built plugin/scripts/mcp-server.cjs, the method
 *   allowed when the registry is not importable in-process): Glimmer list
 *   contains only ask_project; flag-off list is the legacy registry.
 *   The MCP server is spawned under Node with an isolated HOME/data dir and
 *   a stub worker, so it cannot touch host ~/.claude-mem.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { resetGlimmerRuntimeForTests } from '../../src/services/glimmer/index.js';

const originalFlag = process.env.GLIMMER_PROJECT_MEMORY;
let base: string;
let repo: string;

function git(args: string[], cwd: string): void {
  const result = spawnSync('git', args, {
    cwd, encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@test.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@test.invalid', GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
}

async function listen(app: express.Express): Promise<{ server: ReturnType<express.Express['listen']>; port: number }> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return { server, port: (server.address() as { port: number }).port };
}

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'glimmer-routes-'));
  repo = path.join(base, 'repo');
  mkdirSync(repo, { recursive: true });
  git(['init', '-b', 'main'], repo);
});

afterEach(async () => {
  resetGlimmerRuntimeForTests();
  if (originalFlag === undefined) delete process.env.GLIMMER_PROJECT_MEMORY;
  else process.env.GLIMMER_PROJECT_MEMORY = originalFlag;
  Bun.gc(true);
  for (let attempt = 0; attempt < 5; attempt++) {
    try { rmSync(base, { recursive: true, force: true }); break; }
    catch { await new Promise((r) => setTimeout(r, 150)); }
  }
});

describe('SessionRoutes W1', () => {
  it('Glimmer init returns a glimmer ack without touching legacy session/prompt writes', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    process.env.GLIMMER_DATA_DIR = path.join(base, 'data');
    let legacyTouched = false;
    const dbManager = { getSessionStore: () => { legacyTouched = true; throw new Error('legacy DB must not be touched'); } };
    const sessionManager = { getSession: () => { legacyTouched = true; return undefined; } };
    const routes = new SessionRoutes(
      sessionManager as never, dbManager as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never,
    );
    const app = express();
    app.use(express.json());
    routes.setupRoutes(app);
    const { server, port } = await listen(app);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions/init`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentSessionId: 'glimmer-init-1', prompt: 'Use SQLite instead.', cwd: repo, platformSource: 'opencode' }),
      });
      expect(response.status).toBe(200);
      const body = await response.json() as Record<string, unknown>;
      expect(body.glimmer).toBe(true);
      expect(body.status).toBe('initialized');
      expect(typeof body.sessionDbId).toBe('number');
      expect(body.contextInjected).toBe(false);
      expect(legacyTouched).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('SearchRoutes W14 + ask endpoint', () => {
  function glimmerSearchRoutes(): SearchRoutes {
    return new SearchRoutes({
      getSessionStore: () => { throw new Error('legacy store must not be touched'); },
    } as never, null);
  }

  it('inject / semantic / rules return empty responses in Glimmer mode', async () => {
    process.env.GLIMMER_PROJECT_MEMORY = '1';
    const app = express();
    app.use(express.json());
    glimmerSearchRoutes().setupRoutes(app);
    const { server, port } = await listen(app);
    try {
      const inject = await fetch(`http://127.0.0.1:${port}/api/context/inject?project=demo`);
      expect(inject.status).toBe(200);
      expect(await inject.text()).toBe('');
      const semantic = await fetch(`http://127.0.0.1:${port}/api/context/semantic`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'database decision', project: 'demo' }),
      });
      expect(semantic.status).toBe(200);
      expect(await semantic.json()).toEqual({ context: '', count: 0 });
      const rules = await fetch(`http://127.0.0.1:${port}/api/context/rules`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'database', project: 'demo' }),
      });
      expect(rules.status).toBe(200);
      expect(await rules.json()).toEqual({ context: '', matchedRuleIds: [] });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('POST /api/glimmer/ask is typed unavailable (503) when the flag is off', async () => {
    delete process.env.GLIMMER_PROJECT_MEMORY;
    const app = express();
    app.use(express.json());
    glimmerSearchRoutes().setupRoutes(app);
    const { server, port } = await listen(app);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/glimmer/ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Which database?', cwd: repo }),
      });
      expect(response.status).toBe(503);
      const body = await response.json() as Record<string, unknown>;
      expect(body.status).toBe('unavailable');
      expect(body.sources).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('MCP subprocess smoke (built bundle)', () => {
  const bundle = path.join(process.cwd(), 'plugin', 'scripts', 'mcp-server.cjs');
  const LEGACY = ['search', 'timeline', 'get_observations', 'dumb_search', 'save_memory', 'get_tool_uses', 'get_transcript_segment'];

  async function withMcpClient(
    env: Record<string, string>, cwd: string,
    fn: (client: Client) => Promise<void>,
  ): Promise<void> {
    const home = path.join(base, `mcp-home-${Math.random().toString(36).slice(2)}`);
    mkdirSync(home, { recursive: true });
    const transport = new StdioClientTransport({
      command: 'node', args: [bundle], cwd, stderr: 'pipe',
      env: {
        ...process.env, ...env,
        HOME: home, USERPROFILE: home,
        APPDATA: path.join(home, 'AppData', 'Roaming'),
        LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
        CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
        CLAUDE_MEM_WORKER_AUTOSTART: 'false',
        CLAUDE_MEM_RUNTIME: 'worker',
      } as Record<string, string>,
    });
    transport.stderr?.on('data', () => {});
    const client = new Client({ name: 'glimmer-integration', version: '1' });
    try {
      await client.connect(transport);
      await fn(client);
    } finally {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
    }
  }

  it('Glimmer mode advertises only ask_project and refuses legacy tools', async () => {
    expect(existsSync(bundle)).toBe(true); // run `npm run build` first
    const stub = express();
    stub.use(express.json());
    stub.post('/api/glimmer/ask', (req, res) => {
      res.json({
        status: 'answered', answer: 'Selected: SQLite. Configured (live file): database_driver = "sqlite"',
        as_of: { checkout: 'stub', revision: 'rev-1' }, sources: [], limitations: [],
      });
    });
    const { server, port } = await listen(stub);
    try {
      await withMcpClient(
        { GLIMMER_PROJECT_MEMORY: '1', CLAUDE_MEM_WORKER_PORT: String(port), CLAUDE_MEM_WORKER_HOST: '127.0.0.1' },
        repo,
        async (client) => {
          const names = (await client.listTools()).tools.map((t) => t.name);
          expect(names).toEqual(['ask_project']);
          for (const legacy of LEGACY) expect(names).not.toContain(legacy);
          const called = await client.callTool({ name: 'ask_project', arguments: { question: 'Which database are we using and why?' } }) as CallToolResult;
          const text = called.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n');
          expect(JSON.parse(text).status).toBe('answered');
          const legacyCall = await client.callTool({ name: 'search', arguments: { query: 'database' } }) as CallToolResult;
          expect(legacyCall.isError).toBe(true);
          const legacyText = legacyCall.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n');
          expect(JSON.parse(legacyText).status).toBe('unavailable');
        },
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);

  it('flag off keeps the legacy registry and hides ask_project', async () => {
    expect(existsSync(bundle)).toBe(true);
    const env: Record<string, string> = { CLAUDE_MEM_WORKER_PORT: '1', CLAUDE_MEM_WORKER_HOST: '127.0.0.1' };
    delete env.GLIMMER_PROJECT_MEMORY;
    await withMcpClient(env, repo, async (client) => {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).not.toContain('ask_project');
      for (const legacy of LEGACY) expect(names).toContain(legacy);
    });
  }, 30_000);
});
