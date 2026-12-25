import React from 'react';
import { t } from '../../i18n';
import { formatDate } from '../utils/formatters';
import type { GlimmerClaimSummary } from './api';
import {
  labelOrRaw, LIFECYCLE_STATE_LABELS, SCOPE_KIND_LABELS, TRUST_TIER_LABELS,
} from './labels';

/** Small labelled chip for a claim's trust / lifecycle / scope words, using the viewer's own tokens. */
export function Chip({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <span
      title={title}
      style={{
        display: 'inline-flex', alignItems: 'center', padding: '2px 8px', border: '1px solid var(--color-border-primary)',
        borderRadius: '999px', background: 'var(--color-bg-secondary)', color: 'var(--color-text-secondary)',
        fontSize: '12px', lineHeight: 1.5, whiteSpace: 'nowrap',
      }}
    >{children}</span>
  );
}

export function TrustChip({ value }: { value: string }) {
  return <Chip title={t('Trust')}>{labelOrRaw(TRUST_TIER_LABELS, value)}</Chip>;
}

export function LifecycleChip({ value }: { value: string }) {
  return <Chip title={t('Lifecycle')}>{labelOrRaw(LIFECYCLE_STATE_LABELS, value)}</Chip>;
}

export function ScopeChip({ kind, projectId, scopeKey }: { kind: string; projectId?: string | null; scopeKey?: string | null }) {
  const words = labelOrRaw(SCOPE_KIND_LABELS, kind);
  // A project scope's key IS its project id; listing both would repeat it. Branch/checkout scopes differ.
  const detail = [...new Set([scopeKey, projectId].filter((part): part is string => Boolean(part)))].join(' · ');
  return <Chip title={t('Scope')}>{detail ? `${words} · ${detail}` : words}</Chip>;
}

/** The embedding dot: a filled dot when the current version has an embedding, hollow otherwise (word + dot, never colour alone). */
export function EmbeddingDot({ hasEmbedding, model }: { hasEmbedding: boolean; model?: string | null }) {
  const words = hasEmbedding
    ? t('Has embedding') + (model ? ` (${model})` : '')
    : t('No embedding');
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap' }}>
      <span
        role="img"
        aria-hidden="true"
        title={words}
        style={{
          width: '9px', height: '9px', borderRadius: '999px', flex: 'none',
          background: hasEmbedding ? 'var(--color-tone-green)' : 'transparent',
          border: hasEmbedding ? '1px solid var(--color-tone-green)' : '1px solid var(--color-text-secondary)',
        }}
      />
      <span className="mem-meta" style={{ fontSize: '12px' }}>{hasEmbedding ? t('Embedded') : t('No embedding')}</span>
      <span className="visually-hidden">{words}</span>
    </span>
  );
}

export function ClaimBadges({ claim }: { claim: GlimmerClaimSummary }) {
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
      <TrustChip value={claim.trust_tier} />
      <LifecycleChip value={claim.lifecycle} />
      <ScopeChip kind={claim.scope_kind} projectId={claim.project_id} scopeKey={claim.scope_key} />
      <EmbeddingDot hasEmbedding={claim.has_embedding} model={claim.embedding_model} />
    </span>
  );
}

/** An ISO stamp off the API as the viewer's full local date; an unparseable stamp shows raw rather than "Invalid Date". */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '—';
  const epoch = Date.parse(iso);
  return Number.isFinite(epoch) ? formatDate(epoch) : iso;
}

/** Digests are fingerprints: show the head in mono and keep the full value available on hover/focus. */
export function Digest({ value }: { value: string | null }) {
  if (!value) return <span className="mem-meta">—</span>;
  const shown = value.length > 18 ? `${value.slice(0, 18)}…` : value;
  return (
    <span title={value} style={{ fontFamily: 'var(--font-terminal)', fontSize: '12px', overflowWrap: 'anywhere' }}>
      {shown}
    </span>
  );
}

export function LoadingState({ words }: { words: string }) {
  return (
    <div className="mem-panel" role="status" aria-busy="true" style={{ display: 'grid', gap: '10px' }}>
      <span className="mem-meta">{words}</span>
      <span className="mem-skeleton-line" aria-hidden="true" style={{ width: '62%' }} />
      <span className="mem-skeleton-line" aria-hidden="true" style={{ width: '84%' }} />
      <span className="mem-skeleton-line mem-skeleton-line--short" aria-hidden="true" />
    </div>
  );
}

export function ErrorState({ title, detail, onRetry }: { title: string; detail?: string | null; onRetry?: () => void }) {
  return (
    <div className="mem-panel mem-empty" role="alert">
      <h2 className="mem-empty-title">{title}</h2>
      {detail && <p className="mem-meta">{detail}</p>}
      {onRetry && (
        <button type="button" className="mem-btn" onClick={onRetry}>{t('Retry')}</button>
      )}
    </div>
  );
}

export function EmptyState({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="mem-panel mem-empty">
      <h2 className="mem-empty-title">{title}</h2>
      {detail && <p className="mem-meta">{detail}</p>}
    </div>
  );
}
