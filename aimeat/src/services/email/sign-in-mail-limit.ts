/**
 * @file src/services/email/sign-in-mail-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many sign-in mails of one kind one recipient gets in an hour, whoever asks: a
 *   password reset code (POST /v1/ghii/password/reset-request), a username reminder
 *   (POST /v1/ghii/account/recover) and an address code (POST /v1/ghii/login/attach-email, which also
 *   counts per account).
 *
 *   WHY. Those routes count requests per network address only (rate_limits.account_recovery and the
 *   sign-in limiter), so a client with many addresses could have the node send an unbounded number of
 *   mails to one person's mailbox (F-41c0b50763), and one account could have a code mailed to any
 *   number of addresses (F-8e53b7f33a). The count is keyed by what receives the mail: the address
 *   (its SHA-256, never the address itself) and, for attach-email, the account.
 *
 *   WHAT A HELD LIMIT DOES. The reset request and the reminder give their usual answer and send
 *   nothing, so the answer still says nothing about the account; the reset code mailed last still
 *   works. attach-email, which has checked the password, answers 429 RATE_LIMITED with the minutes to
 *   wait.
 *
 *   SIGN-IN LINKS (POST /v1/ghii/magic-link) count the same way, with a number the operator sets:
 *   rate_limits.sign_in_link_recipient, default 10 an hour per address (takeSignInLinkMail). Over it the
 *   route gives its usual answer and sends nothing; a link mailed before still works. The sign-in links
 *   of an app's own users (services/app-parties/service.ts sendLink) are on the same count.
 *
 *   PER PROCESS, like every limiter here (services/rate-buckets.ts).
 * @structure SIGN_IN_MAIL_LIMIT · SignInMailKind · takeSignInMail(kind, key) · recipientKey(address) ·
 *   takeSignInLinkMail(address)
 * @usage
 *   if (takeSignInMail('reset', recipientKey(to)).ok) await sendMail(...);
 * @version-history
 *   2026-12-22 — The code an emailed invitation is accepted with counts here as `invite-code`
 *     (services/invitation/code.ts): who holds the link asks for it, and it goes to the invited address
 *     (security review portion 37, F-80d93dcdcb).
 *   2026-12-22 — Header only: the links of an app's own users count here too (F-818fd414cd).
 *   2026-12-15 — Initial (F-41c0b50763, F-8e53b7f33a); sign-in links per address, a setting (lead u004).
 */
import { createHash } from 'node:crypto';
import { rateBuckets, type RateTake } from '../rate-buckets.js';
import { usageLimit } from '../../config/usage-limits.js';

/** Mails of one kind one recipient may get in one window. A person asks for these a few times a year. */
export const SIGN_IN_MAIL_LIMIT = { windowMs: 60 * 60_000, max: 5 } as const;

/** The mails this limit counts, each on its own count. */
export type SignInMailKind = 'reset' | 'username' | 'address-code' | 'address-code-account' | 'invite-code';

// process-local: a second process keeps its own counts, so each recipient may get the limit from each process.
const take = rateBuckets(SIGN_IN_MAIL_LIMIT.windowMs);

/** The key of a recipient address: its normalised SHA-256, the form the node stores addresses in. */
export function recipientKey(address: string): string {
  return createHash('sha256').update(address.toLowerCase().trim()).digest('hex');
}

/** Count one mail of `kind` to `key` (a recipientKey, or an account's GHII); ok when it fits the window. */
export function takeSignInMail(kind: SignInMailKind, key: string): RateTake {
  return take(`${kind}:${key}`, SIGN_IN_MAIL_LIMIT.max);
}

// process-local: a second process keeps its own counts, so each address may get the limit from each process.
const takeLink = rateBuckets(usageLimit('signInLinkRecipient').windowMs);

/**
 * Count one sign-in link mailed to `address` (services/sign-in-mail/login-link.ts sendLoginLink). The number is the
 * operator's setting rate_limits.sign_in_link_recipient (default 10 an hour), read on every call.
 */
export function takeSignInLinkMail(address: string): RateTake {
  return takeLink(recipientKey(address), usageLimit('signInLinkRecipient').max);
}
