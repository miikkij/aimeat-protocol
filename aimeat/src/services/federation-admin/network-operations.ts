/**
 * @file src/services/federation-admin/network-operations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an operator (or the operator's AI) does with networks, in one place for every
 *   surface: the REST routes (routes/federation-peer/network.ts) and the MCP tool
 *   aimeat_federation_network call these and nothing else.
 *
 *   status · create · roles (publish the next rules) · invite (one-time code with a role) · revoke ·
 *   join · connect. The hub's revoke also parks the hub's own link to that member, so a withdrawn
 *   member loses the hub at once and the other members at their next sync round.
 * @structure NetworkDeps · networkStatus() · createNetworkOp() · publishRolesOp() · previewRulesOp() · publishRulesOp() · inviteOp() ·
 *   REJOIN_CHOICES · revokeOp() · joinOp() · connectOp() · leaveOp() · syncOp() · distributionOp() · rolesProblem()
 * @usage
 *   const out = await inviteOp(deps, { network: 'acme', role: 'sisainen', createdBy: 'alice' });
 * @version-history
 *   2026-12-23 — A membership shows documents_refused: the hub's documents this node did not take
 *     (security review portion 47).
 *   2026-12-23 — A withdrawal takes `rejoin` (any, or new_code: only a new code lets the server back), and
 *     previewRulesOp answers what a publish would change, with a digest publishRulesOp takes (security
 *     review portion 47).
 *   2026-12-16 — rolesProblem checks a role's calls, and the clean roles keep them (federation phase D.2).
 *   2026-12-16 — joinOp joins with a code or, for a network with an open role, with the network's id alone (federation phase C.4).
 *   2026-12-16 — inviteOp takes tags, which the member's credential carries (federation phase C.2).
 *   2026-12-16 — rolesProblem checks a role's own_nodes (ownNodesProblem), and the clean roles keep it (federation phase C.1).
 *   2026-12-16 — A withdrawn member, or one that left, loses what the hub kept for it (federation phase B.4).
 *   v1.4.0 — 2026-12-15 — A network the node runs shows `relayed_today`: what its hub passed on between
 *     members and what came back refused (federation phase 5.1).
 *   v1.3.0 — 2026-12-14 — A one-time code carries the hub's key fingerprint; connect and leave take
 *     `hub`; a member shows `hub_seen_at`; a withdrawal and a new rules version give the hub's links
 *     what every network still gives them (findings L1 to L4 of federation phase 4).
 *   v1.2.0 — 2026-12-13 — status shows each member's version, health and the rules it holds, and the
 *     members behind (member-status.ts, V8); distributionOp ties the network's AIMEAT group, and a
 *     withdrawn member leaves it (distribution.ts, V9; federation phase 3).
 *   v1.1.0 — 2026-12-13 — A published rules version reaches the hub's own links to its members; a
 *     member leaves a network (leaveOp); a renewal's superseded credential is not listed.
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { emitChange } from '../event-bus.js';
import { mintLinkInvite } from '../federation/link-invites.js';
import { coerceTier, tierRank } from '../federation-record/tiers.js';
import { OWN_NODE_KINDS, ROLE_FLAG_NAMES, defaultRoles, networkIdProblem, roleIdProblem, type NetworkRole, type OwnNodesRule, type RoleFlags } from '../federation/network/documents.js';
import { provisionNetworkOrganism, readRoleRows, writeRoleRows } from './internal/roles-organism.js';
import {
  createNetwork, getHubNetwork, listHubNetworks, listMemberships, publishRoles, revokeMember, NetworkStoreError,
  type HubNetwork, type Membership,
} from '../federation/network/store.js';
import { connectToMember, joinNetwork, leaveNetwork, syncMemberships, type ReceiveHeld } from '../federation/network/member.js';
import { connectAcrossAgreement, syncAgreementLinks } from '../federation/network/agreement-member.js';
import { followHandovers } from '../federation/network/agreement-handover.js';
import { hubSideFlags } from '../federation/network/admission.js';
import { appliedOf } from '../federation/network/links.js';
import { applyNetworkRelations } from '../federation/network/relations.js';
import { hubKeyFingerprint } from '../federation/network/documents.js';
import { memberStatusRows } from './member-status.js';
import { linkDistribution, syncNetworkGroup } from './network-distribution.js';
import { getSoftwareVersion } from '../../utils/version.js';
import { relayCounts } from '../federation/network/relay-hub.js';
import { dropAllHeld } from '../federation/network/relay-hold.js';
import { ROLE_CALL_RE } from '../federation/network/role-calls.js';
import { changesInWords, rulesPreview, type RoleChange, type RulesPreview } from './internal/rules-preview.js';
import { PUBLISH_WITHOUT_DIGEST_REMOVED_IN } from '../../config/federation.js';
import { noteDeprecatedUse, removedFrom } from '../telemetry/deprecation.js';

/**
 * A published rules version reaches the hub's own links to its members: each gets the relation its
 * role now gives, or is parked when its role is gone. The relation the earlier rules gave counts as
 * what the network applied, so an operator's own change to such a link is kept (links.ts).
 */
