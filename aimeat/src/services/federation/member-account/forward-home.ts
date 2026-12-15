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
 *   A copy that cannot be sent now is logged and not sent again; the member account still holds it.
 * @structure homeOfMemberAccount() · forwardToHome() · memberAccountCopyAccepted()
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3, V5).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { sign } from '../../../auth/keypair.js';
import { audienceProof } from '../../signed-node-request.js';
import { parseGaiiLoose } from '../../../utils/gaii.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { logger } from '../../../utils/logger.js';
import { livePeersOf } from '../../peer/registry.js';
import { relaySend } from '../network/relay-send.js';
import { readMemberships } from '../member-act/memberships.js';
import { FEDERATION_PROVIDER, memberAccountName } from './lookup.js';

type Deps = { config: AimeatConfig; storage: Storage; peers?: ReadonlyMap<string, PeerInfo> };

/** The home GHII of `ghii` when it is a member account of this server; null for anyone else. */
export async function homeOfMemberAccount(storage: Pick<Storage, 'getGHII'>, ghii: string): Promise<string | null> {
  if (ghii.includes('#')) return null;
  const rec = await storage.getGHII(ghii);
  const home = rec?.externalIdentities?.[FEDERATION_PROVIDER];
  return typeof home === 'string' && home.includes('@') ? home : null;
}

/** A UUID made from the original message's id and this server, so the same copy keeps one id. */
function copyId(messageId: string, nodeId: string): string {
  const h = createHash('sha256').update(`member-copy:${nodeId}:${messageId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Send the person at home a copy of message `m`, which landed in member account `account` of this
 * server. Never throws; a copy that cannot be sent is logged.
 */
export async function forwardToHome(
  deps: Deps, account: string, homeGhii: string,
  m: { id: string; senderGhii: string; subject?: string; body: string; attachments?: unknown[]; createdAt: string },
): Promise<void> {
  const { config, storage } = deps;
  const homeNode = parseGaiiLoose(homeGhii).node;
  // The person writing to their own member account, or a home on this server, needs no copy.
  if (!homeNode || homeNode === config.nodeId || m.senderGhii === homeGhii) return;
  const files = m.attachments?.length ?? 0;
  const message = {
    id: copyId(m.id, config.nodeId), senderGhii: m.senderGhii, recipientGhii: account, deliveryGhii: homeGhii,
    subject: m.subject ?? null,
    body: files ? `${m.body}\n\n(${files} attachment${files === 1 ? '' : 's'} at ${config.nodeId})` : m.body,
    attachments: null, memberAccount: account, createdAt: m.createdAt,
  };
  try {
    const link = [...(deps.peers?.values() ?? []), ...(livePeersOf<PeerInfo>(config.nodeId)?.values() ?? [])].find(p => p.nodeId === homeNode);
    if (link) {
      if ((link.status !== 'active' && link.status !== 'degraded') || link.allowMessaging === false) {
        logger.warn('A copy for a member account\'s home was not sent: the link does not carry messages now', { home: homeNode, status: link.status });
        return;
      }
      const key = await storage.getNodeKey();
      if (!key?.privateKey) return;
      const payload = { source_node: config.nodeId, message, timestamp: new Date().toISOString() };
      const signed = JSON.stringify(payload);
      const r = await peerFetch(`${link.url}/v1/federation/message`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-source-node': config.nodeId },
        body: JSON.stringify({ ...payload, signature: await sign(key.privateKey, signed), ...await audienceProof(key.privateKey, signed, link.nodeId) }),
      }, { timeoutMs: config.federationTimeoutMs });
      if (!r.ok || r.status >= 300) logger.warn('The member account\'s home did not take the copy', { home: homeNode, status: r.ok ? r.status : r.message });
      return;
    }
    const out = await relaySend(deps, 'message', homeNode, { message });
    if (!out.route || !out.ok || out.status >= 300) {
      logger.warn('The member account\'s home did not take the copy', { home: homeNode, outcome: out.route ? (out.ok ? out.status : out.message) : out.reason });
    }
  } catch (err) {
    logger.warn('A copy for a member account\'s home could not be sent', { home: homeNode, error: (err as Error).message });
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
  return !!map.nodes[sourceNode];
}
