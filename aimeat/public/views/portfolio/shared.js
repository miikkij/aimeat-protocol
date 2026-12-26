/**
 * @file views/portfolio/shared.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared portfolio helpers — node URL, translation fallback, CSP
 *   nonce stamping for srcdoc iframes, and session accessor. Extracted from
 *   portfolio.js to satisfy max-file-lines.
 * @version-history
 *   v1.1.0 — 2026-12-26 — readerFor(): with whose session the page's code reads (security review portion 82).
 *   v1.0.0 — 2026-07-13 — Extracted from portfolio.js (max-file-lines)
 */
import { t } from '/js/i18n.js';

export const NODE_URL = typeof window !== 'undefined' ? window.location.origin : '';

// t() echoes the key when a translation is missing (e.g. a server still serving
// pre-update locales) — fall back to readable English instead of raw keys.
export const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/* ── CSP nonce stamping for srcdoc iframes ──
   about:srcdoc inherits the SPA document's CSP, whose script-src is
   'self' + a per-request nonce (no 'unsafe-inline') — so a portfolio's
   inline <script> is blocked unless it carries that nonce. Stamp the
   SPA's own nonce onto the portfolio's script tags before rendering
   (client-side mirror of src/utils/csp-nonce.ts). Isolation does not
   rest on CSP here: the sandbox (allow-scripts only → opaque origin,
   no session/cookies/storage) is the security boundary, matching the
   'unsafe-inline' CSP the app-launch endpoint grants published apps. */
export function stampCspNonce(htmlStr) {
  let nonce = '';
  for (const s of document.scripts) {
    if (s.nonce) { nonce = s.nonce; break; }
  }
  if (!nonce) return htmlStr;
  return htmlStr.replace(/<script(?=[\s>])/gi, `<script nonce="${nonce}"`);
}

/**
 * With whose session the page's own code reads a record, or null for a read as anyone signed out.
 *
 * The owner's own page reads with the owner's session only when the node said to the owner that it may: a
 * page a writer without memory:read wrote waits for the owner first (audit H-9). The node says it only to
 * the owner, so an answer it gave before the owner signed in does not count as a yes.
 * @param {{ owner_gaiis?: string[], viewer_reads_memory?: boolean }} data GET /v1/portfolio/data/:username
 * @param {{ ghii?: string|null, owner?: string|null, jwt: string }|null} session
 */
export function readerFor(data, session) {
  if (!session || data.viewer_reads_memory === false) return null;
  const ownerGhii = Array.isArray(data.owner_gaiis) ? data.owner_gaiis[0] : null;
  const own = session.ghii ? session.ghii === ownerGhii : session.owner === ownerGhii?.split('@')[0];
  return !own || data.viewer_reads_memory === true ? session : null;
}

/* ── Auth helpers ──
 * This module used to carry its own copy of getSession(). Re-exported from the session service
 * instead: one implementation of "who is signed in", so a fix there reaches every caller. */
export { getSession } from '/js/services/auth.js';
