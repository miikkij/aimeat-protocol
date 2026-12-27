/**
 * @file src/services/federation/network/visibility-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which network visibility words a caller reaches here (federation phase C.2, R16; design
 *   Development doc-mxqd86thuof8): `network` opens a capability to the people of the nodes this node
 *   shares a network with, and `tag:<tag>` to those of a member whose credential carries the tag.
 *
 *   WHO COMES FROM THE NETWORK. A caller whose home is another node: a visitor or an agent of that node
 *   (an identity of that node), or a member account here of a person whose home is that node, and its
 *   agents (the relay agent of a forwarded call too). This node's own people do not: a capability for
 *   the network is for the network's other nodes, and its owner's side reaches it anyway
 *   (capabilities-record/reach.ts).
 *
 *   WHEN THE HOME NODE COUNTS. It holds a live link this node made through a network (not dropped, not
 *   expired) that shares the catalogue (the rules' shareCatalogue), or it is a live member of a network
 *   this node runs whose role gives the hub's side the catalogue, or it is the hub of a network this node
 *   is a member of and this node's role gives the catalogue. Then the caller reaches `network`, and
 *   `tag:<t>` for each tag the home node's credential carries.
 *
 *   A PARTNER NETWORK'S TAGS. Across an agreement the partner's roles are mapped to roles of this
 *   network, and its tags are not: its hub writes any tag into a credential of its own member. So the
 *   tags of a member of a partner network count only when this node's operator named that network
 *   (federation.partner_tag_networks); it reaches `network` as before.
 * @structure NETWORK_VISIBILITY · TAG_VISIBILITY_RE · isNetworkVisibility() · callerHomeNode() · networkWordsFor()
 * @usage
 *   const words = await networkWordsFor(storage, config, identity);
 *   if (words.has(cap.visibility)) ...
 * @version-history
 *   2026-12-23 — A partner network's tags count only when the operator named that network (security review
 *     portion 47).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.2).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { homeOfMemberAccount } from '../../member-account/lookup.js';
import { isLiveMember, listHubNetworks, listMemberships, type MemberConnection, type Membership } from './store.js';
import { usableAgreements } from './internal/agreement-usable.js';
import { hubSideFlags } from './admission.js';
import { logger } from '../../../utils/logger.js';

export const NETWORK_VISIBILITY = 'network';
/** `tag:` and a tag as a credential carries it: lowercase letters, digits and hyphens. */
export const TAG_VISIBILITY_RE = /^tag:[a-z0-9][a-z0-9-]{0,39}$/;

/** True for `network` and `tag:<tag>`. */
export function isNetworkVisibility(word: unknown): boolean {
  return word === NETWORK_VISIBILITY || (typeof word === 'string' && TAG_VISIBILITY_RE.test(word));
}

const nodeOf = (ghii: string): string => ghii.slice(ghii.lastIndexOf('@') + 1);

/** The home node of the person behind `identity`, when it is another node; null for this node's own people. */
export async function callerHomeNode(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, identity: string | null | undefined): Promise<string | null> {
  if (!identity || !identity.includes('@')) return null;
  const owner = identity.includes('#') ? identity.slice(identity.indexOf('#') + 1) : identity;
  const node = nodeOf(owner);
  if (node !== config.nodeId) return node || null;
  const home = await homeOfMemberAccount(storage, owner);
  return home ? nodeOf(home) : null;
}

/** What decides which tags count: this node's id, and the partner networks its operator named. */
export type ReachConfig = Pick<AimeatConfig, 'nodeId' | 'federationPartnerTagNetworks'>;

/**
 * Whether the tags of connection `c` count here: always when a network of this node made it, and across
 * an agreement only when the operator named the partner network. The agreement is read from this node's
 * own copy of it, both signatures checked (agreement-usable.ts), never from the connection's word.
 */
async function tagsCount(config: ReachConfig, m: Membership, c: MemberConnection): Promise<boolean> {
  if (!c.agreement) return true;
  const named = config.federationPartnerTagNetworks ?? [];
  if (!named.length || !c.tags?.length) return false;
  const a = (await usableAgreements(m)).find(x => x.id === c.agreement);
  return !!a && named.includes(`${a.theirs.network}@${a.theirs.hub}`);
}

/** The network visibility words `identity` reaches here: `network` and `tag:<t>`, or none. */
export async function networkWordsFor(storage: Storage, config: ReachConfig, identity: string | null | undefined): Promise<Set<string>> {
  const words = new Set<string>();
  const home = await callerHomeNode(storage, config, identity);
  if (!home || home === config.nodeId) return words;
  const now = Date.now();
  const reach = (tags: readonly string[] = []) => {
    words.add(NETWORK_VISIBILITY);
    for (const t of tags) if (TAG_VISIBILITY_RE.test(`tag:${t}`)) words.add(`tag:${t}`);
  };
  for (const m of await listMemberships(storage)) {
    if (Date.parse(m.expiresAt) <= now) continue;
    if (m.hub === home) {
      const role = rolesOf(m.rules.text).find(r => r.id === m.role);
      if (role && hubSideFlags(role).flags.shareCatalogue) reach();
      continue;
    }
    for (const c of m.connections ?? []) {
      if (c.nodeId !== home || c.droppedAt || Date.parse(c.expiresAt) <= now || !c.applied?.flags?.shareCatalogue) continue;
      reach(await tagsCount(config, m, c) ? c.tags : []);
    }
  }
  for (const net of await listHubNetworks(storage)) {
    const member = net.members.find(x => x.nodeId === home && isLiveMember(x, now));
    if (!member) continue;
    const role = net.roles.find(r => r.id === member.role);
    if (role && hubSideFlags(role).flags.shareCatalogue) reach(member.tags);
  }
  return words;
}

function rolesOf(rulesText: string): Array<Parameters<typeof hubSideFlags>[0]> {
  try {
    const roles = (JSON.parse(rulesText) as { roles?: unknown }).roles;
    return Array.isArray(roles) ? roles as Array<Parameters<typeof hubSideFlags>[0]> : [];
  } catch (err) {
    // A rules text this node stored after verifying it parses; one that does not opens nothing.
    logger.warn('visibility-reach: a stored rules text does not parse', { error: (err as Error).message });
    return [];
  }
}
