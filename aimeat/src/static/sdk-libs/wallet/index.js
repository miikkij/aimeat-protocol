/**
 * @file wallet/index.js
 * @description The aimeat-wallet library (SDK-libs migration Phase 1). Exposes AIMEAT.wallet —
 *   morsel balance + transaction-history helpers that call /v1/wallet via the AIMEAT.auth session,
 *   plus a self-contained mountBadge() UI component. Componentized ESM source esbuild bundles to the
 *   IIFE served, unchanged, at /v1/libs/aimeat-wallet.js. Ported verbatim from lib-wallet.ts; the
 *   only structural change is the shared _core session/namespace glue in place of inline copies.
 * @structure imports authFetch (session) + attach (namespace); wallet.balance/transactions/history/
 *   request/mountBadge; attach('wallet', …).
 * @usage <script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-wallet.js"></script>
 *   const bal = await AIMEAT.wallet.balance();
 * @version-history
 *   v1.1.1 — 2026-12-25 — The badge reads the balance again, and its list of transactions closes, when
 *     another person signs in on the page (security review portion 56).
 *   v1.1.0 — 2026-12-19 — mountBadge reads the balance again when the live stream says the wallet
 *     changed, in place of a timer that asked every 30 seconds (opts.refreshInterval is ignored). It
 *     draws in the page's theme tokens, is a button a keyboard reaches, has no emoji, and escapes the
 *     transaction fields it writes as markup.
 *   v1.0.0 — 2026-07-19 — Migrated from src/routes/lib-wallet.ts (SDK-libs migration Phase 1).
 */
import { makeSession } from '../_core/session.js';
const { authFetch } = makeSession('aimeat-wallet.js');
import { attach } from '../_core/namespace.js';
import { accountNow, onPersonChange } from '../_core/account-change.js';
import { dateTime } from '../_core/format.js';
import { escapeHtml } from '../_core/escape.js';

// The page's own theme tokens (public/lib/aimeat-theme.css), with the old fixed colours as the
// last value for a page that has no theme.
const GROUND = 'var(--color-base-200, #1e293b)';
const TEXT = 'var(--color-base-content, #e2e8f0)';
const LINE = 'var(--color-base-300, #475569)';
const GAIN = 'var(--color-success, #4ade80)';
const LOSS = 'var(--color-error, #f87171)';

