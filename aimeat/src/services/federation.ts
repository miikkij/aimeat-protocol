/**
 * @file src/services/federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation service — resolves which peer node hosts a GAII (with a 5-minute cache),
 *   runs the background heartbeat, and tracks per-peer health/availability across federated nodes.
 *
 * @structure
 *   - PeerInfo: shape of a known peer (keys, trust tier, availability, heartbeat stats, versions)
 *   - resolveGaii: cache → local storage → peer lookup to find a GAII's hosting node
 *   - gaiiCache/peerFailures: in-memory resolution cache and consecutive-failure counters
 *
 * @version-history
 *   2026-12-24 — A home computer is asked only for an agent whose GAII names it (resolveGaii step 4).
 *   2026-12-23 — The end of a de-peering grace ends everything the node holds of the peer and survives a
 *     restart (federation/peer-end.ts); each cycle first drops the directory entries of peers that are
 *     removed, parked, down, private or not sharing (F-cd8a81649a, F-a0b1eae3d8, F-01a432447d).
 *   2026-12-23 — saveHeartbeat: a heartbeat writes its own fields to a row that is still there and not
 *     parked; it wrote the whole row, and inserted a removed one (security review portion 46, F-e5a98c4c2a).
 *   2026-12-23 — A peer's service summary is read through readServiceSummary before the network
 *     directory keeps it (security review portion 48).
 *   2026-12-23 — runHeartbeatCycle asks a peer that is offline or unreachable every fifteen minutes. It
 *     asked only active and degraded ones, so two nodes that had marked each other offline during a
 *     break never asked again, and the link stayed cut until an operator acted. An answer that arrives
 *     after the peer was removed, parked or replaced is dropped (stillAsked): it wrote the old row back.
 *   2026-12-16 — runHeartbeatCycle counts a ping answer that names another node as a failed heartbeat:
 *     a peer whose address came to serve a rebuilt node had stayed `active` with a fresh last_seen.
 *   2026-10-29 — Re-exports peerRegistry (peer-registry.ts), the peer map that knows its node's own id
 *     (secaudit2026oct26 round 8c, federation-07).
 *   2026-10-24 — isPersonalNodeAgentOf; resolveGaii routes to a personal node only an entry that is
 *     the anchoring owner's own agent on that node (secaudit2026oct22,
 *     personal-anchor-agent-gaiis-claim-foreign-gaii).
 *   2026-10-19 — The service summary window's comment names 4.2.0, the release it now ends in.
 *   2026-10-16 — fetchServiceSummary: a peer of unknown version that refuses the unsigned service summary
 *     request with 401 is asked once more with the signed one, and from then on (until restart) gets the
 *     signed form, so two nodes on the new code lose no heartbeat round (decision 2026-10-16).
 *   2026-10-16 — serviceSummaryRequestHeaders: through node 4.0.4 the service summary request goes in the
 *     older unsigned form (x-source-node alone) to a peer on 4.0.2 or older, or of unknown version, with a
 *     log line for the unknown one; signed to a newer peer, and to every peer from 4.0.5 (decision 2026-10-16).
 *   2026-10-16 — The heartbeat cycle is the exported runHeartbeatCycle, which startHeartbeatJob schedules.
 *     It was a closure only the five-minute timer could reach, so no test ever ran it against a real
 *     peer or a dead one, nor the grace purge it carries (QA audit F18-03). Behaviour unchanged.
 *   2026-10-16 — The service summary fetch is signed as this node for the peer (signedGetHeaders; QA
 *     audit S6-09).
 *   2026-12-03 — PeerInfo.pqPublicKey and pqPinnedAt: the peer's pinned ML-DSA-65 key (auth/pq-request.ts).
 *   v1.8.1 — 2026-10-10 — PeerInfo.deliveryProofAt: the delivery-proof pin (secaudit 2026-10-10 I21).
 *   v1.8.0 — 2026-10-06 — The heartbeat ping names the peer it is for (audienceProof; secaudit 2026-10 follow-up, A7).
 *   v1.7.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.6.0 — 2026-10-05 — peerCarriesAgents: agent resolution asks, and names a GAII to, only peers
 *     with routing or messaging on, never a packages-only peer (secaudit 2026-10, PKG-8).
 *   v1.5.0 — 2026-10-01 — A peer purged at the end of its de-peering grace takes its recorded origin
 *     and any pending registration with it (peer-origin.ts forgetPeer), so the name is free.
 *   v1.4.0 — 2026-09-26 — resolveGaii answers local for a person of this node (a GHII with a record
 *     here), the identity an action published in person is stored under.
 *   v1.3.0 — 2026-09-25 — PeerInfo carries the peer's own relay-claim setting and its last claimed and
 *     unclaimed relay times.
 *   v1.2.0 — 2026-09-03 — `allowRouting` on PeerInfo says which way it points (see federation-tiers).
 *   v1.1.0 — 2026-08-10 — Security audit H-13/H-14: LIVENESS_RECOVERABLE and OPERATOR_PARKED, the peer
 *     statuses a liveness signal may lift and the ones only an operator may leave.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

/**
 * Federation service — background heartbeat, GAII resolution cache,
 * and peer health monitoring.
 */

