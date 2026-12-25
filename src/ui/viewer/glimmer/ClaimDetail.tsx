import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import {
  fetchGlimmerClaimDetail, GlimmerApiError, type GlimmerClaimDetail as GlimmerClaimDetailData,
} from './api';
import { labelOrRaw, SCOPE_KIND_LABELS } from './labels';
import { ClaimBadges, Digest, ErrorState, formatWhen } from './shared';

/** An empty drawer section as one muted line, not a full empty-state panel. */
function NoneRecorded() {
  return <p className="mem-meta" style={{ margin: 0 }}>{t('None recorded.')}</p>;
}

type LoadState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; detail: GlimmerClaimDetailData };

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ display: 'grid', gap: '8px' }}>
      <h3 style={{ margin: '14px 0 0', fontSize: '15px' }}>{title}</h3>
      {children}
    </section>
  );
}

function MetaGrid({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl style={{
      display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))',
      gap: '10px 18px', margin: 0,
    }}>
      {rows.map(([term, value]) => (
        <div key={term} style={{ minWidth: 0 }}>
          <dt className="mem-meta" style={{ fontSize: '12px' }}>{term}</dt>
          <dd style={{ margin: '2px 0 0', overflowWrap: 'anywhere' }}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * One claim's detail in a modal drawer: statement, scope/trust/lifecycle/embedding meta, the versions
 * timeline, evidence locators+digests, in/out relations, file dependencies and eligibility rows.
 * Escape (or the backdrop / Close) dismisses it and focus returns to the row that opened it.
 */
export function ClaimDetail({
  claimId, onClose, onOpenClaim,
}: {
  claimId: string;
  onClose: () => void;
  onOpenClaim?: (claimId: string) => void;
}) {
  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<Element | null>(null);

  useEffect(() => {
    returnFocusRef.current = document.activeElement;
    closeRef.current?.focus();
    return () => {
      const target = returnFocusRef.current;
      if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setState({ phase: 'loading' });
    fetchGlimmerClaimDetail(claimId, controller.signal)
      .then(detail => { if (!controller.signal.aborted) setState({ phase: 'ready', detail }); })
      .catch(error => {
        if (controller.signal.aborted) return;
        setState({
          phase: 'error',
          message: error instanceof GlimmerApiError ? error.message : t('That claim could not be loaded.'),
        });
      });
    return () => controller.abort();
  }, [claimId, reloadKey]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const drawer = drawerRef.current;
      if (!drawer) return;
      const focusable = Array.from(
        drawer.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      ).filter(element => element.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const detail = state.phase === 'ready' ? state.detail : null;
  const heading = detail ? `${detail.claim.subject} ${detail.claim.predicate}` : t('Claim detail');

  return (
    <div
      className="glimmer-drawer-backdrop"
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      style={{
        position: 'fixed', inset: 0, zIndex: 90, background: 'rgb(0 0 0 / .45)',
        display: 'flex', justifyContent: 'flex-end',
      }}
    >
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="glimmer-claim-detail-title"
        style={{
          width: 'min(640px, 100vw)', height: '100dvh', overflowY: 'auto',
          background: 'var(--color-bg-card)', color: 'var(--color-text-primary)',
          borderLeft: '1px solid var(--color-border-primary)', padding: '22px 24px 40px',
          boxShadow: '-12px 0 32px rgb(0 0 0 / .28)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '14px', justifyContent: 'space-between' }}>
          <h2 id="glimmer-claim-detail-title" style={{ margin: 0, fontSize: '22px', overflowWrap: 'anywhere' }}>{heading}</h2>
          <button ref={closeRef} type="button" className="mem-btn" onClick={onClose} style={{ flex: 'none' }}>
            {t('Close')}
          </button>
        </div>

        {state.phase === 'loading' && (
          <p role="status" className="mem-meta" style={{ marginTop: '18px' }}>{t('Loading claim…')}</p>
        )}
        {state.phase === 'error' && (
          <div style={{ marginTop: '18px' }}>
            <ErrorState title={t('This claim could not be loaded')} detail={state.message}
              onRetry={() => setReloadKey(key => key + 1)} />
          </div>
        )}

        {detail && (
          <div style={{ display: 'grid', gap: '6px', marginTop: '14px' }}>
            <p style={{ margin: 0, fontSize: '17px', lineHeight: 1.5, overflowWrap: 'anywhere' }}>{detail.claim.statement}</p>
            {detail.claim.value && <p className="mem-meta" style={{ margin: 0, overflowWrap: 'anywhere' }}>{detail.claim.value}</p>}
            <div style={{ marginTop: '8px' }}>
              <ClaimBadges claim={detail.claim} />
            </div>
            <div style={{ marginTop: '10px' }}>
              <MetaGrid rows={[
                [t('Scope'), [labelOrRaw(SCOPE_KIND_LABELS, detail.claim.scope_kind), ...new Set([detail.claim.scope_key, detail.claim.project_id].filter((part): part is string => Boolean(part)))].join(' · ')],
                [t('Claim ID'), <span style={{ fontFamily: 'var(--font-terminal)', fontSize: '12px' }}>{detail.claim.claim_id}</span>],
                [t('Current version'), detail.claim.current_version_id ?? '—'],
                [t('Created'), formatWhen(detail.claim.created_at)],
                [t('Updated'), formatWhen(detail.claim.updated_at)],
                [t('Embedding model'), detail.claim.embedding_model ?? '—'],
              ]} />
            </div>

            <Section title={t('Versions')}>
              {detail.versions.length === 0
                ? <NoneRecorded />
                : (
                  <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '10px' }}>
                    {detail.versions.map(version => (
                      <li key={version.version_id} style={{ borderLeft: '2px solid var(--color-border-primary)', paddingLeft: '12px' }}>
                        <p style={{ margin: 0, overflowWrap: 'anywhere' }}>
                          <strong>{t('Revision')} {version.revision}</strong> — {version.statement}
                        </p>
                        <p className="mem-meta" style={{ margin: '4px 0 0', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                          <span>{formatWhen(version.recorded_at)}</span>
                          <span>{version.trust_tier}</span>
                          <span>{version.lifecycle}</span>
                          {version.effective_from && <span>{t('from')} {formatWhen(version.effective_from)}</span>}
                          {version.effective_to && <span>{t('to')} {formatWhen(version.effective_to)}</span>}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
            </Section>

            <Section title={t('Evidence')}>
              {detail.evidence.length === 0
                ? <NoneRecorded />
                : (
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
                    {detail.evidence.map(item => (
                      <li key={item.evidence_id} style={{ display: 'grid', gap: '2px' }}>
                        <span style={{ fontFamily: 'var(--font-terminal)', fontSize: '13px', overflowWrap: 'anywhere' }}>
                          {item.locator}
                        </span>
                        <span className="mem-meta" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                          <span>{item.kind}</span>
                          <span>{item.actor}</span>
                          <span>{formatWhen(item.observed_at)}</span>
                        </span>
                        <Digest value={item.digest} />
                      </li>
                    ))}
                  </ul>
                )}
            </Section>

            <Section title={t('Relations')}>
              {detail.relations.length === 0
                ? <NoneRecorded />
                : (
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
                    {detail.relations.map(relation => (
                      <li key={relation.relation_id} style={{ display: 'grid', gap: '2px' }}>
                        <span className="mem-meta">
                          {relation.kind} · {relation.direction === 'out' ? t('outgoing') : t('incoming')}
                        </span>
                        {onOpenClaim ? (
                          <button
                            type="button"
                            className="mem-textbtn"
                            style={{ justifyContent: 'flex-start', padding: '2px 0', minHeight: 'auto', textAlign: 'left' }}
                            onClick={() => onOpenClaim(relation.other_claim_id)}
                          >
                            {relation.other_subject} — {relation.other_statement}
                          </button>
                        ) : (
                          <span style={{ overflowWrap: 'anywhere' }}>{relation.other_subject} — {relation.other_statement}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
            </Section>

            <Section title={t('Dependencies')}>
              {detail.dependencies.length === 0
                ? <NoneRecorded />
                : (
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
                    {detail.dependencies.map((dependency, index) => (
                      <li key={`${dependency.path}-${dependency.fingerprint}-${index}`} style={{ display: 'grid', gap: '2px' }}>
                        <span style={{ fontFamily: 'var(--font-terminal)', fontSize: '13px', overflowWrap: 'anywhere' }}>
                          {dependency.path}{dependency.symbol ? ` · ${dependency.symbol}` : ''}
                        </span>
                        <span className="mem-meta" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                          <span>{dependency.dependency_kind}</span>
                          {dependency.config_key && <span>{dependency.config_key}</span>}
                          <Digest value={dependency.fingerprint} />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
            </Section>

            <Section title={t('Eligibility')}>
              {detail.eligibility.length === 0
                ? <NoneRecorded />
                : (
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
                    {detail.eligibility.map((row, index) => (
                      <li key={`${row.scope_kind}-${row.scope_key ?? ''}-${index}`}>
                        <span className="mem-meta">
                          {labelOrRaw(SCOPE_KIND_LABELS, row.scope_kind)}
                          {row.scope_key ? ` · ${row.scope_key}` : ''} — {row.eligible ? t('Eligible') : t('Not eligible')} · {row.reason_code} · {formatWhen(row.checked_at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
            </Section>
          </div>
        )}
      </div>
    </div>
  );
}
