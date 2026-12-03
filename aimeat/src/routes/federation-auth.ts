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
 * @version-history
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
import { hasNodeAuthConsent, linkCarriesSignIn } from '../services/federation/auth-consent.js';
import { federationAuthPayload } from '../services/federation/auth-payload.js';
import { checkPassword, checkSecondFactor } from '../services/password-check.js';
import { sign } from '../auth/keypair.js';
import { signedMessageRefusalOnNode, audienceRefusal, pinnedRefusal, federationPeerProofPin } from '../services/signed-node-request.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { logger } from '../utils/logger.js';
import { passwordSignInRefusal, passwordWayInRefusal, twoStepCovers, TWO_STEP_SETUP_REQUIRED } from '../services/sign-in-policy.js';
import { twoStepArmed } from '../services/passkeys.js';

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

    return router;
}
