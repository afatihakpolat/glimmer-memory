import type { AskMode, AskStatus, LifecycleState, ScopeKind, TrustTier } from './labels';

/**
 * Typed client for the Glimmer dashboard API (contract #5, decision #4). Shapes mirror the frozen
 * contract exactly; a shape missing at runtime degrades to the typed error states below (the UI shows
 * them) rather than to invented data. Flag-off is `503 {error:'glimmer_disabled'}` on the reads and a
 * `503` AskResponse-shaped `unavailable` on ask (existing ask precedent); invalid filters are
 * `400 {error:'invalid_query'}`, an unknown checkout on ask is `400 {error:'unknown_checkout'}`, and
 * an unknown claim id is `404 {error:'not_found'}`.
 */

export interface GlimmerClaimSummary {
  claim_id: string;
  current_version_id: string | null;
  subject: string;
  predicate: string;
  statement: string;
  value: string | null;
  trust_tier: TrustTier;
  lifecycle: LifecycleState;
  scope_kind: ScopeKind;
  project_id: string | null;
  scope_key: string | null;
  updated_at: string;
  has_embedding: boolean;
  embedding_model: string | null;
}

export interface GlimmerClaimDetailClaim extends GlimmerClaimSummary {
  created_at: string;
}

export interface GlimmerClaimVersion {
  version_id: string;
  revision: number;
  statement: string;
  value: string | null;
  trust_tier: TrustTier;
  lifecycle: LifecycleState;
  recorded_at: string;
  effective_from: string | null;
  effective_to: string | null;
}

export interface GlimmerEvidence {
  evidence_id: string;
  kind: string;
  locator: string;
  /** Null when the store recorded the evidence without a digest fingerprint. */
  digest: string | null;
  actor: string | null;
  observed_at: string;
}

export interface GlimmerRelation {
  relation_id: string;
  kind: string;
  direction: 'out' | 'in';
  other_claim_id: string;
  other_subject: string;
  other_statement: string;
}

export interface GlimmerDependency {
  path: string;
  /** Null when the store recorded the dependency without a content fingerprint. */
  fingerprint: string | null;
  dependency_kind: string;
  symbol: string | null;
  config_key: string | null;
}

export interface GlimmerEligibility {
  scope_kind: ScopeKind;
  scope_key: string | null;
  eligible: boolean;
  checked_revision: string | null;
  reason_code: string;
  checked_at: string;
}

export interface GlimmerClaimDetail {
  claim: GlimmerClaimDetailClaim;
  versions: GlimmerClaimVersion[];
  evidence: GlimmerEvidence[];
  relations: GlimmerRelation[];
  dependencies: GlimmerDependency[];
  eligibility: GlimmerEligibility[];
}

export interface GlimmerCheckout {
  checkout_id: string;
  root: string;
  branch: string | null;
  head: string | null;
  dirty_revision: string | null;
}

export interface GlimmerProject {
  project_id: string;
  root: string;
  checkouts: GlimmerCheckout[];
}

export interface GlimmerStats {
  claims: {
    total: number;
    by_scope_kind: Record<string, number>;
    by_trust: Record<string, number>;
    by_lifecycle: Record<string, number>;
  };
  projects: GlimmerProject[];
  embeddings: { model: string | null; covered: number; missing: number };
  stale: { ineligible_current: number };
  /** Runtime decision counters when the worker reports them; values may nest one level (e.g. failures by code). */
  decisions: Record<string, unknown> | null;
}

