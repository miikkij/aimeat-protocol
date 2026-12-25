/**
 * @file public/js/api.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Session-aware fetch wrapper for AIMEAT /v1/* endpoints. Attaches (and refreshes) the
 *   JWT from the auth session, parses the AIMEAT response envelope, throws on `ok:false`, and retries
 *   failed reads with exponential backoff. Writes are never automatically retried after an
 *   ambiguous failure; POST/PUT carry a per-call idempotency key.
 *
 * @structure
 *   - api(path, opts): core call — auth injection, timeout, 401-refresh, retry loop, envelope handling
 *   - hasDotSegment(path): the path the browser would change before sending; api() refuses it
 *   - apiGet/apiPost/apiPut/apiPatch/apiDelete: HTTP-method shorthands over api()
 *   - parseJwtPayload/sleep: internal helpers (unverified JWT expiry check, backoff delay)
 *
 * @version-history
 *   v1.12.0 -- 2026-12-25 -- A request goes out, and out again after a 401, only as the person it was made
 *     for: when another person has signed in meanwhile it throws ACCOUNT_CHANGED or keeps the 401.
 *     hasDotSegment reads a path without its tabs, line breaks and a space at its end, as the browser
 *     does. A 401 that refuses the code or password sent (PROOF_401_CODES) is not sent again: the
 *     server counted one press twice toward the lock. stopRequests() ends the calls of a page that is
 *     about to be read again as another person (security review portion 55).
 *   v1.10.1 -- 2026-12-22 -- A saved AI key that is held is said in its own shared words (refusalWordCode).
 *   v1.11.0 -- 2026-12-22 -- A write refused for a full quota throws with the page's own words and figures
 *     (quotaFullText in refusal-words.js, from error.details.quota).
 *   v1.10.0 -- 2026-12-13 -- A visitor from another server (session `federated`) is not sent to the
 *     header's account reads (ACCOUNT_PATHS in shell-prime.js): the call throws 403 NOT_AN_ACCOUNT
 *     here, as the route would, without a request the console shows as refused.
 *   v1.9.0 -- 2026-12-12 -- A 503 whose code names a node setting (SETTING_503_CODES: FEATURE_DISABLED and
 *     the not-configured codes) throws at once instead of being retried; a retry cannot change a setting.
 *   v1.8.0 -- 2026-12-03 -- A refusal whose code has shared words (`refusal.<CODE>`) throws with those
 *     words (sharedRefusalWords); the server's English sentence for an AI stays in err.response.
 *   v1.7.0 -- 2026-12-02 -- A GET of one of the header's paths takes its answer from the page load's one
 *     GET /v1/shell (shell-prime.js) while that answer is fresh; a write drops it.
 *   v1.6.0 -- 2026-11-27 -- hasDotSegment: a path with a `.` or `..` segment is refused before fetch, which
 *     would resolve it to another route with the person's session (secaudit2026nov26, file-open).
 *   v1.5.1 -- 2026-11-27 -- OPERATOR_SERVICE_REFUSED (a service's own request the server refused) is said in
 *     the page's words too.
 *   v1.5.0 -- 2026-11-26 -- OPERATOR_SERVICE_REQUIRED and OPERATOR_SERVICE_KEY throw with the page's own words
 *     (operatorServiceWords): a control the operator's setting keeps from the person, in their language.
 *   v1.4.0 -- 2026-10-11 -- A 402 INSUFFICIENT_MORSELS throws with the page's own words: the use needs more
 *     morsels of pacing, get them from the daily allowance or, when the operator sells one, a pacing
 *     pack at its money price (GET /v1/wallet pacing_pack). err.code and err.response are unchanged.
 *   v1.3.0 -- 2026-09-16 -- Read-only transport retries, POST/PUT request keys, and credential
 *     refresh independent of the retry budget. Preserve the original server error.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-08-07 — Reads the session through /js/services/auth.js (single session source)
 *   v1.2.0 — 2026-08-17 — apiGetText for text/plain endpoints (/v1/metrics): non-JSON success
 *     bodies return as a string; JSON error envelopes still parse and throw
 */
import { getSession } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';
import { SHELL_PATHS, ACCOUNT_PATHS, primedAnswer, dropPrimed } from '/js/shell-prime.js';

/** Whose session it is: the full identity, else the account name; '' for no session. */
function personOf(s) {
  return s ? String(s.ghii || s.owner || '') : '';
}

/**
 * Make an authenticated API call.
 * Automatically attaches JWT if a session exists.
 * Returns the parsed AIMEAT envelope: { ok, data, hints }
 * Throws on error responses (ok: false) with err.message from the server.
 */
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 500;

