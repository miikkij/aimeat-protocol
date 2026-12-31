/**
 * @file src/auth/credential-strategies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The credentials that are not a node session, verified in the auth layer instead of in
 *   each handler (codebase analysis 2026-11-03, item B8; security-architecture.md finding 7).
 *
 *   A route that takes such a credential declares it in its middleware chain:
 *
 *     router.post('/dsp/2025-1/negotiations/request', acceptCredential('dsp-participant', { storage, config, process: 'negotiation' }), handler)
 *
 *   The strategy reads the request, verifies the credential with the one verifier its kind has, and
 *   either puts the typed principal on the request (`req.credential`, read with credentialOf()) and
 *   calls next(), or sends the refusal and ends the request. The handler no longer verifies anything.
 *
 *   SAME ANSWERS AS BEFORE. Each strategy is the helper its routes called first in their handler,
 *   moved here unchanged: the same verifier, the same status, the same body, the same log line. The
 *   middleware sits where the call was, after the route's body validation, so a request that failed
 *   either check before fails the same one now. test/unit/credential-strategies-table.test.ts holds the
 *   answers of the code before this file existed and compares every row.
 *
 *   NEVER req.auth. A participant, a party or a platform is not a node session. These paths are left
 *   alone by the global auth middleware (takesDataspaceCredential, takesPartyToken), and a strategy
 *   neither reads nor sets req.auth.
 *
 *   THE KINDS OF ANOTHER NODE (a federation peer, a package seller or claimant) are in
 *   ./credential-strategies-node.ts; the registry below names them like the others.
 * @structure CredentialPrincipals · StrategyOptions · acceptCredential(kind, options) · credentialOf(req, kind)
 * @usage
 *   router.get(path, acceptCredential('dsp-participant', { storage, config, process: 'catalog' }), (req, res) => {
 *     const participant = credentialOf(req, 'dsp-participant');
 *   });
 * @version-history
 *   2026-12-31 — 'site-mirror' (credential-strategies-node.ts): a node that mirrors this node's site.
 *   2026-12-24 — 'shared-folders' (credential-strategies-node.ts): the two ends of a home computer's link about its shared folders.
 *   2026-12-24 — A pickup code and a signing link sent through the node's own dispatch count to the
 *     caller's account (middleware/rate-limit.ts limitCallerOf; security review portion 53, F-b5e77c3180).
 *   2026-12-24 — 'home-account' (credential-strategies-node.ts): a home computer's question about the permission of one of its accounts.
 *   2026-12-23 — 'dsp-participant' takes the storage, where the used token ids are kept (security review
 *     portion 48, F-74f9dbe1da).
 *   2026-12-23 — 'member-act-receipt' (credential-strategies-node.ts): a home's question how its forwarded call ended
 *     (security review portion 46, F-e8f42fc428).
 *   2026-12-23 — 'network-member' takes `expired`, 'network-member-grant' the peers (security review portion 47).
 *   2026-12-22 — 'ucp-platform' says whether the request was signed (security review portion 34, F-74227e8da0).
 *   2026-12-23 — 'backup-computer': a computer the person approved to back up their account.
 *   2026-12-23 — 'report-mail-stop' (services/compliance-report/report-mail.ts): the stop link of a mailed
 *     compliance report, its token in the body or, for a one-click request, in the address.
 *   2026-12-16 — 'publication-holder' and 'publication-notice' (credential-strategies-node.ts, federation phase E).
 *   2026-12-14 — A UCP platform's signed request must name this node as its host (./own-host.ts), be
 *     signed within five minutes, and a request that changes state is taken once unless it carries an
 *     Idempotency-Key; a signed read may be repeated inside the window (F-0fbbd776e5).
 *   2026-12-15 — 'network-relay' and 'network-member-grant' (credential-strategies-node.ts, federation phase 5.1).
 *   2026-12-14 — 'network-agreement' (credential-strategies-node.ts, federation phase 4, 4.4).
 *   2026-12-14 — 'person-move' (credential-strategies-node.ts, federation phase 4).
 *   2026-12-13 — 'member-act' and 'membership-notice' (credential-strategies-node.ts,
 *     services/federation/member-act/): a home node's forwarded call, and a member account's organisms.
 *   2026-12-13 — 'account-notice' (credential-strategies-node.ts, services/federation/member-account/notice.ts):
 *     a peer's notice about one of its own people's accounts.
 *   2026-12-13 — 'network-member' and 'network-connect' (credential-strategies-node.ts,
 *     services/federation/network/): a member's request to its hub, and a member's credential.
 *   2026-12-13 — 'home-attestation' (credential-strategies-node.ts, services/federation/home-attestation.ts):
 *     a visitor's attestation from their home node, in the body (decision 2026-12-13, P5).
 *   2026-12-11 — 'package-claimant' takes `anyNode`: a place's package purchase at a selling node, signed with
 *     the key its body names, as a claim is (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   v1.8.0 — 2026-12-05 — 'docsign-link' (services/docsign/email-link.ts): the one-time link of a signing
 *     request's email party; the request is the route's :id and the token the body's `token`.
 *   v1.8.0 — 2026-12-05 — 'booking-link' (services/company-public/booking-store.ts getPending): the
 *     one-time token of a booking's confirmation mail, in the body.
 *   v1.7.0 — 2026-12-02 — 'app-domains-task' (services/app-domains/cert-task.ts): the certificate task's
 *     bearer token, which routes/apps/app-domains.ts checked inside its own middleware.
 *   v1.6.0 — 2026-11-14 — 'secret-share-code' and 'secret-share-deposit' (services/secret-shares/): a
 *     share's pickup code and a request's deposit token, each with its one verifier.
 *   v1.5.0 — 2026-11-07 — 'receiver' (services/receivers/verify.ts): the route's :owner and :name and
 *     the key in the Authorization header.
 *   v1.4.0 — 2026-11-05 — 'intake-visitor', 'docsign-wallet', 'party-optional', and the kinds of another
 *     node ('federation-peer', 'package-seller', 'package-claimant'); a strategy may answer 'next-route'
 *     (codebase analysis 2026-11-03, decision 2 of 2026-11-05).
 *   v1.3.0 — 2026-11-04 — 'ucp-platform' and 'ucp-platform-signed': a UCP platform on the guest
 *     checkout, and ucpRawBody (codebase analysis 2026-11-03, item B8).
 *   v1.2.0 — 2026-11-04 — 'app-party': a person registered to one app (codebase analysis 2026-11-03, item B8).
 *   v1.1.0 — 2026-11-04 — 'party': an outside party on /v1/parties/me* (codebase analysis 2026-11-03, item B8).
 *   v1.0.0 — 2026-11-04 — Initial: the Dataspace Protocol participant (codebase analysis 2026-11-03, item B8).
 */
