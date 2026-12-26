/**
 * @file src/routes/handover/handover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A handover over REST (services/handover/): what a leaving person hands to a team.
 *
 *   GET  /v1/handover                          the person's own topics and the places they can hand over to
 *   POST /v1/handover/topics/:topic/decide     the person's decision on one topic: hand_over, keep, delete
 *   GET  /v1/organisms/:id/handover            the team's side: the handed-over documents, and for an
 *                                              owner or admin the counts per person
 *   GET  /v1/admin/handover[?owner=<name>]     the operator's side: counts per account
 *
 *   WHY THE FIRST TWO TAKE ONLY THE PERSON. A topic is prepared by the person's AI with the ordinary
 *   memory tool, and that is as far as an AI goes. Reading the drafts through this route and deciding
 *   on one are behind requireOwnerPrincipal: an agent, an app holding a grant, an ecosystem app and an
 *   operator acting for somebody are all refused, so nothing but the person's own press makes a topic
 *   the team's. There is no MCP tool for the decision on purpose.
 * @structure handoverRouter(config, storage)
 * @usage app.use(handoverRouter(config, storage));
 * @version-history
 *   v1.0.2 — 2026-12-26 — A decision may name the `version` of the topic that was read. The team's side is
 *     read through the caller's own reader, and an agent the organism does not admit is refused.
 *   v1.0.1 — 2026-12-06 — The decision's body is checked with DecideBody (validateBody): a decision that
 *     is not one of the three is 400 VALIDATION_ERROR with the field named.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, requireOperator } from '../../auth/middleware.js';
import { requireOwnerPrincipal } from '../../auth/account-security.js';
import { refuseAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { detectLocale, LOCALES, type Locale } from '../../i18n.js';
import { readerFor } from '../../services/classification/reader.js';
import { HandoverError } from '../../services/handover/contract.js';
import { listOwnTopics, decideTopic, placeHandover, operatorHandover } from '../../services/handover/topics.js';

/** POST /v1/handover/topics/:topic/decide, as openapi.yaml states it. Other fields pass, as before. */
const DecideBody = z.looseObject({
  decision: z.enum(['hand_over', 'keep', 'delete']),
  organism_id: z.string().max(INPUT_LIMITS.id).optional(),
  lang: z.enum(['en', 'fi', 'es']).optional(),
  version: z.number().int().optional(),
});

const OWN_ONLY ='Only the person, signed in, reads and decides their own handover. An AI prepares the drafts with the memory tools; the decision is pressed on the page Ask someone who knows.';

export function handoverRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const session = [requireAuth(), refuseAnonymousPrincipal()];
  const person = [...session, requireOwnerPrincipal(OWN_ONLY)];

  /** Answer a service call: its value in the envelope, or its refusal with its own status and code. */
  const send = async (res: Response, work: Promise<unknown>): Promise<void> => {
    try {
      res.json(success(config.nodeId, await work));
    } catch (err) {
      if (!(err instanceof HandoverError)) throw err;
      res.status(err.status).json(error(config.nodeId, err.code, err.message));
    }
  };
  const who = (req: Request) => {
    const caller = callerOf(req, config.nodeId, storage);
    return { owner: caller.owner, ownerGhii: caller.ownerGhii, principal: caller.principal };
  };
  const langOf = (req: Request): Locale => {
    const asked = (req.body as { lang?: unknown } | undefined)?.lang;
    return typeof asked === 'string' && LOCALES.includes(asked as Locale) ? asked as Locale : detectLocale(req.headers['accept-language']);
  };

  router.get('/v1/handover', ...person, async (req, res) => {
    await send(res, listOwnTopics(deps, who(req)));
  });

  router.post('/v1/handover/topics/:topic/decide', ...person, validateBody(DecideBody, config.nodeId), async (req, res) => {
    const body = req.body as z.infer<typeof DecideBody>;
    const decision = body.decision;
    const organismId = typeof body.organism_id === 'string' && body.organism_id ? body.organism_id : undefined;
    await send(res, decideTopic(deps, who(req), String(req.params.topic), {
      decision, ...(organismId ? { organismId } : {}), ...(body.version !== undefined ? { version: body.version } : {}), lang: langOf(req),
    }));
  });

  router.get('/v1/organisms/:id/handover', ...session, requireScope('organism:read'), async (req, res) => {
    await send(res, placeHandover(deps, { ...who(req), reader: readerFor(deps, req.auth) }, String(req.params.id)));
  });

  router.get('/v1/admin/handover', requireAuth(), requireOperator(storage), async (req, res) => {
    const owner = typeof req.query.owner === 'string' && req.query.owner ? req.query.owner : undefined;
    await send(res, operatorHandover(deps, owner));
  });

  return router;
}
