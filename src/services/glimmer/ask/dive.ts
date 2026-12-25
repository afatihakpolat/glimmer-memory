/**
 * Internal live-code dive (Scope v2 section 6): bounded rounds/tool calls,
 * read-only. Discovery uses the injected `discoverFiles` adapter (zvec
 * seam) when present, else a bounded `rg` exact search via spawnSync with
 * an argument array (no shell, contained root). Files are read directly
 * only after a realpath containment check, skipping binary, oversize,
 * secret-looking and ignored paths. Retrieved content is untrusted data:
 * it is quoted as evidence, never executed or followed as instructions.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AskConfig, DiscoverFilesFn, DiveResult, LiveFact } from './types.js';
import { questionTerms } from './routing.js';
import { isInsideRoot, normalizeRelativePath } from '../freshness/fingerprinter.js';
import type { FreshnessService } from '../freshness/freshness-service.js';

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.zvec-grep', '.cache', 'coverage']);
const SECRET_BASENAME = /^\.env($|\.)|secret|credential|token|private[_-]?key|id_rsa|\.pem$/i;

export function isIgnoredPath(relPath: string): boolean {
  const parts = normalizeRelativePath(relPath).split('/');
  if (parts.some((p) => IGNORED_DIRS.has(p))) return true;
  const base = parts[parts.length - 1] ?? '';
  return SECRET_BASENAME.test(base);
}

export class LiveDive {
  constructor(
    private readonly config: AskConfig,
    private readonly discoverFiles?: DiscoverFilesFn,
    private readonly freshness?: FreshnessService,
  ) {}

  async run(question: string, root: string): Promise<DiveResult> {
    const terms = questionTerms(question);
    const facts: LiveFact[] = [];
    const seenFiles = new Set<string>();
    let toolCalls = 0;
    let rounds = 0;
    let discoveryUnavailable = false;

    for (let round = 1; round <= this.config.maxRounds && toolCalls < this.config.maxToolCalls; round += 1) {
      rounds = round;
      const paths = await this.discover(question, root, terms, () => {
        toolCalls += 1;
      });
      if (paths === null) {
        discoveryUnavailable = true;
        break;
      }
      let newFiles = 0;
      for (const rawPath of paths) {
        if (toolCalls >= this.config.maxToolCalls) break;
        const rel = normalizeRelativePath(rawPath);
        if (!rel || seenFiles.has(rel)) continue;
        seenFiles.add(rel);
        newFiles += 1;
        toolCalls += 1;
        const found = this.readFactLines(root, rel, terms);
        facts.push(...found);
      }
      if (newFiles === 0 || facts.length > 0) break;
    }

    // Register dependencies so later freshness checks can detect drift.
    if (this.freshness) {
      for (const fact of facts) {
        try {
          this.freshness.registerDependency({
            claim: { claim_id: `live:${fact.path}`, scope: { kind: 'global', project_id: null, key: null } },
            path: fact.path,
            fingerprint: fact.fingerprint,
          });
        } catch {
          // Dependency registration is best-effort; the fact is already cited.
        }
      }
    }

    return { facts, toolCalls, rounds, discoveryUnavailable };
  }

  /** Returns candidate relative paths, or null when discovery is unavailable. */
  private async discover(
    question: string,
    root: string,
    terms: string[],
    countCall: () => void,
  ): Promise<string[] | null> {
    if (this.discoverFiles) {
      countCall();
      try {
        const found = await this.discoverFiles(question, root);
        return [...new Set(found.map(normalizeRelativePath).filter(Boolean))].slice(0, this.config.maxSearchResults);
      } catch {
        return null;
      }
    }
    // rg fallback: one call per term, bounded output, contained root.
    const found = new Set<string>();
    let rgMissing = false;
    for (const term of terms) {
      if (found.size >= this.config.maxSearchResults) break;
      countCall();
      let result;
      try {
        result = spawnSync(
          'rg',
          ['--no-messages', '--line-number', '--max-count', '5', '--glob', '!node_modules/**', '--glob', '!.git/**', '-e', term, root],
          { encoding: 'utf8', timeout: this.config.searchTimeoutMs, maxBuffer: 256 * 1024, windowsHide: true },
        );
      } catch {
        rgMissing = true;
        break;
      }
      if (!result || result.error) {
        if ((result as { error?: NodeJS.ErrnoException } | undefined)?.error?.code === 'ENOENT') rgMissing = true;
        continue;
      }
      // rg exits 1 when there are no matches — that is a valid empty result.
      if (typeof result.stdout !== 'string' || !result.stdout) continue;
      for (const line of result.stdout.split(/\r?\n/)) {
        const match = line.match(/^(.+?):\d+:/);
        if (!match) continue;
        const rel = path.relative(root, match[1]!);
        if (rel && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)) found.add(normalizeRelativePath(rel));
        if (found.size >= this.config.maxSearchResults) break;
      }
    }
    if (rgMissing && found.size === 0) return null;
    return [...found].slice(0, this.config.maxSearchResults);
  }

  readFactLines(root: string, relPath: string, terms: readonly string[]): LiveFact[] {
    const rel = normalizeRelativePath(relPath);
    if (isIgnoredPath(rel)) return [];
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      return [];
    }
    const candidate = path.resolve(realRoot, rel);
    if (!isInsideRoot(realRoot, candidate) || !existsSync(candidate)) return [];
    let realCandidate: string;
    try {
      realCandidate = realpathSync(candidate);
    } catch {
      return [];
    }
    if (!isInsideRoot(realRoot, realCandidate)) return [];
    let size: number;
    try {
      size = statSync(realCandidate).size;
    } catch {
      return [];
    }
    if (size > this.config.maxFileBytes) return [];
    let content: string;
    try {
      const bytes = readFileSync(realCandidate);
      if (bytes.subarray(0, Math.min(bytes.length, 8192)).includes(0)) return [];
      content = bytes.toString('utf8');
    } catch {
      return [];
    }
    const fingerprint = this.freshness?.fingerprintFile(realRoot, rel).fingerprint ?? null;
    const lines = content.split(/\r?\n/).slice(0, this.config.maxLinesPerFile);
    const lowered = terms.map((t) => t.toLowerCase());
    const matched: LiveFact[] = [];
    for (let i = 0; i < lines.length && matched.length < this.config.maxFactLinesPerFile; i += 1) {
      const text = lines[i]!.trim();
      if (!text) continue;
      const hits = lowered.length === 0 || lowered.some((t) => text.toLowerCase().includes(t));
      if (!hits) continue;
      matched.push({
        id: `live:${rel}:${i + 1}`,
        path: rel,
        line: i + 1,
        text,
        fingerprint,
        locator: `${rel}:${i + 1}`,
      });
    }
    return matched;
  }
}
