/**
 * @file src/routes/ghii/recovery.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GHII email-verification, password reset/change, and account recovery routes:
 *   POST /v1/ghii/email/verify, /email/confirm, /password/reset-request, /password/reset,
 *   /password/change, /account/recover. Extracted from src/routes/ghii.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-28 — A password reset and a password change also end the permission of the person's home
 *     computers to act in the account (services/owner/own-computers.ts; Jouni, 2026-12-28).
 *   2026-12-25 — A reset code and an address code are stored only while the account stands (security review
 *     portion 58, C1).
 *   2026-12-25 — The proven address is linked in address books only while the account it was read for stands
 *     (security review portion 59, F-e8f33f27eb).
 *   2026-12-24 — A first password set from a session is noted with its time, so it does not confirm the
 *     erasure of the account in that same session (services/owner/erasure-confirmation.ts).
 *   2026-12-25 — /password/reset answers 403 SIGN_IN_AT_HOME, after the right code and before it is spent,
 *     for an account whose home is another node (security review portion 53, C5). /email/confirm spends
 *     its code after the last refusal, in one conditional write (coherence remark 1).
 *   2026-12-23 — A password reset and a password change also end every computer approved to back up the
 *     account (services/backup-computers/).
 *   2026-12-23 — The username reminder is written in Spanish for an account in Spanish.
 *   2026-12-15 — Each new reset code starts at zero failed tries; it took over the failed tries of the
 *     code it replaced, so anyone who knew the account name could keep the person's reset refused
 *     (F-36d5e168fb). The five reset mails an address gets in an hour still bound a guesser.
 *   2026-12-15 — /email/confirm and /password/reset count a guess before they compare it, with the one
 *     check every emailed code takes (services/email/code-check.ts; F-497afad884, R5), and /email/confirm
 *     has a limiter of its own (N2). A deactivated account is mailed no reset code and no username, and
 *     its password is not reset: 403 ACCOUNT_DISABLED after the right code (coherence C3). One address
 *     gets at most five reset mails and five username reminders an hour, whoever asks
 *     (services/email/sign-in-mail-limit.ts; F-41c0b50763). The reset request and the reminder answer
 *     after the same time whether or not an account was found (utils/even-answer.ts; F-bc4892b134). A
 *     proven address turns sign-in links on, as verify-email does, except on an account that signs in
 *     through an identity provider (coherence C2).
 *   2026-12-10 — The rate limit reads its setting (rate_limits.account_recovery; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   2026-12-02 — /password/reset-request and /password/reset take an email address in `username` as the
 *     sign-in does (services/owner/recovery-address.ts resetAccountName). An address in the field was read as
 *     a name, matched nothing, and the answer still said a code was sent.
 *   2026-11-12 — An account made from an emailed invitation, whose invited address was never proven,
 *     gets the reset code and the username reminder at that address, and a reset made with that code
 *     proves the address (services/owner/recovery-address.ts invitedRecoveryAddress). Such an account had no
 *     way back in after a forgotten password (reported from an organisation node on 4.3.0).
 *     bindProvenAddress is the one place a returned code marks an address proven in this file.
 *   2026-11-08 — The held first sign-in credentials go only to an address whose code was asked for after
 *     that sign-in (secaudit2026nov08 round 14, attach-email:pending-code-key-accepts-any-address).
 *   2026-11-05 — A verified address receives the first sign-in's credentials that waited for it
 *     (key-credentials.ts sendHeldKeyCredentials; codebase analysis 2026-11-03, decision 14a of 2026-11-05).
 *   2026-11-04 — The code, reset and username mails go through mail-gate.ts sendMail as sign-in mail (codebase analysis 2026-11-03, item B3).
 *   2026-11-02 — The password sign-in policy (services/sign-in/sign-in-policy.ts): with it off,
 *     /password/reset-request and /password/reset answer 403 PASSWORD_SIGN_IN_OFF before anything is
 *     read; under `operators` the reset refuses a non-operator after the code and before it is spent.
 *     /password/change refuses a new password the same way (IT review).
 *   2026-10-27 — A password reset or change tells the person which of their Full and operator access
 *     tokens still act as them (services/owner-tokens-kept-notice.ts; secaudit2026oct26,
 *     owner-level-pat-session-survives-reset).
 *   2026-10-27 — POST /v1/ghii/email/confirm answers 409 EMAIL_CHANGED, and marks nothing, when the recovery
 *     address changed after the code was sent; the reset code and the username go only to the address
 *     whose hash is the proven one (services/owner/recovery-address.ts). A reset code's guess is counted
 *     before it is compared, in one conditional write, and a right code is spent before the password
 *     is set (secaudit2026oct26: email-confirm-binds-hash-not-current-recovery-address,
 *     password-reset-attempt-cap-read-then-write).
 *   2026-10-22 — A password reset ends every sign-in session of the person, and a password change every
 *     one but the session it was made from; the account's agents keep theirs (secaudit2026oct22,
 *     password-reset-keeps-owner-sessions).
 *   2026-10-16 — A completed password reset or change writes the account event password_changed (how:
 *     reset, changed or set) and an info log line; a wrong reset code writes a refusal-log line (QA audit
 *     E2-03, S1-02).
 *   2026-10-16 — The emailed codes come from crypto.randomInt (utils/one-time-code.ts), not Math.random;
 *     the reset, reset-request and account-recover limits count per client address; a new reset code
 *     keeps the failed attempts of the live code it replaces (QA audit F02a-02).
 *   v1.6.0 — 2026-10-09 — A password reset and a password change replace the owner's signing key, so
 *     the deprecated owner-key sign-in does not outlive them (secrets audit 2026-10-09, S2).
 *   v1.5.0 — 2026-10-05 — The password change checks the current password with checkPassword
 *     (services/sign-in/password-check.ts), so the account's lock and attempt count apply (secaudit 2026-10, C1).
 *   v1.4.0 — 2026-10-01 — POST /v1/ghii/email/confirm applies the open app roster invitations of the
 *     address it confirms (services/app-member-invites.ts), beside the contact promotion.
 *   v1.3.0 — 2026-09-29 — Password reset: only the newest code works (earlier pending codes expire
 *     at the request; SQLite had checked the OLDEST, so asking twice made the newest mail's code
 *     INVALID_CODE), the mail is the reset template instead of the email-verification one, and the
 *     username is taken lower-case in both steps. Found by the shop's test on a sold customer node.
 *   v1.2.0 — 2026-08-11 — Security audit H-1/H-7: the password and the recovery address are behind
 *     requireOwnerPrincipal(). H-5 stopped a repointed address from opening the reset rail on the
 *     PREVIOUS address's verification mark; it left the loop, because the principal that repointed
 *     the address also owns the new mailbox and could confirm it. Every handler here keys off
 *     req.auth.owner, which is the human's account name on an agent, ecosystem or app-grant token.
 *   v1.1.0 — 2026-08-10 — Security audit H-5: changing notificationEmail un-verifies it. The
 *     unauthenticated reset flow mails its code to that address and gates only on emailVerifiedAt,
 *     a mark from the PREVIOUS address, so repointing it was an account-takeover step.
 *   v1.1.0 — 2026-07-19 — email/confirm refuses an email already verified on another account
 *     (EMAIL_TAKEN) — upholding one-email-per-account-per-node ahead of the DB unique index.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/ghii.ts (max-file-lines)
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, GHIIRecord } from '../../storage/interface.js';
import type { EmailService } from '../../services/email.js';
import { sendMail } from '../../services/mail-gate.js';
import { requireAuth, requireOwnerPrincipal } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { accountsNow } from '../../services/account/late-write.js';
import { emitChange } from '../../services/event-bus.js';
import { createHash, randomBytes } from 'node:crypto';
import { hashPassword } from '../../services/sign-in/password.js';
import { checkPassword } from '../../services/sign-in/password-check.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { usageLimitOptions } from '../../config/usage-limits.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { logger } from '../../utils/logger.js';
import { appendMailLog } from '../../services/notifications/settings.js';
import { passwordResetEmail } from '../../services/email/template-reset.js';
import { validatePasswordStrength } from '../../utils/password-validation.js';
import { promoteContactsForVerifiedEmail } from '../../services/contact-record/verified-email.js';
import { applyAppInvitesForVerifiedEmail } from '../../services/app/member-invites.js';
import { sendHeldKeyCredentials } from '../../services/owner/key-credentials.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { recordAccountEvent } from '../../services/account/events.js';
import { recordAuthFailure } from '../../services/security/auth-audit.js';
import { auditContext } from '../../auth/deny.js';
import { sixDigitCode } from '../../utils/one-time-code.js';
import { endPersonSessionsAfterPasswordChange } from '../../services/owner/session.js';
import { signInRefusalFor } from '../../services/owner/sign-in-refusal.js';
import { recoveryAddressIs, provenRecoveryAddress, invitedRecoveryAddress, accountsInvitedAt, resetAccountName, EMAIL_CHANGED_MESSAGE } from '../../services/owner/recovery-address.js';
import { emailHashOf } from '../../services/owner/provisioning.js';
import { tellOwnerTokensKept } from '../../services/owner/tokens-kept-notice.js';
import { noteFirstPassword } from '../../services/owner/erasure-confirmation.js';
import { endOwnComputers } from '../../services/owner/own-computers.js';
import { passwordSignInRefusal, newPasswordRefusal, hasIdentityProviderLink } from '../../services/sign-in/sign-in-policy.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { checkEmailCode } from '../../services/email/code-check.js';
import { takeSignInMail, recipientKey } from '../../services/email/sign-in-mail-limit.js';
import { evenAnswer } from '../../utils/even-answer.js';

/**
 * Replace the owner's Ed25519 signing key and hand the new private half to nobody. The key signs in
 * at POST /v1/auth/token (deprecated owner-key sign-in); a password reset or change has to end that
 * too. A person who still wants the key asks for a fresh one at sign-in (request_owner_key).
 */
