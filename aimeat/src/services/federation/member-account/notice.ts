/**
 * @file src/services/federation/member-account/notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's home tells the other nodes when their account is erased, closed or opened
 *   again, and each node does the same to the person's member account there (federation phase 2,
 *   decision P1: "erasure spreads"; design Development doc-mxlmndaj4kc4 section 4).
 *
 *   SENDING (keepAccountNotices). After the home erases, deactivates or reactivates one of its own
 *   people, it sends `POST /v1/federation/account-notice` `{ ghii, action }` to every linked peer,
 *   signed with the node key (signed-node-request.ts). Every peer, not only those whose link
 *   carries a sign-in now: a peer made the member account while its link carried one, and an operator
 *   who switched the link off later must not stop the erasure from reaching it (change-prover,
 *   2026-12-13). A peer holding no such account answers `done: none`. A member account of
 *   another node's person is never announced from here: only the person's home speaks for them.
 *
 *   UNTIL EACH PEER TOOK IT. The notice is kept per peer before it is sent (namespace `federation-outbox`,
 *   `notice.<peer>.<hash>`: the person's address, the action and when the account was made), and the outbox
 *   job sends it again until the peer takes it, or until the operator removes the link. A peer that was away
 *   for a month still hears of the erasure. When the freed name has a new holder at home meanwhile, the
 *   notice names the time the erased account was made (`account_created_at`, signed), so the peer erases the
 *   former person's account and never the newcomer's.
 *
 *   RECEIVING (accountNoticeRefusal, the verifier of the 'account-notice' credential, then
 *   applyAccountNotice in apply-notice.ts). The request is signed by an active peer with the key this node pinned for it,
 *   the GHII it names is a person of that very node, and only the member account that names that node
 *   as its manager (`managedBy: federation:<node>`) is touched: erased with the same eraseOwner every
 *   account here goes through, deactivated or reactivated with the same lifecycle calls.
 * @structure ACCOUNT_NOTICE_ACTIONS · registerAccountNoticePeers() · keepAccountNotices() ·
 *   tellPeersAboutAccount() · retryAccountNotices() · accountNoticeRefusal()
 * @usage
 *   await keepAccountNotices(nodeId, 'alice', 'erased', managedBy, createdAt);                  // services/owner/erasure.ts
 *   const checked = await accountNoticeRefusal(config, peers, req.headers, req.body);
 * @version-history
 *   2026-12-26 — And its notice about an account is refused (security review, portion 80).
 *   2026-12-24 — A home computer holds no member account, so it gets no account notice.
 *   v1.2.0 — 2026-12-23 — A notice is kept for each linked peer until it takes it; `account_created_at` when the name has
 *     a new holder (security review portion 46, F-d21cb8b769). A notice a later one replaced is not sent, and one
 *     that crossed a later one is followed by the account's present state (change-prover run of portion 46).
 *   v1.1.0 — 2026-12-13 — applyAccountNotice moved to apply-notice.ts: the erasure and the lifecycle
 *     import this file, and it no longer imports them back (import cycles).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 2, member accounts).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { LIVENESS_RECOVERABLE } from '../../peer/registry.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { OUTBOX_NS } from '../work/outbox.js';
import { isHomePeer } from '../../federation-record/tiers.js';
import { PerNode } from '../../../auth/node-auth.js';
import { checkNodeRequest, signNodeRequest } from '../../signed-node-request.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { isValidGHII } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';

export const ACCOUNT_NOTICE_ACTIONS = ['erased', 'deactivated', 'reactivated'] as const;
export type AccountNoticeAction = typeof ACCOUNT_NOTICE_ACTIONS[number];

interface NoticeDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'>; peers: ReadonlyMap<string, PeerInfo> }

/** Each node's peers, storage and config, filed at start (server-bootstrap/service-init.ts). */
const noticeDeps = new PerNode<NoticeDeps>('none');

/** File a node's live peer registry, so its account changes can be told to its peers. */
export function registerAccountNoticePeers(deps: NoticeDeps, nodeId?: string): void {
  noticeDeps.set(deps, nodeId);
}

/** One notice to one peer, kept until the peer took it. `created_at` is when the person's account here was made. */
interface KeptNotice {
  id: string; peer: string; ghii: string; action: AccountNoticeAction; created_at: string | null;
  queued_at: string; attempts: number; next_at: string;
  /** The log said once that this notice has waited a week. */
  warned?: boolean;
}

