/**
 * @file auth/modal-recovery-views.js
 * @description The three sub-views of the sign-in modal that are not sign-in itself: forgot
 *   password (ask for a code, then set a new password), forgot username (the address gets the name
 *   sent to it), and complete-account (an account with no verified email, and a brand-new account
 *   created under the email gate). The markup of all three, and the wiring of the first two;
 *   modal-email-step.js wires complete-account, which holds its pendingEmailLogin state.
 *
 *   PURE EXTRACTION from modal.js on 2026-09-04, moved because that file passed the 800-line
 *   ceiling when the second-factor step arrived. The strings are the same bytes, re-indented.
 *
 * @structure resetHelpHtml(i) -> the no-email line of the reset view ·
 *   recoveryViewsHtml(i, field) -> the three hidden views as one markup string ·
 *   wireRecoveryViews({ i, api, showView }) -> the forgot-password and forgot-username handlers,
 *   and { forgotPw, forgotUser } each with keep() and resume(state)
 * @usage import { recoveryViewsHtml, wireRecoveryViews } from './modal-recovery-views.js';
 * @version-history
 *   v1.6.2 -- 2026-12-23 -- The email verification's code field has a label of its own
 *     (modal.verificationCodeLabel); it read the password reset's, so a new account saw "Reset code".
 *   v1.6.1 -- 2026-12-02 -- The reset field's label is the sign-in's "Username or email": the reset takes
 *     an email address as the sign-in does.
 *   v1.6.0 -- 2026-11-28 -- The reset view ends with resetHelpHtml(): for an account without an email, the
 *     node's public contact address as a mail link, or whom to ask when the node publishes none (it said
 *     "ask the operator" with no way to reach them).
 *   v1.5.0 -- 2026-11-28 -- The code step has "Confirm later" (#aimeat-em-later), hidden until an address
 *     given by choice at sign-up opens the step (modal-email-step.js).
 *   v1.4.0 -- 2026-11-28 -- Every step is a <form> (password managers save the new password, Enter presses
 *     the step's button); no placeholder repeats a label; the code fields' example reads "6 digits", not a
 *     value that looks typed; the new password's rule is a hint; the empty-code error is in the dialog's
 *     language (usability review of the public pages, 2026-11-28).
 *   v1.3.0 -- 2026-11-08 -- wireRecoveryViews returns keep() and resume() for both views: the language
 *     switch draws them again with what was typed (modal-view-keep.js; secaudit2026nov08b round 15b).
 *   v1.2.0 — 2026-11-01 — The address fields' example is in the page's language (modal.emailPlaceholder).
 *   v1.1.0 — 2026-10-05 — wireRecoveryViews: the forgot-password and forgot-username handlers,
 *     extracted verbatim from modal.js, which the sign-up fix took past the 800-line ceiling.
 *   v1.0.0 — 2026-09-04 — Extracted verbatim from auth/modal.js.
 */
import { escHtml } from './theme.js';
import { OPERATOR_CONTACT } from './config.js';

/**
 * The line under both reset steps for an account that has no email, so no code can reach it. With a
 * public contact address on this node (site.contacts, OPERATOR_CONTACT) it names that address as a
 * mail link; without one it says whom to ask, and never makes up an address.
 * @param {Record<string, string>} i Modal strings.
 */
export function resetHelpHtml(i) {
  if (OPERATOR_CONTACT) {
    var tpl = i.resetNoEmailContact || 'No email on your account? Write to the operator of this service: {email}';
    var parts = tpl.split('{email}');
    var link = '<a href="mailto:' + escHtml(OPERATOR_CONTACT) + '">' + escHtml(OPERATOR_CONTACT) + '</a>';
    return '<p id="aimeat-fpw-help" class="aimeat-hint">' + escHtml(parts[0] || '') + link + escHtml(parts.slice(1).join('')) + '</p>';
  }
  return '<p id="aimeat-fpw-help" class="aimeat-hint">'
    + escHtml(i.resetNoEmailNoContact || 'No email on your account? This service publishes no contact address. Ask whoever gave you its address: they know who runs it.')
    + '</p>';
}

