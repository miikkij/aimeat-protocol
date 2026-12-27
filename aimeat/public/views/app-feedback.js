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
 *   The page is an inner page: SettingsPage, Section and List with data and no class of its own,
 *   so the node's theme (Selkeä by default) draws it like every other inner page (Jouni, 2026-12-13).
 * @structure parseFeedbackPath · prefilledText · contextNow · statusMark · FeedbackItem · default export AppFeedback
 * @usage routed at /v1/feedback/<owner>/<file> by spa.html; served by routes/portal.ts
 * @version-history
 *   v1.2.0 -- 2026-12-27 -- The form starts with the words an app's own feedback panel sent along (`#text=`).
 *   v1.1.0 -- 2026-12-13 -- Built from the inner-page components in place of the showroom parts, and
 *     css/views/app-feedback.css removed, so the theme's look reaches the page.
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
import { PageFrame } from '/components/PageFrame.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { Section } from '/components/Section.js';
import { AskPage } from '/components/AskPage.js';
import { List, Row, Name, Doors } from '/components/List.js';
import { Mark, Code } from '/components/Mark.js';
import { Choice } from '/components/Choice.js';
import { TextArea } from '/components/TextField.js';
import { Check } from '/components/Check.js';
import { Note } from '/components/Note.js';
import { Action, Actions, Loud } from '/components/Action.js';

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

/** The words an app's own feedback panel sent along in the address, as `#text=…`; '' when there are none. */
export function prefilledText(hash) {
  const m = /^#text=(.*)$/s.exec(String(hash || ''));
  if (!m) return '';
  try { return decodeURIComponent(m[1]).slice(0, 4000); }
  catch (err) { swallowed('app-feedback: prefilled text', err); return ''; }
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

/** Where an item stands as a status mark: fixed is fine, working wants a look, declined is off. */
export function statusMark(status, words) {
  const tone = status === 'fixed' ? 'fine' : status === 'working' ? 'attention' : status === 'declined' || status === 'duplicate' ? 'off' : undefined;
  return html`<${Mark} kind="status" tone=${tone}>${words}<//>`;
}

/** One item the reader gave: kind, words, where it stands, the author's answer. */
function FeedbackItem({ item, onWithdraw }) {
  const status = item.status === 'fixed' && item.fix_pending ? 'fixPending' : item.status;
  const reply = item.reply ? html`<${Note} kind="quiet"><b>${tr('authorSays')}</b> ${item.reply}<//>` : null;
  return html`
    <${Row} below=${reply}>
      <${Name} tag=${statusMark(item.status, tr(`status.${status}`, { version: item.fixed_version ?? '' }))}
        meta=${date(item.at)} desc=${item.text}>${t(`appFeedback.kind.${item.kind}`)}<//>
      <${Doors}>
        ${item.thread ? html`<${Action} small href=${item.thread}>${tr('openThread')}<//>` : null}
        ${item.open ? html`<${Action} small onClick=${() => onWithdraw(item)}>${tr('withdraw')}<//>` : null}
      <//>
    <//>`;
}

export default function AppFeedback({ navigate }) {
  const where = parseFeedbackPath(typeof window !== 'undefined' ? window.location.pathname : '');
  const [state, setState] = useState(null);
  const [failed, setFailed] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [kind, setKind] = useState('bug');
  const [text, setText] = useState(() => prefilledText(typeof window !== 'undefined' ? window.location.hash : ''));
  const [withContext, setWithContext] = useState(true);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState(null);
  const [aiOpen, setAiOpen] = useState(false);

  // The words are in the form now: they leave the address, so the browser's history does not keep them.
  useEffect(() => {
    if (/^#text=/.test(window.location.hash)) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, []);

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
    if (e && e.preventDefault) e.preventDefault();
    const back = () => { setSignedIn(true); };
    if (!showLoginModal({ tab, onLogin: back })) navigate('/v1/portal');
  };

  if (failed) {
    return html`<${AskPage} tag=${html`<${Mark} tone="coral">${tr('kicker')}<//>`} title=${tr('missingTitle')}
      doors=${html`<${Actions}><${Action} href="/v1/appcat">${tr('toCatalog')}<//><//>`}>
      <${Note} kind="lead">${tr('missing')}<//>
    <//>`;
  }
  if (!state) return html`<${PageFrame} loading><${Note} kind="loading" /><//>`;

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

  const mine = signedIn && state.items ? state.items : [];

  const form = signedIn ? html`
      <${Choice} label=${tr('kindLabel')} value=${kind} onChange=${setKind}
        options=${KINDS.map((k) => [k, t(`appFeedback.kind.${k}`)])} />
      <${TextArea} label=${tr('textLabel')} rows=${6} value=${text} onInput=${setText} maxLength=${4000}
        hint=${tr(`textHint.${kind}`)} onSend=${send} />
      ${ctxLines.length ? html`
        <${Check} checked=${withContext} onChange=${setWithContext}>${tr('ctxCheck')}<//>
        <${Code} block>${ctxLines.join('\n')}<//>` : null}
      <${Actions}>
        <${Loud} control onClick=${send} disabled=${sending}>${sending ? tr('sending') : tr('send')}<//>
      <//>
      ${message ? html`<${Note} kind="message" error=${message.error}>${message.text}
        ${message.thread ? html` <a href=${message.thread}>${tr('openThread')}</a>` : null}<//>` : null}
      <${Note} kind="hint">${tr('where')}<//>` : html`
      <${Note}>${tr('signInFirst')}<//>
      <${Actions}>
        <${Loud} control onClick=${signIn('signin')}>${tr('signIn')}<//>
        <${Action} onClick=${signIn('register')}>${tr('create')}<//>
      <//>`;

  return html`<${PageFrame}>
    <${SettingsPage} name="app-feedback"
      label=${tr('kicker')}
      title=${name}
      desc=${state.takes_feedback ? tr('lead') : tr('off')}
      actions=${html`<${Actions}><${Action} small href=${appUrl}>${tr('openApp')}<//><//>`}>
      ${state.takes_feedback ? html`
        <${Section} first id="afb-write" num="01" title=${`${tr('writeTitle1')} ${tr('writeTitle2')}`}>${form}<//>
        <${Section} fold id="afb-ai" num="02" title=${tr('aiFold')} open=${aiOpen} onToggle=${() => setAiOpen(!aiOpen)}>
          <${Note}>${tr('mcpText')}<//>
          <${PromptCard} label=${tr('mcpLabel')} prompt=${mcpPrompt} copyLabel=${tr('copy')} quiet=${true} />
          <${Note}>${tr('chatText')}<//>
          <${PromptCard} label=${tr('chatLabel')} prompt=${chatPrompt} copyLabel=${tr('copy')} quiet=${true} />
        <//>` : null}
      ${mine.length ? html`
        <${Section} id="afb-mine" num="03" first=${!state.takes_feedback} title=${`${tr('mineTitle1')} ${tr('mineTitle2')}`} count=${mine.length}>
          <${List} cols="name-doors">
            ${mine.map((item) => html`<${FeedbackItem} key=${item.id} item=${item} onWithdraw=${withdraw} />`)}
          <//>
        <//>` : null}
    <//>
  <//>`;
}