import type { Request, Response, NextFunction } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CredentialKind } from './credential-kinds.js';
import { error } from '../middleware/envelope.js';
import { verifyDspRequest, type Participant } from '../services/dataspace/verifier.js';
import { catalogError, negotiationError, transferError } from '../services/dataspace-record/contract.js';
import { partyCredentialOf, verifyParty, type PartyContext } from '../services/parties/verify.js';
import { appPartyFromRequest, type AppPartyCtx } from '../services/app-parties/service.js';
import { parseUcpAgent, platformProfile } from '../services/ucp/platform-profile.js';
import { verifyMessage, signatureRecent, spendUcpSignature } from '../services/ucp/http-signatures.js';
import { isOwnHost } from './own-host.js';
import { visitorThread, type VisitorThread } from '../services/intake/visitor-thread.js';
import { walletSessionFor, openWalletSessionByState, type WalletSession } from '../services/docsign/eudi.js';
import { DocsignError } from '../services/docsign/records.js';
import { openSigningLink, type OpenedLink } from '../services/docsign/email-link.js';
import { taskTokenOk } from '../services/app-domains/cert-task.js';
import { verifyReceiverRequest, type ReceiverContext } from '../services/receivers/verify.js';
import { verifyCode, verifyComputer, type ApprovalRef, type ComputerContext } from '../services/backup-computers/ops.js';
import { verifyShareCode } from '../services/secret-shares/pickup.js';
import { limitCallerOf } from '../middleware/rate-limit.js';
import { verifyDepositToken } from '../services/secret-shares/service.js';
import { getPending, type PendingBooking } from '../services/company-public/booking-store.js';
import { recipientOfStopToken } from '../services/compliance-report/report-mail.js';
import { logger } from '../utils/logger.js';
import {
    federationPeer, packageSeller, packageClaimant, homeAttestation, networkMember, networkConnect, accountNotice,
    memberAct, memberActReceipt, homeAccount, sharedFolders, membershipNotice, personMove, networkAgreement, networkHandover, networkRelay, networkMemberGrant,
    publicationHolder, publicationNotice, siteMirror, type PublicationNotice,
    type FederationPeer, type FederationPeerOptions, type PackageSeller, type PackageClaimant, type HomeAttested, type Verdict,
    type NetworkMember, type AccountNotice,
} from './credential-strategies-node.js';
import type { CheckedAct, ReceiptQuery } from '../services/federation-acts/act.js';
import type { CheckedAccountAsk } from '../services/home-link/account-access.js';
import type { HolderCtx } from '../services/federation/publications/holder-ops.js';
import type { MoveMessage } from '../services/identity-record/move-wire.js';
import type { AgreementMessage } from '../services/federation/network/agreement-hub.js';
import type { HandoverJoin } from '../services/federation/network/agreement-handover.js';
import type { RelayedFrom } from '../services/federation-intake/relay-receive.js';
import type { MemberGrantAsker } from '../services/federation/network/relay-attachments.js';
import type { MembershipNotice } from '../services/federation/member-act/memberships.js';
import type { ConnectingMember } from '../services/federation/network/member.js';
import type { MirrorProof } from '../services/site/mirror-proof.js';

