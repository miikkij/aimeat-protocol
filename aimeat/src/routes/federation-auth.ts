/**
 * @file federation-auth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation authentication endpoint -- allows remote nodes to verify
 *   credentials for users who have their home identity on this node. A requesting
 *   node sends the username + password, and this node verifies them locally, checks
 *   for an auth consent granting the requesting node access, and returns a signed
 *   attestation that the remote node can use to issue a federated JWT.
 *
 *   The requesting node must be an active peer whose link can carry a sign-in, and it signs the
 *   request with its node key. The person's auth consent for that node is checked before the password,
 *   and a missing consent, a missing account and a wrong password get one answer. The password goes
 *   through services/password-check.ts, with the same per-account lock as the sign-in route, and an
 *   account with two-step sign-in needs its code here too.
 *
 *   POST /v1/federation/auth/attest is the way that carries no password: a person signed in on this
 *   node asks it to vouch for them to a peer, and gets an attestation signed for that peer alone
 *   (services/federation/home-attestation.ts), which the peer takes at POST /v1/ghii/login/federated.
 *   The verify endpoint answers only a peer inside the password-relay window (config/federation.ts
 *   passwordRelayAllowed); every other peer gets 403 PASSWORD_RELAY_CLOSED before a password is read.
 * @version-history
 *   2026-12-25 — The attest route's `back` is checked with isSameOriginPath, the one rule for a return
 *     path (security review portion 55).
 *   2026-12-20 — A comment only: the verify endpoint closes to every peer from 4.9.0, not 4.8.0
 *     (config/federation.ts PASSWORD_RELAY_REMOVED_IN).
 *   2026-12-14 — The attestation carries the person's persistent identifier (federation phase 4, 4.1).
 *   2026-12-13 — POST /v1/federation/auth/attest, and the verify endpoint closed to peers on 4.7.0 or
 *     newer and to every peer from 4.8.0 (decision 2026-12-13, P5).
 *   2026-11-05 -- The requesting node and its signature are verified by the 'federation-peer' credential strategy after the input checks, in the same order with the same refusals (codebase analysis 2026-11-03, decision 2 of 2026-11-05).
 *   2026-11-04 -- The single use of a signed verify request is spent in the node's storage (signedMessageRefusalOnNode), so another process refuses a replay too (codebase analysis 2026-11-03, HA stage 2).
 *   v1.6.0 -- 2026-11-02 -- The sign-in policy (services/sign-in-policy.ts): with password sign-in off
 *     the verify answers 403 PASSWORD_SIGN_IN_OFF before the consent or the password is read; under
 *     `operators` a non-operator gets the same answer after the password. A covered account with no
 *     TOTP gets 403 TWO_STEP_SETUP_REQUIRED instead of an attestation (IT review).
 *   v1.5.0 -- 2026-10-22 -- The consent predicate and the link's sign-in ceiling moved, unchanged, to
 *     services/federation-auth-consent.ts, which POST /v1/federation/memory/list and POST
 *     /v1/federation/replicate now read too (secaudit 2026-10 wave 3, v70 and v71).
 *   v1.4.2 -- 2026-10-21 -- Only an end time that is in the past ends an auth consent. An end time that
 *     does not parse is honoured, as before v1.4.1: no record asked for that refusal (authConsentEnded).
 *   v1.4.1 -- 2026-10-20 --An auth consent whose end time has passed is no consent: verify answers
 *     401 FEDERATION_AUTH_FAILED for it, whether or not the consent-expiry job has marked the row yet
 *     (secaudit 2026-10, federation-auth.ts:verify:auth-consent-expiry-unchecked).
 *   v1.4.0 -- 2026-10-10 -- A peer that has once sent a verified audience or delivery proof is refused a
 *     verify request without one, whatever AIMEAT_FEDERATION_AUDIENCE_REQUIRED says (pinnedRefusal;
 *     secaudit 2026-10-10 I21).
 *   v1.3.0 -- 2026-10-06 -- The verify request names this node as its audience (audienceRefusal;
 *     secaudit 2026-10 follow-up, A7).
 *   v1.2.1 -- 2026-10-06 -- A signed verify request passes once (signedMessageRefusal): the password is
 *     not signed, so a captured signature carried other passwords for five minutes (secaudit 2026-10
 *     follow-up, A7).
 *   v1.2.0 -- 2026-10-05 -- Hardened (secaudit 2026-10, D1; ruled by Jouni). Before, any caller
 *     could name any requesting_node in the body and test passwords with only a per-IP limit: no
 *     account lock, no second factor, no peer signature, and 401 for a wrong password against 403 for
 *     a right one without consent. Now: an active peer of a tier that may carry sign-in, a signature
 *     over services/federation-auth-payload.ts, consent before the password, one answer for every
 *     refusal before the password is known to be right, checkPassword() and checkSecondFactor().
 *   v1.1.0 -- 2026-08-23 -- A deactivated owner gets no attestation (BR-04): the home node is the
 *     only place that knows, so this is where cross-node deactivation holds.
 *   v1.0.0 -- 2026-05-20 -- Initial implementation (Federation Mesh Phase 3)
 */

