/**
 * @file src/services/email/code-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one check of an emailed six-digit code against its stored row, for every route that
 *   takes one: POST /v1/ghii/email/confirm (an address change), POST /v1/ghii/verify-email (a
 *   registration or an attach-email code) and POST /v1/ghii/password/reset (a reset code).
 *
 *   THE COUNT. A guess is counted BEFORE it is compared, in one conditional write on the row
 *   (storage.reserveEmailVerificationAttempt), so guesses that overlap are each counted and no more than
 *   EMAIL_CODE_MAX_TRIES are ever compared. The confirm and verify-email routes read the count, compared,
 *   and wrote the read value + 1, so guesses sent at the same moment were all compared and counted as
 *   about one (F-497afad884, F-44abedb2b6). The reset already counted this way (secaudit2026oct26,
 *   password-reset-attempt-cap-read-then-write); the three routes now share it.
 *
 *   The caller has found the row and checked that it is pending and of its purpose. This function
 *   answers EXPIRED (and marks the row expired), TOO_MANY_ATTEMPTS or INVALID_CODE, each with the
 *   route's own sentence, or ok. A right code is not spent here: each route spends it in its own way.
 * @structure EMAIL_CODE_MAX_TRIES · CodeCheckWords · CodeCheck · checkEmailCode(storage, record, code, words)
 * @usage
 *   const checked = await checkEmailCode(storage, record, code, { expired: 'Verification code has expired', wrong: 'Invalid verification code' });
 *   if (!checked.ok) { res.status(checked.status).json(error(config.nodeId, checked.code, checked.message)); return; }
 * @version-history
 *   2026-12-15 — Initial: the confirm, verify-email and reset routes count a guess before they compare it
 *     (F-497afad884, F-44abedb2b6; coherence remark R5).
 */
import { createHash } from 'node:crypto';
import type { Storage, EmailVerificationRecord } from '../../storage/interface.js';

/** The wrong guesses one emailed code takes; the next guess is refused, the right code included. */
export const EMAIL_CODE_MAX_TRIES = 5;

/** The route's own sentences for an expired code and a wrong one. */
export interface CodeCheckWords { expired: string; wrong: string }

export type CodeCheck =
  | { ok: true }
  | { ok: false; status: number; code: 'EXPIRED' | 'TOO_MANY_ATTEMPTS' | 'INVALID_CODE'; message: string };

/**
 * Check `code` against `record`, a pending row the caller found. The guess is counted before the
 * compare, so a right code also counts one try; after EMAIL_CODE_MAX_TRIES counted tries nothing is
 * compared any more.
 */
export async function checkEmailCode(
  storage: Storage, record: EmailVerificationRecord, code: string, words: CodeCheckWords,
): Promise<CodeCheck> {
  if (new Date(record.expiresAt).getTime() < Date.now()) {
    await storage.updateEmailVerification(record.id, { status: 'expired' });
    return { ok: false, status: 400, code: 'EXPIRED', message: words.expired };
  }
  if (record.attempts >= EMAIL_CODE_MAX_TRIES || !(await storage.reserveEmailVerificationAttempt(record.id, EMAIL_CODE_MAX_TRIES))) {
    return { ok: false, status: 429, code: 'TOO_MANY_ATTEMPTS', message: 'Too many failed attempts' };
  }
  if (createHash('sha256').update(code).digest('hex') !== record.code) {
    return { ok: false, status: 400, code: 'INVALID_CODE', message: words.wrong };
  }
  return { ok: true };
}
