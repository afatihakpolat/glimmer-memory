import express, { Request, Response } from 'express';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { isGlimmerEnabled } from '../../../glimmer/config.js';
import { LIFECYCLE_STATES, SCOPE_KINDS, TRUST_TIERS } from '../../../glimmer/contracts.js';
import type { DashboardClaimFilters } from '../../../glimmer/dashboard/types.js';
import type { GlimmerRuntime } from '../../../glimmer/index.js';
import { isForeignBrowserRead, isOwnViewerOrigin } from './SettingsRoutes.js';

/**
 * Glimmer dashboard data routes (contract #5, unit 28).
 *
 * Flag-gated exactly like the ask route: `isGlimmerEnabled()` is a pure
 * env peek, so a flag-off request never creates a runtime, DB or data
 * dir. The store is only reached through the dynamically imported
 * `getGlimmerRuntime()` (Bun-only `bun:sqlite` store; this module must
 * never statically pull it into Node-launched consumers). Reads are
 * operator-view exact matches (see `glimmer/dashboard/types.ts`).
 */
export class GlimmerRoutes extends BaseRouteHandler {
  constructor(private readonly publicViewerUrl = '') {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/glimmer/claims', this.handleClaims.bind(this));
    app.get('/api/glimmer/claims/:id', this.handleClaimDetail.bind(this));
    app.get('/api/glimmer/stats', this.handleStats.bind(this));
  }

  private async getRuntime(res: Response): Promise<GlimmerRuntime | null> {
    // Dynamic: the Bun-only BrainStore must not be statically pulled
    // into Node-launched consumers of this route module.
    const { getGlimmerRuntime } = await import('../../../glimmer/index.js');
    const runtime = getGlimmerRuntime();
    if (!runtime) {
      res.status(503).json({ error: 'glimmer_disabled' });
      return null;
    }
    return runtime;
  }

  /** Flag first (creates nothing), then the viewer-origin guard. */
  private guard(req: Request, res: Response): boolean {
    if (!isGlimmerEnabled()) {
      res.status(503).json({ error: 'glimmer_disabled' });
      return false;
    }
    if (isForeignBrowserRead(req, (origin) => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: 'forbidden' });
      return false;
    }
    return true;
  }

  private handleClaims = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (!this.guard(req, res)) return;
    const parsed = this.parseClaimsQuery(req);
    if (!parsed) {
      res.status(400).json({ error: 'invalid_query' });
      return;
    }
    const runtime = await this.getRuntime(res);
    if (!runtime) return;
    const { claims, total } = await runtime.store.listClaimsPage(
      parsed.filters, parsed.limit, parsed.offset, runtime.config.embeddings.model,
    );
    res.json({ claims, total, limit: parsed.limit, offset: parsed.offset });
  });

  private handleClaimDetail = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (!this.guard(req, res)) return;
    const runtime = await this.getRuntime(res);
    if (!runtime) return;
    const id = this.toStringParam(req.params.id);
    const detail = id ? await runtime.store.getClaimDetail(id) : null;
    if (!detail) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(detail);
  });

  private handleStats = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (!this.guard(req, res)) return;
    const runtime = await this.getRuntime(res);
    if (!runtime) return;
    const stats = await runtime.store.getStats(runtime.config.embeddings.model);
    const counters = runtime.getDecisionCounters();
    res.json({
      ...stats,
      decisions: counters ? (counters as unknown as Record<string, unknown>) : null,
    });
  });

  private parseClaimsQuery(req: Request): { filters: DashboardClaimFilters; limit: number; offset: number } | null {
    const single = (key: string): { value: string | undefined } | null => {
      const raw = req.query[key];
      if (raw === undefined) return { value: undefined };
      if (typeof raw !== 'string') return null;
      return { value: raw };
    };
    const scopeKind = single('scopeKind');
    const projectId = single('projectId');
    const scopeKey = single('scopeKey');
    const trust = single('trust');
    const lifecycle = single('lifecycle');
    const predicate = single('predicate');
    const q = single('q');
    const limitRaw = single('limit');
    const offsetRaw = single('offset');
    if (scopeKind === null || projectId === null || scopeKey === null || trust === null
      || lifecycle === null || predicate === null || q === null || limitRaw === null || offsetRaw === null) {
      return null;
    }
    if (scopeKind.value !== undefined && !SCOPE_KINDS.includes(scopeKind.value as never)) return null;
    if (trust.value !== undefined && !TRUST_TIERS.includes(trust.value as never)) return null;
    if (lifecycle.value !== undefined && !LIFECYCLE_STATES.includes(lifecycle.value as never)) return null;
    if (projectId.value !== undefined && projectId.value.trim().length === 0) return null;
    if (scopeKey.value !== undefined && scopeKey.value.trim().length === 0) return null;
    let limit = 50;
    if (limitRaw.value !== undefined) {
      if (!/^\d+$/.test(limitRaw.value)) return null;
      limit = Number(limitRaw.value);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return null;
    }
    let offset = 0;
    if (offsetRaw.value !== undefined) {
      if (!/^\d+$/.test(offsetRaw.value)) return null;
      offset = Number(offsetRaw.value);
      if (!Number.isSafeInteger(offset) || offset < 0) return null;
    }
    const filters: DashboardClaimFilters = {};
    if (scopeKind.value !== undefined) filters.scopeKind = scopeKind.value as DashboardClaimFilters['scopeKind'];
    if (projectId.value !== undefined) filters.projectId = projectId.value;
    if (scopeKey.value !== undefined) filters.scopeKey = scopeKey.value;
    if (trust.value !== undefined) filters.trust = trust.value as DashboardClaimFilters['trust'];
    if (lifecycle.value !== undefined) filters.lifecycle = lifecycle.value as DashboardClaimFilters['lifecycle'];
    if (predicate.value !== undefined && predicate.value.trim().length > 0) filters.predicate = predicate.value.trim();
    if (q.value !== undefined && q.value.trim().length > 0) filters.q = q.value.trim();
    return { filters, limit, offset };
  }
}
