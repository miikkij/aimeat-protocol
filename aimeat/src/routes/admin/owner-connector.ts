/**
 * @file src/routes/admin/owner-connector.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node operator keeps one person's connector working, when the operator also runs it:
 *
 *     POST /v1/admin/owners/:name/connector-anchor   give the person's connector its anchor
 *     POST /v1/admin/owners/:name/agents/migrate     move the person's named agents onto their own key
 *
 *   THE CASE. A place bought from the store runs the person's node and their connector in one container
 *   the store's fleet service operates. Its connector was held by the person's concierge on a 90-day
 *   device credential, and the anchor (services/agent/anchor.ts) and the move to a key (POST
 *   /v1/agents/v2/migrate) are the fixes; both are the person's own acts, behind requireOwnerPrincipal,
 *   and after the sale the fleet service holds no session of the person. These two routes let the
 *   operator do exactly those two acts for one account, and nothing more (crewfive recommendation 09,
 *   phase B, option A; Jouni, 2026-12-21).
 *
 *   OFF UNLESS WHOEVER RUNS THE NODE SWITCHES IT ON. `agents.operator_anchors`
 *   (AIMEAT_AGENT_OPERATOR_ANCHORS) is immutable and false by default: a node whose operator does not
 *   run its people's connectors answers 403 OPERATOR_ANCHORS_OFF and no one can turn it on from a page
 *   or an AI. The anchor adds no power the operator of such a place lacks (the operator already runs the
 *   connector that would hold it), and on a node where that is not so the switch stays off.
 *
 *   WHAT THE PERSON SEES. Each act is the operator's in their account history (`operator_acted`,
 *   services/operator/access-audit.ts recordOperatorAction), in the operator's usage stream and in the
 *   SIEM export. The anchor shows on the computer's row (`anchors`), and the person deletes it like an
 *   agent. The move runs runMigration (routes/agents-v2/migrate.ts), the same code as the person's own
 *   press: the agents keep their name, scopes, tags and history, and only how they prove who they are
 *   changes. Only named agents are moved, never "every stuck one", so the operator says which.
 *
 *   WHO MAY CALL. The operator signed in (in person, or their agent holding operator:admin), or, while
 *   the switch is on, whoever holds the node's admin password in X-Admin-Password, compared by the one
 *   rate-limited check every admin-password route takes (services/node-admin/password.ts). The fleet
 *   service calls these routes with the password: on a place bought from the store the node's operator
 *   account IS the person, made with the setup code, and the fleet service holds only the admin password. While the
 *   switch is off a password is not compared at all and the answer is 403 OPERATOR_ANCHORS_OFF. An act
 *   by password is written under ADMIN_PASSWORD_ACTOR, a name no account can have, so the person's
 *   history records it even when the person is the operator (recordOperatorAction skips an operator's
 *   act in their own account) (Jouni, 2026-12-21).
 *
 *   Not for a disabled account (409 ACCOUNT_DISABLED): nothing is added to an account its person or the
 *   operator closed. Not for the shared anonymous account (403 ANONYMOUS_ACCOUNT): it is no person.
 * @structure ADMIN_PASSWORD_ACTOR · adminOwnerConnectorRouter(config, storage)
 * @usage router.use(adminOwnerConnectorRouter(config, storage)); in routes/admin.ts
 * @version-history
 *   2026-12-22 — createAnchor() comes from services/agent/anchor-create.ts.
 *   2026-12-21 — Both routes also take the node's admin password while agents.operator_anchors is on.
 *   2026-12-21 — Initial (crewfive recommendation 09, phase B, option A).
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { success, error } from '../../middleware/envelope.js';
import { ANCHOR_SCOPES } from '../../services/agent/anchor.js';
import { createAnchor } from '../../services/agent/anchor-create.js';
import { recordOperatorAction } from '../../services/operator/access-audit.js';
import { emitChange } from '../../services/event-bus.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { runMigration } from '../agents-v2/migrate.js';
import { ANONYMOUS_ACCOUNT } from '../../auth/anonymous-principal.js';
import { checkAdminPasswordOnNode, adminPasswordLimitedMessage } from '../../services/node-admin/password.js';

/**
 * Who an act by the node's admin password is recorded under, followed by `:<node id>`. The colon keeps
 * it out of every account's name, so it is never the person's own GHII and never lands in a person's
 * usage stream, as `dsp:` and `sso:` actors do.
 */
export const ADMIN_PASSWORD_ACTOR = 'admin-password';

const AnchorBody = z.object({
  name: z.string().max(INPUT_LIMITS.name).optional(),
  public_key: z.string().min(1).max(INPUT_LIMITS.id),
}).strict();

const MigrateBody = z.object({
  agents: z.array(z.string().min(1).max(INPUT_LIMITS.name)).min(1).max(50),
  install_id: z.string().max(INPUT_LIMITS.id).optional(),
}).strict();

