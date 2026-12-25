import { rmSync } from 'node:fs';
import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the Glimmer viewer checks.');

/**
 * Glimmer mode in the viewer (contract #5, unit 29): the capability probe on /api/health decides the
 * subtree. These checks stub /api/health + /api/glimmer/* on the shared compileBrowserFixture +
 * Bun.serve harness: overview counts, claims filtering + the detail drawer (Escape closes, focus
 * returns), the ask panel sending checkout_id (never a browser cwd), a legacy hash redirecting to
 * the Glimmer overview with no legacy fetch/stream at all, and the flag-off smoke proving the legacy
 * viewer is unchanged when the capability is absent.
 */

const PROJECT = 'glimmer-memory';
const CHECKOUT_ID = 'co-glimmer-1';

const claim = (overrides: Record<string, unknown>) => ({
  claim_id: 'claim-1',
  current_version_id: 'version-2',
  subject: PROJECT,
  predicate: 'uses',
  statement: 'Uses SqliteBrainStore for project memory.',
  value: 'SqliteBrainStore',
  trust_tier: 'solid',
  lifecycle: 'active',
  scope_kind: 'project',
  project_id: PROJECT,
  scope_key: PROJECT,
  updated_at: '2026-12-20T10:00:00.000Z',
  has_embedding: true,
  embedding_model: 'test-embedding-model',
  ...overrides,
});

const CLAIMS = [
  claim({}),
  claim({
    claim_id: 'claim-2', current_version_id: 'version-1', subject: 'worker', predicate: 'exposes',
    statement: 'Exposes the glimmer capability on /api/health.', value: 'true',
    trust_tier: 'confirmed', scope_kind: 'global', project_id: null, scope_key: null,
    has_embedding: false, embedding_model: null, updated_at: '2026-12-21T10:00:00.000Z',
  }),
  claim({
    claim_id: 'claim-3', current_version_id: 'version-1', subject: PROJECT, predicate: 'depends-on',
    statement: 'Old store placement before the move.', trust_tier: 'tentative', lifecycle: 'superseded',
    has_embedding: true,
  }),
];

const STATS = {
  claims: {
    total: 3,
    by_scope_kind: { global: 1, project: 2, branch: 0, checkout: 0, task: 0 },
    by_trust: { tentative: 1, solid: 1, confirmed: 1 },
    by_lifecycle: { active: 2, superseded: 1, invalidated: 0, rejected: 0, resolved: 0, archived: 0 },
  },
  projects: [{
    project_id: PROJECT,
    root: 'C:/repo/glimmer-memory',
    checkouts: [{
      checkout_id: CHECKOUT_ID, root: 'C:/repo/glimmer-memory',
      branch: 'feature/glimmer-project-memory', head: 'abc1234', dirty_revision: 'dirty-rev-1',
    }],
  }],
  embeddings: { model: 'test-embedding-model', covered: 2, missing: 1 },
  stale: { ineligible_current: 1 },
  decisions: { primary_ok: 2, fallback_ok: 1, primary_typed_fail_by_code: { timeout: 1 } },
};

const DETAIL = {
  claim: { ...CLAIMS[0], created_at: '2026-12-01T09:00:00.000Z' },
  versions: [
    {
      version_id: 'version-2', revision: 2, statement: 'Uses SqliteBrainStore for project memory.',
      value: 'SqliteBrainStore', trust_tier: 'solid', lifecycle: 'active',
      recorded_at: '2026-12-20T10:00:00.000Z', effective_from: '2026-12-20T10:00:00.000Z', effective_to: null,
    },
    {
      version_id: 'version-1', revision: 1, statement: 'Uses the old file store.',
      value: 'file-store', trust_tier: 'tentative', lifecycle: 'superseded',
      recorded_at: '2026-12-01T09:00:00.000Z', effective_from: '2026-12-01T09:00:00.000Z', effective_to: '2026-12-20T10:00:00.000Z',
    },
  ],
  evidence: [{
    evidence_id: 'evidence-1', kind: 'event',
    locator: 'event:evt-1:session:sess-1:3',
    digest: 'sha256:0123456789abcdef0123456789abcdef',
    actor: 'tool', observed_at: '2026-12-20T09:59:00.000Z',
  }],
  relations: [{
    relation_id: 'relation-1', kind: 'SUPERSEDES', direction: 'out',
    other_claim_id: 'claim-2', other_subject: 'worker',
    other_statement: 'Exposes the glimmer capability on /api/health.',
  }],
  dependencies: [{
    path: 'src/services/glimmer/store/sqlite-brain-store.ts',
    fingerprint: 'fp-0123456789abcdef0123', dependency_kind: 'file', symbol: null, config_key: null,
  }],
  eligibility: [{
    scope_kind: 'project', scope_key: PROJECT, eligible: true,
    checked_revision: '2', reason_code: 'committed', checked_at: '2026-12-20T10:01:00.000Z',
  }],
};

