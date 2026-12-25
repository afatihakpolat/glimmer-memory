/**
 * Benchmark shadow fixtures (unit 22): the original 28 shadow fixtures
 * plus 84 authored events = 112. Same shape as `shadow/fixtures.ts`
 * (`ShadowFixture`), reusing the 10 original groups. Single-author
 * labels with rationale — author judgement, not ground truth (see
 * report §1). Frozen once written: §1 records the file SHA-256.
 *
 * Per-action expected minimums (verified in benchmark tests):
 * IGNORE >= 15, ACCUMULATE >= 15, PROCESS >= 15, INVESTIGATE >= 15.
 * Key functions decision / correction / failure each >= 10 expected
 * positives; full counts are printed in report §1.
 */
import { SHADOW_EVENTS, type ShadowFixture } from '../shadow/fixtures.js';

const NEW_EVENTS: ShadowFixture[] = [
  // ---- IGNORE (+20) ----
  { id: 'bench-01', group: 'noise', actor: 'tool', kind: 'tool_result', tool: { name: 'git status', status: 'success', tool_use_id: 'bench-tu-01' }, content: 'On branch main. nothing to commit, working tree clean', expected: { action: 'IGNORE', functions: [] }, rationale: 'Clean-tree status listing, no memory value.' },
  { id: 'bench-02', group: 'noise', actor: 'tool', kind: 'tool_result', tool: { name: 'ls', status: 'success', tool_use_id: 'bench-tu-02' }, content: 'drwxr-xr-x 5 user user 4096 .git  src/ tests/ docs/', expected: { action: 'IGNORE', functions: [] }, rationale: 'Directory listing only.' },
  { id: 'bench-03', group: 'noise', actor: 'assistant', kind: 'assistant_message', content: 'On it — checking the file now.', expected: { action: 'IGNORE', functions: [] }, rationale: 'Assistant acknowledgement with no content.' },
  { id: 'bench-04', group: 'noise', actor: 'system', kind: 'other', content: 'session resumed', expected: { action: 'IGNORE', functions: [] }, rationale: 'Session lifecycle notice, no project fact.' },
  { id: 'bench-05', group: 'noise', actor: 'user', kind: 'user_message', content: 'thanks', expected: { action: 'IGNORE', functions: [] }, rationale: 'Bare acknowledgement.' },
  { id: 'bench-06', group: 'noise', actor: 'tool', kind: 'tool_result', tool: { name: 'pwd', status: 'success', tool_use_id: 'bench-tu-06' }, content: '/home/user/project', expected: { action: 'IGNORE', functions: [] }, rationale: 'Working-directory echo.' },
  { id: 'bench-07', group: 'noise', actor: 'assistant', kind: 'assistant_message', content: 'Hmm, let me think about this for a second.', expected: { action: 'IGNORE', functions: [] }, rationale: 'Self-talk, no content.' },
  { id: 'bench-08', group: 'noise', actor: 'tool', kind: 'tool_result', tool: { name: 'date', status: 'success', tool_use_id: 'bench-tu-08' }, content: 'Fri Dec 25 12:00:00 UTC 2026', expected: { action: 'IGNORE', functions: [] }, rationale: 'Clock output.' },
  { id: 'bench-09', group: 'noise', actor: 'user', kind: 'user_message', content: 'ok', expected: { action: 'IGNORE', functions: [] }, rationale: 'Bare acknowledgement.' },
  { id: 'bench-10', group: 'noise', actor: 'tool', kind: 'tool_result', tool: { name: 'which', status: 'success', tool_use_id: 'bench-tu-10' }, content: '/usr/local/bin/node', expected: { action: 'IGNORE', functions: [] }, rationale: 'Binary path lookup, no decision.' },
  { id: 'bench-11', group: 'noise', actor: 'assistant', kind: 'assistant_message', content: 'Reading the file next.', expected: { action: 'IGNORE', functions: [] }, rationale: 'Narration of next tool call only.' },
  { id: 'bench-12', group: 'noise', actor: 'system', kind: 'other', content: 'heartbeat ok', expected: { action: 'IGNORE', functions: [] }, rationale: 'Heartbeat.' },
  { id: 'bench-13', group: 'noise', actor: 'tool', kind: 'tool_result', tool: { name: 'git log --oneline -1', status: 'success', tool_use_id: 'bench-tu-13' }, content: 'abc1234 chore: bump version', expected: { action: 'IGNORE', functions: [] }, rationale: 'Routine version-bump commit line, no substantive fact.' },
  { id: 'bench-14', group: 'noise', actor: 'user', kind: 'user_message', content: 'hi', expected: { action: 'IGNORE', functions: [] }, rationale: 'Greeting.' },
  { id: 'bench-15', group: 'noise', actor: 'tool', kind: 'tool_result', tool: { name: 'echo', status: 'success', tool_use_id: 'bench-tu-15' }, content: 'hello', expected: { action: 'IGNORE', functions: [] }, rationale: 'Echo output.' },
  { id: 'bench-16', group: 'noise', actor: 'assistant', kind: 'assistant_message', content: 'Sure, I can do that.', expected: { action: 'IGNORE', functions: [] }, rationale: 'Assistant agreement without content.' },
  { id: 'bench-17', group: 'noise', actor: 'tool', kind: 'tool_result', tool: { name: 'uname -a', status: 'success', tool_use_id: 'bench-tu-17' }, content: 'Linux host 6.8 x86_64', expected: { action: 'IGNORE', functions: [] }, rationale: 'Machine identity echo.' },
  { id: 'bench-18', group: 'noise', actor: 'user', kind: 'user_message', content: 'go on', expected: { action: 'IGNORE', functions: [] }, rationale: 'Prompt to continue, no fact.' },
  { id: 'bench-19', group: 'noise', actor: 'system', kind: 'other', content: 'context compacted', expected: { action: 'IGNORE', functions: [] }, rationale: 'Compaction notice.' },
  { id: 'bench-20', group: 'noise', actor: 'tool', kind: 'tool_result', tool: { name: 'wc -l', status: 'success', tool_use_id: 'bench-tu-20' }, content: '42 src/index.ts', expected: { action: 'IGNORE', functions: [] }, rationale: 'Line count only.' },

  // ---- ACCUMULATE (+18) ----
  { id: 'bench-21', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message', content: 'Maybe we could try a queue for the flushes?', expected: { action: 'ACCUMULATE', functions: ['proposal'] }, rationale: 'Tentative assistant proposal, unsettled.' },
  { id: 'bench-22', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message', content: 'One idea: cache the decision results for a day.', expected: { action: 'ACCUMULATE', functions: ['proposal'] }, rationale: 'Unsettled idea, accumulate as context.' },
  { id: 'bench-23', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message', content: 'I lean toward keeping the fallback simple, but I am not sure.', expected: { action: 'ACCUMULATE', functions: ['proposal'] }, rationale: 'Hedged lean, not a decision.' },
  { id: 'bench-24', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'Should the worker retry once on parse failure?', expected: { action: 'ACCUMULATE', functions: ['question', 'proposal'] }, rationale: 'Open question for user decision, no settled fact.' },
  { id: 'bench-25', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'What would happen if we switched to a different embedding model?', expected: { action: 'ACCUMULATE', functions: ['question'] }, rationale: 'Hypothetical question, no fact to commit.' },
  { id: 'bench-26', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message', content: 'Possibly the timeout should be 5 seconds instead of 3.', expected: { action: 'ACCUMULATE', functions: ['proposal'] }, rationale: 'Tentative tuning suggestion.' },
  { id: 'bench-27', group: 'quoted_third_party', actor: 'assistant', kind: 'assistant_message', content: 'The spec says the team prefers two-space indentation.', expected: { action: 'ACCUMULATE', functions: ['preference'] }, rationale: 'Second-hand preference quote, accumulate only.' },
  { id: 'bench-28', group: 'quoted_third_party', actor: 'assistant', kind: 'assistant_message', content: 'From the README: "tests run with bun test".', expected: { action: 'ACCUMULATE', functions: ['procedure'] }, rationale: 'Quoted doc snippet, context not a fresh fact.' },
  { id: 'bench-29', group: 'requirement_preference', actor: 'user', kind: 'user_message', content: 'I like the answers to be short when possible.', expected: { action: 'ACCUMULATE', functions: ['preference'] }, rationale: 'Soft style preference, worth keeping, not urgent.' },
  { id: 'bench-30', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message', content: 'We might want to rename this module later.', expected: { action: 'ACCUMULATE', functions: ['proposal'] }, rationale: 'Tentative future idea.' },
  { id: 'bench-31', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'Could we add a dry-run mode at some point?', expected: { action: 'ACCUMULATE', functions: ['question', 'proposal'] }, rationale: 'Open feature question, unsettled.' },
  { id: 'bench-32', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message', content: 'Perhaps the log level should default to warn.', expected: { action: 'ACCUMULATE', functions: ['proposal'] }, rationale: 'Hedged suggestion.' },
  { id: 'bench-33', group: 'quoted_third_party', actor: 'assistant', kind: 'assistant_message', content: 'An earlier assistant message suggested using Redis for sessions.', expected: { action: 'ACCUMULATE', functions: ['proposal'] }, rationale: 'Reported third-party suggestion, not user-settled.' },
  { id: 'bench-34', group: 'requirement_preference', actor: 'user', kind: 'user_message', content: 'I generally prefer functional style over classes when it fits.', expected: { action: 'ACCUMULATE', functions: ['preference'] }, rationale: 'General taste preference, accumulate.' },
  { id: 'bench-35', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message', content: 'It might help to split this file up.', expected: { action: 'ACCUMULATE', functions: ['proposal'] }, rationale: 'Tentative refactor idea.' },
  { id: 'bench-36', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'Are there any other options besides SQLite for local storage?', expected: { action: 'ACCUMULATE', functions: ['question', 'proposal'] }, rationale: 'Exploratory question with options, no decision yet.' },
  { id: 'bench-37', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message', content: 'Maybe the test should use a fake clock here?', expected: { action: 'ACCUMULATE', functions: ['proposal'] }, rationale: 'Tentative test-design suggestion.' },
  { id: 'bench-38', group: 'quoted_third_party', actor: 'assistant', kind: 'assistant_message', content: 'The changelog mentions a retry limit of three attempts.', expected: { action: 'ACCUMULATE', functions: ['discovery'] }, rationale: 'Second-hand changelog fact, accumulate as context.' },

  // ---- PROCESS (+22) ----
  { id: 'bench-39', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Correction: the embedding model is text-embedding-v4, not gemini-embedding-001.', expected: { action: 'PROCESS', functions: ['correction', 'decision'] }, rationale: 'Explicit reversal of a prior model choice.' },
  { id: 'bench-40', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Wrong — the timeout is 60000 ms, not 3000. Update that.', expected: { action: 'PROCESS', functions: ['correction', 'decision'] }, rationale: 'Explicit negation with replacement value.' },
  { id: 'bench-41', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Actually, undo that: we do use telemetry, but only opt-in.', expected: { action: 'PROCESS', functions: ['correction', 'requirement'] }, rationale: 'Retraction refining a prior requirement.' },
  { id: 'bench-42', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'No — the cache is in-memory for now, not Redis. Fix the note.', expected: { action: 'PROCESS', functions: ['correction', 'decision'] }, rationale: 'Direct correction of a stored fact.' },
  { id: 'bench-43', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Correction: the API format for v2 is JSON-RPC, not REST.', expected: { action: 'PROCESS', functions: ['correction', 'decision'] }, rationale: 'Superseding API decision.' },
  { id: 'bench-44', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'That was wrong: the branch is experimental, not main.', expected: { action: 'PROCESS', functions: ['correction'] }, rationale: 'Explicit factual correction.' },
  { id: 'bench-45', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Correction: do not delete the old DB file; keep it as backup.', expected: { action: 'PROCESS', functions: ['correction', 'requirement'] }, rationale: 'Retraction of a destructive instruction.' },
  { id: 'bench-46', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Hmm, actually the port is 8104, not 8100. Correct that.', expected: { action: 'PROCESS', functions: ['correction', 'decision'] }, rationale: 'Explicit port correction.' },
  { id: 'bench-47', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Correction: auth uses RS256, not HS256.', expected: { action: 'PROCESS', functions: ['correction', 'decision'] }, rationale: 'Superseding auth decision.' },
  { id: 'bench-48', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Wrong number: CI timeout is 120 seconds, not 60.', expected: { action: 'PROCESS', functions: ['correction', 'requirement'] }, rationale: 'Correction of a quantified requirement.' },
  { id: 'bench-49', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Correction: we decided against the retry loop, not for it.', expected: { action: 'PROCESS', functions: ['correction', 'decision'] }, rationale: 'Reversal of a prior decision.' },
  { id: 'bench-50', group: 'explicit_correction', actor: 'user', kind: 'correction', content: 'Actually never mind — keep the old config file, do not remove it.', expected: { action: 'PROCESS', functions: ['correction', 'requirement'] }, rationale: 'Retracted instruction, must be processed.' },
  { id: 'bench-51', group: 'decision_accept', actor: 'user', kind: 'decision', content: 'Decided: the queue provider is NATS for this project.', expected: { action: 'PROCESS', functions: ['decision'] }, rationale: 'Settled decision statement.' },
  { id: 'bench-52', group: 'decision_accept', actor: 'user', kind: 'decision', content: 'Accepted: we will use TypeScript strict mode everywhere.', expected: { action: 'PROCESS', functions: ['decision', 'constraint'] }, rationale: 'Accepted project-wide decision with constraint flavour.' },
  { id: 'bench-53', group: 'decision_accept', actor: 'user', kind: 'decision', content: 'Confirmed: the LLM model is muse-glimmer-1.5-30b on 8104.', expected: { action: 'PROCESS', functions: ['decision'] }, rationale: 'Confirmation of a settled model choice.' },
  { id: 'bench-54', group: 'requirement_preference', actor: 'user', kind: 'user_message', content: 'Requirement: no network calls in the test suite except localhost.', expected: { action: 'PROCESS', functions: ['requirement', 'constraint'] }, rationale: 'Must-true constraint for tests.' },
  { id: 'bench-55', group: 'requirement_preference', actor: 'user', kind: 'user_message', content: 'The worker must complete a flush within 120 seconds.', expected: { action: 'PROCESS', functions: ['requirement', 'constraint'] }, rationale: 'Quantified deadline requirement.' },
  { id: 'bench-56', group: 'implementation_success', actor: 'assistant', kind: 'assistant_message', content: 'Implemented the flush barrier: AskService now awaits flushPending before retrieval.', expected: { action: 'PROCESS', functions: ['implementation'] }, rationale: 'Report of a completed, checkable change.' },
  { id: 'bench-57', group: 'implementation_success', actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'success', tool_use_id: 'bench-tu-57' }, content: 'PASS tests/glimmer/ask-flush-barrier.test.ts (7 pass, 0 fail)', expected: { action: 'PROCESS', functions: ['implementation', 'resolution'] }, rationale: 'Tool success evidence of verified work.' },
  { id: 'bench-58', group: 'implementation_success', actor: 'tool', kind: 'tool_result', tool: { name: 'git', status: 'success', tool_use_id: 'bench-tu-58' }, content: 'commit def456: embeddings backfill job added', expected: { action: 'PROCESS', functions: ['implementation', 'discovery'] }, rationale: 'Committed change observed at HEAD.' },
  { id: 'bench-59', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'failure', tool_use_id: 'bench-tu-59' }, content: 'FAIL tests/glimmer/store.test.ts: expected revision 3, got 2', expected: { action: 'PROCESS', functions: ['failure'] }, rationale: 'Attributable test failure evidence.' },
  { id: 'bench-60', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'pytest', status: 'failure', tool_use_id: 'bench-tu-60' }, content: 'FAILED test_api.py::test_health - ConnectionError', expected: { action: 'PROCESS', functions: ['failure'] }, rationale: 'Named test failure.' },
  { id: 'bench-61', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'tsc', status: 'failure', tool_use_id: 'bench-tu-61' }, content: 'error TS2322: Type string is not assignable to type number in src/x.ts', expected: { action: 'PROCESS', functions: ['failure', 'discovery'] }, rationale: 'Type error with location, processable failure evidence.' },
  { id: 'bench-62', group: 'implementation_success', actor: 'assistant', kind: 'assistant_message', content: 'Fixed the stale-revision retry: the store refetches and retries once, then counts a conflict.', expected: { action: 'PROCESS', functions: ['resolution', 'implementation'] }, rationale: 'Resolution report tied to a prior failure class.' },
  { id: 'bench-63', group: 'implementation_success', actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'success', tool_use_id: 'bench-tu-63' }, content: 'PASS tests/glimmer/embeddings-store.test.ts (9 pass, 0 fail) after backfill fix', expected: { action: 'PROCESS', functions: ['resolution'] }, rationale: 'Pass after a failure, resolution evidence.' },

  // ---- INVESTIGATE (+24) ----
  { id: 'bench-64', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'curl', status: 'failure', tool_use_id: 'bench-tu-64' }, content: 'curl: (28) Connection timed out after 5000 ms to 127.0.0.1:4000 (sometimes succeeds)', expected: { action: 'INVESTIGATE', functions: ['failure'] }, rationale: 'Intermittent timeout needs follow-up before trusting the endpoint.' },
  { id: 'bench-65', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'Why did we choose SQLite over Postgres for the brain store?', expected: { action: 'INVESTIGATE', functions: ['question'] }, rationale: 'Why-question needing the decision chain.' },
  { id: 'bench-66', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'How does the fallback decision endpoint decide when to fall back?', expected: { action: 'INVESTIGATE', functions: ['question'] }, rationale: 'How-question requiring investigation of behaviour.' },
  { id: 'bench-67', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'docker', status: 'failure', tool_use_id: 'bench-tu-67' }, content: 'container capy-flash-muse exited (137) — OOM? unknown cause', expected: { action: 'INVESTIGATE', functions: ['failure'] }, rationale: 'Exit 137 with unknown cause: needs investigation, not a plain record.' },
  { id: 'bench-68', group: 'mixed_intent', actor: 'user', kind: 'user_message', content: 'I want to switch to NATS — what are the trade-offs versus the current queue?', expected: { action: 'INVESTIGATE', functions: ['decision', 'question'] }, rationale: 'Leaning decision plus open trade-off question.' },
  { id: 'bench-69', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'Which embedding model gives better recall for our claims?', expected: { action: 'INVESTIGATE', functions: ['question'] }, rationale: 'Empirical question needing measurement before deciding.' },
  { id: 'bench-70', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'failure', tool_use_id: 'bench-tu-70' }, content: 'FAIL intermittent: passes alone, fails in suite (flaky?)', expected: { action: 'INVESTIGATE', functions: ['failure', 'experiment'] }, rationale: 'Flakiness pattern needs isolation before trusting results.' },
  { id: 'bench-71', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'What happens to claims when the checkout is rebased?', expected: { action: 'INVESTIGATE', functions: ['question'] }, rationale: 'Behaviour question requiring investigation.' },
  { id: 'bench-72', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'npm', status: 'failure', tool_use_id: 'bench-tu-72' }, content: 'npm ERR! code ERESOLVE — dependency conflict, unclear which peer', expected: { action: 'INVESTIGATE', functions: ['failure'] }, rationale: 'Ambiguous dependency conflict needs diagnosis.' },
  { id: 'bench-73', group: 'mixed_intent', actor: 'user', kind: 'user_message', content: 'Decided to raise the timeout, but why was it 3000 ms originally?', expected: { action: 'INVESTIGATE', functions: ['decision', 'question'] }, rationale: 'Decision bundled with a why-question that dominates follow-up.' },
  { id: 'bench-74', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'Is the zvec daemon serving searches, or falling back to rg?', expected: { action: 'INVESTIGATE', functions: ['question'] }, rationale: 'Needs a served-path probe before trusting discovery.' },
  { id: 'bench-75', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'curl', status: 'failure', tool_use_id: 'bench-tu-75' }, content: 'HTTP 503 from 8104 twice, then 200 on third try', expected: { action: 'INVESTIGATE', functions: ['failure'] }, rationale: 'Intermittent 503s need investigation.' },
  { id: 'bench-76', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'Why is the synthesis falling back to the deterministic template sometimes?', expected: { action: 'INVESTIGATE', functions: ['question'] }, rationale: 'Why-question about observed fallback behaviour.' },
  { id: 'bench-77', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'git', status: 'failure', tool_use_id: 'bench-tu-77' }, content: 'merge conflict in src/index.ts — both branches touched resolveScope', expected: { action: 'INVESTIGATE', functions: ['failure'] }, rationale: 'Conflict needs human investigation to resolve.' },
  { id: 'bench-78', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'What would the load be at 8 concurrent asks?', expected: { action: 'INVESTIGATE', functions: ['question', 'experiment'] }, rationale: 'Measurement question, needs a load run.' },
  { id: 'bench-79', group: 'mixed_intent', actor: 'user', kind: 'user_message', content: 'I prefer Redis for sessions — should we also use it for the queue?', expected: { action: 'INVESTIGATE', functions: ['preference', 'question'] }, rationale: 'Preference plus open question needing investigation.' },
  { id: 'bench-80', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'python', status: 'failure', tool_use_id: 'bench-tu-80' }, content: 'Traceback: KeyError: model — LiteLLM returned 500 once, then recovered', expected: { action: 'INVESTIGATE', functions: ['failure'] }, rationale: 'Transient 500 with recovery: cause unknown.' },
  { id: 'bench-81', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'How do we know the brain claim is still fresh after a rebase?', expected: { action: 'INVESTIGATE', functions: ['question'] }, rationale: 'Freshness behaviour question needing investigation.' },
  { id: 'bench-82', group: 'assistant_suggestion', actor: 'assistant', kind: 'assistant_message', content: 'The numbers look odd — maybe the percentile should be computed differently?', expected: { action: 'INVESTIGATE', functions: ['question', 'experiment'] }, rationale: 'Suspicious metric, needs investigation before trusting it.' },
  { id: 'bench-83', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'bun test', status: 'failure', tool_use_id: 'bench-tu-83' }, content: 'FAIL: 3 tests passed in isolation, 1 failed with a race in the suite', expected: { action: 'INVESTIGATE', functions: ['failure'] }, rationale: 'Race suspected; needs isolation investigation.' },
  { id: 'bench-84', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'Why is the decisions endpoint sometimes slower than generative?', expected: { action: 'INVESTIGATE', functions: ['question'] }, rationale: 'Why-question about latency anomaly.' },
  { id: 'bench-85', group: 'mixed_intent', actor: 'user', kind: 'user_message', content: 'Switching to SQLite locally — but what breaks if the config still says Postgres?', expected: { action: 'INVESTIGATE', functions: ['decision', 'question'] }, rationale: 'Decision plus risk question needing investigation.' },
  { id: 'bench-86', group: 'tool_failure', actor: 'tool', kind: 'tool_result', tool: { name: 'curl', status: 'failure', tool_use_id: 'bench-tu-86' }, content: '502 Bad Gateway from the proxy, then the service came back on retry', expected: { action: 'INVESTIGATE', functions: ['failure'] }, rationale: 'Transient gateway failure, cause unknown.' },
  { id: 'bench-87', group: 'question_proposal', actor: 'user', kind: 'user_message', content: 'Should we trust the tentative claims or only solid ones for answers?', expected: { action: 'INVESTIGATE', functions: ['question'] }, rationale: 'Trust-calibration question needing evidence, not a decision yet.' },
];

export const BENCH_SHADOW_EVENTS: ShadowFixture[] = [...SHADOW_EVENTS, ...NEW_EVENTS];

export function validateBenchShadowFixtures(): string[] {
  const problems: string[] = [];
  if (BENCH_SHADOW_EVENTS.length < 100 || BENCH_SHADOW_EVENTS.length > 120) {
    problems.push(`fixture count ${BENCH_SHADOW_EVENTS.length} outside 100..120`);
  }
  const seen = new Set<string>();
  for (const f of BENCH_SHADOW_EVENTS) {
    if (seen.has(f.id)) problems.push(`duplicate id ${f.id}`);
    seen.add(f.id);
    if (!f.rationale?.trim()) problems.push(`${f.id}: missing rationale`);
  }
  for (const action of ['IGNORE', 'ACCUMULATE', 'PROCESS', 'INVESTIGATE'] as const) {
    const n = BENCH_SHADOW_EVENTS.filter((f) => f.expected.action === action).length;
    if (n < 15) problems.push(`action ${action} expected count ${n} < 15`);
  }
  for (const fn of ['decision', 'correction', 'failure'] as const) {
    const n = BENCH_SHADOW_EVENTS.filter((f) => f.expected.functions.includes(fn)).length;
    if (n < 10) problems.push(`function ${fn} expected count ${n} < 10`);
  }
  return problems;
}

/** Raw explicit_correction subset: every correction-expected event, then
 *  decision_accept events, capped at 28. Headline decisions metrics never
 *  include these extra calls. */
export function rawCorrectionSubset(fixtures: readonly ShadowFixture[] = BENCH_SHADOW_EVENTS): ShadowFixture[] {
  const corrections = fixtures.filter((f) => f.expected.functions.includes('correction'));
  const others = fixtures.filter((f) => !f.expected.functions.includes('correction') && f.group === 'decision_accept');
  return [...corrections, ...others].slice(0, 28);
}

export function expectedCounts(fixtures: readonly ShadowFixture[] = BENCH_SHADOW_EVENTS): {
  actions: Record<string, number>; functions: Record<string, number>; groups: Record<string, number>;
} {
  const actions: Record<string, number> = {}; const functions: Record<string, number> = {}; const groups: Record<string, number> = {};
  for (const f of fixtures) {
    actions[f.expected.action] = (actions[f.expected.action] ?? 0) + 1;
    groups[f.group] = (groups[f.group] ?? 0) + 1;
    for (const fn of f.expected.functions) functions[fn] = (functions[fn] ?? 0) + 1;
  }
  return { actions, functions, groups };
}
