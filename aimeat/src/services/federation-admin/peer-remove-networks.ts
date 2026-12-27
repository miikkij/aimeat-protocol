/**
 * @file src/services/federation-admin/peer-remove-networks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Remove a federation peer as the operator does it, with its memberships of the networks
 *   this node runs (Jouni, 2026-12-23). A membership does not end with the peering: the server keeps its
 *   links to the other members, and may link here again as a member. So the answer names each network of
 *   this node where the server is still a member, and the caller may name networks to withdraw it from in
 *   the same step. Nothing is withdrawn that is not named.
 *
 *   The same holds for the member accounts of the peer's people: the answer says how many are open here,
 *   and the caller may close them in the same step (member-account/close-by-home.ts). Without that they stay.
 *
 *   One implementation for DELETE /v1/federation/peers/:nodeId and the MCP tool
 *   aimeat_admin_federation_peer_remove. The removal is peer-remove.ts removePeer, which the package
 *   limits call by themselves; the withdrawal is network/operations.ts revokeOp, the operator's withdraw.
 * @structure membershipsHere() · removePeerAndMemberships()
 * @usage const out = await removePeerAndMemberships({ config, storage, peers }, nodeId, { emergency: true, withdrawNetworks: ['acme'] });
 * @version-history
 *   v1.1.0 — 2026-12-23 — The member accounts of the peer's people: counted, and closed when asked (security review portion 46).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { removePeer, type PeerRemoveResult } from '../federation/peer-remove.js';
import { revokeOp } from './network-operations.js';
import { getHubNetwork, isLiveMember, listHubNetworks } from '../federation/network/store.js';
import { closeMemberAccountsOf, openMemberAccountsOf, type ClosingOperator } from '../federation-accounts/close-by-home.js';

/** A network this node runs where the server holds a live membership. */
export interface MembershipHere { network: string; name: string; role: string }

async function membershipsHere(storage: Storage, nodeId: string): Promise<MembershipHere[]> {
  return (await listHubNetworks(storage)).flatMap(n => {
    const m = n.members.find(x => x.nodeId === nodeId && isLiveMember(x));
    return m ? [{ network: n.id, name: n.name, role: m.role }] : [];
  });
}

/**
 * Remove the peer `nodeId`, first withdrawing it from the networks named. A network this node does not
 * run, or a peer it does not hold, is refused before anything is written. The withdrawal comes first: it
 * parks the link here, and the removal then ends it.
 */
export async function removePeerAndMemberships(
  deps: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> },
  nodeId: string,
  opts: {
    emergency: boolean; notifyNetwork?: boolean; reason?: string; withdrawNetworks?: string[];
    /** The operator who closes the member accounts of the peer's people; left out, they stay as they are. */
    closeMemberAccounts?: ClosingOperator;
  },
): Promise<PeerRemoveResult> {
  const { withdrawNetworks, closeMemberAccounts, ...removal } = opts;
  // A waiting package registration, or nothing at all: removePeer answers it, and no membership is touched.
  if (!deps.peers.has(nodeId)) return removePeer(deps, nodeId, removal);
  const named = [...new Set((withdrawNetworks ?? []).map(n => n.trim()).filter(Boolean))];
  for (const id of named) {
    if (!await getHubNetwork(deps.storage, id)) {
      return { ok: false, status: 404, code: 'NETWORK_NOT_FOUND', message: `This node runs no network "${id}". Nothing was removed or withdrawn.` };
    }
  }
  const withdrawn: string[] = [];
  for (const id of named) {
    const out = await revokeOp(deps, { network: id, nodeId });
    if (out.ok) withdrawn.push(id);
    // Not a member there: it left, or somebody withdrew it, and that is what was asked for.
    else if (out.code !== 'NOT_A_MEMBER') {
      return { ok: false, status: out.status, code: out.code, message: `The peer was not removed: the withdrawal from "${id}" failed. ${out.message}${withdrawn.length ? ` Withdrawn before that: ${withdrawn.join(', ')}.` : ''}` };
    }
  }
  // The accounts first, so a call that stops part way is finished by the same call again; and once more after
  // the removal, for an account a sign-in made in between.
  const closing = closeMemberAccounts ? await closeMemberAccountsOf(deps.storage, deps.config, nodeId, closeMemberAccounts) : null;
  const out = await removePeer(deps, nodeId, removal);
  if (!out.ok) return out;
  if (closing && closeMemberAccounts) closing.closed += (await closeMemberAccountsOf(deps.storage, deps.config, nodeId, closeMemberAccounts)).closed;
  const accountsOpen = await openMemberAccountsOf(deps.storage, nodeId);
  const still = await membershipsHere(deps.storage, nodeId);
  return { ok: true, body: {
    member_accounts_closed: closing?.closed ?? 0,
    member_accounts_open: accountsOpen,
    ...(accountsOpen ? { member_accounts_note: `${accountsOpen} member account${accountsOpen === 1 ? '' : 's'} of people whose home is ${nodeId} ${accountsOpen === 1 ? 'is' : 'are'} still open here. Their people can no longer sign in, and their agents and access tokens keep working. Close them on the Accounts and operators page or with aimeat_admin_owner_disable.` } : {}),
    ...out.body,
    networks_withdrawn: withdrawn,
    networks_still_member: still,
    ...(still.length ? { networks_note: `${nodeId} is still a member of ${still.map(s => `"${s.name}" (${s.network})`).join(', ')}, which this node runs: it keeps its links to the other members and may link to this node again as a member. Withdraw the membership to end that.` } : {}),
  } };
}
