/**
 * @file app-feedback.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Give feedback on one app (/v1/feedback/<owner>/<file>): the person writes to the app's
 *   author, sees what goes with their words, and reads what the author did with what they gave
 *   before. The served app's feedback mark opens this page in a new tab (utils/app-feedback-badge.ts),
 *   with the page the person was on as `?from=`. Jouni, 2026-12-12: feedback goes straight to the
 *   author, and the answer comes back to the person's Messages.
 *
 *   ONE SOURCE. GET /v1/apps/<owner>/<file>/feedback answers whether the app takes feedback and the
 *   items this reader gave; POST to the same address sends, DELETE .../feedback/<id> withdraws. The
 *   node decides who may do what; this page only shows the answer.
 *
 *   SIGNING IN IS REQUIRED to send, because without an account no answer can come back. A visitor
 *   who is not signed in sees the sign-in buttons where the form would be.
 *
 *   THE AI PATH. An AI connected over MCP gives feedback with aimeat_app_feedback_send; the page
 *   offers the prompt for it, and a second prompt for an AI that cannot connect, which helps the
 *   person write the feedback they then paste into the form.
 *
 *   The page wears the showroom face of the connect story (build-story.css, the ld-sh-* parts), like
 *   the "Use with your AI" page; its own sheet, css/views/app-feedback.css (afb- prefix), lays out the
 *   form and the list and nothing more.
 * @structure parseFeedbackPath · contextNow · FeedbackItem · default export AppFeedback
 * @usage routed at /v1/feedback/<owner>/<file> by spa.html; served by routes/portal.ts
 * @version-history
 *   v1.0.0 -- 2026-12-12 -- Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t, getLocale } from '/js/i18n.js';
import { showLoginModal, getSession } from '/js/services/auth.js';
import { apiGet, apiPost, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { date } from '/js/format.js';
import { PromptCard } from '/components/PromptCard.js';
import { Collapsible } from '/components/Collapsible.js';
import { Choice } from '/components/Choice.js';
import { TextArea } from '/components/TextField.js';
import { Check } from '/components/Check.js';
import { Note } from '/components/Note.js';
import { Action, Loud } from '/components/Action.js';

const html = htm.bind(h);
const tr = (key, vars) => t(`appFeedback.page.${key}`, vars);
const KINDS = ['bug', 'wish', 'question', 'praise'];

/** `/v1/feedback/<owner>/<file>` → { owner, file }, or null. */
export function parseFeedbackPath(pathname) {
  const m = /^\/v1\/feedback\/([^/]+)\/([^/]+)\/?$/.exec(pathname || '');
  if (!m) return null;
  try { return { owner: decodeURIComponent(m[1]), file: decodeURIComponent(m[2]) }; }
  catch (err) { swallowed('app-feedback: path', err); return null; }
}

/** The browser in a few words, for the author: "Firefox 133 on Windows". */
function browserWords(ua) {
  const s = String(ua || '');
  /** @type {Array<{ label: string, re: RegExp }>} */
  const known = [
    { label: 'Edge', re: /Edg\/(\d+)/ }, { label: 'Firefox', re: /Firefox\/(\d+)/ },
    { label: 'Chrome', re: /Chrome\/(\d+)/ }, { label: 'Safari', re: /Version\/(\d+).*Safari/ },
  ];
  let name = '';
  for (const { label, re } of known) {
    const m = re.exec(s);
    if (m) { name = `${label} ${m[1]}`; break; }
  }
  const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad/.test(s) ? 'iOS'
    : /Mac OS X/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : '';
  return [name, os].filter(Boolean).join(', ');
}

/** What goes with the words: the live version, where the person was, their language and browser. */
export function contextNow(version) {
  const from = new URLSearchParams(window.location.search).get('from') || '';
  const ctx = {};
  if (Number.isInteger(version) && version > 0) ctx.version = version;
  if (from) ctx.view = from.slice(0, 300);
  const lang = getLocale && getLocale();
  if (lang) ctx.lang = lang;
  const browser = browserWords(navigator.userAgent);
  if (browser) ctx.browser = browser;
  return ctx;
}

