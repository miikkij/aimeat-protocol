/**
 * @file services/packages/peer/package-pull.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Fetching a package published on another node, proving it is what that node signed,
 *   and landing it here as this owner's own.
 *
 *   REFUSE BEFORE YOU WRITE, AND REFUSE BEFORE YOU FETCH. The order below is the whole design. The
 *   quota and the name conflict are checked BEFORE a byte is downloaded, so a ten-megabyte fetch is
 *   never spent to answer a 409. The signature and the digests are checked before anything is
 *   written. Nothing is stored until every one of them has passed.
 *
 *   VERIFICATION IS TWO STEPS, NOT ONE. The signature proves the source node signed the descriptor;
 *   recomputing every component's sha256 proves the bytes that arrived are the bytes it signed
 *   about. A caller that does the first alone has checked nothing about the payload, which is why
 *   both live here rather than in the caller.
 *
 *   THE KEY NEVER COMES FROM THE BODY. For a known peer it comes from the peers map, keyed by the
 *   node id, and so does the base URL. That is invariant 13: a gate reads the normalized value. A
 *   pull that took the URL or the key from the request would verify the attacker's signature against
 *   the attacker's key and call it proof.
 * @structure PullRefusal · PackagePullResult · pullPackage(deps, caller, input)
 * @usage
 *   import { pullPackage } from './package-pull.js';
 *   const out = await pullPackage({ storage, config, peers }, caller, { groupId, nodeId });
 * @version-history
 *   2026-12-28 — A copy whose source is a peer under the pinned key is refreshed and checked at the peer
 *     record's address, so a home computer that joined again is found (security review, portion 88).
 *   2026-12-26 — Nothing is pulled while the operator has packages turned off
 *     (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-25 — An attestation without the metadata signature is refused with no version to ask; the
 *     branch that took one on an older node is gone.
 *   2026-12-25 — The caller's account is read before the other node is asked, so a package fetched while the
 *     account was erased is not stored (security review portion 60).
 *   2026-12-24 — A package of a home computer is read through its connection (safeFetch `toPeer`).
 *   2026-12-21 — Security review portion 29. A pull over the caller's copy of another package of the
 *     same name from the same node is refused (409 CONFLICT) before anything is fetched: the copy is
 *     of the group it was pulled for (package-own-copy.ts isCopyFrom; F-de5c7a7be2). A pull records
 *     how it trusted its source (UpstreamRef.via), and a refresh of a copy pulled from a peer passes
 *     the peer gate once the operator removed the peer, so it is refused; a copy from before the
 *     record learns `peer` at its next refresh while the node is a peer (F-e0c6806dad). checkUpstream
 *     sends no signed request to the address an unpinned copy's archive named: it asks the peer
 *     record's address when the node is a peer, else unsigned (F-7ebfd4f5ed).
 *   v1.10.0 — 2026-12-04 — A pull over a package the caller publishes here themselves is refused (409
 *     OWN_PACKAGE) before anything is fetched: it wrote a new version into their own group.
 *   v1.9.0 — 2026-12-03 — `repository: true` pulls from the package repository the node's settings name
 *     (catalogue/default-repository.ts), with federation off too, and a refresh of a copy from it passes
 *     the federation switch the same way. A signed request a repository refuses with 401 or 403 is asked
 *     once more unsigned, which a public package is served to; the attestation check is unchanged
 *     (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn, B1, B4).
 *   v1.8.1 — 2026-10-31 — An unpinned copy (an unverified ZIP import, stored publicKey '') holds no pin:
 *     a pull from the same node under that peer's federation key is not KEY_CHANGED and pins the key,
 *     and the not-newer gate does not read the archive's unchecked instant. `fromUpstream` on such a
 *     copy pulls from the peer it names when this node knows it, at the peer record's address, instead
 *     of NO_UPSTREAM. A tofu key does not pin an unpinned copy (still KEY_CHANGED); another node is
 *     still CONFLICT (secaudit 2026-10-31 inv-26).
 *   v1.8.0 — 2026-10-31 — An attestation without the metadata signature is refused (400
 *     METADATA_UNSIGNED) from a peer whose signed heartbeat named 4.2.1 or newer, and from every peer
 *     once this node runs 4.3.0 (unsignedPackageMetadataAccepted in config-federation.ts); before
 *     4.3.0 an older peer or one of unknown version pulls as before (decision Jouni 2026-10-31;
 *     secaudit 2026-10-31 inv-26).
 *   v1.7.2 — 2026-10-27 — A pull also checks the signed component metadata (verifyComponentMetadata)
 *     where the source signs it, and stops before any write on a mismatch (secaudit2026oct26).
 *   v1.7.1 — 2026-10-27 — checkUpstream strips the stored upstream address with stripTrailingSlashes
 *     too; a ZIP import stores the archive's source_url there unchecked (secaudit2026oct26).
 *   v1.7.0 — 2026-10-25 — A pull is bound to the group it was requested and verified for: the signed
 *     name and author must be the requested group's, the manifest must name the signed package, and
 *     each component must arrive under its signed type, or the pull is refused before any write
 *     (secaudit2026oct22).
 *   v1.6.0 — 2026-10-05 — Every signed pull names the repository it is for (signedPackageHeaders
 *     audience; secaudit 2026-10, PKG-10).
 *   v1.5.0 — 2026-09-29 — With package federation off, the repository an install set named is still
 *     reached: the apply's pulls (`installSet`) and later pulls from a repository an applied set names
 *     (install-set-trust.ts). Everything else stays refused. Approved by Jouni on 2026-09-29.
 *   v1.4.0 — 2026-09-28 — `preview`: fetch and verify, store nothing, and answer with the verified
 *     parts (an install set's plan, install-set-apply.ts).
 *   v1.3.0 — 2026-09-28 — The pull and the upstream check are signed as this node, so a package
 *     repository serves an entitled node its private package (package-node-auth.ts); a repository's
 *     UPDATES_ENDED is passed on as itself; `fromUpstream` refreshes a copy from its pinned source;
 *     listRepositoryPackages() reads what a repository serves this node.
 *   v1.2.1 — 2026-09-26 — The node card (64 KB) and the upstream statement (256 KB) are read through
 *     utils/read-capped.ts too (secaudit 2026-09, N3).
 *   v1.2.0 — 2026-09-24 — The package body is read through utils/read-capped.ts, which stops at
 *     packageMaxSizeMb while the stream arrives (secaudit 2026-09, A6-13). A source that sent no
 *     Content-Length passed the declared-size check, and arrayBuffer() then held its whole answer
 *     in memory before the cap measured it.
 *   v1.1.0 — 2026-09-12 — PackagePullCaller loses `sub`, which travelled from the federation route
 *     through here into importParsedPackage to be resolveGhii's fallback identity.
 *     wish-identity-gate-sees-resolveghii.
 *   v1.0.1 — 2026-09-06 — Both trailing-slash strips of a caller-supplied address go through
 *     stripTrailingSlashes, which is a scan rather than a backtracking regex (CodeQL
 *     js/polynomial-redos, alerts 1609 and 1610).
 *   v1.0.0 — 2026-09-05 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import { featureOff } from '../../feature-switch/switch.js';
import type { Storage, PackageRecord, UpstreamRef } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { accountsNow, type AccountsNow } from '../../account/late-write.js';
import { gatePeer } from '../../federation-record/peer-gate.js';
import { safeFetch, stripTrailingSlashes } from '../../../utils/url-validator.js';
import { readBodyCapped } from '../../../utils/read-capped.js';
import { parseZip, ZipValidationError, type ParsedPackage } from '../compose/package-zip.js';
import { installSetRepositories } from '../../install-set/set-trust.js';
import {
    verifyAttestation, verifyComponentDigests, verifyComponentMetadata, type AttestationDoc,
} from './internal/package-attestation.js';
import { importParsedPackage } from '../compose/package-import.js';
import { getPackageFor } from '../compose/package-read.js';
import { ownCopyGroupId, isCopyFrom } from './package-own-copy.js';
import { signedPackageHeaders } from './package-node-auth.js';
import { defaultRepository } from '../catalogue/default-repository.js';
import { logger } from '../../../utils/logger.js';
import { PACKAGE_METADATA_SIGNATURE_PEER_FROM } from '../../../config/federation.js';

export interface PackagePullDeps {
    storage: Storage;
    config: AimeatConfig;
    peers: Map<string, PeerInfo>;
}

export interface PackagePullCaller {
    owner: string;
    /** Operator role is what the arbitrary-URL branch requires. */
    isOperator: boolean;
    /** The owner's account, read by a caller that did other work first. Absent: read when the pull starts. */
    accounts?: AccountsNow;
}

