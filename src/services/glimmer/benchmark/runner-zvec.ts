/**
 * Zvec-vs-rg (unit 22): temp workspace with author-labelled relevant
 * sets. Zvec path = raw `tools/call` via the existing McpClient +
 * `benchmark` markdown-header parser (production
 * `createZvecDiscoverFiles` returns [] on the real daemon — §0).
 * The production discover result is recorded separately per query.
 * The temp workspace is indexed first with `zg --index --embedding
 * local/potion-code-16m-v2` (the MCP error's documented prerequisite);
 * if indexing fails, zvec rows are typed-error / empty (P/R failure,
 * never excluded). rg path = single-term `rg -l` scan, max 5 files.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { McpClient, createZvecDiscoverFiles, isZvecError } from '../discovery/zvec.js';
import { ZVEC_QUERIES, type ZvecQueryFixture } from './fixtures-zvec.js';
import { parseZvecMarkdownPaths } from './probes.js';
import { filePR } from './metrics.js';

export interface ZvecRow {
  id: string; query: string; expected: string[];
  zvecPredicted: string[]; zvecServedBy: string; zvecMs: number;
  zvecPrecision: number | null; zvecRecall: number | null;
  productionPredicted: string[]; productionServedBy: string;
  rgPredicted: string[]; rgMs: number; rgPrecision: number | null; rgRecall: number | null;
}

function rgScan(query: string, root: string): string[] {
  const terms = query.toLowerCase().split(/[^a-z0-9_-]+/).filter((t) => t.length > 3);
  const found = new Set<string>();
  for (const term of terms) {
    const result = spawnSync('rg', ['-l', '--no-messages', '--glob', '!node_modules/**', '--glob', '!.git/**', '-e', term, root], { encoding: 'utf8', timeout: 5_000, maxBuffer: 256 * 1024, windowsHide: true });
    if (result.error || typeof result.stdout !== 'string') continue;
    for (const line of result.stdout.split(/\r?\n/)) {
      const absolute = line.trim(); if (!absolute) continue;
      const rel = path.relative(root, absolute);
      if (rel && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)) found.add(rel.replace(/\\/g, '/'));
      if (found.size >= 5) break;
    }
    if (found.size >= 5) break;
  }
  return [...found].slice(0, 5);
}

export async function runZvecVsRg(queries: readonly ZvecQueryFixture[] = ZVEC_QUERIES): Promise<{ rows: ZvecRow[]; indexNote: string }> {
  const base = mkdtempSync(path.join(tmpdir(), 'bench-zvec-'));
  const root = path.join(base, 'ws');
  // One workspace for all queries (union of files); expected sets stay per-query.
  const allFiles = new Map<string, string>();
  for (const q of queries) for (const f of q.files) allFiles.set(f.path, f.content);
  for (const [rel, content] of allFiles) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  const indexRun = spawnSync('zg', ['--index', '--embedding', 'local/potion-code-16m-v2'], { cwd: root, encoding: 'utf8', timeout: 180_000, windowsHide: true });
  const indexNote = indexRun.error
    ? `zg --index FAILED: ${indexRun.error.message}`
    : `zg --index --embedding local/potion-code-16m-v2 exit=${indexRun.status} stdout=${(indexRun.stdout ?? '').trim().slice(0, 200)} stderr=${(indexRun.stderr ?? '').trim().slice(0, 200)}`;
  const client = new McpClient();
  const production = createZvecDiscoverFiles();
  const rows: ZvecRow[] = [];
  for (const q of queries) {
    let zvecPredicted: string[] = []; let zvecServedBy = 'not_attempted'; let zvecMs = 0;
    try {
      const tool = await client.searchTool();
      const t0 = Date.now();
      const raw: any = await client.callTool(tool.name, { root, query: q.query, limit: 20 });
      zvecMs = Date.now() - t0;
      if (raw?.isError === true) { zvecServedBy = 'typed-error (isError)'; zvecPredicted = []; }
      else {
        zvecServedBy = 'zvec';
        const text = Array.isArray(raw?.content) ? (raw.content[0]?.text ?? '') : '';
        // Daemon returns paths relative to the indexed root; for this
        // single-workspace index that is already workspace-relative.
        zvecPredicted = parseZvecMarkdownPaths(text);
      }
    } catch (err: any) {
      zvecServedBy = `typed-error code=${err?.code ?? 'untyped'} reason=${err?.reason ?? ''} isZvec=${isZvecError(err)}`;
      zvecPredicted = [];
    }
    let productionPredicted: string[] = []; let productionServedBy = 'not_attempted';
    try { productionPredicted = await production(q.query, root); productionServedBy = 'zvec'; }
    catch (err: any) { productionServedBy = `typed-error code=${err?.code ?? 'untyped'}`; }
    const t1 = Date.now(); const rgPredicted = rgScan(q.query, root); const rgMs = Date.now() - t1;
    const zp = filePR(zvecPredicted, q.expected); const rp = filePR(rgPredicted, q.expected);
    rows.push({ id: q.id, query: q.query, expected: q.expected, zvecPredicted, zvecServedBy, zvecMs, zvecPrecision: zp.precision, zvecRecall: zp.recall, productionPredicted, productionServedBy, rgPredicted, rgMs, rgPrecision: rp.precision, rgRecall: rp.recall });
  }
  return { rows, indexNote };
}
