/**
 * @file auth/modal-federated.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home node's step of a federated sign-in in which the password stays at home
 *   (services/federation/home-attestation.ts, decision 2026-12-13, P5). Another node sent the person
 *   here with `?auth_step=federated_start&audience=<node id>&back=<path>` (GET
 *   /v1/ghii/login/federated/start on that node). The person signs in here first if they are not,
 *   then sees one question: sign in to that node as you? One press asks this node for an attestation
 *   signed for that node alone (POST /v1/federation/auth/attest) and goes to the address the node
 *   answers, which carries the attestation back in its fragment.
 *
 *   When the person has not let that node sign them in, the answer is CONSENT_REQUIRED with the
 *   consent to make; the step says so, and the press "Allow and continue" makes it (POST /v1/consent,
 *   the same row the profile's Access tab writes) and asks again.
 *
 *   A person not signed in here signs in first. The front page sends a signed-in person on to the
 *   home, so the request is kept in the tab for ten minutes (keepPendingFederatedStart) and the step
 *   opens on the page the sign-in led to (index.js, takePendingFederatedStart).
 * @structure FED_PENDING_KEY · keepPendingFederatedStart(req) · takePendingFederatedStart() ·
 *   federatedStartViewHtml(i) · wireFederatedStartStep(ctx) → { open(req), keep(), resume(state) }
 * @usage import { federatedStartViewHtml, wireFederatedStartStep } from './modal-federated.js';
 * @version-history
 *   2026-12-27 -- The step's field takes the focus through focusSoon (modal-focus.js), never from another field.
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import { escHtml } from './theme.js';
import { focusSoon } from './modal-focus.js';

/**
 * The tab's pending request while the person signs in first: a page that sends a signed-in person
 * elsewhere (the front page goes to the home) would lose it with the dialog, so it waits in the
 * tab's sessionStorage for ten minutes and index.js opens the step on the page the sign-in led to.
 */
export var FED_PENDING_KEY = 'aimeat-fed-start';
export var FED_PENDING_MS = 10 * 60 * 1000;

/** Keep the request for after the sign-in. */
export function keepPendingFederatedStart(req) {
  try {
    sessionStorage.setItem(FED_PENDING_KEY, JSON.stringify({ audience: req.audience, back: req.back || '', at: Date.now() }));
  } catch (e) {
    // Storage off: the dialog's own memory still carries the request on a page that stays.
    console.warn('[aimeat-auth] The sign-in request could not be kept in this tab:', e && /** @type {any} */ (e).message);
  }
}

/** The kept request, or null when there is none or it is older than ten minutes; removed either way. */
export function takePendingFederatedStart() {
  var raw;
  try {
    raw = sessionStorage.getItem(FED_PENDING_KEY);
    sessionStorage.removeItem(FED_PENDING_KEY);
  } catch (e) {
    console.warn('[aimeat-auth] The kept sign-in request could not be read from this tab:', e && /** @type {any} */ (e).message);
    return null;
  }
  if (!raw) return null;
  try {
    var req = JSON.parse(raw);
    if (!req || typeof req.audience !== 'string' || Date.now() - Number(req.at) > FED_PENDING_MS) return null;
    return { audience: req.audience, back: typeof req.back === 'string' ? req.back : '' };
  } catch (e) {
    console.warn('[aimeat-auth] The kept sign-in request was not readable and was dropped:', e && /** @type {any} */ (e).message);
    return null;
  }
}

/** The hidden view. The node id is written as text, never as markup. */
export function federatedStartViewHtml(i) {
  return '<div id="aimeat-fed-start-view" class="aimeat-body" style="display:none">'
    + '<h3 class="aimeat-sub-title" id="aimeat-fs-title">' + escHtml(i.fedStartTitle || 'Sign in on another AIMEAT') + '</h3>'
    + '<p class="aimeat-sub-desc" id="aimeat-fs-desc"></p>'
    + '<div class="aimeat-actions">'
    + '<button type="button" id="aimeat-fs-go" class="aimeat-go">' + escHtml(i.fedStartGo || 'Continue') + '</button>'
    + '<button type="button" id="aimeat-fs-cancel" class="aimeat-cancel">' + escHtml(i.fedStartCancel || 'Cancel') + '</button>'
    + '</div>'
    + '<p id="aimeat-fs-error" class="aimeat-err"></p>'
    + '</div>';
}

