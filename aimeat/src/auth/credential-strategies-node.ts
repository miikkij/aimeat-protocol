/**
 * @file src/auth/credential-strategies-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The credential strategies of another NODE: a federation peer's signed message, and a
 *   package seller's or claimant's signed request on the package repository. The registry and the
 *   middleware are in ./credential-strategies.ts; this file holds the three strategies it names
 *   (codebase analysis 2026-11-03, decision 2 of 2026-11-05).
 *
 *   A FEDERATION PEER. Every inbound federation door that takes it read the body, refused what the
 *   door needs and lacks (400), found the peer with gatePeer() (services/federation-record/peer-gate.ts:
 *   active, entitled to the door's capability, key on file), refused a missing signature, and verified
 *   the signature over the exact text the door signs. Those steps are this strategy, in that order and
 *   with the door's own sentences, which the route passes as options next to the text it signs, so
 *   the signed fields stay readable at the door. The verification is UNCONDITIONAL: no option skips
 *   it, and a door whose signature check depended on a field or a branch (the heartbeat and the ping
 *   of an unknown node, the presence of a peer with no key, the key exchange) is not a door of this
 *   strategy. What a door checks after the signature (the audience and delivery proofs, the send time
 *   window, single use) stays in its handler, where it reads the signed text from the principal.
 *
 *   A PACKAGE SELLER. The repository's seller doors ran sellerAct() first: the repository role
 *   (404), the selling node's signed request (verifySaleRequest), and whether the package's author
 *   names that node a seller (403, one answer for "no such package" and "not your seller").
 *
 *   A PACKAGE CLAIMANT. A node that redeems a claim code signs with the key its own body names
 *   (verifyRequestWithKey), and its body's node_id must be the signer.
 *
 *   A HOME ATTESTATION. A visitor hands this node what their home node signed for it after they signed
 *   in there (services/federation/home-attestation.ts, the one verifier).
 * @structure Refusal · FederationPeer · FederationPeerOptions · federationPeer · HomeAttested ·
 *   homeAttestation · NetworkMember · networkMember · networkConnect · AccountNotice · accountNotice · memberAct · memberActReceipt · homeAccount · sharedFolders ·
 *   publicationHolder · PublicationNotice · publicationNotice ·
 *   membershipNotice · personMove · networkAgreement · networkHandover · networkRelay · networkMemberGrant · PackageSeller · packageSeller · PackageClaimant · packageClaimant · siteMirror
 * @version-history
 *   2026-12-31 — 'site-mirror': a node that mirrors this node's site. It refuses nobody, because the feed's
 *     public part is for anyone; its principal says whether the caller proved itself (Jouni, 2026-12-31).
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   2026-12-24 — 'shared-folders': the two ends of a home computer's link about its shared folders.
 *   2026-12-24 — 'home-account': a home computer's question about the permission of one of its accounts.
 *   2026-12-23 — 'federation-peer' takes `graceRequired`: a stopped peer's step of work passes only inside
 *     its grace (security review portion 46).
 *   2026-12-23 — 'member-act-receipt': a home's question how its forwarded call ended (security review portion 46).
 *   2026-12-23 — 'network-member' takes `expired` for the leave and renew routes; 'network-member-grant'
 *     takes the peers, for the direct link an asker may have (security review portion 47).
 *   2026-12-23 — 'publication-notice' answers the follows whose publisher signed the notice (portion 47).
 *   2026-12-16 — 'publication-holder' and 'publication-notice': a use-right credential's holder and a publisher's
 *     change notice (federation phase E).
 *   2026-12-15 — 'network-member-grant': a member of a shared network asking for an attachment's download (phase 5.1).
 *   2026-12-15 — 'network-relay': a network's hub handing this member an envelope (federation phase 5.1).
 *   2026-12-14 — 'network-agreement': another hub's signed message of a network agreement (federation phase 4, 4.4).
 *   2026-12-14 — 'person-move': a peer's signed message of a home move (federation phase 4, 4.2).
 *   2026-12-13 — 'member-act' and 'membership-notice': a home node's forwarded tool call of its person,
 *     and a node's list of a member account's organisms for that person's home (federation phase 3).
 *   2026-12-13 — 'account-notice': a peer's notice about one of its own people's accounts (federation
 *     phase 2, member accounts).
 *   2026-12-13 — 'network-member' and 'network-connect': a member's request to its network's hub, and
 *     a member showing its credential to another member (federation phase 1, network membership).
 *   2026-12-13 — 'home-attestation': a visitor's attestation from their home node, the federated sign-in
 *     that carries no password (decision 2026-12-13, P5).
 *   2026-12-11 — 'package-claimant' takes `anyNode`: a place's package purchase at a selling node, signed with
 *     the key its body names, as a claim is (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   v1.1.0 — 2026-12-03 — A federation peer's ML-DSA-65 request signature is checked after the
 *     Ed25519 one: verified when present, its key pinned from the first, required once pinned
 *     (services/federation/pq-peer.ts). The options name `storage`, where the pin is saved.
 *   v1.0.0 — 2026-11-05 — Initial: the checks moved out of the handlers unchanged (codebase analysis
 *     2026-11-03, decision 2 of 2026-11-05).
 */
