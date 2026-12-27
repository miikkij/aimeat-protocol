/**
 * @file auth/config.js
 * @description aimeat-auth config (SDK-libs migration Phase 3). NODE_URL / APEX_URL / NODE_ID come
 *   from the shared _core/config (the same `<meta> → location.origin → prelude` resolution the whole
 *   SDK uses). The app-scope defaults + declaration reader, and the OIDC provider list + button
 *   glyphs, live here. AUTH_PROVIDERS is server-computed (`listEnabledProviderMeta`) and injected by
 *   the auth route as an EXTRA prelude line — `window.__AIMEAT_AUTH_CFG__.providers` — since the
 *   generic config prelude only carries nodeId/baseUrl. Extracted from auth-lib-part1.ts.
 * @structure re-exports NODE_URL/APEX_URL/NODE_ID · APP_DEFAULT_SCOPES · appDeclaredScopes() ·
 *   AUTH_PROVIDERS · PROVIDER_ICONS.
 * @usage import { NODE_URL, APEX_URL, AUTH_PROVIDERS, appDeclaredScopes } from './config.js';
 * @version-history
 *   v1.7.0 — 2026-12-17 — USAGE_WATCH: whether the node runs the usage watch, from the auth prelude.
 *   v1.6.0 — 2026-12-02 — SIGN_IN_BAND: the band beside the sign-in dialog that names the server (a word in
 *     two colours, or a picture on the node), from the auth prelude.
 *   v1.4.0 — 2026-11-11 — signInText(kind, lang): the operator's sign-in headline and line per language, from the auth prelude.
 *   v1.5.0 — 2026-11-28 — OPERATOR_CONTACT: the node's public contact address, read from the auth prelude.
 *   v1.3.0 — 2026-11-02 — PASSWORD_SIGN_IN: the node's password sign-in policy, read from the auth prelude.
 *   v1.2.0 — 2026-10-31 — LINK_FIRST: the sign-in dialog opens on the emailed link on a store-bought node (v28 #7).
 *   v1.1.0 — 2026-09-29 — EMAIL_LOGIN: whether the node sends mail, read from the auth prelude.
 *   v1.0.1 — 2026-09-13 — The appDeclaredScopes comment says what the node does with an unknown
 *     scope word (refuses the whole sign-in) instead of the opposite.
 *   v1.0.0 — 2026-07-19 — Extracted from src/routes/libs/auth-lib-part1.ts (SDK-libs migration Phase 3).
 */
import { NODE_URL } from '../_core/config.js';
export { NODE_URL, APEX_URL, NODE_ID } from '../_core/config.js';

// Default scopes an app asks for in the H-2 silent SSO / grant flow when it does not declare its own.
// The common, foundational set: read/write the user's memory AND their stored files. (storage is a
// SEPARATE scope domain from memory — saving an image goes to /v1/storage, not /v1/memory.)
export const APP_DEFAULT_SCOPES = 'memory:read memory:write storage:read storage:write';

// An app declares the scopes it needs with <meta name="aimeat-scopes" content="scope scope …">.
// The declaration REPLACES the default set rather than adding to it: an AI app that needs the
// default four plus "ai:use" names all five. Falls back to APP_DEFAULT_SCOPES when the tag is
// absent or empty. The node validates every word against its grantable vocabulary
// (GET /v1/app-grants/scopes), and ONE word outside it refuses the whole sign-in: the silent bridge
// answers invalid_scope and GET /v1/app-grants/authorize answers 400 INVALID_SCOPE, so nobody can
// sign in to that app, its owner included. (This comment said a bogus value could only ever request
// less than the node allows, which was never true; corrected 2026-09-13.)
export function appDeclaredScopes() {
  try {
    var m = document.querySelector('meta[name="aimeat-scopes"]');
    var c = m && m.getAttribute('content');
    if (c && c.trim()) return c.trim().replace(/\s+/g, ' ');
  } catch { /* no document / detached */ }
  return APP_DEFAULT_SCOPES;
}

// Social login providers enabled on this node (server-computed from node config, injected by the
// auth route as an extra prelude line): each is { id, label, i18nKey } — the sign-in modal renders
// one button per entry.
export const AUTH_PROVIDERS = (window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.providers) || [];

