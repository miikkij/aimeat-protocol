/**
 * @file public/views/app-open.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Opening an app, a welcome page or a company front page that needs a sign-in (plan
 *   doc-mvcn6c7e4e5q, V2.2 and V3.10). The app origin, the portfolio origin, the company origin and the
 *   apex app read send a browser here when what it opened opens only for signed-in people or for one
 *   organism's members (an app's `open_to`, a page's `access`, or the node's signed-in content access).
 *   This page holds the session the page load could not carry: it signs the person in when needed,
 *   asks the open route with the session, and goes to the address that answers, which carries a
 *   short-lived grant the origin verifies. Three targets, one per query parameter:
 *
 *     ?app=<owner>/<file>   POST /v1/apps/:owner/:filename/open   (an access code is asked for here too)
 *     ?portfolio=<user>     POST /v1/portfolio/:username/open
 *     ?company=<id>         POST /v1/companies/:id/open
 *
 *   Same page shape as the app-grant page (components/AskPage.js).
 * @structure targetOf() · withHash() · AppOpen()
 * @usage '/v1/app-open': () => import('/views/app-open.js' + B)   // spa.html ROUTES
 * @version-history
 *   v1.4.1 — 2027-01-02 — The `#…` part of the opened link goes along to the app or page, so a link to one
 *     view (a notification's `#task/…`) opens that view also on a first open.
 *   v1.4.0 — 2026-11-19 — An e-mail invitation into the shared place is told too: the state carries
 *     `invite_url`, and the button opens the invitation instead of the notifications.
 *   v1.3.0 — 2026-11-12 — A person the target refuses because it is opened to one shared place's
 *     members asks for access here (GET and POST …/access-request, beside each open route): a
 *     message and a button when a request can be made, the day it was asked while it waits, the day
 *     a new one is taken after a decline, and the old words when the owner takes no requests. While
 *     a request waits the page holds the live stream and opens the target when it is approved.
 *   v1.2.0 — 2026-10-18 — A refusal in words of the page language: NOT_FOUND says the page's own
 *     "cannot be opened", and SIGN_IN_REQUIRED (a session that ran out on the way) asks for the sign-in
 *     again. The denial names a shared place, the word a person reads for an organism.
 *   v1.1.0 — 2026-10-18 — Also opens a welcome page (?portfolio=) and a company front page (?company=),
 *     with page wording (appOpen.page.*); a page has no access code (V3.10).
 *   v1.0.0 — 2026-10-17 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { api } from '/js/api.js';
import { showLoginModal, getNodeUrl, getSession } from '/js/services/auth.js';
import { useSession } from '/js/use-session.js';
import { swallowed } from '/js/swallowed.js';
import { date as fmtDate } from '/js/format.js';
import { relayLiveUpdates } from '/lib/live-updates.js';
import { AskPage } from '/components/AskPage.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { TextField, TextArea } from '/components/TextField.js';

const html = htm.bind(h);
const tr = (key, fallback, vars) => {
  const v = t(key, vars);
  if (v && v !== key) return v;
  let s = fallback;
  if (vars) for (const [k, val] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(val));
  return s;
};

/**
 * What the address names: the open route to ask, and whether it is a page (page wording, no access
 * code). Null when it names nothing usable.
 */
function targetOf(params) {
  const app = params.get('app') || '';
  const slash = app.indexOf('/');
  if (slash > 0 && slash < app.length - 1) {
    return { route: `/v1/apps/${encodeURIComponent(app.slice(0, slash))}/${encodeURIComponent(app.slice(slash + 1))}/open`, page: false };
  }
  const portfolio = params.get('portfolio') || '';
  if (portfolio) return { route: `/v1/portfolio/${encodeURIComponent(portfolio)}/open`, page: true };
  const company = params.get('company') || '';
  if (company) return { route: `/v1/companies/${encodeURIComponent(company)}/open`, page: true };
  return null;
}

/**
 * The address the node answered, with the `#…` part this page was opened with. That part says which
 * view of the app the link names (`#task/12`). The browser keeps it over the redirect that brings a
 * person here and never sends it to the node, so the answered address cannot hold it.
 */
function withHash(url) {
  const hash = window.location.hash;
  return hash && !url.includes('#') ? url + hash : url;
}

