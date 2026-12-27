/**
 * @file ecosystem-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The GEAI (ecosystem app) event plane HTTP surface: the INBOUND event ingress a GEAI
 *   posts to (over its tunnel or directly), and the owner-facing OUTBOUND subscription CRUD. Inbound
 *   events are authenticated as the emitting GEAI (the app + geai come from the token, never the body,
 *   so an app can't spoof another's events), audit-logged, and replayed into the workflow engine's
 *   `ecosystem.event` trigger. Additive — no agent/owner path is touched.
 * @structure
 *   - POST /v1/ecosystem/events            — GEAI emits an inbound event (role ecosystem, scope events:emit)
 *   - GET  /v1/ecosystem/subscriptions     — owner lists outbound subscriptions
 *   - POST /v1/ecosystem/subscriptions     — owner subscribes a GEAI to an outbound event
 *   - DELETE /v1/ecosystem/subscriptions   — owner removes a subscription (?app=&event=)
 * @usage app.use(ecosystemEventsRouter(config, storage));
 * @version-history
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   2026-11-04 — The running workflow engine and connector tunnel manager are read from nodeContext() (services/node-context.ts) in place of
 *     getActiveWorkflowEngine, getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   v1.3.0 — 2026-11-01 — POST /subscriptions refuses a match of more than 16 fields (400, an event
 *     carries two) and a list past quota.memory_max_value_size_kb (413, naming the DELETE route and the
 *     setting); subscriptions are kept per owner (secaudit2026oct31w2 round 12,
 *     ecosystem-subscriptions:node-wide-registry-unbounded-size).
 *   v1.2.0 — 2026-10-27 — POST /read-through answers a reference that one ecosystem app wrote naming
 *     another app from its cached metadata (reason `ref_names_another_app`) instead of invoking the
 *     other app (secaudit2026oct26, ecosystem-read-through:ref-target-unbound-to-writer).
 *   v1.1.0 — 2026-09-29 — POST /read-through shows the ecosystem_ref record through presentMemory,
 *     the classification check (TARGET-082 V4); a record the caller may not see answers 404.
 *   v1.0.0 — 2026-06-14 — Created for ecosystem events & triggers (chunk 2).
 */
import { Router } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRole, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery } from '../middleware/single-query.js';
import { parseGEAI, buildGEAI } from '../utils/gaii.js';
import { nodeContext } from '../services/node/context.js';
import { getOwnerScopeMemory } from '../services/owner-scope/memory.js';
import { readerFor } from '../services/classification/reader.js';
import { presentMemory } from '../services/classification/present-memory.js';
import { ECOSYSTEM_EVENT_VERSION } from '../models/ecosystem-event-schemas.js';
import {
  listSubscriptions, addSubscription, removeSubscriptions, appendInboundEcosystemLog,
  EcosystemSubscriptionsFullError, type EcosystemSubscription,
} from '../services/ecosystem/events.js';
import { logger } from '../utils/logger.js';

