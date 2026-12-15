/**
 * @file src/services/email/verification-start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Creates a pending 'registration' email verification (a 15-minute 6-digit code, stored
 *   hashed) and dispatches it when the node has email enabled. Two routes need exactly this and must
 *   stay identical: POST /v1/ghii (register with an address) and POST /v1/ghii/login/attach-email
 *   (an existing account completing one). /v1/ghii/verify-email finalises whichever started it,
 *   setting emailHash + verificationLevel 1.
 *   startRegistrationAddress() is the address step both registration routes take: for an address
 *   another account proved, the answer is the same and the holder is mailed instead (F-fb2e87eb74).
 * @structure startRegistrationEmailVerification(storage, emailService, ownerName, email, locale?) ·
 *   registrationAddressHolder(storage, email) · startRegistrationAddress(storage, config, emailService,
 *   ownerName, email, holder, locale?).
 * @usage const { verificationId, emailSent } = await startRegistrationEmailVerification(...);
 * @version-history
 *   2026-12-15 — registrationAddressHolder() and startRegistrationAddress(): a registration with an
 *     address another account proved answers as a fresh one does, the new account does not get the
 *     address, and the holder gets a mail with a sign-in link (F-fb2e87eb74, F-a06623db56).
 *   2026-11-04 — The code goes through mail-gate.ts sendMail as sign-in mail (codebase analysis 2026-11-03, item B3).
 *   2026-10-16 — The code comes from crypto.randomInt (utils/one-time-code.ts), not Math.random (QA audit F02a-02).
 *   v1.0.0 — 2026-08-07 — Lifted out of routes/ghii/register-login.ts when attach-email was split off,
 *     so both callers share one definition instead of the route file owning it.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Storage, GHIIRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { EmailService } from '../email.js';
import { sendMail } from '../mail-gate.js';
import { sendRegistrationAttemptNotice } from '../login-link.js';
import { sixDigitCode } from '../../utils/one-time-code.js';

export async function startRegistrationEmailVerification(
    storage: Storage, emailService: EmailService | undefined,
    ownerName: string, email: string, locale?: string,
): Promise<{ verificationId: string; emailSent: boolean }> {
    const clean = email.toLowerCase().trim();
    const code = sixDigitCode();
    const verificationId = randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    await storage.createEmailVerification({
        id: verificationId, ownerName,
        emailHash: createHash('sha256').update(clean).digest('hex'),
        code: createHash('sha256').update(code).digest('hex'),
        purpose: 'registration', status: 'pending', attempts: 0,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), createdAt: now, verifiedAt: null,
    });
    let emailSent = false;
    if (emailService?.enabled) {
        await sendMail(emailService, { kind: 'sign-in', to: clean, why: 'The registration code, to the address the account is being completed with.' },
            { form: 'verification-code', code, locale });
        emailSent = true;
    }
    return { verificationId, emailSent };
}

/** The account that proved `email` on this node, or null. A registration asks it before any row. */
export async function registrationAddressHolder(storage: Storage, email: string): Promise<GHIIRecord | null> {
    const clean = email.toLowerCase().trim();
    return clean ? storage.getGHIIByEmailHash(createHash('sha256').update(clean).digest('hex')) : null;
}

/**
 * The address step of a registration (POST /v1/ghii, POST /v1/ghii/register-web), the one place both
 * routes ask. For an address no account has proven it is startRegistrationEmailVerification(). For an
 * address another account proved (`holder`), the registration answers the same, so its answer does not
 * tell whether the address has an account (F-fb2e87eb74, F-a06623db56): a registration row is written
 * for the new account with a code that is never mailed and an address hash of no address, so every
 * code given for it is wrong, as a mistyped code is; and the holder is mailed that someone tried to
 * register with their address, with a sign-in link (login-link.ts sendRegistrationAttemptNotice). The
 * caller made the new account without the address; it can add one later.
 */
export async function startRegistrationAddress(
    storage: Storage, config: AimeatConfig, emailService: EmailService | undefined,
    ownerName: string, email: string, holder: GHIIRecord | null, locale?: string,
): Promise<{ verificationId: string; emailSent: boolean }> {
    if (!holder) return startRegistrationEmailVerification(storage, emailService, ownerName, email, locale);
    const verificationId = randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    await storage.createEmailVerification({
        id: verificationId, ownerName,
        emailHash: createHash('sha256').update(randomBytes(32)).digest('hex'),
        code: createHash('sha256').update(randomBytes(32)).digest('hex'),
        purpose: 'registration', status: 'pending', attempts: 0,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), createdAt: now, verifiedAt: null,
    });
    let emailSent = false;
    if (emailService?.enabled) {
        await sendRegistrationAttemptNotice(storage, config, holder, email.toLowerCase().trim(), emailService);
        emailSent = true;
    }
    return { verificationId, emailSent };
}
