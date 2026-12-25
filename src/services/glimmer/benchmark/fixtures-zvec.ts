/**
 * Zvec-vs-rg fixtures (unit 22): three queries over a temp workspace
 * written by the runner. `expected` = relevant file set (author
 * labelled). Distractors contain near-miss words; only files whose
 * content is actually about the queried concept are expected.
 */
export interface ZvecQueryFixture {
  id: string; query: string; expected: string[];
  files: Array<{ path: string; content: string }>;
}

export const ZVEC_QUERIES: ZvecQueryFixture[] = [
  {
    id: 'zq-1', query: 'database driver configuration', expected: ['config/db.toml', 'src/config/database.ts'],
    files: [
      { path: 'config/db.toml', content: '[database]\ndatabase_driver = "postgresql"\nmax_connections = 10\n' },
      { path: 'src/config/database.ts', content: 'export const databaseDriver = process.env.DATABASE_DRIVER ?? "postgresql";\n// database driver selection lives here\n' },
      { path: 'src/other.ts', content: 'export function add(a: number, b: number) { return a + b; }\n' },
      { path: 'docs/notes.md', content: '# Notes\nThe database is mentioned here only in passing about backups.\n' },
    ],
  },
  {
    id: 'zq-2', query: 'flush barrier ask pending correction', expected: ['src/ask/flush.ts', 'tests/ask-flush.test.ts'],
    files: [
      { path: 'src/ask/flush.ts', content: 'export async function waitForFlushBarrier() {\n  // flush barrier: await flushPending before retrieval so pending_correction does not leak\n}\n' },
      { path: 'tests/ask-flush.test.ts', content: 'it("flush barrier returns answered after pending correction flushes", () => {});\n' },
      { path: 'src/ask/other.ts', content: 'export const unrelated = 42;\n' },
      { path: 'docs/flush.md', content: '# Flush\nWater flushes pipes. Not related to asks.\n' },
    ],
  },
  {
    id: 'zq-3', query: 'embedding vector search recall', expected: ['src/embeddings/search.ts', 'docs/embeddings.md'],
    files: [
      { path: 'src/embeddings/search.ts', content: 'export function searchVectors(queryVector: number[]) {\n  // dense embedding vector search for recall@5 evaluation\n}\n' },
      { path: 'docs/embeddings.md', content: '# Embeddings\nVector search recall@5 is measured against FTS-only retrieval.\n' },
      { path: 'src/embeddings/noop.ts', content: 'export class NoopEmbeddings {}\n' },
      { path: 'README.md', content: '# Project\nA memory system. Nothing about vectors here.\n' },
    ],
  },
];