export interface PackagePullInput {
    groupId: string;
    /** A known peer. Its URL and key are read from the peers map, never from this request. */
    nodeId?: string;
    /** Any node, operator only, and only together with trust: 'tofu'. */
    sourceUrl?: string;
    trust?: string;
    version?: string;
    /**
     * Refresh the caller's own copy of `groupId` from the source it was first pulled from, under the
     * key pinned then. The first pull was the decision to trust that source; a refresh repeats it and
     * decides nothing new. A source that is a peer still passes the peer gate, so an operator who
     * switched the peer off stops its refreshes too. A copy with no pinned key (an unverified ZIP
     * import) refreshes from the peer it names under that peer's federation key, when this node
     * knows the peer, and that pull pins the key. Used by the scheduled update check
     * (package-upstream-refresh.ts).
     */
    fromUpstream?: boolean;
    /**
     * Fetch and verify, and store nothing: the answer carries the verified parts instead. An install
     * set's plan reads a bundle this way before the operator decides to apply it
     * (install-set-apply.ts), so a plan writes nothing, not even a copy of the package.
     */
    preview?: boolean;
    /**
     * An install set's own pull from the repository it names (install-set-apply.ts): allowed with
     * package federation off. Set by that service only; no endpoint passes it.
     */
    installSet?: boolean;
    /**
     * Pull from the package repository this node's settings name (packageRepositoryUrl, _NodeId,
     * _PublicKey; catalogue/default-repository.ts): the Apps view's install. Its address and key come
     * from the settings, never from the request, and it is reached with package federation off, as an
     * install set's repository is: the operator's settings are that decision already.
     */
    repository?: boolean;
}