async function replaceOwnerSigningKey(storage: Storage, ownerName: string): Promise<void> {
    const { publicKey } = await generateKeyPair();
    await storage.updateOwner(ownerName, { publicKey });
}

/** Whether the address with this hash is verified on an account other than `ghii`. */
async function verifiedElsewhere(storage: Storage, ghii: string, emailHash: string): Promise<boolean> {
    const holder = await storage.getGHIIByEmailHash(emailHash);
    return !!holder && holder.ghii !== ghii;
}

/**
 * Mark the address with hash `emailHash` as the account's proven recovery address, after a code
 * mailed to it came back, and do what a proven address unlocks: address-book entries that named it
 * become this person (TARGET-063), app roster invitations to it become memberships, and a code key's
 * held first sign-in credentials go out. Those three are best-effort; recovery never fails on them.
 * Writes nothing and answers false when the address is verified on another account
 * (one email per account per node, ahead of the DB partial-unique index).
 */
async function bindProvenAddress(storage: Storage, config: AimeatConfig, ghii: string, emailHash: string, codeAskedAt: string): Promise<boolean> {
    if (await verifiedElsewhere(storage, ghii, emailHash)) return false;
    // A proven address turns sign-in links on, as POST /v1/ghii/verify-email does. An address change
    // turns them off (POST /v1/ghii/email/verify, PUT /v1/ghii), and only verify-email turned them back
    // on, so a person who changed their address asked for a link, was told it was sent, and got no
    // mail (coherence C2). An account that signs in through an identity provider is left as it is:
    // it was made with a proven address and no links, and the provider is its way in.
    const current = await storage.getGHII(ghii);
    await storage.updateGHII(ghii, {
        emailHash,
        emailVerifiedAt: new Date().toISOString(),
        verificationLevel: 1,
        verificationMethod: 'email',
        ...(hasIdentityProviderLink(current) ? {} : { magicLinkEnabled: true }),
    });
    await promoteContactsForVerifiedEmail(storage, emailHash, ghii, current?.createdAt)
        .catch(err => { logger.warn('recovery: contact promotion is best-effort', { error: String(err) }); });
    await applyAppInvitesForVerifiedEmail(storage, config.nodeId, emailHash, ghii)
        .catch(err => { logger.warn('recovery: app invitations are best-effort', { error: String(err) }); });
    await sendHeldKeyCredentials(storage, config, ghii, codeAskedAt);
    return true;
}