/** The principal each kind puts on the request. */
export interface CredentialPrincipals {
    'dsp-participant': Participant;
    party: PartyContext;
    'app-party': AppPartyCtx;
    'ucp-platform': UcpPlatform;
    'ucp-platform-signed': UcpPlatform;
    'intake-visitor': VisitorThread;
    'docsign-wallet': WalletSession;
    /** `party` is null for a buyer who presented no party credential. */
    'party-optional': { party: PartyContext | null };
    'federation-peer': FederationPeer;
    'package-seller': PackageSeller;
    'package-claimant': PackageClaimant;
    receiver: ReceiverContext;
    'backup-computer': ComputerContext;
    'backup-computer-code': ApprovalRef;
    'secret-share-code': { shareId: string };
    'secret-share-deposit': { shareId: string };
    'app-domains-task': { task: true };
    'docsign-link': OpenedLink;
    /** The token and the booking request it opens, as read before the handler takes it out. */
    'booking-link': { token: string; pending: PendingBooking };
    /** The address on the compliance report's mailing list that the token belongs to, by its id. */
    'report-mail-stop': { id: string };
    /** The home peer that signed, and the attestation it signed for this node. */
    'home-attestation': HomeAttested;
    /** The hub's network and the member that signed. */
    'network-member': NetworkMember;
    /** This node's membership, its rules, and the credential the other member showed. */
    'network-connect': ConnectingMember;
    /** The peer's person and what happened to their account. */
    'account-notice': AccountNotice;
    /** The home node's forwarded call, the peer and the member account it runs for. */
    'member-act': CheckedAct;
    /** The home that asks how a call it forwarded here ended, and the call's request id. */
    'member-act-receipt': ReceiptQuery;
    /** A home computer's question about the permission of one of its accounts. */
    'home-account': CheckedAccountAsk;
    /** The other end of a home computer's link: the AIMEAT it joined, or the joined computer. */
    'shared-folders': FederationPeer['peer'];
    /** A peer's list of one of this node's people's organisms there. */
    'membership-notice': MembershipNotice;
    /** A peer's message of a home move. */
    'person-move': MoveMessage;
    /** Another hub's message of a network agreement. */
    'network-agreement': AgreementMessage;
    /** A member of a handed-over network joining this hub's network. */
    'network-handover': HandoverJoin;
    /** The hub that handed an envelope to this member, and this node's membership of its network. */
    'network-relay': RelayedFrom;
    /** The member node that asks for an attachment's download, and the network it showed. */
    'network-member-grant': MemberGrantAsker;
    /** The checked chain, the publication and its holder. */
    'publication-holder': HolderCtx;
    /** The follows of the publication the notice names. */
    'publication-notice': PublicationNotice;
    /** The mirror that signed, or why the caller is none: the feed's public part is answered either way. */
    'site-mirror': MirrorProof;
}