import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { sign } from '../auth/keypair.js';
import { audienceProof, signedGetHeaders, SERVICE_SUMMARY_PURPOSE } from './signed-node-request.js';
import { computeCatalogueHash } from '../utils/catalogue-hash.js';
import { recordHeartbeatOutcome } from './federation/availability.js';
import { getSoftwareVersion } from '../utils/version.js';
import { serviceSummaryForm, UNSIGNED_SERVICE_SUMMARY_REMOVED_IN } from '../config/federation.js';
import { readServiceSummary, type ServiceSummary } from '../utils/service-summary.js';
import { logger } from '../utils/logger.js';
import { endFinishedPeerings } from './federation/peer-end.js';
import { isHomePeer } from './federation/tiers.js';
import { homeConnected, homeIdOf } from '../utils/home-route.js';
import { peerFetch, type PeerAnswer } from '../utils/peer-fetch.js';
import { LIVENESS_RECOVERABLE } from './peer/registry.js';
// The node's live peer map, made knowing the node's own id (peer-registry.ts).
export { peerRegistry, LIVENESS_RECOVERABLE } from './peer/registry.js';

/** Cache of resolved GAIIs to their hosting node URL. TTL: 5 minutes. Expiry used to be
 * checked only on read, so every GAII ever resolved kept a permanent entry (memory audit
 * 2026-08-17); pruneGaiiCache runs on write and a hard cap backstops a resolve storm. */
const gaiiCache = new Map<string, { nodeId: string; nodeUrl: string; expiresAt: number }>();
const CACHE_TTL_MS = 5 * 60_000;
const GAII_CACHE_MAX = 5000;

function pruneGaiiCache(): void {
  const now = Date.now();
  for (const [k, v] of gaiiCache) {
    if (v.expiresAt <= now) gaiiCache.delete(k);
  }
  while (gaiiCache.size >= GAII_CACHE_MAX) {
    gaiiCache.delete(gaiiCache.keys().next().value as string);
  }
}

/** Consecutive failure counter per peer (for health tracking). */
const peerFailures = new Map<string, number>();

/** When each peer that is down was last asked, by node and peer. Read and written by the heartbeat. */
// process-local: a second process asks such a peer on its own schedule, which costs one more ping.
const downAskedAt = new Map<string, number>();

/** How often a peer that is down is asked whether it is up again, and how many of them one cycle asks. */
const DOWN_ASK_INTERVAL_MS = 15 * 60_000;
const DOWN_ASKS_PER_CYCLE = 10;

/** Peer statuses that only an operator action may leave. A key exchange, a heartbeat or any other
 * peer-driven request must not lift a peer out of these. Audit H-13.
 */
export const OPERATOR_PARKED = new Set(['depeering', 'suspended']);

