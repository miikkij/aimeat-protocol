/**
 * @file src/services/owner/sign-in-refusal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account rules every sign-in asks before it writes anything, and how a route answers
 *   them: a deactivated account opens nothing, and an account whose home is another node signs in only
 *   through that home. Moved out of services/owner/session.ts, which re-exports all of it, so that
 *   services/passkeys/passkeys.ts can ask the same rules: session.ts imports passkeys/passkeys.ts through
 *   services/sign-in/sign-in-policy.ts, and importing it back would be a cycle.
 * @structure signInHomeOf(owner) · SignInAtHomeError · refuseSignIn(owner, name, opts) ·
 *   signInAtHomeSentence(home) · signInRefusalOf(err) · signInRefusalFor(owner, name)
 * @usage
 *   const refused = signInRefusalFor(owner, name);
 *   if (refused) { res.status(403).json(error(nodeId, refused.code, refused.message, 403, ...)); return; }
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved from services/owner/session.ts with no change; signInRefusalFor is new, for
 *     a caller that answers the refusal itself (security review portion 53, C5).
 */
import type { OwnerRecord } from '../../storage/interface.js';
import { AccountDisabledError } from '../../auth/jwt.js';

/**
 * The node an account's home is when it is not this one: a member account (its home node manages it
 * here) or the account of a person who moved their home away (services/identity/move-home.ts). Both
 * are marked `managedBy: federation:<node>`. Null for an account that signs in here.
 */
export function signInHomeOf(owner: Pick<OwnerRecord, 'managedBy'> | null | undefined): string | null {
  const by = owner?.managedBy;
  return typeof by === 'string' && by.startsWith('federation:') ? by.slice('federation:'.length) : null;
}

/** Thrown when a sign-in reaches an account whose home is another node, other than through that home. */
export class SignInAtHomeError extends Error {
  readonly code = 'SIGN_IN_AT_HOME';
  /** Read by the global error handler so an uncaught throw still answers 403, not 500. */
  readonly status = 403;
  constructor(owner: string, readonly home: string) {
    super(`The home of the account "${owner}" is ${home}`);
    this.name = 'SignInAtHomeError';
  }
}

/**
 * The two account rules every sign-in asks before it writes anything (invariant 14): a deactivated
 * account opens nothing (AccountDisabledError), and an account whose home is another node signs in
 * only through that home (SignInAtHomeError). `viaHome` is the federated sign-in, which comes through
 * the home (routes/ghii/login-federated.ts). Throws; answers nothing.
 */
export function refuseSignIn(owner: Pick<OwnerRecord, 'disabledAt' | 'managedBy'> | null | undefined, name: string, opts: { viaHome?: boolean } = {}): void {
  if (owner?.disabledAt) throw new AccountDisabledError(name);
  const home = opts.viaHome ? null : signInHomeOf(owner);
  if (home) throw new SignInAtHomeError(name, home);
}

/** The one sentence of every SIGN_IN_AT_HOME answer: where the account signs in, and what to do. */
export function signInAtHomeSentence(home: string): string {
  return `This account signs in on another server, ${home}. Sign in there, and come here from that server.`;
}

/** A sign-in refusal as a route answers it: its code and a sentence, and the home server when that is why. */
export interface SignInRefusal { code: 'ACCOUNT_DISABLED' | 'SIGN_IN_AT_HOME'; message: string; home?: string }

/** The refusal behind a thrown error, or null for any other error. */
export function signInRefusalOf(err: unknown): SignInRefusal | null {
  if (err instanceof AccountDisabledError) return { code: 'ACCOUNT_DISABLED', message: 'This account has been deactivated' };
  if (err instanceof SignInAtHomeError) {
    return { code: 'SIGN_IN_AT_HOME', message: signInAtHomeSentence(err.home), home: err.home };
  }
  return null;
}

/** The refusal refuseSignIn() would throw for this account, or null when it may sign in here. */
export function signInRefusalFor(owner: Pick<OwnerRecord, 'disabledAt' | 'managedBy'> | null | undefined, name: string): SignInRefusal | null {
  try {
    refuseSignIn(owner, name);
    return null;
  } catch (err) {
    const refused = signInRefusalOf(err);
    if (!refused) throw err;
    return refused;
  }
}
