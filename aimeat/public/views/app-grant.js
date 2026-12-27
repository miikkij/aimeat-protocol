/**
 * @file app-grant.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Trusted consent page (apex origin) for the H-2 app-grant flow. An app on the
 *   isolated app origin sends the owner here (GET /v1/app-grants/authorize → 302 → /v1/app-grant
 *   ?req=...). The owner, authenticated on the node's own origin, reviews the requesting app + the exact
 *   scopes and Allows or Denies. On Allow we POST /v1/app-grants/authorize-consent and get back the
 *   app's redirect_url carrying a one-time code. Two delivery modes:
 *     • web_message (popup): postMessage { type:'aimeat_app_grant', code, state } to the app
 *       popup-opener (targeted at the exact app origin) and close — the user stays in the app.
 *     • query (full redirect, legacy): navigate to redirect_url.
 *   The app never sees the session, only the scoped, revocable grant token it then exchanges.
 *   "Advanced" lets the owner grant a SUBSET of the requested scopes (never more).
 * @structure default export AppGrant() — loads the pending request, renders the trust prompt +
 *   scopes (+ advanced per-scope checkboxes), Allow/Deny.
 * @usage routed at /v1/app-grant?req=<id> by spa.html
 * @version-history
 *   v1.0.0 — 2026-06-20 — Initial (H-2 app-origin isolation, Phase 3: consent page).
 *   v1.1.0 — 2026-06-20 — Popup (web_message) delivery + "trust this app" reframe + Advanced
 *     per-scope subset selection (consent flow wired to apps via the SDK).
 *   v1.2.0 — 2026-07-19 — Own-app + scope-upgrade fixes (Band Jam findings): the signed-in owner's
 *     OWN app (server-verified origin_bound + app_owner) auto-approves like the silent bridge and
 *     shows "Your app" instead of "not yours"; manage mode pre-checks the UNION of granted +
 *     requested scopes and badges newly requested ones "new" (they used to come unchecked, so
 *     users silently kept the old grant after an app added a scope).
 *   v1.3.0 — 2026-07-27 — Weight + framing pass (outside feedback: the screen "was heavy and would
 *     easily scare people away"). Generic for every app, nothing app-specific here:
 *       • identity first — icon (manifest) or a monogram, name, origin, and the app's own
 *         description, so a stranger sees WHAT this is before what it asks for;
 *       • the scope wall collapses to ONE line of areas ("Works with: your saved data, your
 *         files") behind "Show the exact permissions (N)". The exact list is unchanged and one
 *         click away — the wording is not softened, because app-grant memory scopes really do
 *         reach the owner's whole namespace;
 *       • one disclosure instead of two: expanding shows the list WITH the per-scope checkboxes
 *         (the old "Advanced" toggle hid subset selection from everyone who never found it);
 *       • the guarantees read as promises, not as the warning "This app is not yours";
 *       • "Don't trust" → "Not now": cancelling no longer means declaring the app untrustworthy.
 *   v1.4.0 — 2026-08-17 — The vocabulary moved to /js/consent-vocab.js (shared with the OAuth and
 *     device-auth consent pages) and the screen answers the OUTWARD fear it never addressed: a real
 *     user read "storage" as their own hard drive. The boundary sentences (only your AIMEAT account
 *     here, never your computer or outside accounts; nothing visible until you share; recorded and
 *     revocable) lead the guarantees, the per-scope rows read the localized sentence tree instead
 *     of the server's English-only description, and a priming line names what is happening before
 *     anything is asked. The INWARD honesty is untouched: scope sentences still say the whole
 *     namespace, per the v1.3.0 rule.
 *   v1.5.0 — 2026-09-27 — Drawn from library components and writing no class (page group G9): the
 *     card is AskPage (who asks, the question, the ways to answer), the badge a Status (fine for your
 *     own app, attention for an outside one), the "updated" notice the sun-edged Box, the one-line
 *     summary the dim Box, the details toggle an action link that says it is open, each scope a Check
 *     in a row Box with its name as Code and "new" as the coral Tag, the promises ticked list lines,
 *     Revoke the danger action link and Connect the loud action. css/views/app-grant.css is gone.
 *   v1.5.1 — 2026-09-28 — No escHtml() on text preact renders: preact escapes text and attributes
 *     itself, so an app name, origin, description, scope or error with a quote or an ampersand
 *     showed as &quot; / &amp;.
 *   v1.5.2 — 2026-09-29 — The signed-out screen names the node the person is on ({node}, the host of
 *     getNodeUrl()) instead of a hard-coded "aimeat.io", and says what happens after login (the
 *     Connect screen for an app used the first time, then back in the app signed in) instead of
 *     asking the person to re-open the app's link, which nobody needs to do.
 *   v1.6.0 — 2026-09-29 — Log in opens the dialog with `redirect` set to the app that asked, so an
 *     emailed sign-in link returns the person to the app. This page cannot be the place: the request
 *     it shows lives ten minutes, and a link opened from the mail has no popup opener to answer.
 *   v1.7.0 — 2026-10-04 — Signed out, the sign-in dialog opens at once (the person pressed Sign in in
 *     the app to get here), on the create-account form when the app asked for it (`prompt: 'create'`,
 *     from signIn({ register: true })); "Log in to continue" stays under it. A package-installed app
 *     (`package_app`) is not auto-approved for its owner: it was the one path that skipped the screen
 *     for somebody else's code. Asked by aimeat-commercial, measured on its store's buyer path.
 *   v1.8.0 — 2026-10-24 — The no-screen decision moved to app-grant-auto.js. A live grant that covers the
 *     request approves with no screen only when the request is bound to the app's own address
 *     (origin_bound), and "Next time it signs you in without this screen" shows only then
 *     (secaudit2026oct22).
 *   v1.9.0 — 2026-10-25 — The owner's own app shows the screen for the scopes its grant lacks when another
 *     account published the live version (it names who) or the owner narrowed the grant by hand, with
 *     one line that says which (secaudit2026oct22, own-app-silent-ignores-publisher-and-owner-narrowing).
 *     Its exact permissions open with the screen, and with no live grant each is marked new.
 *   v1.10.0 — 2026-10-31 — The store's sign-in (v27 P1). The dialog opens on the emailed link, and the
 *     link returns to this page, a path of the node, instead of the app, which the node refused for an
 *     account with no grant yet. The popup hears the mail tab's sign-in as a storage event and goes on
 *     to the consent; the mail tab, with no app waiting on it, says "You are signed in" and offers the app.
 *   v1.10.1 — 2026-10-31 — The sign-in dialog gets the page's own modal strings, so it does not first
 *     draw in English for a second on a Finnish page.
 *   v1.11.0 — 2026-11-30 — The sign-in dialog opens where the node opens it (the auth lib's LINK_FIRST:
 *     the emailed link on a store-bought node, the password elsewhere). It forced the link on every
 *     node, so on aimeat.io a person with a password went through Create account and back.
 *   v1.12.0 — 2026-12-21 — An app that asked for the code key field (prompt=key, signIn({ key: true }))
 *     gets the dialog open on it: the holder types the key here, never in the app.
 *   v1.13.0 — 2026-12-22 — A window opened to sign in, whose app already holds the permissions it asks for,
 *     asks for one press (Continue) instead of the management screen with Save changes; the management
 *     screen is one step behind it, and the gear in the app opens it as before.
 *   v1.14.0 — 2026-12-22 — Every screen of the window says when the code that asks is a draft or other code
 *     than the app's published version, and that somebody with the right to edit the app may have
 *     written it (`unpublished` on the request; Jouni, 2026-12-22). The sign-in dialog says it too.
 *   v1.15.0 — 2026-12-26 — In both views the four answers about this app's data (AppDataAnswer: where it is
 *     stored, who sees it, what goes elsewhere, what stays) stand in place of the one sentence about who
 *     sees what, which was the same for every app and false for some. In the new view they come right
 *     under the question and the permissions follow (Jouni, 2026-12-26).
 *   v1.15.0 — 2026-12-26 — The owner's own app shows the screen once after the owner ended its whole
 *     grant, with one line that says so (Jouni, 2026-12-26; security review portion 81). A publisher
 *     whose account was deleted reads "a deleted account".
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { t, tPrefix, getLocale } from '/js/i18n.js';
import { api } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { showLoginModal, getStoredGhii, getNodeUrl, restoreSession } from '/js/services/auth.js';
import { useSession } from '/js/use-session.js';
import { useHomeView } from '/js/home-view.js';
import { scopeSentence, areaLine, boundaryLines } from '/js/consent-vocab.js';
import { grantHolds, isOwnApp, autoApproves, ownAppAsks, endedByOwner, onlyContinues } from './app-grant-auto.js';
import { AskPage } from '/components/AskPage.js';
import { AppDataAnswer } from '/components/data-map/AppDataAnswer.js';
import { Action, Loud } from '/components/Action.js';
import { Box } from '/components/Box.js';
import { Check } from '/components/Check.js';
import { Code, Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Space, Stack } from '/components/Layout.js';
import { List, Row, Tick, Cell } from '/components/List.js';

const html = htm.bind(h);
/** t() with a literal fallback; {vars} are interpolated into the fallback too (missing-key safety). */
const tr = (key, fallback, vars) => {
  const v = t(key, vars);
  if (v && v !== key) return v;
  let s = fallback;
  if (vars) for (const [k, val] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(val));
  return s;
};

