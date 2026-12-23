/**
 * @file public/js/hooks.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reusable Preact hooks for the SPA. Provides useApiCall, which fetches
 *   an AIMEAT /v1/* endpoint and tracks loading/error/data state with a reload trigger.
 *
 * @structure
 *   - useApiCall(endpoint, options): fetches via api(), returns { data, error, loading, reload }
 *   - reload(): bumps an internal key to re-run the fetch (e.g. after a mutation)
 *
 *   A view whose loader sets its own state uses useLoadState and LoadFailed from /js/load-state.js
 *   for the same three outcomes (loading, failed, loaded).
 *
 * @version-history
 *   v1.1.1 — 2026-12-23 — The two failure texts are in the page's language.
 *   v1.1.0 — 2026-10-16 — A thrown refusal keeps the node's message in `error` (every ok:false landed
 *     as "Network error", because api() throws) (QA audit F6-05).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { useState, useEffect } from 'preact/hooks';
import { api } from '/js/api.js';
import { tOr } from '/js/i18n.js';

/**
 * Fetch data from an AIMEAT API endpoint with automatic loading/error state.
 *
 * @param {string} endpoint - The /v1/* path to fetch
 * @param {object} [options]
 * @param {Array}   [options.deps=[]]   - Extra useEffect dependencies (e.g. [agentId])
 * @param {boolean} [options.skip=false] - Skip the fetch (e.g. when auth not ready)
 * @param {string}  [options.method='GET'] - HTTP method
 * @param {object}  [options.body]      - Request body for POST/PUT
 * @returns {{ data: any, error: string|null, loading: boolean, reload: function }}
 *
 * @example
 * const { data, error, loading, reload } = useApiCall('/v1/memory/profile');
 * if (loading) return html`<div class="loading-spinner"></div>`;
 * if (error)   return html`<div class="alert alert-error">${error}</div>`;
 * return html`<div>${data.value}</div>`;
 */
export function useApiCall(endpoint, options = {}) {
  const { deps = [], skip = false, method = 'GET', body } = options;
  const [data, setData]       = useState(null);
  const [error, setError]     = useState(null);
  const [loading, setLoading] = useState(!skip);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (skip) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api(endpoint, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    }).then(r => {
      if (cancelled) return;
      if (r.ok) {
        setData(r.data ?? r);
        setError(null);
      } else {
        setError(r.error?.message ?? String(r.error ?? tOr('common.requestFailed', 'The request failed')));
        setData(null);
      }
    }).catch((err) => {
      // api() throws on ok:false, so this is where a refusal lands too: keep the node's own words.
      // `data` is left as it was, so a failed reload is not drawn as an empty result.
      if (!cancelled) setError(err?.message || tOr('common.networkErrorRetry', 'Network error. Try again.'));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  // Deps are intentionally dynamic: endpoint/method/reloadKey plus the caller-supplied `deps`
  // (spread — not statically verifiable). `body` and `skip` are read via closure but omitted on
  // purpose: `body` is typically a fresh object literal (adding it would refetch every render) and
  // callers signal body/skip changes through `deps`.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint, method, reloadKey, ...deps]);

  /** Call reload() to re-trigger the fetch (e.g. after a mutation). */
  function reload() { setReloadKey(k => k + 1); }

  return { data, error, loading, reload };
}
