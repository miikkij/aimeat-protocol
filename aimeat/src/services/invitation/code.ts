/**
 * @file src/services/invitation/code.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The code an emailed invitation is accepted with, in place of a password: six digits
 *   mailed to the invited address, which sign the person in and prove the address is theirs.
 *
 *   WHY A CODE AND NOT THE LINK. The link alone proves nothing about who opened it: the inviter always
 *   gets it back (the invitation routes answer `accept_url`), so redeeming it cannot mark the address
 *   theirs (secaudit 2026-10, APP-2). A code that goes only to the invited address does prove it. Jouni
 *   ruled on 2026-12-02 that the invitation page asks no password: a name and this code
 *   (decision-an-emailed-invitation-is-accepted-with-a-code-to-the-invited), after the Solo purchase walk's
 *   invited spouse had to invent a password and then type a code anyway.
 *
 *   THE RECORD. One email verification per code (storage EmailVerification, purpose 'registration'),
 *   owned by `invite:<invitation id>` because no account exists yet. A new code expires the one before
 *   it, so one code is live at a time. Five guesses per code, counted before the compare in one
 *   conditional write, and the code is spent in one conditional write, as the password reset does
 *   (routes/ghii/recovery.ts).
 *   TWO LIMITS OVER ALL THE CODES OF AN INVITATION (security review portion 37). The link needs no
 *   sign-in, so whoever holds it could have any number of codes mailed to the invited address
 *   (F-80d93dcdcb), and each new code gave five new guesses (F-c841b36b8c). The mails count for the
 *   address that receives them (email/sign-in-mail-limit.ts), and the wrong guesses count for the
 *   invitation. Over a limit the answer says when to try again; the password way takes neither.
 * @structure INVITE_CODE_PURPOSE · WRONG_GUESSES · inviteCodeOwner(id) · inviteWaitText(seconds) ·
 *   sendInvitationCode(deps, inv, locale?) · checkInvitationCode(storage, inv, code)
 *   Both halves are asked on POST /v1/invitations/:token/accept (routes/invite-accept.ts): `request_code`
 *   mails the code, and `code` accepts with it.
 * @usage
 *   const sent = await sendInvitationCode({ storage, config }, inv, 'fi');
 *   const ok = await checkInvitationCode(storage, inv, req.body.code);   // before any account is made
 * @version-history
 *   2026-12-22 — Codes mailed count for the address, wrong guesses for the invitation over all its codes
 *     (security review portion 37, F-80d93dcdcb and F-c841b36b8c).
 *   v1.0.0 — 2026-12-02 — Initial (wish-kutsu-ilman-salasanaa-kutsulinkki-kirjaa-sis-n-kuten-valmis-).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvitationRecord } from '../../storage/repositories/invitation.repository.js';
import { createEmailService } from '../email.js';
import { sendMail } from '../mail-gate.js';
import { sixDigitCode } from '../../utils/one-time-code.js';
import { recipientKey, takeSignInMail } from '../email/sign-in-mail-limit.js';
import { windowCounter } from '../ephemeral-claims.js';

/** The purpose the record is stored under; the owner name says which invitation it is for. */
export const INVITE_CODE_PURPOSE = 'registration' as const;

/** How long a code answers, and how many guesses one code takes. */
const CODE_TTL_MS = 15 * 60 * 1000;
const MAX_GUESSES = 5;

/**
 * Wrong guesses one invitation takes in a day, whichever of its codes they were made at: three codes'
 * worth, which is past a person who mistypes. The chance to guess six digits in 15 tries is 1 in 66 000.
 */
export const WRONG_GUESSES = { windowMs: 24 * 60 * 60_000, max: 15 } as const;
const wrongGuesses = windowCounter('invite-code-guess');

/** Seconds until the invitation takes guesses again, or 0 when it takes them now. */
async function guessesClosedFor(invitationId: string): Promise<number> {
  const counted = await wrongGuesses.read(invitationId);
  const left = counted && counted.count >= WRONG_GUESSES.max ? counted.expiresAt - Date.now() : 0;
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

/** A wait as a person reads it: minutes, and hours past two of them. */
export function inviteWaitText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes > 120) return `${Math.ceil(minutes / 60)} hours`;
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/** The owner name of an invitation's code: no account exists yet, so the invitation names it. */
export const inviteCodeOwner = (invitationId: string): string => `invite:${invitationId}`;

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/**
 * Mail a fresh code to the invited address and expire the one before it. `sent` is false when the
 * node sends no mail; the page then keeps its password form, because there is no other way in.
 * `limited` when a limit of the header holds: nothing is mailed, the code mailed last still answers,
 * and `retryAfterSec` says when a new one can be asked.
 */