/**
 * 503 codes that name a node setting (a feature switched off, a key or a service not configured). A
 * retry cannot change a setting, so a read that gets one throws at once instead of waiting through
 * the backoff: on a node with the extended features off, the admin page's boards and federation reads
 * each spent 3.5 s in retries, one phase after the other. A 503 with any other code (a busy or not yet
 * ready service) keeps the retry.
 */
const SETTING_503_CODES = new Set([
  'FEATURE_DISABLED', 'DECIDE_DISABLED', 'CONNECTIONS_DISABLED', 'TUNNEL_DISABLED', 'RECEIVERS_OFF',
  'NO_ENCRYPTION_KEY', 'ENCRYPTION_NOT_CONFIGURED', 'NODE_KEY_MISSING', 'NO_NODE_KEY', 'NO_API_KEY',
  'MAIL_NOT_CONFIGURED', 'FINVOICE_OPERATOR_NOT_CONFIGURED', 'APP_DOMAINS_NOT_SET_UP',
  'PRIVATE_EGRESS_REQUIRED', 'EUDIW_NO_TRUSTED_ISSUER',
]);

/** True when a 503 response's error code is one of SETTING_503_CODES. Reads a clone of the body. */
async function isSettingRefusal(resp) {
  if (resp.status !== 503) return false;
  try {
    const json = await resp.clone().json();
    return SETTING_503_CODES.has(json?.error?.code);
  } catch (err) {
    swallowed('api.isSettingRefusal', err);
    return false;
  }
}

/**
 * 401 codes that refuse the code or the password in the body, not the session. The server counts each
 * one toward the account's lock, so such a call is never sent again: until 2026-12-25 one press with a
 * wrong two-step code was sent, and counted, twice.
 */
const PROOF_401_CODES = new Set(['INVALID_TOTP', 'TOTP_REPLAY', 'TOTP_REQUIRED', 'WRONG_PASSWORD']);

/** True when a 401 response refuses the code or password sent. Reads a clone of the body. */
async function isProofRefusal(resp) {
  try {
    const json = await resp.clone().json();
    return PROOF_401_CODES.has(json?.error?.code);
  } catch (err) {
    swallowed('api.isProofRefusal', err);
    return false;
  }
}

/**
 * True when the path part of `path` (before `?` or `#`) holds a `.` or `..` segment, in any spelling
 * the browser's URL parser removes (`.`, `%2e`, `..`, `.%2e`, `%2e%2e`; a backslash separates too).
 * The browser resolves them before it sends the request, so the request goes to another path than
 * the one the page checked: /v1/pub/a/../../auth/app-grant-silent is GET /v1/auth/app-grant-silent
 * with the person's session. The same rule as the node's src/utils/same-origin-path.ts hasDotSegment
 * (secaudit2026nov26).
 */
