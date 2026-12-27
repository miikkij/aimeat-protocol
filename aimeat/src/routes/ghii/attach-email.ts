/**
 * @file src/routes/ghii/attach-email.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/ghii/login/attach-email — the way out of a chicken-and-egg: /v1/ghii/email/verify
 *   needs a session, but an account below verificationLevel 1 is held at the EMAIL_NOT_VERIFIED gate and
 *   can never get one. This endpoint re-verifies username+password itself (so nobody attaches an address
 *   to someone else's account), records the email, and sends a code; /v1/ghii/verify-email finalises it.
 *   Split out of register-login.ts, which sat at the max-file-lines cap.
 * @structure registerAttachEmailRoute(router, config, storage, emailService).
 * @usage registerAttachEmailRoute(router, config, storage, emailService);
 * @version-history
 *   2026-12-26 — The typed name is read by utils/login-identifier.ts readAccountName; the answers are
 *     unchanged (security review portion 76, coherence C9).
 *   2026-12-25 — A missing account and one with no password are refused in the time of a wrong password
 *     (checkSignInPassword).
 *   2026-12-24 — An address another account proved gets the answer of a free one, and its holder a notice,
 *     in place of 409 EMAIL_TAKEN (security review, item 37.4; Jouni, 2026-12-24).
 *   2026-12-15 — A deactivated account answers 403 ACCOUNT_DISABLED after the password, as the sign-in
 *     does, and gets no address and no code (coherence C3). One account asks at most five codes an hour,
 *     and one address gets at most five, before anything is written: 429 RATE_LIMITED
 *     (services/email/sign-in-mail-limit.ts; F-8e53b7f33a).
 *   v1.3.0 — 2026-11-02 — The password sign-in policy (services/sign-in/sign-in-policy.ts): 403
 *     PASSWORD_SIGN_IN_OFF before the password with it off, and after it for a non-operator under
 *     `operators` (IT review).
 *   v1.2.0 — 2026-10-09 — The second factor after the password: an account with TOTP armed gives its
 *     code here as it does on the sign-in route (secaudit 2026-10-09, S1).
 *   v1.1.0 — 2026-10-05 — The password and its lock are services/sign-in/password-check.ts, the check every
 *     route that takes a password calls; this file held a hand copy of the sign-in route's lock
 *     (secaudit 2026-10, C1).
 *   v1.0.0 — 2026-08-07 — Extracted verbatim from register-login.ts (behaviour unchanged).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { EmailService } from '../../services/email.js';
import { success, error } from '../../middleware/envelope.js';
import { checkSignInPassword, checkSecondFactor } from '../../services/sign-in/password-check.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { loginTarpit } from '../../middleware/login-tarpit.js';
import { registrationAddressHolder, startRegistrationAddress } from '../../services/sign-in-mail/verification-start.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { passwordSignInRefusal, passwordWayInRefusal } from '../../services/sign-in/sign-in-policy.js';
import { takeSignInMail, recipientKey } from '../../services/email/sign-in-mail-limit.js';
import { readAccountName } from '../../utils/login-identifier.js';

export function registerAttachEmailRoute(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    emailService: EmailService | undefined,
): void {
    router.post('/v1/ghii/login/attach-email', loginTarpit(config), rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs })), async (req, res) => {
        const { username, password, email } = req.body ?? {};

        if (!username || typeof username !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'username is required'));
            return;
        }
        if (!password || typeof password !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'password is required'));
            return;
        }
        if (!isValidEmail(email)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'A valid email is required'));
            return;
        }

        // Accept full GHII — strip @node-id for local lookup (federated accounts are managed by their home node)
        const { name: loginName, remoteNode } = readAccountName(username, config.nodeId);
        if (remoteNode) {
            res.status(400).json(error(config.nodeId, 'FEDERATION_UNSUPPORTED',
                'Email is set up on your own AIMEAT rather than here. Finish it there and come back.'));
            return;
        }

        // Password sign-in policy (services/sign-in/sign-in-policy.ts): this route takes the password as a
        // sign-in does, so with password sign-in off it reads none.
        const passwordOff = passwordSignInRefusal(config);
        if (passwordOff) {
            res.status(passwordOff.status).json(error(config.nodeId, passwordOff.code, passwordOff.message));
            return;
        }

        const ghii = `${loginName}@${config.nodeId}`;
        // The password with the account's lock: the same check as the sign-in route, with one answer
        // for a missing account, no password and a wrong password (services/sign-in/password-check.ts).
        const found = await storage.getGHII(ghii);
        const pw = await checkSignInPassword(storage, config, found, password);
        if (!pw.ok) {
            res.status(pw.status).json(error(config.nodeId, pw.code, pw.message));
            return;
        }
        // The check passes no missing account.
        const ghiiRecord = found!;
        // `operators`: the role is read after the password, and a non-operator gets the `off` answer.
        const owner = await storage.getOwner(ghiiRecord.ownerName);
        const notForThisAccount = passwordWayInRefusal(config, owner);
        if (notForThisAccount) {
            res.status(notForThisAccount.status).json(error(config.nodeId, notForThisAccount.code, notForThisAccount.message));
            return;
        }

        // The second factor, as on the sign-in route: the email this call attaches becomes the
        // account's sign-in link and recovery address, so a password alone must not set it on an
        // account with TOTP armed (secaudit 2026-10-09, S1). The SDK's attach-email form has no code
        // field: an account below verification level 1 is refused a session by the email gate, so it
        // normally cannot reach the TOTP setup. One that armed TOTP before the gate was turned on
        // gets TOTP_REQUIRED here, and sends totp_code or backup_code with the same body.
        const second = await checkSecondFactor(storage, config, ghiiRecord, req.body ?? {});
        if (!second.ok) {
            res.status(second.status).json(error(config.nodeId, second.code, second.message));
            return;
        }

        // A deactivated account gets the sign-in route's answer, after the password as there
        // (register-login.ts): it is given no address, no sign-in link and no code (coherence C3).
        if (owner?.disabledAt) {
            res.status(403).json(error(config.nodeId, 'ACCOUNT_DISABLED', 'This account has been deactivated'));
            return;
        }

        // This endpoint is only for accounts still short of email verification. Once verified there is
        // nothing to complete — the user should just log in.
        if (ghiiRecord.verificationLevel >= 1) {
            res.status(409).json(error(config.nodeId, 'ALREADY_VERIFIED',
                'This account is already verified. Please sign in.'));
            return;
        }

        const normalizedEmail = email.toLowerCase().trim();

        // An address another account proved is not refused here: a 409 told a caller who had not shown
        // they hold the address that it has an account (security review, item 37.4; Jouni, 2026-12-24).
        // It gets the answer of a free address, no code can confirm it, and its holder gets the
        // notice a registration sends (startRegistrationAddress below).
        const emailOwner = await registrationAddressHolder(storage, normalizedEmail);
        const addressHolder = emailOwner && emailOwner.ghii !== ghii ? emailOwner : null;

        // At most five codes an hour from one account, and to one address, before anything is written:
        // the limiter above counts per caller, so one account could have a code mailed to any number of
        // addresses (services/email/sign-in-mail-limit.ts; F-8e53b7f33a). A code already sent still works.
        const byAccount = takeSignInMail('address-code-account', ghii);
        const byAddress = byAccount.ok ? takeSignInMail('address-code', recipientKey(normalizedEmail)) : byAccount;
        if (!byAddress.ok) {
            res.set('Retry-After', String(byAddress.retryAfterSec));
            res.status(429).json(error(config.nodeId, 'RATE_LIMITED',
                `Five codes have been asked for ${byAccount.ok ? 'to this address' : 'by this account'} in the last hour. Use the code already sent, or try again in ${Math.ceil(byAddress.retryAfterSec / 60)} minutes.`));
            return;
        }

        // Attach the email now so notification/recovery work once the code is confirmed. emailHash +
        // verificationLevel are finalised by /v1/ghii/verify-email on a correct code.
        await storage.updateGHII(ghii, { notificationEmail: normalizedEmail, magicLinkEnabled: true });

        const { verificationId: verId, emailSent } = await startRegistrationAddress(
            storage, config, emailService, loginName, normalizedEmail, addressHolder, ghiiRecord.locale, { counted: true });

        res.json(success(config.nodeId, {
            ok: true,
            verification_id: verId,
            email_sent: emailSent,
            message: 'Verification code sent',
        }, [
            { description: 'Confirm the code to finish setup', method: 'POST', url: '/v1/ghii/verify-email' },
        ]));
    });
}