import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import type { PeerInfo } from '../services/federation.js';
import { acceptCredential, credentialOf } from '../auth/credential-strategies.js';
import { badInput, bodyOf } from '../auth/credential-strategies-node.js';
import { hasNodeAuthConsent, linkCarriesSignIn, accountDisabledRefusal, signInConsentRefusal } from '../services/federation/auth-consent.js';
import { signHomeAttestation } from '../services/federation/home-attestation.js';
import { homeLogOf } from '../services/identity/person-store.js';
import { passwordRelayAllowed } from '../config/federation.js';
import { requireAuth } from '../auth/middleware.js';
import { requireOwnerPrincipal } from '../auth/account-security.js';
import { callerOf } from '../middleware/caller.js';
import { validateBody } from '../models/schemas.js';
import { z } from 'zod';
import { federationAuthPayload } from '../services/federation/auth-payload.js';
import { checkPassword, checkSecondFactor } from '../services/password-check.js';
import { sign } from '../auth/keypair.js';
import { signedMessageRefusalOnNode, audienceRefusal, pinnedRefusal, federationPeerProofPin } from '../services/signed-node-request.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { logger } from '../utils/logger.js';
import { isSameOriginPath } from '../utils/same-origin-path.js';
import { passwordSignInRefusal, passwordWayInRefusal, twoStepCovers, TWO_STEP_SETUP_REQUIRED } from '../services/sign-in-policy.js';
import { twoStepArmed } from '../services/passkeys.js';

/** POST /v1/federation/auth/attest: the node to sign in on, and a path on it to return to. */
const AttestBody = z.object({
    audience: z.string().min(3).max(64),
    back: z.string().max(512).optional(),
}).strict();

/** Moved to services/federation/auth-consent.ts (v1.5.0); exported here too for its existing importers. */
export { authConsentEnded } from '../services/federation/auth-consent.js';

