/**
 * @file src/auth/credential-kinds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The credential kinds a route can declare with acceptCredential()
 *   (./credential-strategies.ts), as data: what each credential is, and whether the strategy also lets
 *   through a request that carries none. A leaf with no imports, because the door inventory
 *   (scripts/inventory/principals.ts) reads it to decide which callers a declared door admits, and a
 *   script must not load the services a strategy calls.
 *
 *   `admitsNoCredential` is the honest half of the ratchet in check:open-writes: a door whose strategy
 *   admits a request with no credential is still a door that takes no credential, so it keeps its
 *   written reason in security/open-write-exemptions.json. Only a strategy that refuses a missing
 *   credential takes the door off that list.
 * @structure CREDENTIAL_KINDS · CredentialKind
 * @usage import { CREDENTIAL_KINDS, type CredentialKind } from './credential-kinds.js';
 * @version-history
 *   2026-12-31 — 'site-mirror': a node that mirrors this node's site, signing its request for the feed.
 *   2026-12-24 — 'shared-folders': the two ends of a home computer's shared folders ask each other, signed.
 *   2026-12-23 — 'publication-holder' names the ML-DSA-65 signature and 'publication-notice' its time limit (portion 47).
 *   2026-12-23 — 'network-member' names the member's signature over the whole request and the expired membership that
 *     may renew and leave (portion 47).
 *   2026-12-23 — 'backup-computer': a computer the person approved to back up their account.
 *   2026-12-23 — 'report-mail-stop': the token in the stop link of a mailed compliance report.
 *   2026-12-16 — 'publication-holder' and 'publication-notice': a use-right credential's holder asking a publisher, and the
 *     publisher's change notice to a following node (federation phase E).
 *   2026-12-15 — 'network-member-grant': a member of a shared network asking for a message attachment's download (phase 5.1).
 *   2026-12-15 — 'network-relay': a network's hub handing this member an envelope from another member (federation phase 5.1).
 *   2026-12-14 — 'network-handover': a member of a handed-over network joining (federation phase 4, 4.5).
 *   2026-12-14 — 'network-agreement': another hub's signed message of a network agreement (federation phase 4, 4.4).
 *   2026-12-14 — 'person-move': a peer's signed message of a home move (federation phase 4, 4.2).
 *   2026-12-13 — 'member-act' and 'membership-notice': a home node's forwarded tool call of its own person,
 *     and a peer's list of one of this node's people's organisms there (federation phase 3).
 *   2026-12-13 — 'account-notice': a peer's signed notice that one of its own people's accounts was erased,
 *     closed or opened again (federation phase 2, member accounts).
 *   2026-12-13 — 'network-member' and 'network-connect': a member's signed request to its network's hub,
 *     and a member's hub-signed credential shown to another member (federation phase 1).
 *   2026-12-12 — 'secret-share-code' says what the share's wrong-code count does now: it slows each check and
 *     the right code still opens the share; the address's 429 is unchanged (X-407c1294ba).
 *   2026-12-11 — 'package-claimant' takes `anyNode`: a place's package purchase at a selling node, signed with
 *     the key its body names, as a claim is (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   v1.6.0 — 2026-12-13 — 'home-attestation': a visitor's attestation from their home node, the federated
 *     sign-in that carries no password (decision 2026-12-13, P5).
 *   v1.5.0 — 2026-12-05 — 'docsign-link': the one-time link of a signing request's email party (NextGen 2026-12 #10).
 *   v1.5.0 — 2026-12-05 — 'booking-link': the one-time token in a booking's confirmation mail
 *     (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 *   v1.4.0 — 2026-12-02 — 'app-domains-task': the certificate task's bearer token on /v1/app-domains/task.
 *   v1.3.1 — 2026-11-15 — The 'party-optional' and 'federation-peer' texts say endpoint, not door.
 *   v1.3.0 — 2026-11-14 — 'secret-share-code' and 'secret-share-deposit': a secret share's pickup code
 *     and a secret request's deposit token.
 *   v1.2.1 — 2026-11-08 — The 'receiver' kind's text says incoming webhook and API key; the kind keeps
 *     its name (secaudit2026nov08b round 15b).
 *   v1.2.0 — 2026-11-07 — 'receiver': an outside program's key for one receiver of an owner
 *     (wish-vastaanottimet-receivers-ulkopuolinen-ohjelma-kirjoittaa-yht).
 *   v1.1.0 — 2026-11-05 — 'intake-visitor', 'docsign-wallet', 'party-optional', 'federation-peer',
 *     'package-seller', 'package-claimant' (codebase analysis 2026-11-03, decision 2 of 2026-11-05).
 *   v1.0.0 — 2026-11-04 — Initial (codebase analysis 2026-11-03, item B8).
 */

