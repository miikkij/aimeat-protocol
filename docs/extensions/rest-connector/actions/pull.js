/**
 * @file pull.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description rest-connector `pull` action. Reads the per-instance secret API key (decrypted by
 *   the host from `{ encrypted }` at rest into a plaintext string), optionally fetches a configured
 *   endpoint via ctx.fetch (which enforces the SSRF guard), and caches a summary into ext: memory
 *   under `latest`. Never logs or returns the raw secret — only its type/length/last-2-chars, so a
 *   caller can prove the secret was decrypted without exposing it.
 *
 *   The key is sent only to the origin (scheme, host and port) of the configured `baseUrl`. A `url`
 *   on another origin is fetched without it, and `keySent` in the answer says which it was.
 * @version-history
 *   v1.2.0 — 2026-12-25 — The key is sent only to the origin of `baseUrl`; the answer has `keySent`.
 *   v1.1.0 — 2026-12-25 — An address the node refuses to fetch is refused as URL_NOT_ALLOWED (403), not a 500.
 *   v1.0.0 — 2026-06-24 — Initial reference connector (Secretary P5 S-C: encrypted secret config)
 */

/**
 * The origin of an http(s) address, or null when it is not a plain one. The sandbox has no URL parser,
 * so an address with a user part, a backslash, a space or a control character has no origin here.
 */
function originOf(address) {
  const m = /^(https?):\/\/([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?(?:[\/?#][\x21-\x5b\x5d-\x7e]*)?$/i.exec(address);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  const port = m[3] ? String(Number(m[3])) : scheme === 'https' ? '443' : '80';
  return scheme + '://' + m[2].toLowerCase() + ':' + port;
}

export default async function (ctx, input) {
  // Bring-your-own-key per instance: apiKey/baseUrl come from the instance config (falls back to
  // extension-level config for a shared-key deployment). Secret fields arrive already decrypted.
  const cfg = (ctx.instance && ctx.instance.config) || ctx.config || {};
  const apiKey = typeof cfg.apiKey === 'string' ? cfg.apiKey : '';
  const baseUrl = typeof cfg.baseUrl === 'string' ? cfg.baseUrl : '';
  const target = (input && typeof input.url === 'string' && input.url) || baseUrl;

  const ownOrigin = originOf(baseUrl);
  const keySent = apiKey !== '' && ownOrigin !== null && originOf(target) === ownOrigin;

  let httpStatus = null;
  let preview = null;
  if (target) {
    // ctx.fetch validates the URL and every redirect hop — internal/link-local hosts are rejected,
    // and Authorization is dropped on a redirect to another origin.
    const headers = {};
    if (keySent) headers.Authorization = 'Bearer ' + apiKey;
    let resp;
    try {
      resp = await ctx.fetch(target, { method: 'GET', headers: headers });
    } catch (e) {
      // An address the node refuses is a refusal with a code; any other failure stays a fault.
      const why = String((e && e.message) || e);
      if (why.indexOf('Fetch blocked') !== -1) throw new Error('URL_NOT_ALLOWED: ' + why);
      throw e;
    }
    httpStatus = resp.status;
    preview = resp.text ? resp.text.slice(0, 500) : null;
  }

  const record = {
    syncedAt: new Date().toISOString(),
    apiKeyType: typeof apiKey,            // 'string' once decrypted; never the {encrypted} object
    apiKeyConfigured: apiKey.length > 0,
    apiKeyLen: apiKey.length,
    apiKeyTail: apiKey ? apiKey.slice(-2) : null,
    fetched: target || null,
    keySent: keySent,
    httpStatus: httpStatus,
    preview: preview,
  };
  await ctx.memory.set('latest', record);
  return record;
}
