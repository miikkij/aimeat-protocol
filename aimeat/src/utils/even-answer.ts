/**
 * @file src/utils/even-answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Answer an unauthenticated request after the same time whether or not it found an
 *   account. The password reset request, the username reminder and the sign-in link request give the
 *   same body either way, so a reader cannot tell whether a name or an address has an account; but each
 *   wrote a code and awaited the mail only when one existed, so the answer came later for an existing
 *   account and the timing told what the body hid (F-bc4892b134).
 *
 *   evenAnswer() starts the work and resolves after EVEN_ANSWER_MS, never sooner and never later: work
 *   that ends sooner waits, and work that takes longer (a slow mail server) goes on after the answer.
 *   A route calls it on every branch that answers the same body, with no work where there is none.
 *   An error in work that goes on after the answer is logged, never thrown.
 * @structure EVEN_ANSWER_MS · evenAnswer(work, what, ms?)
 * @usage
 *   await evenAnswer(async () => { if (account) await sendCode(account); }, 'password reset request');
 *   res.json(success(...));
 * @version-history
 *   2026-12-15 — Initial (F-bc4892b134).
 */
import { logger } from './logger.js';

/** How long every such answer takes. Longer than the code's database writes; a mail send may go on after it. */
export const EVEN_ANSWER_MS = 500;

const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** Run `work`, and resolve `ms` after the call whether it has ended or not. `what` names it in the log. */
export async function evenAnswer(work: () => Promise<void>, what: string, ms: number = EVEN_ANSWER_MS): Promise<void> {
  const running = work().catch((err: unknown) => { logger.warn(`${what}: the work behind the answer failed`, { error: String(err) }); });
  await Promise.all([Promise.race([running, wait(ms)]), wait(ms)]);
}
