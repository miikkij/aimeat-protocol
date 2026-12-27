/**
 * @file src/static/sdk-libs/auth/modal-email-step.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The complete-account step of the sign-in dialog: an account that needs a verified
 *   email before its first session ('attach'), or a new account under the node's email gate
 *   ('register'). Step one sends a code to the address, step two confirms it and signs the person in.
 *   Moved out of modal.js unchanged when the language switch's view keeping took that file past 800
 *   lines (max-file-lines); keep() and resume() are new, so the language switch can draw this step
 *   again in the new language with what it held.
 * @structure wireEmailStep(ctx) → { open(user, pass, hasEmail, mode, displayName, prefillEmail, optional), keep(), resume(state) }
 * @usage import { wireEmailStep } from './modal-email-step.js';
 * @version-history
 *   2026-12-27 -- The step's field takes the focus through focusSoon (modal-focus.js), never from another field.
 *   v1.2.0 -- 2026-12-15 -- A new account's code step adds that an address which already has an account
 *     gets a sign-in link to it in place of the code: registration no longer refuses such an address
 *     with EMAIL_TAKEN, so the answer does not tell whether it has an account (F-fb2e87eb74). The
 *     EMAIL_TAKEN branch stays for attach-email, which still answers it to a signed-in password.
 *   v1.1.0 -- 2026-11-28 -- `optional`: an address given at sign-up on a node without the email gate. The
 *     code step offers "Confirm later", which signs the person in with the address unconfirmed, and a
 *     malformed or taken address (VALIDATION_ERROR, EMAIL_TAKEN) goes back to the form through
 *     ctx.refuseEmail, in the dialog's language. Under the gate a taken address says the same words here.
 *   v1.0.0 -- 2026-11-08 -- Moved out of modal.js unchanged; keep() and resume() for the language switch
 *     (secaudit2026nov08b round 15b).
 */
import { currentModalLang } from './i18n.js';
import { focusSoon } from './modal-focus.js';

/**
 * Wire the step. Called once per modal render, alongside the other views' wiring.
 * @param {object} ctx
 * @param {Record<string, string>} ctx.i Modal strings.
 * @param {(path: string, opts?: any) => Promise<any>} ctx.api The modal's request helper.
 * @param {any} ctx.auth The session core (loginWithPassword).
 * @param {(view: string) => void} ctx.showView The modal's view switcher.
 * @param {() => void} ctx.finishLogin What the modal does with a finished sign-in.
 * @param {(e: any) => boolean} ctx.twoStepAsked Opens the two-step enrolment when the error asks for it.
 * @param {{ openTotpStep: (user: string, pass: string) => void }} ctx.totpStep The second-factor step.
 * @param {(text: string) => void} [ctx.refuseEmail] Back to the Create account form with the reason an
 *   optional address was refused.
 */