import { routeText } from '../utils/uri-decode.js';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { gatePeer, type PeerCapability } from '../services/federation-record/peer-gate.js';
import { verifySaleRequest, verifyRequestWithKey } from '../services/package-grants/package-sale-auth.js';
import { isSellerFor } from '../services/packages/sale/package-sellers.js';
import { error } from '../middleware/envelope.js';
import { verify } from './keypair.js';
import type { PqSignedRequest } from './pq-request.js';
import { pqPeerRefusal } from '../services/federation/pq-peer.js';
import { homeAttestationRefusal, type HomeAttestation } from '../services/federation/home-attestation.js';
import { memberRequestRefusal } from '../services/federation/network/hub-requests.js';
import { connectRequestRefusal, type ConnectingMember } from '../services/federation/network/member.js';
import { crossConnectRefusal } from '../services/federation/network/agreement-member.js';
import type { HubMember, HubNetwork } from '../services/federation/network/store.js';
import { accountNoticeRefusal, type AccountNoticeAction } from '../services/federation/member-account/notice.js';
import { memberActRefusal, receiptQueryRefusal, type CheckedAct, type ReceiptQuery } from '../services/federation-acts/act.js';
import { accountAskRefusal, type CheckedAccountAsk } from '../services/home-link/account-access.js';
import { folderRequestRefusal } from '../services/folder-share/wire.js';
import type { AccountAsk } from '../services/home-link-record/account-contract.js';
import { membershipNoticeRefusal, type MembershipNotice } from '../services/federation/member-act/memberships.js';
import { personMoveRefusal, type MoveMessage } from '../services/identity-record/move-wire.js';
import { agreementMessageRefusal, type AgreementMessage } from '../services/federation/network/agreement-hub.js';
import { handoverJoinRefusal, type HandoverJoin } from '../services/federation/network/agreement-handover.js';
import { relayRequestRefusal, type RelayedFrom } from '../services/federation-intake/relay-receive.js';
import { memberGrantRefusal, type MemberGrantAsker } from '../services/federation/network/relay-attachments.js';
import type { ActBody } from '../services/federation/member-act/wire.js';
import { holderGate, type HolderCtx } from '../services/federation/publications/holder-ops.js';
import { noticeRefusal, type CheckedNotice } from '../services/federation/publications/follower.js';
import { mirrorProof, type MirrorProof } from '../services/site/mirror-proof.js';

/** A refusal a door gives before or around the signature: its status, code, sentence and details. */
export interface Refusal { status: number; code: string; message: string; details?: unknown }

/** A verified federation peer: the peer, and the text and signature that verified. */
export interface FederationPeer { peer: PeerInfo; signed: string; signature: string }

