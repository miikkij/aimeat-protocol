/**
 * @file src/services/federation-accounts/moved-notice.ts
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
 *   2026-12-25 — The home the person left with their key answers what it keeps, and the home computers it ended
 *     (security review, decisions of portions 53 and 54).
 *   2026-12-25 — The account is told whether the old home itself sent the notice, so its sign-ins stay then
 *     (security review portion 53, change-prover).
 *   2026-12-24 — The approved backup computers of the account that left end as well (security review portion 53, C1).
 *   2026-12-22 — A relay agent whose name a removal still clears is made at its first call instead
 *     (services/agent/free-name.ts; security review portion 31, round 11).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2): the account follows, and so do its relay agents.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { followMemberAccount } from './account.js';
import { FEDERATION_ADDRESSES_KEY, FEDERATION_PROVIDER, PERSON_PROVIDER, findMemberAccountByPerson } from '../member-account/lookup.js';
import { noticeDepsOf, sendMembershipNotice } from '../federation/member-act/memberships.js';
import { verifyPersonLog, type PersonLog, type PersonState } from '../identity-record/person-log.js';
import { adoptHomeLog, keepRemoteLog, personOfId, storedHomeLog } from '../identity-record/person-store.js';
import { daysFrom, putMoveOut, MOVE_FORWARD_DAYS } from '../identity-record/move-store.js';
import { leftAtHome } from '../identity-record/move-left.js';
import { type LeftAtHome } from '../identity-record/left-at-home.js';
import { revokeOwnerCredentials } from '../owner/lifecycle.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import type { MoveMessage } from '../identity-record/move-wire.js';
import { buildGAII, localAccountName } from '../../utils/gaii.js';
import { ensureRelayAgent, relayAgentName } from '../federation/member-act/relay-agent.js';
import { NameNotReadyError } from '../agent/free-name.js';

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
    try {
      // Both routes that call this pass the node's whole config.
      await ensureRelayAgent(deps.storage, deps.config as AimeatConfig, { account, homeAgent: m.to, homeNode: newHome, scopes: old.defaultScopes ?? [] });
    } catch (err) {
      if (!(err instanceof NameNotReadyError)) throw err;
      // The new one is made at that agent's first call; the old one goes as below.
      logger.warn('The relay agent of a moved agent is made at its first call', { account, homeAgent: m.to, error: err.message });
    }
    const holds = (await deps.storage.getMemoryTotals(oldGaii)).keys > 0
      || (await deps.storage.listStorageFilesPage(oldGaii, { limit: 1 })).length > 0;
    if (!holds) await deps.storage.deleteAgent(oldGaii);
  }
}

/**
 * The old home hears that its person moved with their move key: it keeps the longer log, makes the
 * account a member account of the new home in the same row, ends every credential of it, and keeps
 * a move record, so messages are forwarded for 90 days and the moved agents are refused a token here.
 * Nothing moved from here, so nothing is removed: the data stays in the member account. Answers what the account
 * keeps here (move-left.ts), or null when no account here holds the identifier.
 */
