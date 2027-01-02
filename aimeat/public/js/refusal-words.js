/**
 * @file public/js/refusal-words.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A refused call in the reader's language. The server's `error.message` is written in
 *   English for an AI; a page says the same refusal to a person by its `error.code`: the page's own
 *   words for that code (`<prefix><CODE>`), else the words every page shares (`refusal.<CODE>`),
 *   else the page's one sentence for the action that failed. The server's message is never shown,
 *   with two exceptions that are already in the person's language: a 402 INSUFFICIENT_MORSELS, whose
 *   message api.js writes from the locale, and a 400 VALIDATION_ERROR, whose per-field messages the
 *   server writes in the request's language (js/field-errors.js).
 * @structure refusalCode(err) · refusalWordCode(code, details) · isKeyHeld(err) · quotaFullText(details) ·
 *   quotaEntriesText(quota) · uploadRefusalText(resp, fallback) · refusalText(err, prefix, fallbackKey, vars) ·
 *   refusalVars(details) · refusalMessage(err, fallback) · runOutcomeWords(outcome)
 * @usage
 *   import { refusalText } from '/js/refusal-words.js';
 *   catch (e) { showToast(refusalText(e, 'contacts.refusal.', 'contacts.refusal.addFailed'), true); }
 * @version-history
 *   v1.4.1 — 2027-01-02 — uploadRefusalText reads the envelope's `error`, which an upload now answers with.
 *   v1.4.0 — 2026-12-27 — A read-only account's refusal says the operator's reason (details.operator_reason).
 *   v1.3.0 — 2026-12-26 — quotaFullText says a full archive too (quota.memory_archived_mb; Jouni, 2026-12-26).
 *   v1.2.0 — 2026-12-22 — A call refused over a saved AI key that is held (details.reason KEY_HELD) is said
 *     in refusal.KEY_HELD, not in the words of a missing key.
 *   v1.2.0 — 2026-12-22 — quotaFullText: a full memory, file store or app space in the reader's language with
 *     its figures, on every page (api.js says it too); uploadRefusalText, the same for a presigned upload;
 *     quotaEntriesText, the same for the entries of an import that did not fit.
 *   v1.1.0 — 2026-12-03 — refusalMessage: the one reading for a page with no words per code. About 30
 *     pages had an errText or fail helper of their own that read err.response.error.message first,
 *     which is the server's English sentence for an AI even where the code has words.
 *   v1.0.0 — 2026-11-27 — Initial: Contacts, Offers and Scheduler said the server's English sentence;
 *     runOutcomeWords is the one reading of a manual run's outcome for Scheduler and Offers.
 */
import { t } from '/js/i18n.js';
import { fmtBytes } from '/js/format.js';
import { fieldErrorsOf } from '/js/field-errors.js';
import { getSession } from '/js/services/auth.js';

/**
 * The refusal's code from what api.js threw (err.code), from an `ok: false` envelope a service
 * returned without throwing (err.error.code), or from the envelope api.js kept (err.response).
 * @param {any} err
 * @returns {string}
 */
export function refusalCode(err) {
  return String(err?.code || err?.error?.code || err?.response?.error?.code || '');
}

/**
 * The name a refusal has among the words: its code, or KEY_HELD when the refused call had a saved AI
 * key the node does not send because the address of its provider changed (error.details.reason). The
 * code is a missing key's then, and its words tell the person to add a key they have. A read-only
 * account's refusal has words of its own when the operator gave a reason (error.details.operator_reason).
 * @param {string} code
 * @param {any} details
 * @returns {string}
 */
export const refusalWordCode = (code, details) => {
  if (details?.reason === 'KEY_HELD') return 'KEY_HELD';
  return code === 'ACCOUNT_READ_ONLY' && details?.operator_reason ? 'ACCOUNT_READ_ONLY_REASON' : code;
};

/** The refusal's details, from an `ok: false` envelope or from what api.js threw. */
const detailsOf = (err) => err?.error?.details ?? err?.response?.error?.details;