export interface CredentialKindInfo {
    /** What the caller presents, in one sentence, for the inventory and the exemption reasons. */
    credential: string;
    /** True when the strategy lets a request with no credential of this kind through to the handler. */
    admitsNoCredential: boolean;
}

export const CREDENTIAL_KINDS = {
    'dsp-participant': {
        credential: 'A Dataspace Protocol participant: a DCP self-issued token verified against the participant\'s did:web, '
            + 'or one of the operator\'s static tokens (services/dataspace/verifier.ts). No credential is 401.',
        admitsNoCredential: false,
    },
    party: {
        credential: 'An outside party of an owner: HTTP Basic <owner>/<party name> with the party key, or a party token from '
            + 'POST /v1/parties/token (services/parties/verify.ts). No credential is 401, a stopped party 403.',
        admitsNoCredential: false,
    },
    'app-party': {
        credential: 'A person registered to one app without an account: the app party token from the app\'s sign-in link, '
            + 'checked for this app, its epoch, the party\'s status, the node setting and the Origin '
            + '(services/app-parties/service.ts appPartyFromRequest). No credential is 401.',
        admitsNoCredential: false,
    },
    'ucp-platform': {
        credential: 'A UCP 2026-08-25 platform buying for a person with no account: UCP-Agent names its profile, and a '
            + 'request signed under RFC 9421 is verified against that profile\'s keys. An unsigned request is taken, '
            + 'because UCP lets a business keep checkout open; the checkout id and its bound profile decide the rest.',
        admitsNoCredential: true,
    },
    'ucp-platform-signed': {
        credential: 'A UCP 2026-08-25 platform that must prove itself: UCP-Agent names its profile and the request is '
            + 'signed under RFC 9421 with a key of that profile. Unsigned is 401.',
        admitsNoCredential: false,
    },
    'intake-visitor': {
        credential: 'A visitor with no account in a conversation through a public intake form: the token the node gave '
            + 'when the conversation started, in the body, opening that conversation of that form and no other '
            + '(services/intake/visitor-thread.ts). No token, or one that opens nothing, is 404 THREAD_NOT_FOUND.',
        admitsNoCredential: false,
    },
    'docsign-wallet': {
        credential: 'An EU Digital Identity Wallet in a signing session: the 128-bit wallet session id only the person who '
            + 'started it was given, with the document token or the session state the request object named '
            + '(services/docsign/eudi.ts). An unknown session or a wrong token is 404, a wrong state 400.',
        admitsNoCredential: false,
    },
    'party-optional': {
        credential: 'An outside party buying again, when it presents its credential (the same as \'party\'): a credential '
            + 'that names no live party is refused as there, and a request with none is taken, because buying with '
            + 'no account is what the endpoint is for.',
        admitsNoCredential: true,
    },
    'federation-peer': {
        credential: 'A peer node of this node: active, entitled to the endpoint\'s capability, its key on file '
            + '(services/federation-record/peer-gate.ts), and an Ed25519 signature by that key over the exact text the endpoint '
            + 'signs, always verified. A missing or unknown peer is 403, a missing or forged signature 401.',
        admitsNoCredential: false,
    },
    'package-seller': {
        credential: 'A seller node of a package on this repository: a request signed by an active peer over its method, '
            + 'path and body (services/package-grants/package-sale-auth.ts), from a node the package\'s author names a '
            + 'seller. Unsigned is 401, a node that sells nothing here 403.',
        admitsNoCredential: false,
    },
    receiver: {
        credential: 'An outside program writing through an incoming webhook of an owner (the credential kind `receiver`): '
            + 'its API key as Authorization: Bearer aimeat_rcv_… for the route\'s :owner and :name, compared with the '
            + 'webhook\'s stored SHA-256 in constant time (services/receivers/verify.ts). No API key, a wrong API key and '
            + 'no such webhook are the same 401; an API key in the address is 400; a paused, stopped, expired or '
            + 'unapproved webhook 403; incoming webhooks switched off 503.',
        admitsNoCredential: false,
    },
    'backup-computer': {
        credential: 'A computer the account holder approved to back up their account: its key as Authorization: Bearer '
            + 'aimeat_bkp_… for the route\'s :owner and :id, compared by its SHA-256 in constant time '
            + '(services/backup-computers/ops.ts verifyComputer). It opens the backup endpoints of that account and no '
            + 'other. No key, a wrong key and a removed computer are the same 401; a deactivated account 403.',
        admitsNoCredential: false,
    },
    'backup-computer-code': {
        credential: 'The one-time code of an approval to back up an account, with the code_verifier only the program that '
            + 'asked for it has (services/backup-computers/ops.ts verifyCode). It is spent by the write that makes the '
            + 'computer\'s key and works for five minutes. A wrong, spent or expired code is one 404.',
        admitsNoCredential: false,
    },
    'package-claimant': {
        credential: 'A node signing with the key its own body names, by the node its body names: a package claim code '
            + 'redeemed at a repository, or a place buying a package at a selling node (services/package-grants/package-sale-auth.ts '
            + 'verifyRequestWithKey). Unsigned is 401.',
        admitsNoCredential: false,
    },
    'secret-share-code': {
        credential: 'A holder of a secret share\'s pickup code: the code in the body\'s `code` (or `code_verifier` for an '
            + 'end-to-end share), compared as an HMAC under the node key for the route\'s :id (services/secret-shares/pickup.ts '
            + 'verifyShareCode). No code and an unknown share are 404, a wrong code 403, ten wrong codes from one address in 15 '
            + 'minutes 429 to that address; past ten wrong codes on the share each check waits and the right code still opens it.',
        admitsNoCredential: false,
    },
    'secret-share-deposit': {
        credential: 'A holder of a secret request\'s deposit link: the token in the body\'s `token`, compared as an HMAC under '
            + 'the node key for the route\'s :id (services/secret-shares/service.ts verifyDepositToken). No token, a wrong one '
            + 'and an unknown request are the same 404.',
        admitsNoCredential: false,
    },
    'docsign-link': {
        credential: 'A party with no account accepting a signing request (a customer accepting a quote): the one-time '
            + 'token of the link mailed to their address, in the body\'s `token`, compared by its SHA-256 for the route\'s '
            + ':id (services/docsign/email-link.ts openSigningLink). No token, a wrong one, a used or expired link and an '
            + 'unknown or closed request are the same 404 LINK_NOT_VALID; ten wrong tokens per request or address in 15 '
            + 'minutes 429.',
        admitsNoCredential: false,
    },
    'app-domains-task': {
        credential: 'The server\'s certificate task for apps on their own domains: the bearer token set in '
            + 'app_domains.task_token, compared in constant time (services/app-domains/cert-task.ts taskTokenOk). '
            + 'No token, a wrong one and a node with no token set are the same 404.',
        admitsNoCredential: false,
    },
    'booking-link': {
        credential: 'A person with no account confirming a booking: the 32-byte one-time token from the mail the node '
            + 'sent to the address they gave, in the body\'s `token`. It opens the one booking request stored under it '
            + '(services/company-public/booking-store.ts getPending), which is sealed under the token and deleted on '
            + 'first use or when its time runs out. No token, a used one, an expired one and an unknown one are the same '
            + '404 LINK_NOT_VALID.',
        admitsNoCredential: false,
    },
    'report-mail-stop': {
        credential: 'A reader of the mailed compliance report stopping the mails, often a person with no account: the '
            + '32-byte token of their address, from the link in the mail, in the body\'s `token` or the address\'s '
            + '`token` (an RFC 8058 one-click request). It names the one address on the operator\'s list '
            + '(services/compliance-report/report-mail.ts recipientOfStopToken) and opens nothing but its removal. No token, '
            + 'an unknown one and one of an address already removed are the same 404 LINK_NOT_VALID.',
        admitsNoCredential: false,
    },
    'home-attestation': {
        credential: 'A visitor from another node: the attestation their home node signed for this node after they signed in '
            + 'there, the JSON text and its Ed25519 signature in the body, verified against the key this node pinned for '
            + 'that peer, naming this node as audience, unexpired and taken once (services/federation/home-attestation.ts '
            + 'homeAttestationRefusal). The node\'s federated sign-in policy and the peer\'s switch are asked first. None, '
            + 'a forged one, another node\'s, an expired one and a second one are refused before anything is minted.',
        admitsNoCredential: false,
    },
    'network-member': {
        credential: 'A member node of a network this node runs as hub: a request signed with the node key it was admitted '
            + 'with (x-source-node, x-timestamp, x-audience, x-nonce, x-signature over the network id, and the ML-DSA-65 '
            + 'request signature once pinned), checked against the key recorded with its live credential '
            + '(services/federation/network/hub-requests.ts memberRequestRefusal). x-request-signature covers the method, '
            + 'the path and the body too, and is required from a member that has sent it once. A node whose credentials '
            + 'were all withdrawn or ran out, an unknown network and a bad signature are refused; the leave and renew '
            + 'routes also take one whose credential ran out.',
        admitsNoCredential: false,
    },
    'network-connect': {
        credential: 'A member node of a network this node belongs to: its membership credential, signed by the network\'s '
            + 'hub, in the body, checked against the hub key this node holds from its own membership, live (not expired, '
            + 'not withdrawn, of a role the rules still have), and a request signed with the node key the credential '
            + 'names (services/federation/network/member.ts connectRequestRefusal). Nothing is written before both checks.',
        admitsNoCredential: false,
    },
    'account-notice': {
        credential: 'An active peer of this node, telling it what happened to the account of one of the peer\'s own people: '
            + 'a request signed with the node key this node pinned for that peer (x-source-node, x-timestamp, x-audience, '
            + 'x-nonce, x-signature over the GHII and the action, and the ML-DSA-65 request signature once pinned), whose '
            + 'GHII names the signing node (services/federation/member-account/notice.ts accountNoticeRefusal). A node '
            + 'that is not an active peer, a GHII of another node and a bad signature are refused before anything is read.',
        admitsNoCredential: false,
    },
    'member-act': {
        credential: 'An active peer of this node forwarding one tool call of one of its own people: a request signed with the '
            + 'node key this node pinned for that peer (x-source-node, x-timestamp, x-audience, x-nonce, x-signature over the '
            + 'person, the acting agent, the scopes, the tool, the request id and the SHA-256 of the input, and the ML-DSA-65 '
            + 'request signature once pinned), for a person of the signing node who has a member account here that this peer '
            + 'manages and that is not closed, on a link that holds member accounts and sign-ins, and a tool that is forwarded '
            + '(services/federation-acts/act.ts memberActRefusal). Nothing is read or run before every check passes.',
        admitsNoCredential: false,
    },
    'member-act-receipt': {
        credential: 'An active peer of this node asking how a tool call it forwarded here ended: a request signed with the node '
            + 'key this node pinned for that peer, over the word receipt and the call\'s request id '
            + '(services/federation-acts/act.ts receiptQueryRefusal). It reads the record of a call that very peer sent '
            + 'and changes nothing.',
        admitsNoCredential: false,
    },
    'home-account': {
        credential: 'A person\'s home computer (a peer of tier home), asking how the permission of one of its own accounts to act in the '
            + 'joining account stands, or ending it: a request signed with the node key this node pinned for that computer, over the '
            + 'question, the home account and when it was made (services/home-link/account-access.ts accountAskRefusal). It reads and '
            + 'ends only the permission given to that very computer, and gives none.',
        admitsNoCredential: false,
    },
    'shared-folders': {
        credential: 'One end of a home computer\'s link asking the other about shared folders: the AIMEAT the computer joined asks for the '
            + 'list or a piece of a file, or the joined computer says that its folders changed. A request signed with the node key pinned '
            + 'for that end, over the address with its query and when it was made (services/folder-share/wire.ts folderRequestRefusal). '
            + 'A home computer answers only the AIMEAT it joined, and only what its person shares.',
        admitsNoCredential: false,
    },
    'person-move': {
        credential: 'An active peer of this node sending a message of a home move: a request signed with the node key this node pinned '
            + 'for that peer, over the message kind, its request id and the SHA-256 of its body (services/identity-record/move-wire.ts '
            + 'personMoveRefusal). What each message may change is checked by its handler: a move of one of this node\'s people '
            + 'only when that person confirms it here, a move here only when this node asked for it, a new log only from the '
            + 'home the person left.',
        admitsNoCredential: false,
    },
    'network-handover': {
        credential: 'A member of a network another hub handed over to one of this hub\'s networks, joining it: its membership of the '
            + 'handed-over network, signed by that network\'s hub with the key the agreement names, live and not withdrawn by that hub, '
            + 'in a request signed with the key the membership names (services/federation/network/agreement-handover.ts handoverJoinRefusal).',
        admitsNoCredential: false,
    },
    'network-relay': {
        credential: 'The hub of a network this node is a member of, handing it an envelope another member sent: a request signed '
            + 'with the hub\'s node key over the network and the envelope id, checked against the hub key this node pinned when it '
            + 'joined (services/federation-intake/relay-receive.ts relayRequestRefusal). The envelope is then checked by itself: '
            + 'the sender\'s membership credential signed by the hub and live, the envelope signed by the key it names, the roles '
            + 'allowing messages, inside five minutes and once (relay-envelope.ts openEnvelope). Nothing is written before both.',
        admitsNoCredential: false,
    },
    'publication-holder': {
        credential: 'The holder of a use-right credential of one of this node\'s publications: another node or an agent with its own '
            + 'key and no account here. The chain of signed credentials in the body, the first signed by this node, each next one by '
            + 'the holder of the one above it and no wider than it, none revoked or ended, covering the route\'s publication; and a '
            + 'request signed with the key the last one names, and with its ML-DSA-65 key as well once the holder has signed with '
            + 'that (services/federation/publications/holder-ops.ts holderGate). The publication is read after the chain is checked.',
        admitsNoCredential: false,
    },
    'publication-notice': {
        credential: 'A publisher\'s notice that a publication someone on this node follows changed, or that it is gone with its '
            + 'publisher\'s account: a document signed with the keys a follow here holds for that publisher, inside five minutes and '
            + 'once (services/federation/publications/follower.ts noticeRefusal). It carries no content; the node then pulls the '
            + 'changes with its own credential.',
        admitsNoCredential: false,
    },
    'network-member-grant': {
        credential: 'A member of a network this node is in, asking for the download of a file attached to a message that came '
            + 'through the hub: its membership credential in the body, signed by the hub with the key this node pinned, live, '
            + 'of a role the rules give messages with this node\'s, and a request signed with the node key it names over the '
            + 'network, the message, the file, its holder and the recipient (services/federation/network/relay-attachments.ts '
            + 'memberGrantRefusal). The grant itself is then the one a direct peer gets (services/message/attachment-grant.ts).',
        admitsNoCredential: false,
    },
    'network-agreement': {
        credential: 'Another hub sending a message of a network agreement: a request signed with its node key over the agreement id and '
            + 'the SHA-256 of the body (services/federation/network/agreement-hub.ts agreementMessageRefusal). A proposal is checked '
            + 'against the key on the card at the address it names, and waits for a person here; an answer or an ending against the key '
            + 'this hub read for the partner when the agreement began.',
        admitsNoCredential: false,
    },
    'membership-notice': {
        credential: 'An active peer of this node sending the organisms one of this node\'s people is an active member of '
            + 'there: a request signed with the node key this node pinned for that peer, over the GHII and the SHA-256 of the '
            + 'list (services/federation/member-act/memberships.ts membershipNoticeRefusal). It changes only that peer\'s own '
            + 'entry on the person\'s membership map.',
        admitsNoCredential: false,
    },
    'site-mirror': {
        credential: 'A node that mirrors this node\'s site, asking for the feed of its public portal: a request signed with the node '
            + 'key this node pinned for that active peer, over the purpose and the moment it asks from, on a link that may copy '
            + 'memory (services/site/mirror-proof.ts mirrorProof). A request with no proof, or with one that fails, is taken as '
            + 'an ordinary read of the public portal and gets no layout of the members\' pages.',
        admitsNoCredential: true,
    },
} as const satisfies Record<string, CredentialKindInfo>;

export type CredentialKind = keyof typeof CREDENTIAL_KINDS;

/** The kinds, for the inventory. */
export const CREDENTIAL_KIND_NAMES = Object.keys(CREDENTIAL_KINDS) as CredentialKind[];
