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
 *   Every read goes through safeFetch (the url is the caller's word) and holds its cap while the
 *   body arrives, the rules package-pull.ts follows for the same read.
 * @structure NodeCardRead · readNodeCard(url, timeoutMs)
 * @usage
 *   const card = await readNodeCard(url, config.federationTimeoutMs);
 *   if (card.ok && card.nodeId === nodeId && card.publicKey === key) ...
 * @version-history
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

/** The most a node card may be: a few hundred bytes of identity and key in the standard envelope. */
const MAX_NODE_CARD_BYTES = 64 * 1024;

export type NodeCardRead =
    | { ok: true; nodeId: string; publicKey: string; pqPublicKey?: string | null; encryption?: unknown;
        /** Whether people with an account there may join a home computer; null when the card does not say (an older version). */
        homeComputers: boolean | null }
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
    let body: { data?: { node_id?: unknown; public_key?: unknown; public_keys?: unknown; encryption?: unknown; home_computers?: unknown } } | null;
    try { body = JSON.parse(raw.toString('utf8')); } catch (err) {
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
        homeComputers: typeof body?.data?.home_computers === 'boolean' ? body.data.home_computers : null };
}
