/**
 * @file src/services/federation/network/internal/roles-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The network's roles as rows of its own organism (decision P6 of 2026-12-13: a network is
 *   governed by an organism, its roles are records of that organism's workspace, and the organism's
 *   owners are the network's administrators).
 *
 *   Creating a network makes a private, invite-only organism for it with one workspace, "Network",
 *   whose row space `network-role` holds one row per role (the row id is the role id). The hub's
 *   operator, and anyone they make an owner of the organism, edit those rows with the ordinary
 *   workspace tools (aimeat_workspace_rows_append and the rest, or Pages). Nothing reaches the members
 *   until the rules are published (aimeat_federation_network action publish_rules): the hub reads the
 *   rows, checks them, and signs them as the next rules version, so a half-made edit never travels.
 * @structure ROLE_SPACE · ROLE_NAMESPACE · provisionNetworkOrganism() · writeRoleRows() · readRoleRows()
 * @usage
 *   const made = await provisionNetworkOrganism({ storage, config }, { networkId, name, owner, roles });
 *   const roles = await readRoleRows(storage, made.organismId, made.wsId);
 * @version-history
 *   2026-12-26 — The role schema brought to the current one keeps the holder it has when it is written: the
 *     organism, when the holder's account is erased meanwhile (security review portion 59).
 *   2026-12-16 — A role row may name calls (federation phase D.2).
 *   2026-12-16 — A role row may carry join "open" (federation phase C.4).
 *   2026-12-16 — A role row may carry own_nodes; the role schema of a network made before is brought to the current one when such a row is written (federation phase C.1).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { invalidateSchemaLockCache } from '../../../../storage/schema-lock-cache.js';
import { createOrganismRecord } from '../../../organism/lifecycle.js';
import { writeAsHolder } from '../../../workspace/holder-write.js';
import { provisionWorkspace } from '../../../workspace/provision.js';
import { appendRows, deleteRow, type RowCaller } from '../../../workspace-rows/row-service.js';
import { OWN_NODE_KINDS, type NetworkRole } from '../documents.js';

export const ROLE_SPACE = 'network-role';
export const ROLE_NAMESPACE = 'shared.network-roles';

const flagSchema = { type: 'boolean' };
const ROLE_SCHEMA = {
  type: 'object',
  required: ['name', 'tier', 'ttl_days', 'connects_to', 'flags'],
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80 },
    tier: { type: 'string', enum: ['member', 'visiting', 'contact'] },
    ttl_days: { type: 'integer', minimum: 1, maximum: 365 },
    connects_to: { oneOf: [{ type: 'string', enum: ['*'] }, { type: 'array', items: { type: 'string' }, maxItems: 50 }] },
    flags: {
      type: 'object', additionalProperties: false,
      properties: {
        shareCatalogue: flagSchema, replicateMemory: flagSchema, allowRouting: flagSchema, allowMessaging: flagSchema,
        allowBroadcast: flagSchema, allowSettlement: flagSchema, allowFederatedAuth: flagSchema,
      },
    },
    join: { type: 'string', enum: ['open'] },
    calls: { type: 'array', maxItems: 100, items: { type: 'string', pattern: '^aimeat_[a-z0-9_]{1,80}$' } },
    own_nodes: {
      type: 'object', additionalProperties: false, required: ['kinds', 'max', 'as_role'],
      properties: {
        kinds: { type: 'array', minItems: 1, maxItems: OWN_NODE_KINDS.length, items: { type: 'string', enum: [...OWN_NODE_KINDS] } },
        max: { type: 'integer', minimum: 1, maximum: 20 },
        as_role: { type: 'string', minLength: 2, maxLength: 48 },
      },
    },
  },
};

const README = [
  '# Network',
  '',
  'The roles of this network. Each row is one role: its name, the tier a relation of the role gets at most',
  '(member, visiting or contact), the flags it allows (catalogue, replication, routing, messages, broadcast,',
  'settlement, sign-in), how many days a membership holds, and the roles it connects to (`*` for all).',
  '',
  'An edit here reaches the member nodes only when the network\'s rules are published: ask your AI to',
  'publish the rules (aimeat_federation_network, action publish_rules). The owners of this organism are the',
  'network\'s administrators.',
].join('\n');

const callerOf = (owner: string, nodeId: string): RowCaller => {
  const ghii = `${owner}@${nodeId}`;
  return { principal: ghii, identity: ghii, owner, roles: ['owner'], scopes: [] };
};

const bodyOf = (r: NetworkRole) => ({
  name: r.name, tier: r.tier, ttl_days: r.ttl_days, connects_to: r.connects_to, flags: r.flags,
  ...(r.own_nodes ? { own_nodes: r.own_nodes } : {}),
  ...(r.join ? { join: r.join } : {}),
  ...(r.calls ? { calls: r.calls } : {}),
});

/**
 * A network made before own nodes (federation phase C.1) locked a role schema without `own_nodes`, and
 * its rows refuse the field. The schema of the role space is the node's own, so it is brought to the
 * current one, under the same holder, before rows are written.
 */