/**
 * @param {Record<string, string>} i Modal strings.
 * @param {(label: string, input: string, hint?: string, opt?: string) => string} field
 *   The modal's field wrapper, passed in so the markup keeps one definition of a labelled field.
 */
export function recoveryViewsHtml(i, field) {
  return ''
    // Forgot password sub-view (hidden by default)
    + '<div id="aimeat-forgot-pw-view" class="aimeat-body" style="display:none">'
    // Each step is a <form> (modal.js stops its submit), so a password manager sees the new password
    // and Enter presses the step's first button. A code field's example says what to type, not a
    // value that looks filled in.
    + '<form id="aimeat-fpw-step1" class="aimeat-form" novalidate>'
    + '<h3 class="aimeat-sub-title">' + escHtml(i.resetPasswordTitle || 'Reset Password') + '</h3>'
    + '<p class="aimeat-sub-desc">' + escHtml(i.resetPasswordDesc || 'Enter your username to receive a reset code by email.') + '</p>'
    + field(i.identifierLabel || 'Username or email', '<input id="aimeat-fpw-username" class="aimeat-inp" autocomplete="username" autocapitalize="none" spellcheck="false">')
    + '<div class="aimeat-actions">'
    + '<button type="submit" id="aimeat-fpw-send" class="aimeat-go">' + escHtml(i.sendResetCode || 'Send Reset Code') + '</button>'
    + '<button type="button" id="aimeat-fpw-back" class="aimeat-cancel">' + escHtml(i.backToLogin || 'Back to Login') + '</button>'
    + '</div>'
    + '<p id="aimeat-fpw-msg" class="aimeat-msg"></p>'
    + '<p id="aimeat-fpw-err" class="aimeat-err"></p>'
    + '</form>'
    + '<form id="aimeat-fpw-step2" class="aimeat-form" novalidate style="display:none">'
    + '<h3 class="aimeat-sub-title">' + escHtml(i.enterNewPasswordTitle || 'Enter New Password') + '</h3>'
    + '<p class="aimeat-sub-desc">' + escHtml(i.resetCodeSent || 'A reset code was sent to your email. Enter it below with your new password.') + '</p>'
    + field(i.codeLabel || 'Reset Code', '<input id="aimeat-fpw-code" class="aimeat-inp" inputmode="numeric" autocomplete="one-time-code" placeholder="' + escHtml(i.codePlaceholder || '6 digits') + '" maxlength="6">')
    + field(i.newPasswordLabel || 'New Password', '<input id="aimeat-fpw-newpass" type="password" autocomplete="new-password" class="aimeat-inp">',
      '<p class="aimeat-hint">' + escHtml(i.passwordRule || 'At least 8 characters.') + '</p>')
    + '<div class="aimeat-actions">'
    + '<button type="submit" id="aimeat-fpw-reset" class="aimeat-go">' + escHtml(i.resetPassword || 'Reset Password') + '</button>'
    + '<button type="button" id="aimeat-fpw-back2" class="aimeat-cancel">' + escHtml(i.backToLogin || 'Back to Login') + '</button>'
    + '</div>'
    + '<p id="aimeat-fpw-msg2" class="aimeat-msg"></p>'
    + '<p id="aimeat-fpw-err2" class="aimeat-err"></p>'
    + '</form>'
    + resetHelpHtml(i)
    + '</div>'
    // Forgot username sub-view (hidden by default)
    + '<div id="aimeat-forgot-user-view" class="aimeat-body" style="display:none">'
    + '<form class="aimeat-form" novalidate>'
    + '<h3 class="aimeat-sub-title">' + escHtml(i.recoverUsernameTitle || 'Recover Username') + '</h3>'
    + '<p class="aimeat-sub-desc">' + escHtml(i.recoverUsernameDesc || 'Enter the email address associated with your account.') + '</p>'
    + field(i.emailLabel || 'Email', '<input id="aimeat-fu-email" class="aimeat-inp" type="email" autocomplete="email" placeholder="' + escHtml(i.emailPlaceholder || 'you@example.com') + '">')
    + '<div class="aimeat-actions">'
    + '<button type="submit" id="aimeat-fu-send" class="aimeat-go">' + escHtml(i.sendUsername || 'Send My Username') + '</button>'
    + '<button type="button" id="aimeat-fu-back" class="aimeat-cancel">' + escHtml(i.backToLogin || 'Back to Login') + '</button>'
    + '</div>'
    + '<p id="aimeat-fu-msg" class="aimeat-msg"></p>'
    + '</form>'
    + '</div>'
    // Complete-account sub-view (hidden) — email verification (legacy accounts + register-under-gate).
    + '<div id="aimeat-email-view" class="aimeat-body" style="display:none">'
    + '<form id="aimeat-em-step1" class="aimeat-form" novalidate>'
    + '<h3 class="aimeat-sub-title">' + escHtml(i.completeAccountTitle || 'One last step') + '</h3>'
    + '<p class="aimeat-sub-desc">' + escHtml(i.completeAccountDesc || 'Add an email to finish setting up your account. We’ll send a verification code to confirm it.') + '</p>'
    + field(i.emailLabel || 'Email', '<input id="aimeat-em-email" class="aimeat-inp" type="email" autocomplete="email" placeholder="' + escHtml(i.emailPlaceholder || 'you@example.com') + '">')
    + '<div class="aimeat-actions">'
    + '<button type="submit" id="aimeat-em-send" class="aimeat-go">' + escHtml(i.sendVerificationCode || 'Send Verification Code') + '</button>'
    + '<button type="button" id="aimeat-em-back" class="aimeat-cancel">' + escHtml(i.backToLogin || 'Back to Login') + '</button>'
    + '</div>'
    + '<p id="aimeat-em-err" class="aimeat-err"></p>'
    + '</form>'
    + '<form id="aimeat-em-step2" class="aimeat-form" novalidate style="display:none">'
    + '<h3 class="aimeat-sub-title">' + escHtml(i.enterCodeTitle || 'Enter Verification Code') + '</h3>'
    + '<p class="aimeat-sub-desc">' + escHtml(i.enterCodeDesc || 'We sent a 6-digit code to your email. Enter it below to finish and sign in.') + '</p>'
    + field(i.verificationCodeLabel || 'Verification Code','<input id="aimeat-em-code" class="aimeat-inp" placeholder="' + escHtml(i.codePlaceholder || '6 digits') + '" maxlength="6" inputmode="numeric" autocomplete="one-time-code">')
    + '<div class="aimeat-actions">'
    + '<button type="submit" id="aimeat-em-confirm" class="aimeat-go">' + escHtml(i.confirmAndSignIn || 'Confirm & Sign In') + '</button>'
    // Only for an address given by choice at sign-up (modal-email-step.js shows it): sign in now.
    + '<button type="button" id="aimeat-em-later" class="aimeat-cancel" style="display:none">' + escHtml(i.confirmLater || 'Confirm later') + '</button>'
    + '<button type="button" id="aimeat-em-back2" class="aimeat-cancel">' + escHtml(i.backToLogin || 'Back to Login') + '</button>'
    + '</div>'
    + '<p id="aimeat-em-msg2" class="aimeat-msg"></p>'
    + '<p id="aimeat-em-err2" class="aimeat-err"></p>'
    + '</form>'
    + '</div>';
}

