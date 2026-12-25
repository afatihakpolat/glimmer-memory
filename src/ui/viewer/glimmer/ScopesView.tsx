import React from 'react';
import { t } from '../../i18n';
import { formatCount } from '../utils/formatters';
import type { GlimmerStats } from './api';
import { labelOrRaw, SCOPE_KIND_LABELS } from './labels';
import { EmptyState } from './shared';

/**
 * The operator's scope registry (decision #4): every registered project and checkout the worker
 * knows, with each checkout's root / branch / head / dirty revision, plus the claim counts per scope
 * kind from stats. This listing is the operator view across scopes, deliberately distinct from the
 * fail-closed per-checkout visibility the ask path enforces server-side.
 */
export function ScopesView({ stats }: { stats: GlimmerStats }) {
  const scopeCounts = Object.entries(stats.claims.by_scope_kind)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  return (
    <div style={{ display: 'grid', gap: '18px' }}>
      <section aria-labelledby="glimmer-scope-counts-title" className="mem-panel" style={{ padding: '18px 20px' }}>
        <h2 id="glimmer-scope-counts-title" style={{ margin: '0 0 10px', fontSize: '16px' }}>{t('Claims per scope')}</h2>
        {scopeCounts.length === 0
          ? <p className="mem-meta" style={{ margin: 0 }}>{t('No claims yet.')}</p>
          : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: '8px 22px' }}>
              {scopeCounts.map(([kind, count]) => (
                <li key={kind} style={{ display: 'flex', gap: '8px', alignItems: 'baseline' }}>
                  <span>{labelOrRaw(SCOPE_KIND_LABELS, kind)}</span>
                  <span className="tabular" style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{formatCount(count)}</span>
                </li>
              ))}
            </ul>
          )}
      </section>

      {stats.projects.length === 0 && (
        <EmptyState
          title={t('No projects registered')}
          detail={t('Glimmer checkouts appear here once capture has run in a project on this worker.')}
        />
      )}

      {stats.projects.map((project, index) => (
        <section key={project.project_id} aria-labelledby={`glimmer-project-${index}`} className="mem-panel" style={{ padding: '18px 20px', overflowX: 'auto' }}>
          <h2 id={`glimmer-project-${index}`} style={{ margin: '0 0 4px', fontSize: '18px', overflowWrap: 'anywhere' }}>
            {project.project_id}
          </h2>
          <p className="mem-meta" style={{ margin: '0 0 12px', overflowWrap: 'anywhere' }}>{project.root}</p>
          {project.checkouts.length === 0 ? (
            <p className="mem-meta" style={{ margin: 0 }}>{t('No checkouts registered for this project.')}</p>
          ) : (
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: '560px' }}>
              <thead>
                <tr>
                  {[t('Root'), t('Branch'), t('Head'), t('Dirty revision'), t('Checkout ID')].map(word => (
                    <th key={word} scope="col" style={{
                      textAlign: 'left', padding: '8px 10px', borderBottom: '1px solid var(--color-border-primary)',
                      color: 'var(--color-text-secondary)', fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap',
                    }}>{word}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {project.checkouts.map(checkout => (
                  <tr key={checkout.checkout_id} style={{ borderBottom: '1px solid var(--color-border-secondary)' }}>
                    <td style={{ padding: '10px', overflowWrap: 'anywhere' }}>{checkout.root}</td>
                    <td style={{ padding: '10px', whiteSpace: 'nowrap' }}>{checkout.branch ?? t('detached')}</td>
                    <td style={{ padding: '10px', fontFamily: 'var(--font-terminal)', fontSize: '13px' }}>{checkout.head ?? '—'}</td>
                    <td style={{ padding: '10px', fontFamily: 'var(--font-terminal)', fontSize: '13px', overflowWrap: 'anywhere' }}>{checkout.dirty_revision ?? '—'}</td>
                    <td style={{ padding: '10px', fontFamily: 'var(--font-terminal)', fontSize: '12px', overflowWrap: 'anywhere' }}>{checkout.checkout_id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
    </div>
  );
}
