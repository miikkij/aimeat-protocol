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
 * @structure ConnectorActor · ConnectorAnswer · connectorAccountRefusal · anchorOwnerConnector · moveOwnerAgentsToKey ·
 *   recordConnectorMove
 * @usage const r = await anchorOwnerConnector({ config, storage }, actor, 'alice', { public_key });
 * @version-history
 *   2026-12-29 — connectorAccountRefusal() answers the refusal itself, for hosted-computers.ts, which asks it too.
 *   2026-12-26 — The enrolment records the move (recordConnectorMove), from the operator the grant names. It
 *     was recorded from the answer of the press, so a connector that finished later left no line on the
 *     person's history (security review portion 73, F-0137bd5d27).
 *   v1.0.0 — 2026-12-25 — Moved unchanged out of routes/admin/owner-connector.ts, so the operator's agent
 *     reaches both acts over MCP too (security review, item E2.5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentEnrolmentGrantRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { ANONYMOUS_ACCOUNT } from '../../auth/anonymous-principal.js';
import { ANCHOR_SCOPES } from '../agent-record/anchor.js';
import { createAnchor } from '../agent/anchor-create.js';
import { runMigration } from '../agent/key-migration.js';
import { emitChange } from '../event-bus.js';
import { operatorActor, recordOperatorAction } from '../operator-record/access-audit.js';

interface Deps { config: AimeatConfig; storage: Storage }

/** Who acted: the operator's account and the principal the session is, or the admin password's name. */
export interface ConnectorActor { operatorGhii: string; actorGaii: string }

/** An answer ready to send: the HTTP status and the response envelope. */
export interface ConnectorAnswer { status: number; body: unknown }

/** Why the operator may not act on a connector of this account. */
export interface ConnectorRefusal { ok: false; status: number; code: string; message: string }

/** The switch and the account, asked before anything is written. Null when the act may go on. */
export async function connectorAccountRefusal({ config, storage }: Deps, name: string): Promise<ConnectorRefusal | null> {
  const refuse = (status: number, code: string, message: string): ConnectorRefusal => ({ ok: false, status, code, message });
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
  if (refused) return { status: refused.status, body: error(config.nodeId, refused.code, refused.message) };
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

/**
 * Move `owner`'s named agents onto their own key. The enrolment that gives the keys records the act
 * (recordConnectorMove), in the one place both an answer in time and a late one pass.
 */
export async function moveOwnerAgentsToKey(
  deps: Deps, actor: ConnectorActor, owner: string, input: { agents: string[]; install_id?: string },
): Promise<ConnectorAnswer> {
  const { config, storage } = deps;
  const refused = await connectorAccountRefusal(deps, owner);
  if (refused) return { status: refused.status, body: error(config.nodeId, refused.code, refused.message) };
  // The operator's act carries no access token of the person's, so no approval mark ties the new keys
  // to one: null, as for the person's own sign-in.
  return runMigration(config, storage, owner, input.agents, (input.install_id ?? '').trim(), async () => null, actor.actorGaii);
}

/**
 * Record the operator's move of agents onto their own key, when the spent `grant` is one an operator
 * opened: its `createdBy` is then their exact principal, and not the owner. POST /v1/agents/v2/enrol calls
 * it as it spends the grant, so a move the connector finishes after the operator's press gave up is on the
 * person's history too (F-0137bd5d27).
 */
export async function recordConnectorMove({ config, storage }: Deps, grant: AgentEnrolmentGrantRecord): Promise<void> {
  if (grant.kind !== 'migrate' || grant.createdBy === grant.owner) return;
  await recordOperatorAction(storage, config, {
    ...operatorActor(grant.createdBy),
    ownerOf: `${grant.owner}@${config.nodeId}`, area: 'connector', action: 'migrate', subject: grant.agents.join(', '),
    data: { agents: grant.agents.join(',') },
  });
}
