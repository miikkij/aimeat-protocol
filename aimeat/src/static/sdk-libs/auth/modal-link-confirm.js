/**
 * @file auth/modal-link-confirm.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The press that spends an emailed sign-in link. GET /v1/ghii/magic-link/open checks
 *   the link without spending it and sends the browser to the front page with the token in the
 *   address fragment (auth-error.js readLoginLinkFragment). This step shows one button; it posts
 *   the token as a form to POST /v1/ghii/magic-link/open, which spends the link, sets the session
 *   cookie and redirects, exactly as the emailed link did before 2026-12-01.
 *
 *   WHY A PRESS. A mail scanner fetches every link in a message before the person opens it, and a
 *   fetch that signed in gave the scanner the session and left the person a spent link. A scanner
 *   does not post a form.
 *
 *   A plain form post, not a request from script: the answer is a redirect with cookies, and the
 *   browser follows it the way it followed the emailed link (the second-factor ticket, the two-step
 *   enrolment and a code key's first sign-in screen all arrive as that redirect).
 * @structure heldLoginLink() · linkConfirmViewHtml(i) · wireLinkConfirmStep(ctx) → { open(link), keep(), resume(state) }
 * @usage import { heldLoginLink, linkConfirmViewHtml, wireLinkConfirmStep } from './modal-link-confirm.js';
 * @version-history
 *   v1.1.0 — 2026-12-13 — The page holds the checked link until it is posted, for 15 minutes at most
 *     (heldLoginLink), and the dialog opened by any other sign-in button returns to its press.
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { escHtml } from './theme.js';
import { NODE_URL } from './config.js';

/** How long a checked link stays held on the page: the life of an emailed link. */
var HOLD_MS = 15 * 60 * 1000;
/** @type {{ link: { token: string, back?: string }, at: number } | null} */ var pending = null;

/**
 * The checked link this page holds and has not posted yet, or null. The dialog reads it whenever it
 * opens without a step of its own, so any sign-in button on the page continues the link's sign-in.
 * Before 2026-12-13 the link was gone once its dialog closed: the sign-in page's own button behind
 * it opened the email form again, and the person sent themselves a second link.
 * @returns {{ token: string, back?: string } | null}
 */
export function heldLoginLink() {
  if (pending && Date.now() - pending.at > HOLD_MS) pending = null;
  return pending ? pending.link : null;
}

/** The hidden view. The token and the return address are set as values, never written into markup. */
export function linkConfirmViewHtml(i) {
  return '<div id="aimeat-link-confirm-view" class="aimeat-body" style="display:none">'
    + '<h3 class="aimeat-sub-title">' + escHtml(i.linkConfirmTitle || 'Sign in with your link') + '</h3>'
    + '<p class="aimeat-sub-desc">' + escHtml(i.linkConfirmDesc || 'Press the button to sign in on this device. The link works once.') + '</p>'
    // Not .aimeat-form: the dialog stops the submit of those (modal.js). This one is meant to navigate.
    + '<form id="aimeat-lc-form" class="aimeat-lc-form" method="POST" action="' + escHtml(NODE_URL + '/v1/ghii/magic-link/open') + '">'
    + '<input type="hidden" name="token" id="aimeat-lc-token">'
    + '<input type="hidden" name="redirect" id="aimeat-lc-redirect">'
    + '<div class="aimeat-actions">'
    + '<button type="submit" id="aimeat-lc-go" class="aimeat-go">' + escHtml(i.linkConfirmGo || 'Sign in') + '</button>'
    + '</div></form>'
    + '</div>';
}

/**
 * @param {object} ctx
 * @param {Record<string, string>} ctx.i Modal strings.
 * @param {(view: string) => void} ctx.showView Shows one view of the modal.
 * @returns {{ open: (link: { token: string, back?: string }) => void, keep: () => any, resume: (state: any) => void }}
 */
export function wireLinkConfirmStep(ctx) {
  var i = ctx.i;
  var form = document.getElementById('aimeat-lc-form');
  var tokenEl = /** @type {any} */ (document.getElementById('aimeat-lc-token'));
  var backEl = /** @type {any} */ (document.getElementById('aimeat-lc-redirect'));
  var goBtn = /** @type {any} */ (document.getElementById('aimeat-lc-go'));
  /** @type {{ token: string, back?: string } | null} */ var held = null;

  function open(link) {
    if (!link || !link.token) return;
    held = link;
    if (!pending || pending.link.token !== link.token) pending = { link: link, at: Date.now() };
    tokenEl.value = link.token;
    backEl.value = link.back || '';
    ctx.showView('link-confirm');
    setTimeout(function () { if (goBtn && goBtn.focus) goBtn.focus(); }, 30);
  }
  if (form) {
    form.addEventListener('submit', function () {
      // The browser posts and navigates; the button only says it is on its way, and a second press
      // cannot post a spent link.
      pending = null;
      goBtn.textContent = i.working || 'Working...';
      goBtn.disabled = true;
    });
  }
  return {
    open: open,
    /** The link this step holds, for the language switch (modal-view-keep.js). */
    keep: function () { return held; },
    resume: function (state) { open(state); },
  };
}
