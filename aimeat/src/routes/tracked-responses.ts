/**
 * @file tracked-responses.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Generic REST surface for Tracked Responses — the Memory Contract that owes a (possibly
 *   federated) reply to an inbox message once a watched memory key satisfies a condition. Protocol-only:
 *   it reads/writes owner memory + reads direct messages; no service-specific logic. Create authoritatively
 *   derives the reply target from the stored message (the client is not trusted for it). See
 *   docs/specs/tracked-response-contract.md and docs/coding-guidelines/memory-contracts.md.
 * @structure
 *   - GET    /v1/tracked-responses/spec              -- self-description (open)
 *   - POST   /v1/tracked-responses/evaluate-due      -- evaluate the caller's own contracts now
 *   - POST   /v1/tracked-responses                   -- create from a message
 *   - GET    /v1/tracked-responses[?state=]          -- list the caller's contracts
 *   - GET    /v1/tracked-responses/:id               -- one contract
 *   - GET    /v1/tracked-responses/:id/draft         -- the suggested reply (approve mode)
 *   - POST   /v1/tracked-responses/:id/evaluate      -- evaluate one contract now
 *   - POST   /v1/tracked-responses/:id/replied       -- mark replied (after manual send)
 *   - POST   /v1/tracked-responses/:id/cancel        -- cancel + deregister
 * @usage app.use(trackedResponsesRouter(config, storage, peers));
 * @version-history
 *   2026-12-30 — The bodies are read through models/tracked-response-schemas.ts: a field of another type or
 *     over its limit is 400 INVALID_INPUT (security review portion 98, V3-2).
 *   2026-12-26 — POST /fill asks that the caller reads the workspace it names (consumer accounts phase 3).
 *   2026-12-26 — POST answers the memory limits' refusal (413 QUOTA_EXCEEDED) when a new contract does not
 *     fit in the account's memory (security review portion 65, coherence C3).
 *   v1.2.1 — 2026-12-22 — A refused AI call answers its details (reason, fix, settingsUrl).
 *   v1.0.0 — 2026-06-21 — Initial Tracked Response routes (first Memory Contract instance).
 *   v1.1.0 — 2026-09-29 — The triage passes the caller's classification reader (TARGET-082).
 *   v1.2.0 — 2026-09-29 — TARGET-082 V4: GET /:id/draft passes the draft record through the caller's
 *     ContentReader (presentMemory); a draft the reader may not see reads as null.
 */
