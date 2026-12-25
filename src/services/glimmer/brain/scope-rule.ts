/**
 * Deterministic claim-scope rule (decision #4, task 13).
 *
 * The writer still proposes a `scope_kind`, but code — not the model —
 * decides the stored scope, applied in `BrainLoop.admit` AFTER verifier
 * admission and BEFORE any commit. This table is exhaustive over
 * `ClaimType`: adding a claim type fails the typecheck until its rule
 * is recorded here.
 *
 * | types                                          | rule                                                              |
 * |------------------------------------------------|-------------------------------------------------------------------|
 * | decision, constraint                           | project (writer `global` overridden)                              |
 * | requirement, preference                        | project, except writer-proposed `global` preserved when the       |
 * |                                                | global guard passes (no project/checkout identifier in the       |
 * |                                                | subject or predicate)                                            |
 * | implementation, observation, failure, experiment | checkout of the first evidence event (detached HEAD still        |
 * |                                                | checkout, never branch/project)                                  |
 * | proposal, question                             | branch of the first evidence event if non-null, else project      |
 * | discovery, procedure, issue, task, milestone   | project, unless writer proposed `checkout`/`branch` AND the       |
 * |                                                | evidence is checkout-local (at least one tool evidence event);    |
 * |                                                | a `branch` proposal with a detached envelope falls back to project |
 *
 * Evidence is "checkout-local" only in the sense observable at commit
 * time: a `WriterClaim` carries event ids, not file locators, so the
 * checkout-local signal is a tool evidence event (`actor: 'tool'`, or
 * any event carrying a `tool` block). User/assistant-only evidence
 * never widens a remaining-type claim beyond project.
 */
import type { EnvelopeEvent, ScopeRef } from '../contracts.js';
import type { ClaimType, WriterClaim } from './validate.js';

export type ClaimScopeRule =
  | 'project'
  | 'project-or-global'
  | 'checkout'
  | 'branch-or-project'
  | 'writer-local-or-project';

export const CLAIM_SCOPE_RULES: Record<ClaimType, ClaimScopeRule> = {
  decision: 'project',
  constraint: 'project',
  requirement: 'project-or-global',
  preference: 'project-or-global',
  implementation: 'checkout',
  observation: 'checkout',
  failure: 'checkout',
  experiment: 'checkout',
  proposal: 'branch-or-project',
  question: 'branch-or-project',
  discovery: 'writer-local-or-project',
  procedure: 'writer-local-or-project',
  issue: 'writer-local-or-project',
  task: 'writer-local-or-project',
  milestone: 'writer-local-or-project',
};

function projectScope(projectId: string): ScopeRef {
  return { kind: 'project', project_id: projectId, key: null };
}

function globalScope(): ScopeRef {
  return { kind: 'global', project_id: null, key: null };
}

/**
 * Pre-existing global handling, kept for `requirement`/`preference`
 * only: the writer must have proposed `global`, and the claim must not
 * name the project or checkout it was observed in (no project-specific
 * subject identifiers). Failing either check falls back to project —
 * a global proposal is never a drop reason.
 */
function globalGuardPasses(claim: WriterClaim, evidenceEvents: readonly EnvelopeEvent[]): boolean {
  if (claim.scope_kind !== 'global') return false;
  const identifiers = new Set<string>();
  for (const event of evidenceEvents) {
    if (event.project_id) identifiers.add(event.project_id.toLowerCase());
    if (event.checkout_id) identifiers.add(event.checkout_id.toLowerCase());
  }
  for (const field of [claim.subject, claim.predicate]) {
    const lowered = field.toLowerCase();
    for (const identifier of identifiers) {
      if (identifier && lowered.includes(identifier)) return false;
    }
  }
  return true;
}

export function isCheckoutLocalEvidence(evidenceEvents: readonly EnvelopeEvent[]): boolean {
  return evidenceEvents.some((event) => event.actor === 'tool' || event.tool !== undefined);
}

/**
 * Resolve the stored scope for a verifier-admitted claim from its type
 * and its evidence events (first event carries the envelope's
 * project/checkout/branch identity — a flush batch is keyed by one
 * checkout). A missing `branch` on an old producer's envelope is
 * treated exactly like a detached HEAD: `null`.
 */
export function resolveClaimScope(
  claim: WriterClaim,
  evidenceEvents: readonly EnvelopeEvent[],
  primaryCheckoutId?: string | null,
): ScopeRef {
  const first = evidenceEvents[0];
  if (!first) throw new Error('resolveClaimScope requires at least one evidence event');
  const branch = first.branch ?? null;
  // D3: intent claims (decision/requirement/constraint/preference) from a
  // non-primary checkout are checkout-scoped; primary-checkout intents
  // stay project-scoped. `undefined` (lookup unavailable) preserves the
  // historical project behaviour. Global guard unchanged.
  const nonPrimaryIntent = primaryCheckoutId !== undefined
    && primaryCheckoutId !== null
    && first.checkout_id !== primaryCheckoutId;
  const checkoutScope = (): ScopeRef => ({
    kind: 'checkout', project_id: first.project_id, key: first.checkout_id,
  });
  switch (CLAIM_SCOPE_RULES[claim.type]) {
    case 'project':
      return nonPrimaryIntent ? checkoutScope() : projectScope(first.project_id);
    case 'project-or-global':
      if (globalGuardPasses(claim, evidenceEvents)) return globalScope();
      return nonPrimaryIntent ? checkoutScope() : projectScope(first.project_id);
    case 'checkout':
      return { kind: 'checkout', project_id: first.project_id, key: first.checkout_id };
    case 'branch-or-project':
      return branch
        ? { kind: 'branch', project_id: first.project_id, key: branch }
        : projectScope(first.project_id);
    case 'writer-local-or-project': {
      if (!isCheckoutLocalEvidence(evidenceEvents)) return projectScope(first.project_id);
      if (claim.scope_kind === 'checkout') {
        return { kind: 'checkout', project_id: first.project_id, key: first.checkout_id };
      }
      if (claim.scope_kind === 'branch' && branch) {
        return { kind: 'branch', project_id: first.project_id, key: branch };
      }
      return projectScope(first.project_id);
    }
  }
}
