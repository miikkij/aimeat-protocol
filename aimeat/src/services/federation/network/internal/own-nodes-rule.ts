/**
 * @file src/services/federation/network/internal/own-nodes-rule.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose own nodes a hub admits, and under which rule (federation phase C.1, decisions P10
 *   and P14 of 2026-12-13; design Development doc-mxqd86thuof8).
 *
 *   THE PERSON. On the hub a person is either one of its own accounts (`alice@hub`) or a member account
 *   of a person whose home is another node (`fx-…`, found by the home GHII `alice@home`). The owner of
 *   an own node is always the person's home GHII, so the same person has one count, whichever account
 *   asked.
 *
 *   THE RULE. A person of a member node follows that node's role in the network (`own_nodes` of the
 *   role of its live credential); a person of the hub follows the hub's own rule (`hubOwnNodes`, set by
 *   the operator). A node that is itself an own node lends its role to nobody. No rule, no own node.
 *
 *   Kept apart from own-nodes.ts, which withdraws members through operations.ts: admission.ts asks this
 *   module when a code is used, and operations.ts imports admission.ts (import cycles).
 * @structure OwnNodePerson · ownNodePerson() · ownNodeRuleFor() · ownerIsLive() · ownedLive()
 * @usage
 *   const person = await ownNodePerson(storage, config, owner);
 *   const rule = person && ownNodeRuleFor(network, person.homeNode, config.nodeId);
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import type { OwnNodesRule } from '../documents.js';
import { isLiveMember, type HubMember, type HubNetwork } from '../store.js';
import { homeOfMemberAccount } from '../../member-account/lookup.js';
import { findMemberAccount } from '../../member-account/lookup.js';
import { localAccountOf, runAsNode } from '../../../../utils/gaii.js';

/** The person an own node is for: their home GHII, their home node, and whether they are the hub's own. */
export interface OwnNodePerson { person: string; homeNode: string; local: boolean }

const nodeOf = (ghii: string): string => ghii.slice(ghii.lastIndexOf('@') + 1);

/** The person behind account `owner` of this node, or null when the account is gone or closed. */
export async function ownNodePerson(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, owner: string): Promise<OwnNodePerson | null> {
  const rec = await storage.getOwner(owner);
  if (!rec || rec.disabledAt) return null;
  const home = await homeOfMemberAccount(storage, `${owner}@${config.nodeId}`);
  if (home) return { person: home, homeNode: nodeOf(home), local: false };
  return { person: `${owner}@${config.nodeId}`, homeNode: config.nodeId, local: true };
}

/** The rule people of `homeNode` attach own nodes by in `network`, or null when they may not. */
export function ownNodeRuleFor(network: HubNetwork, homeNode: string, hubId: string): OwnNodesRule | null {
  if (homeNode === hubId) return network.hubOwnNodes ?? null;
  const home = network.members.find(m => m.nodeId === homeNode && !m.owner && isLiveMember(m));
  if (!home) return null;
  return network.roles.find(r => r.id === home.role)?.own_nodes ?? null;
}

/** True while the person an own node names still has a live account here (theirs or a member account). */
export async function ownerIsLive(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, person: string): Promise<boolean> {
  if (nodeOf(person) === config.nodeId) {
    // Read as this node, so the answer is the same inside a request and in the hub's round.
    const name = runAsNode(config.nodeId, () => localAccountOf(person));
    const rec = name ? await storage.getOwner(name) : null;
    return !!rec && !rec.disabledAt;
  }
  const account = await findMemberAccount(storage, person);
  if (!account) return false;
  const rec = await storage.getOwner(account.ownerName);
  return !!rec && !rec.disabledAt;
}

/** The live own nodes of `person` in `network`. */
export function ownedLive(network: HubNetwork, person: string): HubMember[] {
  return network.members.filter(m => m.owner === person && isLiveMember(m));
}
