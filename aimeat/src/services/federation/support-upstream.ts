/**
 * @file src/services/federation/support-upstream.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The link to the node that answers this node's support, made at start from the
 *   settings (config/support-upstream.ts) with no operator step on either side.
 *
 *   A node the provider makes for a buyer makes the buyer its operator, so `support@operators`
 *   reached the buyer themself. A peer row with `supportUpstream` fixes that (services/message/alias.ts
 *   resolveSupportRoute), but until now an operator made it by hand on BOTH nodes, and the service that
 *   makes the nodes holds no operator credential on them.
 *
 *   WHAT START DOES, in order, and only when the three settings name an upstream:
 *     1. Nothing when this node's operator switched the link off (the state record says `declined`),
 *        so the setting never turns it back on at the next start.
 *     2. Reads the upstream's card and compares its node id and key with the settings; another key
 *        links nothing (`refused`), as the package repository's card is checked.
 *     3. Writes the upstream as this node's own peer at the contact tier (messages only) with
 *        supportUpstream on, in status `approved`: this node's side is decided by its settings, and
 *        resolveSupportRoute reads only an `active` row, so support stays local until the upstream
 *        has said yes.
 *     4. Introduces itself to the upstream, signed with the node key, with the one-time invite when
 *        the settings carry one (routes/federation-peer/introduce.ts consumes it and admits this node
 *        at the tier the upstream wrote on the invite). `active` makes the row active (`linked`).
 *        Without an invite, or with a used one, the upstream files a request its operator allows
 *        (`waiting`); the next start asks the request's status and finishes the link when allowed.
 *
 *   Nothing else crosses the link: the contact tier carries direct messages and no catalogue, memory,
 *   routing, settlement or directory listing, on both sides.
 *
 *   The state record lives under a system identity no person holds, as the link invites do
 *   (services/federation/link-invites.ts), and is written on its version (record-cas.ts).
 * @structure SUPPORT_UPSTREAM_GAII · SupportUpstreamState · supportUpstreamNamed() · supportKind() · registerSupportPeers() · supportIsSelf() · readSupportUpstreamState() ·
 *   linkSupportUpstream() · startSupportUpstreamLink() · noteSupportUpstreamChoice()
 * @usage
 *   startSupportUpstreamLink({ config, storage, peers });            // server-bootstrap, not awaited
 *   await noteSupportUpstreamChoice(storage, config, nodeId, false); // the operator switched it off
 * @version-history
 *   v1.3.0 — 2026-12-23 — A support server that is only down at start keeps its link (it was recorded as
 *     refused), and a link the operator changed while the card was read is left as they made it (security
 *     review portion 46).
 *   v1.2.0 — 2026-12-11 — The support node may be this node itself (supportIsSelf; `local`, nothing is
 *     linked), and supportKind answers null while the operator has Support switched off. supportKind
 *     reads the live peer registry (registerSupportPeers) instead of the whole peer table.
 *   v1.1.0 — 2026-12-11 — supportKind(): how a person here reaches support, for the header bar.
 *   v1.0.0 — 2026-12-11 — Initial (wish-myyty-paikka-k-ynnistyy-tukiyhteys-valmiina-ja-yl-palkissa-o).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { readNodeCard } from '../node/card.js';
import { sign } from '../../auth/keypair.js';
import { audienceProof } from '../signed-node-request.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { isPeerId, peerError, peerSays } from '../../utils/peer-words.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';
import { deriveTierFlags } from '../federation-record/tiers.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { resolveSupportRoute, type SupportRoutablePeer } from '../message-record/support-route.js';
import { LIVENESS_RECOVERABLE } from '../peer/registry.js';
import { PerNode } from '../../auth/node-auth.js';
import { logger } from '../../utils/logger.js';

/** The system identity the state record lives under. Not an owner: no person holds it. */
export const SUPPORT_UPSTREAM_GAII = '__support_upstream__';
const STATE_KEY = 'support-upstream.state';
const CARD_TIMEOUT_MS = 10_000;
const INTRODUCE_TIMEOUT_MS = 20_000;
/** When start could not reach the upstream: tries again after these waits, then at the next start. */
const RETRY_AFTER_MS = [60_000, 5 * 60_000, 30 * 60_000];