export function hasDotSegment(path) {
  // The parser first removes every tab and line break, and a space or a control character at the end.
  const kept = String(path).replace(/[\t\n\r]/g, '');
  let last = kept.length;
  while (last > 0 && kept.charCodeAt(last - 1) <= 32) last--;
  const text = kept.slice(0, last);
  const end = text.search(/[?#]/);
  const head = end < 0 ? text : text.slice(0, end);
  return head.split(/[/\\]/).some((segment) => {
    const s = segment.toLowerCase().replaceAll('%2e', '.');
    return s === '.' || s === '..';
  });
}

let stopped = false;
/**
 * The page is about to be read again as another person (spa.html): every later call throws
 * ACCOUNT_CHANGED. Without it a page that goes on after a refused read sends its next call, a write
 * too, with the new person's token.
 */
export function stopRequests() { stopped = true; }

export async function api(path, opts = {}) {
  if (stopped) {
    throw Object.assign(new Error('Another person is signed in now, so this request was not sent.'), { code: 'ACCOUNT_CHANGED' });
  }
  // A page builds its path from values a link or a person chose: one with a dot segment is refused,
  // never sent, so the request always goes to the route the page named.
  if (hasDotSegment(path)) {
    const err = new Error('This address names a path the page does not ask for.');
    err.code = 'INVALID_INPUT';
    err.status = 400;
    throw err;
  }
  const method = (opts.method || 'GET').toUpperCase();
  // The header's reads come from the one GET /v1/shell of the page load (shell-prime.js); a write
  // may change what that answer said, so it is dropped.
  if (method === 'GET' && !opts.rawText && SHELL_PATHS.has(path)) {
    const s = getSession();
    // A visitor holds no account here: the account's own reads would only be refused.
    if (s?.federated && ACCOUNT_PATHS.has(path)) {
      const err = new Error('A visitor from another server has no account on this server.');
      err.code = 'NOT_AN_ACCOUNT';
      err.status = 403;
      throw err;
    }
    // GET /v1/shell answers an account; a visitor reads the one path left (the navigation) directly.
    const primed = s?.federated ? undefined : await primedAnswer(path, s?.jwt ? (s.owner || s.jwt) : null,
      () => api('/v1/shell', { retries: 0, timeoutMs: 15_000 }));
    if (primed) return primed;
  } else if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    dropPrimed();
  }
  const headers = new Headers(opts.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if ((method === 'POST' || method === 'PUT') && !headers.has('Idempotency-Key')) {
    headers.set('Idempotency-Key', requestKey());
  }

  // Attach auth token — refresh if expired
  const session = getSession();
  if (session?.jwt) {
    // If session has refresh() and token looks expired, refresh first
    if (typeof session.refresh === 'function') {
      try {
        const payload = parseJwtPayload(session.jwt);
        if (payload?.exp && Date.now() / 1000 > payload.exp - 60) {
          await session.refresh();
        }
      } catch (e) {
        // Another person is signed in now, or this one signed out: the request was theirs, so it ends here.
        if (e.code === 'ACCOUNT_CHANGED' || e.code === 'SIGNED_OUT') throw e;
        console.warn('JWT parse/refresh failed, proceeding:', e.message);
      }
    }
    headers.set('Authorization', 'Bearer ' + session.jwt);
  }
  const sentAs = personOf(session);

  // Per-call timeout override (ms) — default 30s; long-running calls (e.g. AI completion on a
  // slow model) pass a larger value. Don't raise the global default — failed normal calls would hang.
  const timeoutMs = opts.timeoutMs || 30_000;
  // A timeout, network error or 5xx does not prove a write failed. The server's replay cache is
  // process-local, so even a key cannot make automatic write retries safe across a restart.
  const readOnly = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const maxRetries = readOnly ? (opts.retries != null ? opts.retries : MAX_RETRIES) : 0;

  let refreshed = false;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let resp = await fetch(path, { ...opts, method, headers, signal: controller.signal });

      // On 401, try refreshing token once and retry, as the same person only
      if (resp.status === 401 && !refreshed && !(await isProofRefusal(resp))) {
        const live = getSession();
        if (live?.refresh && (!sentAs || personOf(live) === sentAs)) {
          refreshed = true;
          let renewed = false;
          try {
            await live.refresh();
            headers.set('Authorization', 'Bearer ' + live.jwt);
            renewed = true;
          } catch (e) { console.warn('Token refresh failed:', e.message); }
          if (renewed && !controller.signal.aborted) {
            resp = await fetch(path, { ...opts, method, headers, signal: controller.signal });
          }
        }
      }

      if ((resp.status === 429 || resp.status >= 500) && attempt < maxRetries && !(await isSettingRefusal(resp))) {
        await sleep(RETRY_BASE_MS * Math.pow(2, attempt));
        continue;
      }
      // Raw-text mode: a non-JSON success body (e.g. Prometheus text at /v1/metrics)
      // returns as a string; a JSON body falls through to envelope handling so error
      // responses still parse and throw with their code and message.
      if (opts.rawText) {
        const ct = resp.headers.get('content-type') || '';
        if (!ct.includes('json')) return await resp.text();
      }
      const json = await resp.json();
      if (json && json.ok === false && json.error) {
        const words = json.error.code === 'INSUFFICIENT_MORSELS' ? await insufficientMorselsWords()
          : OPERATOR_SERVICE_CODES[json.error.code] ? await operatorServiceWords(json.error.code)
            : await sharedRefusalWords(json.error.code, json.error.details);
        const err = new Error(words || json.error.message || json.error.code || 'Request failed');
        err.code = json.error.code;
        err.status = resp.status;
        err.response = json;
        throw err;
      }
      return json;
    } catch (err) {
      if (err.name === 'AbortError') {
        if (attempt === maxRetries) throw new Error('Request timed out after ' + Math.round(timeoutMs / 1000) + 's', { cause: err });
        continue;
      }
      // Don't retry client errors (4xx) — only retry network/server errors
      if (err.status && err.status >= 400 && err.status < 500) throw err;
      // A 503 that names a setting reaches here as the thrown envelope error: a retry cannot change it.
      if (err.status === 503 && SETTING_503_CODES.has(err.code)) throw err;
      if (attempt < maxRetries) {
        await sleep(RETRY_BASE_MS * Math.pow(2, attempt));
        continue;
      }
      if (!err.status && !err.code) err.code = 'NETWORK_ERROR';
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }
  throw new Error('Request failed');
}

/**
 * The page's own words for a 402 INSUFFICIENT_MORSELS: the use needs more morsels of pacing than the
 * balance holds. It points to the daily allowance, and, when the operator sells a pacing pack
 * (GET /v1/wallet `pacing_pack`), to buying one, with the pack's money price. A morsel is pacing,
 * never a price, so the words never call the amount a cost. '' when the words cannot be built (the
 * caller then keeps the server's English message). i18n.js and format.js are loaded on demand: they
 * sit above this module in the import graph (i18n → utils → format → display-prefs → api).
 */
async function insufficientMorselsWords() {
  try {
    const [{ t }, { money }, wallet] = await Promise.all([
      import('/js/i18n.js'), import('/js/format.js'),
      api('/v1/wallet').catch((err) => { swallowed('api.insufficientMorselsWords', err); return null; }),
    ]);
    const pack = wallet?.data?.pacing_pack;
    if (!pack || !pack.price) return t('pacing.insufficient');
    const price = money(pack.price.amount / 1e6, pack.price.currency);
    return `${t('pacing.insufficient')} ${t('pacing.insufficientPack', { n: pack.morsels, price })}`;
  } catch (err) {
    swallowed('api.insufficientMorselsWords', err);
    return '';
  }
}

/**
 * A refusal about an operator service's agent, in the reader's language: a control the operator's
 * setting keeps from the person (OPERATOR_SERVICE_REQUIRED: the operator requires the service;
 * OPERATOR_SERVICE_KEY: a service's agent keeps the key the service holds; OPERATOR_SERVICE_REFUSED: a
 * service's own request the server refused). The server's sentence is English; '' keeps it when the
 * words cannot be loaded.
 */
const OPERATOR_SERVICE_CODES = {
  OPERATOR_SERVICE_REQUIRED: 'profile.agents.operatorService.refusedRequired',
  OPERATOR_SERVICE_KEY: 'profile.agents.operatorService.refusedKey',
  OPERATOR_SERVICE_REFUSED: 'profile.agents.operatorService.refusedService',
};
async function operatorServiceWords(code) {
  try {
    const { t } = await import('/js/i18n.js');
    const key = OPERATOR_SERVICE_CODES[code];
    const s = t(key, { contact: 'support@operators' });
    return s && s !== key ? s : '';
  } catch (err) {
    swallowed('api.operatorServiceWords', err);
    return '';
  }
}

/**
 * The words every page shares for a refusal code (`refusal.<CODE>` in the locale): what happened and
 * what the person does next, in their language. The server's `error.message` is English written for
 * an AI; a code with words is said in the words, so every page that shows `err.message` says them
 * without a change of its own. '' keeps the server's sentence: a code with no words yet, and the
 * generic codes (NOT_FOUND, INVALID_INPUT, FORBIDDEN), whose sentence names the thing that failed.
 * The words may name the refusal's details ({limit}, {name}); words left with a `{name}` the
 * details did not fill are not said, and the server's sentence is.
 */
async function sharedRefusalWords(code, details) {
  if (!code) return '';
  try {
    const [{ t }, { refusalVars, refusalWordCode, quotaFullText }] = await Promise.all([import('/js/i18n.js'), import('/js/refusal-words.js')]);
    const full = quotaFullText(details);
    if (full) return full;
    const key = `refusal.${refusalWordCode(code, details)}`;
    const s = t(key, refusalVars(details));
    return s && s !== key && !/\{[a-zA-Z_]+\}/.test(s) ? s : '';
  } catch (err) {
    swallowed('api.sharedRefusalWords', err);
    return '';
  }
}

/** UUID v4 also works on an HTTP LAN node, where randomUUID is not exposed by the browser. */
function requestKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Parse JWT payload without verification (for expiry check only) */
function parseJwtPayload(jwt) {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return null;
    return JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
  // eslint-disable-next-line aimeat/no-silent-catch -- a browser API refusing here IS the answer
  } catch { return null; }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** GET shorthand. */
export function apiGet(path) {
  return api(path, { method: 'GET' });
}

/** GET shorthand for text/plain endpoints — resolves to the raw body string. */
export function apiGetText(path) {
  return api(path, { method: 'GET', rawText: true });
}

/** POST shorthand. */
export function apiPost(path, body) {
  return api(path, { method: 'POST', body: JSON.stringify(body) });
}

/** PUT shorthand. */
export function apiPut(path, body) {
  return api(path, { method: 'PUT', body: JSON.stringify(body) });
}

/** PATCH shorthand. */
export function apiPatch(path, body) {
  return api(path, { method: 'PATCH', body: JSON.stringify(body) });
}

/** DELETE shorthand. Forwards an optional request body (e.g. `{ target }`). */
export function apiDelete(path, body) {
  return api(path, body === undefined
    ? { method: 'DELETE' }
    : { method: 'DELETE', body: JSON.stringify(body) });
}
