/**
 * @file src/services/sign-in-mail/verification-start.ts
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
 *   2026-12-25 — A registration code is stored only while the account it is for stands (security review
 *     portion 58, C1).
 *   2026-12-24 — startRegistrationAddress also serves attach-email (`counted`), and the account keeps a
 *     held address unproven as it keeps a free one (security review, item 37.4; Jouni, 2026-12-24).
 *   2026-12-22 — startRegistrationAddress(): one address gets a bounded number of codes an hour
 *     (F-b157b8ea60), and both branches answer after the same time (F-b4951f41ff). Security review
 *     portion 37.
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
import { accountsNow } from '../account/late-write.js';
import { sendMail } from '../mail-gate.js';
import { sendRegistrationAttemptNotice } from './login-link.js';
import { sixDigitCode } from '../../utils/one-time-code.js';
import { evenAnswer } from '../../utils/even-answer.js';
import { logger } from '../../utils/logger.js';
import { takeSignInMail, recipientKey } from '../email/sign-in-mail-limit.js';

/** Write the pending row of one registration code. The code is stored hashed; the caller mails it. */
async function writeRegistrationCode(storage: Storage, ownerName: string, clean: string): Promise<{ verificationId: string; code: string }> {
    const code = sixDigitCode();
    const verificationId = randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    await (await accountsNow(storage, null, [ownerName])).write(() => storage.createEmailVerification({
        id: verificationId, ownerName,
        emailHash: createHash('sha256').update(clean).digest('hex'),
        code: createHash('sha256').update(code).digest('hex'),
        purpose: 'registration', status: 'pending', attempts: 0,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), createdAt: now, verifiedAt: null,
    }));
    return { verificationId, code };
}

/** Mail one registration code to the address it was made for. */
async function mailRegistrationCode(emailService: EmailService, clean: string, code: string, locale?: string): Promise<void> {
    await sendMail(emailService, { kind: 'sign-in', to: clean, why: 'The registration code, to the address the account is being completed with.' },
        { form: 'verification-code', code, locale });
}

export async function startRegistrationEmailVerification(
    storage: Storage, emailService: EmailService | undefined,
    ownerName: string, email: string, locale?: string,
): Promise<{ verificationId: string; emailSent: boolean }> {
    const clean = email.toLowerCase().trim();
    const { verificationId, code } = await writeRegistrationCode(storage, ownerName, clean);
    let emailSent = false;
    if (emailService?.enabled) {
        await mailRegistrationCode(emailService, clean, code, locale);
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
 * routes ask. For an address no account has proven a code is written and mailed. For an address
 * another account proved (`holder`), the registration answers the same, so its answer does not tell
 * whether the address has an account (F-fb2e87eb74, F-a06623db56): a registration row is written for
 * the new account with a code that is never mailed and an address hash of no address, so every code
 * given for it is wrong, as a mistyped code is; and the holder is mailed that someone tried to register
 * with their address, with a sign-in link (sign-in-mail/login-link.ts sendRegistrationAttemptNotice). The caller
 * keeps the typed address on the new account unproven, as it keeps a free one, so the account's own
 * profile does not tell either (security review, item 37.4; Jouni, 2026-12-24). An unproven address
 * finds, signs in and recovers nothing: all three ask the proven emailHash, which stays the holder's.
 *
 * POST /v1/ghii/login/attach-email takes the same step for an existing account, `counted` because it
 * has already taken its own turn for the address.
 *
 * ONE ADDRESS GETS A BOUNDED NUMBER OF THESE CODES AN HOUR (sign-in-mail-limit.ts), whoever registers:
 * the registration limit counts per network address, so nothing bounded the mail one mailbox got
 * (F-b157b8ea60). The key is this mail's own, so registrations by others do not use up the codes of an
 * account that adds the address (attach-email). Over it the account is made and the answer is the
 * same; a code mailed before still works, and the account can ask for one later.
 *
 * WITH MAIL ON, BOTH BRANCHES ANSWER AFTER THE SAME TIME (utils/even-answer.ts). The mail server was
 * awaited for a fresh address and not for a held one whose holder gets no notice, so the time told
 * what the equal answer hides (F-b4951f41ff).
 */
export async function startRegistrationAddress(
    storage: Storage, config: AimeatConfig, emailService: EmailService | undefined,
    ownerName: string, email: string, holder: GHIIRecord | null, locale?: string, opts: { counted?: boolean } = {},
): Promise<{ verificationId: string; emailSent: boolean }> {
    const clean = email.toLowerCase().trim();
    if (!holder) {
        const { verificationId, code } = await writeRegistrationCode(storage, ownerName, clean);
        if (!emailService?.enabled) return { verificationId, emailSent: false };
        await evenAnswer(async () => {
            if (opts.counted || takeSignInMail('address-code', `registration:${recipientKey(clean)}`).ok) await mailRegistrationCode(emailService, clean, code, locale);
            else logger.info('Registration code not mailed: the address has had its codes for this hour', { ownerName });
        }, 'registration code');
        return { verificationId, emailSent: true };
    }
    const verificationId = randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    await (await accountsNow(storage, null, [ownerName])).write(() => storage.createEmailVerification({
        id: verificationId, ownerName,
        emailHash: createHash('sha256').update(randomBytes(32)).digest('hex'),
        code: createHash('sha256').update(randomBytes(32)).digest('hex'),
        purpose: 'registration', status: 'pending', attempts: 0,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), createdAt: now, verifiedAt: null,
    }));
    if (!emailService?.enabled) return { verificationId, emailSent: false };
    await evenAnswer(async () => { await sendRegistrationAttemptNotice(storage, config, holder, clean, emailService); }, 'registration attempt notice');
    return { verificationId, emailSent: true };
}