export type PackagePullResult =
    | { ok: true; applied: true; package: PackageRecord; upstream: UpstreamRef }
    | { ok: true; applied: false; reason: 'not_newer'; upstream: UpstreamRef }
    | { ok: true; applied: false; reason: 'preview'; upstream: UpstreamRef; parsed: ParsedPackage }
    | { ok: false; status: number; code: string; message: string };

/** The source a pull resolved to: where to fetch from, and whose key proves it. */
interface ResolvedSource {
    nodeId: string;
    baseUrl: string;
    publicKey: string;
}

/** The most a node card may be: a few hundred bytes of identity and key in the standard envelope. */
const MAX_NODE_CARD_BYTES = 64 * 1024;
/** The most a signed statement about one package may be: a descriptor and its signature. */
const MAX_ATTESTATION_BYTES = 256 * 1024;

/**
 * The repository's words when a 403 says this node's updates ended (package-entitlements.ts), or
 * null for any other refusal. Read with a cap, like everything this file reads from another node.
 */
async function updatesEnded(res: Response): Promise<string | null> {
    const raw = await readBodyCapped(res, 16 * 1024);
    if (!raw) return null;
    let body: { error?: { code?: string; message?: string } } | null;
    try { body = JSON.parse(raw.toString('utf8')); }
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: a body that is not JSON is not the UPDATES_ENDED answer
    catch { return null; }
    return body?.error?.code === 'UPDATES_ENDED' ? (body.error.message ?? 'The repository no longer serves this node new versions.') : null;
}

/**
 * Did the operator remove this peer? A removal (services/federation/peer-remove.ts, at once or when
 * the de-peering grace ends) deletes the stored peer record, so no record is the evidence. A storage
 * without the read (a unit test's double) answers no.
 */
async function peerRemoved(storage: Storage, nodeId: string): Promise<boolean> {
    if (typeof storage.getFederationPeer !== 'function') return false;
    return !(await storage.getFederationPeer(nodeId));
}

/**
 * The peer a pinned copy came from, when this node holds it as a peer under the pinned key. Its record has
 * the address the source is at now: a home computer that left and joined again has a new one, and the one
 * the copy pinned leads nowhere. Null for a node that is no peer, is stopped, or has another key.
 */
function peerOfPin(peers: Map<string, PeerInfo>, up: UpstreamRef): PeerInfo | null {
    const gate = gatePeer(peers, up.node, 'shareCatalogue');
    return gate.ok && gate.peer.publicKey === up.publicKey ? gate.peer : null;
}

/** A node's own public key, from the address every AIMEAT node publishes it at. */
async function tofuKeyOf(baseUrl: string, timeoutMs: number): Promise<ResolvedSource | null> {
    const res = await safeFetch(`${stripTrailingSlashes(baseUrl)}/.well-known/aimeat`, {
        signal: AbortSignal.timeout(timeoutMs), toPeer: true,
    });
    if (!res.ok) return null;
    // Read with its cap while it arrives, like the package itself: the address is the one a caller
    // named, and json() would hold whatever it sent before anything measured it.
    const raw = await readBodyCapped(res, MAX_NODE_CARD_BYTES);
    if (!raw) return null;
    // The node card is inside the standard envelope, like every other answer this protocol gives.
    const body = JSON.parse(raw.toString('utf8')) as { data?: { node_id?: string; public_key?: string | null } };
    const card = body?.data;
    if (!card?.node_id || !card?.public_key) return null;
    return { nodeId: card.node_id, baseUrl, publicKey: card.public_key };
}

/**
 * Pull one package version from another node.
 *
 * Authorisation happened before this call — `packages:write` on every door. What is decided HERE is
 * WHERE an authorised caller may pull from, and on what proof.
 */
