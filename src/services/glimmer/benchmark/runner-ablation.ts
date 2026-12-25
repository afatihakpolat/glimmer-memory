/**
 * Embeddings ablation (unit 22): reuse the §3 seeded store (real
 * :4000 gemini-embedding-2 vectors backfilled at seed time), then run
 * the same 6 queries through dense (searchVectors limit 5) and
 * FTS-only (searchText limit 5) retrieval at store level.
 */
import type { SeededAskStore } from './runner-ask.js';
import { recallAtK } from './metrics.js';

export interface AblationQuery { id: string; query: string; expectedKeys: string[] }

export const ABLATION_QUERIES: AblationQuery[] = [
  { id: 'emb-1', query: 'which database is selected', expectedKeys: ['db_sqlite'] },
  { id: 'emb-2', query: 'cache backend Redis', expectedKeys: ['cache_redis'] },
  { id: 'emb-3', query: 'API format JSON', expectedKeys: ['api_json'] },
  { id: 'emb-4', query: 'auth token TTL seconds', expectedKeys: ['auth_ttl'] },
  { id: 'emb-5', query: 'retry policy fail-fast checkout', expectedKeys: ['retry_checkout'] },
  { id: 'emb-6', query: 'telemetry opt-in disabled', expectedKeys: ['telemetry'] },
];

export interface AblationRow {
  id: string; query: string; expectedIds: string[];
  denseIds: string[]; denseRecallAt5: number | null; denseMs: number;
  ftsIds: string[]; ftsRecallAt5: number | null; ftsMs: number;
}

export async function runAblation(seeded: SeededAskStore): Promise<AblationRow[]> {
  // Query checkout then project tiers (as AskService does) and union,
  // deduped, before taking the top 5 — otherwise checkout-scoped
  // claims would be unreachable by construction.
  const scopes = [
    { kind: 'checkout' as const, project_id: seeded.resolved.project_id, key: seeded.resolved.checkout_id },
    { kind: 'project' as const, project_id: seeded.resolved.project_id, key: null },
  ];
  const { OpenAiCompatibleEmbeddingsEndpoint } = await import('../endpoints/embeddings.js');
  const emb = new OpenAiCompatibleEmbeddingsEndpoint({ baseUrl: 'http://127.0.0.1:4000/v1', model: 'gemini-embedding-2', timeoutMs: 10_000 });
  const rows: AblationRow[] = [];
  for (const q of ABLATION_QUERIES) {
    const expectedIds = q.expectedKeys.map((k) => seeded.claimIds.get(k)!).filter(Boolean);
    let denseIds: string[] = []; let denseMs = 0;
    try {
      const t0 = Date.now();
      const result = await emb.embed({ texts: [q.query] });
      const vector = result.vectors[0];
      if (vector) {
        for (const scope of scopes) {
          const hits = await seeded.store.searchVectors({ queryVector: vector, scope, model: result.model, limit: 5 });
          for (const h of hits) if (!denseIds.includes(h.claim_id)) denseIds.push(h.claim_id);
        }
      }
      denseMs = Date.now() - t0;
    } catch { denseIds = []; }
    const t1 = Date.now();
    let ftsIds: string[] = [];
    try {
      for (const scope of scopes) {
        for (const h of await seeded.store.searchText(q.query, scope, 5)) if (!ftsIds.includes(h.claim_id)) ftsIds.push(h.claim_id);
      }
    } catch { /* keep partial */ }
    const ftsMs = Date.now() - t1;
    // Display the top 5 exactly as scored (union of tiers, deduped, first 5).
    rows.push({ id: q.id, query: q.query, expectedIds, denseIds: denseIds.slice(0, 5), denseRecallAt5: recallAtK(denseIds, expectedIds, 5), denseMs, ftsIds: ftsIds.slice(0, 5), ftsRecallAt5: recallAtK(ftsIds, expectedIds, 5), ftsMs });
  }
  return rows;
}
