/**
 * @file auth/modal-login-link.js
 * @description "Email me a sign-in link" in the sign-in modal: the link under the password field,
 *   the step that asks for the address, and what happens when it is sent.
 *
 *   The node mails a link that works once, for 15 minutes (POST /v1/ghii/magic-link). Opening it
 *   lands on GET /v1/ghii/magic-link/open, which opens the session and redirects to the place the
 *   link was asked from, so the person needs no password at all. Accounts an install set creates
 *   have no password until they set one; this is how they sign in again after their welcome link is
 *   used.
 *
 *   THE PLACE IS THIS PAGE, unless the opener names another (showLoginModal's `opts.redirect`, which
 *   the consent popup uses to name the app, because its own page does not outlive the popup). On
 *   the node it is the path; on an app origin it is the whole address, and the node accepts that
 *   only for one of its own published app origins. The node checks it again when the link is
 *   opened, and anything it does not accept lands on the front page.
 *
 *   THE ANSWER NEVER SAYS WHETHER THE ACCOUNT EXISTS. The node answers 200 for any address, and the
 *   step shows the same sentence whatever it answered, including a network failure: telling a
 *   stranger that an address has no account here is the enumeration the endpoint refuses to do.
 *
 *   IT IS NOT RENDERED WHERE IT CANNOT WORK. On a node that sends no mail (EMAIL_LOGIN false) there
 *   is no link, because the request would answer 200 and nothing would ever arrive.
 *
 * @structure loginLinkAskHtml(i) · loginLinkViewHtml(i, field, linkFirst, lang) · RESEND_WAIT_MS ·
 *   sendFailureText(i, failure) · hereAddress() · wireLoginLinkStep(ctx) → { open, keep, resume }
 * @usage import { loginLinkAskHtml, loginLinkViewHtml, wireLoginLinkStep } from './modal-login-link.js';
 * @version-history
 *   2026-12-27 -- The step's field takes the focus through focusSoon (modal-focus.js), never from another field.
 *   v1.11.0 — 2026-12-01 — After a send the button waits RESEND_WAIT_MS and counts down ("Send again
 *     in 42 s"), then reads "Send again"; before, it came back at once with nothing changed and could
 *     be pressed ten times. A 429 and a request that got no answer say that nothing was sent
 *     (sendFailureText) instead of "sent". The sent line sits right under the button, above the
 *     notes. A refused link's reason has a line of its own on this step (#aimeat-ll-refused,
 *     auth-error.js): opened first, the dialog hid the password form and the reason with it. The
 *     button gets back its own drawn label, not loginLinkSend.
 *   v1.10.0 — 2026-11-30 — Opened first, the way to the password is a button beside Send ("Sign in
 *     with a password", modal.loginLinkUsePassword), not a link under the notes (Jouni's decision of
 *     2026-11-30 replaces v1.5.0's placement): on aimeat.io a person with a password went through
 *     Create account and back to reach the field. The "if you set a password" line is gone with it.
 *   v1.9.0 — 2026-11-11 — loginLinkViewHtml takes the dialog's language: opened first under the
 *     operator's own headline (signInText), the step does not repeat a title of its own.
 *   v1.8.0 — 2026-11-10 — Only an email address is sent. An AIMEAT address (`name@node-id`), which a
 *     password manager fills in, is refused under the field with a sentence that says what to write,
 *     and it no longer comes along from the sign-in field.
 *   v1.7.0 -- 2026-11-08 -- keep() and resume(): the language switch draws the step again with the typed
 *     address and, once the link was sent, the sent line (modal-view-keep.js; secaudit2026nov08b round 15b).
 *   v1.6.0 — 2026-11-01 — Opened first, the link to the password reads "Muut kirjautumistavat"
 *     (modal.loginLinkOtherWays), and the address field's example is in the page's language
 *     (modal.emailPlaceholder: "sinä@esimerkki.fi"; Jouni's review of v33, K24).
 *   v1.5.0 — 2026-11-01 — Opened first, the way to the password is a link under the notes that says
 *     when it applies (modal.loginLinkPasswordWhy: "if you set a password yourself"), not a second
 *     button beside Send (Jouni's review, K24 with K62: explain it or hide it).
 *   v1.4.0 — 2026-10-31 — Opened first, the step also says that the demo, the store and the buyer's
 *     own AIMEAT are three places with three sign-ins (modal.loginLinkPlacesFirst), which is why
 *     this one asks again (Jouni's K62: no signed handover from the store; people are told instead).
 *   v1.3.0 — 2026-10-31 — Opened first, the step uses the buyer's words when the page has them
 *     (modal.loginLinkTitleFirst, …DescFirst, emailLabelFirst, …SendFirst and the note under the
 *     button, …NoteFirst): "Kirjaudu omaan AIMEATiisi" (Jouni's review of v31, K24 with K25).
 *   v1.2.0 — 2026-10-31 — The request carries the dialog's language (`lang`), so the mail is in it;
 *     wireLoginLinkStep returns `open`, and opened first the way back reads "Use a password instead" (v27 P1).
 *   v1.1.0 — 2026-09-29 — The request carries `redirect`, so the link returns to this page or to
 *     the place the opener names.
 *   v1.0.0 — 2026-09-29 — Initial (install packages: users created at install sign in by link).
 */