export async function pullPackage(
    deps: PackagePullDeps,
    caller: PackagePullCaller,
    input: PackagePullInput,
): Promise<PackagePullResult> {
    const { storage, config, peers } = deps;
    const off = featureOff(config, 'packages');
    if (off) return off;
    const timeoutMs = config.federationTimeoutMs ?? 10000;
    const accounts = caller.accounts ?? await accountsNow(storage, caller.owner);

    // 1. One switch, both directions. A pulled extension runs code in the sandbox and a pulled app
    //    gets an address, so an operator needs an inbound off switch and this is it. With the switch
    //    off, the one source still allowed is a package repository an install set on this node named
    //    (install-set-trust.ts): the set is that decision already. Checked once the source is known,
    //    below; an arbitrary URL is refused here, before anything is fetched.
    const federationOff = !config.packageFederationEnabled;
    const federationRefusal: PackagePullResult = {
        ok: false, status: 403, code: 'PACKAGE_FEDERATION_DISABLED',
        message: 'This node does not exchange packages with other nodes. An operator turns it on with AIMEAT_PACKAGE_FEDERATION_ENABLED; the repository an install set names is reached without it.',
    };
    if (federationOff && !input.nodeId && !input.fromUpstream && !input.repository) return federationRefusal;
    // A named node is known before anything else is looked up, so it is answered here too.
    if (federationOff && input.nodeId && !input.installSet && !(await installSetRepositories(storage)).has(input.nodeId)) {
        return federationRefusal;
    }

    // 2. The group id, before anything else is looked up.
    const groupId = typeof input.groupId === 'string' ? input.groupId.trim() : '';
    if (!groupId || !groupId.includes('::')) {
        return {
            ok: false, status: 400, code: 'INVALID_INPUT',
            message: 'group_id is required and looks like "package-name::author"',
        };
    }

    // 3. Where this may be pulled from, and whose key proves it.
    let source: ResolvedSource;
    // True when source.publicKey is the federation peer record's key (not a pinned one, not tofu).
    let keyFromPeerRecord = false;
    // How the source is trusted, recorded on the copy (UpstreamRef.via).
    let via: UpstreamRef['via'];
    const repo = defaultRepository(config);
    if (input.repository) {
        if (!repo) {
            return { ok: false, status: 404, code: 'NO_REPOSITORY', message: 'This node names no package repository. An operator sets one with AIMEAT_PACKAGE_REPOSITORY_URL.' };
        }
        source = { nodeId: repo.nodeId, baseUrl: repo.url, publicKey: repo.publicKey };
        via = 'repository';
    } else if (input.fromUpstream) {
        const mine = await getPackageFor(storage, ownCopyGroupId(groupId, caller.owner), caller.owner);
        const up = mine?.upstream;
        // An unpinned copy (an unverified ZIP import) names a node but holds no key. When that node
        // is a peer here, the refresh pulls from it under the peer's federation key and at the peer
        // record's address, never the archive's own source_url: the same proof a first pull gets,
        // and the pull pins that key (secaudit 2026-10-31 inv-26).
        const knownPeer = up && !up.publicKey ? [...peers.values()].some(p => p.nodeId === up.node) : false;
        if (!up || up.groupId !== groupId || (!up.publicKey && !knownPeer)) {
            return { ok: false, status: 400, code: 'NO_UPSTREAM', message: `Your copy of ${groupId} was not pulled under a key, so there is nothing to refresh it from.` };
        }
        if (!up.publicKey) {
            const gate = gatePeer(peers, up.node, 'shareCatalogue');
            if (!gate.ok) return { ok: false, status: gate.status, code: gate.code, message: gate.message };
            source = { nodeId: gate.peer.nodeId, baseUrl: gate.peer.url, publicKey: gate.peer.publicKey };
            keyFromPeerRecord = true;
            via = 'peer';
        } else {
            // A copy first pulled from a peer kept refreshing from the address and key pinned at the
            // first pull once the operator removed that peer, because a removed node is in no map and
            // only a peer in the map met the gate (F-e0c6806dad). It is refused when the peer record is
            // gone from this node's storage, which is what a removal leaves; a peer that is only absent
            // from the map a caller passed (a job reading its own) refreshes as before. The package
            // repository the settings name is the operator's own choice and stays reachable through them.
            const settingsRepository = !!repo && repo.nodeId === up.node && repo.publicKey === up.publicKey;
            if (peers.has(up.node)) {
                const gate = gatePeer(peers, up.node, 'shareCatalogue');
                if (!gate.ok) return { ok: false, status: gate.status, code: gate.code, message: gate.message };
                via = 'peer';
                // A copy pulled before the source was recorded learns it now, while the node is a peer,
                // so a later removal of the peer stops its refreshes too.
                if (!up.via && mine && !input.preview) {
                    await storage.updatePackage(mine.id, { upstream: { ...up, via: 'peer' } });
                }
            } else if (up.via === 'peer' && !settingsRepository && await peerRemoved(storage, up.node)) {
                return {
                    ok: false, status: 403, code: 'FORBIDDEN',
                    message: `Your copy of ${groupId} was pulled from ${up.node}, which is no longer a peer of this node, so it is not refreshed from there. An operator adds the node as a peer again to resume its updates.`,
                };
            } else {
                via = up.via;
            }
            source = { nodeId: up.node, baseUrl: peerOfPin(peers, up)?.url ?? up.url, publicKey: up.publicKey };
        }
    } else if (input.nodeId) {
        const gate = gatePeer(peers, input.nodeId, 'shareCatalogue');
        if (!gate.ok) return { ok: false, status: gate.status, code: gate.code, message: gate.message };
        source = { nodeId: gate.peer.nodeId, baseUrl: gate.peer.url, publicKey: gate.peer.publicKey };
        keyFromPeerRecord = true;
        via = 'peer';
    } else if (input.sourceUrl) {
        if (!caller.isOperator) {
            return {
                ok: false, status: 403, code: 'FORBIDDEN',
                message: 'Pulling from a node that is not a peer is an operator decision.',
            };
        }
        if (input.trust !== 'tofu') {
            return {
                ok: false, status: 403, code: 'UNKNOWN_ISSUER',
                message: 'That node is not a peer, so nothing here knows its key. Add it as a peer, or repeat with trust:"tofu" to accept the key it publishes and pin it.',
            };
        }
        const resolved = await tofuKeyOf(input.sourceUrl, timeoutMs).catch(err => {
            logger.warn('package-pull: could not read the source node key', { error: String(err) });
            return null;
        });
        if (!resolved) {
            return {
                ok: false, status: 502, code: 'SOURCE_UNREACHABLE',
                message: 'That address did not answer with an AIMEAT node card with a public key.',
            };
        }
        source = resolved;
        via = 'tofu';
    } else {
        return {
            ok: false, status: 400, code: 'INVALID_INPUT',
            message: 'Name the peer to pull from (node_id), or an address (source_url) as an operator.',
        };
    }

    // 3b. With federation off, only the repository an install set named (step 1).
    const fromDefaultRepository = !!repo && source.nodeId === repo.nodeId && source.publicKey === repo.publicKey;
    if (federationOff && !input.installSet && !fromDefaultRepository && !(await installSetRepositories(storage)).has(source.nodeId)) {
        return federationRefusal;
    }

    // 4. What is already here, and whether this may be written at all — BEFORE the download.
    const localGroupId = ownCopyGroupId(groupId, caller.owner);
    const existing = await getPackageFor(storage, localGroupId, caller.owner);
    // The caller publishes a package of this name here themselves: a pull would write a new version
    // into their own group and turn it into a copy. On a node that is its own repository that group is
    // the very source, and the new private version hid the package from everyone else (2026-12-04).
    if (existing && !existing.upstream && existing.author === caller.owner) {
        return {
            ok: false, status: 409, code: 'OWN_PACKAGE',
            message: `You publish ${localGroupId} on this node yourself, so nothing is pulled over it. Install it as it is.`,
        };
    }
    if (existing?.upstream && existing.upstream.node !== source.nodeId) {
        return {
            ok: false, status: 409, code: 'CONFLICT',
            message: `Your package "${existing.name}" was pulled from ${existing.upstream.node}, not from ${source.nodeId}.`,
        };
    }
    // The same node serves two packages of one name by different authors (`shop::alice`, `shop::bob`),
    // and both land in the caller's one group `shop::<caller>`. A pull of the second wrote a version of
    // it into the copy of the first, and the install of the first took the second's apps under the
    // grants approved for the first (F-de5c7a7be2). The copy is of the group it was pulled for.
    if (existing?.upstream && !isCopyFrom(existing, groupId, source.nodeId)) {
        return {
            ok: false, status: 409, code: 'CONFLICT',
            message: `Your package "${existing.name}" is your copy of ${existing.upstream.groupId}, not of ${groupId}, so nothing of ${groupId} is pulled over it. Remove that copy first to take ${groupId} in its place.`,
        };
    }
    // An unpinned copy (stored publicKey '', an unverified ZIP import) holds no pin to change. A pull
    // from the same node under that peer's federation key pins it, as a first pull would; a key taken
    // on trust (tofu) does not, and stays KEY_CHANGED as before (secaudit 2026-10-31 inv-26).
    const unpinnedToPin = !!existing?.upstream && !existing.upstream.publicKey && keyFromPeerRecord;
    if (existing?.upstream && existing.upstream.publicKey !== source.publicKey && !unpinnedToPin) {
        // A source whose key changed is a refusal, never a silent downgrade: this is the only thing
        // between a pinned upstream and somebody else answering for it.
        return {
            ok: false, status: 409, code: 'KEY_CHANGED',
            message: `${source.nodeId} is signing with a different key than the one your copy was pulled under. An operator has to look at that before anything else happens.`,
        };
    }

    // 5. Fetch, with a cap and a clock.
    const base = stripTrailingSlashes(source.baseUrl);
    const path = `${base}/v1/packages/${encodeURIComponent(groupId)}/export`
        + (input.version ? `?version=${encodeURIComponent(input.version)}` : '');

    let buf: Buffer;
    try {
        // Signed as this node, so a package repository can serve a private package to the nodes it
        // is entitled to (package-node-auth.ts). A public package is served whether or not it is.
        let res = await safeFetch(path, {
            headers: await signedPackageHeaders(storage, config, groupId, source.nodeId, path),
            signal: AbortSignal.timeout(timeoutMs), toPeer: true,
        });
        const ended = res.status === 403 ? await updatesEnded(res) : null;
        // A repository that does not hold this node as a peer refuses the signed request before it
        // looks at the package. A public package is served to anyone, so it is asked for once more
        // unsigned; the attestation below is checked against the same key either way.
        // When that fails too, the signed answer stands: it is the one that says why.
        if (!ended && (res.status === 401 || res.status === 403)) {
            const unsigned = await safeFetch(path, { signal: AbortSignal.timeout(timeoutMs), toPeer: true });
            if (unsigned.ok) res = unsigned;
        }
        if (ended) return { ok: false, status: 403, code: 'UPDATES_ENDED', message: ended };
        if (res.status === 404) {
            return { ok: false, status: 404, code: 'NOT_FOUND', message: `${source.nodeId} does not serve a package "${groupId}" you may read.` };
        }
        if (!res.ok) {
            return { ok: false, status: 502, code: 'SOURCE_REFUSED', message: `${source.nodeId} answered ${res.status} for that package.` };
        }
        const declared = Number(res.headers.get('content-length') ?? '0');
        const capBytes = config.packageMaxSizeMb * 1024 * 1024;
        if (declared > capBytes) {
            return {
                ok: false, status: 413, code: 'SIZE_EXCEEDED',
                message: `That package is ${(declared / 1024 / 1024).toFixed(1)}MB, over this node's ${config.packageMaxSizeMb}MB limit.`,
            };
        }
        // The cap holds while the body arrives. Content-Length is the source's own word and may be
        // missing or wrong, and arrayBuffer() held the whole body before its length was measured.
        const body = await readBodyCapped(res, capBytes);
        if (body === null) {
            return {
                ok: false, status: 413, code: 'SIZE_EXCEEDED',
                message: `That package is over this node's ${config.packageMaxSizeMb}MB limit.`,
            };
        }
        buf = body;
    } catch (err) {
        return { ok: false, status: 502, code: 'SOURCE_UNREACHABLE', message: `Could not fetch from ${source.nodeId}: ${String(err)}` };
    }

    // 6. The archive's own validation chain: magic bytes, size, bomb, traversal, manifest.
    let parsed;
    try {
        parsed = await parseZip(buf, { maxSizeMb: config.packageMaxSizeMb });
    } catch (err) {
        if (err instanceof ZipValidationError) {
            const status = err.code === 'SIZE_EXCEEDED' || err.code === 'DECOMPRESSION_BOMB' ? 413 : 400;
            return { ok: false, status, code: err.code, message: err.message };
        }
        throw err;
    }

    // 7. The signature. On this road it is not optional and no setting makes it so.
    const doc = parsed.attestation as AttestationDoc | undefined;
    if (!doc?.descriptor) {
        return {
            ok: false, status: 400, code: 'MISSING_ATTESTATION',
            message: `${source.nodeId} served that package without a signature, so nothing here can say what it is.`,
        };
    }
    if (doc.descriptor.source_node !== source.nodeId) {
        return {
            ok: false, status: 401, code: 'INVALID_SIGNATURE',
            message: `That package is signed as coming from ${doc.descriptor.source_node}, not from ${source.nodeId}.`,
        };
    }
    if (!(await verifyAttestation(source.publicKey, doc))) {
        return {
            ok: false, status: 401, code: 'INVALID_SIGNATURE',
            message: `The signature on that package does not check out against ${source.nodeId}'s key.`,
        };
    }

    // 7b. And it is the package that was asked for. The group a pull is written into is read from
    //     manifest.yaml, which the signature does not cover, and every check in step 4 ran on the
    //     requested group. So the signed name and author must be the requested group's, and the
    //     manifest must name the package that was signed.
    const [askedName, askedAuthor] = groupId.split('::');
    if (doc.descriptor.name !== askedName || doc.descriptor.author !== askedAuthor || parsed.name !== doc.descriptor.name) {
        return {
            ok: false, status: 401, code: 'INVALID_SIGNATURE',
            message: `${source.nodeId} served a package signed as "${doc.descriptor.name}::${doc.descriptor.author}" and named "${parsed.name}" in its manifest, not "${groupId}".`,
        };
    }

    // 8. And the bytes that arrived are the bytes it signed about, each under the type it was signed as.
    const digests = verifyComponentDigests(doc.descriptor, parsed.components);
    if (!digests.ok) {
        return { ok: false, status: 400, code: 'DIGEST_MISMATCH', message: digests.reason };
    }
    // 8b. And what manifest.yaml says about each component, which the install reads (an app's tools,
    //     data map, name and icon), is what the node signed, where it signed it (secaudit2026oct26).
    const metadata = await verifyComponentMetadata(source.publicKey, doc, parsed.components);
    if (!metadata.ok) {
        return { ok: false, status: 400, code: 'DIGEST_MISMATCH', message: metadata.reason };
    }
    // 8c. An attestation without the metadata signature is refused, from a peer of any version
    //     (secaudit 2026-10-31 inv-26).
    if (!metadata.checked) {
        return {
            ok: false, status: 400, code: 'METADATA_UNSIGNED',
            message: `${source.nodeId} served this package without a signature over its metadata (app tools, data map, names, icons, labels, dependencies). From AIMEAT 4.3.0 this node pulls a package only when its metadata is signed. Ask the operator of ${source.nodeId} to update it to AIMEAT ${PACKAGE_METADATA_SIGNATURE_PEER_FROM} or newer and publish the package again, then pull it again.`,
        };
    }

    const upstream: UpstreamRef = {
        node: source.nodeId,
        url: base,
        groupId,
        version: doc.descriptor.version,
        publishedAt: doc.descriptor.published_at,
        authorGhii: doc.descriptor.author_ghii,
        publicKey: source.publicKey,
        verifiedAt: new Date().toISOString(),
        ...(via ? { via } : {}),
    };

    // 9. Not-newer gate, on the instant inside the signature rather than on a version string. The
    //    string sorts by luck; the instant is asserted by the signer and cannot be moved backwards
    //    without their private key. An unpinned copy's instant is the archive's own word, which no
    //    key here checked, so it orders nothing: the pull that pins the key applies (inv-26).
    if (existing?.upstream && !unpinnedToPin) {
        const have = Date.parse(existing.upstream.publishedAt);
        const offered = Date.parse(upstream.publishedAt);
        if (Number.isFinite(have) && Number.isFinite(offered) && offered <= have) {
            return { ok: true, applied: false, reason: 'not_newer', upstream: existing.upstream };
        }
    }

    if (input.preview) return { ok: true, applied: false, reason: 'preview', upstream, parsed };

    // 10. Only now.
    const written = await importParsedPackage({ storage, config },
        { owner: caller.owner, accounts }, { parsed, upstream, via: 'pull' });
    if (!written.ok) return written;

    return { ok: true, applied: true, package: written.package, upstream };
}

