/**
 * @file src/services/identity/moved-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A peer's notice that one of its people moved their home (federation phase 4, 4.2):
 *   the person's new log, sent by their old home to every active peer (move-home.ts).
 *
 *   A node that holds a member account of that person takes the log only when it is valid, extends
 *   the copy this node keeps (a fork is refused), names the sender as the home the person left (the
 *   home before the last move), and names a new home. Then the member account follows the person: it
 *   is found by their identifier, its address and the home that manages it change, and every earlier
 *   address stays (member-account/account.ts followMemberAccount). The account, its data and its
 *   teams stay the same row (W4). A node with no member account of the person keeps nothing.
 * @structure followRelayAgents() · receivePersonMoved()
 * @usage const out = await receivePersonMoved(deps, message);
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2): the account follows, and so do its relay agents.
 */
import type { Storage } from '../../storage/interface.js';
import { followMemberAccount } from '../federation/member-account/account.js';
import { findMemberAccountByPerson } from '../federation/member-account/lookup.js';
import { noticeDepsOf, sendMembershipNotice } from '../federation/member-act/memberships.js';
import { verifyPersonLog, type PersonLog } from './person-log.js';
import { keepRemoteLog } from './person-store.js';
import type { MoveMessage } from './move-wire.js';
import { buildGAII } from '../../utils/gaii.js';
import { ensureRelayAgent, relayAgentName } from '../federation/member-act/relay-agent.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/**
 * The relay agents of the member account (federation phase 3, relay-agent.ts) follow the person's
 * agents to their new identifiers: one is made for the new identifier with the old one's scopes, and
 * the old one goes, unless it holds records or files of its own, which are not this notice's to
 * remove; then it stays, and its owner sees and removes it.
 */
export async function followRelayAgents(
  deps: { storage: Storage; config: { nodeId: string } }, account: string, newHome: string, moves: { from: string; to: string }[],
): Promise<void> {
  for (const m of moves) {
    const oldGaii = buildGAII(relayAgentName(m.from), account, deps.config.nodeId);
    const old = await deps.storage.getAgent(oldGaii);
    if (!old) continue;
    await ensureRelayAgent(deps.storage, deps.config, { account, homeAgent: m.to, homeNode: newHome, scopes: old.defaultScopes ?? [] });
    const holds = (await deps.storage.getMemoryTotals(oldGaii)).keys > 0
      || (await deps.storage.listStorageFilesPage(oldGaii, { limit: 1 })).length > 0;
    if (!holds) await deps.storage.deleteAgent(oldGaii);
  }
}

export async function receivePersonMoved(
  deps: { storage: Storage; config: { nodeId: string } }, msg: MoveMessage,
): Promise<{ ok: true; followed: boolean } | Refusal> {
  const log = msg.body.log as PersonLog;
  const read = await verifyPersonLog(log);
  if (!read.ok) return read;
  const last = log.entries.length - 1;
  // The home before the last entry must be the sender, and the last entry a move away from it.
  const before = last >= 1 ? await verifyPersonLog({ id: log.id, entries: log.entries.slice(0, last) }) : null;
  if (!before?.ok || before.state.home.node_id !== msg.node || read.state.home.node_id === msg.node) {
    return refuse(403, 'NOT_THEIR_PERSON', 'A move notice comes from the home the person left.');
  }
  const account = await findMemberAccountByPerson(deps.storage, read.state.id);
  if (!account) return refuse(404, 'NO_MEMBER_ACCOUNT', `No member account of ${read.state.id} on ${deps.config.nodeId}.`);
  const kept = await keepRemoteLog(deps.storage, log);
  if (!kept.ok) return kept;
  const owner = await deps.storage.getOwner(account.ownerName);
  // This node is the new home itself: the confirmed move made the account its home account already.
  if (!owner || read.state.home.node_id === deps.config.nodeId) return { ok: true, followed: false };
  await followMemberAccount(deps.storage, account, owner, read.state.home.node_id, { ghii: read.state.ghii });
  const moves = read.state.agentMoves.slice(before.state.agentMoves.length);
  await followRelayAgents(deps, account.ownerName, read.state.home.node_id, moves);
  // The new home learns at once which teams the person is in here, so their AI there reaches them.
  const notices = noticeDepsOf(deps.storage);
  if (notices) void sendMembershipNotice(notices, account.ghii);
  return { ok: true, followed: true };
}