import { escHtml } from './theme.js';
import { EMAIL_LOGIN, APEX_URL, NODE_URL, signInText } from './config.js';
import { inIsolatedFrame } from './app-frame.js';
import { currentModalLang } from './i18n.js';
import { EMAIL_RE } from './modal-constants.js';
import { focusSoon } from './modal-focus.js';

/** The link in the sign-in form's link row, or nothing on a node that sends no mail. */
export function loginLinkAskHtml(i) {
  if (!EMAIL_LOGIN) return '';
  return '<a href="#" id="aimeat-login-link" class="aimeat-link">' + escHtml(i.loginLinkAsk || 'Email me a sign-in link') + '</a>';
}

/**
 * The hidden step that asks for the address.
 * @param {Record<string, string>} i Modal strings.
 * @param {(label: string, input: string, hint?: string, opt?: string) => string} field The modal's field wrapper.
 */
export function loginLinkViewHtml(i, field, linkFirst, lang) {
  if (!EMAIL_LOGIN) return '';
  // Opened first, the way back is the password form, a button beside Send that says so.
  var back = linkFirst ? (i.loginLinkUsePassword || 'Sign in with a password') : (i.backToLogin || 'Back to Login');
  // Opened first (a node the store sold), it speaks to the buyer: their own AIMEAT, the address
  // they bought with, how long the link lasts and that no password is needed (v31 K24).
  var first = function (key, plain, fallback) { return (linkFirst && i[key]) || i[plain] || fallback; };
  // With the buyer's words, or the operator's own headline for this language (signInText), the
  // dialog's own heading already says them (modal.js), so the step does not repeat its title and line.
  var said = linkFirst && (signInText('title', lang) || i.loginLinkTitleFirst);
  return '<div id="aimeat-login-link-view" class="aimeat-body" style="display:none">'
    + (said ? '' : '<h3 class="aimeat-sub-title">' + escHtml(first('loginLinkTitleFirst', 'loginLinkTitle', 'Sign in with an emailed link')) + '</h3>'
      + '<p class="aimeat-sub-desc">' + escHtml(first('loginLinkDescFirst', 'loginLinkDesc', 'Enter the email address of your account. We send a link that signs you in. It works once, for 15 minutes.')) + '</p>')
    // Why the last link did not sign the person in (?auth_error=, auth-error.js showAuthErrorIn),
    // above the field where a new one is asked for. A dialog that opens on this step hides the
    // password form, and with it the form's own error line.
    + '<p id="aimeat-ll-refused" class="aimeat-err"></p>'
    + field(first('emailLabelFirst', 'emailLabel', 'Email'), '<input id="aimeat-ll-email" class="aimeat-inp" type="email" autocomplete="email" placeholder="' + escHtml(i.emailPlaceholder || 'you@example.com') + '">')
    // A refusal of what was typed, under the field it is about.
    + '<p id="aimeat-ll-err" class="aimeat-err"></p>'
    + '<div class="aimeat-actions">'
    + '<button id="aimeat-ll-send" class="aimeat-go">' + escHtml(first('loginLinkSendFirst', 'loginLinkSend', 'Send the link')) + '</button>'
    // The way to the password is a button beside Send, opened first too: a person with a password
    // found it only by going through Create account and back (Jouni 2026-11-30, over the link at the
    // end that K24 with K62 had placed there on 2026-11-01).
    + '<button id="aimeat-ll-back" class="aimeat-cancel">' + escHtml(back) + '</button>'
    + '</div>'
    // What the press did, right under the button that was pressed, before the notes.
    + '<p id="aimeat-ll-msg" class="aimeat-msg"></p>'
    + (linkFirst && i.loginLinkNoteFirst ? '<p class="aimeat-sub-desc">' + escHtml(i.loginLinkNoteFirst) + '</p>' : '')
    // Why this place asks again although the store already knows the buyer (K62).
    + (linkFirst && i.loginLinkPlacesFirst ? '<p class="aimeat-sub-desc">' + escHtml(i.loginLinkPlacesFirst) + '</p>' : '')
    + '</div>';
}

