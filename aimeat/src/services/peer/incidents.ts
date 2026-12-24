/**
 * @file src/services/peer/incidents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The federation events the operator learns about on the Security page, because nobody
 *   else will.
 *
 *   PROOF FAILED. A package grant, a seller or a repository link named a node, and the node's own card
 *   (/.well-known/aimeat) answered with another node id or another key. The request was refused and
 *   nothing was written. It is either a mistake (a copied key from the wrong node) or somebody trying a
 *   node id that is not theirs; both are the operator's to know.
 *
 *   ID HELD. A node presented itself under an id this node already holds as a peer under another key:
 *   an introduction answered 409, a key exchange answered KEY_ROTATION_DENIED, an open join was
 *   refused, a package grant met the held key. Before 2026-10-01 the real node simply got the refusal
 *   and nobody here saw it, so an id taken by someone else stayed taken. The incident names both keys
 *   and addresses and the call that frees the id.
 *
 *   KEY DISPUTE, KEY REPLACED. Two networks this node is in name one node id with two keys
 *   (federation/network/node-keys.ts): the second one was refused, or taken because the first vouches no
 *   more. The incident says which network said what and what settles it.
 *
 *   VERSION JUMP. The primary sent its node book or network policy with a version far above the one this
 *   node holds, and this node did not take it (federation/primary-doc.ts). A very high version would
 *   make every later one look older.
 *
 *   BOUNDED, FOR A WEEK AND NOT FOR GOOD. Most of these arrive on routes nobody signs in to, and a caller
 *   can make a new key for every request. One incident per node id, kind and presented key; at most
 *   PER_NODE per node id and TOTAL in all within WINDOW_DAYS. Past that bound one more incident for the
 *   id (or for the node, when TOTAL is met) says that there are more and about how many. A marker
 *   counts for WINDOW_DAYS from its event, so an id somebody used up is watched again after that
 *   time. The markers live in the federation-peer-origin system namespace
 *   (`incident.<nodeId>.<kind>.<key hash>`, the count in `incident.<nodeId>.more`), and freeing the node
 *   id (peer/origin.ts forgetPeer) removes them.
 * @structure PeerIncidentKind · PeerIncident · countMore() · reportPeerIncident()
 * @usage
 *   void reportPeerIncident(storage, config.nodeId, { kind: 'id-held', nodeId, presented: { key, url },
 *       held: { key: peer.publicKey, url: peer.url }, via: 'introduce', actor: node_id });
 * @version-history
 *   2026-12-23 — The bounds hold for seven days, not for good, and what is past them is counted on one
 *     incident per id; the version-jump kind (security review portion 46, F-4896695e35, F-1b589842f7).
 *   2026-12-23 — key-dispute and key-replaced: two networks name one node with two keys (security review
 *     portion 47).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-18 — The marker is claimed with createMemoryIfAbsent before the incident is recorded, the
 *     bounds are counted after the claim, and the incident id is written on the claim's version.
 *   v1.0.0 — 2026-10-01 — Initial (follow-up to the peer-registration incident, items 5 and 6).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { findSecurityIncident, recordSecurityIncident, type SecurityIncidentValue } from '../security-incident.js';
import { UNCHANGED, updateMemoryRecord, updateRecord } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { NS_PEER_ORIGIN } from './origin.js';
import { logger } from '../../utils/logger.js';

export type PeerIncidentKind = 'proof-failed' | 'id-held' | 'key-dispute' | 'key-replaced' | 'version-jump';

const CODES: Record<PeerIncidentKind, string> = {
    'proof-failed': 'PEER_PROOF_FAILED', 'id-held': 'PEER_ID_HELD', 'key-dispute': 'NODE_KEY_DISPUTE', 'key-replaced': 'NODE_KEY_REPLACED',
    'version-jump': 'PRIMARY_VERSION_JUMP',
};

export interface PeerIncident {
    kind: PeerIncidentKind;
    nodeId: string;
    /** What the request said: the key and address it named for the node id. */
    presented: { key: string; url?: string };
    /**
     * proof-failed: what the card at that address answered. id-held: the peer this node already has.
     * key-dispute, key-replaced: the key this node knew, and the network that vouched for it when known.
     */
    other: { nodeId?: string; key?: string; url?: string; network?: string };
    /** The code path: 'package-grant', 'package-seller', 'introduce', 'key-exchange', 'open-join', ... */
    via: string;
    /** Who asked: a local account, a seller node, or the node id an unauthenticated request named. */
    actor: string;
    /** version-jump: the versions, and what the operator can do. */
    note?: string;
}

