/**
 * @file src/routes/admin/capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Admin endpoints for capability management: list all, override, logs.
 * @version-history
 *   2026-12-30 - page and per_page are held to 1 and up, and per_page to 1000 (pageOf; security review portion 98).
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   v1.3.0 - 2026-12-23 - The override and the call log write the operator trail: the capability's owner
 *     reads that it was changed, and each person whose call inputs were shown reads how many (security
 *     review portion 45, F-17a1c8c3a9, F-af41715cee).
 *   v1.2.0 - 2026-10-16 - The manual aggregation trigger's answer carries `failedScans`, the source types whose scan did not complete and whose rows were left as they were (QA audit F2-01).
 *   v1.1.0 - 2026-10-05 - The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.0.0 - 2026-05-02 - Initial admin capability endpoints
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityFilter } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { singleQuery, wholeQuery } from '../../middleware/single-query.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { operatorTrail } from './operator-trail.js';

/** The page a request asks for: 50 rows of page 1 when it names none, at most 1000 rows. */
const pageOf = (query: Record<string, unknown>): { page: number; perPage: number } => ({
  page: Math.max(1, wholeQuery(query.page, 1)),
  perPage: Math.min(1000, Math.max(1, wholeQuery(query.per_page, 50) || 50)),
});

export function adminCapabilitiesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const auth = [requireAuth(), requireOperator(storage)];
  const trail = operatorTrail(config, storage);

  router.get('/v1/admin/capabilities', ...auth, singleQuery(config.nodeId, 'owner', 'source_type', 'status', 'visibility', 'search'), async (req, res) => {
    const filters: CapabilityFilter = {};
    if (req.query.owner) filters.ownerGhii = req.query.owner as string;
    if (req.query.source_type) filters.sourceType = req.query.source_type as string;
    if (req.query.status) filters.status = req.query.status as string;
    if (req.query.visibility) filters.visibility = req.query.visibility as string;
    if (req.query.search) filters.search = req.query.search as string;
    Object.assign(filters, pageOf(req.query));

    const result = await storage.listCapabilities(filters);
    res.json(success(config.nodeId, result));
  });

  router.put('/v1/admin/capabilities/:id/override', ...auth, async (req, res) => {
    const cap = await storage.getCapability(req.params.id as string);
    if (!cap) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Capability not found'));
    await storage.setCapabilityOverride(req.params.id as string, req.body);
    const updated = await storage.getCapability(req.params.id as string);
    await trail.account(req.auth!, cap.ownerGhii, { area: 'capability', action: 'override', subject: cap.name, data: { capability: cap.id } });
    res.json(success(config.nodeId, updated));
  });

  router.get('/v1/admin/capabilities/:id/logs', ...auth, singleQuery(config.nodeId, 'status'), async (req, res) => {
    const { page, perPage } = pageOf(req.query);
    const status = req.query.status as 'success' | 'error' | undefined;
    const result = await storage.listCapabilityLogs(req.params.id as string, { status, page, perPage });

    const cap = await storage.getCapability(req.params.id as string);
    // The rows hold what each caller sent, so each of those people gets one line with their count.
    const shown = new Map<string, number>();
    for (const row of result.logs) {
      const person = ownerGhiiOf(row.callerGhii);
      shown.set(person, (shown.get(person) ?? 0) + 1);
    }
    for (const [person, count] of shown) {
      const name = cap?.name ?? (req.params.id as string);
      await trail.account(req.auth!, person, { area: 'capability', action: 'read-calls', subject: name, data: { name, count: String(count) } });
    }
    res.json(success(config.nodeId, { ...result, stats: cap?.stats }));
  });

  // Trigger aggregation manually (operator only). The answer names every scan that failed
  // (`failedScans`); the rows of a failed scan's source type are left unchanged.
  router.post('/v1/admin/capabilities/aggregate', ...auth, async (_req, res) => {
    const { runCapabilityAggregation } = await import('../../services/capabilities/aggregator.js');
    const result = await runCapabilityAggregation(config, storage);
    res.json(success(config.nodeId, result));
  });

  return router;
}