/** How long the Send button waits after a link went out, before it sends another. */
export var RESEND_WAIT_MS = 60 * 1000;

/**
 * The sentence for a send that did not go out, or null when the node answered and the step says
 * "sent". Only two cases are told apart, because neither depends on the account: the node's rate
 * limit (429, counted per connection: 5 in 10 minutes) and a request that got no answer from the
 * node at all. Any other answer gets the "sent" sentence, so the step never says whether the
 * address has an account.
 * @param {Record<string, string>} i Modal strings.
 * @param {any} failure What the request threw; null when it answered 200.
 * @returns {string | null}
 */
export function sendFailureText(i, failure) {
  if (!failure) return null;
  if (failure.status === 429) return i.loginLinkTooMany || 'Too many sign-in links were asked for from this connection. Wait a few minutes and try again.';
  if (typeof failure.status !== 'number') return i.loginLinkNotReached || 'The request did not go through. Check your connection and try again.';
  return null;
}

/**
 * Where this page is, as the link should return to it: the path on the node itself, the whole
 * address on any other origin (an app's own), and nothing in the isolated frame, whose address is
 * not a page a person can be sent to.
 * @returns {string}
 */
export function hereAddress() {
  if (inIsolatedFrame()) return '';
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return '';
  var node = '';
  try { node = new URL(APEX_URL || NODE_URL).origin; } catch { /* no node address known: this page is the node */ }
  if (!node || location.origin === node) return location.pathname + location.search + location.hash;
  return location.href;
}

/**
 * Wire the link and the step. Called once per modal render, alongside the other views' wiring.
 *
 * @param {object} ctx
 * @param {Record<string, string>} ctx.i Modal strings.
 * @param {(path: string, opts: any) => Promise<any>} ctx.api The modal's request helper.
 * @param {(view: string) => void} ctx.showView Shows one view of the modal.
 * @param {string} [ctx.redirect] The place the link returns to; this page when absent.
 * @param {{ linkFirstOpened?: boolean } | null} [ctx.openFirst] The dialog's options, when it opens on this step.
 * @param {() => void} [ctx.onSent] Called when the node answered a send.
 * @returns {{ open: () => void, keep?: () => any, resume?: (state: any) => void }}
 */
