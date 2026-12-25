/**
 * Read-only discovery probes (unit 22, contract §0). No restarts, no
 * kills, no writes outside temp files. Process ownership is read via
 * `Get-NetTCPConnection` / `Get-CimInstance` (read-only queries).
 */
import { spawnSync } from 'node:child_process';
import { McpClient, createZvecDiscoverFiles, isZvecError, extractResultPaths } from '../discovery/zvec.js';

export interface EndpointSnapshot { status: string; models: string[]; health?: string }

export async function snapshotEndpoint(baseUrl: string, healthUrl?: string): Promise<EndpointSnapshot> {
  try {
    const res = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { status: `HTTP ${res.status}`, models: [] };
    const payload = await res.json() as { data?: Array<{ id?: unknown }> };
    const models = (payload.data ?? []).map((m) => String(m.id ?? '?'));
    const snap: EndpointSnapshot = { status: `HTTP ${res.status}`, models };
    if (healthUrl) {
      try {
        const h = await fetch(healthUrl, { signal: AbortSignal.timeout(10_000) });
        if (h.ok) { const j = await h.json() as Record<string, unknown>; snap.health = `status=${j.status} busy=${j.busy} queue_capacity=${j.queue_capacity} active=${j.active} pending=${j.pending}`; }
        else snap.health = `HTTP ${h.status}`;
      } catch { snap.health = 'unreachable'; }
    }
    return snap;
  } catch { return { status: 'unreachable', models: [] }; }
}

export interface PortOwner { port: number; pid: string; name: string; parentPid: string; cmdline: string; ownerChain: string[] }

export function probePortOwner(port: number): PortOwner | { port: number; error: string } {
  const script = [
    `$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1`,
    `if (-not $c) { Write-Output 'NO_LISTENER'; exit 0 }`,
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"`,
    `Write-Output ("PID=$($c.OwningProcess)|NAME=$($p.Name)|PARENT=$($p.ParentProcessId)|CMD=$($p.CommandLine)")`,
    `$pp = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)" -ErrorAction SilentlyContinue`,
    `if ($pp) { Write-Output ("PARENT_PID=$($pp.ProcessId)|PARENT_NAME=$($pp.Name)|PARENT_CMD=$($pp.CommandLine)") }`,
  ].join('; ');
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
    const out = (r.stdout ?? '').trim();
    if (!out || out === 'NO_LISTENER') return { port, error: out || 'no_output' };
    const lines = out.split(/\r?\n/);
    const fields = new Map<string, string>();
    for (const line of lines) {
      for (const segment of line.split('|')) {
        const idx = segment.indexOf('=');
        if (idx > 0) fields.set(segment.slice(0, idx), segment.slice(idx + 1));
      }
    }
    if (!fields.has('PID')) return { port, error: 'unparseable' };
    const chain: string[] = [];
    if (fields.get('PARENT_NAME')) chain.push(`${fields.get('PARENT_NAME')} (PID ${fields.get('PARENT_PID')}) cmd: ${fields.get('PARENT_CMD') ?? ''}`);
    return {
      port,
      pid: fields.get('PID') ?? 'unknown', name: fields.get('NAME') ?? 'unknown',
      parentPid: fields.get('PARENT') ?? 'unknown', cmdline: fields.get('CMD') ?? '',
      ownerChain: chain,
    };
  } catch { return { port, error: 'probe_failed' }; }
}

export interface ZvecProbeResult {
  initialize: string; tools: string; search: string; rawHead: string; productionDiscover: string;
}

export async function probeZvec(root: string): Promise<ZvecProbeResult> {
  const client = new McpClient();
  try {
    const info = await client.initialize();
    const tools = await client.listTools();
    const tool = tools.find((t) => t.name === 'zvec_grep_search') ?? tools[0];
    const raw: unknown = await client.callTool(tool!.name, { root, query: 'DECISIONS_INSTRUCTION_TABLE_VERSION', limit: 20 });
    const text = typeof raw === 'object' && raw !== null && Array.isArray((raw as any).content)
      ? ((raw as any).content[0]?.text as string ?? '')
      : JSON.stringify(raw).slice(0, 2000);
    const discover = createZvecDiscoverFiles();
    let production = '';
    try {
      const found = await discover('DECISIONS_INSTRUCTION_TABLE_VERSION', root);
      production = `servedBy=zvec (no typed error), found=${JSON.stringify(found)}`;
    } catch (err) {
      production = `servedBy=typed-error code=${(err as any)?.code ?? 'untyped'} reason=${(err as any)?.reason ?? ''} isZvec=${isZvecError(err)}`;
    }
    return {
      initialize: `name=${info.name ?? '?'} version=${info.version ?? '?'}`,
      tools: tools.map((t) => t.name).join(', '),
      search: `served (no typed error); raw content text ${text.length} chars; first line: ${text.split('\n')[0] ?? ''}; extractedPaths=${JSON.stringify(extractResultPaths(raw))}`,
      rawHead: text.slice(0, 600).replace(/\s+/g, ' '),
      productionDiscover: production,
    };
  } catch (err: any) {
    return { initialize: 'FAILED', tools: '', search: `error code=${err?.code ?? 'untyped'}`, rawHead: '', productionDiscover: `error code=${err?.code ?? 'untyped'}` };
  }
}

/** Parse `#N path:line-line` headers from the daemon's markdown text. */
export function parseZvecMarkdownPaths(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^#\d+\s+(\S+?):\d+-\d+\s*$/.exec(line.trim());
    if (m) out.push(m[1]!.replace(/\\/g, '/'));
  }
  return [...new Set(out)];
}