/** One item the reader gave: kind, words, where it stands, the author's answer. */
function FeedbackItem({ item, onWithdraw }) {
  const status = item.status === 'fixed' && item.fix_pending ? 'fixPending' : item.status;
  return html`
    <li class="afb-item">
      <div class="afb-item-head">
        <span class="afb-kind">${t(`appFeedback.kind.${item.kind}`)}</span>
        <span class="afb-status afb-status--${item.status}">${tr(`status.${status}`, { version: item.fixed_version ?? '' })}</span>
        <span class="afb-date">${date(item.at)}</span>
      </div>
      <p class="afb-text">${item.text}</p>
      ${item.reply ? html`<p class="afb-reply"><b>${tr('authorSays')}</b> ${item.reply}</p>` : null}
      <div class="afb-item-actions">
        ${item.thread ? html`<a class="showroom-door" href=${item.thread}>${tr('openThread')}</a>` : null}
        ${item.open ? html`<${Action} small onClick=${() => onWithdraw(item)}>${tr('withdraw')}<//>` : null}
      </div>
    </li>`;
}

export default function AppFeedback({ navigate }) {
  const where = parseFeedbackPath(typeof window !== 'undefined' ? window.location.pathname : '');
  const [state, setState] = useState(null);
  const [failed, setFailed] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [kind, setKind] = useState('bug');
  const [text, setText] = useState('');
  const [withContext, setWithContext] = useState(true);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState(null);
  const [aiOpen, setAiOpen] = useState(false);

  useEffect(() => {
    const read = () => { try { setSignedIn(!!getSession()); } catch (err) { swallowed('app-feedback: session', err); } };
    read();
    // A sign-in from the page header changes the session without this page asking for it.
    window.addEventListener('aimeat-auth-change', read);
    return () => window.removeEventListener('aimeat-auth-change', read);
  }, []);

  const path = where ? `/v1/apps/${encodeURIComponent(where.owner)}/${encodeURIComponent(where.file)}/feedback` : '';
  // The page lists what this person gave, also when they build the app and could read every item.
  const readPath = `${path}?mine=1`;
  const load = () => {
    if (!where) { setFailed(true); return; }
    const read = signedIn ? apiGet(readPath) : fetch(readPath).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`feedback ${r.status}`))));
    read.then((b) => setState((b && b.data) || null)).catch((err) => { swallowed('app-feedback: read', err); setFailed(true); });
  };
  useEffect(load, [signedIn, path]); // eslint-disable-line react-hooks/exhaustive-deps

  const signIn = (tab) => (e) => {
    e.preventDefault();
    const back = () => { setSignedIn(true); };
    if (!showLoginModal({ tab, onLogin: back })) navigate('/v1/portal');
  };

  if (failed) {
    return html`
      <div class="ld bs afb">
        <section class="bs-head afb-head"><div class="bs-head-copy">
          <h1 class="bs-title"><span>${tr('missingTitle')}</span></h1>
          <p class="bs-lead">${tr('missing')}</p>
          <a class="ld-sh-door showroom-door" href="/v1/appcat">${tr('toCatalog')}</a>
        </div></section>
      </div>`;
  }
  if (!state) return html`<div class="ld bs afb"><p class="bs-lead afb-wait">${tr('loading')}</p></div>`;

  const name = state.name || where.file;
  const appUrl = `/v1/apps/${encodeURIComponent(where.owner)}/${encodeURIComponent(where.file)}?mode=inline`;
  const ctx = contextNow(state.app_version);
  const appRef = `${where.owner}/${String(where.file).replace(/\.html?$/i, '')}`;

  const send = async () => {
    if (text.trim().length < 3) { setMessage({ error: true, text: tr('tooShort') }); return; }
    setSending(true); setMessage(null);
    try {
      const body = await apiPost(path, { kind, text: text.trim(), ...(withContext ? { context: ctx } : {}) });
      const sent = body && body.data && body.data.feedback;
      setText('');
      setMessage({ error: false, text: tr('sent'), thread: sent && sent.thread });
      load();
    } catch (err) {
      setMessage({ error: true, text: (err && err.message) || tr('notSent') });
    } finally { setSending(false); }
  };

  const withdraw = async (item) => {
    if (!window.confirm(tr('withdrawConfirm'))) return;
    try { await apiDelete(`${path}/${encodeURIComponent(item.id)}`); setMessage(null); load(); }
    catch (err) { setMessage({ error: true, text: (err && err.message) || tr('notSent') }); }
  };

  const ctxLines = [
    ctx.version ? tr('ctxVersion', { version: ctx.version }) : null,
    ctx.view ? tr('ctxView', { view: ctx.view }) : null,
    ctx.lang ? tr('ctxLang', { lang: ctx.lang }) : null,
    ctx.browser ? tr('ctxBrowser', { browser: ctx.browser }) : null,
  ].filter(Boolean);

  const mcpPrompt = tr('mcpPrompt', { app: appRef });
  const chatPrompt = tr('chatPrompt', { name });

  return html`
    <div class="ld bs afb">
      <section class="bs-head afb-head">
        <div class="bs-head-copy">
          <span class="ld-sh-kicker">${tr('kicker')}</span>
          <h1 class="bs-title"><span>${tr('title1')}</span><span>${name}</span></h1>
          <p class="bs-lead">${state.takes_feedback ? tr('lead') : tr('off')}</p>
          <a class="ld-sh-door showroom-door" href=${appUrl}>${tr('openApp')}</a>
        </div>
      </section>

      ${state.takes_feedback ? html`
        <section class="bs-beat afb-step poster-row--thing" id="afb-write">
          <div class="bs-beat-copy">
            <h2 class="ld-sh-h2"><span>${tr('writeTitle1')}</span><span class="ld-sh-accent">${tr('writeTitle2')}</span></h2>
            ${signedIn ? html`
              <${Choice} label=${tr('kindLabel')} value=${kind} onChange=${setKind}
                options=${KINDS.map((k) => [k, t(`appFeedback.kind.${k}`)])} />
              <${TextArea} label=${tr('textLabel')} rows=${6} value=${text} onInput=${setText} maxLength=${4000}
                hint=${tr(`textHint.${kind}`)} onSend=${send} />
              ${ctxLines.length ? html`
                <div class="afb-ctx">
                  <${Check} checked=${withContext} onChange=${setWithContext}>${tr('ctxCheck')}<//>
                  <ul class="afb-ctx-list">${ctxLines.map((l) => html`<li>${l}</li>`)}</ul>
                </div>` : null}
              <div class="cs-door-actions">
                <${Loud} onClick=${send} disabled=${sending}>${sending ? tr('sending') : tr('send')}<//>
              </div>
              ${message ? html`<${Note} kind="message" error=${message.error}>${message.text}
                ${message.thread ? html` <a href=${message.thread}>${tr('openThread')}</a>` : null}<//>` : null}
              <p class="ld-sh-text afb-small">${tr('where')}</p>
            ` : html`
              <p class="ld-sh-text">${tr('signInFirst')}</p>
              <div class="cs-door-actions">
                <a class="ld-sh-btn showroom-slab ld-sh-btn--hot showroom-slab--hot" href="/v1/portal" onClick=${signIn('signin')}>${tr('signIn')}</a>
                <a class="ld-sh-door showroom-door" href="/v1/portal" onClick=${signIn('register')}>${tr('create')}</a>
              </div>`}
          </div>
        </section>

        <section class="bs-beat afb-step poster-row--thing" id="afb-ai">
          <div class="bs-beat-copy">
            <${Collapsible} title=${tr('aiFold')} open=${aiOpen} onToggle=${() => setAiOpen(!aiOpen)}>
              <p class="ld-sh-text">${tr('mcpText')}</p>
              <${PromptCard} label=${tr('mcpLabel')} prompt=${mcpPrompt} copyLabel=${tr('copy')} quiet=${true} />
              <p class="ld-sh-text">${tr('chatText')}</p>
              <${PromptCard} label=${tr('chatLabel')} prompt=${chatPrompt} copyLabel=${tr('copy')} quiet=${true} />
            <//>
          </div>
        </section>` : null}

      ${signedIn && state.items && state.items.length ? html`
        <section class="bs-beat afb-step poster-row--thing" id="afb-mine">
          <div class="bs-beat-copy">
            <h2 class="ld-sh-h2"><span>${tr('mineTitle1')}</span><span class="ld-sh-accent">${tr('mineTitle2')}</span></h2>
            <ul class="afb-list">${state.items.map((item) => html`<${FeedbackItem} key=${item.id} item=${item} onWithdraw=${withdraw} />`)}</ul>
          </div>
        </section>` : null}
    </div>`;
}