/**
 * The work behind POST /v1/ghii/password/reset-request: find the account the field names, and mail a
 * reset code to its proven (or invited) address. Nothing is mailed for a field that names no account,
 * an account without such an address, a deactivated account, or an address that has had
 * SIGN_IN_MAIL_LIMIT reset mails this hour. The route answers the same in every case.
 */
async function mailResetCode(storage: Storage, config: AimeatConfig, emailService: EmailService | undefined, rawUsername: string): Promise<void> {
    // A username, this node's full identity or an email address, read as the sign-in reads it
    // (resetAccountName). Account names are stored lower-case; the reset below resolves the field
    // the same way, so it looks the code up under this same name.
    const username = await resetAccountName(storage, config.nodeId, rawUsername);

    const ghii = username ? `${username}@${config.nodeId}` : null;
    const account = await accountsNow(storage, ghii);
    const ghiiRecord = ghii ? await storage.getGHII(ghii) : null;

    // Only to the address that was proven: notificationEmail whose hash is the proven emailHash
    // (secaudit2026oct26). An account made from an invitation, whose invited address was never
    // proven, gets the code at that address: it reaches the invited mailbox, and the code coming
    // back proves the address (services/owner/recovery-address.ts invitedRecoveryAddress). Before this
    // such an account had no way back in after a forgotten password.
    const provenTo = ghiiRecord?.emailVerifiedAt ? provenRecoveryAddress(ghiiRecord) : null;
    const invitedTo = !provenTo && ghiiRecord ? await invitedRecoveryAddress(storage, ghiiRecord) : null;
    const resetTo = provenTo ?? invitedTo;
    // A DEACTIVATED ACCOUNT IS SENT NO RESET CODE, as it is sent no sign-in link (sign-in-mail/login-link.ts
    // sendLoginLink): the password it would set would outlive the deactivation (coherence C3).
    const disabled = !!(username && ghiiRecord && (await storage.getOwner(username))?.disabledAt);
    if (!username || !ghiiRecord || !resetTo || !emailService?.enabled || disabled) {
        if (ghiiRecord) logger.info(`Password reset skipped: email=${!!ghiiRecord.notificationEmail} verified=${!!ghiiRecord.emailVerifiedAt} proven=${!!provenTo} invited=${!!invitedTo} service=${!!emailService?.enabled} disabled=${disabled}`);
        return;
    }
    // At most SIGN_IN_MAIL_LIMIT reset mails an hour to one address, whoever asks: the route's limiter
    // counts per network address only (F-41c0b50763). Over it nothing is written, so the code mailed
    // last still works.
    if (!takeSignInMail('reset', recipientKey(resetTo)).ok) {
        logger.info('Password reset skipped: the address has had the most reset mails this hour', { account: ghiiRecord.ghii });
        return;
    }

    const code = sixDigitCode();
    const codeHash = createHash('sha256').update(code).digest('hex');
    const now = new Date().toISOString();
    const verId = randomBytes(16).toString('hex');

    // ONLY THE NEWEST CODE WORKS. A person who asks twice has two codes in the mailbox, and
    // the reset reads one pending code: SQLite took the OLDEST (no ORDER BY), so the code in
    // the newest mail was refused as INVALID_CODE (found on a sold customer node,
    // 2026-09-29). Earlier codes expire here, so the answer is the same on both backends.
    //
    // EACH NEW CODE STARTS AT ZERO FAILED TRIES (Jouni, 2026-12-15; F-36d5e168fb). The new code
    // used to take over the failed tries of the code it replaced, so anyone who knew the account
    // name could ask a code, guess wrong five times and keep the person's own reset refused. A
    // guesser is bounded by the five tries each code allows and by the five reset mails an address
    // gets in an hour (SIGN_IN_MAIL_LIMIT above): at most 25 guesses an hour against 900 000 codes.
    for (let i = 0; i < 20; i++) {
        const older = await storage.getActiveEmailVerification(username, 'password_reset');
        if (!older) break;
        await storage.updateEmailVerification(older.id, { status: 'expired' });
    }

    await account.write(() => storage.createEmailVerification({
        id: verId,
        ownerName: username,
        // The address the code goes to; the reset proves it when it was the invited one.
        emailHash: emailHashOf(resetTo),
        code: codeHash,
        purpose: 'password_reset',
        status: 'pending',
        attempts: 0,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(), // 10 min
        createdAt: now,
        verifiedAt: null,
    }));

    // The reset template, not the email-verification one: that mail said "verify your email
    // address" under the same subject as the sign-up code (email-template-reset.ts).
    const m = passwordResetEmail(code, ghiiRecord.locale);
    const sent = await sendMail(emailService, { kind: 'sign-in', to: resetTo, why: 'The reset code, to the address the account proved (provenRecoveryAddress) or the invitation that made it was sent to (invitedRecoveryAddress).' },
        { form: 'html', subject: m.subject, html: m.html, text: m.text }) === 'sent';
    if (sent) {
        await appendMailLog(storage, ghiiRecord.ghii, { kind: 'password_reset', subject: 'password reset code' });
        logger.info('Password reset code sent successfully');
    } else {
        logger.warn('Password reset code email failed to send');
    }
}