export function adminOwnerConnectorRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** The switch and the account, asked before anything is written. True when the route may go on. */
  async function gate(req: Request, res: Response): Promise<string | null> {
    if (!config.agentOperatorAnchors) {
      res.status(403).json(error(config.nodeId, 'OPERATOR_ANCHORS_OFF',
        'This node does not let its operator act on a person\'s connector (agents.operator_anchors is off). The person does it signed in themselves: aimeat connect anchor, and Move to a key on their Agents page.'));
      return null;
    }
    const name = req.params.name as string;
    // The shared anonymous account is no person and runs no connector (change-prover, 2026-12-21).
    if (name === ANONYMOUS_ACCOUNT) {
      res.status(403).json(error(config.nodeId, 'ANONYMOUS_ACCOUNT', 'The shared anonymous account has no connector of its own, so nothing is added to it.'));
      return null;
    }
    const owner = await storage.getOwner(name);
    if (!owner) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No account named ${name} on this node.`));
      return null;
    }
    if (owner.disabledAt) {
      res.status(409).json(error(config.nodeId, 'ACCOUNT_DISABLED', `The account ${name} is closed, so nothing is added to it.`));
      return null;
    }
    return name;
  }

  /** Marks a request the admin password let in, for `actor`. */
  const byPassword = new WeakSet<Request>();
  type Gate = (req: Request, res: Response, next: NextFunction) => unknown;

  /**
   * The node's admin password in X-Admin-Password, or else the signed-in operator exactly as before
   * (`signedIn`, then `operator`). A password is compared only while the switch is on.
   */
  const adminPasswordOr = (signedIn: Gate, operator: Gate) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const pw = req.headers['x-admin-password'];
    if (typeof pw !== 'string' || !pw) {
      void signedIn(req, res, (err?: unknown) => { if (err) next(err); else void operator(req, res, next); });
      return;
    }
    if (!config.agentOperatorAnchors) {
      res.status(403).json(error(config.nodeId, 'OPERATOR_ANCHORS_OFF',
        'This node does not let its operator act on a person\'s connector (agents.operator_anchors is off), so the admin password opens nothing here.'));
      return;
    }
    const check = await checkAdminPasswordOnNode(config, req.ip ?? '', pw);
    if (check.kind === 'ok') { byPassword.add(req); next(); return; }
    if (check.kind === 'limited') {
      res.setHeader('Retry-After', String(check.retryAfterSec));
      res.status(429).json(error(config.nodeId, 'RATE_LIMITED', adminPasswordLimitedMessage(check), undefined,
        { setting: 'security.admin_auth_rate_limit_max', max_wrong: check.max, window_seconds: check.windowSec, retry_after_seconds: check.retryAfterSec }));
      return;
    }
    res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'The admin password is not right.'));
  };
  const operatorOrAdminPassword = [adminPasswordOr(requireAuth(), requireOperator(storage))];

  /** Who acted, for the person's history: the admin password, or the signed-in operator. */
  function actor(req: Request): { operatorGhii: string; actorGaii: string } {
    if (byPassword.has(req)) {
      const who = `${ADMIN_PASSWORD_ACTOR}:${config.nodeId}`;
      return { operatorGhii: who, actorGaii: who };
    }
    return { operatorGhii: `${req.auth!.owner}@${config.nodeId}`, actorGaii: resolveIdentity(req.auth!, config.nodeId) };
  }

  router.post('/v1/admin/owners/:name/connector-anchor', operatorOrAdminPassword, validateBody(AnchorBody, config.nodeId), async (req: Request, res: Response) => {
    const owner = await gate(req, res);
    if (!owner) return;
    const body = req.body as z.infer<typeof AnchorBody>;
    const made = await createAnchor({ config, storage }, owner, { name: body.name, publicKeyX: body.public_key });
    if (!made.ok) {
      res.status(made.status).json(error(config.nodeId, made.code, made.message));
      return;
    }
    const { agent } = made;
    await recordOperatorAction(storage, config, {
      ...actor(req),
      ownerOf: `${owner}@${config.nodeId}`, area: 'connector', action: 'anchor', subject: agent.name,
      data: { agent: agent.gaii },
    });
    emitChange('agents');
    res.status(201).json(success(config.nodeId, {
      agent: { name: agent.name, gaii: agent.gaii, scopes: [...ANCHOR_SCOPES], identity_version: 2 },
      next_step: `${agent.name} is made for ${owner}. Put its key in that person's connector home with anchor: true in its config, and the connector holds it from its next start.`,
    }, [
      { description: 'The person\'s computers and what holds each', method: 'GET', url: '/v1/agents/v2/connectors' },
    ]));
  });

  router.post('/v1/admin/owners/:name/agents/migrate', operatorOrAdminPassword, validateBody(MigrateBody, config.nodeId), async (req: Request, res: Response) => {
    const owner = await gate(req, res);
    if (!owner) return;
    const body = req.body as z.infer<typeof MigrateBody>;
    // The operator's act carries no access token of the person's, so no approval mark ties the new keys
    // to one: null, as for the person's own sign-in.
    const r = await runMigration(config, storage, owner, body.agents, (body.install_id ?? '').trim(), async () => null);
    const moved = r.status === 200 ? ((r.body as { data?: { moved?: string[] } }).data?.moved ?? []) : [];
    if (moved.length) {
      await recordOperatorAction(storage, config, {
        ...actor(req),
        ownerOf: `${owner}@${config.nodeId}`, area: 'connector', action: 'migrate', subject: moved.join(', '),
        data: { agents: moved.join(',') },
      });
    }
    res.status(r.status).json(r.body);
  });

  return router;
}