export async function sendInvitationCode(
  deps: { storage: Storage; config: AimeatConfig }, inv: InvitationRecord, locale?: string,
): Promise<{ sent: boolean; limited?: { retryAfterSec: number; message: string } }> {
  const emailService = createEmailService(deps.config, deps.storage);
  if (!emailService?.enabled) return { sent: false };
  const to = inv.email.toLowerCase().trim();
  // No new code while the invitation takes no guesses: it could not be used.
  const closed = await guessesClosedFor(inv.id);
  if (closed) return { sent: false, limited: { retryAfterSec: closed, message: wrongGuessesMessage(closed) } };
  // Counted before the earlier code is ended, so over the limit the person can still use that one.
  const mail = takeSignInMail('invite-code', recipientKey(to));
  if (!mail.ok) {
    return {
      sent: false,
      limited: {
        retryAfterSec: mail.retryAfterSec,
        message: `This address has been sent ${mail.limit} codes in an hour, so no new one was sent. The newest code works for ${CODE_TTL_MS / 60_000} minutes from when it was sent. A new code can be sent in ${inviteWaitText(mail.retryAfterSec)}.`,
      },
    };
  }
  const owner = inviteCodeOwner(inv.id);
  const before = await deps.storage.getActiveEmailVerification(owner, INVITE_CODE_PURPOSE);
  if (before) await deps.storage.updateEmailVerification(before.id, { status: 'expired' });
  const code = sixDigitCode();
  const now = new Date();
  await deps.storage.createEmailVerification({
    id: randomBytes(16).toString('hex'), ownerName: owner,
    emailHash: sha256(to), code: sha256(code),
    purpose: INVITE_CODE_PURPOSE, status: 'pending', attempts: 0,
    expiresAt: new Date(now.getTime() + CODE_TTL_MS).toISOString(), createdAt: now.toISOString(), verifiedAt: null,
  });
  await sendMail(emailService, { kind: 'sign-in', to, why: 'The code that accepts an invitation, to the invited address.' },
    { form: 'verification-code', code, locale });
  return { sent: true };
}

export type CodeCheck =
  | { ok: true }
  | { ok: false; status: number; code: 'INVALID_CODE' | 'CODE_EXPIRED' | 'TOO_MANY_ATTEMPTS' | 'RATE_LIMITED'; message: string; retryAfterSec?: number };

const NOT_RIGHT = 'The code is not right or has expired. Ask for a new code.';
const wrongGuessesMessage = (seconds: number): string =>
  `This invitation has had ${WRONG_GUESSES.max} wrong codes, so it takes no code for now. Try again in ${inviteWaitText(seconds)}.`;

/**
 * Is `code` the live code of this invitation? Counted before it is compared, on the code and on the
 * invitation, and spent when it is right, so a right code accepts once. Called before any account is
 * made: a wrong code leaves nothing.
 */
export async function checkInvitationCode(storage: Storage, inv: InvitationRecord, code: unknown): Promise<CodeCheck> {
  const record = await storage.getActiveEmailVerification(inviteCodeOwner(inv.id), INVITE_CODE_PURPOSE);
  if (!record) return { ok: false, status: 400, code: 'CODE_EXPIRED', message: NOT_RIGHT };
  if (record.emailHash !== sha256(inv.email.toLowerCase().trim())) return { ok: false, status: 400, code: 'INVALID_CODE', message: NOT_RIGHT };
  if (record.attempts >= MAX_GUESSES || !(await storage.reserveEmailVerificationAttempt(record.id, MAX_GUESSES))) {
    return { ok: false, status: 429, code: 'TOO_MANY_ATTEMPTS', message: 'Too many wrong codes. Ask for a new code.' };
  }
  const counted = await wrongGuesses.bump(inv.id, { windowMs: WRONG_GUESSES.windowMs });
  if (counted.count > WRONG_GUESSES.max) {
    const retryAfterSec = Math.max(1, Math.ceil((counted.expiresAt - Date.now()) / 1000));
    return { ok: false, status: 429, code: 'RATE_LIMITED', message: wrongGuessesMessage(retryAfterSec), retryAfterSec };
  }
  const given = Buffer.from(sha256(typeof code === 'string' ? code.trim() : ''), 'hex');
  const stored = Buffer.from(record.code, 'hex');
  if (given.length !== stored.length || !timingSafeEqual(given, stored)) return { ok: false, status: 400, code: 'INVALID_CODE', message: NOT_RIGHT };
  // A right code is no wrong guess: a refusal after it (a taken name) leaves the count as it was.
  await wrongGuesses.release(inv.id);
  if (!(await storage.spendEmailVerification(record.id, new Date().toISOString()))) return { ok: false, status: 400, code: 'CODE_EXPIRED', message: NOT_RIGHT };
  return { ok: true };
}
