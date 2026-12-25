/**
 * Glimmer dashboard labels and value lists for the viewer bundle.
 *
 * SYNC RISK: the viewer bundle cannot import the server Glimmer contracts
 * (`src/services/glimmer/contracts.ts`) — that module pulls server-only code into the browser bundle.
 * The Records below are therefore copied values from the single definitions there:
 *   SCOPE_KINDS / TRUST_TIERS / TRUST_TIER_LABELS / LIFECYCLE_STATES / LIFECYCLE_STATE_LABELS /
 *   ASK_MODES / ASK_STATUSES / ASK_STATUS_LABELS in src/services/glimmer/contracts.ts.
 * If a value is added/renamed there, mirror it here (and check the dashboard API tests). The Record<…>
 * shapes make a missing word for a known value a typecheck error within this file.
 */

export const SCOPE_KINDS = ['global', 'project', 'branch', 'checkout', 'task'] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];

export const SCOPE_KIND_LABELS: Record<ScopeKind, string> = {
  global: 'Global',
  project: 'Project',
  branch: 'Branch',
  checkout: 'Checkout',
  task: 'Task',
};

export const TRUST_TIERS = ['tentative', 'solid', 'confirmed'] as const;
export type TrustTier = (typeof TRUST_TIERS)[number];

export const TRUST_TIER_LABELS: Record<TrustTier, string> = {
  tentative: 'Tentative',
  solid: 'Solid',
  confirmed: 'Confirmed',
};

export const LIFECYCLE_STATES = [
  'active',
  'superseded',
  'invalidated',
  'rejected',
  'resolved',
  'archived',
] as const;
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

export const LIFECYCLE_STATE_LABELS: Record<LifecycleState, string> = {
  active: 'Active',
  superseded: 'Superseded',
  invalidated: 'Invalidated',
  rejected: 'Rejected',
  resolved: 'Resolved',
  archived: 'Archived',
};

export const ASK_MODES = ['auto', 'current', 'history', 'investigate'] as const;
export type AskMode = (typeof ASK_MODES)[number];

export const ASK_MODE_LABELS: Record<AskMode, string> = {
  auto: 'Auto',
  current: 'Current',
  history: 'History',
  investigate: 'Investigate',
};

export const ASK_STATUSES = ['answered', 'partial', 'unknown', 'conflict', 'unavailable'] as const;
export type AskStatus = (typeof ASK_STATUSES)[number];

export const ASK_STATUS_LABELS: Record<AskStatus, string> = {
  answered: 'Answered',
  partial: 'Partial',
  unknown: 'Unknown',
  conflict: 'Conflict',
  unavailable: 'Unavailable',
};

/** A trust/lifecycle/scope word the server sent that this bundle does not know yet: show it raw, never invent one. */
export function labelOrRaw(labels: Readonly<Record<string, string>>, value: string | null | undefined): string {
  if (!value) return '—';
  return labels[value] ?? value;
}
