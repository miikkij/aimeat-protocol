/**
 * @file ai/call.js
 * @description Request helpers shared by every AIMEAT.ai call that sends a JSON body to /v1/ai/* and
 *   reads the node envelope: the typed error built from a failed envelope (code, message and the
 *   refusal's details), the provenance record carried from the envelope's meta, the spend guard every
 *   paid call runs through (the optional confirm dialog and the in-flight collapse of identical
 *   calls), and the Blob conversions for a file or a recording an app holds in memory.
 * @structure markCap · aiError · withProvenance · postJson · noteSpent · paid · isBlob · blobToBase64 · blobToDataUrl
 * @usage import { postJson, paid } from './call.js';
 *   return paid(opts, { key: ['ai-embed', opts.app_id, text], what: 'Make embeddings' },
 *     () => postJson('/v1/ai/embed', body, 'Embedding failed'));
 * @version-history
 *   v1.5.0 - 2026-12-25 - The budget of an answer is remembered for the account that made the call only
 *     (security review portion 55).
 *   v1.4.0 - 2026-11-21 - A /v1/ai/complete request that never came back (it threw, or the node
 *     answered a *TIMEOUT code) carries `jobHint` naming AIMEAT.ai.job, once in the console too.
 *   v1.3.0 - 2026-11-21 - markCap(): an answer the call's own max_tokens cut says so, with
 *     `truncated`, `capped_at` and a `warning` naming max_tokens (curated pitfall no-max-tokens).
 *   v1.2.0 - 2026-11-07 - noteSpent(): the budget is remembered and `aimeat-ai-used` fires, so the
 *     sign-in pill's bolt follows the app's AI calls.
 *   v1.1.0 - 2026-10-02 - aiError lifts the refusal's `fix` (the person's sentence), `settingsUrl` and
 *     `reason` onto the error, so an app shows the sentence and a link to where the fix is.
 *   v1.0.0 - 2026-09-28 - System 2 plan, V5. Initial: extracted from complete() so image, speak,
 *     transcribe, embed and stream raise the same typed errors and share the same spend guard.
 */
import { makeSession } from '../_core/session.js';
const { authFetch } = makeSession('aimeat-ai.js');
import { once, keyOf, confirmSpend, noteBudget, spender, cancelledError } from '../_core/spend.js';

/**
 * Mark an answer the app's own `max_tokens` cut. The cap is sent as given; what changes is that a
 * cut answer says so: `truncated: true` (also when only `finish_reason` is 'length'), `capped_at`
 * with the cap, and `warning`, a sentence naming max_tokens, which the console also shows. A cap
 * copied from an example (256, 500) cut answers meant to be whole, and the app showed half an
 * answer as the whole one. An answer that was not cut, or a call without max_tokens, is returned
 * as it is. Mutates and returns `result`.
 * @param {{ max_tokens?: unknown }} opts
 * @param {any} result
 * @returns {any}
 */
export function markCap(opts, result) {
  const cap = opts && opts.max_tokens;
  if (!result || typeof result !== 'object' || cap === undefined || cap === null) return result;
  if (!(result.truncated === true || result.finish_reason === 'length')) return result;
  result.truncated = true;
  result.capped_at = cap;
  result.warning = 'The answer stopped at max_tokens ' + String(cap) + ', the cap this call set, so it is not whole. '
    + 'Leave max_tokens out (say the length you want in the prompt), or raise it.';
  console.warn('[aimeat-ai] ' + result.warning);
  return result;
}

/**
 * The Error a failed envelope becomes. `.code` is the node's error code; `.details` carries what the
 * node added to a refusal (a model-policy refusal names the models it would allow, for example).
 *
 * When the AI is off for a reason the person can fix, the refusal says how, and these are lifted
 * onto the error: `.fix`, the sentence to show the person, in their language; `.settingsUrl`, the
 * address of their AI settings opened where the fix is (a link or a button beside the sentence);
 * `.reason`, the reason's name. `.message` stays the node's technical message.
 * @param {any} r  the parsed envelope, or null when there was none
 * @param {string} fallback  the message when the envelope carries none
 * @returns {Error & { code?: string, details?: any, fix?: string, settingsUrl?: string, reason?: string }}
 */
export function aiError(r, fallback) {
  const e = r && r.error;
  const err = /** @type {Error & { code?: string, details?: any, fix?: string, settingsUrl?: string, reason?: string }} */ (new Error((e && e.message) || fallback));
  err.code = (e && e.code) || 'UNKNOWN';
  if (e && e.details !== undefined && e.details !== null) {
    err.details = e.details;
    if (typeof e.details.fix === 'string') err.fix = e.details.fix;
    if (typeof e.details.settingsUrl === 'string') err.settingsUrl = e.details.settingsUrl;
    if (typeof e.details.reason === 'string') err.reason = e.details.reason;
  }
  return err;
}