/** Whose code asks, when it is not the app's published version; '' for a published app. */
const unpublishedWords = (request) => (request?.unpublished
  ? tr('appGrant.unpublishedNotice', 'This is not the published version of {app}. It may be a draft, for example. Anyone with the right to edit the app may have written it.', { app: request.app_name })
  : '');
const unpublishedNotice = (request) => (request?.unpublished
  ? html`<${Box} tone="edge"><${Note} kind="lead">${unpublishedWords(request)}<//><//>`
  : null);

/** The four answers about the data of the app this request is for, or null when the node gives none. */
const readDataAnswer = (requestId) => api(`/v1/app-grants/request/${encodeURIComponent(requestId)}/data-answer?lang=${encodeURIComponent(getLocale())}`)
  .then((res) => res.data?.person_answer || null)
  .catch((err) => { swallowed('app-grant: the data answer', err); return null; });

export default function AppGrant() {
  const [state, setState] = useState({ status: 'loading', request: null, error: '' });
  const [submitting, setSubmitting] = useState(false);
  const [details, setDetails] = useState(false); // exact per-scope list + checkboxes, collapsed by default
  const [selected, setSelected] = useState(() => new Set());
  const [existingGrant, setExistingGrant] = useState(null); // the grant this app already holds (manage mode)
  const [ended, setEnded] = useState(false); // the signed-in person ended this app of theirs themselves, and has given no grant since
  const [managing, setManaging] = useState(false); // the person opened the management screen from the one-press sign-in
  const [ownApp, setOwnApp] = useState(false); // server-verified: origin-bound request for the signed-in owner's own app

  const requestId = new URLSearchParams(window.location.search).get('req') || '';
  // Reactive to login: the consent popup may open with no one logged in (login_required) and the
  // user signs in right here — the session hook flips this to the consent view on success.
  const session = useSession();
  const authed = !!session;
  const focus = useHomeView(session?.owner) === 'focus';
  // The sign-in dialog opens once by itself; after that only the Log in button opens it.
  const loginOpened = useRef(false);

  async function doLogin() {
    // The dialog opens where the node opens it: on the emailed link on a node bought from the store,
    // whose buyer has no password (the auth lib's LINK_FIRST), and on the password elsewhere. It
    // opened on the link on every node until 2026-11-30, so on aimeat.io a person with a password
    // went through Create account and back to reach the field. The emailed link returns to THIS
    // page, a path of the node, which the node accepts for any account. It used to name the app,
    // which the node refuses for an app the account holds no grant for yet, so a first-time buyer
    // landed signed out (v27 P1). An app that asked for the create-account form (prompt=create) gets
    // the dialog open on it (v1.7.0).
    let prompt = '';
    let notice = '';
    try {
      const res = await api(`/v1/app-grants/request/${encodeURIComponent(requestId)}`);
      prompt = res.data?.prompt || '';
      // The dialog says it on every step when the code that asks is a draft: it covers the screen
      // under it, which says the same once the dialog is closed (v1.14.0).
      notice = unpublishedWords(res.data);
      setState((s) => (s.status === 'login' ? { ...s, request: res.data } : s));
    } catch (err) { swallowed('app-grant: the request before sign-in', err); }
    // The page's own strings go with it, so the dialog's first paint is not English (v1.10.1). An app
    // that asked for the code key field (prompt=key) gets the dialog open on it (v1.12.0).
    const i18n = tPrefix('modal.');
    const tab = prompt === 'create' ? 'register' : prompt === 'key' ? 'key' : '';
    if (!showLoginModal({ i18n, ...(tab ? { tab } : {}), ...(notice ? { notice } : {}) })) window.location.href = '/v1/profile';
  }

  // The mailed link opens in another tab and signs the person in there. That tab stores the session,
  // and this window (the popup the app is waiting on) hears it as a storage event and goes on to the
  // consent, so the code still reaches the app that holds the PKCE verifier (v1.10.0).
  useEffect(() => {
    if (authed) return undefined;
    const onStorage = (e) => {
      if (e.key !== 'aimeat_session' || !e.newValue) return;
      restoreSession()
        .then((ok) => { if (ok) document.getElementById('aimeat-modal')?.remove(); })
        .catch((err) => swallowed('app-grant: the session from the mail tab', err));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [authed]);

  useEffect(() => {
    if (!requestId) { setState({ status: 'error', error: tr('appGrant.missing', 'No authorization request.') }); return; }
    if (!authed) {
      // The person pressed Sign in inside the app to get here, so the dialog opens at once. The
      // "Log in to continue" screen stays under it for someone who closes the dialog.
      setState({ status: 'login' });
      if (!loginOpened.current) { loginOpened.current = true; doLogin(); }
      return;
    }
    let live = true;
    api(`/v1/app-grants/request/${encodeURIComponent(requestId)}`)
      .then(async (res) => {
        if (!live) return;
        // Opened from the mail: signed in now, but no app is waiting on this tab, and only the
        // window the app opened can hand it the code. Say where to go on (v1.10.0).
        if (res.data?.response_mode === 'web_message' && !window.opener) {
          setState({ status: 'returned', request: res.data });
          return;
        }
        // If this app already holds a grant, this is "manage mode": pre-check the currently granted
        // scopes and offer Revoke. Best-effort — a failed lookup just falls back to first-consent.
        let grant = null;
        let revokedByMe = false;
        try {
          const list = await api('/v1/app-grants');
          grant = (list.data?.grants || []).find((g) => g.app === res.data.app) || null;
          revokedByMe = endedByOwner(list.data, res.data.app);
        } catch (err) { swallowed('app-grant: doLogin', err); }
        if (!live) return;
        const reqScopes = (res.data.scopes || []).map((s) => s.scope);
        // The owner's OWN app (server-verified: the redirect origin is bound to exactly this app):
        // same auto-approve policy as the silent bridge — their own app never needs the trust prompt.
        // The server computes `own` independently at consent time, so this is UX, not the gate.
        // A package installed the app: somebody else's code under the owner's name, so the owner
        // sees the screen like anyone else (v1.7.0; the server never marks it own either).
        const myOwner = (getStoredGhii() || '').split('@')[0];
        // Pre-check the UNION of already-granted and now-requested scopes: an app update that added
        // a scope must surface it CHECKED — presenting it unchecked made users keep the old grant
        // without noticing (the Band Jam scope-upgrade trap).
        const granted = grant ? [...new Set([...grant.scopes, ...reqScopes])] : reqScopes;
        setExistingGrant(grant);
        setEnded(revokedByMe);
        setSelected(new Set(granted));
        setOwnApp(isOwnApp(res.data, myOwner));
        // Pass-through: when NOT explicitly managing (the gear), the owner's own app, and an app whose
        // live grant covers what it asks for, are approved with no second prompt (app-grant-auto.js).
        if (autoApproves(res.data, myOwner, grant, revokedByMe)) { setState({ status: 'autoapprove', request: res.data }); return; }
        // manage / add-scopes, or the owner's own app asking after all → the exact list + checkboxes up
        // front, so the scopes the notice calls "marked new below" are in view.
        if (grant || (isOwnApp(res.data, myOwner) && ownAppAsks(res.data, grant, revokedByMe))) setDetails(true);
        // The question is drawn with its answers, so nobody presses Connect before they are on the page.
        const dataAnswer = await readDataAnswer(requestId);
        if (!live) return;
        setState({ status: 'ready', request: res.data, dataAnswer });
      })
      .catch((e) => {
        if (!live) return;
        // A link opened from the mail after the request's ten minutes: signed in all the same.
        if (!window.opener) { setState({ status: 'returned', request: null }); return; }
        setState({ status: 'error', error: e.message || tr('appGrant.expired', 'This request has expired.') });
      });
    return () => { live = false; };
    // doLogin reads only requestId, which is listed, and loginOpened keeps it to one call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, authed]);

  // Pass-through approval (already-granted app, not managing): approve once, silently.
  useEffect(() => {
    if (state.status === 'autoapprove' && !submitting) approve();
    // eslint-disable-next-line
  }, [state.status]);

  async function revoke() {
    if (!existingGrant) return;
    setSubmitting(true);
    try {
      await api(`/v1/app-grants/${encodeURIComponent(existingGrant.grant_id)}`, { method: 'DELETE' });
      if (state.request?.response_mode === 'web_message' && window.opener) {
        window.opener.postMessage({ type: 'aimeat_app_grant', revoked: true, state: state.request.state }, state.request.app_origin);
        window.close();
        return;
      }
      window.location.href = state.request?.app_origin || '/v1/profile';
    } catch (e) {
      setState((s) => ({ ...s, status: 'error', error: e.message || 'Failed to revoke.' }));
      setSubmitting(false);
    }
  }

  function toggle(scope) {
    setSelected((prev) => { const n = new Set(prev); if (n.has(scope)) n.delete(scope); else n.add(scope); return n; });
  }

  async function approve() {
    if (selected.size === 0) return;
    setSubmitting(true);
    try {
      const res = await api('/v1/app-grants/authorize-consent', {
        method: 'POST', body: JSON.stringify({ request_id: requestId, scopes: [...selected] }),
      });
      const url = new URL(res.data.redirect_url);
      const code = url.searchParams.get('code');
      const st = url.searchParams.get('state');
      // Popup mode: hand the code back to the app (popup-opener) at its exact origin, then close.
      if (state.request?.response_mode === 'web_message' && window.opener) {
        window.opener.postMessage({ type: 'aimeat_app_grant', code, state: st }, state.request.app_origin);
        window.close();
        return;
      }
      window.location.href = res.data.redirect_url; // legacy full-redirect mode
    } catch (e) {
      setState((s) => ({ ...s, status: 'error', error: e.message || 'Failed to approve.' }));
      setSubmitting(false);
    }
  }

  function deny() {
    if (state.request?.response_mode === 'web_message' && window.opener) {
      window.opener.postMessage({ type: 'aimeat_app_grant', code: null, state: null }, state.request.app_origin);
      window.close();
      return;
    }
    const origin = state.request?.app_origin;
    window.location.href = origin || '/v1/profile';
  }

  if (state.status === 'loading' || state.status === 'autoapprove') {
    const msg = state.status === 'autoapprove' ? tr('appGrant.signingIn', 'Signing you in…') : tr('common.loading', 'Loading…');
    return html`<${AskPage} message=${msg} />`;
  }
  if (state.status === 'login') {
    // This page runs on the node's own origin, so its host is the name the login modal's crumb shows
    // and the host of config.baseUrl that the server-rendered pages call nodeName (routes/portal.ts).
    let nodeHost = '';
    try { nodeHost = new URL(getNodeUrl()).host; } catch (err) { swallowed('app-grant: nodeHost', err); }
    return html`
      <${AskPage} title=${tr('appGrant.loginTitle', 'Log in to continue')}
        doors=${html`<${Loud} onClick=${doLogin}>${tr('appGrant.loginCta', 'Log in')}<//>`}>
        ${unpublishedNotice(state.request)}
        <${Note} kind="lead">${tr('appGrant.loginBody','Log in with your account on {node}. If you use this app for the first time, you then choose what it can use. After that, you are back in the app, signed in.', { node: nodeHost })}<//>
      <//>`;
  }
  if (state.status === 'returned') {
    const appName = state.request?.app_name || '';
    const origin = state.request?.app_origin || '';
    return html`
      <${AskPage} title=${tr('appGrant.returnedTitle', 'You are signed in')}
        doors=${origin
          ? html`<${Loud} onClick=${() => { window.location.href = origin; }}>${tr('appGrant.returnedCta', 'Open {app}', { app: appName })}<//>`
          : html`<${Action} onClick=${() => { window.location.href = '/v1/profile'; }}>${tr('appGrant.returnedHome', 'Go to your account')}<//>`}>
        <${Note} kind="lead">${origin
          ? tr('appGrant.returnedBody', 'Go back to the window where you started to sign in. It goes on there by itself. If you closed it, open {app} and sign in again.', { app: appName })
          : tr('appGrant.returnedBodyNoApp', 'Go back to the app and sign in again. You do not need a new link.')}<//>
      <//>`;
  }
  if (state.status === 'error') {
    return html`
      <${AskPage} title=${tr('appGrant.errorTitle', 'Cannot grant access')}
        doors=${html`<${Action} onClick=${deny}>${tr('common.back', 'Back')}<//>`}>
        <${Note} kind="lead">${state.error}<//>
      <//>`;
  }

  const req = state.request;
  // One plain line of areas, in the order the app asked for them — the vocabulary is shared with
  // every other consent surface (consent-vocab.js), so a family renamed there is renamed here.
  const reqScopeNames = req.scopes.map((s) => s.scope);
  const summaryLine = areaLine(reqScopeNames, t);
  // What this app asks for that the live grant does not already carry. Non-empty means the screen is
  // back because the APP changed, not because the person is connecting it for the first time — and a
  // person who has approved this app before deserves to be told which of the two is happening.
  const addedScopes = existingGrant
    ? reqScopeNames.filter((s) => !grantHolds(existingGrant, s))
    : [];
  // The owner's own app asks its owner after all (app-grant-auto.js ownAppAsks): say why.
  const ownAsks = ownApp && ownAppAsks(req, existingGrant, ended);
  const icon = String(req.app_icon || '').trim();
  const iconIsUrl = /^(https?:\/\/|\/)/.test(icon);
  const monogram = (Array.from(String(req.app_name || '?').trim())[0] || '?').toUpperCase();

  // The guarantees, said as promises: each one a ticked line. Who sees the data is not one of them: it
  // differs from app to app, so the app's own answers say it (v1.15.0).
  const boundaries = boundaryLines(t).filter((line) => line !== t('consent.boundary.visibility'));
  const dataAnswer = state.dataAnswer ? html`<${AppDataAnswer} bare newTab answer=${state.dataAnswer} />` : null;
  const promises = [
    ...boundaries,
    tr('appGrant.assureKey', 'It gets its own key, never your password.'),
    // Only a bound request skips this screen next time (app-grant-auto.js).
    !existingGrant && req.origin_bound && tr('appGrant.assureNext', 'Next time it signs you in without this screen.'),
  ].filter(Boolean);

  const who = {
    // The app's own icon (an address or one sign), or the first letter of its name.
    picture: icon && iconIsUrl ? html`<img src=${icon} alt="" />` : null,
    text: icon || monogram,
    name: req.app_name,
    meta: req.app_origin,
    mark: html`<${Mark} kind="status" tone=${ownApp ? 'fine' : 'attention'}>${ownApp ? tr('appGrant.ownBadge', 'Your app') : tr('appGrant.externalBadge', 'External app')}<//>`,
  };

  // Opened to sign in, and the grant already covers what the app asks: one press, and the management
  // screen one step behind it (v1.13.0).
  if (!managing && onlyContinues(req, existingGrant)) {
    return html`
      <${AskPage} who=${who} title=${tr('appGrant.continueTitle', 'Continue to {app}', { app: req.app_name })}
        doors=${html`
          <${Action} onClick=${() => { setDetails(true); setManaging(true); }} disabled=${submitting}>${tr('appGrant.manageTitle', 'Manage this app’s access')}<//>
          <${Loud} onClick=${approve} disabled=${submitting}>${submitting ? tr('appGrant.signingIn', 'Signing you in…') : tr('appGrant.continueCta', 'Continue')}<//>`}>
        ${unpublishedNotice(req)}
        <${Note} kind="lead">${tr('appGrant.continueBody','You have already given this app the permissions it asks for. When you continue, you are signed in to the app.')}<//>
      <//>`;
  }

  return html`
    <${AskPage}
      who=${who}
      title=${existingGrant
        ? tr('appGrant.manageTitle', 'Manage this app’s access')
        : tr('appGrant.connectTitle', 'Connect {app} to your account', { app: req.app_name })}
      doors=${html`
        ${existingGrant
          ? html`<${Action} tone="danger" onClick=${revoke} disabled=${submitting}>${tr('appGrant.revoke', 'Revoke access')}<//>`
          : html`<${Action} onClick=${deny} disabled=${submitting}>${tr('appGrant.notNow', 'Not now')}<//>`}
        <${Loud} onClick=${approve} disabled=${submitting || selected.size === 0}>
          ${submitting ? tr('appGrant.approving', 'Allowing…') : (existingGrant ? tr('appGrant.saveCta', 'Save changes') : tr('appGrant.connectCta', 'Connect'))}
        <//>`}>
      ${unpublishedNotice(req)}
      ${!existingGrant && !focus && html`<${Note} kind="lead">${tr('consent.priming.appGrant', '{app} is asking to use part of your AIMEAT account.', { app: req.app_name })}<//>`}
      ${ownAsks
        ? html`<${Box} tone="edge"><${Note} kind="lead">${req.published_by_other
          ? tr('appGrant.publisherNotice', 'This version of your app was published by {who}, who may publish it for you. It asks for permissions you have not given it, marked new below. Nothing changes until you allow them.', { who: req.published_by_other.startsWith('erased:') ? tr('appGrant.deletedAccount', 'a deleted account') : req.published_by_other })
          : !existingGrant ? tr('appGrant.endedNotice', 'You took away all permissions of this app. It asks for them again. When you allow them, the app next signs you in without this question.')
          : tr('appGrant.narrowedNotice', 'You took permissions away from this app by hand. It asks for them again, marked new below. Nothing changes until you allow them.')}<//><//>`
        : addedScopes.length > 0 && html`<${Box} tone="edge"><${Note} kind="lead">${tr(
          'appGrant.updatedNotice',
          'This app has been updated and now asks for new permissions. Approve them to keep using the app.',
        )}<//><//>`}
      ${req.app_description && html`<${Note} kind="lead">${req.app_description}<//>`}
      ${focus ? dataAnswer : null}

      <${Box} tone="dim"><b>${tr('appGrant.worksWith', 'Works with:')}</b> ${summaryLine}<//>
      <${Action} small expanded=${details} onClick=${() => setDetails((v) => !v)}>
        ${details
          ? tr('appGrant.hideDetails', 'Hide the exact permissions')
          : tr('appGrant.showDetails', 'Show the exact permissions ({n})', { n: req.scopes.length })}
      <//>

      ${details && html`
        <${Stack} list gap="small" above="small">
          ${req.scopes.map((s) => html`
            <${Box} key=${s.scope} tone="row" packed>
              <${Check} checked=${selected.has(s.scope)} onChange=${() => toggle(s.scope)} ariaLabel=${s.scope}
                hint=${html`<${Code}>${s.scope}<//>`}>
                ${scopeSentence(s.scope, t, s.description)}
                ${(existingGrant ? !grantHolds(existingGrant, s.scope) : ownAsks && !!req.published_by_other) && html` <${Mark} tone="coral">${tr('appGrant.newScope', 'new')}<//>`}
              <//>
            <//>`)}
        <//>
        <${Note}>${tr('appGrant.subsetHint', 'Uncheck anything you would rather not give. The app gets exactly what stays checked.')}<//>`}

      ${focus ? null : dataAnswer}
      <${Space} above="medium">
        <${List} cols="mark-name" keepCols small>
          ${promises.map((line) => html`<${Row} key=${line}><${Tick} bare state="done" /><${Cell}>${line}<//><//>`)}
        <//>
      <//>
    <//>`;
}