export interface FederationPeerOptions {
    config: AimeatConfig;
    peers: Map<string, PeerInfo>;
    /** Where a peer's ML-DSA-65 key is pinned on its first verified post-quantum signature (services/federation/pq-peer.ts). */
    storage: Pick<Storage, 'saveFederationPeer'>;
    /** What the door refuses before it looks at the peer (a missing field, the feature off), or null. */
    before?: (req: Request) => Refusal | null;
    /** The node the request says it comes from. */
    node: (req: Request) => unknown;
    /** The capability the door requires of the peer (gatePeer), or null for an active peer with a key. */
    capability: PeerCapability | null;
    /** The peer statuses the door admits instead of 'active' (settlement admits 'depeering'). */
    acceptStatuses?: readonly string[];
    /** A 'depeering' peer passes only inside a grace whose end is stored and not over (peer-gate.ts). */
    graceRequired?: boolean;
    /** A refusal for this admitted peer before the signature is read (a link that carries no sign-in), or null. */
    admit?: (peer: PeerInfo, req: Request) => Refusal | null;
    /** The signature the request carries; the body's `signature` when left out. */
    signature?: (req: Request) => unknown;
    /**
     * The 401 sentence for a request with no signature. `absent` refuses a falsy signature, `not-text`
     * anything that is not a non-empty string. Left out when `before` already refuses one.
     */
    unsigned?: { message: string; when: 'absent' | 'not-text' };
    /** A refusal after the unsigned check and before the signature (a door that checks its time window first), or null. */
    fresh?: (peer: PeerInfo, req: Request) => Refusal | null;
    /** The exact text the peer signed. */
    signed: (req: Request) => string;
    /** The 401 UNAUTHORIZED sentence when the signature does not verify. */
    forged: string;
    /** Called when the signature does not verify, for a door that logs it. */
    onForged?: (req: Request) => void;
    /** A request with no signature passes on to the next route with this path (the operator's twin of the door). */
    unsignedPassesOn?: boolean;
}

/** A 400 INVALID_INPUT refusal, the answer of a door whose body lacks what it needs. */
export const badInput = (message: string): Refusal => ({ status: 400, code: 'INVALID_INPUT', message });

/** The body of a request, or an empty object. */
export const bodyOf = (req: Request): Record<string, unknown> => (req.body ?? {}) as Record<string, unknown>;

/**
 * The text a door signs when it is the JSON of body fields in a fixed order: `signedJson('source_node',
 * 'message', 'timestamp')` is `JSON.stringify({ source_node, message, timestamp })` of the body, a field
 * the body lacks left out as JSON.stringify leaves out undefined.
 */
export const signedJson = (...fields: string[]) => (req: Request): string => {
    const b = bodyOf(req);
    return JSON.stringify(Object.fromEntries(fields.map(f => [f, b[f]])));
};

/** What a strategy answers: the principal, null once it has sent the refusal, or 'next-route'. */
export type Verdict<T> = T | null | 'next-route';

const send = (res: Response, config: AimeatConfig, r: Refusal): null => {
    res.status(r.status).json(r.details !== undefined ? error(config.nodeId, r.code, r.message, r.status, r.details) : error(config.nodeId, r.code, r.message));
    return null;
};

/** A federation peer's signed message (was the first lines of each inbound federation handler). */
export const federationPeer = (o: FederationPeerOptions) => async (req: Request, res: Response): Promise<Verdict<FederationPeer>> => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const signature = o.signature ? o.signature(req) : body.signature;
    if (o.unsignedPassesOn && typeof signature !== 'string') return 'next-route';
    const early = o.before?.(req);
    if (early) return send(res, o.config, early);
    const gate = gatePeer(o.peers, o.node(req), o.capability, o.acceptStatuses ? { acceptStatuses: o.acceptStatuses, graceRequired: o.graceRequired } : undefined);
    if (!gate.ok) return send(res, o.config, gate);
    const refused = o.admit?.(gate.peer, req);
    if (refused) return send(res, o.config, refused);
    if (o.unsigned && (o.unsigned.when === 'absent' ? !signature : typeof signature !== 'string' || !signature)) {
        return send(res, o.config, { status: 401, code: 'UNAUTHORIZED', message: o.unsigned.message });
    }
    const late = o.fresh?.(gate.peer, req);
    if (late) return send(res, o.config, late);
    const signed = o.signed(req);
    if (!await verify(gate.peer.publicKey, signed, signature as string)) {
        o.onForged?.(req);
        return send(res, o.config, { status: 401, code: 'UNAUTHORIZED', message: o.forged });
    }
    // The post-quantum half, after the Ed25519 one: verified when present, pinned from the first one,
    // and required once pinned (services/federation/pq-peer.ts).
    const pq = await pqPeerRefusal(req as PqSignedRequest, gate.peer, { storage: o.storage });
    if (pq) {
        o.onForged?.(req);
        return send(res, o.config, pq);
    }
    return { peer: gate.peer, signed, signature: signature as string };
};

