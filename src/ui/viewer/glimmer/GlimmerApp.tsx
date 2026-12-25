import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { BarFrame, PlaceBottomBar } from '../components/Header';
import { useAppearance } from '../hooks/useAppearance';
import { useTheme } from '../hooks/useTheme';
import { fetchGlimmerStats, GlimmerApiError, type GlimmerStats } from './api';
import { AskPanel } from './AskPanel';
import { ClaimDetail } from './ClaimDetail';
import { ClaimsBrowser } from './ClaimsBrowser';
import { Overview } from './Overview';
import { ScopesView } from './ScopesView';
import { ErrorState, LoadingState } from './shared';

/** Glimmer's own pages and their addresses. Legacy addresses are not Glimmer routes: they redirect (below). */
export const GLIMMER_ROUTES = ['overview', 'claims', 'ask', 'scopes'] as const;
export type GlimmerRoute = (typeof GLIMMER_ROUTES)[number];

const ROUTE_WORDS: Record<GlimmerRoute, string> = {
  overview: 'Overview',
  claims: 'Claims',
  ask: 'Ask',
  scopes: 'Scopes',
};

export function glimmerHash(route: GlimmerRoute): string {
  return `#/glimmer/${route}`;
}

export function parseGlimmerRoute(hash: string): GlimmerRoute | null {
  const match = /^#\/glimmer\/(overview|claims|ask|scopes)$/.exec(hash);
  return match ? (match[1] as GlimmerRoute) : null;
}

type StatsState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; stats: GlimmerStats };

/**
 * The Glimmer dashboard shell (contract #5): its own hash routes and tabs, the shared viewer bar, and
 * one stats load feeding every page. A legacy hash (`#/sessions`, `#/settings`, …) in Glimmer mode is
 * history-replaced to `#/glimmer/overview` and never renders a legacy page — the LegacyViewer subtree
 * is not mounted here at all. Focus moves to the page heading on a route change, like the legacy shell.
 */
export function GlimmerApp() {
  // The reading palette/face/size are shared with the legacy viewer; apply them here too (no settings hooks).
  useTheme();
  useAppearance();

  const [route, setRoute] = useState<GlimmerRoute>(() => parseGlimmerRoute(window.location.hash) ?? 'overview');
  const [statsState, setStatsState] = useState<StatsState>({ phase: 'loading' });
  const [statsReloadKey, setStatsReloadKey] = useState(0);
  const [detailClaimId, setDetailClaimId] = useState<string | null>(null);

  // Every hash GlimmerApp sees — the initial address and each in-app hashchange — is resolved the
  // same way: a known Glimmer route shows its page; anything else (a legacy address such as
  // #/sessions or #/settings, the bare address, or an unknown #/glimmer/… subpath) is
  // history-replaced to the Glimmer overview, so Back does not bounce through an address that never
  // renders a legacy page here. Resolving in the hashchange handler itself (R2.1) covers the case
  // where the hash becomes legacy AFTER mount while the current route value does not change.
  useEffect(() => {
    const syncFromHash = () => {
      const parsed = parseGlimmerRoute(window.location.hash);
      if (parsed) {
        setRoute(parsed);
      } else {
        window.history.replaceState(window.history.state, '', glimmerHash('overview'));
        setRoute('overview');
      }
    };
    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, []);

  useEffect(() => {
    document.title = `${t(ROUTE_WORDS[route])} · Glimmer`;
  }, [route]);

  // A route change takes focus to the new page's heading (the legacy shell's rule), so the next Tab
  // starts in the page; the first render leaves focus where the browser put it.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shownRouteRef = useRef(route);
  useEffect(() => {
    if (shownRouteRef.current === route) return;
    shownRouteRef.current = route;
    headingRef.current?.focus({ preventScroll: true });
  }, [route]);

  useEffect(() => {
    const controller = new AbortController();
    setStatsState({ phase: 'loading' });
    fetchGlimmerStats(controller.signal)
      .then(stats => { if (!controller.signal.aborted) setStatsState({ phase: 'ready', stats }); })
      .catch(error => {
        if (!controller.signal.aborted) {
          setStatsState({
            phase: 'error',
            message: error instanceof GlimmerApiError ? error.message : t('Glimmer stats could not be loaded.'),
          });
        }
      });
    return () => controller.abort();
  }, [statsReloadKey]);

  const openClaim = useCallback((claimId: string) => {
    setDetailClaimId(claimId);
    if (parseGlimmerRoute(window.location.hash) !== 'claims') {
      window.location.hash = glimmerHash('claims');
    }
  }, []);
  const closeClaim = useCallback(() => setDetailClaimId(null), []);

  const heading = t(ROUTE_WORDS[route]);

  return (
    <>
      <BarFrame />
      <main className="mem-scroll" aria-label={t('Glimmer project memory')}>
        <div className="mem-page" style={{ display: 'grid', gap: '4px' }}>
          <header className="mem-pagehead" style={{ marginBottom: '8px' }}>
            <h1 ref={headingRef} className="mem-title" tabIndex={-1}>{heading}</h1>
            <p className="mem-leadtext">
              {t('Glimmer project memory — operator view across all scopes. Legacy Memory pages are hidden while Glimmer is on.')}
            </p>
          </header>

          <nav className="mem-tabs" aria-label={t('Glimmer views')}>
            {GLIMMER_ROUTES.map(tab => (
              <a
                key={tab}
                className="mem-tab"
                href={glimmerHash(tab)}
                aria-current={tab === route ? 'page' : undefined}
                onClick={event => {
                  if (tab === route && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                    event.preventDefault();
                  }
                }}
              >
                {t(ROUTE_WORDS[tab])}
              </a>
            ))}
          </nav>

          {statsState.phase === 'loading' && <LoadingState words={t('Loading Glimmer stats…')} />}
          {statsState.phase === 'error' && (
            <ErrorState
              title={t('Glimmer stats could not be loaded')}
              detail={statsState.message}
              onRetry={() => setStatsReloadKey(key => key + 1)}
            />
          )}
          {statsState.phase === 'ready' && route === 'overview' && (
            <Overview stats={statsState.stats} onOpenClaim={openClaim} />
          )}
          {statsState.phase === 'ready' && route === 'claims' && (
            <ClaimsBrowser
              stats={statsState.stats}
              detailClaimId={detailClaimId}
              onOpenClaim={openClaim}
              onCloseClaim={closeClaim}
            />
          )}
          {statsState.phase === 'ready' && route === 'ask' && <AskPanel stats={statsState.stats} />}
          {statsState.phase === 'ready' && route === 'scopes' && <ScopesView stats={statsState.stats} />}
        </div>
      </main>

      {/* A claim opened from Overview moves to the Claims route (openClaim sets the hash), so its
          drawer renders there; this covers the same-tick render before that route lands. */}
      {detailClaimId && route !== 'claims' && (
        <ClaimDetail claimId={detailClaimId} onClose={closeClaim} onOpenClaim={openClaim} />
      )}

      <PlaceBottomBar />
    </>
  );
}