/** A UCP platform: the profile its UCP-Agent header names, whose keys verified the signature when one was sent. */
/** `signed`: the request proved it is this platform's. Without it the profile is only what the request says. */
export interface UcpPlatform { profileUrl: string; signed: boolean }

/** What each kind's strategy is built with at the route. */
export interface StrategyOptions {
    /** `process` picks the DSP error body: a catalog error, or a negotiation or transfer error naming the :pid. */
    'dsp-participant': { storage: Storage; config: AimeatConfig; process: 'catalog' | 'negotiation' | 'transfer' };
    party: { storage: Storage; config: AimeatConfig };
    /** The app is the route's :owner and :filename. */
    'app-party': { storage: Storage; config: AimeatConfig };
    'ucp-platform': { config: AimeatConfig };
    'ucp-platform-signed': { config: AimeatConfig };
    /** The form is the route's :org, :ws and :formId; the token is the body's `token`. */
    'intake-visitor': { storage: Storage; config: AimeatConfig };
    /**
     * What the wallet presents: `session` the :session alone (the request object), `document` the
     * :session and its :token, `state` the :session and the form's state, `by-state` the form's state alone.
     */
    'docsign-wallet': { config: AimeatConfig; proof: 'session' | 'document' | 'state' | 'by-state' };
    'party-optional': { storage: Storage; config: AimeatConfig };
    'federation-peer': FederationPeerOptions;
    'package-seller': { storage: Storage; config: AimeatConfig; peers: FederationPeerOptions['peers'] };
    'package-claimant': { config: AimeatConfig; purpose: string; anyNode?: boolean };
    /** The receiver is the route's :owner and :name; the key is the Authorization header's. */
    receiver: { storage: Storage; config: AimeatConfig };
    'backup-computer': { storage: Storage; config: AimeatConfig };
    'backup-computer-code': { storage: Storage; config: AimeatConfig };
    /** The share is the route's :id; the code is the body's `code` or `code_verifier`. */
    'secret-share-code': { storage: Storage; config: AimeatConfig };
    /** The request is the route's :id; the token is the body's `token`. */
    'secret-share-deposit': { storage: Storage; config: AimeatConfig };
    /** The token is the Authorization header's bearer token. */
    'app-domains-task': { config: AimeatConfig };
    /** The request is the route's :id; the token is the body's `token`. */
    'docsign-link': { storage: Storage; config: AimeatConfig };
    /** The token is the body's `token`. */
    'booking-link': { config: AimeatConfig };
    /** The token is the body's `token`, or the address's `token` in a one-click request. */
    'report-mail-stop': { storage: Storage; config: AimeatConfig };
    /** The attestation and signature are the body's. */
    'home-attestation': { config: AimeatConfig; peers: FederationPeerOptions['peers'] | undefined };
    /** The network is the route's :id; `expired` also takes a member whose credential ran out (leave, renew). */
    'network-member': { storage: Storage; config: AimeatConfig; peers: FederationPeerOptions['peers'] | undefined; expired?: true };
    /** The network and the credential are the body's. */
    'network-connect': { storage: Storage; config: AimeatConfig; peers: FederationPeerOptions['peers'] };
    /** The GHII and the action are the body's. */
    'account-notice': { config: AimeatConfig; peers: FederationPeerOptions['peers'] | undefined };
    'member-act': { config: AimeatConfig; storage: Storage; peers: FederationPeerOptions['peers'] | undefined };
    'member-act-receipt': { config: AimeatConfig; peers: FederationPeerOptions['peers'] | undefined };
    'home-account': { config: AimeatConfig; peers: FederationPeerOptions['peers'] | undefined };
    'shared-folders': { config: AimeatConfig; storage: Storage; peers: FederationPeerOptions['peers'] | undefined; from: 'joined' | 'home' };
    'membership-notice': { config: AimeatConfig; peers: FederationPeerOptions['peers'] | undefined };
    'person-move': { config: AimeatConfig; peers: FederationPeerOptions['peers'] | undefined };
    'network-agreement': { config: AimeatConfig; storage: Storage };
    'network-handover': { config: AimeatConfig; storage: Storage };
    'network-relay': { config: AimeatConfig; storage: Storage };
    'network-member-grant': { config: AimeatConfig; storage: Storage; peers: FederationPeerOptions['peers'] };
    /** The publication is the route's :owner and :id. */
    'publication-holder': { config: AimeatConfig; storage: Storage };
    'publication-notice': { config: AimeatConfig; storage: Storage };
    /** The moment the feed is asked from is the query's `since`. */
    'site-mirror': { config: AimeatConfig; peers: FederationPeerOptions['peers'] | undefined };
}