const NOTICE_PREFIX = 'notice.';
/** Waits between the tries of the job, which runs each minute: 1 min, 5 min, 30 min, 2 hours, then once a day. */
const WAITS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 86_400_000];
const WARN_AFTER_MS = 7 * 24 * 3600_000;

const parseKept = (v: unknown): KeptNotice | null => (v && typeof v === 'object' && typeof (v as KeptNotice).peer === 'string' && typeof (v as KeptNotice).ghii === 'string' ? v as KeptNotice : null);

/** One record per peer and account, an account being a name and the time it was made: a later notice takes its place. */
const keyOfNotice = (n: Pick<KeptNotice, 'peer' | 'ghii' | 'created_at'>): string =>
  `${NOTICE_PREFIX}${n.peer}.${createHash('sha256').update(`${n.ghii}\n${n.created_at ?? ''}`).digest('hex').slice(0, 32)}`;

/** The notice stored under `n`'s key now, when it is still `n`. */
async function storedAs(storage: Storage, n: KeptNotice): Promise<{ key: string; version: number } | null> {
  const rec = await storage.getMemory(OUTBOX_NS, keyOfNotice(n));
  return rec && parseKept(rec.value)?.id === n.id ? rec : null;
}

/** Take `n` off the list; false when it is not there any more or a later notice took its place. */
async function dropNotice(storage: Storage, n: KeptNotice): Promise<boolean> {
  const rec = await storedAs(storage, n);
  return !!rec && storage.deleteMemoryIfVersion(OUTBOX_NS, rec.key, rec.version);
}

/**
 * The peer took `n`, `n` says nothing any more, or `n` was replaced during a try that got no answer. When a
 * later notice took its place while it was on its way, the peer may have taken the two in either order, so
 * a new notice that says how the account is now is kept for the job: the last word is always the account's
 * present state.
 */
async function endNotice(storage: Storage, n: KeptNotice): Promise<void> {
  if (await dropNotice(storage, n) || n.action === 'erased') return;
  await updateRecord<KeptNotice | null>(storage, OUTBOX_NS, keyOfNotice(n), parseKept, async cur => {
    if (cur?.action === 'erased') return UNCHANGED;
    const account = await storage.getGHII(n.ghii);
    if (!account || (n.created_at && Date.parse(account.createdAt) !== Date.parse(n.created_at))) return UNCHANGED;
    const closed = !!(await storage.getOwner(account.ownerName))?.disabledAt;
    const now = Date.now();
    return {
      id: randomUUID(), peer: n.peer, ghii: n.ghii, action: closed ? 'deactivated' : 'reactivated', created_at: n.created_at,
      queued_at: new Date(now).toISOString(), attempts: 0, next_at: new Date(now + WAITS_MS[0]!).toISOString(),
    };
  }, { tag: 'federation-outbox' });
}

/**
 * One try. 'done': the peer took it, or it will never take it, or it says nothing any more. 'again': later.
 * 'away': later, and the peer answers nobody now. When somebody else holds the name here by now, the notice
 * names the time the account was made, so the peer touches the former person's account alone; a peer whose
 * version does not know the field refuses it, and the notice waits until it does.
 */
async function sendNotice(deps: NoticeDeps, peer: PeerInfo, n: KeptNotice, retry: boolean): Promise<'done' | 'again' | 'away'> {
  let since: string | undefined;
  if (retry) {
    const now = await deps.storage.getGHII(n.ghii);
    const same = !!now && (!n.created_at || Date.parse(now.createdAt) === Date.parse(n.created_at));
    // A closing or an opening of an account that is gone: its erasure has a notice of its own.
    if (n.action !== 'erased' && !same) return 'done';
    if (n.action === 'erased' && now) {
      if (same) return 'done';
      since = n.created_at!;
    }
  }
  const body = { ghii: n.ghii, action: n.action, ...(since ? { account_created_at: since } : {}) };
  const headers = await signNodeRequest(deps.storage, deps.config, peer.nodeId, body);
  const answer = await peerFetch(`${peer.url.replace(/\/+$/, '')}/v1/federation/account-notice`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }, { timeoutMs: deps.config.federationTimeoutMs });
  if (answer.ok && answer.status < 300) return 'done';
  logger.warn('A peer did not take an account notice', { peer: peer.nodeId, action: n.action, status: answer.ok ? answer.status : answer.reason });
  if (!answer.ok || answer.status === 429) return 'away';
  // A version without member accounts (404) holds none, and a notice it calls malformed stays malformed.
  return (answer.status === 404 || answer.status === 400) && !since ? 'done' : 'again';
}

