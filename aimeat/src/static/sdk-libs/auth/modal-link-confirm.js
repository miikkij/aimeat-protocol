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
 *
 *   WHOSE ACCOUNT. Anybody can ask for a link to an account of their own and send its address to
 *   another person, whose press then signs them in to the sender's account. So the step names the
 *   account before the press, and says when this browser is signed in as somebody else.
 * @structure heldLoginLink() · linkConfirmViewHtml(i) · accountOfLink(token) ·
 *   wireLinkConfirmStep(ctx) → { open(link), keep(), resume(state), waiting() }
 * @usage import { heldLoginLink, linkConfirmViewHtml, wireLinkConfirmStep } from './modal-link-confirm.js';
 * @version-history
 *   v1.2.0 — 2026-12-25 — The step names the account the link signs in to, asked from the node, and says
 *     when this browser is signed in as somebody else. A link the node refuses gives the reason and the
 *     form for a new link at once, not a press that is refused (security review portion 55).
 *   v1.1.0 — 2026-12-13 — The page holds the checked link until it is posted, for 15 minutes at most
 *     (heldLoginLink), and the dialog opened by any other sign-in button returns to its press.
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { escHtml } from './theme.js';
import { NODE_URL } from './config.js';
import { signedInAsOther } from './modal-federated-return.js';

/** How long a checked link stays held on the page: the life of an emailed link. */
var HOLD_MS = 15 * 60 * 1000;
/** The node's codes that refuse the link itself, so its press would only be refused too. */
var REFUSED_LINK = ['INVALID_TOKEN', 'EXPIRED', 'ACCOUNT_DISABLED'];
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
    // Whose account it is, and who is signed in here now: filled in by the step, as text.
    + '<p class="aimeat-sub-desc" id="aimeat-lc-who" style="display:none"></p>'
    + '<p class="aimeat-sub-desc" id="aimeat-lc-current" style="display:none"></p>'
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
 * The full name of the account a checked link signs in to, as the node answers it. The node is asked,
 * and the address is not read for it: anybody can write the address of this page.
 * @param {string} token
 * @returns {Promise<string>}
 */
export function accountOfLink(token) {
  if (!asked || asked.token !== token) asked = { token: token, account: askAccount(token) };
  return asked.account;
}
/** The last question and its answer, so a dialog drawn again in another language does not ask twice. */
/** @type {{ token: string, account: Promise<string> } | null} */ var asked = null;

async function askAccount(/** @type {string} */ token) {
  try {
    var resp = await fetch(NODE_URL + '/v1/ghii/magic-link/open?token=' + encodeURIComponent(token), { headers: { Accept: 'application/json' } });
    var body = await resp.json();
    if (!body.ok) throw Object.assign(new Error(body.error?.code || 'the node refused the link'), { code: body.error?.code });
    return String(body.data.account);
  } catch (e) {
    asked = null; // the next opening asks again
    throw e;
  }
}

/**
 * @param {object} ctx
 * @param {Record<string, string>} ctx.i Modal strings.
 * @param {(view: string) => void} ctx.showView Shows one view of the modal.
 * @param {(token: string) => Promise<string>} [ctx.whose] The account a link signs in to (accountOfLink).
 * @param {() => string | null} [ctx.current] The full name of who is signed in in this browser, or null.
 * @param {(code: string) => void} [ctx.refused] Called with the node's code when it refused the link itself.
 * @returns {{ open: (link: { token: string, back?: string }) => void, keep: () => any, resume: (state: any) => void, waiting: () => boolean }}
 */
export function wireLinkConfirmStep(ctx) {
  var i = ctx.i;
  var whose = ctx.whose || accountOfLink;
  /** True while the node has not said whose the link is: the press waits for the name. */
  var asking = false;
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
    say('aimeat-lc-who', '');
    say('aimeat-lc-current', '');
    asking = true;
    goBtn.disabled = true;
    ctx.showView('link-confirm');
    whose(link.token).then(function (account) {
      answered(link, (i.linkConfirmAs || 'This link signs you in as {person}. If this is not your account, close this window.').split('{person}').join(account),
        signedInAsOther(i, ctx.current ? ctx.current() : null, account));
    }, function (e) {
      // The node refused the link itself: there is nothing to press, and the dialog says why.
      if (ctx.refused && e && REFUSED_LINK.indexOf(e.code) >= 0) {
        if (held !== link || document.getElementById('aimeat-lc-go') !== goBtn) return;
        held = null;
        pending = null;
        asking = false;
        ctx.refused(e.code);
        return;
      }
      console.warn('[aimeat-auth] The node did not say which account the sign-in link is for:', e && e.message);
      answered(link, i.linkConfirmUnknown || 'We could not check which account this link is for. Continue only if you asked for it yourself.', '');
    });
  }
  function say(/** @type {string} */ id, /** @type {string} */ text) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.style.display = text ? '' : 'none';
  }
  /** The node's answer for `link`, dropped when another link or a newer drawing is on screen by then. */
  function answered(/** @type {any} */ link, /** @type {string} */ who, /** @type {string} */ other) {
    if (held !== link || document.getElementById('aimeat-lc-go') !== goBtn) return;
    asking = false;
    say('aimeat-lc-who', who);
    say('aimeat-lc-current', other);
    goBtn.disabled = false;
    if (goBtn.focus) goBtn.focus();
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
    waiting: function () { return asking; },
  };
}
