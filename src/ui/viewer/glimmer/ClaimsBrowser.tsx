import React, { useEffect, useMemo, useState } from 'react';
import { interpolate, t } from '../../i18n';
import { formatCount } from '../utils/formatters';
import {
  fetchGlimmerClaims, GlimmerApiError, type GlimmerClaimSummary, type GlimmerStats,
} from './api';
import { ClaimDetail } from './ClaimDetail';
import {
  LIFECYCLE_STATES, LIFECYCLE_STATE_LABELS, SCOPE_KINDS, SCOPE_KIND_LABELS,
  TRUST_TIERS, TRUST_TIER_LABELS,
} from './labels';
import { EmbeddingDot, EmptyState, ErrorState, LifecycleChip, ScopeChip, TrustChip } from './shared';

const PAGE_SIZE = 50;

type LoadState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; claims: GlimmerClaimSummary[]; total: number };

const fieldStyle: React.CSSProperties = {
  display: 'grid', gap: '6px', minWidth: 0, fontSize: '13px', fontWeight: 600,
  color: 'var(--color-text-primary)',
};
const controlStyle: React.CSSProperties = {
  width: '100%', minWidth: 0, minHeight: '44px', padding: '8px 10px',
  border: '1px solid var(--color-border-control)', borderRadius: '8px',
  background: 'var(--color-bg-card)', color: 'var(--color-text-primary)', font: 'inherit', fontWeight: 400,
};
const selectStyle: React.CSSProperties = { ...controlStyle, paddingRight: '32px' };

/**
 * The claims browser (operator view, decision #4): exact-match filters on the stored scope / project /
 * trust / lifecycle, a substring Predicate filter (claim type is validated at write time but never
 * persisted, so there is deliberately no type filter) and free text. Rows are buttons: activating one
 * opens the claim detail drawer.
 */
