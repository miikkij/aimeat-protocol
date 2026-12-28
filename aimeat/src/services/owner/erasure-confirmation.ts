/**
 * @file src/services/owner/erasure-confirmation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The confirmation the erasure of one's own account asks for. An erasure is immediate and
 *   cannot be taken back, so a session alone does not start one: an open browser or a stolen token
 *   would be enough. The account proves itself once more, with what it signs in with:
 *
 *   - `password`: the password, when the account has one it can sign in with;
 *   - `recent_sign_in`: an account with none (Google, Microsoft, SAML, a passkey, a sign-in link, a
 *     home on another server) signs in again, and the erasure takes a session whose sign-in is at most
 *     RECENT_SIGN_IN_MINUTES old. A refresh keeps the session's sign-in time (session.repository.ts),
 *     so an old session never becomes recent. Only the person in person has this one: an agent and a
 *     session made from an access token have no sign-in of their own;
 *   - and, with either, a code of the authenticator app or one backup code when two-step sign-in is on.
 *
 *   AN ACCOUNT WHOSE HOME IS ANOTHER SERVER signs in there, and it has a recent sign-in here through it.
 *   The person who moved their home away still has the password and the two-step setup of their time here
 *   on the row; neither signs them in or can be reset here, so neither is asked.
 *
 *   A PROOF THE SESSION MADE ITSELF IS NO PROOF. Whoever holds a session can turn on two-step sign-in
 *   and can set the first password of an account that has none, with nothing else asked. So a code never
 *   stands in for the password, and a first password (noteFirstPassword) counts only in a session signed
 *   in after it was set; until then the account confirms as one without a password.
 *
 *   The check is here, in the request, and not on the page only, so every caller of
 *   DELETE /v1/owners/:name meets it. The operator's erase of another account does not come here
 *   (services/owner/operator-erase.ts).
 *
 *   A refusal is 403, never 401: the session is valid, and a client that renews its session on a 401
 *   and sends the request again would spend two attempts on one wrong password.
 * @structure RECENT_SIGN_IN_MINUTES · ConfirmationNeeded · noteFirstPassword · confirmationFor ·
 *   unknownReceivers · confirmErasure
 * @usage const c = await confirmErasure({ storage, config }, caller, req.auth.sessionId, name, req.body);
 *   if (!c.ok) return refuse(c);
 * @version-history
 *   2026-12-28 — An account whose home is another server confirms with a recent sign-in, not with the password
 *     of its time here; unknownReceivers reads a receiver written with this server's id (security review
 *     portion 88).
 *   v1.0.0 — 2026-12-24 — Initial (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { checkPassword, checkSecondFactor, type CheckRefusal } from '../sign-in/password-check.js';
import { twoStepArmed } from '../account-facts/two-step.js';
import { passwordWayInRefusal } from '../sign-in/sign-in-policy.js';
import { rateBuckets } from '../rate-buckets.js';
import { serviceRecords } from '../service-records.js';
import { signInAtHomeSentence, signInHomeOf } from './sign-in-refusal.js';
import { receiverName, type ErasureChoice } from '../app/transfer/erasure-plan.js';

/** How old the sign-in may be that confirms the erasure of an account with no password. */
export const RECENT_SIGN_IN_MINUTES = 10;

/** Attempts with a password or a code per account in one window, right or wrong, as the password change allows. */
const ATTEMPTS = 5;
const WINDOW_MS = 10 * 60_000;
// process-local: like every rate limit here; a second process counts its own attempts.
const countAttempt = rateBuckets(WINDOW_MS);

/** What the account confirms with: its password or a new sign-in, and a two-step code besides when that is on. */
export interface ConfirmationNeeded {
  with: 'password' | 'recent_sign_in';
  two_step: boolean;
  /** With `recent_sign_in`: whether this session's sign-in is recent enough now. */
  recent?: boolean;
}

export interface ConfirmationInput { password?: unknown; totp_code?: unknown; backup_code?: unknown }

export type ConfirmationResult = { ok: true } | {
  ok: false; status: number; code: string; message: string;
  details: { confirm_with: ConfirmationNeeded['with']; two_step: boolean; retry_after_seconds?: number };
};

interface Deps { storage: Storage; config: AimeatConfig }

/**
 * The account's service record that says when its first password was set with no earlier one asked. In
 * the `svc:` namespace on every node, also one whose id is a single word (null): in the account's own
 * namespace the session that set the password could delete it.
 */
const FIRST_PASSWORD = 'first-password';
const securityRecords = (storage: Storage) => serviceRecords<{ at: string }>(storage, 'account-security.', {
  ownNamespaceWithoutServiceOne: null,
  parse: (v) => {
    const at = (v as { at?: unknown } | null | undefined)?.at;
    return typeof at === 'string' ? { at } : null;
  },
});

/**
 * Note that this account is about to get its first password from a session, with nothing to prove it.
 * Written before the password, so a password without the note cannot exist. The note stays: a later
 * change made with that password proves no more than the password did.
 */
export async function noteFirstPassword(storage: Storage, ghii: string): Promise<void> {
  await securityRecords(storage).put(ghii, FIRST_PASSWORD, { at: new Date().toISOString() });
}

/** When the person signed in to the session that asks, or null when the caller is not the person in a session of their own. */
async function signedInAt(storage: Storage, caller: CallerContext, sessionId: string | undefined): Promise<number | null> {
  if (!caller.inPerson || caller.via !== 'session' || !sessionId) return null;
  const session = (await storage.listActiveSessions(caller.owner)).find(s => s.sessionId === sessionId);
  const at = session ? Date.parse(session.issuedAt) : NaN;
  return Number.isFinite(at) ? at : null;
}