export function federationAuthRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Router {
    const router = Router();

    /**
     * POST /v1/federation/auth/verify
     *
     * Called by a remote node when a user tries to log in as username@thisNode
     * on that remote node. Verifies the password locally and checks that the
     * user has granted an auth consent to the requesting node.
     *
     * Body: { username, password, requesting_node, timestamp, signature, totp_code?, backup_code? }
     * Returns: signed attestation on success
     */
    router.post('/v1/federation/auth/verify',
        rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs })),
        // --- The requesting node: an active peer whose link may carry a sign-in, signing this ---
        // Verified by the 'federation-peer' credential strategy after the input checks, before
        // anything about the person is read, so a caller that is not such a peer learns nothing
        // about any account here.
        acceptCredential('federation-peer', {
            config, peers, storage, capability: null, node: (req) => bodyOf(req).requesting_node,
            before: (req) => {
                const { username, password, requesting_node, timestamp } = bodyOf(req);
                // --- Input validation ---
                if (!username || typeof username !== 'string') return badInput('username is required');
                if (!password || typeof password !== 'string') return badInput('password is required');
                if (!requesting_node || typeof requesting_node !== 'string') return badInput('requesting_node is required');
                if (!timestamp || typeof timestamp !== 'string') return badInput('timestamp is required');
                // Reject requests with timestamps too far from now (5 minute window)
                const requestTime = new Date(timestamp).getTime();
                if (isNaN(requestTime) || Math.abs(Date.now() - requestTime) > 5 * 60 * 1000) {
                    return { status: 400, code: 'INVALID_TIMESTAMP', message: 'Request timestamp is too old or invalid' };
                }
                return null;
            },
            admit: (peer) => linkCarriesSignIn(peer) ? null : { status: 403, code: 'FEDERATION_AUTH_NOT_ALLOWED', message: 'This link does not allow sign-ins' },
            unsigned: { when: 'not-text', message: 'The request is not signed by the requesting node' },
            signed: (req) => {
                const { username, requesting_node, timestamp } = bodyOf(req) as Record<string, string>;
                return federationAuthPayload({ username, requesting_node, timestamp });
            },
            forged: 'The request is not signed by the requesting node',
        }),
        async (req, res) => {
            const { username, password, requesting_node, timestamp, totp_code, backup_code } = req.body ?? {};
            const { peer, signed: payload, signature } = credentialOf(req, 'federation-peer');
            // The password is not part of what is signed, so one captured signature could carry other
            // passwords for this person for five minutes: a signature carries one try (secaudit 2026-10
            // follow-up, A7). The window is checked again here, after the signature.
            // And it names this node as its audience, so a sign-in asked of another node does not pass here (A7).
            // A peer that has once sent the proof is held to it (pinnedRefusal; secaudit 2026-10-10 I21).
            const replayed = await pinnedRefusal(await federationPeerProofPin(storage, peer), req.body ?? {}, provenSince => audienceRefusal({
                signed: payload, audience: req.body?.audience, audienceSignature: req.body?.audience_signature,
                publicKey: peer.publicKey, thisNodeId: config.nodeId, required: config.federationAudienceRequired, provenSince,
            })) ?? await signedMessageRefusalOnNode(requesting_node, timestamp, signature);
            if (replayed) { res.status(replayed.status).json(error(config.nodeId, replayed.code, replayed.message)); return; }

            // The password relay holds only inside its window: a peer that signs attestations itself,
            // and every peer once the window closes, sends the person here to sign in instead. Refused
            // before the consent or the password is read (decision 2026-12-13, P5).
            if (!passwordRelayAllowed(peer.softwareVersion).allowed) {
                res.status(403).json(error(config.nodeId, 'PASSWORD_RELAY_CLOSED',
                    `${config.nodeId} no longer checks passwords another node sends. Send the person to sign in on ${config.nodeId}; it gives them an attestation signed for you (POST /v1/federation/auth/attest).`));
                return;
            }

            // Password sign-in policy (services/sign-in-policy.ts): with it off, this node vouches for
            // no password, before the person's consent or password is read.
            const passwordOff = passwordSignInRefusal(config);
            if (passwordOff) { res.status(passwordOff.status).json(error(config.nodeId, passwordOff.code, passwordOff.message)); return; }

            // One answer for a missing consent, a missing account and a wrong password: the caller
            // learns whether the password is right only together with a consent that lets it ask.
            const failed = () => res.status(401).json(error(config.nodeId, 'FEDERATION_AUTH_FAILED',
                'Sign-in failed. Check the password, and that your home server lets this server sign you in.'));

            // --- Check for auth consent, before the password ---
            // The user must have an active consent granting auth access to the requesting node.
            // Consent recipient format: "node:requesting-node-id", scope field: any (we check purpose).
            // Since findMatchingConsents uses memory key patterns (dataPattern) and accessor GAII,
            // and we need to check by node ID (not a real GAII), we query consents directly
            // and filter for auth-related consents targeting this node.
            const ghii = `${username.toLowerCase().trim()}@${config.nodeId}`;
            // A consent with an end time stops granting at that time. listConsents filters by status
            // only, and a row stays 'active' until the consent-expiry job runs (every ten minutes, and
            // not at all when the consent layer is off), so the end time is compared too, as
            // services/consent.ts does for its readers (secaudit 2026-10,
            // federation-auth.ts:verify:auth-consent-expiry-unchecked). An end time that does not
            // parse is honoured, as before (authConsentEnded). The predicate lives in
            // services/federation/auth-consent.ts, which the memory list and the replicate read too.
            const hasAuthConsent = await hasNodeAuthConsent(storage, ghii, requesting_node, new Date());
            if (!hasAuthConsent) {
                logger.info(`Federation auth denied: ${ghii} has no auth consent for node ${requesting_node}`);
                failed();
                return;
            }

            // --- Look up the GHII record, and the password with the account's lock ---
            const ghiiRecord = await storage.getGHII(ghii);
            if (!ghiiRecord) {
                logger.warn(`Federation auth: GHII not found: ${ghii} (requested by ${requesting_node})`);
                failed();
                return;
            }
            const pw = await checkPassword(storage, config, ghiiRecord, password);
            if (!pw.ok) {
                logger.warn(`Federation auth: ${pw.code} for ${ghii} (requested by ${requesting_node})`);
                // The lock is the account's own state and is said as such, as the sign-in route says it.
                if (pw.code === 'PASSWORD_LOCKED') res.status(pw.status).json(error(config.nodeId, pw.code, pw.message));
                else failed();
                return;
            }

            // Deactivated account (BR-04): this attestation is how the person signs in ELSEWHERE in
            // the federation, and the home node is the only place that knows they were switched off.
            // The remote-side middleware deliberately skips federated principals, so refusing here is
            // what makes deactivation hold across nodes. After the password check (no disclosure).
            const ownerRecord = await storage.getOwner(ghiiRecord.ownerName);
            if (ownerRecord?.disabledAt) {
                res.status(403).json(error(config.nodeId, 'ACCOUNT_DISABLED', 'This account has been deactivated'));
                return;
            }
            // `operators`: the role is read only after the password was right, and a non-operator gets
            // the answer `off` gives.
            const notForThisAccount = passwordWayInRefusal(config, ownerRecord);
            if (notForThisAccount) { res.status(notForThisAccount.status).json(error(config.nodeId, notForThisAccount.code, notForThisAccount.message)); return; }

            // --- The second factor, for an account with two-step sign-in ---
            // The requesting node passes on the code the person typed there. Without one the answer is
            // TOTP_REQUIRED, which that node hands back so its sign-in form asks for the code.
            const second = await checkSecondFactor(storage, config, ghiiRecord, { totp_code, backup_code });
            if (!second.ok) {
                res.status(second.status).json(error(config.nodeId, second.code, second.message));
                return;
            }
            // Required two-step sign-in: a covered account with no code app gets no attestation on
            // its password alone. The enrolment happens here, on the home node, at its own sign-in.
            if (!twoStepArmed(ghiiRecord) && twoStepCovers(config, ownerRecord)) {
                res.status(403).json(error(config.nodeId, TWO_STEP_SETUP_REQUIRED,
                    'Your home server requires two-step sign-in for this account. Sign in there once to set it up, then sign in here again.'));
                return;
            }

            // --- Build and sign the attestation ---
            const nodeKey = await storage.getNodeKey();
            if (!nodeKey) {
                res.status(500).json(error(config.nodeId, 'INTERNAL', 'Node keys not available'));
                return;
            }

            const now = new Date().toISOString();
            const attestation = {
                verified: true,
                ghii,
                display_name: ghiiRecord.displayName,
                home_node: config.nodeId,
                home_url: config.baseUrl,
                owner: ghiiRecord.ownerName,
                scopes: [],
                requesting_node,
                issued_at: now,
                expires_at: new Date(Date.now() + 3600 * 1000).toISOString(), // 1 hour
            };

            // Sign the attestation payload with the node's Ed25519 private key
            const attestationJson = JSON.stringify(attestation);
            const attestationSignature = await sign(nodeKey.privateKey, attestationJson);

            logger.info(`Federation auth success: ${ghii} verified for node ${requesting_node}`);

            res.json(success(config.nodeId, { ...attestation, signature: attestationSignature }));
        },
    );

    /**
     * POST /v1/federation/auth/attest
     *
     * A person signed in on this node asks it to vouch for them to the peer `audience`. The answer is
     * an attestation signed for that peer alone, valid for five minutes and once, and the address on
     * the peer that takes it. The password never leaves this node.
     *
     * Body: { audience, back? }   `back` is a path on the peer to return to after the sign-in.
     */
    router.post('/v1/federation/auth/attest',
        rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs })),
        requireAuth(),
        requireOwnerPrincipal('Signing you in on another node vouches for you as the account holder, so only you can ask for it. '
            + 'An agent needs the "account:security" permission, which the owner grants per agent.'),
        validateBody(AttestBody, config.nodeId),
        async (req, res) => {
            const audience = req.body?.audience;
            const back = req.body?.back;
            if (typeof audience !== 'string' || !/^(?=[a-z0-9-]{3,64}$)[a-z0-9]+(?:-[a-z0-9]+)+$/.test(audience)) {
                res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'audience is required: the node id of the node to sign in on.'));
                return;
            }
            // A path on the peer, never an address: the peer's own address comes from its peer record.
            if (back !== undefined && (!isSameOriginPath(back) || back.length > 512)) {
                res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'back must be a path on that node, starting with one slash.'));
                return;
            }
            const peer = peers.get(audience);
            if (!peer || peer.status !== 'active') {
                res.status(404).json(error(config.nodeId, 'PEER_NOT_FOUND', `${config.nodeId} has no active link to ${audience}, so it cannot sign you in there.`));
                return;
            }
            if (!linkCarriesSignIn(peer)) {
                res.status(403).json(error(config.nodeId, 'FEDERATION_AUTH_NOT_ALLOWED',
                    `${config.nodeId} does not allow sign-ins to ${audience}. Its operator turns on "Allow Federated Login" for ${audience} on the Federation page.`));
                return;
            }
            const caller = callerOf(req, config.nodeId, storage);
            const ghii = caller.ownerGhii;
            if (!await hasNodeAuthConsent(storage, ghii, audience, new Date())) {
                res.status(403).json(error(config.nodeId, 'CONSENT_REQUIRED', signInConsentRefusal(ghii, audience, config.nodeId), 403, {
                    consent: { data_pattern: '_identity', recipient: `node:${audience}`, scope: 'auth', purpose: 'federation_login' },
                }));
                return;
            }
            const disabled = await accountDisabledRefusal(storage, ghii, config.nodeId);
            if (disabled) { res.status(403).json(error(config.nodeId, disabled.code, disabled.message)); return; }
            const ghiiRecord = await storage.getGHII(ghii);
            if (!ghiiRecord) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Your account record was not found on this node.')); return; }

            // The persistent identifier goes into what this home signs, so the visited node finds the
            // person's member account by it (federation phase 4, services/identity/person-log.ts).
            const personId = (await homeLogOf(storage, config, ghiiRecord.ghii)).id;
            const signed = await signHomeAttestation(storage, config, { ghiiRecord, audience, personId });
            if (!signed) { res.status(500).json(error(config.nodeId, 'INTERNAL', 'Node keys not available')); return; }
            const fragment = new URLSearchParams({ fed: Buffer.from(signed.attestation).toString('base64url'), sig: signed.signature });
            if (typeof back === 'string') fragment.set('back', back);
            logger.info(`Federation auth: ${ghii} vouched for at ${audience}`);
            res.set('Cache-Control', 'no-store');
            res.json(success(config.nodeId, {
                attestation: signed.attestation,
                signature: signed.signature,
                expires_at: signed.expires_at,
                audience,
                // The peer's address from its peer record, which the operator approved.
                continue_url: `${peer.url.replace(/\/+$/, '')}/?auth_step=federated_signin#${fragment.toString()}`,
            }, [
                { description: 'Hand the attestation to the node it names (an API client posts it there)', method: 'POST', url: `${peer.url.replace(/\/+$/, '')}/v1/ghii/login/federated` },
            ]));
        },
    );

    return router;
}
