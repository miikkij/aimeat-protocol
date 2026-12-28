/**
 * @file src/routes/ghii/web-verify.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GHII web-registration + email/magic-link login routes: POST /v1/ghii/register-web,
 *   POST /v1/ghii/verify-email, POST /v1/ghii/magic-link, GET /v1/ghii/magic-link/verify. Extracted
 *   from src/routes/ghii.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-28 — An app agent that was not stored, its account erased meanwhile, leaves no note of its default
 *     permissions (services/agent/agent-limit.ts storeApprovedAgent; security review portion 87).
 *   2026-12-26 — A new account's name is asked of services/account-name/account-name.ts (registration.protect_names).
 *   2026-12-26 — The typed name is read by utils/login-identifier.ts readAccountName; the answers are
 *     unchanged (security review portion 76, coherence C9).
 *   2026-12-25 — A new app agent is stored while its account stands (services/account/late-write.ts;
 *     security review portion 58, F-041e263869).
 *   2026-12-25 — The proven address is linked in address books only while the account it was read for stands
 *     (security review portion 59, F-e8f33f27eb).
 *   2026-12-25 — The app agent's new key ends the sign-ins of the program that held the old one, through the
 *     shared cut (Jouni, 2026-12-25; security review, decisions of portions 53 and 54).
 *   2026-12-25 — The app agent's new key clears the old key's ML-DSA-65 pin, and its permissions are
 *     written over the stored list only (security review portion 53, C3). The emailed code is spent after
 *     the last refusal, in one conditional write (coherence remark 1).
 *   2026-12-24 — register-web keeps the address it gave, unproven, also when another account proved it, so
 *     the new account's profile does not tell (security review, item 37.4; Jouni, 2026-12-24).
 *   2026-12-22 — A new app agent waits until a removed one is cleared; until then the code and the link
 *     answer 503 RETRY and stay usable (services/agent/free-name.ts; security review portion 31, round 11).
 *   2026-12-15 — Both SIGN_IN_AT_HOME answers are refuseSignInAtHome(): one plain sentence that names
 *     the server to sign in on, with home_node and start_url in details; the JSON link's answer had
 *     no home. Same code and status.
 *   2026-12-15 — The emailed code (POST /v1/ghii/verify-email) and the JSON link answer 403
 *     SIGN_IN_AT_HOME and mint no app agent key for an account whose home is another node, as the
 *     password sign-in refuses it (coherence C1).
 *   2026-12-15 — POST /v1/ghii/register-web with an address another account proved answers 201 as a
 *     fresh registration does, in place of 409 EMAIL_TAKEN, which told anyone whether the address has
 *     an account. The account is made without the address, and the address holder is mailed a sign-in
 *     link (services/sign-in-mail/verification-start.ts startRegistrationAddress; F-a06623db56).
 *   2026-12-15 — GET /v1/ghii/magic-link/verify has the sign-in limiter per network address, and a
 *     second-factor code sent with a link counts against that link: after five codes the link ends
 *     (429 TOO_MANY_ATTEMPTS), whatever the account's own lock says (F-d09e526393). An account that the
 *     required two-step policy covers and that has no TOTP gets 403 TWO_STEP_SETUP_REQUIRED there and
 *     the link stays usable for the browser enrolment (coherence C4). POST /v1/ghii/verify-email counts
 *     a guess before it compares it (services/email/code-check.ts; F-44abedb2b6). register-web writes
 *     its code with startRegistrationEmailVerification, as the other registration routes do (R4).
 *     POST /v1/ghii/magic-link answers after the same time whether or not the address has an account
 *     (utils/even-answer.ts; F-bc4892b134). POST /v1/ghii/verify-email proves the address as before,
 *     and for an account the required two-step policy covers that has no TOTP answers
 *     two_step_setup_required: true with no agent key (coherence C4).
 *   2026-12-10 — The rate limit reads its setting (rate_limits.sign_in_link; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   2026-11-08 — An app agent key verify-email or the magic link hands out before a code key's first
 *     sign-in is recorded, and that sign-in ends it (key-credentials.ts notePreSignInAgentKey;
 *     secaudit2026nov08b round 15).
 *   2026-11-08 — The held first sign-in credentials go only to an address whose code was asked for after
 *     that sign-in; a code key is the account's only while the account is the one the key made
 *     (secaudit2026nov08 round 14).
 *   2026-11-06 — verify-email and the magic link do not raise the login count of a code key's holder
 *     whose first sign-in is still to come (key-credentials.ts keyCredentialsPending): that sign-in
 *     replaces the key.
 *   2026-11-05 — A verified address receives the first sign-in's credentials that waited for it
 *     (key-credentials.ts sendHeldKeyCredentials; codebase analysis 2026-11-03, decision 14a of 2026-11-05).
 *   2026-11-05 — On a store place the account's app agent gets the place's default when a mailbox proof makes or
 *     renews it, once (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   2026-11-04 — The registration code goes through mail-gate.ts sendMail as sign-in mail (codebase analysis 2026-11-03, item B3).
 *   2026-10-31 — POST /v1/ghii/magic-link takes `lang`, the language of the page the link was asked
 *     from, and the mail is written in it (v27 P1).
 *   2026-10-27 — register-web reads fromNodeMachine(req) for the setup code (secaudit2026oct26).
 *   2026-10-27 — register-web reads fromLoopback through requestFromThisMachine (no forwarding header, a loopback Host) (secaudit2026oct26).
 *   2026-10-27 — POST /v1/ghii/verify-email answers 409 EMAIL_CHANGED, and marks nothing, when the account's
 *     recovery address changed after the code was sent (secaudit2026oct26,
 *     email-confirm-binds-hash-not-current-recovery-address).
 *   2026-10-24 — POST /v1/ghii/verify-email takes only rows of purpose 'registration' (the codes register-web
 *     and attach-email mail); a sign-in link's or another code's row answers 404 and is left unspent
 *     (secaudit2026oct22, verify-email:no-purpose-binding).
 *   2026-10-23 — register-web passes whether the request came in on a loopback socket (fromLoopback): a
 *     loopback base URL waives the setup code only for a request from loopback (secaudit2026oct22).
 *   2026-10-22 — GET /v1/ghii/magic-link/verify asks an account with TOTP armed for its code (totp_code or
 *     backup_code query parameter) before the link is spent, as the emailed link's endpoint does; the
 *     mailbox alone had yielded a lasting agent key (secaudit2026oct22, magic-link-verify:no-second-factor).
 *   2026-10-18 — A new agent gets the node's classification.agent_clearance_default as its clearance (plan doc-mvdipuyqraas, L2.1).
 *   2026-10-18 — The account's app agent is tagged `unlisted` when visibility.agent_listed_default is off (plan doc-mvcn6c7e4e5q, V5.8).
 *   2026-10-16 — POST /v1/ghii/register-web takes `setupCode`: the first account on a node whose base URL
 *     is not loopback needs the one-time setup code and is refused 403 SETUP_CODE_REQUIRED /
 *     SETUP_CODE_INVALID without it (Jouni, 2026-10-16).
 *   2026-10-16 — The owner row, the profile row and the welcome bonus are written in one transaction
 *     (createAccountRows) (QA audit E6-02).
 *   2026-10-16 — The emailed code comes from crypto.randomInt (utils/one-time-code.ts), not Math.random (QA audit F02a-02).
 *   2026-10-15 — The registration hooks run here too (ownerRegistrationRefusal before any row,
 *     announceOwnerRegistered after); only POST /v1/owners ran them (feature-list audit 89).
 *   2026-10-15 — register-web asks createdAccountIsOperator, the rule POST /v1/ghii asks, and writes the
 *     account_created feed row it lacked (feature-list audit 19).
 *   v1.15.0 — 2026-10-12 — The "app" agent both mailbox proofs create holds the node's default agent scopes
 *     (appAgentWithFreshKey), so its token can act; it had none and every scope gate refused it
 *     (ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan, item 10).
 *   v1.14.0 — 2026-10-12 — Both agent mints (verify-email, magic-link/verify) carry a session id and
 *     write its session row (mintVerifiedAgentToken), so deleting the agent revokes the token
 *     (Core 2026-11 ID-10).
 *   v1.13.0 — 2026-10-09 — GET /v1/ghii/magic-link/verify no longer re-keys the owner and no longer
 *     returns owner_private_key: that key signs in as the owner and operator, past two-step sign-in,
 *     which a clicked link must not grant (secrets audit 2026-10-09, S2).
 *   v1.12.0 — 2026-10-05 — GET /v1/ghii/magic-link/verify checks and spends the link with
 *     redeemLoginLink, the emailed link's own check, instead of a copy of it (secaudit 2026-10, AUTH-3).
 *   v1.11.0 — 2026-10-01 — POST /v1/ghii/verify-email applies the open app roster invitations of the
 *     address it verifies (services/app-member-invites.ts), beside the contact promotion.
 *   v1.10.0 — 2026-09-29 — POST /v1/ghii/magic-link takes `redirect`, the place the link returns to
 *     (services/sign-in-mail/login-link.ts loginReturnTarget).
 *   v1.9.0 — 2026-09-29 — The emailed sign-in link points at GET /v1/ghii/magic-link/open
 *     (login-link-open.ts), which opens a browser session and redirects; a person clicking the link
 *     used to get this file's JSON answer. POST /v1/ghii/magic-link sends through
 *     services/sign-in-mail/login-link.ts, which the install-set welcome mail uses too.
 *   v1.8.0 — 2026-09-14 — The welcome bonus is creditWelcomeBonus() from owner-provisioning, not a
 *     transaction this route writes itself.
 *   v1.7.0 -- 2026-09-06 -- Review item 2.5: both BR-04 refusals move ABOVE the writes they were
 *     standing beside. The magic-link verify used to replace the owner's pinned public key and the
 *     app agent's and THEN answer 403, so a refused sign-in destroyed the person's signing key and
 *     handed the replacement to nobody. POST /v1/ghii/magic-link stops sending a link for a
 *     deactivated account at all.
 *   v1.6.0 — 2026-08-23 — Both unauthenticated agent mints answer 403 ACCOUNT_DISABLED for a
 *     deactivated owner (BR-04): an emailed code must not outlive the account it belongs to.
 *   v1.5.0 — 2026-08-18 — Registration-mode gate (open|invite|closed): register-web is a direct door, 403 REGISTRATION_CLOSED when the node is invite-only or closed.
 *   v1.4.0 — 2026-08-11 — Security audit H-2: both unauthenticated mints issue roles ['agent'] and
 *     stop copying the owner's owner/operator roles onto the token. A verification code and a magic
 *     link prove control of a mailbox; the roles they were handing out are the ones no scope list
 *     narrows, and they clear requireRole('owner') on the PAT door.
 *   v1.3.0 — 2026-08-10 — Security audit H-1: both unauthenticated mints stamp the agent's own
 *     scopes. Omitting `scopes` made issueJWT default to ['*'], so proving control of a mailbox
 *     returned a wildcard credential over the whole account.
 *   v1.2.0 — 2026-07-19 — register-web enforces the email gate (EMAIL_REQUIRED when the operator requires a
 *     verified email) and refuses an email already verified elsewhere (EMAIL_TAKEN) at registration.
 *   v1.1.0 — 2026-07-19 — emailHash is now a VERIFIED-email binding: register-web no longer stamps it at
 *     account creation (deferred to verify-email), and verify-email refuses an email already verified on
 *     another account (EMAIL_TAKEN) — upholding one-email-per-account-per-node.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/ghii.ts (max-file-lines)
 */
