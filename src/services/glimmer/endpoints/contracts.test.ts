import { describe, expect, it } from 'bun:test';
import {
  ASK_STATUSES, ASK_STATUS_LABELS,
  DECISION_ACTIONS, DECISION_ACTION_LABELS,
  LIFECYCLE_STATE_LABELS, LIFECYCLE_STATES,
  SCOPE_PRECEDENCE, TRUST_TIER_LABELS, TRUST_TIERS,
} from '../contracts.js';

describe('state label tables (single Record<State, label> definitions)', () => {
  it('cover exactly their state lists, with non-empty human labels', () => {
    expect(Object.keys(LIFECYCLE_STATE_LABELS).sort()).toEqual([...LIFECYCLE_STATES].sort());
    expect(Object.keys(TRUST_TIER_LABELS).sort()).toEqual([...TRUST_TIERS].sort());
    expect(Object.keys(ASK_STATUS_LABELS).sort()).toEqual([...ASK_STATUSES].sort());
    expect(Object.keys(DECISION_ACTION_LABELS).sort()).toEqual([...DECISION_ACTIONS].sort());
    for (const labels of [LIFECYCLE_STATE_LABELS, TRUST_TIER_LABELS, ASK_STATUS_LABELS, DECISION_ACTION_LABELS]) {
      expect(Object.values(labels).every((v) => v.trim().length > 0)).toBe(true);
    }
  });

  it('encode checkout > branch > project > global precedence', () => {
    expect(SCOPE_PRECEDENCE.checkout).toBeGreaterThan(SCOPE_PRECEDENCE.branch);
    expect(SCOPE_PRECEDENCE.branch).toBeGreaterThan(SCOPE_PRECEDENCE.project);
    expect(SCOPE_PRECEDENCE.project).toBeGreaterThan(SCOPE_PRECEDENCE.global);
  });
});