export interface PeerInfo {
    nodeId: string;
    url: string;
    publicKey: string;
    status: string;
    addedAt: string;
    lastSeen: string;
    shareCatalogue: boolean;
    replicateMemory: boolean;
    /** THE ONE FLAG THAT POINTS OUTWARD. Its neighbours all ask "may this peer do X here"; this one
     *  says this node may forward traffic TO this peer, as a destination or as a relay hop. It does
     *  not stop the peer from sending here, which that peer decides on its own side. */
    allowRouting: boolean;
    /** May this peer deliver direct messages, read receipts and attachment grants here? */
    allowMessaging: boolean;
    /** May this peer's operator announce to EVERY human on this node at once? */
    allowBroadcast: boolean;
    /** May this peer move morsels onto this node's ledger? */
    allowSettlement: boolean;
    peerMode: 'federation' | 'private';
    allowFederatedAuth: boolean;
    federationAuthScopes: string[];
    /** Trust tier (see services/federation/tiers.ts). Absent → 'member'. `contact` is the floor:
     *  messages and nothing else. */
    tier?: 'genesis' | 'member' | 'visiting' | 'home' | 'contact';
    /** Does this node's `support@operators` resolve to THIS peer? Deliberately NOT a TierFlag: it is
     *  a per-link routing decision rather than a capability, so a tier change never flips it. */
    supportUpstream?: boolean;
    /** Availability label derived from heartbeat uptime (Phase B): 'temporary' | 'permanent' | 'unknown'. */
    availability?: 'temporary' | 'permanent' | 'unknown';
    /** Optional expiry for time-limited visiting peers (populated/enforced in Phase B). */
    expiresAt?: string | null;
    /** Lifetime successful / attempted heartbeats + windowed availability (Phase B). */
    heartbeatOk?: number;
    heartbeatTotal?: number;
    availabilityWindow?: string | null;
    availabilityPct?: number | null;
    /** Peer's AIMEAT software version (from heartbeat) — federation version visibility. */
    softwareVersion?: string | null;
    /** Hash of the peer's node-card, for change-detection when assembling the federation book. */
    nodeCardHash?: string | null;
    /** When this peer first presented a valid signed relay claim. Written from a verified claim,
     *  so a peer cannot set it; it is what stops an updated peer going back to unclaimed relays.
     *  See src/middleware/relay-gate.ts. */
    relayClaimAt?: string | null;
    /** This peer's own answer to `federation.relay_claim`; null follows the node's. Read by the
     *  relay gate for an unclaimed relay naming this peer (services/relay-claim-policy.ts). */
    relayClaim?: 'optional' | 'required' | null;
    /** When a relayed request from this peer last arrived with a verified claim, and when one last
     *  arrived without a claim naming it. Each written at most every ten minutes. */
    lastClaimedRelayAt?: string | null;
    lastUnclaimedRelayAt?: string | null;
    /** When this peer first sent a delivery proof this node verified; from then on a replicate,
     *  catalogue sync or read receipt without one is refused. Undefined until read from storage
     *  (services/signed-node-request.ts peerDeliveryPin), null when it never sent one. */
    deliveryProofAt?: string | null;
    /** The peer's pinned ML-DSA-65 key and when it was pinned (auth/pq-request.ts): once set, a
     *  request from it without a valid post-quantum signature is refused. */
    pqPublicKey?: string | null;
    pqPinnedAt?: string | null;
    /** When the grace of a peer the operator is removing ends (status `depeering`), else null. */
    depeerGraceEnd?: string | null;
    /** When this node first reached the peer at a public address; from then on a private address
     *  behind the same name is refused (utils/peer-fetch.ts). A new `url` clears it. */
    reachedPublicAt?: string | null;
}

/** What a heartbeat, sent or received, writes to the peer row: never the operator's decisions. */
const HEARTBEAT_FIELDS = ['status', 'lastSeen', 'heartbeatOk', 'heartbeatTotal', 'availability', 'availabilityWindow', 'availabilityPct', 'softwareVersion'] as const;

/**
 * Save what a heartbeat said about `peer`, and nothing else: a row that is gone, that is parked or
 * that holds another key now is left as it is. The heartbeat waits for the peer, and an operator acts
 * meanwhile, in this process or in another one (security review portion 46, F-e5a98c4c2a).
 */
export async function saveHeartbeat(storage: Pick<Storage, 'saveFederationPeer'>, peer: PeerInfo): Promise<void> {
    if (LIVENESS_RECOVERABLE.has(peer.status)) {
        await storage.saveFederationPeer(peer, { fields: HEARTBEAT_FIELDS, whileStatus: [...LIVENESS_RECOVERABLE] });
        return;
    }
    // A peer the operator parked says it is up: when it was last seen is noted, its status is not touched.
    await storage.saveFederationPeer(peer, { fields: ['lastSeen', 'softwareVersion'] });
}

/**
 * Whether an active peer can be where an agent lives: one with routing or messaging on. A
 * packages-only peer (a `contact` tier with both off, package-peer-register.ts) is a source of
 * packages and nothing else, and any package author could add one at an address they control, so
 * agent resolution and an agent's port redirect never go to it (secaudit 2026-10, PKG-8).
 */
export function peerCarriesAgents(peer: Pick<PeerInfo, 'status' | 'allowRouting' | 'allowMessaging'>): boolean {
    return peer.status === 'active' && (peer.allowRouting !== false || peer.allowMessaging !== false);
}

