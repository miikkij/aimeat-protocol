/**
 * @file src/services/node/card.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Read another node's card (GET /.well-known/aimeat): the node id and the public key it
 *   publishes about itself.
 *
 *   WHAT A CARD PROVES, AND WHAT IT DOES NOT. A card read from a url proves that the server at that
 *   url says it is node X with key K, now. It does not prove that the url is node X's: node ids have
 *   no authority outside each node's own peer table, so whoever names the url can serve any card
 *   there, the real node's key included. A caller uses it to refuse what cannot be true (a key the
 *   url does not publish, a url that is another node), never as proof of whose name the id is.
 *
 *   Every read of an address somebody names goes through safeFetch and holds its cap while the body
 *   arrives, the rules package-pull.ts follows for the same read. The card of a peer already linked is
 *   read as every other request to that peer (readLinkedPeerCard).
 * @structure NodeCardRead · readNodeCard(url, timeoutMs) · readLinkedPeerCard(url, timeoutMs)
 * @usage
 *   const card = await readNodeCard(url, config.federationTimeoutMs);
 *   if (card.ok && card.nodeId === nodeId && card.publicKey === key) ...
 * @version-history
 *   2027-01-02 — protocolVersion: the Core edition the card states, and readLinkedPeerCard
 *     for a peer on a private network (services/federation/peer-version.ts, FED-12).
 *   2026-12-24 — homeComputers: whether the node takes home computers (services/home-link/).
 *   2026-12-24 — The card of a home computer is read through its connection (safeFetch `toPeer`).
 *   v1.2.0 — 2026-12-15 — Also answers the card's encryption bundle, unchecked, for a sender of a relayed
 *     message (federation phase 5.1).
 *   v1.1.0 — 2026-12-13 — Also answers the node's ML-DSA-65 key when the card lists one, so a network
 *     member checks the hub's post-quantum signature (services/federation/network/member.ts).
 *   v1.0.0 — 2026-10-01 — Initial, for proving a packages-only peer before it is registered (the
 *     peer-registration incident, finding F of https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e).
 */
import { safeFetch, stripTrailingSlashes, validateOutboundUrl } from '../../utils/url-validator.js';
import { readBodyCapped } from '../../utils/read-capped.js';
import { peerFetch } from '../../utils/peer-fetch.js';

/** The most a node card may be: a few hundred bytes of identity and key in the standard envelope. */
const MAX_NODE_CARD_BYTES = 64 * 1024;

export type NodeCardRead =
    | { ok: true; nodeId: string; publicKey: string; pqPublicKey?: string | null; encryption?: unknown;
        /** Whether people with an account there may join a home computer; null when the card does not say (an older version). */
        homeComputers: boolean | null;
        /** The AIMEAT Core edition the card states (`protocol_version`, DISC-01), unchecked; null when it states none. */
        protocolVersion?: string | null }
    /** The url is not one this node may reach (a private address on a public node, a bad scheme). */
    | { ok: false; reason: 'blocked'; detail: string }
    /** Nothing usable answered: down, a timeout, an error status, or a body that is not a card. */
    | { ok: false; reason: 'unreachable'; detail: string };

/** The card the server at `url` publishes. Never throws. */
export async function readNodeCard(url: string, timeoutMs: number): Promise<NodeCardRead> {
    const base = stripTrailingSlashes(url);
    const check = await validateOutboundUrl(base);
    if (!check.valid) return { ok: false, reason: 'blocked', detail: check.reason ?? 'The address is not allowed.' };
    let res: Response;
    try {
        res = await safeFetch(`${base}/.well-known/aimeat`, { signal: AbortSignal.timeout(timeoutMs), toPeer: true });
    } catch (err) {
        return { ok: false, reason: 'unreachable', detail: String(err).slice(0, 200) };
    }
    if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);   // eslint-disable-line aimeat/no-silent-catch -- the status is the answer; the body is only released
        return { ok: false, reason: 'unreachable', detail: `HTTP ${res.status}` };
    }
    const raw = await readBodyCapped(res, MAX_NODE_CARD_BYTES);
    if (!raw) return { ok: false, reason: 'unreachable', detail: 'The card is larger than a card can be.' };
    return cardFrom(raw.toString('utf8'));
}

/**
 * The card of a peer this node is linked to, at the address of its own row: read as every request to a
 * peer is (utils/peer-fetch.ts), so a peer the operator placed on a private network is read too. Never
 * for an address another party names; that is readNodeCard. Never throws.
 */
export async function readLinkedPeerCard(url: string, timeoutMs: number): Promise<NodeCardRead> {
    const out = await peerFetch(`${stripTrailingSlashes(url)}/.well-known/aimeat`, {}, { timeoutMs, maxBytes: MAX_NODE_CARD_BYTES });
    if (!out.ok) return { ok: false, reason: 'unreachable', detail: out.message };
    if (out.status < 200 || out.status > 299) return { ok: false, reason: 'unreachable', detail: `HTTP ${out.status}` };
    return cardFrom(out.text);
}

/** What the text of a card says. */
function cardFrom(text: string): NodeCardRead {
    let body: { data?: { node_id?: unknown; public_key?: unknown; public_keys?: unknown; encryption?: unknown; home_computers?: unknown; protocol_version?: unknown } } | null;
    try { body = JSON.parse(text); } catch (err) {
        return { ok: false, reason: 'unreachable', detail: `The card is not JSON: ${String(err).slice(0, 120)}` };
    }
    const nodeId = body?.data?.node_id;
    const publicKey = body?.data?.public_key;
    if (typeof nodeId !== 'string' || !nodeId || typeof publicKey !== 'string' || !publicKey) {
        return { ok: false, reason: 'unreachable', detail: 'The answer has no node id and key.' };
    }
    // The node's ML-DSA-65 key, when its card lists one (routes/wellknown.ts public_keys).
    const keys = Array.isArray(body?.data?.public_keys) ? body!.data!.public_keys as Array<{ alg?: unknown; public_key?: unknown }> : [];
    const pq = keys.find(k => k?.alg === 'ML-DSA-65' && typeof k.public_key === 'string' && k.public_key);
    // The node's encryption bundle as the card carries it, unchecked: the reader verifies it against
    // the node key it trusts for that node (auth/node-enc-key.ts verifyEncryptionBundle).
    return { ok: true, nodeId, publicKey, pqPublicKey: (pq?.public_key as string | undefined) ?? null, encryption: body?.data?.encryption ?? null,
        homeComputers: typeof body?.data?.home_computers === 'boolean' ? body.data.home_computers : null,
        protocolVersion: typeof body?.data?.protocol_version === 'string' ? body.data.protocol_version : null };
}
