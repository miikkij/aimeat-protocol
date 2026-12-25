/**
 * @file auth/modal-federated-return.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The visited node's step of a federated sign-in: the browser is back with the home
 *   node's attestation in the address (auth-error.js readFederatedFragment), and the page hands it to
 *   POST /v1/ghii/login/federated (security review portion 55).
 *
 *   A SIGN-IN THIS BROWSER STARTED carries the one-time state of the start route and is posted at
 *   once. Any other return is an address somebody may have sent: the sign-in it opens is the one of
 *   whoever signed in at the home node. The person then sees which account and which home node it is,
 *   and one press posts it with `confirmed: true`. The node asks for one of the two itself (409
 *   SIGN_IN_NOT_CONFIRMED, middleware/federated-sign-in-state.ts) and checks the attestation after it,
 *   so a name the home node did not sign opens nothing.
 *
 *   The account is shown by its full name, never by the display name, which its holder writes.
 * @structure finishFederatedReturn(fed, deps) · federatedReturnViewHtml(i) · signedInAsOther(i, current, person) ·
 *   wireFederatedReturnStep(ctx) → { open(fed), keep(), resume(state) }
 * @usage import { finishFederatedReturn, federatedReturnViewHtml, wireFederatedReturnStep } from './modal-federated-return.js';
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { escHtml } from './theme.js';
import { authErrorText } from './auth-error.js';

/** The home node's answer as readFederatedFragment() hands it on. */
/** @typedef {{ attestation: string, signature: string, back: string, state?: string }} FederatedReturn */

/**
 * Who the attestation is for, or null when it names nobody. Read for the screen only: the node checks
 * the signature when the attestation is posted.
 * @param {string} attestation
 * @returns {{ person: string, node: string } | null}
 */
function whoseAttestation(attestation) {
  var a;
  try { a = JSON.parse(attestation); } catch (e) {
    // Not JSON: it names nobody, and the caller says so on the screen.
    console.warn('[aimeat-auth] the return from the home node could not be read:', /** @type {Error} */ (e).message);
    return null;
  }
  if (!a || typeof a.ghii !== 'string' || typeof a.home_node !== 'string' || !a.ghii || !a.home_node) return null;
  return { person: a.ghii, node: a.home_node };
}

/**
 * Post the return, or ask for the press first.
 * @param {FederatedReturn} fed
 * @param {{ post: (body: object) => Promise<any>, ask: () => void, done: (data: any) => void, fail: (e: any) => void }} deps
 */
export async function finishFederatedReturn(fed, deps) {
  if (!whoseAttestation(fed.attestation)) { deps.fail(new Error('The attestation in the address names nobody.')); return; }
  if (!fed.state) { deps.ask(); return; }
  var data;
  try {
    data = await deps.post({ attestation: fed.attestation, signature: fed.signature, state: fed.state });
  } catch (e) {
    // The cookie of the start is not in this browser any more (or never was): the press decides.
    if (/** @type {any} */ (e)?.code === 'SIGN_IN_NOT_CONFIRMED') deps.ask(); else deps.fail(e);
    return;
  }
  deps.done(data);
}

/** The hidden view. Every name is written as text, never as markup. */
export function federatedReturnViewHtml(i) {
  return '<div id="aimeat-fed-return-view" class="aimeat-body" style="display:none">'
    + '<h3 class="aimeat-sub-title" id="aimeat-fr-title"></h3>'
    + '<p class="aimeat-sub-desc" id="aimeat-fr-desc"></p>'
    + '<p class="aimeat-sub-desc" id="aimeat-fr-current" style="display:none"></p>'
    + '<p class="aimeat-sub-desc">' + escHtml(i.notYourAccount || 'If this is not your account, close this window.') + '</p>'
    + '<div class="aimeat-actions">'
    + '<button type="button" id="aimeat-fr-go" class="aimeat-go">' + escHtml(i.linkConfirmGo || 'Sign in') + '</button>'
    + '<button type="button" id="aimeat-fr-cancel" class="aimeat-cancel">' + escHtml(i.fedStartCancel || 'Cancel') + '</button>'
    + '</div>'
    + '<p id="aimeat-fr-error" class="aimeat-err"></p>'
    + '</div>';
}

/**
 * The sentence for a browser that is signed in as somebody else, or '' when it is not.
 * @param {Record<string, string>} i Modal strings.
 * @param {string | null} current The full name of who is signed in in this browser now.
 * @param {string} person The full name of the account the press signs in to.
 */
export function signedInAsOther(i, current, person) {
  if (!current || current === person) return '';
  return (i.signedInAsOther || 'This browser is now signed in as {current}. If you continue, it is signed in as {person} instead.')
    .split('{current}').join(current).split('{person}').join(person);
}

/**
 * @param {object} ctx
 * @param {Record<string, string>} ctx.i Modal strings.
 * @param {(view: string) => void} ctx.showView Shows one view of the modal.
 * @param {() => string | null} ctx.current The full name of who is signed in in this browser, or null.
 * @param {(body: object) => Promise<any>} ctx.post Posts the attestation.
 * @param {(data: any, fed: FederatedReturn) => void} ctx.done Adopts the session and goes on.
 * @param {() => void} ctx.onCancel Closes the dialog.
 * @returns {{ open: (fed: FederatedReturn) => void, keep: () => any, resume: (state: any) => void }}
 */
export function wireFederatedReturnStep(ctx) {
  var i = ctx.i;
  var title = document.getElementById('aimeat-fr-title');
  var desc = document.getElementById('aimeat-fr-desc');
  var other = document.getElementById('aimeat-fr-current');
  var err = document.getElementById('aimeat-fr-error');
  var go = /** @type {any} */ (document.getElementById('aimeat-fr-go'));
  var cancel = document.getElementById('aimeat-fr-cancel');
  /** @type {FederatedReturn | null} */ var held = null;

  function open(/** @type {FederatedReturn} */ fed) {
    var who = fed && whoseAttestation(fed.attestation);
    if (!who || !title || !desc || !other) return;
    held = fed;
    title.textContent = (i.fedReturnTitle || 'Sign in as {person}?').split('{person}').join(who.person);
    desc.textContent = (i.fedReturnDesc || '{node} confirms that you are {person}. Press the button to sign in here with that account.')
      .split('{node}').join(who.node).split('{person}').join(who.person);
    other.textContent = signedInAsOther(i, ctx.current(), who.person);
    other.style.display = other.textContent ? '' : 'none';
    ctx.showView('fed-return');
  }

  async function press() {
    if (!held || !err) return;
    var fed = held;
    go.disabled = true;
    go.textContent = i.working || 'Working...';
    err.style.display = 'none';
    try {
      ctx.done(await ctx.post({ attestation: fed.attestation, signature: fed.signature, confirmed: true }), fed);
    } catch (e) {
      err.textContent = authErrorText(i, /** @type {any} */ (e)?.code);
      err.style.display = 'block';
      go.textContent = i.linkConfirmGo || 'Sign in';
      go.disabled = false;
    }
  }

  if (go) go.addEventListener('click', function () { press(); });
  if (cancel) cancel.addEventListener('click', function () { held = null; ctx.onCancel(); });

  return {
    open: open,
    /** The return this step holds, for the language switch (modal-view-keep.js). */
    keep: function () { return held; },
    resume: function (state) { open(state); },
  };
}