import { Router, type Request, type Response } from 'express';
import type { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { callerOf } from '../middleware/caller.js';
import { resolveIdentity, parseGaiiLoose } from '../utils/gaii.js';
import { messagePreview } from '../utils/messaging.js';
import type { DeliveryCtx } from '../services/message-delivery/delivery.js';
import {
  createTrackedResponse, getTrackedResponse, listTrackedResponses, cancelTrackedResponse,
  markReplied, evaluateOwnerTrackedResponses, evaluateTrackedKey, TRACKED_RESPONSE_SPEC,
  TrackedResponseRefused, type CreateTrackedResponseInput,
} from '../services/message/tracked-response.js';
import type { TrackedResponseState } from '../services/message/tracked-contract.js';
import {
  TrackedResponseCreateSchema, TrackedResponseClassifySchema, TrackedResponseFillSchema, TrackedResponseRepliedSchema,
} from '../models/tracked-response-schemas.js';
import { triageMessage, fillRecord } from '../services/message/tracked-classify.js';
import { canReadWorkspace } from '../services/place/access.js';
import { readerFor } from '../services/classification/reader.js';
import { presentMemory } from '../services/classification/present-memory.js';
import { NotebookAiError } from '../services/notebook/ai.js';

export function trackedResponsesRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Router {
  const router = Router();
  const ctx: DeliveryCtx = { config, storage, peers };
  const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);
  /** The body in the schema's shape, or null once the refusal is sent. */
  const bodyOf = <T>(schema: z.ZodType<T>, req: Request, res: Response): T | null => {
    const parsed = schema.safeParse(req.body ?? {});
    if (parsed.success) return parsed.data;
    res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
      parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
    return null;
  };

  // GET /v1/tracked-responses/spec — self-description (open; any honoring system can fetch it).
  router.get('/v1/tracked-responses/spec', (_req, res) => {
    res.json(success(config.nodeId, TRACKED_RESPONSE_SPEC));
  });

  // POST /v1/tracked-responses/classify — AI triage: form the INTENT for a message as an actionable
  // record (which organism/workspace + record TYPE + title/content + completion condition). Owner-scoped
  // (decrypts the caller's own model key). No AI key → 4xx (the feature is gated on AI).
  router.post('/v1/tracked-responses/classify', requireAuth(), requireRole('owner'), async (req, res) => {
    const body = bodyOf(TrackedResponseClassifySchema, req, res);
    if (!body) return;
    const { text } = body;
    req.setTimeout(600_000);
    res.setTimeout(600_000);
    try {
      const viewerGaii = resolve(req);
      const result = await triageMessage(storage, config, { gaii: viewerGaii, ownerName: req.auth!.owner as string, viewerGaii, text, reader: readerFor({ storage, config }, req.auth) });
      res.json(success(config.nodeId, result));
    } catch (e) {
      if (e instanceof NotebookAiError) { res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details)); return; }
      res.status(500).json(error(config.nodeId, 'TRIAGE_FAILED', (e as Error).message));
    }
  });

  // POST /v1/tracked-responses/fill — produce a record value conforming to the chosen record type's
  // ACTUAL schema (AI-authored per workspace, any shape), plus the schema-correct completion condition
  // + inject field. Validated against the schema before returning. Owner-scoped.
  router.post('/v1/tracked-responses/fill', requireAuth(), requireRole('owner'), async (req, res) => {
    const b = bodyOf(TrackedResponseFillSchema, req, res);
    if (!b) return;
    // The record type's schema is the workspace's content and goes to the caller's own AI provider, so the
    // caller must read the workspace. One they may not read and one that is not there are one answer.
    const caller = callerOf(req, config.nodeId, storage);
    const organism = await storage.getOrganism(b.organism_id);
    if (!organism || !await canReadWorkspace(storage, config, organism, caller.auth.sub, caller.owner, caller.principal, b.ws)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Workspace not found'));
      return;
    }
    req.setTimeout(600_000);
    res.setTimeout(600_000);
    try {
      const result = await fillRecord(storage, config, {
        gaii: resolve(req), organismId: b.organism_id, wsId: b.ws, namespace: b.namespace,
        recordId: b.record_id, message: b.message, title: b.title || '', content: b.content || '',
      });
      res.json(success(config.nodeId, result));
    } catch (e) {
      if (e instanceof NotebookAiError) { res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details)); return; }
      res.status(500).json(error(config.nodeId, 'FILL_FAILED', (e as Error).message));
    }
  });

  // POST /v1/tracked-responses/evaluate-due — evaluate the caller's own contracts now (test/manual).
  router.post('/v1/tracked-responses/evaluate-due', requireAuth(), requireRole('owner'), async (req, res) => {
    try {
      const result = await evaluateOwnerTrackedResponses(ctx, resolve(req));
      res.json(success(config.nodeId, result));
    } catch (e) {
      res.status(500).json(error(config.nodeId, 'EVALUATE_FAILED', (e as Error).message));
    }
  });

  // POST /v1/tracked-responses — create from an inbox message the caller owns.
  router.post('/v1/tracked-responses', requireAuth(), requireRole('owner'), async (req, res) => {
    const ownerGhii = resolve(req);
    const body = bodyOf(TrackedResponseCreateSchema, req, res);
    if (!body) return;

    // Authoritatively derive the reply target from the stored message (never trust the client).
    const msg = await storage.getDirectMessage(body.message_id, ownerGhii);
    if (!msg) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such message in your mailbox'));
      return;
    }
    const peerGhii = msg.direction === 'inbound' ? msg.senderGhii : msg.recipientGhii;

    const mode = body.response?.mode === 'auto' ? 'auto' : 'approve';
    const input: CreateTrackedResponseInput = {
      title: (body.title && body.title.trim()) || messagePreview(msg.body) || 'Tracked response',
      tier: body.tier ?? undefined,
      source: {
        kind: 'message',
        messageId: msg.id,
        conversationId: msg.conversationId,
        peerGhii,
        ownerGhii,
        originNodeId: parseGaiiLoose(peerGhii).node || config.nodeId,
        preview: messagePreview(msg.body),
      },
      watch: { key: body.watch.key, condition: { field: body.watch.condition.field, equals: body.watch.condition.equals } },
      references: body.references || {},
      response: {
        channel: 'message.reply',
        mode,
        template: body.response?.template ?? undefined,
        inject: body.response?.inject?.field ? { from: body.response.inject.from ?? undefined, field: body.response.inject.field } : undefined,
      },
    };

    try {
      const c = await createTrackedResponse(ctx, ownerGhii, input, req.auth);
      res.status(201).json(success(config.nodeId, { trackedResponse: c }, [
        { description: 'View contract', method: 'GET', url: `/v1/tracked-responses/${c.id}` },
      ]));
    } catch (e) {
      if (e instanceof TrackedResponseRefused) { res.status(e.status).json(error(config.nodeId, e.code, e.message)); return; }
      res.status(500).json(error(config.nodeId, 'CREATE_FAILED', (e as Error).message));
    }
  });

  // GET /v1/tracked-responses[?state=] — list.
  router.get('/v1/tracked-responses', requireAuth(), requireRole('owner'), async (req, res) => {
    const state = req.query.state as TrackedResponseState | undefined;
    const list = await listTrackedResponses(storage, resolve(req), state);
    res.json(success(config.nodeId, { trackedResponses: list }));
  });

  // GET /v1/tracked-responses/:id — one.
  router.get('/v1/tracked-responses/:id', requireAuth(), requireRole('owner'), async (req, res) => {
    const c = await getTrackedResponse(storage, resolve(req), req.params.id as string);
    if (!c) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such tracked response')); return; }
    res.json(success(config.nodeId, { trackedResponse: c }));
  });

  // GET /v1/tracked-responses/:id/draft — the suggested reply built when an approve-mode contract fired.
  router.get('/v1/tracked-responses/:id/draft', requireAuth(), requireRole('owner'), async (req, res) => {
    const ownerGhii = resolve(req);
    const c = await getTrackedResponse(storage, ownerGhii, req.params.id as string);
    if (!c) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such tracked response')); return; }
    const stored = c.delivery.draftKey ? await storage.getMemory(ownerGhii, c.delivery.draftKey) : null;
    const draft = stored ? await presentMemory(readerFor({ storage, config }, req.auth), stored) : null;
    res.json(success(config.nodeId, { draft: draft?.value ?? null, source: c.source, state: c.state }));
  });

  // POST /v1/tracked-responses/:id/evaluate — evaluate this contract's watched key now.
  router.post('/v1/tracked-responses/:id/evaluate', requireAuth(), requireRole('owner'), async (req, res) => {
    const c = await getTrackedResponse(storage, resolve(req), req.params.id as string);
    if (!c) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such tracked response')); return; }
    try {
      await evaluateTrackedKey(ctx, c.watch.key);
      const updated = await getTrackedResponse(storage, resolve(req), req.params.id as string);
      res.json(success(config.nodeId, { trackedResponse: updated }));
    } catch (e) {
      res.status(500).json(error(config.nodeId, 'EVALUATE_FAILED', (e as Error).message));
    }
  });

  // POST /v1/tracked-responses/:id/replied — mark replied after the owner sent the (edited) draft.
  router.post('/v1/tracked-responses/:id/replied', requireAuth(), requireRole('owner'), async (req, res) => {
    const body = bodyOf(TrackedResponseRepliedSchema, req, res);
    if (!body) return;
    const c = await markReplied(storage, resolve(req), req.params.id as string, body.sent_message_id ?? undefined);
    if (!c) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such tracked response')); return; }
    res.json(success(config.nodeId, { trackedResponse: c }));
  });

  // POST /v1/tracked-responses/:id/cancel — cancel + deregister.
  router.post('/v1/tracked-responses/:id/cancel', requireAuth(), requireRole('owner'), async (req, res) => {
    const c = await cancelTrackedResponse(storage, resolve(req), req.params.id as string);
    if (!c) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such tracked response')); return; }
    res.json(success(config.nodeId, { trackedResponse: c }));
  });

  return router;
}
