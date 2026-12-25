import { Database } from 'bun:sqlite';
import { applyBrainMigrations } from './schema.js';

/**
 * Brain-store connection setup. Pragmas mirror
 * src/services/sqlite/connection.ts (WAL, busy_timeout 5000, foreign_keys
 * ON, synchronous NORMAL, journal_size_limit) so the brain file behaves
 * like the legacy store, but kept local so the glimmer store has no
 * dependency on the legacy logger/store modules.
 */

export const BRAIN_SQLITE_BUSY_TIMEOUT_MS = 5000;
export const BRAIN_SQLITE_JOURNAL_SIZE_LIMIT_BYTES = 4194304;

export function applyBrainStorePragmas(db: Database): void {
  db.run(`PRAGMA busy_timeout = ${BRAIN_SQLITE_BUSY_TIMEOUT_MS}`);
  db.run('PRAGMA foreign_keys = ON');
  db.run('PRAGMA synchronous = NORMAL');
  db.run(`PRAGMA journal_size_limit = ${BRAIN_SQLITE_JOURNAL_SIZE_LIMIT_BYTES}`);
  // On ':memory:' this reports 'memory' instead of switching; harmless.
  db.run('PRAGMA journal_mode = WAL');
}

export function openBrainDatabase(dbPath: string): Database {
  const db = new Database(dbPath);
  try {
    applyBrainStorePragmas(db);
    applyBrainMigrations(db);
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Preserve the original initialization error.
    }
    throw error;
  }
}