export interface UpstreamCheckAnswer {
    hasUpstream: true;
    updateAvailable: boolean;
    node: string;
    haveVersion: string;
    havePublishedAt: string;
    upstreamVersion: string;
    upstreamPublishedAt: string;
    /**
     * Was a signature checked at all? False for a copy brought in as a ZIP by hand: upstreamFromZip
     * pins no key (it has none to pin) and takes the address from the archive's own `source_url`,
     * so there is nothing to check the answer against and nobody vouching for where it came from.
     */
    signerChecked: boolean;
    /**
     * True only when a PINNED key verified this answer. False means one of two things, and
     * `signerChecked` says which: no key was pinned, so nothing was verified — or a key was pinned
     * and did not verify, which never reaches here because that is a 409 KEY_CHANGED.
     *
     * It was hardcoded `true` until 2026-09-14, so an unpinned upstream — a ZIP somebody dropped in,
     * answering at an address the ZIP itself named — was told its signer was unchanged, with no
     * signature read. The field's own line above it promised the opposite.
     */
    signerUnchanged: boolean;
}

export type UpstreamCheckResult =
    | { ok: true; answer: UpstreamCheckAnswer }
    | { ok: false; status: number; code: string; message: string };

/**
 * Ask the source node what it has now, without downloading anything.
 *
 * Reads the signed statement and nothing else, so this costs one small JSON read. Where a key was
 * pinned it still VERIFIES that statement: a wrongly signed answer is not an update notice, it is a
 * 409 and a reason to stop. Writes nothing either way.
 *
 * WHERE NO KEY WAS PINNED it verifies nothing, because there is nothing to verify against — and it
 * says so, in `signerChecked`. This sentence used to read "it still VERIFIES that statement" flat,
 * while the return hardcoded `signerUnchanged: true`, so the one case with no signature at all was
 * the case that claimed the strongest answer.
 */