/** Whether a call was refused because the saved AI key waits for the person to allow it. */
export const isKeyHeld = (err) => detailsOf(err)?.reason === 'KEY_HELD';

/** The words of `key`, or '' when the locale has none (t() answers the key itself then). */
function wordsOf(key, vars) {
  const w = t(key, vars);
  return w && w !== key ? w : '';
}

/** What is full, by the operator's setting that holds the limit (`refusal.quotaFull.<word>`). */
const FULL_OF = {
  'quota.memory_mb': 'memory', 'quota.memory_archived_mb': 'archive', 'quota.storage_mb': 'files',
  'quota.app_space_mb': 'app', 'quota.app_space_owner_mb': 'ownerApps', 'quota.app_space_organism_mb': 'organismApps',
};

/**
 * The sentence for a write refused because the memory, the files or an app's data are full: how full
 * it is, that nothing was saved and what to do. The operator reads where the limit is raised; anyone
 * else reads whom to ask, never the setting's name. '' when the refusal carries no such figures
 * (`error.details.quota`, services/quota/full-words.ts): the code also answers a value that is too
 * large or a full key count, and those keep their own sentence.
 * @param {any} details the refusal's `error.details`
 * @returns {string}
 */
export function quotaFullText(details) {
  const q = details?.quota;
  const what = FULL_OF[q?.setting];
  if (!what) return '';
  const full = wordsOf(`refusal.quotaFull.${what}`, {
    used: fmtBytes(q.used_bytes), quota: fmtBytes(q.quota_bytes), adding: fmtBytes(q.adding_bytes),
  });
  return full ? `${full} ${makeRoomText(q.setting)}`.trim() : '';
}

/** What to do about a full quota: an operator reads which setting raises it, anyone else whom to ask. */
function makeRoomText(setting) {
  const roles = getSession()?.roles;
  const operator = Array.isArray(roles) && roles.includes('operator');
  // Only archived content makes room in a full archive, so it says so in words of its own.
  if (setting === 'quota.memory_archived_mb') {
    return wordsOf(operator ? 'refusal.quotaFull.archiveDoOperator' : 'refusal.quotaFull.archiveDo', { setting });
  }
  return wordsOf(operator ? 'refusal.quotaFull.doOperator' : 'refusal.quotaFull.do', { setting });
}

/**
 * Why entries of a batch did not fit in the memory, said once for the batch: how many, how full it is,
 * their size and what to do. '' when the quota refused none.
 * @param {{ setting: string, used_bytes: number, quota_bytes: number, adding_bytes: number, entries: number } | undefined} quota
 *   `data.quota` of POST /v1/memory/import and /v1/memory/bulk
 * @returns {string}
 */
export function quotaEntriesText(quota) {
  if (!quota?.entries) return '';
  const why = wordsOf(quota.entries === 1 ? 'refusal.quotaFull.entriesOne' : 'refusal.quotaFull.entries', {
    n: quota.entries, used: fmtBytes(quota.used_bytes), quota: fmtBytes(quota.quota_bytes), adding: fmtBytes(quota.adding_bytes),
  });
  return why ? `${why} ${makeRoomText(quota.setting)}`.trim() : '';
}

/**
 * The sentence for a refused presigned upload (PUT /v1/upload/{token}): the full storage in the
 * reader's words, else the server's message, else the caller's own fallback.
 * @param {Response} resp the refused answer, its body not yet read
 * @param {string} fallback
 * @returns {Promise<string>}
 */
export async function uploadRefusalText(resp, fallback) {
  // A proxy in front of the node answers with a page of its own, which holds no sentence for the reader.
  const body = (resp.headers.get('content-type') || '').includes('json') ? await resp.json() : null;
  return quotaFullText(body?.error?.details) || body?.error?.message || fallback;
}

/**
 * The sentence a person reads for a refused call: what happened and what to do.
 * @param {any} err what api.js threw, or the `ok: false` envelope a service returned
 * @param {string|string[]} prefix the page's own words for a code, e.g. 'contacts.refusal.' (with
 *   the dot); a list is read in order, the action's own words before the page's
 * @param {string} fallbackKey the page's sentence for this action when the code has no words
 * @param {Record<string, string|number>} [vars] values the words name ({name}, {email})
 * @returns {string}
 */