// Does this node's registration gate require an email (AIMEAT_EMAIL_CONFIRMATION_REQUIRED)? Same
// prelude, same injection point as the provider list. The Register tab asks for the email up front
// when this is true, so the person types it once instead of meeting the demand after a failed create.
export const EMAIL_REQUIRED = !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.emailRequired);

// Does this node send mail? The sign-in modal offers "Email me a sign-in link" only then, because on
// a node without SMTP the request answers 200 and nothing arrives.
export const EMAIL_LOGIN = !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.emailLogin);

// Does the sign-in dialog open on the emailed-link step, with the password one press away? True on a
// node bought from the store that sends mail: its buyer was promised no passwords (v28 #7). A caller
// that passes opts.linkFirst decides for itself.
export const LINK_FIRST = EMAIL_LOGIN && !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.linkFirst);

// Does this node run the usage watch (usage_watch.mode shadow or live)? The dialog then says so where
// an account is made, with a link to the privacy notice's section about it (G1).
export const USAGE_WATCH = !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.usageWatch);

// Who may sign in with a password on this node (auth.password_sign_in, services/sign-in/sign-in-policy.ts):
// 'on' (everyone), 'operators' (the operators' way in) or 'off' (nobody). The dialog shows no password
// form when 'off', shows it under a line naming the operators when 'operators', and offers no
// register tab unless 'on', because the node refuses a new password then.
export const PASSWORD_SIGN_IN = (function () {
  var v = window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.passwordSignIn;
  return v === 'off' || v === 'operators' ? v : 'on';
})();

// The operator's own headline and line for the dialog's sign-in side (auth.sign_in_title_* and
// auth.sign_in_line_*), per language. signInText('title', 'fi') is the Finnish headline, or '' when the
// operator set none for that language: the dialog then shows its built-in text.
export function signInText(kind, lang) {
  var texts = window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.signInTexts;
  var byLang = texts && texts[kind];
  var v = byLang && byLang[String(lang || '').slice(0, 2).toLowerCase()];
  return typeof v === 'string' ? v : '';
}

// The vertical band beside the sign-in dialog that names this server (auth.sign_in_band*): the word
// (DEMO, STORE or the organisation's name), its background and letter colours, and a picture on this
// node shown in place of the letters, as an address on the node. null when the operator set neither a
// word nor a picture. The node checked every value; they are checked again here because they reach
// a stylesheet and an address: a colour that is not #RRGGBB takes the default, a picture that is not
// a path on the node is dropped.
export const SIGN_IN_BAND = (function () {
  var b = window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.signInBand;
  if (!b) return null;
  var hex = /^#[0-9A-Fa-f]{6}$/;
  var text = typeof b.text === 'string' ? b.text.trim().slice(0, 24) : '';
  var path = typeof b.image === 'string' && /^\/(?!\/)[^\s\\"'<>]{1,499}$/.test(b.image) ? b.image : '';
  if (!text && !path) return null;
  return {
    text: text,
    background: typeof b.background === 'string' && hex.test(b.background) ? b.background : '#1A1A2E',
    color: typeof b.color === 'string' && hex.test(b.color) ? b.color : '#FFFFFF',
    image: path ? NODE_URL.replace(/\/+$/, '') + path : '',
  };
})();

// The node's public contact address (the first site.contacts email, which the public pages already
// print), or '' when the node publishes none. The password reset step names it for an account that
// has no email, so "ask the operator" comes with a way to reach them.
export const OPERATOR_CONTACT = (function () {
  var v = window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.operatorContact;
  return typeof v === 'string' && /^[^\s@<>"]+@[^\s@<>"]+$/.test(v) ? v : '';
})();

// Per-provider button glyphs (inline SVG — no external fetch).
export const PROVIDER_ICONS = {
  google: '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"/></svg>',
  entra: '<svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true"><rect x="1" y="1" width="9" height="9" fill="#F25022"/><rect x="11" y="1" width="9" height="9" fill="#7FBA00"/><rect x="1" y="11" width="9" height="9" fill="#00A4EF"/><rect x="11" y="11" width="9" height="9" fill="#FFB900"/></svg>',
  casdoor: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2" fill="#4757F6"/><circle cx="14" cy="11" r="1.6" fill="#fff"/><rect x="13.2" y="11.5" width="1.6" height="4" fill="#fff"/></svg>',
};
