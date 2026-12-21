/**
 * @file src/static/sdk-libs/auth/key-sign-in.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description auth.loginWithKey(key): the holder of a code key signs in with the key alone
 *   (POST /v1/ghii/login with `key`; services/owner/code-key-lookup.ts on the node). The node's own sign-in
 *   dialog calls it from its code key step (modal-code-key.js); on an app's address the call refuses
 *   like the password calls do (app-sign-in.js), because an app asks for the step with
 *   signIn({ key: true }) and never handles the key. Kept out of session.js, which is at its size limit;
 *   the session comes from auth.adoptLoginAnswer, the same builder every sign-in answer goes through.
 * @structure attachKeySignIn(auth)
 * @usage import { attachKeySignIn } from './key-sign-in.js'; attachKeySignIn(auth);   (auth.js, once)
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (wish-sdk-in-app-password-form-moves-to-the-signin-popup).
 */
import { api } from './http.js';

/** @param {any} auth */
export function attachKeySignIn(auth) {
  if (!auth || typeof auth.loginWithKey === 'function') return;
  /**
   * Sign in with a code key alone. An account with two-step sign-in throws TOTP_REQUIRED on the first
   * call; call again with the second factor.
   * @param {string} key
   * @param {{ totpCode?: string, backupCode?: string }} [secondFactor]
   */
  auth.loginWithKey = async function (key, secondFactor) {
    /** @type {Record<string, string>} */
    var body = { key: String(key || '').trim() };
    if (secondFactor && secondFactor.totpCode) body.totp_code = secondFactor.totpCode;
    else if (secondFactor && secondFactor.backupCode) body.backup_code = secondFactor.backupCode;
    var data = await api('/v1/ghii/login', { method: 'POST', credentials: 'include', body: JSON.stringify(body) });
    return auth.adoptLoginAnswer(data);
  };
}