export function refusalText(err, prefix, fallbackKey, vars) {
  const code = refusalCode(err);
  if (code === 'INSUFFICIENT_MORSELS' && err?.message) return String(err.message);
  if (code === 'VALIDATION_ERROR') {
    const first = Object.values(fieldErrorsOf(err))[0];
    if (first) return first;
  }
  const full = quotaFullText(detailsOf(err));
  if (full) return full;
  if (code) {
    const word = refusalWordCode(code, detailsOf(err));
    for (const p of [...(Array.isArray(prefix) ? prefix : [prefix]), 'refusal.']) {
      const own = wordsOf(p + word, vars);
      if (own) return own;
    }
  }
  return wordsOf(fallbackKey, vars) || t('refusal.generic');
}

/**
 * The refusal's details as the values its words may name: the top-level strings and numbers of
 * `error.details` (a list is joined with commas); anything else is left out.
 * @param {unknown} details
 * @returns {Record<string, string|number>}
 */
export function refusalVars(details) {
  /** @type {Record<string, string|number>} */
  const out = {};
  if (!details || typeof details !== 'object' || Array.isArray(details)) return out;
  for (const [k, v] of Object.entries(details)) {
    if (typeof v === 'string' || typeof v === 'number') out[k] = v;
    else if (Array.isArray(v) && v.every((i) => typeof i === 'string' || typeof i === 'number')) out[k] = v.join(', ');
  }
  return out;
}

/**
 * The sentence a person reads for a refused call on a page that has no words of its own per code:
 * the words every page shares for the code (`refusal.<CODE>`), else what api.js put in err.message
 * (already those words, or the server's sentence for a code with none), else the server's sentence
 * of an `ok: false` envelope a service returned without throwing, else the page's fallback. The
 * server's sentence names the thing that failed for the generic codes (NOT_FOUND, INVALID_INPUT),
 * so it stays shown where the code has no words.
 * @param {any} err what api.js threw, an `ok: false` envelope, or a plain string
 * @param {string} [fallback] the page's sentence for the action, already in the reader's language
 * @returns {string}
 */
export function refusalMessage(err, fallback) {
  const code = refusalCode(err);
  if (code === 'VALIDATION_ERROR') {
    const first = Object.values(fieldErrorsOf(err))[0];
    if (first) return first;
  }
  const details = detailsOf(err);
  const full = quotaFullText(details);
  if (full) return full;
  const filled = code ? wordsOf(`refusal.${refusalWordCode(code, details)}`, refusalVars(details)) : '';
  const shared = /\{[a-zA-Z_]+\}/.test(filled) ? '' : filled;
  if (shared && code !== 'INSUFFICIENT_MORSELS') return shared;
  if (typeof err === 'string') return err || fallback || t('refusal.generic');
  return String(err?.message || err?.error?.message || err?.response?.error?.message || '')
    || fallback || t('refusal.generic');
}

/**
 * What "Run now" did, as the toast says it: POST /v1/schedules/:id/trigger answers `outcome` (the
 * scheduler's JobOutcome code). A run that did not happen is said as one, never as a start; the
 * scheduler's own `reason` is English for an AI and is not shown (the run log has it).
 * @param {string|null|undefined} outcome
 * @returns {{ text: string, error: boolean }}
 */
export function runOutcomeWords(outcome) {
  if (outcome === 'created') return { text: t('profile.scheduler.runCreated'), error: false };
  if (outcome === 'busy') return { text: t('profile.scheduler.runBusy'), error: true };
  if (outcome === 'stopped') return { text: t('profile.scheduler.runStopped'), error: true };
  if (outcome === 'limited') return { text: t('profile.scheduler.runLimited'), error: true };
  if (outcome === 'error') return { text: t('scheduler.runFailedSeeLog'), error: true };
  return { text: t('profile.scheduler.triggered'), error: false };
}