/**
 * @param {object} ctx
 * @param {Record<string, string>} ctx.i Modal strings.
 * @param {(view: string) => void} ctx.showView Shows one view of the modal.
 * @param {(path: string, jwt: string, opts?: object) => Promise<any>} ctx.authApi The signed-in request helper.
 * @param {() => string | null} ctx.jwt The signed-in person's token, or null.
 * @param {() => void} ctx.onCancel Closes the dialog.
 * @returns {{ open: (req: { audience: string, back?: string }) => void, keep: () => any, resume: (state: any) => void }}
 */
export function wireFederatedStartStep(ctx) {
  var i = ctx.i;
  var desc = document.getElementById('aimeat-fs-desc');
  var err = document.getElementById('aimeat-fs-error');
  var go = /** @type {any} */ (document.getElementById('aimeat-fs-go'));
  var cancel = document.getElementById('aimeat-fs-cancel');
  /** @type {{ audience: string, back?: string } | null} */ var held = null;
  /** The consent to make before asking again, when the node answered CONSENT_REQUIRED. */
  var consentToMake = null;

  /** The step's line under the buttons; .aimeat-err is hidden until it has something to say. */
  function say(text) {
    if (!err) return;
    err.textContent = text || '';
    err.style.display = text ? 'block' : 'none';
  }

  function open(req) {
    if (!req || !req.audience) return;
    // A request kept for after the sign-in stays kept until the person answers: the page may still
    // move on (the front page goes to the home), and the step then opens there.
    held = req;
    consentToMake = null;
    say('');
    if (desc) desc.textContent = (i.fedStartDesc || '{node} asks your own AIMEAT to confirm who you are. Your password stays here, and {node} gets only a signed confirmation that it is you.')
      .split('{node}').join(req.audience);
    go.textContent = i.fedStartGo || 'Continue';
    go.disabled = false;
    ctx.showView('fed-start');
    focusSoon(go, 30);
  }

  async function attest() {
    var jwt = ctx.jwt();
    if (!jwt || !held) return;
    takePendingFederatedStart();
    go.disabled = true;
    go.textContent = i.working || 'Working...';
    say('');
    try {
      if (consentToMake) {
        await ctx.authApi('/v1/consent', jwt, { method: 'POST', body: JSON.stringify(consentToMake) });
        consentToMake = null;
      }
      var body = { audience: held.audience };
      if (held.back) body.back = held.back;
      var r = await ctx.authApi('/v1/federation/auth/attest', jwt, { method: 'POST', body: JSON.stringify(body) });
      location.href = r.data.continue_url;
    } catch (e) {
      var d = /** @type {any} */ (e && e.details);
      if (e && e.code === 'CONSENT_REQUIRED' && d && d.consent) {
        consentToMake = d.consent;
        say((i.fedStartConsent || 'You have not allowed {node} to sign you in yet. Press the button to allow it. You can remove the permission later on the Access and security tab of your profile.')
          .split('{node}').join(held.audience));
        go.textContent = i.fedStartAllow || 'Allow and continue';
      } else {
        say((e && e.message) || i.authErrorGeneric || 'Sign-in did not go through.');
        go.textContent = i.fedStartGo || 'Continue';
      }
      go.disabled = false;
    }
  }

  if (go) go.addEventListener('click', function () { attest(); });
  if (cancel) cancel.addEventListener('click', function () { takePendingFederatedStart(); held = null; ctx.onCancel(); });

  return {
    open: open,
    /** The request this step holds, for the language switch (modal-view-keep.js). */
    keep: function () { return held; },
    resume: function (state) { open(state); },
  };
}