let cachedBundle: string | null = null;
function bundle(): string {
  cachedBundle ??= compileBrowserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { App } from './src/ui/viewer/App';
    import { ErrorBoundary } from './src/ui/viewer/components/ErrorBoundary';
    import { setStoredWelcomeDismissed } from './src/ui/viewer/components/WelcomeCard';
    setStoredWelcomeDismissed(true);
    createRoot(document.getElementById('root')).render(<ErrorBoundary withHeader><App /></ErrorBoundary>);
    fetch('/ready');
  `);
  return cachedBundle;
}

interface Harness {
  paths: string[];
  claimsParams: URLSearchParams[];
  askBodies: Array<Record<string, unknown>>;
}

async function until(page: DevToolsPage, expression: string, what: string, timeout = 9000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let ready = false;
    try {
      ready = Boolean(await page.evaluate(expression));
    } catch {
      // The page may still be navigating (no document.body yet): keep polling, do not fail early.
      ready = false;
    }
    if (ready) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

async function pressEscape(page: DevToolsPage) {
  for (const type of ['keyDown', 'keyUp'] as const) {
    await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  }
}

const setSelect = (selector: string, value: string) => `(() => {
  const select = ${selector};
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(value)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
  select.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

const setTextarea = (selector: string, value: string) => `(() => {
  const area = ${selector};
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, ${JSON.stringify(value)});
  area.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

async function withViewer(
  options: { glimmer: boolean | 'absent'; hash?: string },
  check: (page: DevToolsPage, harness: Harness) => Promise<void>,
) {
  const harness: Harness = { paths: [], claimsParams: [], askBodies: [] };
  const encoder = new TextEncoder();
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 0, async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    harness.paths.push(pathname);
    if (pathname === '/') return htmlResponse(readViewerTemplateHtml());
    if (pathname === '/viewer-bundle.js') return scriptResponse(bundle());
    if (pathname === '/ready') return new Response('ready');
    if (pathname === '/api/health') {
      if (options.glimmer === 'absent') return Response.json({ capabilities: { memorySearch: true } });
      return Response.json({ capabilities: { memorySearch: true, glimmerProjectMemory: options.glimmer } });
    }
    if (pathname === '/api/glimmer/stats') return Response.json(STATS);
    if (pathname === '/api/glimmer/claims') {
      harness.claimsParams.push(searchParams);
      const matches = (value: unknown, wanted: string | null) => wanted === null || String(value) === wanted;
      const rows = CLAIMS.filter(item =>
        matches(item.scope_kind, searchParams.get('scopeKind'))
        && matches(item.project_id, searchParams.get('projectId'))
        && matches(item.trust_tier, searchParams.get('trust'))
        && matches(item.lifecycle, searchParams.get('lifecycle'))
        && (!searchParams.get('predicate')
          || item.predicate.toLowerCase().includes(searchParams.get('predicate')!.toLowerCase()))
        && (!searchParams.get('q')
          || `${item.statement} ${item.subject}`.toLowerCase().includes(searchParams.get('q')!.toLowerCase())));
      const offset = Number(searchParams.get('offset') ?? 0);
      const limit = Number(searchParams.get('limit') ?? 50);
      return Response.json({ claims: rows.slice(offset, offset + limit), total: rows.length, limit, offset });
    }
    const detailMatch = /^\/api\/glimmer\/claims\/(.+)$/.exec(pathname);
    if (detailMatch) {
      return decodeURIComponent(detailMatch[1]) === 'claim-1'
        ? Response.json(DETAIL)
        : Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (pathname === '/api/glimmer/ask' && request.method === 'POST') {
      harness.askBodies.push(await request.json() as Record<string, unknown>);
      return Response.json({
        status: 'answered',
        answer: 'Glimmer uses SqliteBrainStore for project memory.',
        as_of: { checkout: CHECKOUT_ID, revision: 'abc1234' },
        sources: [{
          id: 'claim-1', kind: 'claim', locator: 'event:evt-1:session:sess-1:3',
          scope: { kind: 'project', project_id: PROJECT, key: PROJECT },
        }],
        limitations: ['Answers only from eligible current claims.'],
      });
    }
    if (pathname === '/stream') return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'initial_load', projects: [PROJECT] })}\n\n`));
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } });
    if (pathname === '/api/settings') return Response.json({ CLAUDE_MEM_PRO_PLAN: 'none' });
    if (pathname === '/api/projects') return Response.json({ projects: [PROJECT], sources: [], projectsBySource: {} });
    if (pathname === '/api/observations' || pathname === '/api/summaries' || pathname === '/api/prompts') {
      return Response.json({ items: [], hasMore: false });
    }
    if (pathname === '/api/sessions') return Response.json({ sessions: [], hasMore: false });
    return Response.json({});
  } });
  const url = new URL(`/${options.hash ?? ''}`, server.url).href;
  const chrome = launchChrome(url, {
    remoteDebugging: true, profilePrefix: 'claude-mem-glimmer-viewer-',
    extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'],
  });
  let page: DevToolsPage | undefined;
  try {
    page = await connectToPage(chrome, url);
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await check(page, harness);
  } finally {
    page?.close();
    try {
      await chrome.close();
    } catch {
      // Windows shim launchers (a google-chrome.exe that execs the real Chrome in a kill-on-close
      // job) can report "exited" before Chrome's profile files unlock; the kill already happened,
      // so retry the profile cleanup instead of failing an otherwise-passing check.
      await Bun.sleep(750);
      rmSync(chrome.profileDirectory, { recursive: true, force: true, maxRetries: 5 });
    }
    server.stop(true);
  }
}