/** What the account `name`, the caller's own, confirms its erasure with, for this caller in this session. */
export async function confirmationFor(deps: Deps, caller: CallerContext, sessionId: string | undefined, name: string): Promise<ConfirmationNeeded> {
  const { storage, config } = deps;
  const rec = await storage.getGHIIByOwner(name);
  const owner = await storage.getOwner(name);
  const elsewhere = signInHomeOf(owner) !== null;
  const two_step = !elsewhere && twoStepArmed(rec);
  const signedIn = await signedInAt(storage, caller, sessionId);
  // A password that does not sign in here any more (the sign-in policy, a home on another server) is one
  // the person may not remember having.
  if (!elsewhere && rec?.passwordHash && !passwordWayInRefusal(config, owner)) {
    const first = await securityRecords(storage).get(rec.ghii, FIRST_PASSWORD);
    if (!first || (signedIn !== null && signedIn > Date.parse(first.at))) return { with: 'password', two_step };
  }
  return { with: 'recent_sign_in', two_step, recent: signedIn !== null && Date.now() - signedIn <= RECENT_SIGN_IN_MINUTES * 60_000 };
}

/**
 * The accounts an app was given to (`apps: { file: { give } }`) that are not on this server, or are the
 * account being erased. Read before anything is erased: afterwards nobody is left to correct a typo.
 */
export async function unknownReceivers(deps: Deps, choices: Record<string, ErasureChoice>, name: string): Promise<string[]> {
  const written = new Set(Object.values(choices).flatMap(c => (typeof c === 'object' ? [c.give] : [])));
  const out: string[] = [];
  for (const give of written) {
    const to = receiverName(give, deps.config.nodeId);
    if (to === name || !(await deps.storage.getOwner(to))) out.push(give);
  }
  return out;
}

/** A given secret: a string with something in it. */
const given = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** Seconds until a sign-in lock ends, at least one, or undefined for a refusal that is no lock. */
const secondsLeft = (r: CheckRefusal): number | undefined =>
  (r.lockedUntil ? Math.max(1, Math.ceil((Date.parse(r.lockedUntil) - Date.now()) / 1000)) : undefined);

/**
 * Check that whoever asks to erase the account `name`, which is the caller's own, proves it with the
 * account's method. Nothing is erased and nothing but the attempt is written when it refuses.
 */
export async function confirmErasure(
  deps: Deps, caller: CallerContext, sessionId: string | undefined, name: string, input: ConfirmationInput,
): Promise<ConfirmationResult> {
  const { storage, config } = deps;
  const rec = await storage.getGHIIByOwner(name);
  const need = await confirmationFor(deps, caller, sessionId, name);
  const refuse = (code: string, message: string, status = 403, retry?: number): ConfirmationResult => ({
    ok: false, status, code, message,
    details: { confirm_with: need.with, two_step: need.two_step, ...(retry ? { retry_after_seconds: retry } : {}) },
  });

  const byPassword = need.with === 'password';
  if (!byPassword && !need.recent) {
    const home = signInHomeOf(await storage.getOwner(name));
    if (home && caller.inPerson && caller.via === 'session') {
      return refuse('SIGN_IN_AGAIN', `${signInAtHomeSentence(home)} Delete the account within ${RECENT_SIGN_IN_MINUTES} minutes of it.`);
    }
    return !caller.inPerson || caller.via !== 'session'
      ? refuse('OWNER_IN_PERSON', 'This account has no password that confirms it, so only the person can delete it, signed in themselves, on the Data Wallet page.')
      : refuse('SIGN_IN_AGAIN', `This account has no password from before this sign-in. Sign in again, and delete the account within ${RECENT_SIGN_IN_MINUTES} minutes of it.`);
  }

  const password = given(input.password);
  const totp = given(input.totp_code)?.replace(/\s+/g, '');
  const backup = given(input.backup_code)?.trim();
  if ((byPassword && !password) || (need.two_step && !totp && !backup)) {
    const code = 'totp_code, the code your authenticator app shows, or backup_code, one of your backup codes';
    const ask = [...(byPassword ? ['password, the password of this account'] : []), ...(need.two_step ? [code] : [])];
    return refuse('CONFIRMATION_REQUIRED', `Deleting an account cannot be undone. Confirm it with ${ask.join('; and with ')}.`);
  }
  if (!rec || (!byPassword && !need.two_step)) return { ok: true };

  const attempt = countAttempt(`${name}@${config.nodeId}`, ATTEMPTS);
  if (!attempt.ok) {
    return refuse('RATE_LIMITED', `Too many attempts to confirm. Try again at ${new Date(attempt.resetAt).toISOString()}.`, 429, attempt.retryAfterSec);
  }

  // The password first: a wrong one does not spend a backup code.
  if (byPassword) {
    const checked = await checkPassword(storage, config, rec, password as string);
    // The sign-in's lock says until when; every other refusal of a password is a wrong password.
    if (!checked.ok && checked.code === 'PASSWORD_LOCKED') return refuse(checked.code, checked.message, 429, secondsLeft(checked));
    if (!checked.ok) return refuse('WRONG_PASSWORD', 'That is not the password of this account. Nothing was deleted.');
  }
  const second = await checkSecondFactor(storage, config, rec, { totp_code: totp, backup_code: backup });
  return second.ok ? { ok: true } : refuse(second.code, second.message, second.status === 401 ? 403 : second.status, secondsLeft(second));
}