async function currentRoleSchema(storage: Storage, organismId: string, wsId: string): Promise<void> {
  const keyPattern = `organism.${organismId}.w.${wsId}.${ROLE_NAMESPACE}`;
  const held = await storage.getSchema(keyPattern, 'prefix');
  if (!held) return;
  const props = (held.schemaJson as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
  if ('own_nodes' in props && 'join' in props && 'calls' in props) return;
  // The holder the lock has when it is written: the organism takes it over when the holder's account is erased.
  await writeAsHolder(storage, { orgId: organismId, ws: wsId }, async () => (await storage.getSchema(keyPattern, 'prefix'))?.lockedBy ?? '', async lockedBy => {
    if (lockedBy) await storage.setSchema({ ...held, lockedBy, schemaJson: ROLE_SCHEMA, updatedAt: new Date().toISOString() });
  });
  invalidateSchemaLockCache(); // the storage did it before the commit
}

/** Make the network's organism and its workspace, and write the roles into it. */
export async function provisionNetworkOrganism(
  deps: { storage: Storage; config: AimeatConfig },
  input: { networkId: string; name: string; owner: string; roles: NetworkRole[] },
): Promise<{ organismId: string; wsId: string }> {
  const made = await createOrganismRecord(deps, input.owner, {
    name: `${input.name} (network)`,
    description: `Governs the AIMEAT network "${input.networkId}" that this node runs: its roles and administrators.`,
    joinPolicy: 'invite_only', visibility: 'private',
  });
  if (!made.ok) throw new Error(`The network's organism was not made: ${made.code}: ${made.message}`);
  const ws = await provisionWorkspace(deps.storage, deps.config, {
    orgId: made.organism.id, ownerName: input.owner, ownerGhii: `${input.owner}@${deps.config.nodeId}`, name: 'Network',
    manifest: {
      objectTypes: [{
        name: ROLE_SPACE, schemaRef: 'schema:federation-network/role@1', namespace: ROLE_NAMESPACE,
        backing: 'rows', cardinality: 'many', writeRole: 'member', versioned: false,
      }],
    } as unknown as Parameters<typeof provisionWorkspace>[2]['manifest'],
    schemas: { [ROLE_NAMESPACE]: ROLE_SCHEMA },
    readme: README,
  });
  await writeRoleRows(deps, { organismId: made.organism.id, wsId: ws.ws, owner: input.owner, roles: input.roles });
  return { organismId: made.organism.id, wsId: ws.ws };
}

/** Make the rows say exactly `roles`: each written under its id, and a row for a role no longer named removed. */
export async function writeRoleRows(
  deps: { storage: Storage; config: AimeatConfig },
  input: { organismId: string; wsId: string; owner: string; roles: NetworkRole[] },
): Promise<void> {
  const caller = callerOf(input.owner, deps.config.nodeId);
  if (input.roles.some(r => r.own_nodes || r.join || r.calls)) await currentRoleSchema(deps.storage, input.organismId, input.wsId);
  await appendRows(deps, caller, { organismId: input.organismId, wsId: input.wsId, space: ROLE_SPACE, rows: input.roles.map(r => ({ rowId: r.id, body: bodyOf(r) })) });
  const keep = new Set(input.roles.map(r => r.id));
  for (const id of (await readRoleRows(deps.storage, input.organismId, input.wsId)).map(r => r.id)) {
    if (!keep.has(id)) await deleteRow(deps, caller, input.organismId, input.wsId, ROLE_SPACE, id);
  }
}

/** The roles as the rows say now, unchecked: publish_rules checks them before it signs. */
export async function readRoleRows(storage: Storage, organismId: string, wsId: string): Promise<NetworkRole[]> {
  const out: NetworkRole[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const res = await storage.listWorkspaceRows({ organismId, wsId, namespace: ROLE_NAMESPACE, limit: 100, order: 'asc', ...(cursor ? { cursor } : {}) });
    for (const row of res.rows) out.push({ id: row.rowId, ...(row.body as Omit<NetworkRole, 'id'>) });
    if (!res.cursor) break;
    cursor = res.cursor;
  }
  return out;
}