export async function checkUpstream(
    deps: PackagePullDeps, pkg: PackageRecord,
): Promise<UpstreamCheckResult> {
    const { config } = deps;
    const up = pkg.upstream;
    if (!up) {
        return { ok: false, status: 400, code: 'NO_UPSTREAM', message: 'This package was made here, so there is nowhere to check.' };
    }

    const timeoutMs = config.federationTimeoutMs ?? 10000;
    // A copy with no pinned key (an unverified ZIP import) names its address in the archive itself,
    // which nobody checked. This node's signed package request is not sent there: the Ed25519 message
    // does not cover the path, so whoever answers at that address could present it to the named node
    // within its lifetime and be served the package this node is entitled to (F-7ebfd4f5ed). Such a
    // copy is asked at the peer record's address when the node it names is a peer here, as a pull
    // reaches it (pullPackage, fromUpstream), and otherwise without the signature: a public package
    // still answers.
    // A pinned copy is asked at the peer record's address too, while that peer holds the pinned key.
    const peer = up.publicKey ? peerOfPin(deps.peers, up) : [...deps.peers.values()].find(p => p.nodeId === up.node) ?? null;
    const signed = !!up.publicKey || !!peer;
    // A ZIP import stores the archive's own source_url here as is, so the strip must be linear.
    const base = stripTrailingSlashes(peer ? peer.url : up.url);
    const url = `${base}/v1/federation/packages/${encodeURIComponent(up.groupId)}/attestation`;

    let doc: AttestationDoc;
    try {
        const res = await safeFetch(url, {
            ...(signed ? { headers: await signedPackageHeaders(deps.storage, config, up.groupId, up.node, url) } : {}),
            signal: AbortSignal.timeout(timeoutMs), toPeer: true,
        });
        if (!res.ok) {
            const ended = res.status === 403 ? await updatesEnded(res) : null;
            if (ended) return { ok: false, status: 403, code: 'UPDATES_ENDED', message: ended };
            return { ok: false, status: 502, code: 'SOURCE_REFUSED', message: `${up.node} answered ${res.status}.` };
        }
        // Read with its cap while it arrives: a statement is small, and json() held all of it first.
        const raw = await readBodyCapped(res, MAX_ATTESTATION_BYTES);
        if (!raw) {
            return { ok: false, status: 502, code: 'MISSING_ATTESTATION', message: `${up.node} answered with more than a signed statement can be, so none of it was read.` };
        }
        const body = JSON.parse(raw.toString('utf8')) as { data?: AttestationDoc };
        const found = body?.data;
        if (!found?.descriptor) {
            return { ok: false, status: 502, code: 'MISSING_ATTESTATION', message: `${up.node} did not answer with a signed statement.` };
        }
        doc = found;
    } catch (err) {
        return { ok: false, status: 502, code: 'SOURCE_UNREACHABLE', message: `Could not reach ${up.node}: ${String(err)}` };
    }

    // The pinned key, not whatever the answer would like to be checked against.
    const signerChecked = up.publicKey.length > 0;
    const signerUnchanged = signerChecked && await verifyAttestation(up.publicKey, doc);
    if (signerChecked && !signerUnchanged) {
        return {
            ok: false, status: 409, code: 'KEY_CHANGED',
            message: `${up.node} is answering with a signature that does not check out against the key your copy was pulled under.`,
        };
    }

    const have = Date.parse(up.publishedAt);
    const offered = Date.parse(doc.descriptor.published_at);
    const updateAvailable = Number.isFinite(have) && Number.isFinite(offered) && offered > have;

    return {
        ok: true,
        answer: {
            hasUpstream: true,
            updateAvailable,
            node: up.node,
            haveVersion: up.version,
            havePublishedAt: up.publishedAt,
            upstreamVersion: doc.descriptor.version,
            upstreamPublishedAt: doc.descriptor.published_at,
            signerChecked,
            signerUnchanged,
        },
    };
}

