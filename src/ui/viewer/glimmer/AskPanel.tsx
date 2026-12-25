import React, { useMemo, useRef, useState } from 'react';
import { t } from '../../i18n';
import {
  GlimmerApiError, postGlimmerAsk, type GlimmerAskResponse, type GlimmerStats,
} from './api';
import { ASK_MODES, ASK_MODE_LABELS, ASK_STATUS_LABELS, labelOrRaw } from './labels';
import { Chip, EmptyState, ErrorState } from './shared';

const fieldStyle: React.CSSProperties = {
  display: 'grid', gap: '6px', minWidth: 0, fontSize: '13px', fontWeight: 600,
  color: 'var(--color-text-primary)',
};
const controlStyle: React.CSSProperties = {
  width: '100%', minWidth: 0, minHeight: '44px', padding: '8px 10px',
  border: '1px solid var(--color-border-control)', borderRadius: '8px',
  background: 'var(--color-bg-card)', color: 'var(--color-text-primary)', font: 'inherit', fontWeight: 400,
};

type AskState =
  | { phase: 'idle' }
  | { phase: 'asking' }
  | { phase: 'error'; message: string }
  | { phase: 'done'; result: GlimmerAskResponse };

/**
 * Ask Glimmer project memory about one registered checkout. The checkout is chosen from the server's
 * registry (stats) and sent as `checkout_id` — the browser never invents a cwd path; the server
 * resolves the root from its own registry and refuses an unknown id.
 */
export function AskPanel({ stats }: { stats: GlimmerStats }) {
  const checkouts = useMemo(
    () => stats.projects.flatMap(project => project.checkouts.map(checkout => ({ project, checkout }))),
    [stats],
  );
  const [question, setQuestion] = useState('');
  const [checkoutId, setCheckoutId] = useState('');
  const [mode, setMode] = useState<(typeof ASK_MODES)[number]>('auto');
  const [maxTokens, setMaxTokens] = useState('');
  const [state, setState] = useState<AskState>({ phase: 'idle' });
  const abortRef = useRef<AbortController | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const words = question.trim();
    if (!words || !checkoutId || state.phase === 'asking') return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ phase: 'asking' });
    const tokens = Number.parseInt(maxTokens, 10);
    try {
      const result = await postGlimmerAsk({
        question: words,
        mode,
        checkout_id: checkoutId,
        ...(Number.isFinite(tokens) && tokens > 0 ? { max_answer_tokens: tokens } : {}),
      }, controller.signal);
      if (!controller.signal.aborted) setState({ phase: 'done', result });
    } catch (error) {
      if (controller.signal.aborted) return;
      setState({
        phase: 'error',
        message: error instanceof GlimmerApiError ? error.message : t('Project memory could not answer that question.'),
      });
    }
  };

  if (checkouts.length === 0) {
    return (
      <EmptyState
        title={t('No checkouts to ask about')}
        detail={t('Ask needs a registered Glimmer checkout. Run Glimmer capture in a project first, then come back.')}
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: '18px' }}>
      <form onSubmit={submit} style={{ display: 'grid', gap: '14px' }} className="mem-panel">
        <label style={fieldStyle}>
          {t('Question')}
          <textarea
            aria-label={t('Question')}
            rows={3}
            style={{ ...controlStyle, resize: 'vertical' }}
            value={question}
            placeholder={t('What does this project use for …?')}
            onChange={event => setQuestion(event.target.value)}
          />
        </label>
        <div style={{ display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(210px, 100%), 1fr))' }}>
          <label style={fieldStyle}>
            {t('Checkout')}
            <select
              aria-label={t('Checkout')}
              required
              className="mem-select"
              style={{ ...controlStyle, paddingRight: '32px' }}
              value={checkoutId}
              onChange={event => setCheckoutId(event.target.value)}
            >
              <option value="">{t('Choose a checkout…')}</option>
              {stats.projects.map(project => (
                <optgroup key={project.project_id} label={`${project.project_id} · ${project.root}`}>
                  {project.checkouts.map(checkout => (
                    <option key={checkout.checkout_id} value={checkout.checkout_id}>
                      {[checkout.branch ?? t('detached'), checkout.root].join(' · ')}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label style={fieldStyle}>
            {t('Mode')}
            <select
              aria-label={t('Mode')}
              className="mem-select"
              style={{ ...controlStyle, paddingRight: '32px' }}
              value={mode}
              onChange={event => setMode(event.target.value as (typeof ASK_MODES)[number])}
            >
              {ASK_MODES.map(value => <option key={value} value={value}>{ASK_MODE_LABELS[value]}</option>)}
            </select>
          </label>
          <label style={fieldStyle}>
            {t('Max answer tokens')}
            <input
              aria-label={t('Max answer tokens')}
              type="number"
              min={1}
              inputMode="numeric"
              style={controlStyle}
              value={maxTokens}
              placeholder={t('Optional')}
              onChange={event => setMaxTokens(event.target.value)}
            />
          </label>
        </div>
        <div>
          <button type="submit" className="mem-btn mem-btn--primary" disabled={!question.trim() || !checkoutId || state.phase === 'asking'}>
            {state.phase === 'asking' ? t('Asking…') : t('Ask Glimmer')}
          </button>
        </div>
      </form>

      {state.phase === 'idle' && (
        <EmptyState title={t('Ask a question')} detail={t('Answers cite the claims they used, with their sources and any limitations listed below.')} />
      )}
      {state.phase === 'asking' && <p role="status" className="mem-meta">{t('Asking Glimmer project memory…')}</p>}
      {state.phase === 'error' && (
        <ErrorState title={t('Glimmer could not answer')} detail={state.message} />
      )}
      {state.phase === 'done' && (
        <section className="mem-panel" aria-label={t('Answer')} style={{ display: 'grid', gap: '14px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <Chip>{labelOrRaw(ASK_STATUS_LABELS, state.result.status)}</Chip>
            <span className="mem-meta">
              {state.result.as_of.checkout} · {state.result.as_of.revision}
            </span>
          </div>
          <p style={{ margin: 0, fontSize: '17px', lineHeight: 1.55, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
            {state.result.answer}
          </p>
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: '15px' }}>{t('Sources')}</h3>
            {state.result.sources.length === 0
              ? <p className="mem-meta" style={{ margin: 0 }}>{t('No sources were cited.')}</p>
              : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
                  {state.result.sources.map(source => (
                    <li key={source.id} style={{ display: 'grid', gap: '2px' }}>
                      <span style={{ overflowWrap: 'anywhere' }}>
                        <strong>{source.id}</strong> <span className="mem-meta">{source.kind}</span>
                      </span>
                      <span style={{ fontFamily: 'var(--font-terminal)', fontSize: '13px', overflowWrap: 'anywhere' }}>
                        {source.locator}
                      </span>
                      <span className="mem-meta">
                        {labelOrRaw({ global: 'Global', project: 'Project', branch: 'Branch', checkout: 'Checkout', task: 'Task' }, source.scope?.kind)}
                        {source.scope?.key ? ` · ${source.scope.key}` : ''}
                        {source.scope?.project_id ? ` · ${source.scope.project_id}` : ''}
                        {source.revision ? ` · ${source.revision}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
          </div>
          {state.result.limitations.length > 0 && (
            <div>
              <h3 style={{ margin: '0 0 8px', fontSize: '15px' }}>{t('Limitations')}</h3>
              <ul style={{ margin: 0, paddingLeft: '18px', display: 'grid', gap: '4px' }}>
                {state.result.limitations.map((limitation, index) => (
                  <li key={`${limitation}-${index}`} className="mem-meta">{limitation}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