export function wireEmailStep(ctx) {
  var i = ctx.i, api = ctx.api, auth = ctx.auth, showView = ctx.showView;
  var finishLogin = ctx.finishLogin, twoStepAsked = ctx.twoStepAsked, totpStep = ctx.totpStep;

  // Credentials captured from the last correct-password attempt that hit the email gate.
  var pendingEmailLogin = null;

  // Open the email step. 'attach' — existing account needs a verified email. 'register' — brand-new
  // account under the email gate: step1 POST /v1/ghii (with email) creates it. Both finish identically.
  // `prefillEmail` comes from the Register tab, which already asked: the address is filled in and
  // the code sent straight away, so the person never types it twice.
  // `optional`: the address was the person's own choice on a node without the gate, so the code step
  // offers "Confirm later" and a refused address goes back to the form (ctx.refuseEmail).
  function openEmailCompletion(user, pass, hasEmail, mode, displayName, prefillEmail, optional) {
    pendingEmailLogin = { username: user, password: pass, mode: mode || 'attach', displayName: displayName || user, hasEmail: !!hasEmail, optional: !!optional };
    showView('email');
    document.getElementById('aimeat-em-step1').style.display = '';
    document.getElementById('aimeat-em-step2').style.display = 'none';
    var later = document.getElementById('aimeat-em-later');
    if (later) later.style.display = pendingEmailLogin.optional ? '' : 'none';
    var codeDesc = document.querySelector('#aimeat-em-step2 p');
    if (codeDesc) {
      codeDesc.textContent = pendingEmailLogin.optional
        ? (i.enterCodeDescOptional || 'We sent a 6-digit code to your email. Enter it to confirm the address, or confirm it later in your settings.')
        : (i.enterCodeDesc || 'We sent a 6-digit code to your email. Enter it below to finish and sign in.');
      // A new account: when the address already belongs to an account here, the node mails that
      // account a sign-in link in place of the code, and answers the same either way (F-fb2e87eb74).
      if (pendingEmailLogin.mode === 'register') {
        codeDesc.textContent += ' ' + (i.registerCodeOrLink || 'If the address already has an account here, the mail has a sign-in link to that account instead of a code.');
      }
    }
    var emailInput = /** @type {any} */ (document.getElementById('aimeat-em-email'));
    emailInput.value = prefillEmail || '';
    var titleEl = document.querySelector('#aimeat-em-step1 h3');
    var desc = document.querySelector('#aimeat-em-step1 p');
    if (pendingEmailLogin.mode === 'register') {
      if (titleEl) titleEl.textContent = i.registerEmailTitle || 'Add your email';
      if (desc) desc.textContent = i.registerEmailDesc || 'Enter your email to create your account. We’ll send a verification code to confirm it.';
    } else {
      if (titleEl) titleEl.textContent = i.completeAccountTitle || 'One last step';
      if (desc) {
        desc.textContent = hasEmail
          ? (i.completeAccountDescResend || 'Confirm your email to finish signing in. We’ll send a verification code. Edit the address if it’s wrong.')
          : (i.completeAccountDesc || 'Add an email to finish setting up your account. We’ll send a verification code to confirm it.');
      }
    }
    document.getElementById('aimeat-em-err').style.display = 'none';
    if (prefillEmail) { sendEmailCode(); return; }
    focusSoon(emailInput, 50);
  }

  /** POST /v1/ghii/login/attach-email: checks the password, records the address, mails a code. */
  function attachEmail(pending, email) {
    return api('/v1/ghii/login/attach-email', {
      method: 'POST',
      body: JSON.stringify({ username: pending.username, password: pending.password, email: email }),
    });
  }

  // Complete-account step 1 — send a verification code (re-verifies password server-side).
  // Named rather than inline so the Register tab can drive the same step with the address it
  // already collected, instead of repeating the create-and-verify calls.
  async function sendEmailCode() {
    var email = /** @type {any} */ (document.getElementById('aimeat-em-email')).value.trim();
    var errEl = document.getElementById('aimeat-em-err');
    errEl.style.display = 'none';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errEl.textContent = i.errEmailInvalid || 'Please enter a valid email address.';
      errEl.style.display = 'block';
      return;
    }
    if (!pendingEmailLogin) { showView('login'); return; }
    var btn = /** @type {any} */ (document.getElementById('aimeat-em-send'));
    btn.textContent = i.working || 'Working...';
    btn.disabled = true;
    var pending = pendingEmailLogin;
    try {
      var res;
      if (pending.mode === 'register') {
        // Brand-new account under the email gate: create it now WITH the email (returns verification_id).
        res = await api('/v1/ghii', {
          method: 'POST',
          credentials: 'include',
          body: JSON.stringify({
            username: pending.username,
            display_name: pending.displayName,
            password: pending.password,
            email: email,
            // The account's locale, so the verification code arrives in the language the
            // person is reading right now. Without it every account was created locale-less
            // and every system email fell back to English (UX-remake v3, measured).
            locale: currentModalLang(),
          }),
        }).catch(function (e) {
          // The name is taken. When it is this person's own account, made by an earlier press whose
          // code step never showed, the same password gets a new code for it through attach-email
          // instead of a dead end. A wrong password keeps the "taken" answer, which is then true.
          if (e.code !== 'NAME_TAKEN') throw e;
          return attachEmail(pending, email).catch(function (e2) {
            if (e2.code === 'ALREADY_VERIFIED') return null;
            throw e;
          });
        });
        // Taken, the password matches and the address is already confirmed: the account is
        // finished, so this is a sign-in.
        if (res === null) {
          try {
            await auth.loginWithPassword(pending.username, pending.password);
          } catch (le) {
            if (twoStepAsked(le)) return;
            if (le.code !== 'TOTP_REQUIRED') throw le;
            totpStep.openTotpStep(pending.username, pending.password);
            return;
          }
          pendingEmailLogin = null;
          finishLogin();
          return;
        }
      } else {
        res = await attachEmail(pending, email);
      }
      pending.verificationId = res.data && res.data.verification_id;
      document.getElementById('aimeat-em-step1').style.display = 'none';
      document.getElementById('aimeat-em-step2').style.display = '';
      focusSoon(document.getElementById('aimeat-em-code'), 50);
    } catch (e) {
      // The node's refusal of the address, in the dialog's language: no account was made.
      var emailRefusal = e.code === 'EMAIL_TAKEN'
        ? (i.errEmailTaken || 'That email is already in use on another account. Give another address.')
        : (e.code === 'VALIDATION_ERROR' || e.code === 'INVALID_INPUT') && /email/i.test(JSON.stringify(e.details || '') + ' ' + (e.message || ''))
          ? (i.errEmailInvalid || 'Please enter a valid email address.')
          : '';
      if (emailRefusal && pending.optional && ctx.refuseEmail) {
        pendingEmailLogin = null;
        ctx.refuseEmail(emailRefusal);
        return;
      }
      errEl.textContent = e.code === 'NAME_TAKEN'
        ? (i.errNameTaken || 'That username is taken. If it is yours, sign in instead.')
        : emailRefusal || e.message;
      errEl.style.display = 'block';
    } finally {
      btn.textContent = i.sendVerificationCode || 'Send Verification Code';
      btn.disabled = false;
    }
  }
  document.getElementById('aimeat-em-send').addEventListener('click', sendEmailCode);

  // "Confirm later" (an optional address only): the account exists and the node takes a sign-in
  // without a confirmed address, so the person signs in now; the address waits unconfirmed, and the
  // account settings send it a new code (POST /v1/ghii/email/verify).
  var laterBtn = document.getElementById('aimeat-em-later');
  if (laterBtn) laterBtn.addEventListener('click', async function () {
    if (!pendingEmailLogin || !pendingEmailLogin.optional) { showView('login'); return; }
    var errEl = document.getElementById('aimeat-em-err2');
    errEl.style.display = 'none';
    var btn = /** @type {any} */ (laterBtn);
    btn.disabled = true;
    try {
      await auth.loginWithPassword(pendingEmailLogin.username, pendingEmailLogin.password);
      pendingEmailLogin = null;
      finishLogin();
    } catch (e) {
      if (twoStepAsked(e)) { pendingEmailLogin = null; return; }
      if (e.code === 'TOTP_REQUIRED') { totpStep.openTotpStep(pendingEmailLogin.username, pendingEmailLogin.password); return; }
      errEl.textContent = e.message;
      errEl.style.display = 'block';
    } finally {
      btn.disabled = false;
    }
  });

  // Complete-account step 2 — confirm the code, then re-run the password login for a normal session.
  document.getElementById('aimeat-em-confirm').addEventListener('click', async function () {
    var code = /** @type {any} */ (document.getElementById('aimeat-em-code')).value.trim();
    var msgEl = document.getElementById('aimeat-em-msg2');
    var errEl = document.getElementById('aimeat-em-err2');
    msgEl.style.display = 'none';
    errEl.style.display = 'none';
    if (!code) { errEl.textContent = i.errCodeRequired || 'Enter the verification code.'; errEl.style.display = 'block'; return; }
    if (!pendingEmailLogin) { showView('login'); return; }
    var btn = /** @type {any} */ (document.getElementById('aimeat-em-confirm'));
    btn.textContent = i.working || 'Working...';
    btn.disabled = true;
    try {
      await api('/v1/ghii/verify-email', {
        method: 'POST',
        body: JSON.stringify({ verification_id: pendingEmailLogin.verificationId, code: code }),
      });
      msgEl.textContent = i.emailVerifiedSigningIn || 'Verified! Signing you in...';
      msgEl.style.display = 'block';
      await auth.loginWithPassword(pendingEmailLogin.username, pendingEmailLogin.password);
      pendingEmailLogin = null;
      finishLogin();
    } catch (e) {
      if (twoStepAsked(e)) { pendingEmailLogin = null; return; }
      errEl.textContent = e.message;
      errEl.style.display = 'block';
      btn.textContent = i.confirmAndSignIn || 'Confirm & Sign In';
      btn.disabled = false;
    }
  });

  return {
    open: openEmailCompletion,
    /** What the step holds while it is on screen, for the language switch; null when it is not. */
    keep: function () {
      if (!pendingEmailLogin) return null;
      var val = function (id) { var el = /** @type {any} */ (document.getElementById(id)); return el ? el.value : ''; };
      var step2 = /** @type {any} */ (document.getElementById('aimeat-em-step2'));
      return {
        pending: pendingEmailLogin,
        step2: !!step2 && step2.style.display !== 'none',
        email: val('aimeat-em-email'), code: val('aimeat-em-code'),
      };
    },
    /** Draw the step again with what keep() returned. Sends nothing: a code already sent stays valid. */
    resume: function (state) {
      var p = state.pending;
      openEmailCompletion(p.username, p.password, p.hasEmail, p.mode, p.displayName, undefined, p.optional);
      pendingEmailLogin.verificationId = p.verificationId;
      /** @type {any} */ (document.getElementById('aimeat-em-email')).value = state.email || '';
      if (!state.step2) return;
      document.getElementById('aimeat-em-step1').style.display = 'none';
      document.getElementById('aimeat-em-step2').style.display = '';
      /** @type {any} */ (document.getElementById('aimeat-em-code')).value = state.code || '';
    },
  };
}