async function applyRulesToHubLinks(deps: NetworkDeps, before: HubNetwork, after: HubNetwork): Promise<void> {
  for (const member of after.members.filter(m => !m.revokedAt && !m.supersededAt)) {
    const was = before.roles.find(r => r.id === member.role);
    // The row gets what every network gives it now, this one by its new rules (relations.ts, finding
    // L4 of federation phase 4); it is parked when none does.
    await applyNetworkRelations(deps, member.nodeId, { prior: was ? appliedOf(hubSideFlags(was)) : undefined });
  }
}

export interface NetworkDeps {
  storage: Storage;
  config: AimeatConfig;
  peers: Map<string, PeerInfo>;
  /** What a sync runs the envelopes the hub kept for this node with (member.ts ReceiveHeld). */
  receiveHeld?: ReceiveHeld;
}

type Refusal = { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
const fromStore = (err: unknown): Refusal => {
  if (err instanceof NetworkStoreError) return refuse(err.status, err.code, err.message);
  throw err;
};

const hubSummary = (n: HubNetwork) => ({
  id: n.id, name: n.name, created_at: n.createdAt, rules_version: n.rulesVersion, revocations_version: n.revocationsVersion,
  organism_id: n.organismId ?? null, roles_workspace: n.rolesWorkspace ?? null,
  roles: n.roles,
  members: n.members.filter(m => !m.revokedAt && !m.supersededAt).map(m => ({
    node_id: m.nodeId, node_url: m.nodeUrl, role: m.role, tags: m.tags, expires_at: m.expiresAt,
    ...(m.movedTo ? { moved_to: m.movedTo, moved_at: m.movedAt ?? null } : {}),
    // A person's own node names its person and kind (federation phase C.1).
    ...(m.owner ? { owner: m.owner, own_kind: m.ownKind ?? null } : {}),
  })),
  hub_own_nodes: n.hubOwnNodes ?? null,
  // Members that moved to the network this one was handed over to (agreement-handover.ts, federation phase 4).
  moved: n.members.filter(m => m.movedTo && !m.revokedAt && !m.supersededAt).length,
  withdrawn: new Set(n.members.filter(m => m.revokedAt).map(m => m.nodeId)).size,
  // The servers withdrawn "only with a new code", with the role each had last.
  needs_new_code: [...new Map(n.members.filter(m => m.newCodeFrom).sort((a, b) => a.issuedAt.localeCompare(b.issuedAt))
    .map(m => [m.nodeId, { node_id: m.nodeId, role: m.role, withdrawn_at: m.newCodeFrom! }])).values()],
});

/** The network's name and role names from the rules text this member stored after verifying it. */
function rulesNames(m: Membership): { name: string; roles: Map<string, string> } {
  try {
    const rules = JSON.parse(m.rules.text) as { name?: string; roles?: { id: string; name: string }[] };
    return { name: rules.name ?? m.network, roles: new Map((rules.roles ?? []).map(r => [r.id, r.name])) };
  } catch (err) {
    // The stored text was verified when it arrived; a text that does not parse shows the ids.
    return { name: `${m.network} (${(err as Error).message})`, roles: new Map() };
  }
}

const memberSummary = (m: Membership) => {
  const names = rulesNames(m);
  return {
    id: m.network, name: names.name, hub: m.hub, hub_url: m.hubUrl, role: m.role, role_name: names.roles.get(m.role) ?? m.role,
    expires_at: m.expiresAt, rules_version: m.rulesVersion, revocations_version: m.revocationsVersion, joined_at: m.joinedAt,
    hub_seen_at: m.hubSeenAt ?? null,
    // Documents of the hub this node did not take: while `revocations` stands here, no withdrawal arrives.
    ...(m.documentRefusals ? { documents_refused: m.documentRefusals } : {}),
    connections: (m.connections ?? []).map(c => ({
      node_id: c.nodeId, role: c.role, role_name: names.roles.get(c.role) ?? c.role, since: c.at, dropped: c.droppedWhy ?? null,
      ...(c.agreement ? { agreement: c.agreement, partner_role: c.partnerRole ?? null } : {}),
    })),
    // The network's agreements with other networks, as the hub gave them, and when the partner's withdrawals were last fetched.
    // With a handover this node follows, the new network's last refusal (agreement-handover.ts).
    agreements: (m.agreements ?? []).map(a => ({
      id: a.id, ended: !!a.end, partner_revocations_at: m.partnerRevocations?.[a.id]?.at ?? null,
      ...(a.handover ? { handover: true } : {}), ...(m.handoverRefusals?.[a.id] ? { handover_refused: m.handoverRefusals[a.id] } : {}),
    })),
  };
};

/**
 * A network this node runs, with how each member stands (member-status.ts, decision V8): its version
 * and health, the rules and withdrawals it holds, and `behind`, the members that need attention.
 */
async function hubView(deps: NetworkDeps, n: HubNetwork) {
  const status = await memberStatusRows(deps.storage, n, deps.peers, getSoftwareVersion());
  return {
    ...hubSummary(n),
    distribution_group: n.distributionGroupId ?? null,
    member_status: status,
    // What the hub passed on between members today, and what came back refused (relay-hub.ts, phase 5.1).
    relayed_today: await relayCounts(deps.storage, n.id),
    behind: status.filter(s => s.rules_behind || (s.versions_behind ?? 0) > 0 || (s.health !== null && s.health !== 'active')).map(s => s.node_id),
  };
}

/** The networks this node runs and the networks it belongs to. */
export async function networkStatus(deps: NetworkDeps): Promise<{ hub: Awaited<ReturnType<typeof hubView>>[]; member: ReturnType<typeof memberSummary>[] }> {
  return {
    hub: await Promise.all((await listHubNetworks(deps.storage)).map(n => hubView(deps, n))),
    member: (await listMemberships(deps.storage)).map(memberSummary),
  };
}

/**
 * Tie the network's AIMEAT group (distribution.ts, decision V9): `group` is a group id, `new` makes
 * one, `none` unties it.
 */
export async function distributionOp(
  deps: NetworkDeps, input: { network: string; group: string; by: string },
): Promise<{ ok: true; network: string; group: string | null; added: number; removed: number } | Refusal> {
  if (typeof input.group !== 'string' || !input.group.trim()) {
    return refuse(400, 'VALIDATION_ERROR', 'group is an AIMEAT group id of this node, "new" to make one, or "none" to untie it.');
  }
  const out = await linkDistribution(deps, input);
  if (out.ok) emitChange('federation');
  return out;
}

/** What is wrong with a role list an operator sends, or null. */
/**
 * Null when `rule` is a usable own_nodes rule for people of nodes in `holder` (left out is usable), else
 * what is wrong. The role an own node is admitted in must exist and give no more than the holder's tier,
 * so a person's own node never outranks their home node (federation phase C.1). Exported for the
 * hub's own people's rule, which has no holder.
 */
export function ownNodesProblem(rule: unknown, holder: Pick<NetworkRole, 'tier'> | null, roles: NetworkRole[]): string | null {
  if (rule === undefined) return null;
  const r = rule as Partial<OwnNodesRule> | null;
  if (!r || typeof r !== 'object') return 'own_nodes is { kinds, max, as_role }.';
  if (!Array.isArray(r.kinds) || r.kinds.length === 0 || r.kinds.some(k => !(OWN_NODE_KINDS as readonly string[]).includes(k))) {
    return `own_nodes.kinds is a list of ${OWN_NODE_KINDS.join(', ')}.`;
  }
  if (typeof r.max !== 'number' || !Number.isInteger(r.max) || r.max < 1 || r.max > 20) return 'own_nodes.max is 1 to 20.';
  const as = roles.find(x => x.id === r.as_role);
  if (!as) return `own_nodes.as_role names a role the list does not have: "${String(r.as_role)}".`;
  if (as.own_nodes) return `own_nodes.as_role "${as.id}" may not itself let people attach own nodes.`;
  if (holder && tierRank(coerceTier(as.tier)) > tierRank(coerceTier(holder.tier))) {
    return `own_nodes.as_role "${as.id}" gives a higher tier than the role itself; an own node never outranks its person's home node.`;
  }
  return null;
}

export function rolesProblem(roles: unknown): string | null {
  if (!Array.isArray(roles) || roles.length === 0 || roles.length > 50) return 'roles is a list of 1 to 50 roles.';
  const seen = new Set<string>();
  for (const r of roles as Partial<NetworkRole>[]) {
    const idProblem = roleIdProblem(r?.id);
    if (idProblem) return idProblem;
    if (seen.has(r.id!)) return `The role "${r.id}" appears twice.`;
    seen.add(r.id!);
    if (typeof r.name !== 'string' || !r.name.trim() || r.name.length > 80) return `The role "${r.id}" needs a name of at most 80 characters.`;
    if (!['member', 'visiting', 'contact'].includes(String(r.tier))) return `The role "${r.id}" has tier member, visiting or contact (genesis is not given by a network).`;
    if (typeof r.ttl_days !== 'number' || !Number.isInteger(r.ttl_days) || r.ttl_days < 1 || r.ttl_days > 365) return `The role "${r.id}" holds 1 to 365 days (ttl_days).`;
    if (r.connects_to !== '*' && (!Array.isArray(r.connects_to) || r.connects_to.some(c => typeof c !== 'string'))) return `The role "${r.id}" connects_to '*' or a list of role ids.`;
    if (!r.flags || typeof r.flags !== 'object') return `The role "${r.id}" needs flags.`;
    for (const k of Object.keys(r.flags)) {
      if (!ROLE_FLAG_NAMES.includes(k as keyof RoleFlags)) return `The role "${r.id}" names an unknown flag "${k}". Flags: ${ROLE_FLAG_NAMES.join(', ')}.`;
      if (typeof (r.flags as Record<string, unknown>)[k] !== 'boolean') return `The role "${r.id}" flag "${k}" is true or false.`;
    }
  }
  for (const r of roles as NetworkRole[]) {
    if (r.join !== undefined && r.join !== 'open') return `The role "${r.id}" has join "open" or none.`;
    if (r.join === 'open' && coerceTier(r.tier) !== 'contact') return `The role "${r.id}" is open to any node, so its tier is contact.`;
    if (r.calls !== undefined && (!Array.isArray(r.calls) || r.calls.length > 100 || r.calls.some(t => typeof t !== 'string' || !ROLE_CALL_RE.test(t)))) {
      return `The role "${r.id}" names calls as a list of at most 100 tool names (aimeat_…).`;
    }
    const own = ownNodesProblem(r.own_nodes, r, roles as NetworkRole[]);
    if (own) return `The role "${r.id}" ${own}`;
    if (Array.isArray(r.connects_to)) {
      const unknown = r.connects_to.find(c => !seen.has(c));
      if (unknown) return `The role "${r.id}" connects to a role the list does not have: "${unknown}".`;
    }
  }
  return null;
}

const cleanRoles = (roles: NetworkRole[]): NetworkRole[] => roles.map(r => ({
  id: r.id, name: r.name.trim(), tier: coerceTier(r.tier), ttl_days: r.ttl_days,
  connects_to: r.connects_to === '*' ? '*' : [...r.connects_to],
  flags: Object.fromEntries(ROLE_FLAG_NAMES.filter(n => r.flags[n] !== undefined).map(n => [n, r.flags[n] === true])) as Partial<RoleFlags>,
  ...(r.own_nodes ? { own_nodes: { kinds: [...new Set(r.own_nodes.kinds)], max: r.own_nodes.max, as_role: r.own_nodes.as_role } } : {}),
  ...(r.join === 'open' ? { join: 'open' as const } : {}),
  ...(r.calls ? { calls: [...new Set(r.calls)] } : {}),
}));

export async function createNetworkOp(
  deps: NetworkDeps, input: { id: string; name: string; createdBy: string; roles?: NetworkRole[] },
): Promise<{ ok: true; network: ReturnType<typeof hubSummary> } | Refusal> {
  const idProblem = networkIdProblem(input.id);
  if (idProblem) return refuse(400, 'VALIDATION_ERROR', idProblem);
  if (input.roles !== undefined) {
    const p = rolesProblem(input.roles);
    if (p) return refuse(400, 'VALIDATION_ERROR', p);
  }
  if (await getHubNetwork(deps.storage, input.id)) return refuse(409, 'NETWORK_EXISTS', `This node already runs a network "${input.id}".`);
  const roles = input.roles ? cleanRoles(input.roles) : defaultRoles();
  // The network's organism first (decision P6), so the record names it from its first version.
  const made = await provisionNetworkOrganism(deps, { networkId: input.id, name: input.name.trim(), owner: input.createdBy, roles });
  try {
    const net = await createNetwork(deps.storage, deps.config, {
      id: input.id, name: input.name.trim(), createdBy: input.createdBy, roles, organismId: made.organismId, rolesWorkspace: made.wsId,
    });
    emitChange('federation');
    return { ok: true, network: hubSummary(net) };
  } catch (err) { return fromStore(err); }
}

/** The roles the network's organism holds now, checked as a role list sent here is, with the network they were read beside. */
async function rolesToPublish(deps: NetworkDeps, network: string): Promise<{ ok: true; net: HubNetwork; roles: NetworkRole[] } | Refusal> {
  const net = await getHubNetwork(deps.storage, network);
  if (!net) return refuse(404, 'NETWORK_NOT_FOUND', `This node runs no network "${network}".`);
  if (!net.organismId || !net.rolesWorkspace) return refuse(409, 'NO_ROLES_ORGANISM', 'This network keeps its roles in its own record only; publish them with the roles action.');
  const rows = await readRoleRows(deps.storage, net.organismId, net.rolesWorkspace);
  const p = rolesProblem(rows);
  if (p) return refuse(400, 'VALIDATION_ERROR', `The roles in the network's workspace are not ready to publish: ${p}`);
  return { ok: true, net, roles: cleanRoles(rows) };
}

/** What a publish would change in the rules in force, and the digest that names it (rules-preview.ts). Writes nothing. */
export async function previewRulesOp(deps: NetworkDeps, input: { network: string }): Promise<({ ok: true } & RulesPreview) | Refusal> {
  const read = await rolesToPublish(deps, input.network);
  return read.ok ? { ok: true, ...rulesPreview(read.net, read.roles) } : read;
}

/** What a publish without a digest answers until PUBLISH_WITHOUT_DIGEST_REMOVED_IN. */
const WITHOUT_DIGEST = `A publish that names no digest signs what the rows say at that moment. From ${PUBLISH_WITHOUT_DIGEST_REMOVED_IN} it is refused: read the preview first, and send its digest.`;

/**
 * Publish the roles the network's organism holds now as the next rules version. With the `digest` of a
 * preview exactly the roles it showed are signed, over the rules it compared them to; when either moved
 * since, nothing is published and the refusal carries the new difference.
 */
export async function publishRulesOp(
  deps: NetworkDeps, input: { network: string; digest?: string },
): Promise<{ ok: true; network: ReturnType<typeof hubSummary>; changes: RoleChange[]; deprecated?: { removed_in: string; message: string } } | Refusal> {
  const read = await rolesToPublish(deps, input.network);
  if (!read.ok) return read;
  const { net, roles } = read;
  const seen = rulesPreview(net, roles);
  const moved = (now: RulesPreview): Refusal => ({
    ...refuse(409, 'RULES_CHANGED', `The roles or the rules in force changed after that preview, so nothing was published. The difference now: ${changesInWords(now.changes)} Publish it with the digest ${now.digest}.`),
    details: { ...now },
  });
  if (input.digest !== undefined && input.digest !== seen.digest) return moved(seen);
  if (input.digest === undefined) {
    if (removedFrom(PUBLISH_WITHOUT_DIGEST_REMOVED_IN)) return refuse(400, 'DIGEST_REQUIRED', 'A publish names the digest of the preview it was decided from. Read the preview first, and send its digest.');
    noteDeprecatedUse({
      kind: 'network_publish_without_digest', removedIn: PUBLISH_WITHOUT_DIGEST_REMOVED_IN, notice: 'The rules of a network were published without the digest of their preview.',
      successor: `/v1/federation/networks/${encodeURIComponent(net.id)}/publish/preview`,
    });
  }
  try {
    const published = await publishRoles(deps.storage, deps.config, net.id, roles, input.digest === undefined ? undefined : net.rulesVersion);
    await applyRulesToHubLinks(deps, net, published);
    emitChange('federation');
    return {
      ok: true, network: hubSummary(published), changes: seen.changes,
      ...(input.digest === undefined ? { deprecated: { removed_in: PUBLISH_WITHOUT_DIGEST_REMOVED_IN, message: WITHOUT_DIGEST } } : {}),
    };
  } catch (err) {
    // Other rules were published between the read above and the write.
    const now = err instanceof NetworkStoreError && err.code === 'RULES_CHANGED' ? await previewRulesOp(deps, input) : null;
    return now ? (now.ok ? moved(now) : now) : fromStore(err);
  }
}

export async function publishRolesOp(
  deps: NetworkDeps, input: { network: string; roles: NetworkRole[] },
): Promise<{ ok: true; network: ReturnType<typeof hubSummary> } | Refusal> {
  const p = rolesProblem(input.roles);
  if (p) return refuse(400, 'VALIDATION_ERROR', p);
  const current = await getHubNetwork(deps.storage, input.network);
  if (!current) return refuse(404, 'NETWORK_NOT_FOUND', `This node runs no network "${input.network}".`);
  try {
    // The organism's rows say the same as the rules, so the next publish_rules does not undo this.
    if (current.organismId && current.rolesWorkspace) {
      await writeRoleRows(deps, { organismId: current.organismId, wsId: current.rolesWorkspace, owner: current.createdBy, roles: cleanRoles(input.roles) });
    }
    const net = await publishRoles(deps.storage, deps.config, input.network, cleanRoles(input.roles));
    await applyRulesToHubLinks(deps, current, net);
    emitChange('federation');
    return { ok: true, network: hubSummary(net) };
  } catch (err) { return fromStore(err); }
}

/** A one-time code that admits a node to `network` with `role`. The code is answered once, here. */
export async function inviteOp(
  deps: NetworkDeps, input: { network: string; role: string; createdBy: string; ttlHours?: number; label?: string; nodeId?: string; tags?: string[] },
): Promise<{ ok: true; code: string; expires_at: string; hub_url: string; network: string; role: string; tags: string[] } | Refusal> {
  const net = await getHubNetwork(deps.storage, input.network);
  if (!net) return refuse(404, 'NETWORK_NOT_FOUND', `This node runs no network "${input.network}".`);
  const role = net.roles.find(r => r.id === input.role);
  if (!role) return refuse(400, 'ROLE_UNKNOWN', `The network has no role "${input.role}". Roles: ${net.roles.map(r => r.id).join(', ')}.`);
  if (input.ttlHours !== undefined && (!Number.isFinite(input.ttlHours) || input.ttlHours <= 0 || input.ttlHours > 24 * 30)) {
    return refuse(400, 'VALIDATION_ERROR', 'ttl_hours is a positive number of hours, at most 720.');
  }
  if (input.nodeId && input.nodeId === deps.config.nodeId) return refuse(400, 'SELF_NODE_ID', 'A code is for another node.');
  // The tags the member's credential will carry, which a `tag:<t>` visibility reads (federation phase C.2).
  const tags = [...new Set(input.tags ?? [])];
  if (tags.length > 20 || tags.some(t => !/^[a-z0-9][a-z0-9-]{0,39}$/.test(t))) {
    return refuse(400, 'VALIDATION_ERROR', 'tags is a list of at most 20 tags of lowercase letters, digits and hyphens, each at most 40 long.');
  }
  const { token, invite } = await mintLinkInvite(deps.storage, {
    tier: coerceTier(role.tier), createdBy: input.createdBy, ttlHours: input.ttlHours, label: input.label,
    ...(input.nodeId ? { nodeId: input.nodeId } : {}), network: net.id, role: role.id, ...(tags.length ? { tags } : {}),
  });
  // The code carries the fingerprint of this hub's key, so the joining node checks the card it reads
  // against it before it trusts the card (finding L2 of federation phase 4).
  const nodeKey = await deps.storage.getNodeKey();
  if (!nodeKey) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  return { ok: true, code: `${token}~${hubKeyFingerprint(nodeKey.publicKey)}`, expires_at: invite.expiresAt, hub_url: deps.config.baseUrl, network: net.id, role: role.id, tags };
}

/**
 * What a withdrawal lets the server do afterwards: `any` (the default), it may come back by an open
 * role, a handover or any code; `new_code`, only a code the operator makes after it that names the server.
 */
export const REJOIN_CHOICES = ['any', 'new_code'] as const;
export type RejoinChoice = typeof REJOIN_CHOICES[number];

/**
 * Withdraw a member, and park the hub's own link to it. A leave, an own node's removal and a retire
 * name no `rejoin`. With `new_code` a server whose membership ended before is held too, `revoked: 0`.
 */
export async function revokeOp(
  deps: NetworkDeps, input: { network: string; nodeId: string; rejoin?: RejoinChoice },
): Promise<{ ok: true; revoked: number; revocations_version: number; rejoin: RejoinChoice } | Refusal> {
  const rejoin = input.rejoin ?? 'any';
  if (!REJOIN_CHOICES.includes(rejoin)) {
    return refuse(400, 'VALIDATION_ERROR', 'rejoin is any (the server may come back without a new code) or new_code (only a new code that names it lets it back).');
  }
  try {
    const { network, revoked, held } = await revokeMember(deps.storage, deps.config, input.network, input.nodeId, undefined, { newCode: rejoin === 'new_code' });
    if (revoked === 0 && !held) return refuse(404, 'NOT_A_MEMBER', `${input.nodeId} holds no live membership of "${input.network}".`);
    if (revoked === 0) {
      // Its membership ended before: the link it has here now is no longer the network's.
      emitChange('federation');
      return { ok: true, revoked, revocations_version: network.revocationsVersion, rejoin };
    }
    // What the hub kept for the member while it was away is handed to nobody now (relay-hold.ts, phase B.4).
    await dropAllHeld(deps.storage, input.network, input.nodeId);
    // The hub's own link to the member: it keeps what another network still gives it, and is parked
    // when none does (relations.ts, finding L4 of federation phase 4).
    const role = network.roles.find(r => r.id === network.members.find(m => m.nodeId === input.nodeId)?.role);
    await applyNetworkRelations(deps, input.nodeId, { prior: role ? appliedOf(hubSideFlags(role)) : undefined });
    // A withdrawn member leaves the network's AIMEAT group too (distribution.ts).
    await syncNetworkGroup(deps, network);
    emitChange('federation');
    return { ok: true, revoked, revocations_version: network.revocationsVersion, rejoin };
  } catch (err) { return fromStore(err); }
}

export async function joinOp(deps: NetworkDeps, input: { hubUrl: string; code?: string; network?: string }): Promise<{ ok: true; network: ReturnType<typeof memberSummary> } | Refusal> {
  const hasCode = typeof input.code === 'string' && !!input.code.trim();
  const hasNetwork = typeof input.network === 'string' && !!input.network.trim();
  if (typeof input.hubUrl !== 'string' || !input.hubUrl.trim() || hasCode === hasNetwork) {
    return refuse(400, 'VALIDATION_ERROR', 'hub_url and either code (the one-time code the hub\'s operator gave) or network (a network any node may join, with no code) are required.');
  }
  const joined = await joinNetwork(deps, input);
  if (!joined.ok) return joined;
  emitChange('federation');
  return { ok: true, network: memberSummary(joined.membership) };
}

/** Leave a network this node belongs to (member.ts leaveNetwork). */
export async function leaveOp(deps: NetworkDeps, input: { network: string; hub?: string }): Promise<{ ok: true; hub_told: boolean; parked: number } | Refusal> {
  const out = await leaveNetwork(deps, input.network, input.hub);
  if (!out.ok) return out;
  emitChange('federation');
  return { ok: true, hub_told: out.hubTold, parked: out.parked };
}

/** Run the members' sync round now, and answer the status after it. */
export async function syncOp(deps: NetworkDeps): Promise<{ ok: true; member: Awaited<ReturnType<typeof networkStatus>>['member'] }> {
  await syncMemberships(deps);
  await syncAgreementLinks(deps);
  await followHandovers(deps);
  return { ok: true, member: (await networkStatus(deps)).member };
}

export async function connectOp(deps: NetworkDeps, input: { network: string; hub?: string; memberUrl: string; agreement?: string }): Promise<{ ok: true; node_id: string; tier: string; made_by_network: boolean } | Refusal> {
  if (typeof input.memberUrl !== 'string' || !input.memberUrl.trim()) return refuse(400, 'VALIDATION_ERROR', 'member_url is the address of the member to connect to.');
  // A member of a partner network, across an agreement of this network (federation phase 4, 4.4).
  const linked = input.agreement
    ? await connectAcrossAgreement(deps, { network: input.network, hub: input.hub, memberUrl: input.memberUrl, agreement: input.agreement })
    : await connectToMember(deps, input);
  if (!linked.ok) return linked;
  emitChange('federation');
  return { ok: true, node_id: linked.nodeId, tier: linked.tier, made_by_network: linked.madeByNetwork };
}