import type { Router, RequestHandler } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { EmailService } from '../../services/email.js';
import { LOCALES, type Locale } from '../../i18n.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { fromNodeMachine } from '../../auth/loopback-pass.js';
import { success, error } from '../../middleware/envelope.js';
import { emitChange } from '../../services/event-bus.js';
import { logger } from '../../utils/logger.js';
import { sendLoginLink, LOGIN_LINK_TTL_MS, redeemLoginLink } from '../../services/sign-in-mail/login-link.js';
import { registerLoginLinkOpenRoute } from './login-link-open.js';
import { buildGAII } from '../../utils/gaii.js';
import { accountNameRefusal, accountNameTaken } from '../../services/account-name/account-name.js';
import { generateSessionId, issueJWT } from '../../auth/jwt.js';
import { createHash } from 'node:crypto';
import { GhiiWebRegistrationSchema, validateBody } from '../../models/schemas.js';
import { promoteContactsForVerifiedEmail } from '../../services/contact-record/verified-email.js';
import { applyAppInvitesForVerifiedEmail } from '../../services/app/member-invites.js';
import { sendHeldKeyCredentials, keyCredentialsPending, notePreSignInAgentKey } from '../../services/owner/key-credentials.js';
import { loginTarpit } from '../../middleware/login-tarpit.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { usageLimitOptions } from '../../config/usage-limits.js';
import { registrationRefusal, createAccountRows, createdAccountIsOperator, ownerRegistrationRefusal, announceOwnerRegistered, SetupCodeRefusedError } from '../../services/owner/provisioning.js';
import { agentListingTags } from '../../services/content-defaults.js';
import { storeApprovedAgent } from '../../services/agent/agent-limit.js';
import { newAgentClearance } from '../../services/agent/clearance.js';
import { endAgentCredentials } from '../../services/agent/credential-cut.js';
import { changeScopeList } from '../../services/scope/list-swap.js';
import { checkSecondFactor } from '../../services/sign-in/password-check.js';
import { recoveryAddressIs, EMAIL_CHANGED_MESSAGE } from '../../services/owner/recovery-address.js';
import { applyPlaceDefault } from '../../services/agent/place-agent-scopes.js';
import { checkEmailCode } from '../../services/email/code-check.js';
import { startRegistrationAddress } from '../../services/sign-in-mail/verification-start.js';
import { twoStepArmed } from '../../services/account-facts/two-step.js';
import { twoStepCovers, TWO_STEP_SETUP_REQUIRED } from '../../services/sign-in/sign-in-policy.js';
import { evenAnswer } from '../../utils/even-answer.js';
import { signInHomeOf } from '../../services/owner/session.js';
import { refuseSignInAtHome } from '../../middleware/refusals.js';
import { holdNameFree, removedNameRefusal } from '../../services/agent/free-name.js';
import { accountsNow } from '../../services/account/late-write.js';
import { readAccountName, remoteNameRefusal } from '../../utils/login-identifier.js';