/** A principal on the request, tagged with its kind. */
export type AcceptedCredential = { [K in CredentialKind]: { kind: K; principal: CredentialPrincipals[K] } }[CredentialKind];

declare global {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Express {
        interface Request {
            /** Set by acceptCredential() when the route's declared credential verified. */
            credential?: AcceptedCredential;
        }
    }
}

/**
 * Verifies one request: the principal, null when the refusal has been sent, or 'next-route' when the
 * request is for the next route with the same path (a federation door's operator twin).
 */
type Verify<K extends CredentialKind> = (req: Request, res: Response) => Promise<Verdict<CredentialPrincipals[K]>>;
type Strategy<K extends CredentialKind> = (options: StrategyOptions[K]) => Verify<K>;

/** The Dataspace Protocol participant (was participantOf() in routes/dsp/index.ts). */
const dspParticipant: Strategy<'dsp-participant'> = ({ storage, config, process }) => async (req, res) => {
    const v = await verifyDspRequest(config, req.headers.authorization, { storage });
    if (v.ok) return v.participant;
    logger.info('dataspace: a DSP request was refused its credential', { path: req.path, reason: v.reason });
    const pid = String(req.params.pid ?? '');
    res.status(401).json(process === 'catalog'
        ? catalogError('UNAUTHORIZED', v.reason)
        : process === 'negotiation' ? negotiationError(pid, '', 'UNAUTHORIZED', v.reason) : transferError(pid, '', 'UNAUTHORIZED', v.reason));
    return null;
};

/** An outside party of an owner (was partyOf() in routes/parties.ts). */
const outsideParty: Strategy<'party'> = (deps) => async (req, res) => {
    const cred = partyCredentialOf(req);
    if (!cred) {
        res.status(401).json(error(deps.config.nodeId, 'AUTH_REQUIRED', 'Sign in with the name and the key the owner gave you.', undefined, {
            basic_user: '<owner>/<party name>', basic_password: 'the party key', token_endpoint: '/v1/parties/token',
        }));
        return null;
    }
    const v = await verifyParty(deps, cred);
    if (!v.ok) { res.status(v.status).json(error(deps.config.nodeId, v.code, v.message)); return null; }
    return v.ctx;
};

/**
 * A person registered to the app the route names, without an account (was partyOf() in
 * routes/app-parties.ts). An admitted request is marked private, no-store, as it was there.
 */
const appParty: Strategy<'app-party'> = (deps) => async (req, res) => {
    const ref = { owner: String(req.params.owner ?? ''), filename: String(req.params.filename ?? '') };
    const v = await appPartyFromRequest(deps, ref, req);
    if (!v.ok) { res.status(v.status).json(error(deps.config.nodeId, v.code, v.message)); return null; }
    res.setHeader('Cache-Control', 'private, no-store');
    return v.ctx;
};

/** The raw body as it arrived, for the digest a UCP signature covers (server.ts keeps it on /ucp/ paths). */
export function ucpRawBody(req: Request): Buffer | null {
    const r = (req as Request & { rawBody?: Buffer }).rawBody;
    if (Buffer.isBuffer(r)) return r;
    return req.body && Object.keys(req.body as object).length ? Buffer.from(JSON.stringify(req.body)) : null;
}

/**
 * A UCP 2026-08-25 platform (was platformOf() in routes/ucp-checkout.ts): the profile UCP-Agent names,
 * after the signature, when the request has one, checked out against that profile's keys. `mustSign`
 * refuses an unsigned request. The checkout's own switch is read first, as it was: with commerce off
 * every endpoint answers 503 whatever the request carries. Answers are UCP protocol errors, `{ code, content }`.
 */
