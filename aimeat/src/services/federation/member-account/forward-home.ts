/**
 * @file src/services/federation/member-account/forward-home.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A message to a member account reaches the person's home too (federation phase 5.3,
 *   decision V5 of 2026-12-14). A person with a home on one server has a member account (fx-...) on
 *   each other server where they are in an organism. A message written to that account lands in its
 *   mailbox there, and the server sends a copy to the person's home, so the person sees all their
 *   messages at home. The member account's server keeps its own copy.
 *
 *   THE COPY travels as any message between two servers does (POST /v1/federation/message over a direct
 *   link, or a network's hub, the type `message`), signed by the member account's server, with
 *   `memberAccount` naming the account. Its id is made from the original's and the server's, so a
 *   copy sent again is the same copy. Attachments stay with the member account's server; the copy
 *   says how many there are.
 *
 *   THE HOME'S RULE. A server speaks for its own people only, so a message whose sender is on another
 *   server is refused (federated-intake.ts SENDER_NOT_OF_PEER), with one exception, decided here
 *   (memberAccountCopyAccepted): the home trusts the member account's server for this one person's
 *   member account. The copy names that account as its recipient, the account's name is the one that
 *   server makes for this person (memberAccountName), and the person's own membership map
 *   (member-act/memberships.ts) names that server. The home's block and first-contact gate then hold
 *   as for any message.
 *
 *   A copy the home does not take now (it is not reached, or answers with a server error) is sent again
 *   by the outbox (work/outbox.ts) for up to seven days; the member account holds it all along.
 * @structure homeOfMemberAccount() · forwardToHome() · memberAccountCopyAccepted()
 * @version-history
 *   2026-12-17 — memberAccountCopyAccepted reads the person's membership map as an own entry of the node id,
 *     so a peer named "constructor" is not taken for a node the person is a member of (secaudit portion 28, C6).
 *   2026-12-16 — homeOfMemberAccount lives in lookup.ts and is re-exported here (import cycles, federation phase C).
 *   2026-12-16 — forwardToHome copies nothing for a member account the home closed (change-prover run of phase B.3).
 *   v1.1.0 — 2026-12-15 — A copy not taken now goes to the outbox; one try is copy-home.ts sendCopyHome (federation phase 5.4).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3, V5).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { localAccountName, parseGaiiLoose } from '../../../utils/gaii.js';
import { readMemberships } from '../member-act/memberships.js';
import { memberAccountName } from './lookup.js';
import { sendCopyHome } from './copy-home.js';
import { enqueueMemberCopy } from '../work/outbox.js';
import { logger } from '../../../utils/logger.js';

type Deps = { config: AimeatConfig; storage: Storage; peers?: ReadonlyMap<string, PeerInfo> };

export { homeOfMemberAccount } from './lookup.js';


/**
 * Send the person at home a copy of message `m`, which landed in member account `account` of this
 * server; a copy the home does not take now is kept for another try (work/outbox.ts). Never throws.
 */
export async function forwardToHome(
  deps: Deps, account: string, homeGhii: string,
  m: { id: string; senderGhii: string; subject?: string; body: string; attachments?: unknown[]; createdAt: string },
): Promise<void> {
  // A member account the home closed takes no part any more: nothing is copied (change-prover run of phase B.3).
  try {
    if ((await deps.storage.getOwner(localAccountName(account)))?.disabledAt) return;
  } catch (err) {
    logger.warn('A member account could not be read before its copy home', { account, error: (err as Error).message });
    return;
  }
  const out = await sendCopyHome(deps, account, homeGhii, m);
  if (out === 'retry') {
    await enqueueMemberCopy(deps.storage, { account, home: homeGhii, message: m });
  }
}


/**
 * The home's rule for a copy from `sourceNode` whose sender is on another server: true when it is a
 * copy of a message to this person's member account on `sourceNode`, as the file header says.
 */
export async function memberAccountCopyAccepted(
  storage: Pick<Storage, 'getMemory' | 'getGHII'>, thisNodeId: string, sourceNode: string,
  m: { memberAccount?: unknown; recipientGhii?: unknown; deliveryGhii?: unknown },
): Promise<boolean> {
  const account = typeof m.memberAccount === 'string' ? m.memberAccount : '';
  const home = typeof m.deliveryGhii === 'string' ? m.deliveryGhii : '';
  if (!account || account !== m.recipientGhii || !home || home.includes('#')) return false;
  const acc = parseGaiiLoose(account);
  if (acc.node !== sourceNode || acc.agent || parseGaiiLoose(home).node !== thisNodeId) return false;
  if (!await storage.getGHII(home)) return false;
  // The name the member account's server makes for this person, with the longer names of a rare clash.
  const name = account.slice(0, account.lastIndexOf('@'));
  if (![0, 1, 2, 3].some(extra => memberAccountName(home, extra) === name)) return false;
  const map = await readMemberships(storage, home);
  // An own entry only: a peer named "constructor" read a property every object has (secaudit portion 28, C6).
  return Object.hasOwn(map.nodes, sourceNode) && !!map.nodes[sourceNode];
}
