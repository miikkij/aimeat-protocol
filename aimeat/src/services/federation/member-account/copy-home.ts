/**
 * @file src/services/federation/member-account/copy-home.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One try of sending a member account's message to the person's home as a copy
 *   (federation phase 5.3, V5; split from forward-home.ts in phase 5.4): over the direct link, or
 *   through a shared network's hub, signed by this server, with one id for every try. Answers how the
 *   try went, so the caller and the outbox (work/outbox.ts) decide whether to try again.
 * @structure sendCopyHome()
 * @version-history
 *   v1.0.0 — 2026-12-15 — Moved from forward-home.ts (federation phase 5.4).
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

type Deps = { config: AimeatConfig; storage: Storage; peers?: ReadonlyMap<string, PeerInfo> };

/** A UUID made from the original message's id and this server, so the same copy keeps one id. */
function copyId(messageId: string, nodeId: string): string {
  const h = createHash('sha256').update(`member-copy:${nodeId}:${messageId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * One try of the copy: 'ok' when the home took it, 'refused' when it refused it in a way the same copy
 * would meet again, or nothing was to be sent, 'retry' when it could not be reached or failed. Never throws.
 */
export async function sendCopyHome(
  deps: Deps, account: string, homeGhii: string,
  m: { id: string; senderGhii: string; subject?: string; body: string; attachments?: unknown[]; createdAt: string },
): Promise<'ok' | 'refused' | 'retry'> {
  const { config, storage } = deps;
  const homeNode = parseGaiiLoose(homeGhii).node;
  // The person writing to their own member account, or a home on this server, needs no copy.
  if (!homeNode || homeNode === config.nodeId || m.senderGhii === homeGhii) return 'refused';
  const files = m.attachments?.length ?? 0;
  const message = {
    id: copyId(m.id, config.nodeId), senderGhii: m.senderGhii, recipientGhii: account, deliveryGhii: homeGhii,
    subject: m.subject ?? null,
    body: files ? `${m.body}\n\n(${files} attachment${files === 1 ? '' : 's'} at ${config.nodeId})` : m.body,
    attachments: null, memberAccount: account, createdAt: m.createdAt,
  };
  const judge = (status: number): 'ok' | 'refused' | 'retry' => (status < 300 ? 'ok' : status >= 500 ? 'retry' : 'refused');
  try {
    const link = [...(deps.peers?.values() ?? []), ...(livePeersOf<PeerInfo>(config.nodeId)?.values() ?? [])].find(p => p.nodeId === homeNode);
    if (link) {
      if ((link.status !== 'active' && link.status !== 'degraded') || link.allowMessaging === false) {
        logger.warn('A copy for a member account\'s home was not sent: the link does not carry messages now', { home: homeNode, status: link.status });
        return 'retry';
      }
      const key = await storage.getNodeKey();
      if (!key?.privateKey) return 'retry';
      const payload = { source_node: config.nodeId, message, timestamp: new Date().toISOString() };
      const signed = JSON.stringify(payload);
      const r = await peerFetch(`${link.url}/v1/federation/message`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-source-node': config.nodeId },
        body: JSON.stringify({ ...payload, signature: await sign(key.privateKey, signed), ...await audienceProof(key.privateKey, signed, link.nodeId) }),
      }, { timeoutMs: config.federationTimeoutMs });
      const verdict = r.ok ? judge(r.status) : 'retry';
      if (verdict !== 'ok') logger.warn('The member account\'s home did not take the copy', { home: homeNode, status: r.ok ? r.status : r.message, verdict });
      return verdict;
    }
    const out = await relaySend(deps, 'message', homeNode, { message });
    const verdict = out.route && out.ok ? judge(out.status) : 'retry';
    if (verdict !== 'ok') logger.warn('The member account\'s home did not take the copy', { home: homeNode, outcome: out.route ? (out.ok ? out.status : out.message) : out.reason, verdict });
    return verdict;
  } catch (err) {
    logger.warn('A copy for a member account\'s home could not be sent', { home: homeNode, error: (err as Error).message });
    return 'retry';
  }
}