const ucpPlatform = (mustSign: boolean) => ({ config }: { config: AimeatConfig }): ((req: Request, res: Response) => Promise<UcpPlatform | null>) => {
    // Read once when the route is built, as the router did.
    const allowHttp = config.baseUrl.startsWith('http://');
    return async (req, res) => {
        const protocolError = (status: number, code: string, content: string): null => { res.status(status).json({ code, content }); return null; };
        if (!config.commerceEnabled) return protocolError(503, 'unavailable', 'Checkout is switched off on this node.');
        const profileUrl = parseUcpAgent(req.get('ucp-agent'), allowHttp);
        if (!profileUrl) return protocolError(400, 'invalid_profile_url', 'UCP-Agent must name the platform profile: profile="https://…".');
        const signed = req.get('signature-input') !== undefined || req.get('signature') !== undefined;
        if (!signed && mustSign) return protocolError(401, 'signature_missing', 'This request must be signed by the platform (RFC 9421).');
        if (signed) {
            const profile = await platformProfile(profileUrl);
            if (!profile) return protocolError(424, 'profile_unreachable', 'The platform profile could not be fetched to check the signature.');
            const headers: Record<string, string | undefined> = {};
            for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
            const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
            const message = { method: req.method, url, headers };
            const r = verifyMessage(message, ucpRawBody(req), profile.keys);
            if (!r.ok) return protocolError(r.code === 'digest_mismatch' || r.code === 'algorithm_unsupported' ? 400 : 401, r.code, 'The request signature did not verify.');
            // @authority is read from the Host header the sender wrote, so a request signed for another
            // business verified here when it was sent with that business's Host. It must name this node.
            if (!isOwnHost(req.get('host'), config)) return protocolError(401, 'signature_invalid', 'The request was signed for another host than this node. Sign it for the address this node publishes in /.well-known/ucp.');
            // A signature counts within five minutes of its `created` time, and a request that changes
            // state counts once. A read (GET, HEAD) may come again inside the window: an Ed25519
            // signature over the same read in the same second is the same bytes, a platform retries
            // reads, and a repeat gives only what the first read gave. A write that carries an
            // Idempotency-Key (which the signature covers) may come again too: the checkout's
            // idempotency answers a repeat with the stored answer and runs nothing a second time.
            if (!signatureRecent(headers['signature-input'])) return protocolError(401, 'signature_expired', 'The signature\'s created time is missing or more than five minutes from now. Sign each request when it is sent.');
            const changesState = req.method !== 'GET' && req.method !== 'HEAD';
            if (changesState && !headers['idempotency-key'] && !await spendUcpSignature(headers.signature ?? '', headers['signature-input'])) {
                return protocolError(401, 'signature_replayed', 'This signed request was already received. Sign each request anew, or send an Idempotency-Key to repeat one.');
            }
        }
        return { profileUrl, signed };
    };
};

/**
 * A visitor's conversation through a public intake form (was the first lines of thread/read and
 * thread/forget in routes/organisms/intake-thread.ts): one 404 for an unknown form, a form that takes
 * no conversation, a token that opens nothing and another form's conversation.
 */
const intakeVisitor: Strategy<'intake-visitor'> = ({ storage, config }) => async (req, res) => {
    const at = { org: String(req.params.org ?? ''), ws: String(req.params.ws ?? ''), formId: String(req.params.formId ?? '') };
    const opened = await visitorThread(storage, config.nodeId, at, ((req.body ?? {}) as Record<string, unknown>).token);
    if (opened) return opened;
    res.status(404).json(error(config.nodeId, 'THREAD_NOT_FOUND', 'No conversation opens with this token.', 404));
    return null;
};

/**
 * An EU Digital Identity Wallet in a signing session (was the first lines of walletRequestObject,
 * walletDocument, receiveWalletResponse and the by-state answer in routes/docsign-wallet.ts). Answered
 * as the routes answer a DocsignError.
 */
const docsignWallet: Strategy<'docsign-wallet'> = ({ config, proof }) => async (req, res) => {
    const form = (req.body ?? {}) as Record<string, unknown>;
    if (proof === 'by-state') {
        const s = openWalletSessionByState(form);
        if (!s) res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No open wallet session has that state.'));
        return s;
    }
    try {
        return walletSessionFor(String(req.params.session ?? ''), proof === 'document'
            ? { kind: 'document', token: String(req.params.token ?? '') }
            : proof === 'state' ? { kind: 'state', form } : { kind: 'open' });
    } catch (err) {
        if (err instanceof DocsignError) res.status(err.status).json(error(config.nodeId, err.code, err.message));
        else res.status(500).json(error(config.nodeId, 'DOCSIGN_ERROR', err instanceof Error ? err.message : String(err)));
        return null;
    }
};

