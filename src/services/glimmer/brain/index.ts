export {
  BrainLoop, isAskSelfReference, stripAskInstructions, isAskInstructionSentence,
  splitSentences, isAskProjectSignatureClaim, isInstructionClaim, containsQuotedAssistantText,
} from './loop.js';
export { isExplicitCorrection } from './correction.js';
export { redactContent, redactedExcerpt, excerptDigest, evidenceLocator, evidenceKindForEvent, hasToolEvidence, MAX_EXCERPT_CHARS } from './redact.js';
export { buildWriterUser, buildVerifierUser, WRITER_SYSTEM, VERIFIER_SYSTEM } from './prompts.js';
export {
  BrainValidationError, parseJsonObject, parseWriterOutput, parseVerifierOutput,
  validateWriterClaim, CLAIM_TYPES, RELATION_HINTS, VERDICT_KINDS,
} from './validate.js';
export type { WriterClaim, VerifierVerdict, ClaimType, RelationHint, VerdictKind } from './validate.js';
export { CLAIM_SCOPE_RULES, resolveClaimScope, isCheckoutLocalEvidence } from './scope-rule.js';
export type { ClaimScopeRule } from './scope-rule.js';
export { emptyOutcome, bumpDropped } from './types.js';
export type { BatchOutcome, BrainLoopConfig, BrainLoopDeps } from './types.js';
