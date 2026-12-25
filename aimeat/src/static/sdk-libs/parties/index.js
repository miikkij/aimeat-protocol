/**
 * @file parties/index.js
 * @description The aimeat-parties library — AIMEAT.parties. An app's own users without an AIMEAT
 *   account: they register with an e-mail address, sign in with a mailed link, and keep their own
 *   records in the app (plan doc-mvwxcas3dom3, D4.2). They are outside parties of the app's owner and
 *   never accounts of the node.
 *
 *   A THIN CLIENT. Who may register, the link, the session and whose data a request reaches are all
 *   decided by the node (routes/app-parties.ts, services/app-parties/). This library carries the calls
 *   and keeps the session token in sessionStorage for the tab, nothing else.
 *
 *   THE LINK COMES BACK TO THE APP. signUp(email) and signIn(email) mail a link to the app's own
 *   address with `?aimeat_party_link=`; on load the library finds it, removes it from the address and
 *   asks the node whose link it is, which spends nothing.
 *   A link this browser asked for itself opens at once. Any other link opens when the person presses a
 *   button that names the app and the address (link-confirm.js), because anybody can send another
 *   person a link of their own. `ready()` resolves when the link is opened or the person closed the
 *   question. An app that asks in its own screen says
 *   `<meta name="aimeat-party-link" content="own">` and uses waitingLink() and openLink(); a program
 *   with no person at a screen calls openLink().
 *
 *   ONE MEMBER MODEL. This library signs a person up and in. What the person may do in the app is
 *   AIMEAT.iam's to answer, for them as for an account holder: load this library before
 *   aimeat-iam.js and AIMEAT.iam.me(), can() and guard() read the signed-in person through `fetch`.
 *   A sign-in that starts or ends sends the window event `aimeat-party-session`.
 * @structure call · asked marks · takeLink · openLink · AIMEAT.parties { signUp, signIn, me, fetch, signOut, ready,
 *   waitingLink, openLink, registration, signedIn, data { get, set, remove } }
 * @usage
 *   <script src="/v1/libs/aimeat-parties.js"></script>
 *   await AIMEAT.parties.ready();
 *   if (!AIMEAT.parties.signedIn()) await AIMEAT.parties.signUp('person@example.org');
 *   const me = await AIMEAT.parties.me();
 *   await AIMEAT.parties.data.set('cart', { items: [] });
 * @version-history
 *   v1.2.0 — 2026-12-25 — A link that this browser did not ask for opens at a press that names the address;
 *     waitingLink() and openLink(); a path with a "." or ".." part, or one that leaves the node, is
 *     refused before the sign-in is sent (security review portion 56, F-3c5988a471 and F-422b6e0361).
 *   v1.1.0 — 2026-11-01 — fetch(path, opts): a node request with the person's sign-in, which AIMEAT.iam
 *     uses; the window event `aimeat-party-session` when the sign-in starts or ends (WP9d).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D4.2).
 */
import { APEX_URL, NODE_URL } from '../_core/config.js';
import { appRef } from '../_core/app-ref.js';
import { attach } from '../_core/namespace.js';
import { namedPath, nodeAddress } from '../_core/node-path.js';
import { linkDialog } from './link-confirm.js';

const BASE = (APEX_URL || NODE_URL || '').replace(/\/+$/, '');
const STORE_KEY = 'aimeat-party-session';
/** The window event sent when the sign-in starts or ends (AIMEAT.iam listens for it). */
const SESSION_EVENT = 'aimeat-party-session';

/** @returns {{ owner: string, filename: string }} */
function app() {
  const ref = appRef();
  if (!ref) throw Object.assign(new Error('This page is not an app served by an AIMEAT node.'), { code: 'NOT_AN_APP' });
  return ref;
}

/** @returns {string} */
function path(suffix) {
  const ref = app();
  return BASE + namedPath(`/v1/apps/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.filename)}${suffix}`);
}