/**
 * Wire the forgot-password and forgot-username views. The complete-account view stays wired in
 * modal.js, which holds its pendingEmailLogin state.
 * @param {{ i: Record<string, string>, api: (path: string, opts?: any) => Promise<any>, showView: (view: string) => void }} ctx
 */
export function wireRecoveryViews(ctx) {
  var i = ctx.i, api = ctx.api, showView = ctx.showView;

  // Send password reset code
  document.getElementById('aimeat-fpw-send').addEventListener('click', async function () {
    var username = /** @type {any} */ (document.getElementById('aimeat-fpw-username')).value.trim().toLowerCase();
    var msgEl = document.getElementById('aimeat-fpw-msg');
    var errEl = document.getElementById('aimeat-fpw-err');
    msgEl.style.display = 'none';
    errEl.style.display = 'none';
    if (!username) { errEl.textContent = i.errUserShort || 'Username is required'; errEl.style.display = 'block'; return; }
    try {
      await api('/v1/ghii/password/reset-request', { method: 'POST', body: JSON.stringify({ username: username }) });
      msgEl.textContent = i.resetCodeSent || 'If your account has a verified email, a reset code was sent.';
      msgEl.style.display = 'block';
      document.getElementById('aimeat-fpw-step1').style.display = 'none';
      document.getElementById('aimeat-fpw-step2').style.display = '';
      window.__aimeatResetUser = username;
    } catch (e) {
      errEl.textContent = e.message; errEl.style.display = 'block';
    }
  });

  // Reset password with code
  document.getElementById('aimeat-fpw-reset').addEventListener('click', async function () {
    var code = /** @type {any} */ (document.getElementById('aimeat-fpw-code')).value.trim();
    var newPass = /** @type {any} */ (document.getElementById('aimeat-fpw-newpass')).value;
    var msgEl = document.getElementById('aimeat-fpw-msg2');
    var errEl = document.getElementById('aimeat-fpw-err2');
    msgEl.style.display = 'none';
    errEl.style.display = 'none';
    if (!code) { errEl.textContent = i.errCodeRequired || 'Enter the code.'; errEl.style.display = 'block'; return; }
    if (!newPass || newPass.length < 8) { errEl.textContent = i.errPassWeak || 'Password must be at least 8 characters'; errEl.style.display = 'block'; return; }
    try {
      await api('/v1/ghii/password/reset', { method: 'POST', body: JSON.stringify({
        username: window.__aimeatResetUser || '',
        code: code,
        newPassword: newPass,
      }) });
      msgEl.textContent = i.resetSuccess || 'Password reset successful! You can now sign in.';
      msgEl.style.display = 'block';
      setTimeout(function () { showView('login'); }, 2000);
    } catch (e) {
      errEl.textContent = e.message; errEl.style.display = 'block';
    }
  });

  // Send username recovery
  document.getElementById('aimeat-fu-send').addEventListener('click', async function () {
    var email = /** @type {any} */ (document.getElementById('aimeat-fu-email')).value.trim();
    var msgEl = document.getElementById('aimeat-fu-msg');
    msgEl.style.display = 'none';
    if (!email) return;
    try {
      await api('/v1/ghii/account/recover', { method: 'POST', body: JSON.stringify({ email: email }) });
    } catch { /* always show success */ }
    msgEl.textContent = i.usernameSent || 'If an account with that email exists, your username was sent.';
    msgEl.style.display = 'block';
  });

  // What each view holds, for the language switch (modal-view-keep.js). Resuming sends nothing.
  var $ = function (id) { return /** @type {any} */ (document.getElementById(id)); };
  return {
    forgotPw: {
      keep: function () {
        return {
          step2: $('aimeat-fpw-step2').style.display !== 'none',
          username: $('aimeat-fpw-username').value, code: $('aimeat-fpw-code').value, newPass: $('aimeat-fpw-newpass').value,
        };
      },
      resume: function (state) {
        showView('forgot-pw');
        $('aimeat-fpw-step1').style.display = state.step2 ? 'none' : '';
        $('aimeat-fpw-step2').style.display = state.step2 ? '' : 'none';
        $('aimeat-fpw-username').value = state.username || '';
        $('aimeat-fpw-code').value = state.code || '';
        $('aimeat-fpw-newpass').value = state.newPass || '';
      },
    },
    forgotUser: {
      keep: function () { return { email: $('aimeat-fu-email').value, sent: $('aimeat-fu-msg').style.display === 'block' }; },
      resume: function (state) {
        showView('forgot-user');
        $('aimeat-fu-email').value = state.email || '';
        if (!state.sent) return;
        $('aimeat-fu-msg').textContent = i.usernameSent || 'If an account with that email exists, your username was sent.';
        $('aimeat-fu-msg').style.display = 'block';
      },
    },
  };
}