export interface SupportUpstreamState {
  /** The upstream this state is about. A state for another node id is not this one's. */
  nodeId: string;
  /** linked: support reaches the upstream. waiting: the upstream's operator decides. declined: this
   *  node's operator switched it off. refused: the card or the upstream said no; the next start tries again. */
  status: 'linked' | 'waiting' | 'declined' | 'refused';
  at: string;
  /** The upstream's request id while it waits. */
  requestId?: string;
  /** Why, for `refused`. */
  detail?: string;
}

export type SupportUpstreamOutcome =
  | { status: 'not-configured' }
  | { status: 'self' }
  | { status: 'declined' }
  | { status: 'linked' }
  | { status: 'waiting'; requestId: string }
  | { status: 'refused'; detail: string }
  | { status: 'unreachable'; detail: string };

type Deps = { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> };

/** The upstream the settings name, or null when one of the three is missing. */
export function supportUpstreamNamed(config: Pick<AimeatConfig, 'supportUpstreamUrl' | 'supportUpstreamNodeId' | 'supportUpstreamPublicKey'>): { url: string; nodeId: string; publicKey: string } | null {
  const url = (config.supportUpstreamUrl ?? '').trim().replace(/\/+$/, '');
  const nodeId = (config.supportUpstreamNodeId ?? '').trim();
  const publicKey = (config.supportUpstreamPublicKey ?? '').trim();
  return url && nodeId && publicKey ? { url, nodeId, publicKey } : null;
}

function parseState(v: unknown): SupportUpstreamState | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Partial<SupportUpstreamState>;
  if (typeof s.nodeId !== 'string' || !['linked', 'waiting', 'declined', 'refused'].includes(String(s.status))) return null;
  return s as SupportUpstreamState;
}

/**
 * How a person here reaches support, for the header bar's Support item and the chat's link:
 * `upstream` when support@operators goes to the node that answers this node's support (the same rule
 * the send path asks, resolveSupportRoute, on the stored rows), `local` when the settings name this
 * node as its own support node (support@operators reaches its own operators), `mail` when the node
 * names a contact with an email address (site.contacts), null when none of these or when the operator
 * switched Support off (support.enabled).
 */
export function supportKind(
  config: Pick<AimeatConfig, 'siteLinks' | 'nodeId' | 'supportEnabled' | 'supportUpstreamNodeId'>,
): 'upstream' | 'local' | 'mail' | null {
  if (config.supportEnabled === false) return null;
  // The live peer registry, as the send path reads it (services/message/alias.ts); a node that filed
  // none (a test or a tool without the federation services) has no support node.
  const peers = supportPeers.get();
  if (peers && resolveSupportRoute(peers.values()).kind === 'upstream') return 'upstream';
  if (supportIsSelf(config)) return 'local';
  return (config.siteLinks?.contacts ?? []).some(c => typeof c?.email === 'string' && c.email.trim()) ? 'mail' : null;
}

/** The live peer registry of each node this process serves; `none`, so a node that filed no registry
 *  is not answered with another node's. */
const supportPeers = new PerNode<ReadonlyMap<string, SupportRoutablePeer>>('none');

/**
 * File a node's live peer registry (server-bootstrap/service-init.ts, once per node at boot). The map
 * itself is held, not a copy, so a link made or switched off is seen at once.
 */
export function registerSupportPeers(peers: ReadonlyMap<string, SupportRoutablePeer>, nodeId?: string): void {
  supportPeers.set(peers, nodeId);
}

/** The settings name this node itself as its support node: support stays with its own operators. */
export function supportIsSelf(config: Pick<AimeatConfig, 'nodeId' | 'supportUpstreamNodeId'>): boolean {
  const named = (config.supportUpstreamNodeId ?? '').trim();
  return !!named && named === config.nodeId;
}