/**
 * The work behind POST /v1/ghii/account/recover: mail the username to the address that proved it, or
 * to the accounts an invitation to it made and which never proved it. Nothing goes to a deactivated
 * account (coherence C3), nor to an address that has had SIGN_IN_MAIL_LIMIT reminders this hour
 * (F-41c0b50763). The route answers the same in every case.
 */
async function mailUsernameReminder(storage: Storage, config: AimeatConfig, emailService: EmailService | undefined, email: string): Promise<void> {
    const normalizedEmail = email.toLowerCase().trim();
    const emailHash = createHash('sha256').update(normalizedEmail).digest('hex');
    const provenHolder = await storage.getGHIIByEmailHash(emailHash);

    // The username goes to the address that was proven, never to one written since
    // (secaudit2026oct26). With no account proving it, the accounts an invitation to this
    // address made and which never proved it get theirs there (invitedRecoveryAddress).
    const provenTo = provenRecoveryAddress(provenHolder);
    const recipients: Array<{ rec: GHIIRecord; to: string }> = provenHolder && provenTo
        ? [{ rec: provenHolder, to: provenTo }]
        : provenHolder ? [] : (await accountsInvitedAt(storage, config.nodeId, normalizedEmail)).map(rec => ({ rec, to: rec.notificationEmail! }));
    for (const { rec, to } of emailService?.enabled ? recipients : []) {
        if ((await storage.getOwner(rec.ownerName))?.disabledAt) continue;
        if (!takeSignInMail('username', recipientKey(to)).ok) {
            logger.info('Username reminder skipped: the address has had the most reminders this hour', { account: rec.ghii });
            continue;
        }
        const locale = rec.locale;
        const subject = locale === 'fi' ? 'AIMEAT-tilisi käyttäjätunnus' : locale === 'es' ? 'Tu nombre de usuario de AIMEAT' : 'Your AIMEAT Username';
        const body = locale === 'fi'
            ? `Käyttäjätunnuksesi on: ${rec.username}\n\nJos et pyytänyt tätä, voit ohittaa tämän viestin.`
            : locale === 'es'
                ? `Tu nombre de usuario es: ${rec.username}\n\nSi no lo pediste, puedes ignorar este mensaje.`
                : `Your username is: ${rec.username}\n\nIf you did not request this, you can safely ignore this email.`;
        const sent = await sendMail(emailService!, { kind: 'sign-in', to, why: 'The username reminder, to the address the account proved (provenRecoveryAddress) or the invitation that made it was sent to (invitedRecoveryAddress).' },
            { form: 'notification', subject, body }) === 'sent';
        if (sent) await appendMailLog(storage, rec.ghii, { kind: 'username', subject });
    }
}