/**
 * An outside party buying again, or a buyer with none (was the start of POST
 * /v1/exchange/offerings/:id/buy): a party credential that names no live party is refused as on the
 * party's own doors, and a request with none passes with `party: null`.
 */
const partyOptional: Strategy<'party-optional'> = (deps) => async (req, res) => {
    const cred = partyCredentialOf(req);
    if (!cred) return { party: null };
    const v = await verifyParty(deps, cred);
    if (!v.ok) { res.status(v.status).json(error(deps.config.nodeId, v.code, v.message)); return null; }
    return { party: v.ctx };
};

/** An outside program's key for one receiver (services/receivers/verify.ts, the one verifier). */
const receiverKey: Strategy<'receiver'> = deps => async (req, res) => {
    const v = await verifyReceiverRequest(deps, {
        authorization: req.headers.authorization,
        owner: String(req.params.owner ?? ''),
        name: String(req.params.name ?? ''),
        keyInAddress: typeof req.query?.key === 'string' || typeof req.query?.token === 'string',
        method: req.method,
    });
    if (v.ok) return v.ctx;
    if (v.status === 401) res.set('WWW-Authenticate', 'Bearer realm="receiver"');
    res.status(v.status).json(error(deps.config.nodeId, v.code, v.message));
    return null;
};

/** An approved computer's key for the backup of one account (services/backup-computers/ops.ts, the one verifier). */
const backupComputer: Strategy<'backup-computer'> = deps => async (req, res) => {
    const v = await verifyComputer(deps, {
        authorization: req.headers.authorization, owner: String(req.params.owner ?? ''), id: String(req.params.id ?? ''),
    });
    if (v.ok) return v.ctx;
    if (v.status === 401) res.set('WWW-Authenticate', 'Bearer realm="backup-computer"');
    res.status(v.status).json(error(deps.config.nodeId, v.code, v.message));
    return null;
};

/** A secret share's pickup code (services/secret-shares/pickup.ts verifyShareCode, the one verifier). */
const secretShareCode: Strategy<'secret-share-code'> = deps => async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const offered = typeof body.code === 'string' ? body.code : typeof body.code_verifier === 'string' ? body.code_verifier : '';
    const v = await verifyShareCode(deps, String(req.params.id ?? ''), offered, limitCallerOf(req), null);
    if (v.ok) return { shareId: v.share.id };
    res.status(v.status).json(error(deps.config.nodeId, v.code, v.message));
    return null;
};

/** A secret request's deposit token (services/secret-shares/service.ts verifyDepositToken, the one verifier). */
const secretShareDeposit: Strategy<'secret-share-deposit'> = deps => async (req, res) => {
    const token = (req.body as Record<string, unknown> | undefined)?.token;
    const share = await verifyDepositToken(deps, String(req.params.id ?? ''), typeof token === 'string' ? token : '');
    if (share) return { shareId: share.id };
    res.status(404).json(error(deps.config.nodeId, 'NOT_FOUND', 'No such secret request, or the link is not valid.'));
    return null;
};

/**
 * The certificate task's bearer token (services/app-domains/cert-task.ts taskTokenOk, the one verifier).
 * Its answers are never cached, and without the token the route answers as if it did not exist.
 */
const appDomainsTask: Strategy<'app-domains-task'> = deps => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (taskTokenOk(deps.config, req.get('authorization'))) return { task: true };
    res.status(404).json(error(deps.config.nodeId, 'NOT_FOUND', 'Not found'));
    return null;
};

/**
 * The one-time link of a signing request's email party (services/docsign/email-link.ts openSigningLink,
 * the one verifier). Its answers are never cached.
 */
const docsignLink: Strategy<'docsign-link'> = deps => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = (req.body as Record<string, unknown> | undefined)?.token;
    const from = limitCallerOf(req);
    const opened = await openSigningLink(deps, String(req.params.id ?? ''), typeof token === 'string' ? token : '', from.account ?? from.address ?? '');
    if (opened.ok) return opened.link;
    res.status(opened.status).json(error(deps.config.nodeId, opened.code, opened.message));
    return null;
};