/** The second-factor codes one sign-in link takes at GET /v1/ghii/magic-link/verify before it ends. */
const LINK_CODE_TRIES = 5;
const LINK_CODES_USED_UP = 'Too many codes were sent with this sign-in link, so it no longer works. Ask for a new link and send the code from your app with it.';
const TWO_STEP_SETUP_BY_LINK = 'The operator of this server requires two-step sign-in for this account, and it has none set up. '
    + 'Open this sign-in link in a browser (GET /v1/ghii/magic-link/open?token=...) to set up an authenticator app; '
    + 'then ask for a new link and send the code from the app with it as totp_code.';

/**
 * The agent credential both mailbox proofs hand out (a verified e-mail code, a clicked sign-in link):
 * the agent's own scopes (audit H-1), exactly the role 'agent' (audit H-2), and a session id with its
 * session row. The row is what makes the token revocable: deleting the agent revokes its sessions by
 * GAII (routes/agents/management.ts), and a token with no `jti` named no session, so it kept working
 * until it expired (Core 2026-11 ID-10). Device authorization and POST /v1/auth/token write the same row.
 */
async function mintVerifiedAgentToken(
    storage: Storage,
    config: AimeatConfig,
    agent: { gaii: string; defaultScopes?: string[] },
    ownerName: string,
): Promise<string> {
    const sessionId = generateSessionId();
    const issuedAt = new Date();
    const roles = ['agent'];
    const token = await issueJWT({
        sub: agent.gaii,
        owner: ownerName,
        node: config.nodeId,
        roles,
        scopes: agent.defaultScopes ?? config.defaultAgentScopes,
    }, config.jwtTtlSeconds, sessionId);
    await storage.createSession({
        sessionId,
        gaii: agent.gaii,
        owner: ownerName,
        issuedAt: issuedAt.toISOString(),
        expiresAt: new Date(issuedAt.getTime() + config.jwtTtlSeconds * 1000).toISOString(),
    });
    return token;
}

/**
 * The account's "app" agent, found or created, with a fresh key pair. Both mailbox proofs call this.
 *
 * The agent holds the node's default agent scopes (config.defaultAgentScopes) from the moment it is
 * created. Without a recorded list the route layer narrows its token to nothing (auth/effective-scopes.ts
 * reads a missing list as []), so every scope-gated route refused it: SCOPE_DENIED, "Agent scopes: []"
 * (ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan, item 10). An app agent that an
 * earlier verification created without a list gets the same default list here; a list the owner has
 * set is kept as it is.
 */