const browserIt = chromeExecutablePath ? it : it.skip;
const bodyText = 'document.body.innerText';

browserIt('renders Glimmer overview counts and recent claims, with no legacy fetch or stream', async () => {
  await withViewer({ glimmer: true, hash: '#/glimmer/overview' }, async (page, harness) => {
    await until(page, `${bodyText}.includes('Uses SqliteBrainStore for project memory.')`, 'the recent claim');
    const facts = await page.evaluate(`({
      heading: document.querySelector('h1')?.textContent,
      text: ${bodyText},
      legacyTabs: !!document.querySelector('a[href="#/sessions"]'),
      toolbar: !!document.querySelector('.mem-toolbar'),
      glimmerNav: [...document.querySelectorAll('nav a')].map(link => link.getAttribute('href')),
    })`);
    expect(facts.heading).toBe('Overview');
    expect(facts.text).toContain('By trust');
    expect(facts.text).toContain('Confirmed');
    expect(facts.text).toContain('Superseded');
    expect(facts.text).toContain('2 / 3');
    expect(facts.text).toContain('primary_ok');
    expect(facts.text).toContain('primary_typed_fail_by_code.timeout');
    expect(facts.legacyTabs).toBe(false);
    expect(facts.toolbar).toBe(false);
    expect(facts.glimmerNav).toContain('#/glimmer/claims');
    // The legacy subtree never mounted: no SSE stream, no settings, no timeline pagination fetches.
    expect(harness.paths).not.toContain('/stream');
    expect(harness.paths).not.toContain('/api/settings');
    expect(harness.paths).not.toContain('/api/observations');
    expect(harness.paths).toContain('/api/glimmer/stats');
  });
}, 45_000);

browserIt('filters claims and opens the detail drawer, closing on Escape with focus returned', async () => {
  await withViewer({ glimmer: true, hash: '#/glimmer/claims' }, async (page, harness) => {
    await until(page, `${bodyText}.includes('Uses SqliteBrainStore for project memory.')`, 'the claims list');
    const trustSelect = 'document.querySelector(\'select[aria-label="Trust"]\')';
    await page.evaluate(setSelect(trustSelect, 'confirmed'));
    await until(page, `${bodyText}.includes('Exposes the glimmer capability on /api/health.')
      && !${bodyText}.includes('Uses SqliteBrainStore for project memory.')`, 'the trust-filtered list');
    expect(harness.claimsParams.at(-1)?.get('trust')).toBe('confirmed');

    await page.evaluate(setSelect(trustSelect, ''));
    await until(page, `${bodyText}.includes('Uses SqliteBrainStore for project memory.')`, 'the unfiltered list');
    const openButton = `Array.from(document.querySelectorAll('tbody button')).find(button => button.textContent.trim() === '${PROJECT}')`;
    await page.evaluate(`${openButton}.focus()`);
    await page.evaluate(`${openButton}.click()`);
    await until(page, `document.querySelector('[role="dialog"][aria-modal="true"]')?.textContent.includes('Uses the old file store.')`, 'the detail drawer versions');
    const drawer = await page.evaluate(`({
      text: document.querySelector('[role="dialog"]')?.textContent ?? '',
      focused: document.activeElement?.textContent ?? '',
    })`);
    expect(drawer.text).toContain('event:evt-1:session:sess-1:3');
    expect(drawer.text).toContain('sqlite-brain-store.ts');
    expect(drawer.text).toContain('SUPERSEDES');
    expect(drawer.text).toContain('committed');
    expect(drawer.focused).toContain('Close');

    await pressEscape(page);
    await until(page, `!document.querySelector('[role="dialog"]')`, 'the drawer to close');
    expect(await page.evaluate(`document.activeElement?.textContent.trim()`)).toBe(PROJECT);
  });
}, 45_000);