/** A seller node of a package on this repository. */
export interface PackageSeller { author: string; seller: string; groupId: string }

type PackageDeps = { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> };
const NOT_A_REPOSITORY: Refusal = { status: 404, code: 'NOT_A_REPOSITORY', message: 'This node does not serve packages as a repository.' };

/** The package's author, when the signed request comes from one of the author's seller nodes (was sellerAct() in routes/package-sales.ts). */
export const packageSeller = ({ config, storage, peers }: PackageDeps) => async (req: Request, res: Response): Promise<Verdict<PackageSeller>> => {
    if (!config.packageRepository) return send(res, config, NOT_A_REPOSITORY);
    const body = req.method === 'PUT' ? req.body : undefined;
    const who = await verifySaleRequest(req.headers, peers, config.nodeId, req.method, req.originalUrl, body);
    if (!who.ok) return send(res, config, who);
    const groupId = routeText(req.params.groupId);
    const pkg = (await storage.listVersions(groupId, 1, 0)).versions[0];
    if (!pkg || !(await isSellerFor(storage, pkg.author, who.nodeId))) {
        // One answer for "no such package" and "not your seller", so a node that is nobody's seller
        // learns nothing about which private packages exist here.
        return send(res, config, {
            status: 403, code: 'NOT_A_SELLER',
            message: 'Your node does not sell this package here. The package\'s author names the nodes that sell it.',
            details: { node_id: who.nodeId, group_id: groupId, tool: 'aimeat_package_sellers' },
        });
    }
    return { author: pkg.author, seller: who.nodeId, groupId };
};

/** A visitor vouched for by their home node: the peer that signed, and what it signed. */
export interface HomeAttested { peer: PeerInfo; attestation: HomeAttestation }

/**
 * A visitor's attestation from their home node (services/federation/home-attestation.ts
 * homeAttestationRefusal, the one verifier). Its answers are never cached.
 */
export const homeAttestation = ({ config, peers }: { config: AimeatConfig; peers: Map<string, PeerInfo> | undefined }) => async (req: Request, res: Response): Promise<Verdict<HomeAttested>> => {
    res.setHeader('Cache-Control', 'no-store');
    const body = bodyOf(req);
    const checked = await homeAttestationRefusal(config, peers, body.attestation, body.signature);
    if (!checked.ok) return send(res, config, checked);
    return { peer: checked.peer, attestation: checked.attestation };
};

/** A member of a network this node runs as hub, by its signed request. */
export interface NetworkMember { network: HubNetwork; member: HubMember }

/**
 * A member node's request to the hub of its network (services/federation/network/hub-requests.ts
 * memberRequestRefusal, the one verifier). The network is the route's :id. Never cached. `expired`: the
 * route also takes a member whose credential ran out (leave and renew only).
 */
export const networkMember = ({ storage, config, peers, expired }: { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> | undefined; expired?: true }) => async (req: Request, res: Response): Promise<Verdict<NetworkMember>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await memberRequestRefusal(storage, config, peers, String(req.params.id ?? ''), req.headers, expired ? { expired } : {});
    if (!checked.ok) return send(res, config, checked);
    return { network: checked.network, member: checked.member };
};

/**
 * Another member of a network this node belongs to, showing its credential in a request signed with
 * the key it names (services/federation/network/member.ts connectRequestRefusal, the one verifier).
 */
export const networkConnect = ({ storage, config, peers }: { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> }) => async (req: Request, res: Response): Promise<Verdict<ConnectingMember>> => {
    res.setHeader('Cache-Control', 'no-store');
    const body = bodyOf(req);
    // Across a network agreement (federation phase 4, 4.4): the credential is the partner network's.
    const checked = typeof body.agreement === 'string'
      ? await crossConnectRefusal({ storage, config, peers }, req.headers, body)
      : await connectRequestRefusal({ storage, config, peers }, req.headers, body);
    if (!checked.ok) return send(res, config, checked);
    return { membership: checked.membership, rules: checked.rules, credential: checked.credential, ...(checked.agreement ? { agreement: checked.agreement } : {}) };
};

