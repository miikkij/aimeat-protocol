/**
 * @file src/routes/admin/usage-watch-intel.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch's findings and rules for tools outside the node, operator-only:
 *   - one finding as a signed investigation bundle (D5, services/usage-watch/bundle.ts);
 *   - the rules in force as Sigma 2.1 YAML, and a Sigma rule imported as one of the operator's own
 *     rules, saved to usage_watch.custom_rules through the same settings change as the Config page
 *     when `save` is true (F4, services/usage-watch/sigma.ts);
 *   - the findings as a STIX 2.1 bundle, and the same objects as a read-only TAXII 2.1 collection a
 *     threat intelligence platform polls with the operator's token (F6, services/usage-watch/stix.ts).
 *   Every read of findings is written to the operator's log (G8).
 * @structure usageWatchIntelRouter(config, storage)
 *   - GET  /v1/admin/usage-watch/findings/:id/bundle
 *   - GET  /v1/admin/usage-watch/rules                     ?format=json|sigma
 *   - POST /v1/admin/usage-watch/rules/import              { sigma, save? }
 *   - GET  /v1/admin/usage-watch/stix                      ?status=confirmed|open|all&days=
 *   - GET  /v1/admin/usage-watch/taxii2                    (discovery)
 *   - GET  /v1/admin/usage-watch/taxii2/api                (API root)
 *   - GET  /v1/admin/usage-watch/taxii2/api/collections
 *   - GET  /v1/admin/usage-watch/taxii2/api/collections/:id
 *   - GET  /v1/admin/usage-watch/taxii2/api/collections/:id/objects   ?added_after=
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 6).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { changeNodeSettings } from '../../services/config/admin-view.js';
import { provenanceOf } from '../../services/config/provenance.js';
import { closeMcpSessionsForGaii } from '../../mcp/session-registry.js';
import { investigationBundle } from '../../services/usage-watch/bundle.js';
import { listFindings } from '../../services/usage-watch/findings-store.js';
import { logLook } from '../../services/usage-watch/investigate.js';
import { fromSigma, rulesToSigma } from '../../services/usage-watch/sigma.js';
import { STIX_MEDIA, TAXII_COLLECTION_ID, TAXII_MEDIA, stixBundle, taxiiApiRoot, taxiiCollections, taxiiDiscovery } from '../../services/usage-watch/stix.js';
import { currentRules } from '../../services/usage-watch/watch.js';
import { validateBody } from '../../models/schemas.js';
import { RuleImportBody } from '../../models/usage-watch-schemas.js';
import type { WatchFinding } from '../../services/usage-watch/types.js';

export function usageWatchIntelRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const gate = [requireAuth(), requireOperator(storage)];
  const by = (req: Request) => ({ principal: callerOf(req, config.nodeId, storage).principal });

  router.get('/v1/admin/usage-watch/findings/:id/bundle', ...gate, async (req, res) => {
    const out = await investigationBundle(config, storage, by(req), req.params.id as string);
    if (!out) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No finding has this id; findings older than the retention are gone.')); return; }
    res.json(success(config.nodeId, out, [{ description: 'Check the node\'s signature', method: 'GET', url: `/v1/attestations/${out.attestation}` }]));
  });

  router.get('/v1/admin/usage-watch/rules', ...gate, (req, res) => {
    const { rules, problems } = currentRules(config);
    if (req.query.format === 'sigma') { res.type('application/yaml').send(rulesToSigma(rules)); return; }
    res.json(success(config.nodeId, { rules, problems }));
  });

  router.post('/v1/admin/usage-watch/rules/import', ...gate, validateBody(RuleImportBody, config.nodeId), async (req, res) => {
    const sigma = typeof req.body?.sigma === 'string' ? req.body.sigma : '';
    if (!sigma.trim() || sigma.length > 100_000) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'sigma is the rule\'s YAML, at most 100 000 characters')); return; }
    const out = fromSigma(sigma);
    if (!out.ok) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', out.message)); return; }
    if (req.body?.save !== true) { res.json(success(config.nodeId, { rule: out.rule, saved: false })); return; }
    const current = (Array.isArray(config.usageWatchCustomRules) ? config.usageWatchCustomRules : []) as Array<{ id?: string }>;
    const next = [...current.filter(r => r?.id !== out.rule.id), out.rule];
    const r = await changeNodeSettings({ config, storage, provenance: provenanceOf(config), closeMcpSessions: closeMcpSessionsForGaii }, req.auth!, [{ path: 'usage_watch.custom_rules', value: next }]);
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message, undefined, r.details)); return; }
    if (r.errors?.length) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', String((r.errors[0] as { message?: string }).message ?? 'the rule was refused'))); return; }
    res.json(success(config.nodeId, { rule: out.rule, saved: true }));
  });

  /** The findings a feed shares: confirmed by default, or open, or all; within `days`. */
  const shared = async (req: Request): Promise<WatchFinding[]> => {
    const status = String(req.query.status ?? 'confirmed');
    const days = Number(req.query.days) || undefined;
    const { items } = await listFindings(storage, config.nodeId, config.usageWatchRetentionDays, { days, limit: 1000, ...(status === 'all' ? {} : { status: status === 'open' ? 'open' : 'confirmed' }) });
    return items;
  };

  router.get('/v1/admin/usage-watch/stix', ...gate, async (req, res) => {
    const items = await shared(req);
    logLook(by(req), 'usage_watch.stix', { returned: items.length });
    res.type(STIX_MEDIA).send(JSON.stringify(stixBundle(items, config)));
  });

  // ── TAXII 2.1, read-only (one API root, one collection) ──
  const base = () => `${config.baseUrl.replace(/\/$/, '')}/v1/admin/usage-watch/taxii2/api`;
  const taxii = (res: Response, body: unknown) => res.type(TAXII_MEDIA).send(JSON.stringify(body));
  const taxiiError = (res: Response, status: number, title: string) => res.status(status).type(TAXII_MEDIA).send(JSON.stringify({ title, http_status: String(status) }));

  router.get('/v1/admin/usage-watch/taxii2', ...gate, (_req, res) => { taxii(res, taxiiDiscovery(base())); });
  router.get('/v1/admin/usage-watch/taxii2/api', ...gate, (_req, res) => { taxii(res, taxiiApiRoot()); });
  router.get('/v1/admin/usage-watch/taxii2/api/collections', ...gate, (_req, res) => { taxii(res, taxiiCollections()); });
  router.get('/v1/admin/usage-watch/taxii2/api/collections/:id', ...gate, (req, res) => {
    if (req.params.id !== TAXII_COLLECTION_ID) { taxiiError(res, 404, 'No such collection'); return; }
    taxii(res, taxiiCollections().collections[0]);
  });
  router.get('/v1/admin/usage-watch/taxii2/api/collections/:id/objects', ...gate, async (req, res) => {
    if (req.params.id !== TAXII_COLLECTION_ID) { taxiiError(res, 404, 'No such collection'); return; }
    const after = typeof req.query.added_after === 'string' ? Date.parse(req.query.added_after) : NaN;
    const items = (await shared(req)).filter(f => Number.isNaN(after) || Date.parse(f.last_at) > after);
    logLook(by(req), 'usage_watch.taxii', { returned: items.length });
    const objects = stixBundle(items, config).objects;
    res.setHeader('X-TAXII-Date-Added-First', items.length ? items.map(f => f.first_at).sort()[0] : new Date().toISOString());
    res.setHeader('X-TAXII-Date-Added-Last', items.length ? items.map(f => f.last_at).sort().at(-1) as string : new Date().toISOString());
    taxii(res, { more: false, objects });
  });

  return router;
}
