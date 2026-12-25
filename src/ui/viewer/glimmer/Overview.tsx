import React, { useEffect, useState } from 'react';
import { t } from '../../i18n';
import { formatCount } from '../utils/formatters';
import {
  fetchGlimmerClaims, GlimmerApiError, type GlimmerClaimSummary, type GlimmerStats,
} from './api';
import { labelOrRaw, LIFECYCLE_STATE_LABELS, SCOPE_KIND_LABELS, TRUST_TIER_LABELS } from './labels';
import { ClaimBadges, EmptyState, ErrorState, LoadingState } from './shared';

type LoadState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; claims: GlimmerClaimSummary[] };

function errorWords(error: unknown): string {
  return error instanceof GlimmerApiError ? error.message : t('Glimmer project memory could not be reached.');
}

/** Top counts of one `by_*` map: highest first, ties on the word so the order is stable between loads. */
function topCounts(counts: Record<string, number>): Array<[string, number]> {
  return Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
}

function StatCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mem-panel" aria-label={title} style={{ padding: '18px 20px', minWidth: 0 }}>
      <h3 style={{ margin: '0 0 10px', fontSize: '14px', color: 'var(--color-text-secondary)', fontWeight: 600 }}>{title}</h3>
      {children}
    </section>
  );
}

/** Decision counters may nest one level (failures by code); flatten `group.code` so every counter shows. */
function flattenCounters(counters: Record<string, unknown>): Record<string, number> {
  const flat: Record<string, number> = {};
  for (const [key, value] of Object.entries(counters)) {
    if (typeof value === 'number') flat[key] = value;
    else if (value !== null && typeof value === 'object') {
      for (const [innerKey, innerValue] of Object.entries(value)) {
        if (typeof innerValue === 'number') flat[`${key}.${innerKey}`] = innerValue;
      }
    }
  }
  return flat;
}

function CountList({ counts, labels }: { counts: Record<string, number>; labels: Readonly<Record<string, string>> }) {
  const rows = topCounts(counts);
  if (!rows.length) return <p className="mem-meta" style={{ margin: 0 }}>{t('No claims yet.')}</p>;
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '6px' }}>
      {rows.map(([key, count]) => (
        <li key={key} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
          <span>{labelOrRaw(labels, key)}</span>
          <span className="tabular" style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCount(count)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Overview: the stats cards (total, by scope / trust / lifecycle, embedding coverage, stale count and,
 * when the worker reports them, decision counters) plus the ten most recently updated claims, each
 * opening its detail drawer in the Claims view.
 */
export function Overview({ stats, onOpenClaim }: { stats: GlimmerStats; onOpenClaim: (claimId: string) => void }) {
  const [recent, setRecent] = useState<LoadState>({ phase: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setRecent({ phase: 'loading' });
    fetchGlimmerClaims({ limit: 10, offset: 0 }, controller.signal)
      .then(page => { if (!controller.signal.aborted) setRecent({ phase: 'ready', claims: page.claims ?? [] }); })
      .catch(error => {
        if (!controller.signal.aborted) setRecent({ phase: 'error', message: errorWords(error) });
      });
    return () => controller.abort();
  }, [reloadKey]);

  const { embeddings, stale, decisions } = stats;
  const coverage = embeddings.covered + embeddings.missing > 0
    ? `${formatCount(embeddings.covered)} / ${formatCount(embeddings.covered + embeddings.missing)}`
    : '—';

  return (
    <div style={{ display: 'grid', gap: '18px' }}>
      <div
        style={{
          display: 'grid', gap: '14px',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
        }}
      >
        <StatCard title={t('Claims')}>
          <p style={{ margin: 0, fontSize: '34px', fontWeight: 575, lineHeight: 1.1 }}>{formatCount(stats.claims.total)}</p>
          <p className="mem-meta" style={{ margin: '6px 0 0' }}>{t('total claims across all scopes')}</p>
        </StatCard>
        <StatCard title={t('By scope')}>
          <CountList counts={stats.claims.by_scope_kind} labels={SCOPE_KIND_LABELS} />
        </StatCard>
        <StatCard title={t('By trust')}>
          <CountList counts={stats.claims.by_trust} labels={TRUST_TIER_LABELS} />
        </StatCard>
        <StatCard title={t('By lifecycle')}>
          <CountList counts={stats.claims.by_lifecycle} labels={LIFECYCLE_STATE_LABELS} />
        </StatCard>
        <StatCard title={t('Embeddings')}>
          <p style={{ margin: 0, fontSize: '22px', fontWeight: 575 }}>{coverage}</p>
          <p className="mem-meta" style={{ margin: '6px 0 0' }}>
            {t('covered')}
            {embeddings.model ? ` · ${embeddings.model}` : ''}
            {embeddings.missing > 0 ? ` · ${formatCount(embeddings.missing)} ${t('missing')}` : ''}
          </p>
        </StatCard>
        <StatCard title={t('Stale')}>
          <p style={{ margin: 0, fontSize: '22px', fontWeight: 575 }}>{formatCount(stale.ineligible_current)}</p>
          <p className="mem-meta" style={{ margin: '6px 0 0' }}>{t('current claims no longer eligible')}</p>
        </StatCard>
        {decisions && (
          <StatCard title={t('Decisions')}>
            <CountList counts={flattenCounters(decisions)} labels={{}} />
          </StatCard>
        )}
      </div>

      <section aria-labelledby="glimmer-recent-title">
        <h2 id="glimmer-recent-title" className="mem-section-title" style={{ marginBottom: '12px' }}>{t('Recent claims')}</h2>
        {recent.phase === 'loading' && <LoadingState words={t('Loading recent claims…')} />}
        {recent.phase === 'error' && (
          <ErrorState title={t('Recent claims could not be loaded')} detail={recent.message}
            onRetry={() => setReloadKey(key => key + 1)} />
        )}
        {recent.phase === 'ready' && recent.claims.length === 0 && (
          <EmptyState title={t('No claims yet')} detail={t('Claims saved by Glimmer project memory will appear here.')} />
        )}
        {recent.phase === 'ready' && recent.claims.length > 0 && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {recent.claims.map(claim => (
              <li key={claim.claim_id} style={{ borderBottom: '1px solid var(--color-border-secondary)' }}>
                <button
                  type="button"
                  onClick={() => onOpenClaim(claim.claim_id)}
                  style={{
                    display: 'grid', gap: '6px', width: '100%', padding: '14px 4px', border: 0, background: 'none',
                    color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
                  }}
                >
                  <span style={{ fontWeight: 560, overflowWrap: 'anywhere' }}>
                    {claim.subject} <span className="mem-meta">{claim.predicate}</span>
                  </span>
                  <span style={{ overflowWrap: 'anywhere' }}>{claim.statement}</span>
                  <ClaimBadges claim={claim} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