/** The stored state, or null when start never ran with the settings. */
export async function readSupportUpstreamState(storage: Storage): Promise<SupportUpstreamState | null> {
  return parseState((await storage.getMemory(SUPPORT_UPSTREAM_GAII, STATE_KEY))?.value);
}

/**
 * Write the start's own state. Never over the operator's switch-off for the same node, which a removal
 * or a PUT can write while the start waits for the upstream: false when that is what is stored.
 */
async function writeState(storage: Storage, next: Omit<SupportUpstreamState, 'at'>): Promise<boolean> {
  const stored = await updateRecord(storage, SUPPORT_UPSTREAM_GAII, STATE_KEY, parseState,
    (cur): SupportUpstreamState | typeof UNCHANGED => (cur?.nodeId === next.nodeId && cur.status === 'declined'
      ? UNCHANGED : { ...next, at: new Date().toISOString() }), { tag: 'support-upstream' });
  return !(stored?.nodeId === next.nodeId && stored.status === 'declined');
}

/**
 * The operator switched support to the upstream on or off on their own node (PUT
 * /v1/federation/peers/:nodeId with support_upstream, or the peer's removal). Off is remembered, so
 * the next start does not link it again; on clears that. A node the settings do not name is not
 * this record's business, and nothing is written for it.
 */
export async function noteSupportUpstreamChoice(storage: Storage, config: AimeatConfig, nodeId: string, on: boolean): Promise<void> {
  const named = supportUpstreamNamed(config);
  if (!named || named.nodeId !== nodeId) return;
  await updateRecord(storage, SUPPORT_UPSTREAM_GAII, STATE_KEY, parseState, (cur): SupportUpstreamState | typeof UNCHANGED => {
    if (on && cur?.status !== 'declined') return UNCHANGED;
    return { nodeId, status: on ? 'linked' : 'declined', at: new Date().toISOString() };
  }, { tag: 'support-upstream' });
}

async function savePeer(deps: Deps, peer: PeerInfo): Promise<void> {
  deps.peers.set(peer.nodeId, peer);
  await deps.storage.saveFederationPeer(peer);
  emitChange('federation');
}

/** The upstream said yes: the row goes active, unless the operator switched it off meanwhile. */
async function markActive(deps: Deps, nodeId: string): Promise<SupportUpstreamOutcome> {
  if (!await writeState(deps.storage, { nodeId, status: 'linked' })) return { status: 'declined' };
  const row = deps.peers.get(nodeId);
  if (row && row.status === 'approved') await savePeer(deps, { ...row, status: 'active', lastSeen: new Date().toISOString() });
  return { status: 'linked' };
}

/** The upstream's answer about a request this node filed earlier: allowed, still waiting, or gone. */
async function requestStatus(url: string, requestId: string): Promise<'allowed' | 'waiting' | 'gone' | 'unreachable'> {
  const answer = await peerFetch(`${url}/v1/federation/peer/introduce/${encodeURIComponent(requestId)}/status`, {}, { timeoutMs: CARD_TIMEOUT_MS });
  if (!answer.ok) return 'unreachable';
  if (answer.status === 404) return 'gone';
  const status = (answer.json as { data?: { status?: string } } | undefined)?.data?.status;
  if (status === 'approved' || status === 'auto_approved' || status === 'active') return 'allowed';
  if (status === 'pending') return 'waiting';
  return 'gone';
}

/**
 * Make the link, or say why not. Safe to run at every start: a link that is already there is left
 * as it is, and an operator's switch-off is never undone.
 */