/**
 * Tell the peers that may hold a member account of `name` (a person of this node) what happened to
 * their account. The notice is kept for each linked peer first and sent after that; one a peer does not
 * take now is sent again by the outbox job (retryAccountNotices) until it does or its link is removed.
 * Never throws. `createdAt` is when the account was made, read before an erasure removed it; `sent` ends
 * when every first try has. An account this node holds for another node's person is not announced.
 */
export async function keepAccountNotices(
  nodeId: string | null, name: string, action: AccountNoticeAction, managedBy?: string | null, createdAt?: string | null,
): Promise<{ sent: Promise<void> }> {
  const none = { sent: Promise.resolve() };
  if (managedBy?.startsWith('federation:')) return none;
  const deps = noticeDeps.get();
  if (!deps || (nodeId !== null && deps.config.nodeId !== nodeId)) return none;
  const ghii = `${name}@${deps.config.nodeId}`;
  // A link still being asked for has carried no sign-in, so it holds no member account.
  const targets = [...deps.peers.values()].filter(p => p.status !== 'pending' && p.status !== 'approved' && !isHomePeer(p));
  if (!targets.length) return none;
  let created = createdAt ?? null;
  if (action !== 'erased' && !created) {
    try { created = (await deps.storage.getGHII(ghii))?.createdAt ?? null; } catch (err) {
      logger.warn('When an account was made could not be read for its notice', { action, error: (err as Error).message });
    }
  }
  const at = new Date().toISOString();
  const kept = await Promise.all(targets.map(async peer => {
    // The job's first turn comes after the first try has ended.
    const n: KeptNotice = { id: randomUUID(), peer: peer.nodeId, ghii, action, created_at: created, queued_at: at, attempts: 0, next_at: new Date(Date.now() + WAITS_MS[0]!).toISOString() };
    try {
      await updateRecord<KeptNotice | null>(deps.storage, OUTBOX_NS, keyOfNotice(n), parseKept, () => n, { tag: 'federation-outbox' });
    } catch (err) {
      // Not kept: it is still sent once.
      logger.error('An account notice could not be kept for another try', { peer: peer.nodeId, action, error: (err as Error).message });
    }
    return { peer, n };
  }));
  const sent = Promise.all(kept.filter(k => k.peer.status === 'active').map(async ({ peer, n }) => {
    try {
      // A try that timed out may still have reached the peer, after the notice that replaced it.
      if (await sendNotice(deps, peer, n, false) === 'done' || !await storedAs(deps.storage, n)) await endNotice(deps.storage, n);
    } catch (err) {
      logger.warn('An account notice could not be sent', { peer: peer.nodeId, action, error: (err as Error).message });
    }
  })).then(() => undefined);
  return { sent };
}

/** keepAccountNotices, and wait until every first try has ended. */
export async function tellPeersAboutAccount(nodeId: string | null, name: string, action: AccountNoticeAction, managedBy?: string | null, createdAt?: string | null): Promise<void> {
  await (await keepAccountNotices(nodeId, name, action, managedBy, createdAt)).sent;
}

