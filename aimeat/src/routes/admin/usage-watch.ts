/**
 * @file src/routes/admin/usage-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's endpoints of the usage watch: where it stands, what it found, one
 *   finding with its evidence, one caller's or network's timeline and a search, a decision on a
 *   finding (correct its class, confirm it as an incident, dismiss it), and the demo profile. Every
 *   endpoint calls services/usage-watch/investigate.ts, which the MCP tools call too (D6), and every
 *   read is logged in the operator's own usage stream (G8).
 * @structure adminUsageWatchRouter(config, storage)
 *   - GET  /v1/admin/usage-watch
 *   - GET  /v1/admin/usage-watch/findings
 *   - GET  /v1/admin/usage-watch/findings/:id
 *   - POST /v1/admin/usage-watch/findings/:id/decide   { decision: correct | confirm | dismiss, class?, note? }
 *   - GET  /v1/admin/usage-watch/timeline
 *   - POST /v1/admin/usage-watch/profile               { profile: "demo" }
 *   - the steps' endpoints, mounted from usage-watch-steps.ts
 *   - the bundle, Sigma, STIX and TAXII endpoints, mounted from usage-watch-intel.ts
 * @version-history
 *   v1.2.0 — 2026-12-17 — Mounts the bundle, Sigma, STIX and TAXII endpoints (usage-watch-intel.ts).
 *   v1.1.0 — 2026-12-17 — Mounts the steps' endpoints (usage-watch-steps.ts).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { Router, type Request } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { changeNodeSettings } from '../../services/config/admin-view.js';
import { provenanceOf } from '../../services/config/provenance.js';
import { closeMcpSessionsForGaii } from '../../mcp/session-registry.js';
import {
  confirmFinding, correctFinding, demoProfileChanges, dismissFinding, readFinding, readFindings, readTimeline,
  watchOverview, type WatchActor,
} from '../../services/usage-watch/investigate.js';
import { CLASSES, SEVERITIES, type WatchClass, type WatchSeverity } from '../../services/usage-watch-record/types.js';
import { usageWatchStepsRouter } from './usage-watch-steps.js';
import { validateBody } from '../../models/schemas.js';
import { FindingDecisionBody, ProfileBody } from '../../models/usage-watch-schemas.js';
import { usageWatchIntelRouter } from './usage-watch-intel.js';

const STATUS_OF = { NOT_FOUND: 404, INVALID_INPUT: 400, CONFLICT: 409 } as const;
const str = (v: unknown, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : undefined; };

export function adminUsageWatchRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const by = (req: Request): WatchActor => ({ principal: callerOf(req, config.nodeId, storage).principal });
  const links = [
    { description: 'Open findings, most severe first', method: 'GET', url: '/v1/admin/usage-watch/findings?status=open' },
    { description: 'One caller or network through time', method: 'GET', url: '/v1/admin/usage-watch/timeline?actor=' },
  ];

  router.get('/v1/admin/usage-watch', requireAuth(), requireOperator(storage), async (req, res) => {
    res.json(success(config.nodeId, await watchOverview(config, storage, by(req)), links));
  });

  router.get('/v1/admin/usage-watch/findings', requireAuth(), requireOperator(storage), async (req, res) => {
    const q = req.query;
    const status = str(q.status);
    const cls = str(q.class);
    const min = str(q.min_severity);
    if (status && !['open', 'confirmed', 'dismissed'].includes(status)) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'status is open, confirmed or dismissed')); return; }
    if (cls && !CLASSES.includes(cls as WatchClass)) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `class is one of ${CLASSES.join(', ')}`)); return; }
    if (min && !SEVERITIES.includes(min as WatchSeverity)) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `min_severity is one of ${SEVERITIES.join(', ')}`)); return; }
    const out = await readFindings(config, storage, by(req), {
      ...(status ? { status: status as 'open' | 'confirmed' | 'dismissed' } : {}), ...(cls ? { class: cls as WatchClass } : {}),
      ...(min ? { min_severity: min as WatchSeverity } : {}), rule: str(q.rule), kind: num(q.kind), actor: str(q.actor), source: str(q.source),
      days: num(q.days), limit: num(q.limit),
    });
    res.json(success(config.nodeId, out));
  });

  router.get('/v1/admin/usage-watch/findings/:id', requireAuth(), requireOperator(storage), async (req, res) => {
    const f = await readFinding(config, storage, by(req), req.params.id as string);
    if (!f) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No finding has this id; findings older than the retention are gone.')); return; }
    res.json(success(config.nodeId, { finding: f }, [
      { description: 'The caller through time', method: 'GET', url: `/v1/admin/usage-watch/timeline?actor=${encodeURIComponent(f.actor)}` },
      { description: 'The network through time', method: 'GET', url: `/v1/admin/usage-watch/timeline?source=${encodeURIComponent(f.source)}` },
    ]));
  });

  router.post('/v1/admin/usage-watch/findings/:id/decide', requireAuth(), requireOperator(storage), validateBody(FindingDecisionBody, config.nodeId), async (req, res) => {
    const id = req.params.id as string;
    const decision = str(req.body?.decision);
    const note = str(req.body?.note, 500);
    const who = by(req);
    const r = decision === 'correct' ? await correctFinding(config, storage, who, id, req.body?.class, note)
      : decision === 'confirm' ? await confirmFinding(config, storage, who, id, note)
      : decision === 'dismiss' ? await dismissFinding(config, storage, who, id, note)
      : { ok: false as const, code: 'INVALID_INPUT' as const, message: 'decision is correct (with class), confirm or dismiss' };
    if (!r.ok) { res.status(STATUS_OF[r.code]).json(error(config.nodeId, r.code, r.message)); return; }
    res.json(success(config.nodeId, { finding: r.finding, ...('incident' in r && r.incident ? { incident: r.incident } : {}) }));
  });

  router.get('/v1/admin/usage-watch/timeline', requireAuth(), requireOperator(storage), async (req, res) => {
    const q = req.query;
    const query = { actor: str(q.actor), source: str(q.source), target: str(q.target), act: str(q.act), from: str(q.from), to: str(q.to), limit: num(q.limit) };
    if (!query.actor && !query.source && !query.target && !query.act) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Name at least one of actor, source, target or act.'));
      return;
    }
    res.json(success(config.nodeId, await readTimeline(config, storage, by(req), query)));
  });

  router.post('/v1/admin/usage-watch/profile', requireAuth(), requireOperator(storage), validateBody(ProfileBody, config.nodeId), async (req, res) => {
    if (str(req.body?.profile) !== 'demo') { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'profile is "demo"')); return; }
    const r = await changeNodeSettings({ config, storage, provenance: provenanceOf(config), closeMcpSessions: closeMcpSessionsForGaii }, req.auth!, demoProfileChanges());
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message, undefined, r.details)); return; }
    res.json(success(config.nodeId, { applied: r.applied, errors: r.errors }));
  });

  // The steps, the operator's and the person's endpoints (usage-watch-steps.ts).
  router.use(usageWatchStepsRouter(config, storage));
  // The bundle, Sigma, STIX and TAXII (usage-watch-intel.ts).
  router.use(usageWatchIntelRouter(config, storage));

  return router;
}