export function wireLoginLinkStep(ctx) {
  var i = ctx.i;
  var ask = document.getElementById('aimeat-login-link');
  if (!ask) return { open: function () { /* no mail on this node: nothing to open */ } };
  var emailEl = /** @type {any} */ (document.getElementById('aimeat-ll-email'));
  var sendBtn = /** @type {any} */ (document.getElementById('aimeat-ll-send'));
  var msgEl = document.getElementById('aimeat-ll-msg');
  var errEl = /** @type {HTMLElement} */ (document.getElementById('aimeat-ll-err'));
  var refusedEl = /** @type {HTMLElement} */ (document.getElementById('aimeat-ll-refused'));
  // The button's own words as drawn: the store-bought wording when the step opened first.
  var label = sendBtn.textContent;

  function open() {
    // An email address already typed into the sign-in field comes along. Only an email: an AIMEAT
    // address (`name@node-id`) carries an @ too, and a password manager fills one in.
    var typed = /** @type {any} */ (document.getElementById('aimeat-username'));
    if (typed && EMAIL_RE.test(typed.value.trim()) && !emailEl.value) emailEl.value = typed.value.trim();
    msgEl.style.display = 'none';
    errEl.style.display = 'none';
    ctx.showView('login-link');
    focusSoon(emailEl, 30);
  }
  ask.addEventListener('click', function (e) {
    e.preventDefault();
    open();
  });
  document.getElementById('aimeat-ll-back').addEventListener('click', function (e) { e.preventDefault(); ctx.showView('login'); });

  async function send() {
    var email = emailEl.value.trim();
    if (!email) { emailEl.focus(); return; }
    // The browser's type="email" takes `name@node-id` (no dot needed), and the node answers "sent"
    // to any address so as not to say which accounts exist. Without this check a person whose
    // password manager filled in their AIMEAT address waits for a mail that never comes.
    errEl.style.display = 'none';
    if (!EMAIL_RE.test(email)) {
      errEl.textContent = String(i.errLinkNotEmail || 'That is not an email address. Write your whole email address, for example {example}.')
        .replace('{example}', i.emailPlaceholder || 'you@example.com');
      errEl.style.display = 'block';
      msgEl.style.display = 'none';
      emailEl.focus();
      return;
    }
    sendBtn.textContent = i.working || 'Working...';
    sendBtn.disabled = true;
    msgEl.style.display = 'none';
    /** @type {Record<string, string>} */
    var body = { email: email, lang: currentModalLang() };
    var back = (typeof ctx.redirect === 'string' && ctx.redirect) ? ctx.redirect : hereAddress();
    if (back) body.redirect = back;
    /** @type {any} */ var failure = null;
    try {
      await ctx.api('/v1/ghii/magic-link', { method: 'POST', body: JSON.stringify(body) });
    } catch (e) { failure = e; }
    var notSent = sendFailureText(i, failure);
    if (notSent) {
      // Nothing was sent, and saying so tells nothing about the account: the rate limit counts
      // this connection, and a request that never reached the node never asked about anyone.
      errEl.textContent = notSent;
      errEl.style.display = 'block';
      sendBtn.textContent = label;
      sendBtn.disabled = false;
      return;
    }
    // Any answer from the node gets the same sentence: the answer must not say whether the account exists.
    refusedEl.style.display = 'none';
    if (typeof ctx.onSent === 'function') ctx.onSent();
    msgEl.textContent = i.loginLinkSent || 'If an account here has this verified address, we sent a sign-in link to it. Check your inbox.';
    msgEl.style.display = 'block';
    waitBeforeNext(Date.now() + RESEND_WAIT_MS);
  }

  // Each press sent a mail, and the button came back at once with nothing changed on screen, so a
  // person who saw no mail yet pressed it again and again (2026-12-01: ten presses, and the sixth
  // on had answered 429 while the step still said "sent"). The button now waits, and counts down.
  /** @type {any} */ var waitTimer = null;
  var waitUntil = 0;
  function waitBeforeNext(until) {
    waitUntil = until;
    clearInterval(waitTimer);
    waitTimer = null;
    /** @returns {boolean} true while the wait goes on */
    function tick() {
      var left = Math.ceil((waitUntil - Date.now()) / 1000);
      // A redraw (the language switch) replaced the button: the new drawing's resume() counts on.
      if (left <= 0 || !document.body.contains(sendBtn)) {
        clearInterval(waitTimer);
        waitTimer = null;
        sendBtn.disabled = false;
        sendBtn.textContent = i.loginLinkSendAgain || 'Send again';
        return false;
      }
      sendBtn.disabled = true;
      sendBtn.textContent = String(i.loginLinkSendAgainIn || 'Send again in {s} s').replace('{s}', String(left));
      return true;
    }
    if (tick()) waitTimer = setInterval(tick, 1000);
  }
  sendBtn.addEventListener('click', send);
  emailEl.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!sendBtn.disabled) send();
  });

  // A caller whose people mostly have no password (the store's buyers, v27 P1) opens the dialog on
  // this step, with the password one press away. Once per dialog: the flag lives on the dialog's
  // own options, so a redraw of the same dialog does not pull the person back here.
  var first = ctx.openFirst;
  if (first && !first.linkFirstOpened) { first.linkFirstOpened = true; open(); }
  return {
    open: open,
    /** The typed address and whether the link was sent, for the language switch (modal-view-keep.js). */
    keep: function () { return { email: emailEl.value, sent: msgEl.style.display === 'block', waitUntil: waitUntil }; },
    /** Draw the step again with what keep() returned, the sent line in this drawing's words. Sends nothing. */
    resume: function (state) {
      open();
      emailEl.value = state.email || '';
      if (!state.sent) return;
      msgEl.textContent = i.loginLinkSent || 'If an account here has this verified address, we sent a sign-in link to it. Check your inbox.';
      msgEl.style.display = 'block';
      // The wait goes on where it was; a wait already over leaves the button at "Send again".
      waitBeforeNext(state.waitUntil || 0);
    },
  };
}
