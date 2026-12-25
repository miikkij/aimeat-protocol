/**
 * @file src/services/operator/owner-connector.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's two acts on one person's connector: give it its anchor, and move the
 *   person's named agents onto their own key. The routes (routes/admin/owner-connector.ts, which says
 *   why the acts exist and who may call) and the MCP tool aimeat_admin_agents (actions "anchor" and
 *   "move_to_key") both run these functions, so the switch, the refusals and the record are the same.
 *
 *   The caller proves the operator first; `actor` is who the record names. An agent of the operator
 *   that holds operator:admin does both acts itself, and the person's history names that agent
 *   (Jouni, 2026-12-25).
 * @structure ConnectorActor · ConnectorAnswer · connectorAccountRefusal · anchorOwnerConnector · moveOwnerAgentsToKey
 * @usage const r = await anchorOwnerConnector({ config, storage }, actor, 'alice', { public_key });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved unchanged out of routes/admin/owner-connector.ts, so the operator's agent
 *     reaches both acts over MCP too (security review, item E2.5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { ANONYMOUS_ACCOUNT } from '../../auth/anonymous-principal.js';
import { ANCHOR_SCOPES } from '../agent/anchor.js';
import { createAnchor } from '../agent/anchor-create.js';
import { runMigration } from '../agent/key-migration.js';
import { emitChange } from '../event-bus.js';
import { recordOperatorAction } from './access-audit.js';

interface Deps { config: AimeatConfig; storage: Storage }

/** Who acted: the operator's account and the principal the session is, or the admin password's name. */
export interface ConnectorActor { operatorGhii: string; actorGaii: string }

/** An answer ready to send: the HTTP status and the response envelope. */
export interface ConnectorAnswer { status: number; body: unknown }

/** The switch and the account, asked before anything is written. Null when the act may go on. */
export async function connectorAccountRefusal({ config, storage }: Deps, name: string): Promise<ConnectorAnswer | null> {
  const refuse = (status: number, code: string, message: string): ConnectorAnswer => ({ status, body: error(config.nodeId, code, message) });
  if (!config.agentOperatorAnchors) {
    return refuse(403, 'OPERATOR_ANCHORS_OFF',
      'This node does not let its operator act on a person\'s connector (agents.operator_anchors is off). The person does it signed in themselves: aimeat connect anchor, and Move to a key on their Agents page.');
  }
  // The shared anonymous account is no person and runs no connector (change-prover, 2026-12-21).
  if (name === ANONYMOUS_ACCOUNT) {
    return refuse(403, 'ANONYMOUS_ACCOUNT', 'The shared anonymous account has no connector of its own, so nothing is added to it.');
  }
  const owner = await storage.getOwner(name);
  if (!owner) return refuse(404, 'NOT_FOUND', `No account named ${name} on this node.`);
  if (owner.disabledAt) return refuse(409, 'ACCOUNT_DISABLED', `The account ${name} is closed, so nothing is added to it.`);
  return null;
}

/** Give `owner`'s connector its anchor and record the act. */
export async function anchorOwnerConnector(
  deps: Deps, actor: ConnectorActor, owner: string, input: { name?: string; public_key: string },
): Promise<ConnectorAnswer> {
  const { config, storage } = deps;
  const refused = await connectorAccountRefusal(deps, owner);
  if (refused) return refused;
  const made = await createAnchor({ config, storage }, owner, { name: input.name, publicKeyX: input.public_key });
  if (!made.ok) return { status: made.status, body: error(config.nodeId, made.code, made.message) };
  const { agent } = made;
  await recordOperatorAction(storage, config, {
    ...actor,
    ownerOf: `${owner}@${config.nodeId}`, area: 'connector', action: 'anchor', subject: agent.name,
    data: { agent: agent.gaii },
  });
  emitChange('agents');
  return {
    status: 201,
    body: success(config.nodeId, {
      agent: { name: agent.name, gaii: agent.gaii, scopes: [...ANCHOR_SCOPES], identity_version: 2 },
      next_step: `${agent.name} is made for ${owner}. Put its key in that person's connector home with anchor: true in its config, and the connector holds it from its next start.`,
    }, [
      { description: 'The person\'s computers and what holds each', method: 'GET', url: '/v1/agents/v2/connectors' },
    ]),
  };
}

/** Move `owner`'s named agents onto their own key and record which moved. */
export async function moveOwnerAgentsToKey(
  deps: Deps, actor: ConnectorActor, owner: string, input: { agents: string[]; install_id?: string },
): Promise<ConnectorAnswer> {
  const { config, storage } = deps;
  const refused = await connectorAccountRefusal(deps, owner);
  if (refused) return refused;
  // The operator's act carries no access token of the person's, so no approval mark ties the new keys
  // to one: null, as for the person's own sign-in.
  const r = await runMigration(config, storage, owner, input.agents, (input.install_id ?? '').trim(), async () => null);
  const moved = r.status === 200 ? ((r.body as { data?: { moved?: string[] } }).data?.moved ?? []) : [];
  if (moved.length) {
    await recordOperatorAction(storage, config, {
      ...actor,
      ownerOf: `${owner}@${config.nodeId}`, area: 'connector', action: 'migrate', subject: moved.join(', '),
      data: { agents: moved.join(',') },
    });
  }
  return r;
}
