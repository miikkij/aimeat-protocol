/**
 * @file src/routes/agents-v2/anchor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/agents/v2/anchor: the owner makes a connector's anchor, the holder of a
 *   computer's connection that is not a working agent (services/agent-record/anchor.ts).
 *
 *   THE OWNER IN PERSON. Adding a principal to an account is the person's to decide, and an anchor
 *   forwards the enrolments the person approves, so the route is requireOwnerPrincipal: no agent, app
 *   grant or visitor makes one. The caller brings the anchor's public key; the private half stays on
 *   the computer that generated it (cli/connect/anchor.ts writes it to the connector's home), so the
 *   node never sees a secret and the anchor mints its own one-hour tokens from then on.
 * @structure registerAgentV2AnchorRoute(router, config, storage)
 * @usage registerAgentV2AnchorRoute(router, config, storage);
 * @version-history
 *   2026-12-22 — createAnchor() comes from services/agent/anchor-create.ts.
 *   2026-12-21 — Initial (crewfive recommendation 09).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { z } from 'zod';
import { requireAuth, requireOwnerPrincipal } from '../../auth/middleware.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { success, error } from '../../middleware/envelope.js';
import { ANCHOR_SCOPES } from '../../services/agent-record/anchor.js';
import { createAnchor } from '../../services/agent/anchor-create.js';
import { recordAccountEvent } from '../../services/account/events.js';
import { emitChange } from '../../services/event-bus.js';
import { logger } from '../../utils/logger.js';
import { resolveIdentity } from '../../utils/gaii.js';

/** The body: a name the shape rule checks in createAnchor, and the key's base64url `x` (43 characters). */
const AnchorCreateSchema = z.object({
  name: z.string().max(INPUT_LIMITS.name).optional(),
  public_key: z.string().min(1).max(INPUT_LIMITS.id),
}).strict();

export function registerAgentV2AnchorRoute(router: Router, config: AimeatConfig, storage: Storage): void {
  router.post('/v1/agents/v2/anchor', requireAuth(), requireOwnerPrincipal(), validateBody(AnchorCreateSchema, config.nodeId), async (req, res) => {
    const owner = req.auth!.owner;
    const actor = resolveIdentity(req.auth!, config.nodeId);
    const body = (req.body ?? {}) as { name?: unknown; public_key?: unknown };
    const made = await createAnchor({ config, storage }, owner, { name: body.name, publicKeyX: body.public_key });
    if (!made.ok) {
      res.status(made.status).json(error(config.nodeId, made.code, made.message));
      return;
    }
    const { agent } = made;
    // The account's own history says a principal was added, by whom and as what (an anchor).
    void recordAccountEvent(storage, {
      ownerGhii: `${owner}@${config.nodeId}`,
      kind: 'agent_connected',
      actorGaii: actor,
      subject: agent.gaii,
      link: '/v1/agents/v2/connectors',
      data: { name: agent.name, via: 'anchor' },
    }, config).catch(err => logger.warn('anchor: the account event was not recorded', { owner, agent: agent.gaii, error: String(err) }));
    logger.info('Connector anchor made', { event: 'agent_v2.anchor_created', owner, name: agent.name });
    emitChange('agents');
    res.status(201).json(success(config.nodeId, {
      agent: { name: agent.name, gaii: agent.gaii, scopes: [...ANCHOR_SCOPES], identity_version: 2 },
      next_step: `${agent.name} is made. Put its key in the connector's home (aimeat connect anchor does both) and start the connector: it holds the computer's connection and takes on the agents you approve for it, and does no work of its own.`,
    }, [
      { description: 'The computers and what holds each', method: 'GET', url: '/v1/agents/v2/connectors' },
      { description: 'Remove the anchor', method: 'DELETE', url: `/v1/agents/${agent.name}` },
    ]));
  });
}
