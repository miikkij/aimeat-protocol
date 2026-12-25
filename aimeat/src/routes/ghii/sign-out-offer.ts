/**
 * @file src/routes/ghii/sign-out-offer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The offer to sign out everywhere, in the answer of a change to how the account is
 *   entered: a passkey was removed (routes/passkeys.ts) or two-step sign-in was turned on
 *   (routes/totp.ts, and routes/ghii/login-two-step.ts for a set-up during the sign-in). The change
 *   ends no sign-in by itself, so a device that is signed in stays signed in, and the person decides
 *   (Jouni, 2026-12-25). The offered act is the existing one, DELETE /v1/auth/sessions (routes/auth.ts).
 * @structure SIGN_OUT_EVERYWHERE · signOutEverywhereAction
 * @usage res.json(success(config.nodeId, { ..., sign_out_everywhere: SIGN_OUT_EVERYWHERE }, [signOutEverywhereAction]));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */

/** The act, as the error details of DELETE /v1/auth/sessions/others name it. */
export const SIGN_OUT_EVERYWHERE = 'DELETE /v1/auth/sessions';

/** The same act as a suggested next action. */
export const signOutEverywhereAction = {
  description: 'Sign out everywhere, when you want to: this change signed nobody out. It ends every sign-in of yours, this one too. Agents and access tokens keep working.',
  method: 'DELETE', url: '/v1/auth/sessions',
};
