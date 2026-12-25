export { AskService } from './ask-service.js';
export { LiveDive, isIgnoredPath } from './dive.js';
export { routeQuestionKeyword, targetsConfiguredState, questionTerms, probesFor } from './routing.js';
export { buildSources, fallbackTemplate, synthesize } from './synthesis.js';
export type { SynthesisResult } from './synthesis.js';
export type { AskServiceDeps, AskConfig, ResolvedScope, ScopeResolver, DiscoverFilesFn, CaptureWatermarkFn, CaptureWatermarkLike, FlushPendingFn, LiveFact, DiveResult, SynthesisInput } from './types.js';
export { DEFAULT_ASK_CONFIG } from './types.js';