const wallet = {
  // Get current balance
  async balance() {
    const res = await authFetch('/v1/wallet');
    if (!res.ok) throw new Error(res.error?.message || 'Failed to get balance');
    return res.data;
  },

  // Get transaction history
  async transactions(opts) {
    const params = new URLSearchParams();
    if (opts?.type) params.set('type', opts.type);
    if (opts?.page) params.set('page', String(opts.page));
    if (opts?.per_page) params.set('per_page', String(opts.per_page));
    if (opts?.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    const res = await authFetch('/v1/wallet/transactions' + (qs ? '?' + qs : ''));
    if (!res.ok) throw new Error(res.error?.message || 'Failed to get transactions');
    return res.data;
  },

  // Legacy: get transaction history
  async history(opts) {
    const params = new URLSearchParams();
    if (opts?.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    const res = await authFetch('/v1/wallet/history' + (qs ? '?' + qs : ''));
    if (!res.ok) throw new Error(res.error?.message || 'Failed to get history');
    return res.data;
  },

  // Request morsels (e.g. daily allowance)
  async request(amount, reason) {
    const res = await authFetch('/v1/wallet/request', {
      method: 'POST',
      body: JSON.stringify({ amount, reason }),
    });
    if (!res.ok) throw new Error(res.error?.message || 'Failed to request morsels');
    return res.data;
  },

  // ── UI Component: Balance Badge ──
  /**
   * A pill that shows the balance and opens the last ten transactions on a press. It draws in the
   * page's own theme tokens and follows the balance through the node's live stream: it reads again
   * when the stream says the wallet changed, never on a timer. `opts.refreshInterval` was read
   * until 1.1.0 and is ignored now.
   * @param {string|Element} selector
   * @param {{ refreshInterval?: number }} [_opts]
   * @returns {{ refresh: () => Promise<void>, destroy: () => void }}
   */
  mountBadge(selector, _opts) {
    const el = typeof selector === 'string' ? document.querySelector(selector) : selector;
    if (!el) throw new Error('Badge element not found: ' + selector);

    const badge = document.createElement('button');
    badge.type = 'button';
    badge.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:4px 12px;background:' + GROUND + ';border:1px solid ' + LINE + ';border-radius:20px;color:' + TEXT + ';font:inherit;font-size:13px;cursor:pointer';
    const amount = document.createElement('span');
    amount.className = 'aimeat-balance';
    amount.textContent = '...';
    badge.appendChild(amount);
    el.appendChild(badge);

    async function refresh() {
      const who = accountNow();
      let said;
      try {
        const data = await wallet.balance();
        said = (data.available ?? data.balance ?? 0) + ' morsels';
      } catch { said = '--'; }
      // A balance that comes after another person signed in is not theirs.
      if (accountNow() === who) amount.textContent = said;
    }

    refresh();

    /** The open list of transactions. @type {HTMLElement|null} */
    let shown = null;
    const offPerson = onPersonChange(() => {
      if (shown) shown.remove();
      shown = null;
      amount.textContent = '...';
      refresh();
    });

    // The balance follows the live stream (_core has no stream of its own, so the badge uses
    // aimeat-live when the page loads it, and otherwise the event aimeat-live sends to the window
    // once any part of the page listens). A timer that asked every 30 seconds was here until 1.1.0.
    const onLive = (e) => { const d = e && e.detail && e.detail.domains; if (!d || (d.has && d.has('wallet'))) refresh(); };
    const live = window.AIMEAT && window.AIMEAT.live;
    const off = live && typeof live.subscribe === 'function' ? live.subscribe(['wallet'], refresh) : null;
    if (!off) window.addEventListener('aimeat-live-update', onLive);

    // A press shows the last transactions, and reads the balance again.
    badge.addEventListener('click', async () => {
      refresh();
      const who = accountNow();
      try {
        const txData = await wallet.transactions({ limit: 10 });
        if (accountNow() !== who) return;
        const txList = (txData.transactions || []).map(tx =>
          '<div style="padding:4px 0;border-bottom:1px solid ' + LINE + ';font-size:12px">'
          + '<span style="color:' + (tx.amount >= 0 ? GAIN : LOSS) + '">'
          + (tx.amount >= 0 ? '+' : '') + escapeHtml(tx.amount) + '</span> '
          + escapeHtml(tx.type || '') + ' '
          + '<span style="opacity:.7">' + escapeHtml(dateTime(tx.timestamp)) + '</span>'
          + '</div>',
        ).join('');

        const popup = document.createElement('div');
        popup.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:99999';
        popup.innerHTML = '<div role="dialog" aria-label="Wallet transactions" style="background:' + GROUND + ';border:1px solid ' + LINE + ';border-radius:12px;padding:16px;max-width:320px;width:90%;color:' + TEXT + ';font:inherit;max-height:60vh;overflow-y:auto">'
          + '<h4 style="margin:0 0 12px">Wallet transactions</h4>'
          + (txList || '<p style="opacity:.7;font-size:13px">No transactions yet.</p>')
          + '<button type="button" style="margin-top:12px;padding:6px 16px;background:transparent;color:inherit;border:1px solid ' + LINE + ';border-radius:8px;cursor:pointer;font:inherit;font-size:13px">Close</button>'
          + '</div>';
        popup.querySelector('button').addEventListener('click', () => popup.remove());
        popup.addEventListener('click', (e) => { if (e.target === popup) popup.remove(); });
        document.body.appendChild(popup);
        shown = popup;
      } catch (e) { console.error('AIMEAT wallet:', e); }
    });

    return {
      refresh,
      destroy: () => {
        if (typeof off === 'function') off();
        offPerson();
        window.removeEventListener('aimeat-live-update', onLive);
        badge.remove();
      },
    };
  },
};

// ── Expose globally ──
attach('wallet', wallet);