async function appAgentWithFreshKey(
    storage: Storage,
    config: AimeatConfig,
    ownerName: string,
    now: string,
): Promise<{ agent: { gaii: string; defaultScopes?: string[] }; privateKey: string; publicKey: string }> {
    const account = await accountsNow(storage, `${ownerName}@${config.nodeId}`);
    const keys = await generateKeyPair();
    const existing = (await storage.getAgentsByOwner(ownerName)).find(a => a.name === 'app');
    // The person's own proof approves the app agent, so on a store place it gets the place's default here,
    // once (services/agent/place-agent-scopes.ts; codebase analysis 2026-11-03, decision 8b of 2026-11-05).
    if (existing) {
        const listed = Array.isArray(existing.defaultScopes) ? existing.defaultScopes : null;
        const given = await applyPlaceDefault(storage, config, existing.gaii, listed ?? [...config.defaultAgentScopes]);
        // Only the words the default adds are written, over the list stored at that moment: a word the
        // owner takes away while the key is made stays away (services/scope/list-swap.ts).
        const added = listed ? given.filter(w => !listed.includes(w)) : [];
        await changeScopeList(storage, { kind: 'agent', id: existing.gaii }, listed, held => {
            const missing = added.filter(w => !held.includes(w));
            return missing.length ? [...held, ...missing] : null;
        });
        // The shared cut of a key change (services/agent/credential-cut.ts), as POST /v1/agents/:gaii/rekey
        // makes it: the program that held the old key loses its sign-ins, and the agent, its permissions,
        // its data and the owner's own delivery targets stay (Jouni, 2026-12-25). Before the token below is made.
        await endAgentCredentials(storage, existing.gaii, {
            key: keys.publicKey, fields: listed ? {} : { defaultScopes: given }, holderChanged: false, endTargetsItRegistered: true, tunnel: 'rekeyed',
        });
        const stored = await storage.getAgent(existing.gaii);
        return { agent: stored ?? { ...existing, defaultScopes: given }, privateKey: keys.privateKey, publicKey: keys.publicKey };
    }
    const gaii = buildGAII('app', ownerName, config.nodeId);
    // Both callers asked before they spent the code or the link (appAgentHeld); an agent removed since is asked here.
    await holdNameFree({ storage, config }, gaii);
    const defaultScopes = await applyPlaceDefault(storage, config, gaii, [...config.defaultAgentScopes]);
    const agent = await storeApprovedAgent({ storage, config }, account, {
        name: 'app',
        owner: ownerName,
        gaii,
        displayName: `${ownerName}'s App Agent`,
        description: 'Default agent for AIMEAT apps',
        capabilities: [],
        publicKey: keys.publicKey,
        trustScore: 50,
        morselBalance: 0,
        defaultScopes,
        createdAt: now,
        lastSeen: now,
        // Tagged `unlisted` when new agents are listed nowhere (visibility.agent_listed_default, plan V5.8).
        ...agentListingTags(config),
        ...newAgentClearance(config),
    });
    return { agent, privateKey: keys.privateKey, publicKey: keys.publicKey };
}

/** Why the account's app agent cannot be made now, asked before a code or a link is spent; null when it can. */
async function appAgentHeld(storage: Storage, config: AimeatConfig, ownerName: string) {
    const gaii = buildGAII('app', ownerName, config.nodeId);
    return await storage.getAgent(gaii) ? null : removedNameRefusal({ storage, config }, gaii);
}