export function ClaimsBrowser({
  stats, detailClaimId, onOpenClaim, onCloseClaim,
}: {
  stats: GlimmerStats;
  detailClaimId: string | null;
  onOpenClaim: (claimId: string) => void;
  onCloseClaim: () => void;
}) {
  const [scopeKind, setScopeKind] = useState('');
  const [projectId, setProjectId] = useState('');
  const [trust, setTrust] = useState('');
  const [lifecycle, setLifecycle] = useState('');
  const [predicate, setPredicate] = useState('');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

  const filters = useMemo(() => ({
    scopeKind, projectId, trust, lifecycle, predicate, q, limit: PAGE_SIZE, offset,
  }), [scopeKind, projectId, trust, lifecycle, predicate, q, offset]);

  useEffect(() => {
    const controller = new AbortController();
    setState({ phase: 'loading' });
    fetchGlimmerClaims(filters, controller.signal)
      .then(page => {
        if (!controller.signal.aborted) {
          setState({ phase: 'ready', claims: page.claims ?? [], total: page.total ?? (page.claims?.length ?? 0) });
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setState({
            phase: 'error',
            message: error instanceof GlimmerApiError ? error.message : t('Claims could not be loaded.'),
          });
        }
      });
    return () => controller.abort();
  }, [filters, reloadKey]);

  const resetPage = (apply: () => void) => () => {
    setOffset(0);
    apply();
  };
  const total = state.phase === 'ready' ? state.total : 0;
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <form
        aria-label={t('Filter claims')}
        style={{
          display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(170px, 100%), 1fr))',
        }}
        onSubmit={event => event.preventDefault()}
      >
        <label style={fieldStyle}>
          {t('Scope')}
          <select aria-label={t('Scope')} className="mem-select" style={selectStyle} value={scopeKind}
            onChange={event => resetPage(() => setScopeKind(event.target.value))()}>
            <option value="">{t('All scopes')}</option>
            {SCOPE_KINDS.map(kind => <option key={kind} value={kind}>{SCOPE_KIND_LABELS[kind]}</option>)}
          </select>
        </label>
        <label style={fieldStyle}>
          {t('Project')}
          <select aria-label={t('Project')} className="mem-select" style={selectStyle} value={projectId}
            onChange={event => resetPage(() => setProjectId(event.target.value))()}>
            <option value="">{t('All projects')}</option>
            {stats.projects.map(project => (
              <option key={project.project_id} value={project.project_id}>{project.project_id}</option>
            ))}
          </select>
        </label>
        <label style={fieldStyle}>
          {t('Trust')}
          <select aria-label={t('Trust')} className="mem-select" style={selectStyle} value={trust}
            onChange={event => resetPage(() => setTrust(event.target.value))()}>
            <option value="">{t('All trust')}</option>
            {TRUST_TIERS.map(tier => <option key={tier} value={tier}>{TRUST_TIER_LABELS[tier]}</option>)}
          </select>
        </label>
        <label style={fieldStyle}>
          {t('Lifecycle')}
          <select aria-label={t('Lifecycle')} className="mem-select" style={selectStyle} value={lifecycle}
            onChange={event => resetPage(() => setLifecycle(event.target.value))()}>
            <option value="">{t('All lifecycle')}</option>
            {LIFECYCLE_STATES.map(stateName => (
              <option key={stateName} value={stateName}>{LIFECYCLE_STATE_LABELS[stateName]}</option>
            ))}
          </select>
        </label>
        <label style={fieldStyle}>
          {t('Predicate contains')}
          <input aria-label={t('Predicate contains')} type="search" style={controlStyle} value={predicate}
            placeholder={t('e.g. uses')}
            onChange={event => resetPage(() => setPredicate(event.target.value))()} />
        </label>
        <label style={fieldStyle}>
          {t('Search claims')}
          <input aria-label={t('Search claims')} type="search" style={controlStyle} value={q}
            placeholder={t('Statement or subject…')}
            onChange={event => resetPage(() => setQ(event.target.value))()} />
        </label>
      </form>

      {state.phase === 'loading' && <p role="status" className="mem-meta">{t('Loading claims…')}</p>}
      {state.phase === 'error' && (
        <ErrorState title={t('Claims could not be loaded')} detail={state.message}
          onRetry={() => setReloadKey(key => key + 1)} />
      )}
      {state.phase === 'ready' && state.claims.length === 0 && (
        <EmptyState title={t('No claims match')}
          detail={t('Try widening the filters above.')} />
      )}
      {state.phase === 'ready' && state.claims.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: '640px' }}>
            <thead>
              <tr>
                {[t('Subject'), t('Predicate'), t('Statement'), t('Trust'), t('Lifecycle'), t('Scope'), t('Embedding')].map(word => (
                  <th key={word} scope="col" style={{
                    textAlign: 'left', padding: '8px 10px', borderBottom: '1px solid var(--color-border-primary)',
                    color: 'var(--color-text-secondary)', fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap',
                  }}>{word}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {state.claims.map(claim => (
                <tr key={claim.claim_id} style={{ borderBottom: '1px solid var(--color-border-secondary)' }}>
                  <td style={{ padding: '10px', verticalAlign: 'top' }}>
                    <button
                      type="button"
                      className="mem-textbtn"
                      style={{ padding: '2px 0', minHeight: 'auto', justifyContent: 'flex-start', textAlign: 'left', fontWeight: 570 }}
                      onClick={() => onOpenClaim(claim.claim_id)}
                    >
                      {claim.subject}
                    </button>
                  </td>
                  <td style={{ padding: '10px', verticalAlign: 'top', whiteSpace: 'nowrap' }}>{claim.predicate}</td>
                  <td style={{ padding: '10px', verticalAlign: 'top', overflowWrap: 'anywhere' }}>{claim.statement}</td>
                  <td style={{ padding: '10px', verticalAlign: 'top' }}><TrustChip value={claim.trust_tier} /></td>
                  <td style={{ padding: '10px', verticalAlign: 'top' }}><LifecycleChip value={claim.lifecycle} /></td>
                  <td style={{ padding: '10px', verticalAlign: 'top' }}>
                    <ScopeChip kind={claim.scope_kind} projectId={claim.project_id} scopeKey={claim.scope_key} />
                  </td>
                  <td style={{ padding: '10px', verticalAlign: 'top' }}>
                    <EmbeddingDot hasEmbedding={claim.has_embedding} model={claim.embedding_model} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav aria-label={t('Claims pages')} style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <button type="button" className="mem-btn" disabled={offset <= 0 || state.phase !== 'ready'}
          onClick={() => setOffset(value => Math.max(0, value - PAGE_SIZE))}>
          {t('Previous')}
        </button>
        <span className="mem-meta" role="status">
          {interpolate(t('{total} claims · page {page} of {pages}'), {
            total: formatCount(total), page: String(page), pages: String(pageCount),
          })}
        </span>
        <button type="button" className="mem-btn" disabled={state.phase !== 'ready' || offset + PAGE_SIZE >= total}
          onClick={() => setOffset(value => value + PAGE_SIZE)}>
          {t('Next')}
        </button>
      </nav>

      {detailClaimId && (
        <ClaimDetail claimId={detailClaimId} onClose={onCloseClaim} onOpenClaim={onOpenClaim} />
      )}
    </div>
  );
}