const InboundEventBody = z.object({
  event: z.string().min(1).max(120),
  version: z.number().int().min(1).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

/**
 * The most fields one subscription's match names. A match passes only when the event carries every
 * field it names, and an outbound event carries two (memory.write: key and owner_gaii; binding.revoked:
 * geai and reason), so a match past this never delivers. Without it one request could store a match
 * the size of the whole request body (secaudit2026oct31w2 round 12).
 */
const MATCH_FIELDS_MAX = 16;

const SubscriptionBody = z.object({
  app: z.string().min(1).max(100),
  event: z.string().min(1).max(120),               // outbound event name, or '*'
  match: z.record(z.string().max(120), z.string().max(400))
    .refine(m => Object.keys(m).length <= MATCH_FIELDS_MAX, {
      message: `match names at most ${MATCH_FIELDS_MAX} fields; an event has fewer, so a match with more never delivers. Name only the fields to filter on, such as key`,
    })
    .optional(),
  transport: z.array(z.enum(['tunnel', 'webhook'])).min(1).optional(),
});

export function ecosystemEventsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // ── POST /v1/ecosystem/events — a GEAI emits an inbound event ──
  router.post('/v1/ecosystem/events', requireAuth(), requireRole('ecosystem'), requireScope('events:emit'), async (req, res) => {
    const parsed = InboundEventBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.issues.map(i => i.message).join('; ')));
      return;
    }
    const geai = req.auth!.sub;                                  // authoritative — pinned at tunnel upgrade
    const app = req.auth!.eco_app ?? parseGEAI(geai)?.app;       // the bound app name from the token
    if (!app) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Could not resolve the emitting app from the GEAI'));
      return;
    }
    const event = parsed.data.event;
    const version = parsed.data.version ?? ECOSYSTEM_EVENT_VERSION;
    const data = parsed.data.data ?? {};
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;

    // Audit log (per-GEAI, capped) then fuel the workflow engine's ecosystem.event triggers.
    await appendInboundEcosystemLog(storage, geai, { event, version, timestamp: new Date().toISOString(), data });
    nodeContext().workflow?.onEcosystemEvent(app, event, version, ownerGhii, data)
      .catch(e => logger.error('ecosystem.event trigger dispatch failed', { app, event, error: String(e) }));

    res.json(success(config.nodeId, { accepted: true, app, event, version }));
  });

  // ── GET /v1/ecosystem/subscriptions — owner lists outbound subscriptions ──
  router.get('/v1/ecosystem/subscriptions', requireAuth(), requireRole('owner'), singleQuery(config.nodeId, 'app'), async (req, res) => {
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const appFilter = req.query.app as string | undefined;
    let geai: string | undefined;
    if (appFilter) {
      const rec = await storage.getEcosystemAppByOwnerAndApp(req.auth!.owner, appFilter);
      geai = rec?.geai ?? '__none__';
    }
    const subs = await listSubscriptions(storage, config.nodeId, ownerGhii, geai);
    res.json(success(config.nodeId, { subscriptions: subs }));
  });

  // ── POST /v1/ecosystem/subscriptions — owner subscribes a GEAI to an outbound event ──
  router.post('/v1/ecosystem/subscriptions', requireAuth(), requireRole('owner'), async (req, res) => {
    const parsed = SubscriptionBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.issues.map(i => i.message).join('; ')));
      return;
    }
    const { app, event, match, transport } = parsed.data;
    const rec = await storage.getEcosystemAppByOwnerAndApp(req.auth!.owner, app);
    if (!rec) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Ecosystem app "${app}" not found under owner "${req.auth!.owner}"`));
      return;
    }
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const sub: Omit<EcosystemSubscription, 'createdAt'> = {
      geai: rec.geai, ownerGhii, event, match,
      transport: transport ?? ['tunnel', 'webhook'],
    };
    // One owner's list is one memory value, so it holds what any memory value may hold.
    let stored: EcosystemSubscription;
    try {
      stored = await addSubscription(storage, config.nodeId, sub, { maxBytes: config.memoryMaxValueSizeKb * 1024 });
    } catch (err) {
      if (!(err instanceof EcosystemSubscriptionsFullError)) throw err;
      res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED',
        `Your ecosystem subscriptions would take ${err.bytes} bytes, past the ${config.memoryMaxValueSizeKb} kB one memory value may hold. `
        + 'Remove the ones you no longer use with DELETE /v1/ecosystem/subscriptions?app=<app>&event=<event>, '
        + 'or ask the operator to raise quota.memory_max_value_size_kb.', 413,
        { limit_kb: config.memoryMaxValueSizeKb, setting: 'quota.memory_max_value_size_kb' }));
      return;
    }
    res.json(success(config.nodeId, { subscription: stored }));
  });

  // ── POST /v1/ecosystem/read-through — fetch live content behind an ecosystem_ref ──
  // AIMEAT stores only a reference (pointer + schema + cached metadata), never the live content. This
  // reads through to the ecosystem app over the tunnel on demand and returns the result WITHOUT
  // persisting it. If the GEAI is offline, returns the cached metadata + a read_through_unavailable flag.
  router.post('/v1/ecosystem/read-through', requireAuth(), requireRole('owner'), async (req, res) => {
    const key = (req.body?.key as string | undefined);
    if (!key) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'key is required'));
      return;
    }
    const stored = await getOwnerScopeMemory(storage, config.nodeId, req.auth!.owner, key);
    // The cached title and schema go into the answer, so the reference record passes the
    // classification check first; one this reader may not see reads as absent (TARGET-082).
    const rec = stored ? await presentMemory(readerFor({ storage, config }, req.auth), stored) : null;
    const ref = rec?.value as { _type?: string; app?: string; remoteId?: string; readCapability?: string; schema?: unknown; title?: string; updatedAt?: string } | undefined;
    if (!ref || ref._type !== 'ecosystem_ref' || !ref.app) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No ecosystem_ref found at that key'));
      return;
    }
    const cached = { app: ref.app, remoteId: ref.remoteId, schema: ref.schema, title: ref.title, updatedAt: ref.updatedAt };
    // A reference an ecosystem app wrote reads through that app only. One app does not make another
    // run an action with the owner as the caller; the owner gets the cached metadata instead
    // (secaudit2026oct26, ref-target-unbound-to-writer). The owner's own references, and an agent's,
    // which acts for the owner, read through the app they name as before.
    const writerApp = stored ? parseGEAI(stored.ownerGaii)?.app : undefined;
    if (writerApp && writerApp !== ref.app) {
      res.json(success(config.nodeId, { read_through_unavailable: true, reason: 'ref_names_another_app', cached }));
      return;
    }
    const geai = buildGEAI(ref.app, req.auth!.owner, config.nodeId);
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const mgr = nodeContext().tunnel;
    if (!mgr) {
      res.json(success(config.nodeId, { read_through_unavailable: true, reason: 'tunnel_unavailable', cached }));
      return;
    }
    try {
      const reply = await mgr.invokeOnPrincipal(geai, {
        capability: ref.readCapability ?? '__read__',
        input: { remoteId: ref.remoteId },
        caller: ownerGhii,
      });
      if (!reply.ok) {
        res.json(success(config.nodeId, { read_through_unavailable: true, reason: 'ecosystem_refused', cached }));
        return;
      }
      res.json(success(config.nodeId, { content: reply.result, schema: ref.schema, cached }));
    } catch (err: unknown) {
      const code = (err as { code?: string }).code ?? 'ECOSYSTEM_OFFLINE';
      res.json(success(config.nodeId, { read_through_unavailable: true, reason: code, cached }));
    }
  });

  // ── DELETE /v1/ecosystem/subscriptions?app=&event= — owner removes subscription(s) ──
  router.delete('/v1/ecosystem/subscriptions', requireAuth(), requireRole('owner'), singleQuery(config.nodeId, 'app', 'event'), async (req, res) => {
    const app = req.query.app as string | undefined;
    const event = req.query.event as string | undefined;
    if (!app) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'app query parameter is required'));
      return;
    }
    const rec = await storage.getEcosystemAppByOwnerAndApp(req.auth!.owner, app);
    if (!rec) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Ecosystem app "${app}" not found under owner "${req.auth!.owner}"`));
      return;
    }
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const removed = await removeSubscriptions(storage, config.nodeId, ownerGhii, rec.geai, event);
    res.json(success(config.nodeId, { removed }));
  });

  return router;
}