export function registerWebVerifyRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    emailService: EmailService | undefined,
    onDirectoryChange: (() => void) | undefined,
    registrationLimit: RequestHandler,
): void {
    // ── Phase 1.3 — Web Registration, Email Verification, Magic Link ──

    // POST /v1/ghii/register-web — Web registration (no auth required)
    // Creates owner + GHII profile with optional email verification
    router.post('/v1/ghii/register-web', registrationLimit, validateBody(GhiiWebRegistrationSchema, config.nodeId), async (req, res) => {
        let { username, display_name } = req.body ?? {};
        const { email, locale, interests } = req.body ?? {};

        // Registration mode: this is a direct door, refused in 'invite' and 'closed'.
        const modeRefusal = registrationRefusal(config, 'direct');
        if (modeRefusal) {
            res.status(403).json(error(config.nodeId, 'REGISTRATION_CLOSED', modeRefusal));
            return;
        }

        if (!username || typeof username !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'username is required'));
            return;
        }

        // Accept full GHII -- strip @node-id
        const typed = readAccountName(username, config.nodeId);
        username = typed.name;
        if (typed.remoteNode) {
            const remote = remoteNameRefusal(typed.name, typed.remoteNode);
            res.status(400).json(error(config.nodeId, remote.code, remote.message));
            return;
        }

        const nameError = accountNameRefusal(config, username);
        if (nameError) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', nameError));
            return;
        }

        if (!display_name || typeof display_name !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'display_name is required'));
            return;
        }

        // Strip @node-id from display_name if it matches a GHII pattern
        if (display_name.includes('@')) {
            display_name = display_name.split('@')[0];
        }

        // Email gate: when the operator requires a verified email, an account cannot be created without one.
        if (config.emailConfirmationRequired && !(typeof email === 'string' && email.length > 0)) {
            res.status(400).json(error(config.nodeId, 'EMAIL_REQUIRED',
                'This server requires a verified email to register. Provide an "email" or sign in with Google/Microsoft/Casdoor.'));
            return;
        }

        // Check if owner name is already taken
        if (await accountNameTaken(storage, config, username)) {
            res.status(409).json(error(config.nodeId, 'NAME_TAKEN', `Username "${username}" is already registered`));
            return;
        }

        // Hash email if provided. This drives the verification record below; it is NOT stamped onto the
        // GHII yet. emailHash is a VERIFIED-email binding (one per account per node, DB-unique) — it is
        // claimed only once the code is confirmed in /v1/ghii/verify-email, never at account creation.
        const emailHash = (typeof email === 'string' && email.length > 0)
            ? createHash('sha256').update(email.toLowerCase().trim()).digest('hex')
            : undefined;
        // One verified email per account per node, without telling whether an address has an account:
        // an address another account proved is not refused here (a 409 answered that question for
        // anyone). The account keeps it unproven, as it keeps a free one, so neither the answer nor the
        // account's own profile tells (security review, item 37.4; Jouni, 2026-12-24), and the holder
        // is mailed a sign-in link (startRegistrationAddress below; F-a06623db56).
        // verify-email still refuses to bind it (EMAIL_TAKEN there, after a right code).
        const addressHolder = emailHash ? await storage.getGHIIByEmailHash(emailHash) : null;
        const accountEmail = emailHash ? (email as string).toLowerCase().trim() : undefined;

        // Generate keypair for the owner account
        // The operator's registration gate, before any row exists (feature-list audit 89).
        const hookRefusal = await ownerRegistrationRefusal(storage, config, { name: username, displayName: display_name, via: 'direct' });
        if (hookRefusal) {
            res.status(403).json(error(config.nodeId, 'HOOK_REJECTED', hookRefusal));
            return;
        }

        const keyPair = await generateKeyPair();

        // Who becomes operator is the one rule every account-creating route asks (feature-list
        // audit 19): this route asked "first owner only" while POST /v1/ghii also self-healed.
        const roles: string[] = ['owner'];
        if (await createdAccountIsOperator(storage)) roles.push('operator');

        // The owner row (role ['owner'], + 'operator' if first), the GHII profile and the welcome
        // bonus commit together or not at all (QA audit E6-02).
        const now = new Date().toISOString();
        const ghii = `${username}@${config.nodeId}`;
        // The first owner of a node others can reach needs the one-time setup code from the start
        // log (`setupCode`); createAccountRows refuses without it, before any row (Jouni, 2026-10-16).
        let created: Awaited<ReturnType<typeof createAccountRows>>;
        try {
            created = await createAccountRows(storage, config, {
                name: username,
                displayName: display_name,
                publicKey: keyPair.publicKey,
                roles,
                createdAt: now,
            }, {
                username,
                nodeId: config.nodeId,
                ghii,
                displayName: display_name,
                locale: typeof locale === 'string' ? locale : undefined,
                verificationLevel: 0,
                totpEnabled: false,
                // emailHash + magicLinkEnabled are set by /v1/ghii/verify-email once the email is proven.
                notificationEmail: accountEmail,
                morselBalance: config.welcomeBonus,
                loginCount: 0,
                createdAt: now,
                updatedAt: now,
            }, { setupCode: req.body?.setupCode, fromLoopback: fromNodeMachine(req) });
        } catch (err) {
            if (err instanceof SetupCodeRefusedError) {
                res.status(403).json(error(config.nodeId, err.code, err.message));
                return;
            }
            throw err;
        }
        const { owner, ghii: ghiiRecord } = created;
        announceOwnerRegistered(storage, config, owner, 'direct');

        // Store interest profile in memory if interests provided
        if (Array.isArray(interests) && interests.length > 0) {
            await storage.setMemory({
                key: `profile.${username}.interests`,
                ownerGaii: ghii,
                value: interests,
                visibility: 'public',
                tags: ['profile', 'interests'],
                ttlHours: null,
                version: 1,
                createdAt: now,
                updatedAt: now,
            });
        }

        // Send verification email if email is provided and email service is enabled: the registration
        // code every route that starts one writes (services/sign-in-mail/verification-start.ts). With mail off
        // no row is written and verification_id is null, as before.
        let verificationId: string | undefined;
        if (typeof email === 'string' && email.length > 0 && emailService?.enabled) {
            ({ verificationId } = await startRegistrationAddress(
                storage, config, emailService, username, email, addressHolder, typeof locale === 'string' ? locale : undefined));
        }

        // Which onboarding path this account was created on (05-mittaus.md). This door is the SPA's
        // web registration and was missing the marker, so every account made here read as `legacy`
        // — the same gap that /v1/ghii and provisionOwner already closed.
        void import('../../services/onboarding/funnel.js')
            .then(m => m.recordTrack(storage, config, username))
            .catch(err => logger.warn('ghii register-web: track marker failed', { error: String(err) }));

        // The first row in this person's record, as POST /v1/ghii writes it: this route wrote none, so
        // an account made here started with an empty feed (feature-list audit 19).
        void import('../../services/account/events.js')
            .then(m => m.recordAccountEvent(storage, {
                ownerGhii: ghii, kind: 'account_created', actorGaii: ghii, link: '/v1/home',
            }, config))
            .catch(err => logger.warn('ghii register-web: first feed row failed', { error: String(err) }));

        // The operator's welcome into the new mailbox. Fire-and-forget: a greeting must never be
        // able to turn a signup into a 500.
        void import('../../services/welcome/message.js')
            .then(m => m.sendOperatorWelcome(storage, config, username))
            .catch(err => logger.warn('ghii register-web: welcome message failed', { error: String(err) }));

        // Notify directory of new profile (Phase 1.4 — event-driven refresh)
        if (onDirectoryChange) onDirectoryChange();

        // SECURITY: Prevent caching of response containing private key
        res.set('Cache-Control', 'no-store');
        res.set('Pragma', 'no-cache');
        res.status(201).json(success(config.nodeId, {
            ghii: {
                ghii: ghiiRecord.ghii,
                username: ghiiRecord.username,
                display_name: ghiiRecord.displayName,
                locale: ghiiRecord.locale,
                verification_level: ghiiRecord.verificationLevel,
                magic_link_enabled: ghiiRecord.magicLinkEnabled,
                created_at: ghiiRecord.createdAt,
            },
            owner: {
                name: owner.name,
                roles: owner.roles,
            },
            private_key: keyPair.privateKey,
            public_key: keyPair.publicKey,
            verification_id: verificationId ?? null,
            note: 'Store the private key securely. It cannot be retrieved again.',
        }, [
            ...(verificationId
                ? [{ description: 'Verify your email', method: 'POST' as const, url: '/v1/ghii/verify-email' }]
                : []),
            { description: 'Create an agent', method: 'POST' as const, url: '/v1/agents' },
            { description: 'View your profile', method: 'GET' as const, url: `/v1/ghii/${encodeURIComponent(ghii)}` },
        ]));
        emitChange('ghii');
    });

    // POST /v1/ghii/verify-email — Verify email code (no auth)
    // A short emailed CODE is the most guessable credential on the node, and this door stood
    // behind nothing at all: no limiter, no delay. Both now, tarpit first so a guesser pays
    // before the node looks anything up.
    router.post('/v1/ghii/verify-email', loginTarpit(config), rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs })), async (req, res) => {
        const { verification_id, code } = req.body ?? {};

        if (!verification_id || typeof verification_id !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'verification_id is required'));
            return;
        }
        if (!code || typeof code !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'code is required'));
            return;
        }

        // This route takes the codes it mails itself: the registration code (register-web) and the
        // attach-email code (services/sign-in-mail/verification-start.ts), both stored with purpose
        // 'registration'. The table also holds sign-in links (purpose 'login', keyed by the token's
        // hash with the same hash as code), address-change and password-reset codes. A row of
        // another purpose answers as not found and is left as it is, so a sign-in link token could
        // not mint an agent key here past the second factor the link's own endpoints ask, nor bind
        // an address the account has since changed (secaudit2026oct22, verify-email:no-purpose-binding).
        const record = await storage.getEmailVerification(verification_id);
        if (!record || record.purpose !== 'registration') {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Verification record not found'));
            return;
        }

        if (record.status !== 'pending') {
            res.status(400).json(error(config.nodeId, 'ALREADY_VERIFIED', 'This verification has already been completed'));
            return;
        }

        // The expiry, the five-try cap and the compare: the guess is counted before it is compared, in
        // one conditional write, so guesses sent at the same moment cannot pass the cap together
        // (services/email/code-check.ts; F-44abedb2b6).
        const checked = await checkEmailCode(storage, record, code, { expired: 'Verification code has expired', wrong: 'Invalid verification code' });
        if (!checked.ok) {
            res.status(checked.status).json(error(config.nodeId, checked.code, checked.message));
            return;
        }

        // REFUSE BEFORE YOU WRITE (invariant 14). The BR-04 refusal used to sit six writes further
        // down, next to the mint it guards, so a deactivated account's correct code still burned the
        // verification record, stamped emailVerifiedAt on the GHII, and ROTATED the app agent's
        // signing key before answering 403. The check costs one read and it belongs here, above the
        // first thing that changes.
        const mintOwner = await storage.getOwner(record.ownerName);
        if (mintOwner?.disabledAt) {
            res.status(403).json(error(config.nodeId, 'ACCOUNT_DISABLED', 'The account this agent acts for has been deactivated'));
            return;
        }
        // An account whose home is another node is reached only through that home: the code mints no
        // app agent key here (services/owner/session.ts signInHomeOf; coherence C1).
        const mintHome = signInHomeOf(mintOwner);
        if (mintHome) {
            res.status(403).json(refuseSignInAtHome(config, mintHome));
            return;
        }

        // The code proves the address it was sent to, and only while that is still the account's
        // recovery address; a later address is proven by its own code (secaudit2026oct26).
        if (!(await recoveryAddressIs(storage, `${record.ownerName}@${config.nodeId}`, record.emailHash))) {
            res.status(409).json(error(config.nodeId, 'EMAIL_CHANGED', EMAIL_CHANGED_MESSAGE));
            return;
        }
        const appHeld = await appAgentHeld(storage, config, record.ownerName);
        if (appHeld) {
            res.status(appHeld.status).json(error(config.nodeId, appHeld.code, appHeld.message));
            return;
        }

        const ghii = `${record.ownerName}@${config.nodeId}`;
        // One-email-per-account-per-node: refuse to claim an email hash already verified elsewhere. The
        // DB partial-unique index is the hard backstop; this returns a clean 409 instead of a 500.
        const emailOwner = await storage.getGHIIByEmailHash(record.emailHash);
        if (emailOwner && emailOwner.ghii !== ghii) {
            res.status(409).json(error(config.nodeId, 'EMAIL_TAKEN', 'That email is already verified on another account.'));
            return;
        }

        // Spent after the last refusal, in one conditional write: of two requests with the right code
        // one goes on, so the key answered below is the one the agent keeps.
        const now = new Date().toISOString();
        if (!(await storage.spendEmailVerification(verification_id, now))) {
            res.status(400).json(error(config.nodeId, 'ALREADY_VERIFIED', 'This verification has already been completed'));
            return;
        }

        // Update GHII with verified email info + track login
        const ghiiBeforeUpdate = await storage.getGHII(ghii);
        // A code key's holder on a node that requires a confirmed address confirms it before the first
        // sign-in. Counted as a login, it made that sign-in look like a later one, and the sign-in that
        // replaces the key with the holder's own password (key-credentials.ts) never ran.
        const keyFirstSignInPending = await keyCredentialsPending(storage, config.nodeId, record.ownerName);
        await storage.updateGHII(ghii, {
            emailHash: record.emailHash,
            emailVerifiedAt: now,
            verificationLevel: 1,
            verificationMethod: 'email',
            magicLinkEnabled: true,
            lastLoginAt: now,
            loginCount: (ghiiBeforeUpdate?.loginCount ?? 0) + (keyFirstSignInPending ? 0 : 1),
        });
        // Anyone who wrote this person into their address book before the account existed now has
        // the person, not just the address (TARGET-063). Best-effort: a contact that fails to link
        // is cosmetic, and a verification that fails to finish is an account nobody can get into.
        await promoteContactsForVerifiedEmail(storage, record.emailHash, ghii, ghiiBeforeUpdate?.createdAt)
            .catch(err => { logger.warn('verify-email: contact promotion is best-effort', { error: String(err) }); });
        // An invitation to an app's roster sent to this address becomes a membership now
        // (services/app/member-invites.ts). Best-effort for the same reason.
        await applyAppInvitesForVerifiedEmail(storage, config.nodeId, record.emailHash, ghii)
            .catch(err => { logger.warn('verify-email: app invitations are best-effort', { error: String(err) }); });
        // A code key's first sign-in credentials that waited for a proven address go now (never throws).
        await sendHeldKeyCredentials(storage, config, ghii, record.createdAt);

        // REQUIRED TWO-STEP SIGN-IN (services/sign-in/sign-in-policy.ts): the address is proven above, as for
        // every account, but an account the policy covers that has no TOTP gets no agent key from the
        // code alone. The answer says so, and the person's password sign-in then leads to the enrolment
        // (login-two-step.ts). Refusing before the address was proven would have left a person who
        // registered on such a node with no proven address, and with the email gate on, no way in
        // (coherence C4, the developer's decision of 2026-12-15).
        if (!twoStepArmed(ghiiBeforeUpdate) && twoStepCovers(config, mintOwner)) {
            res.set('Cache-Control', 'no-store');
            res.json(success(config.nodeId, {
                verified: true,
                ghii,
                verification_level: 1,
                two_step_setup_required: true,
                note: 'The address is confirmed. This server requires two-step sign-in for this account: sign in with your password to set up an authenticator app.',
            }, [
                { description: 'Sign in, then set up two-step sign-in', method: 'POST', url: '/v1/ghii/login' },
            ]));
            emitChange('ghii');
            return;
        }

        // Create an agent if not exists, then issue JWT
        const { agent, privateKey: agentPrivKey, publicKey: agentPubKey } = await appAgentWithFreshKey(storage, config, record.ownerName, now);
        // Before a code key's first sign-in, whoever knew the code may be the one proving this address:
        // the key is recorded, and the first sign-in ends it (services/owner/key-credentials.ts).
        if (keyFirstSignInPending) await notePreSignInAgentKey(storage, ghii, agent.gaii, agentPubKey);

        // Issue JWT
        //
        // SECURITY (audit H-1): this token is minted on an UNAUTHENTICATED route — whoever holds the
        // verification id and the emailed code gets it. Leaving `scopes` off made issueJWT default it
        // to ['*'], so the answer to "prove you own this mailbox" was a wildcard credential over the
        // whole account. Stamp the agent's own scopes instead, the same set every other door gives it.
        //
        // SECURITY (audit H-2): and the roles are exactly ['agent']. Reading the owner record here to
        // add its 'owner' and 'operator' roles handed an emailed code the owner's ROLE, which no scope
        // limit constrains: role gates (requireRole) do not read scopes at all, and a token carrying
        // 'owner' + 'operator' mints an unscoped operator PAT at POST /v1/access/tokens. Nothing reads
        // this token as an owner session either: the SDK auth modal discards it and runs a password
        // login (src/static/sdk-libs/auth/modal.js), and no SPA view fetches this route.
        // BR-04 was asked above, before the first write. An emailed code must not resurrect a
        // credential in the name of an account the organisation has switched off.
        const token = await mintVerifiedAgentToken(storage, config, agent, record.ownerName);

        // SECURITY: Prevent caching of response containing private key
        res.set('Cache-Control', 'no-store');
        res.set('Pragma', 'no-cache');
        res.json(success(config.nodeId, {
            verified: true,
            ghii,
            verification_level: 1,
            token,
            expires_at: new Date(Date.now() + config.jwtTtlSeconds * 1000).toISOString(),
            agent: { gaii: agent.gaii },
            agent_private_key: agentPrivKey,
        }, [
            { description: 'Store data in memory', method: 'POST', url: '/v1/memory' },
            { description: 'View your profile', method: 'GET', url: `/v1/ghii/${encodeURIComponent(ghii)}` },
        ]));
        emitChange('ghii');
    });

    // POST /v1/ghii/magic-link — Request magic link login (no auth)
    // Sending a sign-in link is sending mail on request. Unlimited, it is a way to use this node
    // to post at somebody else's address.
    router.post('/v1/ghii/magic-link', rateLimit(usageLimitOptions(config, 'signInLink', { keyBy: 'ip' })), async (req, res) => {
        const { email, redirect, lang } = req.body ?? {};
        // The page's language, for the mail (v27 P1). Anything this node has no strings for is ignored.
        const locale = (LOCALES as readonly string[]).includes(lang) ? lang as Locale : undefined;

        if (!email || typeof email !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'email is required'));
            return;
        }

        // Hash email to find user
        const emailHash = createHash('sha256').update(email.toLowerCase().trim()).digest('hex');
        const ghiiRecord = await storage.getGHIIByEmailHash(emailHash);

        // A DEACTIVATED ACCOUNT IS NOT SENT A SIGN-IN LINK (sendLoginLink checks it): sending it
        // anyway means the person keeps getting login mail for an account the organisation has
        // switched off. The answer below is the same either way, so nothing is disclosed. The link
        // points at the browser endpoint GET /v1/ghii/magic-link/open (login-link-open.ts), with
        // `redirect` when it is a place the link may return to (sendLoginLink drops any other).
        // Always return 200 to not reveal if user exists, and after the same time either way: the link
        // and its mail are written inside evenAnswer, so an existing address does not answer later
        // (utils/even-answer.ts; F-bc4892b134).
        await evenAnswer(async () => {
            if (ghiiRecord) await sendLoginLink(storage, config, ghiiRecord, email, LOGIN_LINK_TTL_MS, emailService, redirect, locale);
        }, 'sign-in link request');

        res.json(success(config.nodeId, {
            sent: true,
            note: 'If an account with that email exists, a magic link has been sent.',
        }));
        emitChange('ghii');
    });

    // GET /v1/ghii/magic-link/open — the emailed link: a browser session, then the front page.
    registerLoginLinkOpenRoute(router, config, storage);

    // GET /v1/ghii/magic-link/verify — Verify magic link for a program (query param: token): JSON
    // with an agent token and private keys. The emailed link no longer points here.
    // The sign-in limiter of the link's browser endpoint (login-link-open.ts), per network address: this
    // endpoint takes second-factor codes too, and stood behind the node-wide limiter alone (F-d09e526393).
    router.get('/v1/ghii/magic-link/verify', rateLimit(usageLimitOptions(config, 'signIn', { keyBy: 'ip' })), async (req, res) => {
        const token = typeof req.query.token === 'string' ? req.query.token : undefined;

        if (!token) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'token query parameter is required'));
            return;
        }

        // The one check and spend of a sign-in link (services/sign-in-mail/login-link.ts redeemLoginLink), the one
        // the emailed link's endpoint runs: the account is live, its link is still on, the address the
        // link was mailed to is still the account's, and the link is spent once under concurrent
        // clicks. This endpoint had its own copy, which checked the first and spent unconditionally
        // (secaudit 2026-10, AUTH-3). Every refusal comes before anything is written: the BR-04
        // refusal once sat below the re-key, so a link for a DEACTIVATED account replaced the
        // owner's pinned public key on a request that was then refused (invariant 14).
        // TWO-STEP SIGN-IN, as on the emailed link's endpoint (login-link-open.ts) and the password
        // sign-in: an account with TOTP armed sends its code as `totp_code` or `backup_code`, checked
        // before the link is spent, so a missing code leaves the link usable. The mailbox alone had
        // been enough for a lasting agent key on such an account (secaudit2026oct22).
        // A code sent with the link counts against the link before it is compared (one conditional write
        // on the link's row), so one link takes LINK_CODE_TRIES codes and then ends, whatever the
        // account's own TOTP lock (auth.sign_in_lockout, off by default) says. The link's browser endpoint
        // ends its code step after five wrong codes in the same way (login-link-second-factor.ts).
        // Without it a mailbox holder could guess the code for the link's fifteen minutes (F-d09e526393).
        //
        // REQUIRED TWO-STEP SIGN-IN (services/sign-in/sign-in-policy.ts), as on the link's browser endpoint: an
        // account the policy covers that has no TOTP armed gets no agent key from the link. The link is
        // left unspent, so it still opens the enrolment step at GET /v1/ghii/magic-link/open (coherence C4).
        const codes = { totp_code: req.query.totp_code, backup_code: req.query.backup_code };
        const codeSent = [codes.totp_code, codes.backup_code].some(c => typeof c === 'string' && c.length > 0);
        const redeemed = await redeemLoginLink(storage, config, token, async (ghiiRec, linkId) => {
            if (!twoStepArmed(ghiiRec)) {
                if (twoStepCovers(config, await storage.getOwner(ghiiRec.ownerName))) {
                    return { status: 403, code: TWO_STEP_SETUP_REQUIRED, message: TWO_STEP_SETUP_BY_LINK };
                }
                return appAgentHeld(storage, config, ghiiRec.ownerName);
            }
            const appHeld = await appAgentHeld(storage, config, ghiiRec.ownerName);
            if (appHeld) return appHeld;
            if (codeSent && !(await storage.reserveEmailVerificationAttempt(linkId, LINK_CODE_TRIES))) {
                await storage.updateEmailVerification(linkId, { status: 'expired' });
                return { status: 429, code: 'TOO_MANY_ATTEMPTS', message: LINK_CODES_USED_UP };
            }
            const second = await checkSecondFactor(storage, config, ghiiRec, codes);
            return second.ok ? null : { status: second.status, code: second.code, message: second.message };
        });
        if (!redeemed.ok) {
            if (redeemed.code === 'REFUSED_BEFORE_SPEND') {
                const ownWords = [TWO_STEP_SETUP_REQUIRED, 'TOO_MANY_ATTEMPTS', 'RETRY'].includes(redeemed.refusal.code);
                res.status(redeemed.refusal.status).json(error(config.nodeId, redeemed.refusal.code, ownWords ? redeemed.refusal.message
                    : `${redeemed.refusal.message} Send it as the totp_code or backup_code query parameter with the same link.`));
            } else if (redeemed.code === 'ACCOUNT_DISABLED') {
                res.status(403).json(error(config.nodeId, 'ACCOUNT_DISABLED', 'The account this agent acts for has been deactivated'));
            } else if (redeemed.code === 'SIGN_IN_AT_HOME') {
                res.status(403).json(refuseSignInAtHome(config, redeemed.home));
            } else {
                res.status(401).json(error(config.nodeId, redeemed.code, redeemed.code === 'EXPIRED' ? 'Magic link has expired' : 'Invalid or expired magic link'));
            }
            return;
        }
        const record = { ownerName: redeemed.ghii.ownerName };

        // Update GHII last login (the redeem verified the address: clicking the link proves the mailbox).
        const now = new Date().toISOString();
        const ghii = redeemed.ghii.ghii;
        // The link gives the agent key, not the owner's sign-in, so for a code key's holder it is not
        // the first sign-in either (the same rule as verify-email above).
        const keyFirstSignInPending = await keyCredentialsPending(storage, config.nodeId, redeemed.ghii.ownerName);
        await storage.updateGHII(ghii, {
            lastLoginAt: now,
            loginCount: (redeemed.ghii.loginCount ?? 0) + (keyFirstSignInPending ? 0 : 1),
        });

        // The owner's signing key is NOT re-keyed here and not returned. A clicked link proves a
        // mailbox; the owner key signs in as the account's owner (and its operator) at
        // POST /v1/auth/token, which is exactly what H-2 below refuses to hand over, and it skipped
        // the account's two-step sign-in (secrets audit 2026-10-09, S2). The program gets the agent
        // credential below; a person signs in through GET /v1/ghii/magic-link/open.

        // Find or create a default agent
        const { agent, privateKey: agentPrivKey, publicKey: agentPubKey } = await appAgentWithFreshKey(storage, config, record.ownerName, now);
        // As at verify-email above: a key handed out before a code key's first sign-in ends at it.
        if (keyFirstSignInPending) await notePreSignInAgentKey(storage, ghii, agent.gaii, agentPubKey);

        // Issue JWT
        //
        // SECURITY (audit H-1): same as the verify-email mint above — an unauthenticated route must
        // not hand out a wildcard credential by omission. The agent's own scopes are the grant.
        // SECURITY (audit H-2): and the same again for the roles. A clicked link proves control of a
        // mailbox; it does not make the holder the account's owner or the node's operator, and those
        // are ROLES, which no scope list narrows.
        // BR-04 was asked above, before the re-key. Same refusal as the verify-email mint.
        const jwtToken = await mintVerifiedAgentToken(storage, config, agent, record.ownerName);

        // SECURITY: Prevent caching of response containing private keys
        res.set('Cache-Control', 'no-store');
        res.set('Pragma', 'no-cache');
        res.json(success(config.nodeId, {
            ghii,
            token: jwtToken,
            expires_at: new Date(Date.now() + config.jwtTtlSeconds * 1000).toISOString(),
            agent: { gaii: agent.gaii },
            agent_private_key: agentPrivKey,
        }, [
            { description: 'Store data in memory', method: 'POST', url: '/v1/memory' },
            { description: 'View your profile', method: 'GET', url: `/v1/ghii/${encodeURIComponent(ghii)}` },
        ]));
    });
}