/** The job: every kept notice that is due is tried once; a notice to a peer whose link was removed goes. */
export async function retryAccountNotices(nodeId: string): Promise<{ sent: number; kept: number; dropped: number }> {
  const out = { sent: 0, kept: 0, dropped: 0 };
  const deps = noticeDeps.getFor(nodeId);
  if (!deps || deps.config.nodeId !== nodeId) return out;
  const { storage } = deps;
  const now = Date.now();
  /** Peers that answered nobody in this round: their other notices wait for the next one. */
  const away = new Set<string>();
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listMemory(OUTBOX_NS, { prefix: NOTICE_PREFIX, limit: 500, ...(after ? { after } : {}) });
    for (const row of rows) {
      const n = parseKept(row.value);
      if (!n) { await storage.deleteMemory(OUTBOX_NS, row.key); continue; }
      const peer = deps.peers.get(n.peer);
      if (!peer && !await storage.getFederationPeer(n.peer)) {
        await dropNotice(storage, n);
        out.dropped++;
        continue;
      }
      if (now - Date.parse(n.queued_at) > WARN_AFTER_MS && !n.warned) {
        logger.warn('A peer has not taken an account notice in a week; it is sent until the peer takes it or its link is removed', { peer: n.peer, action: n.action });
        await updateRecord<KeptNotice | null>(storage, OUTBOX_NS, row.key, parseKept, cur => (cur?.id === n.id ? { ...cur, warned: true } : UNCHANGED), { tag: 'federation-outbox' });
      }
      // A parked link waits for its operator; one that is only marked down is tried.
      if (!peer || !LIVENESS_RECOVERABLE.has(peer.status) || away.has(n.peer) || Date.parse(n.next_at) > now) { out.kept++; continue; }
      // The list was read before the notices ahead of this one were sent: one that a later notice replaced, or
      // that was sent meanwhile, is not sent.
      if (!await storedAs(storage, n)) { out.kept++; continue; }
      let end: 'done' | 'again' | 'away';
      try {
        end = await sendNotice(deps, peer, n, true);
      } catch (err) {
        logger.warn('An account notice could not be sent', { peer: n.peer, action: n.action, error: (err as Error).message });
        end = 'again';
      }
      if (end === 'done') { await endNotice(storage, n); out.sent++; continue; }
      if (end === 'away') away.add(n.peer);
      // Replaced during this try, which may have reached the peer although no answer came.
      if (!await storedAs(storage, n)) { await endNotice(storage, n); out.kept++; continue; }
      await updateRecord<KeptNotice | null>(storage, OUTBOX_NS, row.key, parseKept, cur => (cur?.id === n.id
        ? { ...cur, attempts: cur.attempts + 1, next_at: new Date(now + WAITS_MS[Math.min(cur.attempts + 1, WAITS_MS.length - 1)]!).toISOString() }
        : UNCHANGED), { tag: 'federation-outbox' });
      out.kept++;
    }
    if (rows.length < 500) return out;
    after = rows[rows.length - 1]!.key;
  }
}

type Refusal = { ok: false; status: number; code: string; message: string };

/** A notice an active peer signed about one of its own people. Nothing is written. */
export async function accountNoticeRefusal(
  config: Pick<AimeatConfig, 'nodeId'>, peers: ReadonlyMap<string, PeerInfo> | undefined,
  headers: Record<string, string | string[] | undefined>, body: { ghii?: unknown; action?: unknown; account_created_at?: unknown },
): Promise<{ ok: true; notice: { ghii: string; action: AccountNoticeAction; homeNode: string; accountCreatedAt?: string } } | Refusal> {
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
  const accountCreatedAt = typeof body.account_created_at === 'string' ? body.account_created_at : undefined;
  if (accountCreatedAt !== undefined && !Number.isFinite(Date.parse(accountCreatedAt))) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'account_created_at is the time the account was made at its home, as an ISO date.' };
  }
  const checked = await checkNodeRequest(headers, {
    thisNodeId: config.nodeId,
    fields: { ghii, action, ...(accountCreatedAt !== undefined ? { account_created_at: accountCreatedAt } : {}) },
    keyOf: (source) => {
      const peer = peers?.get(source);
      if (!peer || peer.status !== 'active' || !peer.publicKey) return { ok: false, status: 403, code: 'NOT_A_PEER', message: 'Only an active peer of this node sends an account notice.' };
      if (isHomePeer(peer)) return { ok: false, status: 403, code: 'NOT_THEIR_HOME', message: 'A home computer holds no member account here, so it sends no account notice.' };
      if (source !== homeNode) return { ok: false, status: 403, code: 'NOT_THEIR_PERSON', message: 'A node speaks only for its own people.' };
      return { publicKey: peer.publicKey, pqPublicKey: peer.pqPublicKey ?? null, pqPinnedAt: peer.pqPinnedAt ?? null };
    },
    missingMessage: 'An account notice is signed by the node it comes from (x-source-node, x-timestamp, x-signature).',
    badSignatureMessage: 'The account notice is not signed with the key this node holds for that peer.',
  });
  if (!checked.ok) return checked;
  return { ok: true, notice: { ghii, action, homeNode, ...(accountCreatedAt !== undefined ? { accountCreatedAt } : {}) } };
}
