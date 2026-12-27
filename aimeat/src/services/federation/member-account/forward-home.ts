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
 *   server makes for this person (memberAccountNames), the person's own membership map
 *   (member-act/memberships.ts) names that server, and the person lets it sign them in now. A sender of the
 *   HOME itself is taken only when the home holds that very message as sent to the member account. The
 *   stored copy keeps the server it came through (originNodeId), and the readers name it (utils/messaging.ts
 *   throughServer). The home's block and first-contact gate then hold as for any message.
 *
 *   A copy the home does not take now (it is not reached, or answers with a server error) is sent again
 *   by the outbox (work/outbox.ts) for up to seven days; the member account holds it all along.
 * @structure homeOfMemberAccount() · forwardToHome() · memberAccountCopyAccepted()
 * @version-history
 *   2026-12-26 — Every name a member account may get is recognised (lookup.ts memberAccountNames), not the first four.
 *   2026-12-25 — A copy kept for an account erased meanwhile goes by its own row, also when the name has a new holder,
 *     and what the new holder has waiting stays (security review, item 51.4b).
 *   2026-12-23 — A copy of an account that was erased meanwhile is not kept for another try (security review portion 47).
 *   2026-12-23 — A copy needs the person's sign-in consent as it is now, and one that names a sender of the home needs the
 *     message that sender sent (security review portion 46, F-65537a91f3).
 *   2026-12-17 — memberAccountCopyAccepted reads the person's membership map as an own entry of the node id,
 *     so a peer named "constructor" is not taken for a node the person is a member of (secaudit portion 28, C6).
 *   2026-12-16 — homeOfMemberAccount lives in lookup.ts and is re-exported here (import cycles, federation phase C).
 *   2026-12-16 — forwardToHome copies nothing for a member account the home closed (change-prover run of phase B.3).
 *   v1.1.0 — 2026-12-15 — A copy not taken now goes to the outbox; one try is copy-home.ts sendCopyHome (federation phase 5.4).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3, V5).
 */
import type { AimeatConfig } from '../../../config.js';
import type { DirectMessageRecord, Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { localAccountName, parseGaiiLoose } from '../../../utils/gaii.js';
import { readMemberships } from '../../member-account/memberships.js';
import { memberAccountNames } from '../../member-account/lookup.js';
import { copyBody, copyId, sendCopyHome } from './internal/copy-home.js';
import { hasNodeAuthConsent } from '../auth-consent-read.js';
import { conversationIdFor } from '../../../utils/messaging.js';
import { OUTBOX_NS, enqueueMemberCopy } from '../work/outbox.js';
import { accountMark, isSameAccount } from '../../account/mark.js';
import { logger } from '../../../utils/logger.js';

type Deps = { config: AimeatConfig; storage: Storage; peers?: ReadonlyMap<string, PeerInfo> };

export { homeOfMemberAccount } from '../../member-account/lookup.js';


/**
 * Send the person at home a copy of message `m`, which landed in member account `account` of this
 * server; a copy the home does not take now is kept for another try (work/outbox.ts). Never throws.
 */
export async function forwardToHome(
  deps: Deps, account: string, homeGhii: string,
  m: { id: string; senderGhii: string; subject?: string; body: string; attachments?: unknown[]; createdAt: string },
): Promise<void> {
  // Which account the copy is for, read before the home is asked (account/mark.ts).
  let mark: string | null;
  // A member account the home closed takes no part any more: nothing is copied (change-prover run of phase B.3).
  try {
    mark = await accountMark(deps.storage, account);
    if ((await deps.storage.getOwner(localAccountName(account)))?.disabledAt) return;
  } catch (err) {
    logger.warn('A member account could not be read before its copy home', { account, error: (err as Error).message });
    return;
  }
  const out = await sendCopyHome(deps, account, homeGhii, m);
  if (out === 'retry') {
    const key = await enqueueMemberCopy(deps.storage, { account, home: homeGhii, message: m });
    // The account was erased while the home was asked: its erasure cleared the outbox before this copy was in it.
    // This row alone goes: the name can have its next holder by now, who may have copies of their own waiting.
    try {
      if (key && !await isSameAccount(deps.storage, account, mark)) await deps.storage.deleteMemory(OUTBOX_NS, key);
    } catch (err) {
      logger.warn('A member account could not be read after its copy home was kept', { account, error: (err as Error).message });
    }
  }
}


/**
 * The home's rule for a copy from `sourceNode` whose sender is on another server: true when it is a
 * copy of a message to this person's member account on `sourceNode`, as the file header says.
 */
export async function memberAccountCopyAccepted(
  storage: Storage, thisNodeId: string, sourceNode: string,
  m: { id?: unknown; senderGhii?: unknown; subject?: unknown; body?: unknown; copyOf?: unknown; memberAccount?: unknown; recipientGhii?: unknown; deliveryGhii?: unknown },
): Promise<boolean> {
  const account = typeof m.memberAccount === 'string' ? m.memberAccount : '';
  const home = typeof m.deliveryGhii === 'string' ? m.deliveryGhii : '';
  if (!account || account !== m.recipientGhii || !home || home.includes('#')) return false;
  const acc = parseGaiiLoose(account);
  if (acc.node !== sourceNode || acc.agent || parseGaiiLoose(home).node !== thisNodeId) return false;
  if (!await storage.getGHII(home)) return false;
  // The name the member account's server makes for this person, with the longer names of a rare clash.
  const name = account.slice(0, account.lastIndexOf('@'));
  if (!memberAccountNames(home).includes(name)) return false;
  const map = await readMemberships(storage, home);
  // An own entry only: a peer named "constructor" read a property every object has (secaudit portion 28, C6).
  if (!Object.hasOwn(map.nodes, sourceNode) || !map.nodes[sourceNode]) return false;
  // The map keeps a server the person no longer lets sign them in; their word is the consent as it is now.
  if (!await hasNodeAuthConsent(storage, home, sourceNode)) return false;
  const sender = String(m.senderGhii ?? '');
  // Another server does not say what a person of this one wrote: this server holds what they sent.
  return parseGaiiLoose(sender).node !== thisNodeId || sentFromHere(storage, sourceNode, sender, account, m);
}

/** Did `sender`, of this server, send the message `m` copies to the member account `account`? Its words are compared too. */
async function sentFromHere(
  storage: Storage, sourceNode: string, sender: string, account: string,
  m: { id?: unknown; subject?: unknown; body?: unknown; copyOf?: unknown },
): Promise<boolean> {
  const theirs = (c: DirectMessageRecord) => c.senderGhii === sender && c.recipientGhii === account && c.originNodeId !== sourceNode
    && copyId(c.id, sourceNode) === m.id && (c.subject ?? null) === (m.subject ?? null)
    && m.body === copyBody(c.body, c.attachments?.length ?? 0, sourceNode);
  if (typeof m.copyOf === 'string') return (await storage.listDirectMessageCopies(m.copyOf)).some(theirs);
  // A server of an older version does not name the original: the threads the sender has with the account are read.
  const threads = (await storage.listConversations(sender)).filter(c => c.peerGhii === account).slice(0, 20).map(c => c.conversationId);
  for (const id of new Set([conversationIdFor(sender, account), ...threads])) {
    if ((await storage.listConversation(sender, id, { perPage: 100 })).messages.some(theirs)) return true;
  }
  return false;
}
