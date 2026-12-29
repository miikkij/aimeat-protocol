/**
 * @file src/routes/ghii/register-login.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GHII human-identity registration + password login routes: POST /v1/ghii (register),
 *   POST /v1/ghii/login (password + federated + TOTP), POST /v1/ghii/login/attach-email. Extracted
 *   from src/routes/ghii.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-29 — In test mode a registration that erased an earlier account of the same name answers
 *     restarted: true and restarted_note; the erase itself is unchanged.
 *   2026-12-26 — A new account's name is asked of services/account-name/account-name.ts (registration.protect_names).
 *   2026-12-26 — Registration reads the typed name with utils/login-identifier.ts readAccountName, as an
 *     invitation does; the answers are unchanged (security review portion 76, coherence C9).
 *   2026-12-25 — POST /v1/ghii/login has no code left that sends a password to another node: a person of
 *     a peer got 409 FEDERATED_SIGN_IN_AT_HOME already, by the node's version. The answers are unchanged.
 *   2026-12-25 — POST /v1/ghii/login answers an unknown name, an unknown address and an account with no
 *     password as a wrong password: 401 in the same time, no NO_PASSWORD (checkSignInPassword).
 *   2026-12-25 — The required two-step answer refuses an account whose home is another node before it makes
 *     a setup token (security review portion 53, C5).
 *   2026-12-24 — A registration keeps the address it gave, unproven, also when another account proved it,
 *     so the new account's profile does not tell (security review, item 37.4; Jouni, 2026-12-24).
 *   2026-12-21 — A code key alone on a node that requires a confirmed address answers EMAIL_NOT_VERIFIED
 *     with the account's username, so the sign-in window can confirm the address with the key.
 *   2026-12-21 — POST /v1/ghii/login takes a code key alone as `key`: the account the key made signs in
 *     with the key as its password, every rule of a password sign-in included (services/owner/code-key-lookup.ts).
 *   2026-12-20 — A comment only: every peer gets 409 FEDERATED_SIGN_IN_AT_HOME from 4.9.0, not 4.8.0
 *     (config/federation.ts PASSWORD_RELAY_REMOVED_IN).
 *   2026-12-16 — The password relay refuses a person of a node whose role in a network names its calls
 *     (403 CALLS_ONLY, network/role-calls.ts), as the attestation sign-in does: a session of their own
 *     would reach everything (change-prover run on federation phase D).
 *   2026-12-15 — POST /v1/ghii with an address another account proved answers 201 as a fresh
 *     registration does, in place of 409 EMAIL_TAKEN, which told anyone whether the address has an
 *     account. The account is made without the address, and the address holder is mailed a sign-in
 *     link (services/sign-in-mail/verification-start.ts startRegistrationAddress; F-fb2e87eb74).
 *   2026-12-13 — A federated sign-in sends the password to the home node only inside the window
 *     config/federation.ts names (passwordRelayAllowed): with a home peer on 4.7.0 or newer, and
 *     with every peer from 4.8.0, POST /v1/ghii/login answers 409 FEDERATED_SIGN_IN_AT_HOME with
 *     the address that starts the sign-in on the home node (routes/ghii/login-federated.ts), and
 *     reads no password. The visitor session is minted by services/federation/home-attestation.ts
 *     visitorSession, the one mint both ways share (decision 2026-12-13, P5).
 *   2026-11-19 — eraseOwner takes the config: the erasure removes each app as the owner's delete does.
 *   2026-11-02 — The sign-in policy (services/sign-in/sign-in-policy.ts). POST /v1/ghii/login answers 403
 *     PASSWORD_SIGN_IN_OFF before the password is read when password sign-in is off (a federated
 *     sign-in also under `operators`), and after it for a non-operator under `operators`; a covered
 *     account with no TOTP gets 403 TWO_STEP_SETUP_REQUIRED and a setup token instead of a session.
 *     POST /v1/ghii refuses a password with PASSWORD_SIGN_IN_OFF unless the account becomes the first
 *     operator (IT review).
 *   2026-10-27 — POST /v1/ghii reads fromNodeMachine(req) for the setup code: a registration the node replays onto loopback for a remote agent is not this machine's own (secaudit2026oct26).
 *   2026-10-27 — POST /v1/ghii reads fromLoopback through requestFromThisMachine (no forwarding header, a loopback Host) (secaudit2026oct26).
 *   2026-10-23 — POST /v1/ghii passes whether the request came in on a loopback socket (fromLoopback): a
 *     loopback base URL waives the setup code only for a request from loopback (secaudit2026oct22).
 *   2026-10-16 — POST /v1/ghii takes `setupCode`: the first account on a node whose base URL is not
 *     loopback, which becomes the operator, needs the one-time setup code from the start log and is
 *     refused 403 SETUP_CODE_REQUIRED / SETUP_CODE_INVALID without it (Jouni, 2026-10-16).
 *   2026-10-16 — The owner row, the profile row and the welcome bonus are written in one transaction
 *     (createAccountRows) (QA audit E6-02).
 *   2026-10-15 — The registration hooks run here too (ownerRegistrationRefusal before any row,
 *     announceOwnerRegistered after); only POST /v1/owners ran them (feature-list audit 89).
 *   2026-10-15 — Who becomes operator is createdAccountIsOperator (services/owner-provisioning.ts), the one
 *     rule every account-creating route asks (feature-list audit 19).
 *   v1.14.0 — 2026-10-06 — The federated sign-in verification names the home node it is for
 *     (audienceProof; secaudit 2026-10 follow-up, A7).
 *   v1.13.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.12.1 — 2026-10-05 — Test mode's re-registration wipes the old account with eraseOwner, the one
 *     account deletion (secaudit 2026-10, C7).
 *   v1.12.0 — 2026-10-05 — Secaudit 2026-10, D1 and C1. The password and the second factor are
 *     services/sign-in/password-check.ts, shared with attach-email and the home node's federation check. A
 *     federated sign-in signs its request to the home node (services/federation-auth-payload.ts),
 *     passes on the person's TOTP or backup code, refuses a redirect, reads the answer up to 64 kB,
 *     and says a lock (429) as a lock.
 *   v1.11.0 — 2026-10-01 — Federated login, two refusals (the peer-registration incident, finding F).
 *     Under `all_peers` a home node must be a peer whose tier may carry federated sign-in at all
 *     (member or genesis): a contact link and a packages-only peer (which any package grant could
 *     register under a node id of its choosing) are not home nodes, so a password is never sent to
 *     their url and their key never vouches for a visitor. And the visitor's home node is the peer
 *     that signed, never a `home_node` the attestation names: a member peer could otherwise sign a
 *     visitor in as a user of any other node.
 *   v1.10.0 — 2026-09-24 — The federated mint names the visitor as what it is: role `federated`, and
 *     its home GHII as `sub` and `owner`. It was roles:['owner'] and the bare local part, which a
 *     LOCAL account can share, so every door deciding on the role or the name answered for that
 *     account (secaudit 2026-09, root cause F-1). verifyJWT reads any federated token the same way,
 *     so the ones minted before this change are visitors too.
 *   v1.9.0 — 2026-09-14 — The welcome bonus is creditWelcomeBonus() from owner-provisioning, not a
 *     transaction this route writes itself.
 *   v1.8.0 — 2026-09-09 — Three guards behind the zod schemas are gone (username required, password
 *     must be a string, login's username and password required); validateBody answered first.
 *   v1.7.0 — 2026-09-08 — A signed attestation with `verified: false` is a refusal (401), not a
 *     session: the field had been parsed and never read.
 *   v1.6.0 — 2026-09-01 — Federated login verifies the home node's attestation UNCONDITIONALLY. It
 *     read `if (homePeer.publicKey && attestation.signature)`, so the two ways of having nothing to
 *     check were the two ways of skipping it: a peer with no pinned key, or a reply with no
 *     signature, signed the caller in on the strength of an HTTP 200. Refuses with PEER_KEY_MISSING
 *     or ATTESTATION_UNSIGNED, because the two need different operators to act.
 *   v1.5.0 — 2026-08-23 — Password login answers 403 ACCOUNT_DISABLED for a deactivated account
 *     (BR-04) — after the password check (no state disclosure), before the login-count write.
 *   v1.4.0 — 2026-08-18 — Registration-mode gate (open|invite|closed): POST /v1/ghii is a direct door, 403 REGISTRATION_CLOSED when the node is invite-only or closed.
 *   v1.3.1 — 2026-08-12 — POST /v1/ghii now answers WEAK_PASSWORD for a TOO SHORT password as well.
 *     The schema's own min(8) refused it first as VALIDATION_ERROR, so the handler's strength check
 *     was unreachable for that one case; the length rule now has a single home in
 *     validatePasswordStrength. No API break: same 400, a more specific code and a usable message.
 *   v1.3.0 — 2026-08-07 — POST /v1/ghii writes onboarding.track at account creation (remake phase 0):
 *     new accounts are created on the remake path (K3), and the marker is what keeps the two paths'
 *     funnel numbers apart.
 *   v1.2.0 — 2026-08-07 — POST /v1/ghii/login accepts the account's VERIFIED email as the identifier
 *     (resolved via resolveOwnerByVerifiedEmail; selection only, never an auth factor). Identifier
 *     parsing moved to utils/login-identifier.ts so an email can never be read as a federated GHII.
 *   v1.1.0 — 2026-07-19 — POST /v1/ghii accepts an optional email and, when the node runs with the email
 *     gate on (AIMEAT_EMAIL_CONFIRMATION_REQUIRED), REQUIRES one (EMAIL_REQUIRED) — a supplied email is
 *     recorded + a verification code sent, and a duplicate is refused (EMAIL_TAKEN). OAuth accounts are
 *     verified at sign-in, so they satisfy the gate without this path.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/ghii.ts (max-file-lines)
 */