export async function linkSupportUpstream(deps: Deps): Promise<SupportUpstreamOutcome> {
  const { config, storage, peers } = deps;
  // This node is its own support node: support stays local, and there is nothing to link.
  if (supportIsSelf(config)) return { status: 'self' };
  const named = supportUpstreamNamed(config);
  if (!named) return { status: 'not-configured' };
  const refuse = async (detail: string): Promise<SupportUpstreamOutcome> => {
    await writeState(storage, { nodeId: named.nodeId, status: 'refused', detail });
    logger.warn('The support upstream was not linked', { upstream: named.nodeId, detail });
    return { status: 'refused', detail };
  };

  const state = await readSupportUpstreamState(storage);
  if (state?.nodeId === named.nodeId && state.status === 'declined') return { status: 'declined' };

  const held = peers.get(named.nodeId);
  if (held && held.publicKey && held.publicKey !== named.publicKey) {
    return refuse(`This node holds ${named.nodeId} as a peer under another key than the settings name.`);
  }
  // A link that is up or only down stands as it is: a server that does not answer now comes back by itself.
  if (held && LIVENESS_RECOVERABLE.has(held.status) && held.supportUpstream) {
    if (state?.nodeId !== named.nodeId || state.status !== 'linked') await writeState(storage, { nodeId: named.nodeId, status: 'linked' });
    return { status: 'linked' };
  }
  const other = () => [...peers.values()].find(p => p.nodeId !== named.nodeId && LIVENESS_RECOVERABLE.has(p.status) && p.supportUpstream);
  const otherUpstream = other();
  if (otherUpstream) return refuse(`${otherUpstream.nodeId} already answers support here; its operator switches that off first.`);
  // A row the operator parked or is removing is theirs to bring back, never this start's.
  const linkable = (p: PeerInfo): boolean => LIVENESS_RECOVERABLE.has(p.status) || p.status === 'approved' || p.status === 'pending';
  if (held && !linkable(held)) return refuse(`${named.nodeId} is ${held.status} on this node.`);

  // 2. The card at the address must be the node the settings name.
  const urlCheck = await validateOutboundUrl(named.url);
  if (!urlCheck.valid) return refuse(`The address ${named.url} is not allowed: ${urlCheck.reason ?? 'blocked'}.`);
  const card = await readNodeCard(named.url, CARD_TIMEOUT_MS);
  if (!card.ok) return { status: 'unreachable', detail: card.detail };
  if (card.nodeId !== named.nodeId || card.publicKey !== named.publicKey) {
    return refuse(`The node at ${named.url} is ${card.nodeId} with another key than AIMEAT_SUPPORT_UPSTREAM_NODE_ID and _PUBLIC_KEY name.`);
  }

  // The card took time to read. A row the operator made, removed or parked meanwhile is theirs: nothing is
  // written over it, and the next try starts from the row as it is then (security review portion 46). The
  // same when they pointed support at another server meanwhile.
  const changed = (): boolean => peers.get(named.nodeId) !== held || (!!held && !linkable(held)) || !!other();
  const changedOutcome: SupportUpstreamOutcome = { status: 'unreachable', detail: `The link to ${named.nodeId} was changed on this node while its card was read.` };

  // 3. This node's side: a contact link with support on, live only once the upstream says yes.
  const now = new Date().toISOString();
  if (held && LIVENESS_RECOVERABLE.has(held.status)) {
    if (!await writeState(storage, { nodeId: named.nodeId, status: 'linked' })) return { status: 'declined' };
    if (changed()) return changedOutcome;
    held.supportUpstream = true;
    await storage.saveFederationPeer(held, { fields: ['supportUpstream'] });
    emitChange('federation');
    return { status: 'linked' };
  }
  if (changed()) return changedOutcome;
  await savePeer(deps, {
    ...(held ?? {}),
    nodeId: named.nodeId, url: named.url, publicKey: named.publicKey, status: 'approved',
    addedAt: held?.addedAt ?? now, lastSeen: now, ...deriveTierFlags('contact'), tier: 'contact', supportUpstream: true,
  } as PeerInfo);

  // A request filed at an earlier start: finished when its operator allowed it, filed again when gone.
  if (state?.nodeId === named.nodeId && state.status === 'waiting' && state.requestId) {
    const asked = await requestStatus(named.url, state.requestId);
    if (asked === 'allowed') return markActive(deps, named.nodeId);
    if (asked === 'waiting') return { status: 'waiting', requestId: state.requestId };
    if (asked === 'unreachable') return { status: 'unreachable', detail: 'The upstream did not answer about the waiting request.' };
  }

  // 4. Introduce this node to the upstream, signed with the node key.
  const nodeKey = await storage.getNodeKey();
  if (!nodeKey) return { status: 'unreachable', detail: 'This node has no node key yet.' };
  const timestamp = new Date().toISOString();
  const signed = `${config.nodeId}${config.baseUrl}${timestamp}`;
  const body = {
    node_id: config.nodeId,
    node_url: config.baseUrl,
    public_key: nodeKey.publicKey,
    role: 'contributor',
    message: 'Support link from this node\'s settings (AIMEAT_SUPPORT_UPSTREAM_URL).',
    signature: await sign(nodeKey.privateKey, signed),
    timestamp,
    ...(await audienceProof(nodeKey.privateKey, signed, named.nodeId)),
    ...(config.supportUpstreamInvite ? { invite_token: config.supportUpstreamInvite } : {}),
  };
  const answer = await peerFetch(`${named.url}/v1/federation/peer/introduce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, { timeoutMs: INTRODUCE_TIMEOUT_MS });
  if (!answer.ok) return { status: 'unreachable', detail: answer.message };
  const data = (answer.json as { data?: { status?: string; request_id?: string }; error?: { code?: string; message?: string } } | undefined);
  if (answer.status === 200 && data?.data?.status === 'active') {
    const outcome = await markActive(deps, named.nodeId);
    if (outcome.status === 'linked') logger.info('Linked to the support upstream', { upstream: named.nodeId });
    return outcome;
  }
  // The upstream already holds this node as its peer (a link from an earlier start whose state was
  // lost, or one an operator made by hand): the link stands.
  if (answer.status === 409 && data?.error?.code === 'CONFLICT') return markActive(deps, named.nodeId);
  if (answer.status === 202 && data?.data?.request_id && isPeerId(data.data.request_id)) {
    if (!await writeState(storage, { nodeId: named.nodeId, status: 'waiting', requestId: data.data.request_id })) return { status: 'declined' };
    logger.info('The support upstream\'s operator decides on the link', { upstream: named.nodeId, requestId: data.data.request_id });
    return { status: 'waiting', requestId: data.data.request_id };
  }
  // Refused: this node's own row goes, so the Federation page shows no link that is not there. A row
  // the operator changed meanwhile (removed, parked) is theirs and stays.
  if (peers.get(named.nodeId)?.status === 'approved') {
    peers.delete(named.nodeId);
    await storage.deleteFederationPeer(named.nodeId);
    emitChange('federation');
  }
  const said = peerError(answer.json, answer.text);
  return refuse(`The upstream answered ${answer.status}${said.code ? ` ${said.code}` : ''}: ${peerSays(named.nodeId, said.message) || 'no reason given'}`);
}

/**
 * Run at start, not awaited: the upstream may be down, and a start never waits on another node. An
 * upstream that does not answer is asked again after a minute, five minutes and half an hour, then
 * at the next start. Answers the first try, for a caller that wants it.
 */
export function startSupportUpstreamLink(deps: Deps): Promise<SupportUpstreamOutcome> {
  const attempt = (n: number): Promise<SupportUpstreamOutcome> => linkSupportUpstream(deps)
    .catch((err): SupportUpstreamOutcome => ({ status: 'unreachable', detail: String(err).slice(0, 200) }))
    .then(outcome => {
      if (outcome.status === 'unreachable') {
        logger.warn('The support upstream did not answer; trying again later', { detail: outcome.detail, attempt: n + 1 });
        const wait = RETRY_AFTER_MS[n];
        if (wait !== undefined) setTimeout(() => { void attempt(n + 1); }, wait).unref();
      }
      return outcome;
    });
  return attempt(0);
}