const PER_NODE = 5;
const TOTAL = 200;
/** How long one event counts against the bounds. */
const WINDOW_DAYS = 7;
/** How long a marker is kept: an event that comes back meanwhile finds its incident still open. */
const KEEP_DAYS = 28;

/** The kind of the marker that counts the events past a bound. */
const MORE = 'more';

interface Marker { nodeId: string; kind: string; incident: string | null; at: string; count?: number }

const markerPrefix = (nodeId: string): string => `incident.${nodeId}.`;
/** The count of events past TOTAL, for the whole node. Not under `incident.`, so it is never counted itself. */
const TOTAL_MORE_KEY = 'incident-more.all';

const olderThan = (value: unknown, days: number): boolean => {
    const at = Date.parse((value as Partial<Marker> | undefined)?.at ?? '');
    return !Number.isFinite(at) || Date.now() - at > days * 86_400_000;
};
const inWindow = (value: unknown): boolean => !olderThan(value, WINDOW_DAYS);

/**
 * One more event past a bound: raise the count for its node id (`of`), or for the whole node when TOTAL
 * is met, and keep one incident that says about how many there were. The incident is made at the first
 * and written again each time the count doubles, so a burst writes it a handful of times. An operator who
 * resolved it sees it open again at the next doubling.
 */
async function countMore(storage: Storage, thisNodeId: string, of: PeerIncident | null, e: PeerIncident): Promise<void> {
    const key = of ? `${markerPrefix(of.nodeId)}${MORE}` : TOTAL_MORE_KEY;
    const fresh = (): Marker => ({ nodeId: of?.nodeId ?? '', kind: MORE, incident: null, at: new Date().toISOString(), count: 0 });
    const now = await updateRecord<Marker>(storage, NS_PEER_ORIGIN, key,
        v => (inWindow(v) ? v as Marker : fresh()), cur => ({ ...cur, count: (cur.count ?? 0) + 1 }), { tag: 'peer-incident' });
    const count = now.count ?? 1;
    if (!Number.isInteger(Math.log2(count))) return;
    const detail = `At least ${count} more ${count === 1 ? 'event' : 'events'} ${of ? `about ${of.nodeId}` : 'about nodes that claim an id'} since ${now.at}, `
        + `beyond the ${of ? PER_NODE - 1 : TOTAL} this page lists one by one in ${WINDOW_DAYS} days. The node's log has each of them. `
        + `The last one came through ${e.via}${of ? '' : ` and named ${e.nodeId}`}.`;
    if (count === 1) {
        const out = await recordSecurityIncident(storage, { nodeId: thisNodeId }, {
            type: 'federation_peer', code: 'PEER_EVENTS_MORE', actorGhii: e.actor, detail, source: e.via,
        });
        if (out.recorded) await updateRecord<Marker | null>(storage, NS_PEER_ORIGIN, key, v => (v as Marker | undefined) ?? null, cur => (cur ? { ...cur, incident: out.id } : UNCHANGED), { tag: 'peer-incident' });
        return;
    }
    const rec = now.incident ? await findSecurityIncident(storage, { nodeId: thisNodeId }, now.incident) : null;
    if (!rec) return;
    // On the version that was read: the operator may be deciding on this incident at the same moment.
    const written = await updateMemoryRecord(storage, rec.ownerGaii, rec.key,
        cur => (cur ? { value: { ...(cur.value as SecurityIncidentValue), resolvedAt: undefined, detail, status: 'open' } } : UNCHANGED));
    if (written) emitChange('security');
}