import type { Router, RequestHandler } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { EmailService } from '../../services/email.js';
import type { PeerInfo } from '../../services/federation.js';
import { coerceTier, tierCeiling } from '../../services/federation-record/tiers.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { fromNodeMachine } from '../../auth/loopback-pass.js';
import { success, error } from '../../middleware/envelope.js';
import { emitChange } from '../../services/event-bus.js';
import { accountNameRefusal, accountNameTaken } from '../../services/account-name/account-name.js';
import { issueJWT } from '../../auth/jwt.js';
import { hashPassword } from '../../services/sign-in/password.js';
import { checkSignInPassword, checkSecondFactor } from '../../services/sign-in/password-check.js';
import { completeOwnerLogin } from './owner-session.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { loginTarpit } from '../../middleware/login-tarpit.js';
import { logger } from '../../utils/logger.js';
import { validatePasswordStrength } from '../../utils/password-validation.js';
import { GhiiRegistrationSchema, GhiiLoginSchema, validateBody } from '../../models/schemas.js';
import { findCodeKeyInvitation } from '../../services/owner/code-key-lookup.js';
import { resolveOwnerByVerifiedEmail } from '../../services/contact-record/verified-email.js';
import { parseLoginIdentifier, readAccountName, remoteNameRefusal } from '../../utils/login-identifier.js';
import { registrationAddressHolder, startRegistrationAddress } from '../../services/sign-in-mail/verification-start.js';
import { registrationRefusal, createAccountRows, createdAccountIsOperator, ownerRegistrationRefusal, announceOwnerRegistered, SetupCodeRefusedError } from '../../services/owner/provisioning.js';
import { eraseOwner } from '../../services/owner/erasure.js';
import { passwordSignInRefusal, passwordWayInRefusal, newPasswordRefusal, twoStepCovers } from '../../services/sign-in/sign-in-policy.js';
import { twoStepArmed } from '../../services/account-facts/two-step.js';
import { twoStepSetupAnswer } from './login-two-step.js';
import { signInRefusalFor } from '../../services/owner/sign-in-refusal.js';
import { roleCallsFor } from '../../services/federation/network/role-calls.js';

