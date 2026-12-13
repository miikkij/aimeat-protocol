/**
 * @file src/services/federation/member-account/notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's home tells the other nodes when their account is erased, closed or opened
 *   again, and each node does the same to the person's member account there (federation phase 2,
 *   decision P1: "erasure spreads"; design Development doc-mxlmndaj4kc4 section 4).
 *
 *   SENDING (tellPeersAboutAccount). After the home erases, deactivates or reactivates one of its own
 *   people, it sends `POST /v1/federation/account-notice` `{ ghii, action }` to every active peer,
 *   signed with the node key (signed-node-request.ts). Every active peer, not only those whose link
 *   carries a sign-in now: a peer made the member account while its link carried one, and an operator
 *   who switched the link off later must not stop the erasure from reaching it (change-prover,
 *   2026-12-13). A peer holding no such account answers `done: none`. It does not wait: a peer that does not answer keeps
 *   the account until the next notice, and its own operator can remove it. A member account of
 *   another node's person is never announced from here: only the person's home speaks for them.
 *
 *   RECEIVING (accountNoticeRefusal, the verifier of the 'account-notice' credential, then
 *   applyAccountNotice). The request is signed by an active peer with the key this node pinned for it,
 *   the GHII it names is a person of that very node, and only the member account that names that node
 *   as its manager (`managedBy: federation:<node>`) is touched: erased with the same eraseOwner every
 *   account here goes through, deactivated or reactivated with the same lifecycle calls.
 * @structure ACCOUNT_NOTICE_ACTIONS · registerAccountNoticePeers() · tellPeersAboutAccount() ·
 *   accountNoticeRefusal() · applyAccountNotice()
 * @usage
 *   void tellPeersAboutAccount(nodeId, 'alice', 'erased');                  // services/owner/erasure.ts
 *   const checked = await accountNoticeRefusal(config, peers, req.headers, req.body);
 *   const applied = await applyAccountNotice(storage, config, checked.notice);
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 2, member accounts).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { PerNode } from '../../../auth/node-auth.js';
import { checkNodeRequest, signNodeRequest } from '../../signed-node-request.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { isValidGHII } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { findMemberAccount } from './account.js';

export const ACCOUNT_NOTICE_ACTIONS = ['erased', 'deactivated', 'reactivated'] as const;
export type AccountNoticeAction = typeof ACCOUNT_NOTICE_ACTIONS[number];

interface NoticeDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'>; peers: ReadonlyMap<string, PeerInfo> }

/** Each node's peers, storage and config, filed at start (server-bootstrap/service-init.ts). */
const noticeDeps = new PerNode<NoticeDeps>('none');

/** File a node's live peer registry, so its account changes can be told to its peers. */
export function registerAccountNoticePeers(deps: NoticeDeps, nodeId?: string): void {
  noticeDeps.set(deps, nodeId);
}

/**
 * Tell the peers that may hold a member account of `name` (a person of this node) what happened to
 * their account. Never throws and never waits for a peer; a peer that refuses or does not answer is
 * logged. An account this node holds for another node's person is not announced.
 */
export async function tellPeersAboutAccount(nodeId: string | null, name: string, action: AccountNoticeAction, managedBy?: string | null): Promise<void> {
  if (managedBy?.startsWith('federation:')) return;
  const deps = noticeDeps.get();
  if (!deps || (nodeId !== null && deps.config.nodeId !== nodeId)) return;
  const ghii = `${name}@${deps.config.nodeId}`;
  const targets = [...deps.peers.values()].filter(p => p.status === 'active');
  await Promise.all(targets.map(async peer => {
    try {
      const headers = await signNodeRequest(deps.storage, deps.config, peer.nodeId, { ghii, action });
      const answer = await peerFetch(`${peer.url.replace(/\/+$/, '')}/v1/federation/account-notice`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ ghii, action }),
      }, { timeoutMs: deps.config.federationTimeoutMs });
      if (!answer.ok || answer.status >= 400) logger.warn('A peer did not take an account notice', { peer: peer.nodeId, action, status: answer.ok ? answer.status : answer.reason });
    } catch (err) {
      logger.warn('An account notice could not be sent', { peer: peer.nodeId, action, error: (err as Error).message });
    }
  }));
}