/**
 * A booking's confirmation link (services/company-public/booking-store.ts getPending, the one
 * verifier). The answer is never cached, and every token that opens nothing answers the same 404.
 */
const bookingLink: Strategy<'booking-link'> = ({ config }) => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = (req.body as Record<string, unknown> | undefined)?.token;
    const pending = await getPending(token);
    if (pending && typeof token === 'string') return { token, pending };
    res.status(404).json(error(config.nodeId, 'LINK_NOT_VALID', 'This link is not valid any more. Ask for the booking again.'));
    return null;
};

/** The one-time code of a computer's approval, with the verifier only its maker has (the same file). */
const backupComputerCode: Strategy<'backup-computer-code'> = deps => async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const v = await verifyCode(deps, { owner: String(req.params.owner ?? ''), id: String(req.params.id ?? '') }, {
        code: typeof body.code === 'string' ? body.code : '',
        code_verifier: typeof body.code_verifier === 'string' ? body.code_verifier : '',
    });
    if (v.ok) return v.ctx;
    res.status(v.status).json(error(deps.config.nodeId, v.code, v.message));
    return null;
};

/**
 * The stop link of a mailed compliance report (services/compliance-report/report-mail.ts, the one verifier).
 * A mail program's one-click request carries the token in the address (RFC 8058), the page in the body.
 */
const reportMailStop: Strategy<'report-mail-stop'> = (deps) => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const recipient = await recipientOfStopToken(deps, (req.body as Record<string, unknown> | undefined)?.token ?? req.query.token);
    if (recipient) return recipient;
    res.status(404).json(error(deps.config.nodeId, 'LINK_NOT_VALID', 'This link stops nothing: the address does not get the report any more.'));
    return null;
};

const STRATEGIES: { [K in CredentialKind]: Strategy<K> } = {
    'report-mail-stop': reportMailStop,
    'docsign-link': docsignLink,
    receiver: receiverKey,
    'backup-computer': backupComputer,
    'backup-computer-code': backupComputerCode,
    'booking-link': bookingLink,
    'home-attestation': homeAttestation,
    'network-member': networkMember,
    'network-connect': networkConnect,
    'account-notice': accountNotice,
    'member-act': memberAct,
    'member-act-receipt': memberActReceipt,
    'home-account': homeAccount,
    'shared-folders': sharedFolders,
    'membership-notice': membershipNotice,
    'person-move': personMove,
    'network-agreement': networkAgreement,
    'network-handover': networkHandover,
    'network-relay': networkRelay,
    'network-member-grant': networkMemberGrant,
    'publication-holder': publicationHolder,
    'publication-notice': publicationNotice,
    'site-mirror': siteMirror,
    'app-domains-task': appDomainsTask,
    'secret-share-code': secretShareCode,
    'secret-share-deposit': secretShareDeposit,
    'dsp-participant': dspParticipant,
    party: outsideParty,
    'app-party': appParty,
    'ucp-platform': ucpPlatform(false),
    'ucp-platform-signed': ucpPlatform(true),
    'intake-visitor': intakeVisitor,
    'docsign-wallet': docsignWallet,
    'party-optional': partyOptional,
    'federation-peer': federationPeer,
    'package-seller': packageSeller,
    'package-claimant': packageClaimant,
};

/**
 * The middleware that admits a request carrying a verified credential of `kind`. A refusal is sent by
 * the strategy and the chain stops; a verifier that throws reaches the error handler as the same throw
 * from the handler did.
 */
export function acceptCredential<K extends CredentialKind>(kind: K, options: StrategyOptions[K]) {
    const verify = (STRATEGIES[kind] as Strategy<K>)(options);
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const principal = await verify(req, res);
        if (principal === null) return;
        if (principal === 'next-route') { next('route'); return; }
        req.credential = { kind, principal } as AcceptedCredential;
        next();
    };
}

/**
 * The principal acceptCredential(kind) put on this request. Throws when the route declared no such
 * strategy: that is a wiring mistake in the route file, and a 500 is the right answer to it.
 */
export function credentialOf<K extends CredentialKind>(req: Request, kind: K): CredentialPrincipals[K] {
    const c = req.credential;
    if (!c || c.kind !== kind) throw new Error(`credentialOf: this route declares no acceptCredential('${kind}')`);
    return c.principal as CredentialPrincipals[K];
}
