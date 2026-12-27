/**
 * @file src/static/sdk-libs/auth/modal-code-key.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The code key step of the sign-in dialog: the holder of a code key types the key, and
 *   nothing else, in the node's own window (decision-a-code-key-signs-in-in-the-node-s-own-window,
 *   2026-12-21). An app asks for it with AIMEAT.auth.signIn({ key: true }); the node's grant page then
 *   opens the dialog on this step, so the app never handles the key.
 *
 *   The key goes to POST /v1/ghii/login as `key` (auth.loginWithKey, key-sign-in.js), which signs in the
 *   account the key made with the key as its password. The first sign-in answers the account's new
 *   sign-in details, which the dialog shows next, as after a password (modal-key-credentials.js). A key
 *   that names no account is said as one sentence that names no account either, and says that a code
 *   whose mail also gives a username signs in with the username: only a code of 20 characters or more
 *   signs in alone (services/owner/code-key-lookup.ts).
 * @structure codeKeyViewHtml(i, field) · wireCodeKeyStep(ctx) → { open(), keep(), resume(state) }
 * @usage import { codeKeyViewHtml, wireCodeKeyStep } from './modal-code-key.js';
 * @version-history
 *   2026-12-27 -- The step's field takes the focus through focusSoon (modal-focus.js), never from another field.
 *   v1.1.0 — 2026-12-21 — EMAIL_NOT_VERIFIED for the right key opens the address step with the username
 *     the node answers and the key as password; before, a node that requires a confirmed address showed
 *     its raw English message and the keyholder could not go on.
 *   v1.0.0 — 2026-12-21 — Initial (wish-sdk-in-app-password-form-moves-to-the-signin-popup).
 */
import { escHtml } from './theme.js';
import { focusSoon } from './modal-focus.js';

/**
 * The step's markup, hidden until open().
 * @param {Record<string, string>} i Modal strings.
 * @param {(label: string, input: string, hint?: string) => string} field The dialog's field helper.
 */
export function codeKeyViewHtml(i, field) {
  return '<div id="aimeat-code-key-view" class="aimeat-body" style="display:none">'
    + '<h3 class="aimeat-sub-title">' + escHtml(i.codeKeyTitle || 'Sign in with your invitation code') + '</h3>'
    + '<p class="aimeat-sub-desc">' + escHtml(i.codeKeyDesc || 'Type the invitation code you received. It opens the account that was made for you. The first time, you then get your own username and password to keep.') + '</p>'
    + field(i.codeKeyLabel || 'Invitation code',
      '<input id="aimeat-code-key" class="aimeat-inp" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="256">')
    + '<div class="aimeat-actions">'
    + '<button id="aimeat-code-key-go" class="aimeat-go">' + escHtml(i.codeKeyGo || 'Sign in') + '</button>'
    + '<button id="aimeat-code-key-other" class="aimeat-cancel">' + escHtml(i.codeKeyOther || 'Sign in with a username') + '</button>'
    + '</div>'
    + '<p id="aimeat-code-key-err" class="aimeat-err"></p>'
    + '</div>';
}

/**
 * Wire the step. Called once per dialog render, beside the other steps' wiring.
 * @param {object} ctx
 * @param {Record<string, string>} ctx.i Modal strings.
 * @param {(view: string) => void} ctx.showView The dialog's view switcher.
 * @param {(key: string) => Promise<unknown>} ctx.signInWithKey auth.loginWithKey.
 * @param {() => void} ctx.onSuccess Where a finished sign-in goes (the dialog's finishLogin).
 * @param {(e: any) => boolean} ctx.twoStepAsked Opens the two-step enrolment when the node asks for it.
 * @param {(username: string, password: string, hasEmail: boolean) => void} [ctx.confirmEmail] The
 *   dialog's address step (modal-email-step.js), for a node that requires a confirmed address.
 */
export function wireCodeKeyStep(ctx) {
  var i = ctx.i;
  /** @param {string} id */
  function $(id) { return /** @type {any} */ (document.getElementById(id)); }
  var go = $('aimeat-code-key-go');
  var input = $('aimeat-code-key');
  var err = $('aimeat-code-key-err');
  var goLabel = i.codeKeyGo || 'Sign in';
  if (!go || !input || !err) return { open: function () {} };

  /** @param {string} text */
  function fail(text) {
    err.textContent = text;
    err.style.display = 'block';
    go.textContent = goLabel;
    go.disabled = false;
  }

  async function submit() {
    var key = String(input.value || '').trim();
    err.style.display = 'none';
    if (key.length < 8) { fail(i.codeKeyShort || 'Type the whole invitation code.'); return; }
    go.textContent = i.working || 'Working...';
    go.disabled = true;
    try {
      await ctx.signInWithKey(key);
      input.value = '';
      ctx.onSuccess();
    } catch (e) {
      var ex = /** @type {any} */ (e) || {};
      if (ctx.twoStepAsked(ex)) { go.textContent = goLabel; go.disabled = false; return; }
      // The key was right and the node asks for a confirmed address first: the address step runs with
      // the account's username, which the node answers for the right key only, and the key as password.
      if (ex.code === 'EMAIL_NOT_VERIFIED' && ex.details && typeof ex.details.username === 'string' && ctx.confirmEmail) {
        go.textContent = goLabel; go.disabled = false;
        ctx.confirmEmail(ex.details.username, key, !!ex.details.has_email);
        return;
      }
      fail(ex.status === 401 || /Invalid username or password/.test(String(ex.message || ''))
        ? (i.codeKeyWrong || 'That invitation code does not open an account here. Check it and try again. If your invitation mail also gives a username, choose Sign in with a username.')
        : String(ex.message || ex));
    }
  }

  go.addEventListener('click', function (/** @type {Event} */ e) { e.preventDefault(); submit(); });
  input.addEventListener('keydown', function (/** @type {KeyboardEvent} */ e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  $('aimeat-code-key-other').addEventListener('click', function (/** @type {Event} */ e) { e.preventDefault(); ctx.showView('login'); });

  function open() {
    ctx.showView('code-key');
    focusSoon(input, 30);
  }
  return {
    open: open,
    // The language switch draws the dialog again: the step comes back with what was typed in it.
    keep: function () { return { key: String(input.value || '') }; },
    resume: function (/** @type {{ key?: string }} */ state) { input.value = (state && state.key) || ''; open(); },
  };
}