export function registerRegisterLoginRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    emailService: EmailService | undefined,
    peers: Map<string, PeerInfo> | undefined,
    registrationLimit: RequestHandler,
): void {
    // POST /v1/ghii — Register a new human identity (no auth required)
    // Creates an owner account + GHII profile in one step
    router.post('/v1/ghii', registrationLimit, validateBody(GhiiRegistrationSchema, config.nodeId), async (req, res) => {
        let { username, display_name } = req.body ?? {};
        const { bio, avatar, locale, password, email } = req.body ?? {};
        const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

        // Registration mode: this is a direct door, refused in 'invite' and 'closed'.
        const modeRefusal = registrationRefusal(config, 'direct');
        if (modeRefusal) {
            res.status(403).json(error(config.nodeId, 'REGISTRATION_CLOSED', modeRefusal));
            return;
        }

        // Password sign-in policy (services/sign-in/sign-in-policy.ts): with it off, or for operators only, an
        // account made here gets no password, except the account that becomes the first operator.
        if (password !== undefined && password !== null && config.passwordSignIn !== 'on') {
            const noPassword = newPasswordRefusal(config, await createdAccountIsOperator(storage));
            if (noPassword) {
                res.status(noPassword.status).json(error(config.nodeId, noPassword.code, noPassword.message));
                return;
            }
        }

        // username is a required non-empty string by GhiiRegistrationSchema, which validateBody
        // enforces ahead of this handler; the guard that used to sit here could not fire.

        // Accept full GHII (e.g. "alice@node-id") -- strip @node-id for local registration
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

        // Strip @node-id from display_name if it matches a GHII pattern (old frontend fallback)
        if (display_name.includes('@')) {
            display_name = display_name.split('@')[0];
        }

        // SECURITY: Validate password strength if provided. This is the ONLY strength gate on the
        // route, and it has to stay that way: GhiiRegistrationSchema deliberately carries no
        // min-length rule, because validateBody runs first and would refuse a short password as
        // VALIDATION_ERROR, which is the wrong code and carries no reason a person can act on.
        if (password !== undefined && password !== null) {
            // The schema already types password as a string; only the strength rule lives here.
            const pwErr = validatePasswordStrength(password);
            if (pwErr) {
                res.status(400).json(error(config.nodeId, 'WEAK_PASSWORD', pwErr));
                return;
            }
        }

        // Hash if provided. The length rule stays in validatePasswordStrength above — when the
        // hash line carried it too, weakening the gate stored NO password instead of refusing.
        const passwordHash = typeof password === 'string' ? await hashPassword(password) : undefined;

        // Check if owner name is already taken
        const existingOwner = await storage.getOwner(username);
        const ghii = `${username}@${config.nodeId}`;

        // Preserve old roles before re-registration (so operator isn't lost)
        let preservedRoles: string[] | null = null;
        // Test mode only: the earlier account of this name was erased, and the answer says so.
        let restarted = false;
        if (existingOwner) {
            if (config.testMode) {
                // Test mode: wipe old account entirely and re-create (E2E test isolation)
                preservedRoles = existingOwner.roles;
                restarted = true;
                // The one account deletion (services/owner/erasure.ts; secaudit 2026-10, C7).
                await eraseOwner(storage, config.nodeId, username, config);
            } else if (config.devMode) {
                // Dev mode: reset credentials only, preserve all data (agents, memory, etc.)
                preservedRoles = existingOwner.roles;
            } else {
                res.status(409).json(error(config.nodeId, 'NAME_TAKEN', `Username "${username}" is already registered`));
                return;
            }
        } else if (await accountNameTaken(storage, config, username)) {
            // The name of a deleted account, kept from others: the answer a name in use gets.
            res.status(409).json(error(config.nodeId, 'NAME_TAKEN', `Username "${username}" is already registered`));
            return;
        }

        // Generate keypair for the owner account
        const keyPair = await generateKeyPair();

        // Dev-mode credential reset: update password + key, preserve everything else
        if (existingOwner && config.devMode && !config.testMode) {
            await storage.updateOwner(username, { publicKey: keyPair.publicKey });
            const existingGhii = await storage.getGHII(ghii);
            if (existingGhii) {
                await storage.updateGHII(ghii, {
                    passwordHash,
                    ...(display_name ? { displayName: display_name } : {}),
                    updatedAt: new Date().toISOString(),
                });
            }

            const token = await issueJWT({
                sub: username,
                owner: username,
                node: config.nodeId,
                roles: preservedRoles ?? ['owner'],
            }, config.jwtTtlSeconds);

            res.set('Cache-Control', 'no-store');
            res.set('Pragma', 'no-cache');
            res.status(200).json(success(config.nodeId, {
                ghii: {
                    ghii,
                    username,
                    display_name: display_name || existingGhii?.displayName,
                },
                owner: { name: username },
                token,
                expires_at: new Date(Date.now() + config.jwtTtlSeconds * 1000).toISOString(),
                owner_private_key: keyPair.privateKey,
                owner_public_key: keyPair.publicKey,
                dev_mode_reset: true,
            }));
            return;
        }

        // Email gate: with AIMEAT_EMAIL_CONFIRMATION_REQUIRED an account cannot be created without an email
        // (OAuth users satisfy this — their IdP email is verified at sign-in); a supplied email must be free.
        if (config.emailConfirmationRequired && !cleanEmail) {
            res.status(400).json(error(config.nodeId, 'EMAIL_REQUIRED',
                'This node requires a verified email to register. Provide an "email" (a code will be sent to confirm it) or sign in with Google/Microsoft/Casdoor.'));
            return;
        }
        // An address another account proved is not refused here: a 409 told anyone whether an
        // address has an account on this node, which the recovery routes are written not to tell.
        // The account keeps the address unproven, as it keeps a free one, so neither this answer nor
        // the account's own profile tells (security review, item 37.4; Jouni, 2026-12-24). The holder
        // is mailed a sign-in link (startRegistrationAddress below; F-fb2e87eb74).
        const addressHolder = cleanEmail ? await registrationAddressHolder(storage, cleanEmail) : null;

        // The operator's registration gate, before any row exists (feature-list audit 89).
        const hookRefusal = await ownerRegistrationRefusal(storage, config, { name: username, displayName: display_name, via: 'direct' });
        if (hookRefusal) {
            res.status(403).json(error(config.nodeId, 'HOOK_REJECTED', hookRefusal));
            return;
        }

        // First real owner gets operator role (same logic as /v1/owners)
        // Self-heal: if no operator exists anywhere, promote this user
        const roles: string[] = ['owner'];
        if (await createdAccountIsOperator(storage)) roles.push('operator');

        // The owner row, the GHII profile and the welcome bonus commit together or not at all: a
        // failure between them had left a taken name with no profile (QA audit E6-02).
        const now = new Date().toISOString();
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
            bio: typeof bio === 'string' ? bio : undefined,
            avatar: typeof avatar === 'string' ? avatar : undefined,
            locale: typeof locale === 'string' ? locale : undefined,
            passwordHash,
            verificationLevel: 0,
            totpEnabled: false,
            notificationEmail: cleanEmail || undefined,  // unverified — does NOT reserve the emailHash
            magicLinkEnabled: cleanEmail ? true : undefined,
            morselBalance: config.welcomeBonus,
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

        // Which onboarding path this account was created on (05-mittaus.md). K3: new accounts get
        // the remake. Written here rather than at first sign-in because a cohort is defined by when
        // the account was CREATED — an account that never returns still belongs to its week.
        // Fire-and-forget: a funnel marker must never be able to fail a registration.
        void import('../../services/onboarding/funnel.js')
            .then(m => m.recordTrack(storage, config, username))
            .catch(err => logger.warn('ghii register: track marker failed', { error: String(err) }));

        // The first row in this person's record, and the reason the feed is never empty on a
        // brand-new account. An account being created IS an event with a real timestamp, and an
        // empty feed on the first screen someone sees reads as broken.
        void import('../../services/account/events.js')
            .then(m => m.recordAccountEvent(storage, {
                ownerGhii: ghii, kind: 'account_created', actorGaii: ghii, link: '/v1/home',
            }, config))
            .catch(err => logger.warn('ghii register: first feed row failed', { error: String(err) }));

        // The operator's welcome into the new mailbox. Same fire-and-forget contract as above.
        void import('../../services/welcome/message.js')
            .then(m => m.sendOperatorWelcome(storage, config, username))
            .catch(err => logger.warn('ghii register: welcome message failed', { error: String(err) }));

        // Kick off email verification when an email was supplied (see helper).
        let verificationId: string | null = null;
        let emailSent = false;
        if (cleanEmail) {
            ({ verificationId, emailSent } = await startRegistrationAddress(
                storage, config, emailService, username, cleanEmail, addressHolder, typeof locale === 'string' ? locale : undefined));
        }

        // SECURITY: Prevent caching of response containing private key
        res.set('Cache-Control', 'no-store');
        res.set('Pragma', 'no-cache');
        res.status(201).json(success(config.nodeId, {
            ghii: {
                ghii: ghiiRecord.ghii,
                username: ghiiRecord.username,
                display_name: ghiiRecord.displayName,
                bio: ghiiRecord.bio,
                avatar: ghiiRecord.avatar,
                locale: ghiiRecord.locale,
                verification_level: ghiiRecord.verificationLevel,
                created_at: ghiiRecord.createdAt,
            },
            owner: {
                name: owner.name,
                roles: owner.roles,
            },
            verification_id: verificationId,
            email_sent: emailSent,
            private_key: keyPair.privateKey,
            public_key: keyPair.publicKey,
            has_password: !!passwordHash,
            note: 'SECURITY: Store the private key securely. It cannot be retrieved again. Consider client-side key generation for enhanced security.',
            ...(restarted ? {
                restarted: true,
                restarted_note: `This node runs in test mode, and an account named "${username}" already existed: it was erased with everything `
                    + 'it held (its organisms, extensions, apps, agents and memory) and this account was made in its place. A script that '
                    + 'registers the same name again starts from nothing each time; to keep what the account holds, sign in with POST /v1/ghii/login.',
            } : {}),
        }, [
            { description: 'Create an agent for your identity', method: 'POST', url: '/v1/agents' },
            { description: 'Update your GHII profile', method: 'PUT', url: '/v1/ghii' },
            { description: 'View your public profile', method: 'GET', url: `/v1/ghii/${encodeURIComponent(ghii)}` },
        ]));
        emitChange('ghii');
    });

    // POST /v1/ghii/login — Login with username + password from any device
    // Mints a fresh owner keypair only when the client has none locally
    // (request_owner_key) or the owner has no key yet; otherwise reuses the
    // existing key so other devices keep their refresh capability.
    router.post('/v1/ghii/login', loginTarpit(config), rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs })), validateBody(GhiiLoginSchema, config.nodeId), async (req, res) => {
        const { totp_code, backup_code } = req.body ?? {};
        let { username, password } = req.body ?? {};
        // Only mint a fresh owner signing key when the client has none locally.
        const wantsOwnerKey = req.body?.request_owner_key === true;

        // username and password are required non-empty strings by GhiiLoginSchema (validateBody
        // above), unless a code key comes alone: the account is the one the key made, and the key is
        // checked below as its password, so every rule of a password sign-in holds for it. A key that
        // names no account answers exactly as a wrong password does.
        let keyAccount: string | null = null;
        if (typeof req.body?.key === 'string') {
            const inv = await findCodeKeyInvitation(storage, config, req.body.key);
            if (!inv) {
                res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'Invalid username or password'));
                return;
            }
            username = inv.provisionedOwner as string;
            password = req.body.key.trim();
            keyAccount = username;
        }

        // An email, a full GHII (local or federated), or a bare handle — see login-identifier.ts.
        // An email only SELECTS the account by its verified address; the password stays the sole
        // auth factor, and an address matching nothing answers exactly like a wrong password.
        const identifier = parseLoginIdentifier(username, config.nodeId);
        const federatedNodeId = identifier.federatedNodeId;
        let loginName = identifier.localName;

        // Password sign-in policy (services/sign-in/sign-in-policy.ts), before any password is read: `off`
        // refuses every account. A visitor from another node holds no operator role here, so
        // `operators` refuses it too.
        const passwordOff = federatedNodeId ? passwordWayInRefusal(config, null) : passwordSignInRefusal(config);
        if (passwordOff) {
            res.status(passwordOff.status).json(error(config.nodeId, passwordOff.code, passwordOff.message));
            return;
        }
        if (identifier.kind === 'email') {
            // An address of no account goes on as an empty name, which no account has, so its refusal
            // takes the time of a wrong password (checkSignInPassword below).
            const resolved = await resolveOwnerByVerifiedEmail(storage, identifier.localName);
            loginName = resolved.ok ? resolved.ownerName : '';
        }

        // --- A person of another node: they sign in on their home node ---
        if (federatedNodeId) {
            if (!peers || peers.size === 0) {
                res.status(400).json(error(config.nodeId, 'FEDERATION_UNREACHABLE',
                    `Cannot reach home node ${federatedNodeId}. No federation peers configured.`));
                return;
            }

            // Find a direct peer route to the home node
            const homePeer = [...peers.values()].find(
                p => p.nodeId === federatedNodeId && p.status === 'active',
            );
            if (!homePeer) {
                res.status(400).json(error(config.nodeId, 'FEDERATION_UNREACHABLE',
                    `Cannot reach home node ${federatedNodeId}. No active peer route found.`));
                return;
            }

            // Check node-level federation auth policy
            if (config.federationAuthPolicy === 'disabled') {
                res.status(403).json(error(config.nodeId, 'FEDERATION_AUTH_DISABLED',
                    'This node does not accept federated logins'));
                return;
            }
            // `all_peers` means every peer whose link can carry a sign-in. A contact link and a
            // packages-only peer cannot (tierCeiling), whatever the node-wide policy says.
            if ((config.federationAuthPolicy === 'specific_peers' && !homePeer.allowFederatedAuth)
                || !tierCeiling(coerceTier(homePeer.tier)).allowFederatedAuth) {
                res.status(403).json(error(config.nodeId, 'FEDERATION_AUTH_NOT_ALLOWED',
                    'This node does not accept sign-ins from there. Sign in on your home node instead.'));
                return;
            }

            // A node whose role in a network names its calls reaches this node only through those calls,
            // here as on the attestation sign-in (routes/ghii/login-federated.ts; federation phase D.2).
            if (await roleCallsFor(storage, config.nodeId, homePeer.nodeId)) {
                res.status(403).json(error(config.nodeId, 'CALLS_ONLY',
                    `Use your own node: the people of ${homePeer.nodeId} reach this node only through the calls its role in the network names.`));
                return;
            }

            // The password stays with the person and their home node, which vouches for them here
            // (routes/ghii/login-federated.ts; decision 2026-12-13, P5). It is not read or sent on.
            res.status(409).json(error(config.nodeId, 'FEDERATED_SIGN_IN_AT_HOME',
                `Sign in on your home node, ${homePeer.nodeId}. It vouches for you to this node, and your password stays there.`,
                409, {
                    home_node: homePeer.nodeId,
                    start_url: `/v1/ghii/login/federated/start?home=${encodeURIComponent(homePeer.nodeId)}`,
                }));
            return;
        }

        const ghii = `${loginName}@${config.nodeId}`;

        // The password, its lock and the hash upgrade: services/sign-in/password-check.ts, the one check every
        // route that takes a password calls. An unknown name and an account with no password are
        // refused there as a wrong password is, in the same words and the same time (Core AUTH-06).
        const found = await storage.getGHII(ghii);
        const pw = await checkSignInPassword(storage, config, found, password);
        if (!pw.ok) {
            res.status(pw.status).json(error(config.nodeId, pw.code, pw.message));
            return;
        }
        // The check passes no missing account.
        const ghiiRecord = found!;

        // `operators`: the password was right, and only now is the role read, so a non-operator gets
        // the answer `off` gives and nothing tells which accounts are operators.
        const account = await storage.getOwner(loginName);
        const notForThisAccount = passwordWayInRefusal(config, account);
        if (notForThisAccount) {
            res.status(notForThisAccount.status).json(error(config.nodeId, notForThisAccount.code, notForThisAccount.message));
            return;
        }

        // Email confirmation check — if operator requires it, block unverified users.
        // The password was already verified above, so we return a machine-readable signal
        // letting the sign-in modal collect/confirm an email and finish account setup.
        // `has_email` distinguishes legacy accounts with no email at all (attach one) from
        // accounts registered with an unverified email (prefill + resend a code).
        // A code key that came alone gets its account's username too: the sign-in window confirms the
        // address with the username and the key (POST /v1/ghii/login/attach-email), and the holder
        // has no other place to learn it before the first sign-in. Only the right key reaches here.
        if (config.emailConfirmationRequired && ghiiRecord.verificationLevel < 1) {
            res.status(403).json(error(config.nodeId, 'EMAIL_NOT_VERIFIED',
                'Email verification is required before you can log in. Check your email for the verification code.',
                undefined, { email_required: true, has_email: !!ghiiRecord.notificationEmail, ...(keyAccount ? { username: keyAccount } : {}) }));
            return;
        }

        // The second factor of an account with TOTP on (services/sign-in/password-check.ts).
        const second = await checkSecondFactor(storage, config, ghiiRecord, { totp_code, backup_code });
        if (!second.ok) {
            res.status(second.status).json(error(config.nodeId, second.code, second.message));
            return;
        }

        // Required two-step sign-in (services/sign-in/sign-in-policy.ts): a covered account with no code app
        // gets no session, but a setup token to enrol with (login-two-step.ts). A deactivated account
        // and one whose home is another node get their own answer first, as completeOwnerLogin gives it.
        if (!twoStepArmed(ghiiRecord) && twoStepCovers(config, account)) {
            const refused = signInRefusalFor(account, loginName);
            if (refused) {
                res.status(403).json(error(config.nodeId, refused.code, refused.message, 403, refused.home ? { home_node: refused.home } : undefined));
                return;
            }
            await twoStepSetupAnswer(storage, config, res, ghiiRecord);
            return;
        }

        // The credential checked out. Everything from here — the deactivation refusal, the login
        // count, the owner key, the session and the response — is shared with the passkey door.
        await completeOwnerLogin(config, storage, req, res, { ghiiRecord, loginName, wantsOwnerKey });
    });
}