/** @returns {string|null} */
function token() {
  try { return sessionStorage.getItem(STORE_KEY); } catch (e) {
    // A private window without storage: the session lives in memory only.
    console.debug('[aimeat-parties] no session storage:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** @param {string|null} t */
function keep(t) {
  const before = token() || memory;
  try {
    if (t) sessionStorage.setItem(STORE_KEY, t); else sessionStorage.removeItem(STORE_KEY);
  } catch (e) {
    // A private window without storage keeps the session in memory only.
    console.debug('[aimeat-parties] no session storage:', e instanceof Error ? e.message : e);
  }
  memory = t;
  // AIMEAT.iam (and the app) read who is signed in again when the sign-in starts or ends.
  if ((before || null) !== (t || null) && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try { window.dispatchEvent(new CustomEvent(SESSION_EVENT, { detail: { signedIn: !!t } })); } catch (e) {
      // A page without CustomEvent (an old test harness): nobody listens there either.
      console.debug('[aimeat-parties] the session event was not sent:', e instanceof Error ? e.message : e);
    }
  }
}
/** @type {string|null} */
let memory = null;

/**
 * One call to the node: the envelope unwrapped, a refusal thrown with `.code`.
 * @param {string} suffix
 * @param {{ method?: string, body?: unknown, auth?: boolean }} [opts]
 */
async function call(suffix, opts = {}) {
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json' };
  const t = token() || memory;
  if (opts.auth && t) headers.Authorization = `Bearer ${t}`;
  const r = await fetch(path(suffix), {
    method: opts.method || (opts.body === undefined ? 'GET' : 'POST'),
    headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  /** @type {any} */
  let body;
  try { body = await r.json(); } catch (e) {
    // A proxy or a crash page answered with something that is not JSON: the status below says what failed.
    console.warn('[aimeat-parties] the node answer was not JSON:', r.status, e instanceof Error ? e.message : e);
    body = null;
  }
  if (!r.ok || !body || body.ok === false || body.error) {
    const err = (body && body.error) || { code: 'REQUEST_FAILED', message: `The node answered ${r.status}.` };
    if (r.status === 401 && opts.auth) keep(null);
    throw Object.assign(new Error(err.message || 'Request failed'), { code: err.code, status: r.status });
  }
  return body.data !== undefined ? body.data : body;
}

/** How long this browser knows a link it asked for: the life of a mailed link. */
const ASKED_MS = 30 * 60 * 1000;
/** One mark per app: apps read at the node's own address share its storage. */
const askedKey = () => { const ref = app(); return `aimeat-party-asked:${ref.owner}/${ref.filename}`; };

/**
 * Keep which address this browser asked a link for, as the hash the node compares with
 * (services/app-parties/contract.ts emailHashOf), or forget it ('' after a link was opened). It is in
 * localStorage because the mail opens the link in another tab.
 * @param {string} email
 */
async function keepAsked(email) {
  try {
    if (!email) { localStorage.removeItem(askedKey()); return; }
    const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(email).trim().toLowerCase()));
    const mark = Array.from(new Uint8Array(sum), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(askedKey(), JSON.stringify({ mark, at: Date.now() }));
  } catch (e) {
    // Without storage, or on a page without https, the link asks for a press.
    console.debug('[aimeat-parties] the asked link is not remembered:', e instanceof Error ? e.message : e);
  }
}

/** @returns {string|undefined} the mark of the link this browser asked for, while such a link can be open */
function askedMark() {
  try {
    const kept = JSON.parse(localStorage.getItem(askedKey()) || 'null');
    return kept && Date.now() - kept.at < ASKED_MS ? String(kept.mark) : undefined;
  } catch (e) {
    console.debug('[aimeat-parties] no local storage:', e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** @param {{ email: string, display_name?: string }} who @param {'signup'|'signin'} what */
async function askForLink(what, who) {
  const out = await call('/parties/' + what, { body: { ...who, lang: lang() } });
  await keepAsked(who.email);
  return out;
}

/**
 * The link the page was loaded with, until it is opened. `info` is what the node said of it, null when
 * the node could not be asked.
 * @type {{ token: string, info: any } | null}
 */
let link = null;
/** @type {Promise<{ party: any, role: string|null }>|null} */
let opening = null;
/** @type {{ close: () => void }|null} */
let dialog = null;

/** Take the link out of the address and ask the node whose it is. Nothing is spent. */
async function takeLink() {
  /** @type {string|null} */
  let found = null;
  try {
    const url = new URL(location.href);
    found = url.searchParams.get('aimeat_party_link');
    if (!found) return;
    url.searchParams.delete('aimeat_party_link');
    history.replaceState(history.state, '', url.toString());
    link = { token: found, info: await call('/parties/verify/preview', { body: { token: found, asked: askedMark() } }) };
  } catch (e) {
    const err = /** @type {Error & { code?: string, status?: number }} */ (e);
    // A used or expired link, or no app: the page goes on signed out, and signIn() mails a new link.
    // A limit or a lost connection says nothing of the link, so the person still decides.
    if (found && err.code !== 'NOT_AN_APP' && (!err.status || err.status === 429 || err.status >= 500)) link = { token: found, info: null };
    console.warn('[aimeat-parties] the sign-in link was not checked:', err.message);
  }
}

/** Open the waiting link, once however often it is called at the same time. */
function openLink() {
  if (opening) return opening;
  const held = link;
  if (!held) return Promise.reject(Object.assign(new Error('No sign-in link waits on this page.'), { code: 'NO_LINK' }));
  opening = (async () => {
    try {
      const out = await call('/parties/verify', { body: { token: held.token } });
      link = null;
      await keepAsked('');
      keep(out.token);
      if (dialog) dialog.close();
      return { party: out.party, role: out.role };
    } catch (e) {
      if (/** @type {{ code?: string }} */ (e).code === 'LINK_INVALID') link = null;
      throw e;
    } finally { opening = null; }
  })();
  return opening;
}

/** Who is signed in in this tab when the link is another person's, '' otherwise. @param {any} info */
async function signedInAsOther(info) {
  if (!parties.signedIn()) return '';
  try {
    const { party } = await parties.me();
    return info && info.party.uid === party.uid ? '' : String(party.email || party.display_name || '');
  } catch (e) {
    console.debug('[aimeat-parties] who is signed in was not read:', e instanceof Error ? e.message : e);
    return '';
  }
}

/** The app asks in its own screen, with waitingLink() and openLink(). */
const ownScreen = () => {
  const meta = document.querySelector('meta[name="aimeat-party-link"]');
  return !!meta && meta.getAttribute('content') === 'own';
};

const linkChecked = takeLink();
/** Settles when the link is opened, or the person or the app has it to decide. */
const linkOpened = linkChecked.then(async () => {
  try {
    if (!link) return;
    if (link.info && link.info.asked) {
      try { await openLink(); return; } catch (e) {
        // A used link is gone. After a limit or a lost connection the person can press.
        if (!link) throw e;
        link.info.asked = false;
      }
    }
    if (document.readyState === 'loading') await new Promise((go) => { document.addEventListener('DOMContentLoaded', go, { once: true }); });
    if (ownScreen() || !document.body) return;
    const info = link.info;
    const current = await signedInAsOther(info);
    if (!link) return; // openLink() was called in the meantime
    const shown = linkDialog({ info, app: app().filename.replace(/\.html?$/i, ''), current, open: openLink });
    dialog = shown;
    await shown.done;
    dialog = null;
  } catch (e) {
    console.warn('[aimeat-parties] the sign-in link did not open:', e instanceof Error ? e.message : e);
  }
});

const lang = () => (document.documentElement.lang || navigator.language || 'en').slice(0, 2);

const parties = {
  /** Resolves when a link the page was loaded with has been opened, or the person closed the question. */
  ready: () => linkOpened,
  /**
   * The link that waits for a press, or null: the app's name and the masked address it signs in, both
   * null when the node could not be asked. Reading it opens nothing.
   * @returns {Promise<{ app: string|null, email: string|null, first_sign_in: boolean, expires_at: string|null }|null>}
   */
  waitingLink: async () => {
    await linkChecked;
    if (!link || (link.info && link.info.asked)) return null;
    const i = link.info;
    return { app: i ? i.app : null, email: i ? i.party.email : null, first_sign_in: !!(i && i.first_sign_in), expires_at: i ? i.expires_at : null };
  },
  /** Open the waiting link: { party, role }. Call it from a press on a control that names the address. */
  openLink: async () => { await linkChecked; return openLink(); },
  /** Whether this tab holds a session. */
  signedIn: () => !!(token() || memory),
  /** Whether people may register to this app now: { open, effective }. */
  registration: () => call('/parties/registration'),
  /** Register with an e-mail address; a link is mailed to it. @param {string} email @param {string} [displayName] */
  signUp: (email, displayName) => askForLink('signup', { email, ...(displayName ? { display_name: displayName } : {}) }),
  /** Ask for a new sign-in link. @param {string} email */
  signIn: (email) => askForLink('signin', { email }),
  /** Who is signed in, and its role in the app. */
  me: () => call('/parties/me', { auth: true }),
  /**
   * A request to the node with this person's sign-in, for the libraries that read a member's standing
   * (AIMEAT.iam): `path` starts at /v1. Answers the parsed envelope, a refusal included, and never
   * throws for one, as AIMEAT.auth's session fetch does. The node takes the sign-in on this app's own
   * endpoints, its roster standing and its IAM extension's actions only. A path that would leave the
   * node, or that holds a "." or ".." part, throws INVALID_INPUT and sends nothing.
   * @param {string} p @param {RequestInit} [opts]
   */
  fetch: async (p, opts = {}) => {
    const address = nodeAddress(p, BASE);
    const t = token() || memory;
    /** @type {Record<string, string>} */
    const headers = { 'Content-Type': 'application/json', .../** @type {Record<string, string>} */ (opts.headers || {}) };
    if (t) headers.Authorization = `Bearer ${t}`;
    const r = await fetch(address, { ...opts, headers });
    if (r.status === 401 && t) keep(null);
    try { return await r.json(); } catch (e) {
      // A proxy or a crash page answered with something that is not JSON.
      console.warn('[aimeat-parties] the node answer was not JSON:', r.status, e instanceof Error ? e.message : e);
      return { ok: false, error: { code: 'REQUEST_FAILED', message: `The node answered ${r.status}.` } };
    }
  },
  /** End every session of this person in this app. */
  signOut: async () => {
    try { await call('/parties/signout', { body: {}, auth: true }); } finally { keep(null); }
    return { signed_out: true };
  },
  data: {
    /** One collection of the person's own, or with { shared: true } one the app shares. @param {string} key @param {{ shared?: boolean }} [opts] */
    get: async (key, opts = {}) => (await call(`/party-data/${encodeURIComponent(key)}${opts.shared ? '?shared=true' : ''}`, { auth: true })).value,
    /** Replace one collection of the person's own (at most 64 kB). @param {string} key @param {unknown} value */
    set: (key, value) => call(`/party-data/${encodeURIComponent(key)}`, { method: 'PUT', body: { value }, auth: true }),
    /** Delete one collection of the person's own. @param {string} key */
    remove: (key) => call(`/party-data/${encodeURIComponent(key)}`, { method: 'DELETE', auth: true }),
  },
};

attach('parties', parties);