async function leftByKey(
  deps: { storage: Storage; config: { nodeId: string } }, log: PersonLog, s: PersonState, agents: { from: string; to: string }[],
): Promise<LeftAtHome | null> {
  const ghii = await personOfId(deps.storage, s.id);
  if (!ghii || !(await storedHomeLog(deps.storage, ghii))) return null;
  await adoptHomeLog(deps.storage, ghii, log);
  const record = await deps.storage.getGHII(ghii);
  await deps.storage.updateGHII(ghii, {
    externalIdentities: { ...(record?.externalIdentities ?? {}), [FEDERATION_PROVIDER]: s.ghii, [PERSON_PROVIDER]: s.id, [FEDERATION_ADDRESSES_KEY]: s.addresses.join(',') },
  });
  const ownerName = localAccountName(ghii);
  await deps.storage.updateOwner(ownerName, { managedBy: `federation:${s.home.node_id}` });
  // Both routes that call this pass the node's whole config.
  const revoked = await revokeOwnerCredentials(deps.storage, ownerName, deps.config as AimeatConfig);
  if (revoked.incomplete.length) logger.warn('A person who moved with their key kept some credentials here', { person: ghii, steps: revoked.incomplete });
  const at = new Date().toISOString();
  const requestId = `mk-${s.head.slice(0, 16)}`;
  const move = await putMoveOut(deps.storage, ghii, (cur) => {
    // The new home tells again when it did not hear the first answer: what ended then is still named.
    const ended = [...new Set([...(cur?.request_id === requestId ? cur.home_computers_ended ?? [] : []), ...revoked.homeComputersEnded])];
    return {
      request_id: requestId, person_id: s.id, ghii,
      to: { node_id: s.home.node_id, url: s.home.url ?? '', key: s.home.key, ghii: s.ghii },
      state: 'done', by_key: true, asked_at: at, confirmed_at: at, done_at: at, agents,
      forward_until: daysFrom(at, MOVE_FORWARD_DAYS), ...(ended.length ? { home_computers_ended: ended } : {}),
    };
  });
  emitChange('identity');
  logger.info('A person moved their home away with their move key', { person: ghii, to: s.home.node_id });
  return leftAtHome(deps.storage, move);
}

export async function receivePersonMoved(
  deps: { storage: Storage; config: { nodeId: string } }, msg: MoveMessage,
): Promise<{ ok: true; followed: boolean; left?: LeftAtHome } | Refusal> {
  const log = msg.body.log as PersonLog;
  const read = await verifyPersonLog(log);
  if (!read.ok) return read;
  const last = log.entries.length - 1;
  // Who may tell: the home the person left, about a move away from it; or, for a move the person's
  // move key signed (move-key.ts), the new home it names.
  const before = last >= 1 ? await verifyPersonLog({ id: log.id, entries: log.entries.slice(0, last) }) : null;
  const fromOldHome = !!before?.ok && before.state.home.node_id === msg.node && read.state.home.node_id !== msg.node;
  const byKey = last >= 1 && log.entries[last]!.signer === 'move' && read.state.home.node_id === msg.node;
  if (!before?.ok || !(fromOldHome || byKey)) {
    return refuse(403, 'NOT_THEIR_PERSON', 'A move notice comes from the home the person left, or from the new home of a move their move key signed.');
  }
  // This node is the home the person left with their move key: its account becomes a member account
  // of the new home, as a confirmed move makes it (move-home.ts confirmMoveOut).
  if (byKey && before.state.home.node_id === deps.config.nodeId) {
    const left = await leftByKey(deps, log, read.state, read.state.agentMoves.slice(before.state.agentMoves.length));
    return left ? { ok: true, followed: true, left } : refuse(404, 'NO_MEMBER_ACCOUNT', `No account of ${read.state.id} on ${deps.config.nodeId}.`);
  }
  const account = await findMemberAccountByPerson(deps.storage, read.state.id);
  if (!account) return refuse(404, 'NO_MEMBER_ACCOUNT', `No member account of ${read.state.id} on ${deps.config.nodeId}.`);
  const kept = await keepRemoteLog(deps.storage, log);
  if (!kept.ok) return kept;
  const owner = await deps.storage.getOwner(account.ownerName);
  // This node is the new home itself: the confirmed move made the account its home account already.
  if (!owner || read.state.home.node_id === deps.config.nodeId) return { ok: true, followed: false };
  await followMemberAccount(deps.storage, account, owner, read.state.home.node_id, { ghii: read.state.ghii, agreed: fromOldHome });
  const moves = read.state.agentMoves.slice(before.state.agentMoves.length);
  await followRelayAgents(deps, account.ownerName, read.state.home.node_id, moves);
  // The new home learns at once which teams the person is in here, so their AI there reaches them.
  const notices = noticeDepsOf(deps.storage);
  if (notices) void sendMembershipNotice(notices, account.ghii);
  return { ok: true, followed: true };
}
