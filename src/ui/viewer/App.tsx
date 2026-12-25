import React from 'react';
import { t } from '../i18n';
import { LegacyViewer } from './components/legacy-viewer';
import { GlimmerApp } from './glimmer/GlimmerApp';
import { useGlimmerCapability } from './hooks/useGlimmerCapability';

/**
 * The viewer's root: it ONLY probes the Glimmer capability (`useGlimmerCapability`) and then mounts
 * exactly one subtree.
 *
 * - `unknown` (probe in flight): a neutral loading skeleton. Neither subtree is mounted, so no legacy
 *   hook (SSE, settings, pagination, memory search) runs and no legacy fetch starts, and no Glimmer
 *   fetch starts either — nothing flashes before the mode is decided.
 * - `glimmer`: the Glimmer dashboard (its own hash routes; legacy hashes redirect to its overview).
 * - `legacy`: the existing Memory viewer, extracted verbatim as `LegacyViewer` — its behavior,
 *   including when the capability is absent/false or the probe fails, is unchanged.
 */
export function App() {
  const capability = useGlimmerCapability();

  if (capability === 'glimmer') return <GlimmerApp />;
  if (capability === 'legacy') return <LegacyViewer />;

  return (
    <main className="mem-scroll" aria-label={t('Memory')}>
      <div className="mem-page" role="status" aria-busy="true">
        <span className="visually-hidden">{t('Loading…')}</span>
        <div className="mem-skeleton" aria-hidden="true">
          {[0, 1, 2].map(index => (
            <div key={index} className="mem-skeleton-row">
              <span className="mem-skeleton-mark" />
              <span className="mem-skeleton-body">
                <span className="mem-skeleton-line" />
                <span className="mem-skeleton-line mem-skeleton-line--short" />
              </span>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
