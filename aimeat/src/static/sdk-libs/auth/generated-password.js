/**
 * @file auth/generated-password.js
 * @description The password register() makes for an account registered without one. Moved unchanged
 *   from session.js on 2026-12-11 (800-line ceiling).
 * @structure generatedPassword()
 * @usage import { generatedPassword } from './generated-password.js';
 * @version-history
 *   v1.0.0 — 2026-12-11 — Moved from session.js (pure extraction).
 */

/**
 * A password for an account registered without one: 144 random bits, plus one upper-case letter,
 * one lower-case letter and one digit so the node's strength rule (utils/password-validation.ts)
 * accepts it whatever the random part holds.
 * @returns {string}
 */
export function generatedPassword() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  let random = '';
  for (const b of bytes) random += String.fromCharCode(b);
  return 'Aa1-' + btoa(random).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