/** A peer's notice about the account of one of its own people. */
export interface AccountNotice { ghii: string; action: AccountNoticeAction; homeNode: string; accountCreatedAt?: string }

/**
 * An active peer's signed notice (services/federation/member-account/notice.ts accountNoticeRefusal,
 * the one verifier): the GHII it names is a person of the signing node. Never cached.
 */
export const accountNotice = ({ config, peers }: { config: AimeatConfig; peers: Map<string, PeerInfo> | undefined }) => async (req: Request, res: Response): Promise<Verdict<AccountNotice>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await accountNoticeRefusal(config, peers, req.headers, bodyOf(req));
    if (!checked.ok) return send(res, config, checked);
    return checked.notice;
};

/**
 * A home node's forwarded tool call of its own person (services/federation-acts/act.ts
 * memberActRefusal, the one verifier): signed over the call, for a person with a member account here
 * that the signing node manages. The body was validated by the route first. Never cached.
 */
export const memberAct = ({ config, storage, peers }: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> | undefined }) => async (req: Request, res: Response): Promise<Verdict<CheckedAct>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await memberActRefusal({ config, storage, peers }, req.headers, req.body as ActBody);
    if (!checked.ok) return send(res, config, checked);
    return checked.act;
};

/** A home's signed question how a call it forwarded here ended (act.ts receiptQueryRefusal, the one verifier). Never cached. */
export const memberActReceipt = ({ config, peers }: { config: AimeatConfig; peers: Map<string, PeerInfo> | undefined }) => async (req: Request, res: Response): Promise<Verdict<ReceiptQuery>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await receiptQueryRefusal({ config, peers }, req.headers, req.body as { request_id: string });
    if (!checked.ok) return send(res, config, checked);
    return checked.query;
};

/** A home computer's signed question about the permission of one of its accounts (home-link/account-access.ts, the one verifier). Never cached. */
export const homeAccount = ({ config, peers }: { config: AimeatConfig; peers: Map<string, PeerInfo> | undefined }) => async (req: Request, res: Response): Promise<Verdict<CheckedAccountAsk>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await accountAskRefusal({ config, peers }, req.headers, req.body as AccountAsk);
    if (!checked.ok) return send(res, config, checked);
    return checked.asked;
};

/** A signed question about the shared folders of a home computer, or its word that they changed (folder-share/wire.ts, the one verifier). Never cached. */
export const sharedFolders = ({ config, storage, peers, from }: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> | undefined; from: 'joined' | 'home' }) => async (req: Request, res: Response): Promise<Verdict<PeerInfo>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await folderRequestRefusal({ config, storage, peers }, req.headers, req.originalUrl, from);
    if (!checked.ok) return send(res, config, checked);
    return checked.peer;
};

/** An active peer's signed list of the organisms one of this node's people is a member of there. */
export const membershipNotice = ({ config, peers }: { config: AimeatConfig; peers: Map<string, PeerInfo> | undefined }) => async (req: Request, res: Response): Promise<Verdict<MembershipNotice>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await membershipNoticeRefusal(config, peers, req.headers, bodyOf(req));
    if (!checked.ok) return send(res, config, checked);
    return checked.notice;
};

/** A peer's message of a home move, signed over its kind, request id and body (services/identity-record/move-wire.ts). */
export const personMove = ({ config, peers }: { config: AimeatConfig; peers: Map<string, PeerInfo> | undefined }) => async (req: Request, res: Response): Promise<Verdict<MoveMessage>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await personMoveRefusal(config, peers, req.headers, bodyOf(req));
    if (!checked.ok) return send(res, config, checked);
    return checked.message;
};

/** Another hub's message of a network agreement (services/federation/network/agreement-hub.ts). */
export const networkAgreement = ({ config, storage }: { config: AimeatConfig; storage: Storage }) => async (req: Request, res: Response): Promise<Verdict<AgreementMessage>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await agreementMessageRefusal({ storage, config }, req.headers, bodyOf(req));
    if (!checked.ok) return send(res, config, checked);
    return checked.message;
};

/** A member of a handed-over network joining this hub's network (services/federation/network/agreement-handover.ts). */
export const networkHandover = ({ config, storage }: { config: AimeatConfig; storage: Storage }) => async (req: Request, res: Response): Promise<Verdict<HandoverJoin>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await handoverJoinRefusal({ storage, config }, req.headers, bodyOf(req));
    if (!checked.ok) return send(res, config, checked);
    return checked.join;
};