/** Record the event on the Security page, within the bounds above. Never throws. */
export async function reportPeerIncident(storage: Storage, thisNodeId: string, e: PeerIncident): Promise<void> {
    try {
        const keyHash = createHash('sha256').update(e.presented.key).digest('hex').slice(0, 16);
        const marker = `${markerPrefix(e.nodeId)}${e.kind}.${keyHash}`;
        const had = await storage.getMemory(NS_PEER_ORIGIN, marker);
        if (had) {
            if (inWindow(had.value)) return;
            // The same event again after the window: its incident still open says it already.
            const told = (had.value as Marker).incident;
            const incident = told ? await findSecurityIncident(storage, { nodeId: thisNodeId }, told) : null;
            if (incident && (incident.value as SecurityIncidentValue).status === 'open') {
                const at = new Date().toISOString();
                await storage.setMemoryIfVersion({ ...had, value: { ...(had.value as Marker), at }, version: had.version + 1, updatedAt: at }, had.version);
                return;
            }
            await storage.deleteMemory(NS_PEER_ORIGIN, marker);
        }
        // The marker is claimed BEFORE the incident is recorded (createMemoryIfAbsent), and the bounds
        // are counted after the claim, own marker included: of two identical events one claim lands,
        // and a marker that finds itself past a bound is removed again, so the bound holds on what
        // is stored.
        const now = new Date().toISOString();
        const claimed = {
            key: marker, ownerGaii: NS_PEER_ORIGIN, value: { nodeId: e.nodeId, kind: e.kind, incident: null as string | null, at: now },
            visibility: 'private' as const, tags: ['peer-incident'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
        };
        if (!await storage.createMemoryIfAbsent(claimed)) return;
        const unclaim = () => storage.deleteMemory(NS_PEER_ORIGIN, marker);
        const stored = await storage.listMemory(NS_PEER_ORIGIN, { prefix: 'incident.' });
        for (const r of stored) if (olderThan(r.value, KEEP_DAYS)) await storage.deleteMemory(NS_PEER_ORIGIN, r.key);
        const all = stored.filter(r => inWindow(r.value));
        // By the recorded node id, not the key prefix: a node id may contain dots, so one id's prefix can begin another's.
        // One place of PER_NODE is kept for the incident that counts the rest.
        const forNode = all.filter(r => (r.value as Marker).nodeId === e.nodeId && (r.value as Marker).kind !== MORE).length;
        if (forNode > PER_NODE - 1 || all.length > TOTAL) {
            await unclaim();
            logger.warn('Federation peer event counted, not recorded one by one: the Security page already holds as many as it takes', { ...e });
            await countMore(storage, thisNodeId, forNode > PER_NODE - 1 ? e : null, e);
            return;
        }
        const release = `DELETE /v1/federation/peers/${e.nodeId}?emergency=true (aimeat_admin_federation_peer_remove)`;
        const known = `${e.other.key}${e.other.network ? `, which the network ${e.other.network} names` : ''}`;
        const detail = e.kind === 'key-dispute'
            ? `The ${e.via} named ${e.nodeId} with key ${e.presented.key}, and this node knows it by key ${known}. `
              + 'Messages and work under the other key were refused. One of the two does not speak for the real node: ask its operator which key is right, '
              + 'and leave the network that names the wrong one (aimeat_federation_network, action "leave"), or remove the direct link when that is the old one.'
            : e.kind === 'key-replaced'
            ? `This node knew ${e.nodeId} by key ${known}, and nobody it asked vouches for that key any more. The ${e.via} names it with key ${e.presented.key}, `
              + 'which this node uses from now on. That is right when the node was rebuilt or changed its network; when its operator says it did neither, leave that network.'
            : e.kind === 'proof-failed'
            ? `A ${e.via} named ${e.nodeId} at ${e.presented.url ?? '?'} with key ${e.presented.key}, and the card there answered `
              + `${e.other.nodeId === e.nodeId ? `with key ${e.other.key}` : `as node ${e.other.nodeId}`}. Nothing was written. `
              + `Asked by ${e.actor}. A copied key from another node, or a node id that is not the asker's.`
            : e.kind === 'version-jump'
            ? `The primary ${e.nodeId} sent a ${e.via} this node did not take. ${e.note ?? ''}`.trimEnd()
            : `A node presented itself as ${e.nodeId} (key ${e.presented.key}${e.presented.url ? `, address ${e.presented.url}` : ''}) `
              + `through ${e.via}, and this node already holds ${e.nodeId} under key ${e.other.key}${e.other.url ? ` at ${e.other.url}` : ''}. `
              + `The request was refused. If the held peer is not the real node, free the id: ${release}.`;
        const out = await recordSecurityIncident(storage, { nodeId: thisNodeId }, {
            type: 'federation_peer', code: CODES[e.kind],
            actorGhii: e.actor, detail, source: e.via,
        });
        if (!out.recorded) { await unclaim(); return; }
        // On the claim's own version: a marker removed meanwhile (forgetPeer) is not written back.
        const recorded = { ...claimed, value: { ...claimed.value, incident: out.id }, updatedAt: new Date().toISOString() };
        await storage.setMemoryIfVersion(recorded, claimed.version);
    } catch (err) {
        logger.warn('reportPeerIncident: the Security page entry is best-effort', { error: String(err), nodeId: e.nodeId, kind: e.kind });
    }
}