export function registerRecoveryRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    emailService: EmailService | undefined,
): void {
    // ── Phase 1.4 — Email Verification, Password Reset, Account Recovery ──

    // POST /v1/ghii/email/verify — Send verification code to verify email (account holder only)
    //
    // SECURITY (audit H-7): this writes notificationEmail AND returns the verification id, so one
    // principal could point the recovery address at its own mailbox, confirm it below, and then
    // have the unauthenticated reset rail mail a reset code there. Four calls, ending in a password
    // the person does not know, and it worked from an agent JWT, a GEAI token or an app grant
    // because every one of them carries the human's account name in req.auth.owner.
    router.post('/v1/ghii/email/verify', requireAuth(), requireOwnerPrincipal(), rateLimit({ max: 3, windowMs: 10 * 60 * 1000 }), async (req, res) => {
        const ownerName = req.auth!.owner;
        const account = await accountsNow(storage, `${ownerName}@${config.nodeId}`);
        const { email } = req.body ?? {};

        if (!email || typeof email !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'email is required'));
            return;
        }

        // Basic email format validation (shared, length-capped — CodeQL ReDoS)
        if (!isValidEmail(email)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Invalid email format'));
            return;
        }

        const ghiiRecord = await storage.getGHIIByOwner(ownerName);
        if (!ghiiRecord) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found'));
            return;
        }

        const normalizedEmail = email.toLowerCase().trim();
        const emailHash = createHash('sha256').update(normalizedEmail).digest('hex');
        const code = sixDigitCode();
        const codeHash = createHash('sha256').update(code).digest('hex');
        const now = new Date().toISOString();
        const verId = randomBytes(16).toString('hex');

        await account.write(() => storage.createEmailVerification({
            id: verId,
            ownerName,
            emailHash,
            code: codeHash,
            purpose: 'email_verification',
            status: 'pending',
            attempts: 0,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(), // 10 min
            createdAt: now,
            verifiedAt: null,
        }));

        // Store notificationEmail on GHII so we know what email to associate after confirmation.
        //
        // SECURITY (audit H-5): POST /v1/ghii/password/reset-request mails its code to
        // notificationEmail and gates only on emailVerifiedAt being set — a mark left over from the
        // PREVIOUS address. Writing a new address while that mark stands hands the account to
        // whoever controls the new mailbox, which is why this endpoint was an account-takeover step
        // rather than a settings change. Pointing the address somewhere new therefore un-verifies
        // it, and the recovery rail stays closed until the code below is confirmed. Re-sending to
        // the address already verified changes nothing.
        const ghii = `${ownerName}@${config.nodeId}`;
        const emailChanged = ghiiRecord.emailHash !== emailHash;
        await storage.updateGHII(ghii, {
            notificationEmail: normalizedEmail,
            ...(emailChanged ? { emailVerifiedAt: null, magicLinkEnabled: false } : {}),
        });

        // Send verification email if service is available
        if (emailService?.enabled) {
            const locale = ghiiRecord.locale;
            const sent = await sendMail(emailService, { kind: 'sign-in', to: normalizedEmail, why: 'The code that proves the address the account holder just gave.' },
                { form: 'verification-code', code, locale }) === 'sent';
            if (sent) await appendMailLog(storage, ghiiRecord.ghii, { kind: 'verification', subject: 'verification code' });
        }

        res.json(success(config.nodeId, {
            ok: true,
            message: 'Verification code sent',
            verification_id: verId,
        }));
    });

    // POST /v1/ghii/email/confirm — Confirm email verification code (account holder only)
    // The other half of the loop above: confirming is what re-opens the reset rail on the address.
    // The limiter every other code check has (verify-email's, keyed by the caller), beside the per-code
    // cap below (coherence N2).
    router.post('/v1/ghii/email/confirm', requireAuth(), requireOwnerPrincipal(), rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs })), async (req, res) => {
        const ownerName = req.auth!.owner;
        const { code, verification_id } = req.body ?? {};

        if (!code || typeof code !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'code is required'));
            return;
        }

        // Find the most recent pending email_verification for this owner
        let record;
        if (verification_id && typeof verification_id === 'string') {
            record = await storage.getEmailVerification(verification_id);
            if (record && record.ownerName !== ownerName) record = null;
        } else {
            record = await storage.getActiveEmailVerification(ownerName, 'email_verification');
        }

        if (!record || record.status !== 'pending') {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No pending verification found'));
            return;
        }

        // The expiry, the five-try cap and the compare, with the guess counted before it is compared
        // (services/email/code-check.ts): guesses sent at the same moment passed the cap together
        // when the count was read, compared and written back (F-497afad884).
        const checked = await checkEmailCode(storage, record, code, { expired: 'Verification code has expired', wrong: 'Invalid verification code' });
        if (!checked.ok) {
            res.status(checked.status).json(error(config.nodeId, checked.code, checked.message));
            return;
        }

        // The code proves the address it was sent to. When the recovery address changed after that
        // (a second address started, or an agent wrote another), the proof belongs to an address the
        // reset would no longer mail, so it marks nothing and the row stays pending
        // (secaudit2026oct26, email-confirm-binds-hash-not-current-recovery-address).
        const ghii = `${ownerName}@${config.nodeId}`;
        if (!(await recoveryAddressIs(storage, ghii, record.emailHash))) {
            res.status(409).json(error(config.nodeId, 'EMAIL_CHANGED', EMAIL_CHANGED_MESSAGE));
            return;
        }

        // An address verified on another account stays that account's, and the code is not used up.
        const refuseTaken = () => { res.status(409).json(error(config.nodeId, 'EMAIL_TAKEN', 'That email is already verified on another account.')); };
        if (await verifiedElsewhere(storage, ghii, record.emailHash)) { refuseTaken(); return; }

        // Spent in one conditional write: of two requests with the right code one goes on.
        if (!(await storage.spendEmailVerification(record.id, new Date().toISOString()))) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No pending verification found'));
            return;
        }

        // The address becomes the proven one, with what that unlocks (bindProvenAddress).
        if (!(await bindProvenAddress(storage, config, ghii, record.emailHash, record.createdAt))) { refuseTaken(); return; }

        res.json(success(config.nodeId, {
            ok: true,
            verified: true,
        }));
        emitChange('ghii');
    });

    // POST /v1/ghii/password/reset-request — Request password reset (NO auth)
    // The three unauthenticated routes here count requests per client address (keyBy 'ip'). Without
    // it the limiter keyed on the token's identity, so every identity a caller held had its own
    // bucket, and with anonymous mode on every caller shared one (QA audit F02a-02).
    router.post('/v1/ghii/password/reset-request', rateLimit(usageLimitOptions(config, 'accountRecovery', { keyBy: 'ip' })), async (req, res) => {
        const rawUsername = (req.body ?? {}).username;

        // Password sign-in off (services/sign-in/sign-in-policy.ts): no reset code is mailed, because the
        // password it would set signs nobody in. Under `operators` the code goes out as before and the
        // reset below refuses a non-operator after the code, so this answer tells no role.
        const passwordOff = passwordSignInRefusal(config);
        if (passwordOff) {
            res.status(passwordOff.status).json(error(config.nodeId, passwordOff.code, passwordOff.message));
            return;
        }

        if (!rawUsername || typeof rawUsername !== 'string') {
            // Always return same response to not reveal if account exists
            res.json(success(config.nodeId, {
                ok: true,
                message: 'If account has verified email, code was sent',
            }));
            return;
        }
        // The account is looked up, and the code written and mailed, inside evenAnswer: the answer
        // comes after the same time whether or not the field names an account with an address
        // (utils/even-answer.ts; F-bc4892b134).
        await evenAnswer(() => mailResetCode(storage, config, emailService, rawUsername), 'password reset request');

        // Always return same response to not reveal if account exists
        res.json(success(config.nodeId, {
            ok: true,
            message: 'If account has verified email, code was sent',
        }));
    });

    // POST /v1/ghii/password/reset — Reset password with code (NO auth)
    router.post('/v1/ghii/password/reset', rateLimit(usageLimitOptions(config, 'accountRecovery', { keyBy: 'ip' })), async (req, res) => {
        const { username: rawUsername, code, newPassword } = req.body ?? {};

        // Password sign-in off: no password is set (services/sign-in/sign-in-policy.ts).
        const passwordOff = passwordSignInRefusal(config);
        if (passwordOff) {
            res.status(passwordOff.status).json(error(config.nodeId, passwordOff.code, passwordOff.message));
            return;
        }

        if (!rawUsername || typeof rawUsername !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'username is required'));
            return;
        }
        // Resolved as the request above resolved it, so an email address finds the code mailed for it.
        // A field that names no account answers as an unknown code does, so it tells nothing.
        const username = await resetAccountName(storage, config.nodeId, rawUsername);
        if (!code || typeof code !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'code is required'));
            return;
        }
        if (!newPassword || typeof newPassword !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'newPassword is required'));
            return;
        }

        // Validate password strength
        const pwErr = validatePasswordStrength(newPassword);
        if (pwErr) {
            res.status(400).json(error(config.nodeId, 'WEAK_PASSWORD', pwErr));
            return;
        }

        // Find pending password_reset verification for this user
        const record = username ? await storage.getActiveEmailVerification(username, 'password_reset') : null;
        if (!username || !record || record.status !== 'pending') {
            res.status(400).json(error(config.nodeId, 'INVALID_CODE', 'Invalid or expired reset code'));
            return;
        }

        // The guess is counted BEFORE it is compared, in one conditional write, so guesses that overlap
        // are each counted and no more than five are ever compared. A read, a compare and a write of
        // the read value + 1 let overlapping guesses on PostgreSQL pass the cap together and count as
        // about one (secaudit2026oct26, password-reset-attempt-cap-read-then-write). The check is the
        // one every emailed code takes (services/email/code-check.ts).
        const checked = await checkEmailCode(storage, record, code, { expired: 'Reset code has expired', wrong: 'Invalid reset code' });
        if (!checked.ok) {
            if (checked.code === 'INVALID_CODE') {
                // A wrong code is a refused credential, answered 400 as it always was; the refusal log
                // holds it with the name tried, so the guesses before a takeover are on record (QA audit E2-03).
                recordAuthFailure(auditContext(req), {
                    status: 400, code: 'INVALID_CODE',
                    reason: `wrong password reset code for "${username}" (attempt ${record.attempts + 1} of 5)`,
                });
            }
            res.status(checked.status).json(error(config.nodeId, checked.code, checked.message));
            return;
        }

        // A DEACTIVATED ACCOUNT GETS NO NEW PASSWORD (BR-04): a password set while the account is off
        // would outlive the deactivation. Asked after the code, so only the mailbox's holder learns it,
        // and before the code is spent, as verify-email asks it (coherence C3).
        const resetOwner = await storage.getOwner(username);
        if (resetOwner?.disabledAt) {
            res.status(403).json(error(config.nodeId, 'ACCOUNT_DISABLED', 'This account has been deactivated, so its password cannot be reset. Ask the operator of this server.'));
            return;
        }
        // Nor does an account whose home is another node: a password set here would sign nobody in. The
        // same place, so without the code the answer is the one every other account gives.
        const away = signInRefusalFor(resetOwner, username);
        if (away) {
            res.status(403).json(error(config.nodeId, away.code, away.message, 403, away.home ? { home_node: away.home } : undefined));
            return;
        }

        // `operators`: only an operator account gets a new password. Asked after the code, so only
        // the holder of the account's mailbox learns the answer, and before the code is spent.
        const notForThisAccount = newPasswordRefusal(config, isOperatorAccount(resetOwner));
        if (notForThisAccount) {
            res.status(notForThisAccount.status).json(error(config.nodeId, notForThisAccount.code, notForThisAccount.message));
            return;
        }

        // Code valid: spend it first, in one conditional write, so of two requests with the right code
        // only one sets a password.
        if (!(await storage.spendEmailVerification(record.id, new Date().toISOString()))) {
            res.status(400).json(error(config.nodeId, 'INVALID_CODE', 'Invalid or expired reset code'));
            return;
        }
        const newHash = await hashPassword(newPassword);
        const ghii = `${username}@${config.nodeId}`;
        await storage.updateGHII(ghii, { passwordHash: newHash });
        // A reset is what a person does when someone else may have had the account: the signing key
        // that also signs in (deprecated owner-key sign-in) is replaced with it, or whoever took the
        // key keeps the account through the reset (secrets audit 2026-10-09, S2).
        await replaceOwnerSigningKey(storage, username);
        // ...and every sign-in session the person had ends, or whoever held one keeps the account
        // through the reset. Agents keep theirs (secaudit2026oct22).
        await endPersonSessionsAfterPasswordChange(storage, username);
        // So does what the person's computers may do in the account: a backup key gives out all of it, and
        // a home computer acts in it. Whoever had the account could have allowed one.
        await endOwnComputers({ storage, config }, ghii);
        // The person's own Full and operator access tokens keep working (programs run on them); the
        // person is told which ones still act as them (secaudit2026oct26).
        void tellOwnerTokensKept(storage, config, username);

        // A code mailed to the invited address that was never proven came back, so the address is
        // proven now (invitedRecoveryAddress). Only while it is still the account's recovery address:
        // one written since then is proven by its own code.
        const after = await storage.getGHII(ghii);
        const wasProven = !!(after?.emailVerifiedAt && provenRecoveryAddress(after));
        if (after?.notificationEmail && !wasProven && emailHashOf(after.notificationEmail) === record.emailHash) {
            const bound = await bindProvenAddress(storage, config, ghii, record.emailHash, record.createdAt);
            logger.info(bound ? 'Password reset proved the invited address' : 'Password reset: the invited address is verified on another account', { account: ghii });
        }

        // A change to how this account is entered is always news (storage/types/account-events.ts):
        // the person reads it on their account feed, and the operator has a line to search.
        logger.info('Password reset with an emailed code', { account: ghii });
        void recordAccountEvent(storage, { ownerGhii: ghii, kind: 'password_changed', data: { how: 'reset' }, subject: 'password' }, config);

        res.json(success(config.nodeId, {
            ok: true,
            message: 'Password reset successful',
        }));
        emitChange('ghii');
    });

    // POST /v1/ghii/password/change — Change password (account holder only)
    //
    // SECURITY (audit H-7): the current-password check below is gated on the account HAVING a
    // password, so on an account created through OAuth there was nothing to prove. Any principal of
    // that owner could set the first password and then sign in as the person with it. Closing the
    // passwordless branch itself needs its own design (there is nowhere to send a confirmation on
    // an account with no email); refusing every principal but the account holder closes the reach.
    router.post('/v1/ghii/password/change', requireAuth(), requireOwnerPrincipal(), rateLimit({ max: 5, windowMs: 10 * 60 * 1000 }), async (req, res) => {
        const ownerName = req.auth!.owner;
        const { current_password, new_password } = req.body ?? {};

        if (!new_password || typeof new_password !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'new_password is required'));
            return;
        }

        // The password sign-in policy (services/sign-in/sign-in-policy.ts): a new password is refused with
        // password sign-in off, and under `operators` for an account without the operator role. The
        // person is signed in, so the answer tells them nothing they could not read on their account.
        const noNewPassword = newPasswordRefusal(config, isOperatorAccount(await storage.getOwner(ownerName)));
        if (noNewPassword) {
            res.status(noNewPassword.status).json(error(config.nodeId, noNewPassword.code, noNewPassword.message));
            return;
        }

        const ghii = `${ownerName}@${config.nodeId}`;
        const ghiiRecord = await storage.getGHII(ghii);
        if (!ghiiRecord) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found'));
            return;
        }

        // Accounts created via OAuth (e.g. Google sign-in) have no password yet. In that
        // case this endpoint sets the initial password — no current password is required,
        // since there is nothing to verify against. Once a password exists, the current
        // one must be supplied and verified.
        if (ghiiRecord.passwordHash) {
            if (!current_password || typeof current_password !== 'string') {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'current_password is required'));
                return;
            }
            // services/sign-in/password-check.ts, as the sign-in route: the account's lock and attempt count
            // apply here too, so a held session cannot guess the password without limit (C1).
            const checked = await checkPassword(storage, config, ghiiRecord, current_password);
            if (!checked.ok) {
                if (checked.code === 'PASSWORD_LOCKED') {
                    res.status(checked.status).json(error(config.nodeId, checked.code, checked.message));
                    return;
                }
                res.status(401).json(error(config.nodeId, 'WRONG_PASSWORD', 'That is not your current password. Try again, or reset it if you have forgotten it.'));
                return;
            }
        }

        const pwErr = validatePasswordStrength(new_password);
        if (pwErr) {
            res.status(400).json(error(config.nodeId, 'WEAK_PASSWORD', pwErr));
            return;
        }

        const newHash = await hashPassword(new_password);
        // A first password was asked nothing, so it proves nothing in this session: the erasure of the
        // account reads this note (services/owner/erasure-confirmation.ts).
        if (!ghiiRecord.passwordHash) await noteFirstPassword(storage, ghii);
        await storage.updateGHII(ghii, { passwordHash: newHash });
        // Same as the reset above: a changed password retires the signing key that also signs in.
        await replaceOwnerSigningKey(storage, ownerName);
        // The person's other sign-in sessions end; the one the change was made from stays, and
        // agents keep theirs (secaudit2026oct22).
        await endPersonSessionsAfterPasswordChange(storage, ownerName, req.auth!.sessionId);
        await endOwnComputers({ storage, config }, ghii);
        void tellOwnerTokensKept(storage, config, ownerName);
        // `set` is the first password on an account made through Google or Entra sign-in: a new way in,
        // which the person must be able to see even though no current password was asked for.
        const how = ghiiRecord.passwordHash ? 'changed' : 'set';
        logger.info(`Password ${how} by the account holder`, { account: ghii });
        void recordAccountEvent(storage, { ownerGhii: ghii, kind: 'password_changed', actorGaii: ghii, data: { how }, subject: 'password' }, config);

        res.json(success(config.nodeId, {
            ok: true,
            message: 'Password changed successfully',
        }));
        emitChange('ghii');
    });

    // POST /v1/ghii/account/recover — Send username to verified email (NO auth)
    router.post('/v1/ghii/account/recover', rateLimit(usageLimitOptions(config, 'accountRecovery', { keyBy: 'ip' })), async (req, res) => {
        const { email } = req.body ?? {};

        // Looked up and mailed inside evenAnswer, so an address with an account does not answer later
        // (utils/even-answer.ts; F-bc4892b134).
        if (email && typeof email === 'string') {
            await evenAnswer(() => mailUsernameReminder(storage, config, emailService, email), 'username reminder');
        }

        // Always return same response to not reveal if account exists
        res.json(success(config.nodeId, {
            ok: true,
        }));
    });
}