/** The hub of a network this node is in, handing it a relayed envelope (relay-receive.ts relayRequestRefusal, the one verifier). */
export const networkRelay = ({ config, storage }: { config: AimeatConfig; storage: Storage }) => async (req: Request, res: Response): Promise<Verdict<RelayedFrom>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await relayRequestRefusal(storage, config, req.headers, req.body);
    if (!checked.ok) return send(res, config, checked);
    return { membership: checked.membership };
};

/** A member of a shared network asking for an attachment's download (relay-attachments.ts memberGrantRefusal, the one verifier). */
export const networkMemberGrant = ({ config, storage, peers }: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> }) => async (req: Request, res: Response): Promise<Verdict<MemberGrantAsker>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await memberGrantRefusal(storage, config, req.headers, req.body, peers);
    if (!checked.ok) return send(res, config, checked);
    return { sourceNode: checked.sourceNode, network: checked.network };
};

/**
 * The holder of a use-right credential of one of this node's publications (services/federation/
 * publications/holder-ops.ts holderGate, the one verifier): the chain is this node's and live, it covers
 * the route's publication, and the request is signed with the key its last link names.
 */
export const publicationHolder = ({ config, storage }: { config: AimeatConfig; storage: Storage }) => async (req: Request, res: Response): Promise<Verdict<HolderCtx>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await holderGate({ storage, config }, {
        owner: String(req.params.owner ?? ''), id: String(req.params.id ?? ''), headers: req.headers,
        method: req.method, path: req.originalUrl, body: bodyOf(req) as { credential?: unknown },
    });
    if (!checked.ok) return send(res, config, checked);
    return checked;
};

/** What a checked notice reaches: the follows whose publisher signed it. */
export type PublicationNotice = CheckedNotice;

/** A publisher's signed change notice (services/federation/publications/follower.ts noticeRefusal). */
export const publicationNotice = ({ config, storage }: { config: AimeatConfig; storage: Storage }) => async (req: Request, res: Response): Promise<Verdict<PublicationNotice>> => {
    res.setHeader('Cache-Control', 'no-store');
    const checked = await noticeRefusal({ storage, config }, (bodyOf(req) as { notice?: unknown }).notice);
    if (!checked.ok) return send(res, config, checked);
    return checked.notice;
};

/** A node that holds the key its claim names. */
export interface PackageClaimant { nodeId: string; publicKey: string }

/**
 * A node signing with the key its body names: a claim code redeemed at a repository (was the start of
 * POST /v1/federation/package-claims/:groupId), or, with `anyNode`, a place's package purchase at a
 * selling node (routes/packages/place-purchases.ts), which needs no repository role.
 */
export const packageClaimant = ({ config, purpose, anyNode }: { config: AimeatConfig; purpose: string; anyNode?: boolean }) => async (req: Request, res: Response): Promise<Verdict<PackageClaimant>> => {
    if (!anyNode && !config.packageRepository) return send(res, config, NOT_A_REPOSITORY);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const publicKey = typeof body.public_key === 'string' ? body.public_key : '';
    const who = await verifyRequestWithKey(req.headers, publicKey, purpose, config.nodeId, req.method, req.originalUrl, req.body);
    if (!who.ok) return send(res, config, who);
    if (who.nodeId !== (typeof body.node_id === 'string' ? body.node_id : '')) {
        return send(res, config, { status: 400, code: 'INVALID_INPUT', message: 'node_id is the node that signs the request.' });
    }
    return { nodeId: who.nodeId, publicKey };
};

/**
 * A node that mirrors this node's site (services/site/mirror-proof.ts, the one verifier). It sends no
 * refusal: a caller that proves nothing reads the public portal, and the principal carries the reason.
 * The answer differs by caller, so no cache keeps it.
 */
export const siteMirror = ({ config, peers }: { config: AimeatConfig; peers: Map<string, PeerInfo> | undefined }) => async (req: Request, res: Response): Promise<Verdict<MirrorProof>> => {
    res.setHeader('Cache-Control', 'no-store');
    return mirrorProof(req.headers, peers, config.nodeId, typeof req.query.since === 'string' ? req.query.since : '');
};