/**
 * The envelope's data, with the provenance record from its meta as `provenance`. The record rides in
 * `meta`, never in `data`, so the data shape every published app reads stays as it is.
 * @param {any} r
 * @returns {any}
 */
export function withProvenance(r) {
  return r.meta && r.meta.provenance ? { ...r.data, provenance: r.meta.provenance } : r.data;
}

/** What a lost completion says: the call that outlives the tab and the network is a job. */
export const JOB_HINT = 'A generation that takes minutes belongs in a job: AIMEAT.ai.job.start({ prompt, result_key }) and '
  + 'AIMEAT.ai.job.waitFor(id). The node runs it with the owner\'s key and keeps the answer when the page or the network goes away; '
  + 'complete() holds one request open and is for answers that come back in seconds.';

/**
 * A completion whose request never came back (a network failure, a proxy or node timeout) carries
 * `jobHint`, and the console says it once per page. The error itself is unchanged, so a caller that
 * reads its message or code sees what it saw before.
 * @param {string} path
 * @param {any} e
 * @returns {any}
 */
let jobHintShown = false;
function withJobHint(path, e) {
  if (path !== '/v1/ai/complete' || !e || typeof e !== 'object') return e;
  if (Object.isExtensible(e)) e.jobHint = JOB_HINT;
  if (!jobHintShown) {
    jobHintShown = true;
    console.warn('[aimeat-ai] The completion request did not come back. ' + JOB_HINT);
  }
  return e;
}

/**
 * POST a JSON body through the signed-in session and return the envelope's data. Throws aiError on
 * a failed envelope. The budget block of a successful answer is remembered for the next confirm.
 * @param {string} path
 * @param {any} body
 * @param {string} fallback  the error message when the node gives none
 * @returns {Promise<any>}
 */
export async function postJson(path, body, fallback) {
  let r;
  const payer = spender();
  try {
    r = await authFetch(path, { method: 'POST', body: JSON.stringify(body) });
  } catch (e) {
    throw withJobHint(path, e);
  }
  if (!r || !r.ok) {
    const err = aiError(r, fallback);
    throw /TIMEOUT/.test(String(err.code)) ? withJobHint(path, err) : err;
  }
  if (r.data) noteSpent(r.data.budget, payer);
  return withProvenance(r);
}

/**
 * Remember the budget block an AI call returned (the spend guard's noteBudget) and tell the page that
 * AI power was spent: the `aimeat-ai-used` window event, on which the sign-in pill reads its bolt
 * again (auth/ai-state.js). An event the page hears, never a timer.
 * @param {any} budget
 * @param {any} [payer]  the session the call was made with
 */
export function noteSpent(budget, payer) {
  if (!budget) return;
  noteBudget(budget, payer);
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('aimeat-ai-used'));
}

/**
 * Run a paid call behind the spend guard.
 *   - `opts.confirm: true` (or an object for AIMEAT.spend.confirm) asks the person first; a cancel
 *     rejects with `.code === 'SPEND_CANCELLED'`. `how.estimate` fills the price line when the
 *     caller gave none.
 *   - Identical calls (same `how.key` parts) collapse while one is in flight; `opts.allowDuplicate`
 *     opts out and `opts.dedupeMs` also returns the result to a call made that long after it.
 * @template T
 * @param {any} opts  the caller's options
 * @param {{ key: any[], what: string, label?: string, remember?: string,
 *   estimate?: () => Promise<string|undefined> }} how
 * @param {() => Promise<T>} call
 * @returns {Promise<T>}
 */
export function paid(opts, how, call) {
  const run = async () => {
    if (opts.confirm) {
      const c = typeof opts.confirm === 'object' ? opts.confirm : {};
      let estimate = c.estimate;
      if (!estimate && how.estimate) {
        try { estimate = await how.estimate(); } catch { estimate = undefined; }
      }
      const okToSpend = await confirmSpend({
        what: c.what || how.what,
        detail: c.detail, estimate, remaining: c.remaining,
        okLabel: c.okLabel, cancelLabel: c.cancelLabel,
        remember: c.remember || how.remember || ('ai:' + (opts.app_id || 'app')),
      });
      if (!okToSpend) throw cancelledError(how.label || 'The AI request');
    }
    return call();
  };
  if (opts.allowDuplicate) return run();
  return once(keyOf(how.key), run, { ttlMs: opts.dedupeMs || 0 });
}

/**
 * True for a Blob or a File.
 * @param {any} v
 * @returns {v is Blob}
 */
export function isBlob(v) {
  return typeof Blob !== 'undefined' && v instanceof Blob;
}

/**
 * The bytes of a Blob as base64, converted in 8 kB slices so a large recording does not overflow the
 * argument list of String.fromCharCode.
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

/**
 * A Blob as a data: URL, the form /v1/ai/complete accepts for a file.
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export async function blobToDataUrl(blob) {
  return 'data:' + (blob.type || 'application/octet-stream') + ';base64,' + await blobToBase64(blob);
}
