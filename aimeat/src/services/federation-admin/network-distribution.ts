/**
 * @file src/services/federation-admin/network-distribution.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A network's AIMEAT group (federation phase 3, decision V9 of 2026-12-13): the hub's
 *   operator ties one package distribution group to a network, and the network's live members are the
 *   group's members by themselves. Packages then reach them through the distribution that already
 *   exists (services/packages/distribution/), and a settings template travels the same way: an install
 *   bundle distributed to the group, which each member's operator applies with aimeat_admin_install_set.
 *   No new way to distribute anything.
 *
 *   WHO IS IN IT. Every live member (not withdrawn, not replaced by a renewal, not expired) is added,
 *   with `addedBy` network:<id>; a member that leaves the network is removed, and only a member the
 *   network added: a node the operator put in the group by hand stays. The group holds at most
 *   MAX_MEMBERS (5000), which a network of nodes does not reach; a publisher's network of tens of
 *   thousands uses entitlements, not this.
 *
 *   WHEN. When the group is tied, when a member is admitted or withdrawn, and in the network round
 *   every five minutes, which also takes out the members whose credential ran out.
 * @structure linkDistribution() · syncNetworkGroup() · syncAllNetworkGroups()
 * @usage await syncNetworkGroup(deps, network);
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { createGroup, getGroup, addMember, removeMember, type GroupDeps } from '../packages/distribution/distribution-groups.js';
import { logger } from '../../utils/logger.js';
import { getHubNetwork, listHubNetworks, setNetworkDistributionGroup, NetworkStoreError, type HubNetwork } from '../federation/network/store.js';

interface Deps { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> }
type Refusal = { ok: false; status: number; code: string; message: string };

const groupDeps = (d: Deps): GroupDeps => ({
  storage: d.storage, peers: d.peers, timeoutMs: d.config.federationTimeoutMs, thisNodeId: d.config.nodeId,
  repository: d.config.packageRepository === true, securityProfile: d.config.securityProfile,
});

/** The operator caller the network changes its group as; `owner` is what `addedBy` records. */
const networkCaller = (id: string) => ({ owner: `network:${id}`, isOperator: true });

/** The live members of a hub network at `now`. */
function liveMembers(network: HubNetwork, now = Date.now()) {
  return network.members.filter(m => !m.revokedAt && !m.supersededAt && Date.parse(m.expiresAt) > now);
}

/** Bring the network's group to its live members. Never throws; what failed is logged. */
export async function syncNetworkGroup(d: Deps, network: HubNetwork): Promise<{ added: number; removed: number }> {
  const out = { added: 0, removed: 0 };
  const gid = network.distributionGroupId;
  if (!gid) return out;
  try {
    const want = new Map(liveMembers(network).map(m => [m.nodeId, m]));
    const have = await d.storage.listDistributionMembers(gid);
    const caller = networkCaller(network.id);
    for (const [nodeId] of want) {
      if (have.some(h => h.nodeId === nodeId)) continue;
      const r = await addMember(groupDeps(d), caller, gid, { node_id: nodeId });
      if (r.ok) out.added++;
      else logger.warn('A network member could not join the network\'s AIMEAT group', { network: network.id, node: nodeId, code: r.code });
    }
    for (const h of have) {
      if (want.has(h.nodeId) || h.addedBy !== caller.owner) continue;
      const r = await removeMember(d.storage, caller, gid, h.nodeId);
      if (r.ok) out.removed++;
    }
  } catch (err) {
    logger.warn('The network\'s AIMEAT group could not be brought up to date', { network: network.id, error: (err as Error).message });
  }
  return out;
}

/** Every network this node runs, in the network round. */
export async function syncAllNetworkGroups(d: Deps): Promise<void> {
  for (const n of await listHubNetworks(d.storage)) if (n.distributionGroupId) await syncNetworkGroup(d, n);
}

/**
 * Tie a group to the network: `group` names one of this node's AIMEAT groups, `new` makes one named
 * after the network, and `none` unties it (the group and its members stay as they are).
 */
export async function linkDistribution(
  d: Deps, input: { network: string; group: string; by: string },
): Promise<{ ok: true; network: string; group: string | null; added: number; removed: number } | Refusal> {
  const network = await getHubNetwork(d.storage, input.network);
  if (!network) return { ok: false, status: 404, code: 'NETWORK_NOT_FOUND', message: `This node runs no network "${input.network}".` };
  const choice = input.group.trim();
  let gid: string | null;
  if (choice === 'none') {
    gid = null;
  } else if (choice === 'new') {
    const made = await createGroup(d.storage, { owner: input.by, isOperator: true }, { name: `Network: ${network.name}`.slice(0, 120) });
    if (!made.ok) return made;
    gid = made.data.group.id;
  } else {
    const found = await getGroup(d.storage, { owner: input.by, isOperator: true }, choice);
    if (!found.ok) return found as Refusal;
    gid = choice;
  }
  try {
    const saved = await setNetworkDistributionGroup(d.storage, network.id, gid);
    const synced = await syncNetworkGroup(d, saved);
    return { ok: true, network: network.id, group: gid, ...synced };
  } catch (err) {
    if (err instanceof NetworkStoreError) return { ok: false, status: err.status, code: err.code, message: err.message };
    throw err;
  }
}