/** `agent#owner` or `agent#owner@node`, each part free of `#`, `@` and white space. */
const PERSONAL_AGENT_RE = /^([^#@\s]+)#([^#@\s]+)(?:@([^#@\s]+))?$/;

/**
 * Whether `gaii` may be listed as an agent of the personal node `nodeId` anchored by `ownerName`:
 * its owner part is that owner, and its node part, when it has one, is that personal node. The
 * profile page asks for `name#owner`; the setup guide uses `name#owner@personal-node`. A GEAI is
 * never a personal node's agent.
 */
export function isPersonalNodeAgentOf(gaii: string, ownerName: string, nodeId: string): boolean {
    if (gaii.startsWith('eco:')) return false;
    const m = PERSONAL_AGENT_RE.exec(gaii);
    if (!m) return false;
    return m[2] === ownerName && (m[3] === undefined || m[3] === nodeId);
}

/**
 * Resolve which node hosts a GAII. Checks local cache first, then local storage,
 * then falls back to asking peers.
 */
export async function resolveGaii(
    gaii: string,
    config: AimeatConfig,
    storage: Storage,
    peers: Map<string, PeerInfo>,
): Promise<{ nodeId: string; nodeUrl: string; local: boolean } | null> {
    // 1. Cache check
    const cached = gaiiCache.get(gaii);
    if (cached && Date.now() < cached.expiresAt) {
        return { nodeId: cached.nodeId, nodeUrl: cached.nodeUrl, local: cached.nodeId === config.nodeId };
    }

    // 2. Local check: an agent of this node, or a person of this node. A person publishes an action
    // under their GHII (routes/actions.ts), so `alice@this-node` is a provider here like an agent is,
    // and is not asked of any peer.
    const localAgent = await storage.getAgent(gaii);
    if (localAgent) {
        return { nodeId: config.nodeId, nodeUrl: config.baseUrl, local: true };
    }
    if (!gaii.includes('#') && gaii.endsWith(`@${config.nodeId}`) && await storage.getGHII(gaii)) {
        return { nodeId: config.nodeId, nodeUrl: config.baseUrl, local: true };
    }

    // 2b. Check personal nodes anchored to this operator. A listed entry counts only when it is the
    // anchoring owner's own agent on that node: an anchor stored before POST /v1/personal/anchor
    // checked the list can name another owner's identity, and work for it must not be queued there.
    const personalNodes = await storage.listPersonalNodes();
    for (const pn of personalNodes) {
        if (pn.agentGaiis.includes(gaii) && isPersonalNodeAgentOf(gaii, pn.ownerName, pn.nodeId)) {
            pruneGaiiCache();
            gaiiCache.set(gaii, { nodeId: pn.nodeId, nodeUrl: config.baseUrl, expiresAt: Date.now() + CACHE_TTL_MS });
            return { nodeId: pn.nodeId, nodeUrl: config.baseUrl, local: false };
        }
    }

    // 3. Parse node hint from GAII (agent#owner@node)
    const atIdx = gaii.lastIndexOf('@');
    if (atIdx !== -1) {
        const nodeHint = gaii.substring(atIdx + 1);
        const peer = [...peers.values()].find(p => p.nodeId === nodeHint && peerCarriesAgents(p));
        if (peer) {
            gaiiCache.set(gaii, { nodeId: nodeHint, nodeUrl: peer.url, expiresAt: Date.now() + CACHE_TTL_MS });
            return { nodeId: nodeHint, nodeUrl: peer.url, local: false };
        }
    }

    // 4. Broadcast resolve to peers
    // Peers that can hold an agent: a packages-only peer is told nobody's GAII (PKG-8).
    // A home computer is one person's: it is asked when the GAII names it (step 3), never in the round.
    const activePeers = [...peers.values()].filter(p => peerCarriesAgents(p) && !isHomePeer(p));
    for (const peer of activePeers) {
        try {
            const resp = await peerFetch(`${peer.url}/v1/agents/${encodeURIComponent(gaii)}`, {}, { timeoutMs: 5_000 });
            if (resp.ok && resp.status >= 200 && resp.status < 300) {
                gaiiCache.set(gaii, { nodeId: peer.nodeId, nodeUrl: peer.url, expiresAt: Date.now() + CACHE_TTL_MS });
                return { nodeId: peer.nodeId, nodeUrl: peer.url, local: false };
            }
        } catch (err) {
            // Continue to next peer
          logger.warn('resolveGaii: continuing after a suppressed failure', { error: String(err) });
        }
    }

    return null;
}

/** Cached catalogue hash per peer for change detection. */
const peerCatalogueHashes = new Map<string, string>();

/** Start time for uptime reporting. */
const startedAt = Date.now();

/**
 * Callback invoked when a peer recovers from unreachable/offline → active.
 * Set by sync infrastructure (Phase B) when ready.
 */
let onPeerRecovery: ((peerId: string) => void) | null = null;

/** Register a callback for peer recovery events (used by catalogue sync). */
export function setOnPeerRecovery(cb: (peerId: string) => void): void {
    onPeerRecovery = cb;
}

/** A peer that was down is up again, seen by another way than a heartbeat (a home computer connected). */
export function notePeerRecovered(peerId: string): void {
    onPeerRecovery?.(peerId);
}

/**
 * Compute a per-peer stagger offset within the heartbeat interval.
 * Uses SHA-256(localNodeId + peerNodeId) mod interval to distribute heartbeats.
 */
function peerStaggerMs(localNodeId: string, peerNodeId: string, intervalMs: number): number {
    const hash = createHash('sha256').update(localNodeId + peerNodeId).digest();
    const offset = hash.readUInt32BE(0) % intervalMs;
    return offset;
}

/**
 * Start background heartbeat job. Pings all active peers with signed heartbeats
 * containing catalogue hash and stats. Uses jittered scheduling (±25%) and
 * per-peer stagger to prevent thundering herd.
 */
/** Cached service summary hashes per peer for change detection. */
const peerSummaryHashes = new Map<string, string>();

/** The heartbeat interval; each peer is pinged in its own staggered slot within it. */
const HEARTBEAT_BASE_INTERVAL_MS = 5 * 60_000;

/**
 * The headers of the service summary request to `peer`. Signed as this node for that peer
 * (signedGetHeaders) unless serviceSummaryForm says the peer gets the older form, `x-source-node`
 * alone: before UNSIGNED_SERVICE_SUMMARY_REMOVED_IN (4.2.0) a peer on 4.0.2 or older, or one whose
 * version this node has not heard in a signed heartbeat, gets that form; from it no peer does
 * (decisions 2026-10-16 and 2026-10-19). `signed` asks for the signed form whatever the window says (the retry
 * and a peer known to take it). Throws when the signed form is due and this node has no key.
 */
export async function serviceSummaryRequestHeaders(
    config: AimeatConfig, peer: Pick<PeerInfo, 'nodeId' | 'softwareVersion'>, nodeKey: { privateKey: string } | null,
    signed = false,
): Promise<Record<string, string>> {
    const chosen = serviceSummaryForm(peer.softwareVersion);
    if (!signed && chosen.form === 'unsigned') {
        if (chosen.reason === 'peer-unknown') {
            logger.info('Service summary request sent unsigned: the peer\'s software version is not known yet', {
                peer: peer.nodeId, signed_only_from: UNSIGNED_SERVICE_SUMMARY_REMOVED_IN,
            });
        }
        return { 'Accept': 'application/json', 'x-source-node': config.nodeId };
    }
    if (!nodeKey) throw new Error('This node has no signing key');
    return {
        'Accept': 'application/json',
        ...await signedGetHeaders(nodeKey.privateKey, config.nodeId, peer.nodeId, { purpose: SERVICE_SUMMARY_PURPOSE }),
    };
}

/** Peers of unknown version that refused the unsigned service summary request and took the signed one, since this process started. */
const signedSummaryPeers = new Set<string>();

/**
 * GET the peer's service summary in the form the window gives it (serviceSummaryRequestHeaders).
 * A peer of unknown version that answers the unsigned request with 401 runs the signed-only receiver
 * (4.0.3 or newer), so it is asked once more with the signed request, and a 2xx to that puts it in
 * signedSummaryPeers: it gets the signed form from then on. Without the retry, two nodes on the new
 * code that had not yet heard each other's heartbeat lost one round of the directory (decision 2026-10-16).
 */
export async function fetchServiceSummary(
    config: AimeatConfig, peer: Pick<PeerInfo, 'nodeId' | 'softwareVersion' | 'url'>, nodeKey: { privateKey: string } | null, timeoutMs: number,
): Promise<PeerAnswer> {
    const url = `${peer.url}/v1/federation/service-summary`;
    const known = signedSummaryPeers.has(peer.nodeId);
    const first = await peerFetch(url, { headers: await serviceSummaryRequestHeaders(config, peer, nodeKey, known) }, { timeoutMs });
    const sentUnsigned = !known && serviceSummaryForm(peer.softwareVersion).reason === 'peer-unknown';
    if (!(sentUnsigned && first.ok && first.status === 401)) return first;
    const retry = await peerFetch(url, { headers: await serviceSummaryRequestHeaders(config, peer, nodeKey, true) }, { timeoutMs });
    if (retry.ok && retry.status >= 200 && retry.status < 300) {
        signedSummaryPeers.add(peer.nodeId);
        logger.info('Service summary: the peer refused the unsigned request and took the signed one; it gets the signed form from now on', { peer: peer.nodeId });
    }
    return retry;
}

/**
 * One heartbeat cycle: purge the de-peered peers whose grace has ended, then ping every active or
 * degraded peer that is due, and after them the peers that are down and have waited fifteen minutes,
 * with a signed heartbeat that names the peer (audienceProof), and record the outcome: active and last-seen on a 2xx that names no node or the peer itself (an answer naming
 * another node is a failure, and the service summary is not read from it), degraded after 3 failures in a row and offline after 10.
 *
 * Exported so a test can run a cycle against a real peer and a dead one (QA audit F18-03); the node
 * runs it from startHeartbeatJob. `opts.everyPeer` ignores the per-peer stagger, which otherwise
 * lets each peer through only in its own slot of the five-minute interval.
 */
export async function runHeartbeatCycle(
    config: AimeatConfig,
    storage: Storage,
    peers: Map<string, PeerInfo>,
    networkDirectory?: Map<string, ServiceSummary>,
    opts: { everyPeer?: boolean } = {},
): Promise<void> {
    const BASE_INTERVAL_MS = HEARTBEAT_BASE_INTERVAL_MS;
    const TIMEOUT_MS = config.federationTimeoutMs;
        // ── De-peering grace period enforcement ──
        // Open work, copies, held morsels, and the row last (services/federation/peer-end.ts).
        await endFinishedPeerings({ config, storage, peers });

        // ── What the network directory still holds of a peer that is not in it ──
        // Removed, parked, down, private or no longer sharing: its entry goes with this cycle. An entry
        // was deleted only in the two branches that count failures and end a grace, so a peer removed
        // at once, or parked, stayed in the directory until a restart (F-01a432447d).
        for (const key of new Set([...(networkDirectory?.keys() ?? []), ...peerSummaryHashes.keys()])) {
            const p = peers.get(key);
            if (p && (p.status === 'active' || p.status === 'degraded') && p.shareCatalogue && p.peerMode !== 'private') continue;
            networkDirectory?.delete(key);
            peerSummaryHashes.delete(key);
        }

        // ── Heartbeat active/degraded peers ──
        const activePeers = [...peers.entries()].filter(([, p]) => (p.status === 'active' || p.status === 'degraded')
            // A home computer is asked only by the process that holds its connection; its status is the connection's.
            && (!isHomePeer(p) || homeConnected(homeIdOf(p.url) ?? '')));

        // ── Peers that are down: asked last, less often, and a bounded number of them, because each
        // one that is gone for good costs this cycle a full time limit. The longest unasked goes first.
        const downKey = (key: string): string => `${config.nodeId} ${key}`;
        const askedAt = (key: string): number => downAskedAt.get(downKey(key)) ?? 0;
        const downPeers = [...peers.entries()]
            .filter(([key, p]) => !isHomePeer(p) && (p.status === 'offline' || p.status === 'unreachable')
                && (opts.everyPeer || Date.now() - askedAt(key) >= DOWN_ASK_INTERVAL_MS))
            .sort(([a], [b]) => askedAt(a) - askedAt(b))
            .slice(0, opts.everyPeer ? undefined : DOWN_ASKS_PER_CYCLE);
        for (const [key] of downPeers) downAskedAt.set(downKey(key), Date.now());
        if (activePeers.length === 0 && downPeers.length === 0) return;

        /** Whether the answer still concerns this row. The peer may have been removed, parked or replaced
         *  while it was asked, and a heartbeat brings none of those back (OPERATOR_PARKED, audit H-13). */
        const stillAsked = (key: string, peer: PeerInfo): boolean => peers.get(key) === peer && LIVENESS_RECOVERABLE.has(peer.status);

        /** Count a failed heartbeat. A peer that is already down stays so: its count starts from zero
         *  after a restart, and the third failure must not read as an improvement to `degraded`. */
        const heartbeatFailed = (key: string, peer: PeerInfo): void => {
            if (!stillAsked(key, peer)) return;
            const failures = (peerFailures.get(key) ?? 0) + 1;
            peerFailures.set(key, failures);
            const wasUp = peer.status === 'active' || peer.status === 'degraded';
            if (wasUp && failures >= 10) {
                peer.status = 'offline';
                downAskedAt.set(downKey(key), Date.now());
                networkDirectory?.delete(key);
                peerSummaryHashes.delete(key);
                logger.warn(`Peer ${peer.nodeId} offline after ${failures} consecutive failures`);
            } else if (wasUp && failures >= 3) {
                peer.status = 'degraded';
                logger.warn(`Peer ${peer.nodeId} degraded after ${failures} consecutive failures`);
            }
            recordHeartbeatOutcome(peer, false, new Date(), availOpts);
            saveHeartbeat(storage, peer).catch(err => { logger.warn('failures: continuing after a suppressed failure', { error: String(err) }); });
        };

        // Compute stats once per cycle
        const catalogueHash = await computeCatalogueHash(storage);
        const nodeKey = await storage.getNodeKey();
        const agents = await storage.listAgents();
        const actions = await storage.listActions();

        // Availability-measurement options (Phase B uptime tracking)
        const availOpts = {
            windowDays: config.federationAvailabilityWindowDays,
            permanentThreshold: config.federationAvailabilityPermanentThreshold,
            minSamples: config.federationAvailabilityMinSamples,
        };

        for (const [key, peer] of [...activePeers, ...downPeers]) {
            if (!stillAsked(key, peer)) continue;
            // Per-peer stagger: skip this peer if not yet due. One that is down has its own interval.
            const isDown = peer.status === 'offline' || peer.status === 'unreachable';
            const stagger = peerStaggerMs(config.nodeId, peer.nodeId, BASE_INTERVAL_MS);
            const cyclePhase = Date.now() % BASE_INTERVAL_MS;
            if (!opts.everyPeer && !isDown && Math.abs(cyclePhase - stagger) > BASE_INTERVAL_MS * 0.3) continue;

            try {
                // A heartbeat says "I am up". `stats` says how many agents and actions this node
                // has and hashes its catalogue, which is discovery data: a peer we share no
                // catalogue with should not be counting our people. Liveness is still sent, because
                // deliverDirectMessage refuses an offline peer and a contact link needs to work.
                const payload = {
                    node_id: config.nodeId,
                    timestamp: new Date().toISOString(),
                    version: 'v1',
                    software_version: getSoftwareVersion(),
                    stats: peer.shareCatalogue === false ? {
                        uptime_hours: (Date.now() - startedAt) / 3_600_000,
                    } : {
                        agents_active: agents.length,
                        actions_published: actions.length,
                        uptime_hours: (Date.now() - startedAt) / 3_600_000,
                        catalogue_hash: catalogueHash,
                    },
                };

                // Sign heartbeat payload with node Ed25519 key
                const payloadJson = JSON.stringify(payload);
                const signature = nodeKey
                    ? await sign(nodeKey.privateKey, payloadJson)
                    : undefined;
                // The node it is for, with a second signature a peer on an older version ignores (A7).
                const audience = nodeKey ? await audienceProof(nodeKey.privateKey, payloadJson, peer.nodeId) : {};

                const resp = await peerFetch(`${peer.url}/v1/federation/ping`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...payload, signature, ...audience }),
                }, { timeoutMs: TIMEOUT_MS });
                // Unreachable, a redirect, a timeout or an answer over the ceiling: counted as a failed heartbeat below.
                if (!resp.ok) throw new Error(resp.message);
                // The ping route answers any caller, so a 2xx proves only that something answers at the
                // address. An answer naming another node means the address now serves a different node
                // (one rebuilt under a new id and key): a failed heartbeat, so the peer degrades and goes
                // offline instead of reading `active` while nothing can be delivered to it. An answer that
                // names no node is still taken, as an older peer's.
                const answeredNode = (resp.json as { data?: { node_id?: unknown } } | undefined)?.data?.node_id;
                if (resp.status >= 200 && resp.status < 300 && typeof answeredNode === 'string' && answeredNode !== peer.nodeId) {
                    logger.warn('federation: the peer\'s address answers as another node; the heartbeat counts as failed', { peer: peer.nodeId, url: peer.url, answered: answeredNode });
                    throw new Error(`answered as ${answeredNode}`);
                }

                if (!stillAsked(key, peer)) continue;
                if (resp.status >= 200 && resp.status < 300) {
                    const previousStatus = peer.status;
                    peer.lastSeen = new Date().toISOString();
                    peer.status = 'active';
                    peerFailures.set(key, 0);
                    recordHeartbeatOutcome(peer, true, new Date(), availOpts);
                    saveHeartbeat(storage, peer).catch(err => { logger.warn('uptime_hours: continuing after a suppressed failure', { error: String(err) }); });

                    // Detect catalogue hash mismatch for sync triggering
                    const cachedHash = peerCatalogueHashes.get(key);
                    if (cachedHash && cachedHash !== catalogueHash) {
                        logger.info(`Catalogue hash changed for peer ${peer.nodeId}, sync may be needed`);
                    }
                    peerCatalogueHashes.set(key, catalogueHash);

                    // ── Network directory: detect service summary hash changes ──
                    if (networkDirectory && peer.shareCatalogue && peer.peerMode !== 'private') {
                        try {
                            const pingBody = resp.json as {
                                data?: { service_summary_hash?: string };
                            } | undefined;
                            const remoteSummaryHash = pingBody?.data?.service_summary_hash;

                            if (remoteSummaryHash) {
                                const cachedSummaryHash = peerSummaryHashes.get(key);

                                if (cachedSummaryHash !== remoteSummaryHash) {
                                    // Hash changed or first time -- fetch full summary
                                    logger.info(`Service summary hash changed for peer ${peer.nodeId}, fetching summary`);
                                    try {
                                        // Signed as this node, for that peer, once (QA audit S6-09), or the
                                        // older form to an older peer through 4.0.4 (decision 2026-10-16).
                                        const summaryResp = await fetchServiceSummary(config, peer, nodeKey, TIMEOUT_MS);
                                        if (!summaryResp.ok) throw new Error(summaryResp.message);

                                        if (summaryResp.status >= 200 && summaryResp.status < 300) {
                                            const summaryBody = summaryResp.json as { data?: unknown } | undefined;
                                            const summary = readServiceSummary(summaryBody?.data);

                                            if (summary && stillAsked(key, peer)) {
                                                networkDirectory.set(key, summary);
                                                peerSummaryHashes.set(key, remoteSummaryHash);
                                                logger.info(`Updated network directory for peer ${peer.nodeId}`, {
                                                    actions: summary.actions.length, agents: summary.agents.length,
                                                    boards: summary.boards.length, csms: summary.csms.length,
                                                });
                                            }
                                        }
                                    } catch (summaryErr) {
                                        logger.warn(`Failed to fetch service summary from peer ${peer.nodeId}`, {
                                            error: summaryErr instanceof Error ? summaryErr.message : String(summaryErr),
                                        });
                                    }
                                }
                            }
                        } catch (err) {
                            // Non-critical: ping response parse error for summary hash
                          logger.warn('uptime_hours: continuing after a suppressed failure', { error: String(err) });
                        }
                    }

                    // Recovery trigger: peer came back from unreachable/offline
                    if ((previousStatus === 'offline' || previousStatus === 'unreachable') && onPeerRecovery) {
                        logger.info(`Peer ${peer.nodeId} recovered from ${previousStatus}, triggering re-sync`);
                        onPeerRecovery(key);
                    }
                } else {
                    heartbeatFailed(key, peer);
                }
            } catch (err) {
                logger.debug(`Heartbeat to peer ${peer.nodeId} failed`, { error: String(err) });
                heartbeatFailed(key, peer);
            }
        }
}

export function startHeartbeatJob(
    config: AimeatConfig,
    storage: Storage,
    peers: Map<string, PeerInfo>,
    networkDirectory?: Map<string, ServiceSummary>,
): ReturnType<typeof setInterval> {
    const BASE_INTERVAL_MS = HEARTBEAT_BASE_INTERVAL_MS;

    // Jittered scheduling: ±25% random offset per cycle
    function scheduleNext(): void {
        const jitter = BASE_INTERVAL_MS * 0.25 * (Math.random() * 2 - 1);
        const nextMs = Math.max(30_000, BASE_INTERVAL_MS + jitter);
        setTimeout(() => {
            runHeartbeatCycle(config, storage, peers, networkDirectory).catch(err => {
                logger.error('Heartbeat cycle failed', { error: (err as Error).message });
            });
            scheduleNext();
        }, nextMs);
    }

    scheduleNext();

    // Return an interval handle for compatibility (actual scheduling is via setTimeout chain)
    return setInterval(() => {}, 2_147_483_647);
}
