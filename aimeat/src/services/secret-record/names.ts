/**
 * @file names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The form of a secret's name and of the host it may be sent to.
 * @structure SECRET_NAME_RE · normalizeSecretHost
 * @usage import { SECRET_NAME_RE } from '../secret-record/names.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from secret/vault.ts unchanged (folder boundaries, phase 4).
 */

/**
 * A secret name is an ADDRESS, not a label: it is typed into a header inside a document
 * (`{{secret:STRIPE_KEY}}`), so it has to survive being written by hand, be case-exact, and carry
 * no character that means something in a header value. Letters, digits, underscore and hyphen, up
 * to 64.
 */
export const SECRET_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The host a secret may be stored with: `host` or `host:port`, nothing else (no scheme, path,
 * userinfo, query or space), in the form ctx.fetch compares with (URL's `host`, lowercase). Null when
 * it is not one.
 */
export function normalizeSecretHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const h = raw.trim().toLowerCase();
  if (!h || /[\s/@?#\\]/.test(h) || !URL.canParse(`https://${h}`)) return null;
  const host = new URL(`https://${h}`).host;
  return host || null;
}