/** The most a repository's listing may be: one row per package it serves this node. */
const MAX_LISTING_BYTES = 1024 * 1024;

/**
 * What a package repository serves this node (GET /v1/federation/packages there, signed as this
 * node): its public packages and the private ones this node is entitled to, each with the version
 * the entitlement reaches. The repository must be an active peer with the catalogue shared, the same
 * gate a pull from it passes. Pull one with pullPackage and its group id.
 */
export async function listRepositoryPackages(
    deps: PackagePullDeps, nodeId: string,
): Promise<{ ok: true; node: string; packages: unknown[] } | { ok: false; status: number; code: string; message: string }> {
    const gate = gatePeer(deps.peers, nodeId, 'shareCatalogue');
    if (!gate.ok) return { ok: false, status: gate.status, code: gate.code, message: gate.message };
    const url = `${stripTrailingSlashes(gate.peer.url)}/v1/federation/packages`;
    try {
        const res = await safeFetch(url, {
            headers: await signedPackageHeaders(deps.storage, deps.config, '*', nodeId, url),
            signal: AbortSignal.timeout(deps.config.federationTimeoutMs ?? 10000), toPeer: true,
        });
        if (res.status === 404) return { ok: false, status: 404, code: 'NOT_A_REPOSITORY', message: `${nodeId} does not serve packages as a repository.` };
        if (!res.ok) return { ok: false, status: 502, code: 'SOURCE_REFUSED', message: `${nodeId} answered ${res.status}.` };
        const raw = await readBodyCapped(res, MAX_LISTING_BYTES);
        if (!raw) return { ok: false, status: 502, code: 'SOURCE_REFUSED', message: `${nodeId} answered with more than a listing can be.` };
        const body = JSON.parse(raw.toString('utf8')) as { data?: { packages?: unknown[] } };
        return { ok: true, node: nodeId, packages: Array.isArray(body?.data?.packages) ? body.data.packages.slice(0, 1000) : [] };
    } catch (err) {
        return { ok: false, status: 502, code: 'SOURCE_UNREACHABLE', message: `Could not reach ${nodeId}: ${String(err)}` };
    }
}