browserIt('asks with a server-issued checkout_id and renders status, answer, sources and limitations', async () => {
  await withViewer({ glimmer: true, hash: '#/glimmer/ask' }, async (page, harness) => {
    await until(page, `!!document.querySelector('select[aria-label="Checkout"] option[value="${CHECKOUT_ID}"]')`, 'the checkout options');
    await page.evaluate(setTextarea('document.querySelector(\'textarea[aria-label="Question"]\')', 'What store does Glimmer use?'));
    await page.evaluate(setSelect('document.querySelector(\'select[aria-label="Checkout"]\')', CHECKOUT_ID));
    await page.evaluate(setSelect('document.querySelector(\'select[aria-label="Mode"]\')', 'current'));
    await until(page, `!document.querySelector('button[type="submit"]')?.disabled`, 'the enabled submit');
    await page.evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.includes('Ask Glimmer')).click()`);
    await until(page, `${bodyText}.includes('Glimmer uses SqliteBrainStore for project memory.')`, 'the answer');
    expect(harness.askBodies).toEqual([expect.objectContaining({
      question: 'What store does Glimmer use?', checkout_id: CHECKOUT_ID, mode: 'current',
    })]);
    expect(harness.askBodies[0]).not.toHaveProperty('cwd');
    const text = await page.evaluate(bodyText);
    expect(text).toContain('Answered');
    expect(text).toContain('claim-1');
    expect(text).toContain('Answers only from eligible current claims.');
  });
}, 45_000);

browserIt('redirects a legacy hash to the Glimmer overview and never renders legacy content', async () => {
  await withViewer({ glimmer: true, hash: '#/sessions' }, async (page, harness) => {
    await until(page, `document.querySelector('h1')?.textContent === 'Overview'`, 'the Glimmer overview');
    expect(await page.evaluate('location.hash')).toBe('#/glimmer/overview');
    const text = await page.evaluate(bodyText);
    expect(text).not.toContain('Memory timeline');
    expect(await page.evaluate(`!!document.querySelector('.mem-toolbar')`)).toBe(false);
    expect(harness.paths).not.toContain('/stream');
    expect(harness.paths).not.toContain('/api/observations');
  });
}, 45_000);

browserIt('redirects a legacy hash set AFTER mount (in-app hashchange) to the Glimmer overview (R2.1)', async () => {
  await withViewer({ glimmer: true, hash: '#/glimmer/claims' }, async (page, harness) => {
    await until(page, `${bodyText}.includes('Uses SqliteBrainStore for project memory.')`, 'the claims list');
    expect(await page.evaluate('location.hash')).toBe('#/glimmer/claims');
    const pathsBefore = harness.paths.length;

    // The route value does not change through this path (hash becomes legacy in the same tab), so
    // the redirect must happen in the hashchange handler, not only on a route-change effect.
    await page.evaluate(`location.hash = '#/sessions'`);
    await until(page, `location.hash === '#/glimmer/overview' && document.querySelector('h1')?.textContent === 'Overview'`,
      'the in-app legacy hash to redirect');
    const afterLegacy = harness.paths.slice(pathsBefore);
    expect(afterLegacy).not.toContain('/stream');
    expect(afterLegacy).not.toContain('/api/observations');
    expect(await page.evaluate(bodyText)).not.toContain('Memory timeline');

    // An unknown Glimmer subpath is not a route either: same replace-redirect.
    await page.evaluate(`location.hash = '#/glimmer/bogus'`);
    await until(page, `location.hash === '#/glimmer/overview'`, 'the unknown subpath to redirect');
  });
}, 45_000);

browserIt('flag-off smoke: without the capability the legacy viewer renders unchanged and no Glimmer nav appears', async () => {
  await withViewer({ glimmer: 'absent' }, async page => {
    await until(page, `document.querySelector('.mem-tabs')?.textContent.includes('Timeline')`, 'the legacy tabs');
    expect(await page.evaluate(`document.querySelector('h1')?.textContent`)).toBe('Memory timeline');
    expect(await page.evaluate(`document.querySelectorAll('a[href^="#/glimmer/"]').length`)).toBe(0);
    expect(await page.evaluate(bodyText)).not.toContain('Operator view across all scopes');
  });
}, 45_000);

browserIt('renders the scopes registry with checkout root, branch, head and dirty revision', async () => {
  await withViewer({ glimmer: true, hash: '#/glimmer/scopes' }, async page => {
    await until(page, `${bodyText}.includes('feature/glimmer-project-memory')`, 'the scopes registry');
    const text = await page.evaluate(bodyText);
    expect(text).toContain('C:/repo/glimmer-memory');
    expect(text).toContain('abc1234');
    expect(text).toContain('dirty-rev-1');
    expect(text).toContain('Claims per scope');
  });
}, 45_000);
