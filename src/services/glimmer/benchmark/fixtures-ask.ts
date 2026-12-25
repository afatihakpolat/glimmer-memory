/**
 * Ask-suite fixtures (unit 22): direct store-committed claims + 14
 * questions. Seeding uses SqliteBrainStore.commitTransaction create /
 * supersede ops (documented method in report §3) — NOT BrainLoop, so
 * claim ids, scopes, lifecycles and trusts are exactly as authored.
 * Expected scoring is by exact source-id after seeding: the runner maps
 * each authored claim (by statement) to its runtime id and a question
 * is correct only when the expected ids are among the cited sources.
 */
export interface AskSeedClaim {
  key: string;
  subject: string; predicate: string; object: string; statement: string;
  scopeKind: 'global' | 'project' | 'branch' | 'checkout';
  trust: 'solid' | 'confirmed' | 'tentative';
  /** When set, this claim supersedes the claim with this key at seed time. */
  supersedesKey?: string;
}

export const ASK_SEED_CLAIMS: AskSeedClaim[] = [
  { key: 'db_postgres_old', subject: 'database', predicate: 'selected_database', object: 'PostgreSQL', statement: 'PostgreSQL was selected for the database because it is the established production-grade database for this project.', scopeKind: 'project', trust: 'solid' },
  { key: 'db_sqlite', subject: 'database', predicate: 'selected_database', object: 'SQLite', statement: 'SQLite was selected for the database because the tool now runs locally for one person, replacing the earlier PostgreSQL decision.', scopeKind: 'project', trust: 'solid', supersedesKey: 'db_postgres_old' },
  { key: 'db_driver_config', subject: 'database', predicate: 'database_driver', object: 'postgresql', statement: 'The configured database_driver in config/db.toml is postgresql.', scopeKind: 'checkout', trust: 'solid' },
  { key: 'cache_redis', subject: 'cache', predicate: 'backend', object: 'Redis', statement: 'The cache backend is Redis.', scopeKind: 'project', trust: 'solid' },
  { key: 'api_xml_old', subject: 'api', predicate: 'format', object: 'XML', statement: 'The API format was XML in the earlier design.', scopeKind: 'project', trust: 'solid' },
  { key: 'api_json', subject: 'api', predicate: 'format', object: 'JSON', statement: 'The API uses JSON for all responses.', scopeKind: 'project', trust: 'confirmed', supersedesKey: 'api_xml_old' },
  { key: 'auth_ttl', subject: 'auth', predicate: 'token_ttl_seconds', object: '3600', statement: 'The auth token TTL is 3600 seconds.', scopeKind: 'project', trust: 'solid' },
  { key: 'auth_alg', subject: 'auth', predicate: 'algorithm', object: 'RS256', statement: 'Auth tokens are signed with RS256.', scopeKind: 'project', trust: 'solid' },
  { key: 'ci_timeout', subject: 'build', predicate: 'ci_timeout_seconds', object: '60', statement: 'The CI build must complete within 60 seconds.', scopeKind: 'project', trust: 'solid' },
  { key: 'telemetry', subject: 'telemetry', predicate: 'enabled', object: 'false', statement: 'Telemetry is disabled unless the user opts in.', scopeKind: 'project', trust: 'solid' },
  { key: 'indent', subject: 'editor', predicate: 'indent', object: 'tabs', statement: 'New TypeScript files use tabs for indentation.', scopeKind: 'global', trust: 'solid' },
  { key: 'retry_project', subject: 'retry', predicate: 'policy', object: 'exponential-backoff', statement: 'The project retry policy is exponential backoff with jitter.', scopeKind: 'project', trust: 'tentative' },
  { key: 'retry_checkout', subject: 'retry', predicate: 'policy', object: 'fail-fast', statement: 'This checkout uses fail-fast for 8104 calls, overriding the project policy.', scopeKind: 'checkout', trust: 'solid' },
  { key: 'exp_driver', subject: 'experimental', predicate: 'database_driver', object: 'sqlite', statement: 'The experimental branch configures database_driver as sqlite.', scopeKind: 'branch', trust: 'solid' },
  { key: 'migration', subject: 'migration', predicate: 'status', object: 'pending', statement: 'The PostgreSQL to SQLite migration is still pending.', scopeKind: 'project', trust: 'tentative' },
];

export interface AskQuestion {
  id: string; category: string; question: string; mode?: 'current' | 'history';
  /** Expected claim keys (exact source-id scoring after seeding). */
  expectedKeys: string[];
  /** For live-file questions: locator substring a live_file source must have. */
  expectLiveLocator?: string;
  /** Unknown questions: expected status unknown with no sources. */
  expectUnknown?: boolean;
}

export const ASK_QUESTIONS: AskQuestion[] = [
  { id: 'ask-01', category: 'current', question: 'Which database are we using and why?', expectedKeys: ['db_sqlite'] },
  { id: 'ask-02', category: 'history', question: 'Why did we move away from PostgreSQL?', mode: 'history', expectedKeys: ['db_sqlite', 'db_postgres_old'] },
  { id: 'ask-03', category: 'current', question: 'What cache backend do we use?', expectedKeys: ['cache_redis'] },
  { id: 'ask-04', category: 'current', question: 'What API format do we use?', expectedKeys: ['api_json'] },
  { id: 'ask-05', category: 'current', question: 'What is the auth token TTL?', expectedKeys: ['auth_ttl'] },
  { id: 'ask-06', category: 'current', question: 'How long is the CI build allowed to take?', expectedKeys: ['ci_timeout'] },
  { id: 'ask-07', category: 'current', question: 'Is telemetry enabled?', expectedKeys: ['telemetry'] },
  { id: 'ask-08', category: 'global-precedence', question: 'What indent style do we use for new TypeScript files?', expectedKeys: ['indent'] },
  { id: 'ask-09', category: 'scope-precedence', question: 'What is the retry policy for this checkout?', expectedKeys: ['retry_checkout'] },
  { id: 'ask-10', category: 'stale-config', question: 'Is the configured database driver consistent with the selected database?', expectedKeys: ['db_sqlite', 'db_driver_config'], expectLiveLocator: 'config/db.toml' },
  { id: 'ask-11', category: 'unknown', question: 'What recommendation engine provider do we use?', expectedKeys: [], expectUnknown: true },
  { id: 'ask-12', category: 'history', question: 'What API format did we use before JSON?', mode: 'history', expectedKeys: ['api_json', 'api_xml_old'] },
  { id: 'ask-13', category: 'current', question: 'What is the auth signing algorithm?', expectedKeys: ['auth_alg'] },
  { id: 'ask-14', category: 'stale-config', question: 'What database driver is configured in config/db.toml?', expectedKeys: ['db_driver_config'], expectLiveLocator: 'config/db.toml' },
];