export default function AppOpen() {
  const search = window.location.search;
  const target = targetOf(new URLSearchParams(search));
  const route = target ? target.route : '';
  const isPage = !!target && target.page;
  // The page wording sits under appOpen.page.*; the shared strings (sign-in button, code form) stay under appOpen.*.
  const w = (key, appFallback, pageFallback, vars) => (isPage
    ? tr(`appOpen.page.${key}`, pageFallback, vars)
    : tr(`appOpen.${key}`, appFallback, vars));
  const session = useSession();
  const authed = !!session;
  const loginOpened = useRef(false);
  const [state, setState] = useState({ status: 'loading', error: '' });
  const [code, setCode] = useState('');
  // The refused person's access request (GET …/access-request): null until it has answered.
  const requestRoute = route.replace(/\/open$/, '/access-request');
  const [request, setRequest] = useState(null);
  const [message, setMessage] = useState('');
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState('');

  function doLogin() {
    // Back to this page after signing in, so the app or page opens without a second click.
    if (!showLoginModal({ redirect: window.location.href })) window.location.href = '/v1/profile';
  }

  async function open(withCode) {
    setState({ status: 'loading', error: '' });
    try {
      const res = await api(route, {
        method: 'POST', body: JSON.stringify(withCode ? { code: withCode } : {}),
      });
      window.location.replace(withHash(res.data.url));
    } catch (e) {
      const codeName = e?.response?.error?.code || e?.code || '';
      if (codeName === 'ACCESS_CODE_REQUIRED' && !isPage) { setState({ status: 'code', error: withCode ? tr('appOpen.codeWrong', 'That code does not open this app.') : '' }); return; }
      if (codeName === 'ACCESS_DENIED') { setState({ status: 'denied', error: '' }); loadRequest(); return; }
      // The session ran out between the page load and this call: the same sign-in as a visitor's.
      if (codeName === 'SIGN_IN_REQUIRED' || e?.status === 401) { setState({ status: 'login', error: '' }); return; }
      const notFound = w('notFound', 'This app cannot be opened.', 'This page cannot be opened.');
      setState({ status: 'error', error: codeName === 'NOT_FOUND' ? notFound : (e?.message || notFound) });
    }
  }

  /** What the refused person may do: ask, wait for the answer, or nothing (the owner takes no requests). */
  async function loadRequest() {
    try {
      const res = await api(requestRoute);
      setRequest(res.data || { requestable: false, state: 'none' });
    } catch (err) {
      swallowed('app-open: access request state', err);
      setRequest({ requestable: false, state: 'none' });
    }
  }

  async function ask() {
    setAsking(true);
    setAskError('');
    try {
      const res = await api(requestRoute, { method: 'POST', body: JSON.stringify(message.trim() ? { message: message.trim() } : {}) });
      setRequest({ requestable: false, state: 'pending', asked_at: res.data?.asked_at || new Date().toISOString() });
    } catch (e) {
      const codeName = e?.response?.error?.code || e?.code || '';
      // Decided or asked meanwhile (another tab, the person's AI): show what the node says now.
      if (codeName === 'ALREADY_OPEN') { open('').catch((err) => swallowed('app-open: open', err)); return; }
      if (['ALREADY_PENDING', 'ASKED_RECENTLY', 'REQUESTS_OFF', 'NOT_REQUESTABLE', 'ALREADY_INVITED'].includes(codeName)) { await loadRequest(); return; }
      setAskError(tr('appOpen.requestFailed', 'The request could not be sent. Try again.'));
    } finally { setAsking(false); }
  }

  // While a request waits, the page opens the stream and tries the open route again when the node
  // says something changed: an approval then opens the app here with no reload. Nothing is polled.
  const waiting = state.status === 'denied' && request?.state === 'pending';
  useEffect(() => (session && waiting ? relayLiveUpdates(() => getSession()?.jwt) : undefined), [session, waiting]);
  useEffect(() => {
    if (!waiting) return undefined;
    const retry = async (ev) => {
      const domains = ev?.detail?.domains;
      if (Array.isArray(domains) && !domains.includes('notifications') && !domains.includes('organisms')) return;
      try {
        const res = await api(route, { method: 'POST', body: '{}' });
        window.location.replace(withHash(res.data.url));
      } catch (err) {
        // Still refused: a decline shows its own words, anything else leaves the page as it is.
        if ((err?.response?.error?.code || err?.code) === 'ACCESS_DENIED') loadRequest();
      }
    };
    window.addEventListener('aimeat-live-update', retry);
    return () => window.removeEventListener('aimeat-live-update', retry);
    // retry() reads only the route, which is listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, route]);

  useEffect(() => {
    if (!route) { setState({ status: 'error', error: tr('appOpen.missing', 'No app was named.') }); return; }
    if (!authed) {
      setState({ status: 'login', error: '' });
      if (!loginOpened.current) { loginOpened.current = true; doLogin(); }
      return;
    }
    open('').catch((err) => swallowed('app-open: open', err));
    // open() and doLogin() read only the route and the session, which are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed, route]);

  if (state.status === 'loading') return html`<${AskPage} message=${w('opening', 'Opening the app…', 'Opening the page…')} />`;

  if (state.status === 'login') {
    let nodeHost = '';
    try { nodeHost = new URL(getNodeUrl()).host; } catch (err) { swallowed('app-open: nodeHost', err); }
    return html`
      <${AskPage} title=${w('loginTitle', 'Sign in to open this app', 'Sign in to open this page')}
        doors=${html`<${Loud} onClick=${doLogin}>${tr('appOpen.loginCta', 'Sign in')}<//>`}>
        <${Note} kind="lead">${w('loginBody',
          'This app opens for people signed in to {node}. Sign in, and the app opens right after.',
          'This page opens for people signed in to {node}. Sign in, and the page opens right after.',
          { node: nodeHost })}<//>
      <//>`;
  }

  if (state.status === 'code') {
    return html`
      <${AskPage} title=${tr('appOpen.codeTitle', 'This app asks for a code')}
        doors=${html`<${Loud} onClick=${() => open(code)} disabled=${!code}>${tr('appOpen.codeCta', 'Open')}<//>`}>
        <${Note} kind="lead">${tr('appOpen.codeBody', 'Its owner gave the people who may open it a code. Type it here.')}<//>
        <${TextField} secret label=${tr('appOpen.codeLabel', 'Access code')} value=${code} onInput=${setCode} onEnter=${() => code && open(code)} message=${state.error} />
      <//>`;
  }

  if (state.status === 'denied') {
    const back = html`<${Action} onClick=${() => { window.location.href = '/v1/home'; }}>${tr('common.back', 'Back')}<//>`;
    const deniedTitle = w('deniedTitle', 'This app is not open to you', 'This page is not open to you');
    // The request state has not answered yet: the page says nothing it may have to take back.
    if (!request) return html`<${AskPage} message=${w('opening', 'Opening the app…', 'Opening the page…')} />`;
    if (request.state === 'pending') {
      return html`
        <${AskPage} title=${w('pendingTitle', 'Your request waits for an answer', 'Your request waits for an answer')} doors=${back}>
          <${Note} kind="lead">${w('pendingBody',
            'You asked for access on {date}. You get a notification when it is decided, and after an approval this app opens for you.',
            'You asked for access on {date}. You get a notification when it is decided, and after an approval this page opens for you.',
            { date: fmtDate(request.asked_at) })}<//>
        <//>`;
    }
    if (request.state === 'declined') {
      return html`
        <${AskPage} title=${deniedTitle} doors=${back}>
          <${Note} kind="lead">${w('declinedBody',
            'Your request for access was declined. You can ask again after {date}.',
            'Your request for access was declined. You can ask again after {date}.',
            { date: fmtDate(request.ask_again_at) })}<//>
        <//>`;
    }
    if (request.state === 'invited' && request.invite_url) {
      // An e-mail invitation: the node knows its in-app address, so the button opens it.
      return html`
        <${AskPage} title=${deniedTitle}
          doors=${html`<${Loud} onClick=${() => { window.location.href = request.invite_url; }}>${tr('appOpen.invitedEmailCta', 'Open the invitation')}<//>${back}`}>
          <${Note} kind="lead">${w('invitedEmailBody',
            'You were invited by e-mail on {date}. Open the invitation and accept it, and this app opens for you.',
            'You were invited by e-mail on {date}. Open the invitation and accept it, and this page opens for you.',
            { date: fmtDate(request.asked_at) })}<//>
        <//>`;
    }
    if (request.state === 'invited') {
      return html`
        <${AskPage} title=${deniedTitle}
          doors=${html`<${Loud} onClick=${() => { window.location.href = '/v1/profile?tab=notifications'; }}>${tr('appOpen.invitedCta', 'Open notifications')}<//>${back}`}>
          <${Note} kind="lead">${w('invitedBody',
            'An invitation waits in your notifications. Accept it, and this app opens for you.',
            'An invitation waits in your notifications. Accept it, and this page opens for you.')}<//>
        <//>`;
    }
    if (request.requestable) {
      return html`
        <${AskPage} title=${deniedTitle}
          doors=${html`<${Loud} onClick=${ask} disabled=${asking}>${tr('appOpen.requestCta', 'Ask for access')}<//>${back}`}>
          <${Note} kind="lead">${w('requestBody',
            'Its owner opened it to the members of one shared place. You can ask for access here. The people who decide get your request, and you get a notification when they answer.',
            'Its owner opened it to the members of one shared place. You can ask for access here. The people who decide get your request, and you get a notification when they answer.')}<//>
          <${TextArea} label=${tr('appOpen.requestMessageLabel', 'Message to them (optional)')} rows=${3} maxLength=${1000}
            value=${message} onInput=${setMessage} message=${askError} />
        <//>`;
    }
    return html`
      <${AskPage} title=${deniedTitle} doors=${back}>
        <${Note} kind="lead">${w('deniedBody',
          'Its owner opened it to the members of one shared place. Ask the owner to add you, and open it again.',
          'Its owner opened it to the members of one shared place. Ask the owner to add you, and open it again.')}<//>
      <//>`;
  }

  return html`
    <${AskPage} title=${w('errorTitle', 'The app does not open', 'The page does not open')}
      doors=${html`<${Action} onClick=${() => { window.location.href = '/v1/home'; }}>${tr('common.back', 'Back')}<//>`}>
      <${Note} kind="lead">${state.error}<//>
    <//>`;
}