export interface GlimmerClaimsPage {
  claims: GlimmerClaimSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface GlimmerClaimsFilters {
  scopeKind?: string;
  projectId?: string;
  scopeKey?: string;
  trust?: string;
  lifecycle?: string;
  predicate?: string;
  q?: string;
  limit: number;
  offset: number;
}

export interface GlimmerAskSource {
  id: string;
  kind: string;
  locator: string;
  revision?: string;
  scope: { kind: ScopeKind; project_id: string | null; key: string | null };
}

export interface GlimmerAskResponse {
  status: AskStatus;
  answer: string;
  as_of: { checkout: string; revision: string };
  sources: GlimmerAskSource[];
  limitations: string[];
}

export interface GlimmerAskRequest {
  question: string;
  mode: AskMode;
  checkout_id: string;
  max_answer_tokens?: number;
}

/** A dashboard API refusal with its HTTP status and the server's content-free error code. */
export class GlimmerApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code === 'glimmer_disabled'
      ? 'Glimmer project memory is turned off on this worker.'
      : code === 'not_found'
        ? 'That claim could not be found.'
        : code === 'unknown_checkout'
          ? 'That checkout is not registered on this worker.'
          : code === 'invalid_query'
            ? 'Those filters are not valid.'
            : 'Glimmer project memory could not be reached.');
    this.name = 'GlimmerApiError';
    this.status = status;
    this.code = code;
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function errorCode(body: unknown, fallback: string): string {
  if (body !== null && typeof body === 'object' && 'error' in body && typeof body.error === 'string' && body.error) {
    return body.error;
  }
  return fallback;
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { cache: 'no-store', signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new GlimmerApiError(0, 'unreachable');
  }
  const body = await readJson(response);
  if (!response.ok) throw new GlimmerApiError(response.status, errorCode(body, 'glimmer_error'));
  if (body === null || typeof body !== 'object') throw new GlimmerApiError(response.status, 'invalid_response');
  return body as T;
}

export function fetchGlimmerStats(signal?: AbortSignal): Promise<GlimmerStats> {
  return getJson<GlimmerStats>('/api/glimmer/stats', signal);
}

export function fetchGlimmerClaims(filters: GlimmerClaimsFilters, signal?: AbortSignal): Promise<GlimmerClaimsPage> {
  const params = new URLSearchParams();
  if (filters.scopeKind) params.set('scopeKind', filters.scopeKind);
  if (filters.projectId) params.set('projectId', filters.projectId);
  if (filters.scopeKey) params.set('scopeKey', filters.scopeKey);
  if (filters.trust) params.set('trust', filters.trust);
  if (filters.lifecycle) params.set('lifecycle', filters.lifecycle);
  if (filters.predicate?.trim()) params.set('predicate', filters.predicate.trim());
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  params.set('limit', String(filters.limit));
  params.set('offset', String(filters.offset));
  return getJson<GlimmerClaimsPage>(`/api/glimmer/claims?${params.toString()}`, signal);
}

export function fetchGlimmerClaimDetail(claimId: string, signal?: AbortSignal): Promise<GlimmerClaimDetail> {
  return getJson<GlimmerClaimDetail>(`/api/glimmer/claims/${encodeURIComponent(claimId)}`, signal);
}

function isAskResponse(body: unknown): body is GlimmerAskResponse {
  return body !== null && typeof body === 'object'
    && 'status' in body && typeof body.status === 'string'
    && 'answer' in body && typeof body.answer === 'string';
}

export async function postGlimmerAsk(request: GlimmerAskRequest, signal?: AbortSignal): Promise<GlimmerAskResponse> {
  let response: Response;
  try {
    response = await fetch('/api/glimmer/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new GlimmerApiError(0, 'unreachable');
  }
  const body = await readJson(response);
  // The ask route answers flag-off/runtime failures with a 503 AskResponse-shaped `unavailable`
  // (existing precedent), so a response in that shape is a renderable result, not a transport error.
  // Typed refusals ({error}) — 400 unknown_checkout / invalid body — surface as GlimmerApiError.
  if (isAskResponse(body)) {
    return {
      ...body,
      sources: Array.isArray(body.sources) ? body.sources : [],
      limitations: Array.isArray(body.limitations) ? body.limitations : [],
      as_of: body.as_of && typeof body.as_of === 'object' ? body.as_of : { checkout: 'unknown', revision: 'unknown' },
    };
  }
  throw new GlimmerApiError(response.status, errorCode(body, response.status === 503 ? 'unavailable' : 'glimmer_error'));
}