type Refusal = { ok: false; status: number; code: string; message: string };

/** A notice an active peer signed about one of its own people. Nothing is written. */
export async function accountNoticeRefusal(
  config: Pick<AimeatConfig, 'nodeId'>, peers: ReadonlyMap<string, PeerInfo> | undefined,
  headers: Record<string, string | string[] | undefined>, body: { ghii?: unknown; action?: unknown },
): Promise<{ ok: true; notice: { ghii: string; action: AccountNoticeAction; homeNode: string } } | Refusal> {
  const ghii = typeof body.ghii === 'string' ? body.ghii.trim().toLowerCase() : '';
  const action = body.action as AccountNoticeAction;
  if (!ghii || !ACCOUNT_NOTICE_ACTIONS.includes(action)) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `ghii and action (${ACCOUNT_NOTICE_ACTIONS.join(', ')}) are required.` };
  }
  // The GHII names a person of the sending node; no local account is read from its account part.
  const homeNode = ghii.slice(ghii.lastIndexOf('@') + 1);
  if (!isValidGHII(ghii)) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'ghii is a person of the node that sends the notice: <account>@<node id>.' };
  }
  const checked = await checkNodeRequest(headers, {
    thisNodeId: config.nodeId,
    fields: { ghii, action },
    keyOf: (source) => {
      const peer = peers?.get(source);
      if (!peer || peer.status !== 'active' || !peer.publicKey) return { ok: false, status: 403, code: 'NOT_A_PEER', message: 'Only an active peer of this node sends an account notice.' };
      if (source !== homeNode) return { ok: false, status: 403, code: 'NOT_THEIR_PERSON', message: 'A node speaks only for its own people.' };
      return { publicKey: peer.publicKey, pqPublicKey: peer.pqPublicKey ?? null, pqPinnedAt: peer.pqPinnedAt ?? null };
    },
    missingMessage: 'An account notice is signed by the node it comes from (x-source-node, x-timestamp, x-signature).',
    badSignatureMessage: 'The account notice is not signed with the key this node holds for that peer.',
  });
  if (!checked.ok) return checked;
  return { ok: true, notice: { ghii, action, homeNode } };
}

/**
 * Do what the notice says to the member account of the person it names, if this node holds one that
 * its home manages. Answers what was done; `none` when there is no such account.
 */
export async function applyAccountNotice(
  storage: Storage, config: AimeatConfig, notice: { ghii: string; action: AccountNoticeAction; homeNode: string },
): Promise<{ done: AccountNoticeAction | 'none'; account?: string }> {
  const found = await findMemberAccount(storage, notice.ghii);
  if (!found) return { done: 'none' };
  const owner = await storage.getOwner(found.ownerName);
  if (!owner || owner.managedBy !== `federation:${notice.homeNode}`) return { done: 'none' };
  if (notice.action === 'erased') {
    const { eraseOwner } = await import('../../owner/erasure.js');
    await eraseOwner(storage, config.nodeId, owner.name, config);
  } else if (notice.action === 'deactivated') {
    const { deactivateOwner } = await import('../../owner/lifecycle.js');
    if (!owner.disabledAt) await deactivateOwner(storage, owner.name, `federation:${notice.homeNode}`);
  } else {
    const { reactivateOwner } = await import('../../owner/lifecycle.js');
    // Only a closing the home made is lifted by the home; one this node's operator made stays.
    if (owner.disabledBy === `federation:${notice.homeNode}`) await reactivateOwner(storage, owner.name);
    else return { done: 'none', account: owner.name };
  }
  logger.info('A member account followed its home\'s account notice', { home: notice.ghii, account: owner.name, action: notice.action });
  return { done: notice.action, account: owner.name };
}
