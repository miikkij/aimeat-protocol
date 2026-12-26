/**
 * @file extension-allow.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person allows an extension to keep data about them in their own memory and to read
 *   the records and files it names, at /v1/extension-allow?extension=<name>. The refusal an
 *   extension's call met names this address (PERSON_PERMISSION), and the Data Wallet links here. The
 *   page reads the question from the node (GET /v1/extension-permissions/:extension), never from its
 *   own address, so a link someone else wrote cannot put words in it: who installed the extension,
 *   what it asks for and why are the ones the node holds.
 *
 *   Each thing asked for is one check line with its reason. On the first question they start ticked, as
 *   on the app consent page (app-grant.js), and the person leaves out what they do not want. When a
 *   part is allowed already, the ticks say what is allowed now. Allow is PUT with exactly
 *   the ticked ones and the digest of the question the person read; the node refuses it with
 *   ASK_CHANGED when the extension asks for something else by then. Only the account holder answers,
 *   signed in themselves. "Don't allow" stores nothing: nothing was allowed before it either.
 * @structure areaWords(area) · default export ExtensionAllow() — signed out: sign in; gone; the question; done
 * @usage routed at /v1/extension-allow by spa.html (and a spaRoute in routes/portal.ts)
 * @version-history
 *   v1.1.0 — 2026-12-26 — The answer goes to the extension the question names, by its stored name.
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25; pattern of secret-allow.js).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPut } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { showLoginModal, getSession } from '/js/services/auth.js';
import { useSession } from '/js/use-session.js';
import { AskPage } from '/components/AskPage.js';
import { Action, Loud } from '/components/Action.js';
import { Box } from '/components/Box.js';
import { Check } from '/components/Check.js';
import { Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { relayLiveUpdates, onLiveUpdate } from '/lib/live-updates.js';

const html = htm.bind(h);
const w = (key, vars) => t('extensionAllow.' + key, vars);
const pathOf = (name) => `/v1/extension-permissions/${encodeURIComponent(name)}`;

/**
 * What one asked thing lets the extension do, in words. A pattern that ends in a star reads as the
 * beginning of the name, which is never narrower than what the node matches.
 * @param {{ kind: 'space' | 'memory' | 'file', pattern: string | null }} area
 * @returns {string}
 */
export function areaWords(area) {
  if (area.kind === 'space') return w('area.space');
  const kind = area.kind === 'file' ? 'file' : 'memory';
  const pattern = String(area.pattern || '');
  if (!pattern.includes('*')) return w(`area.${kind}Key`, { key: pattern });
  const head = pattern.replace(/\*+$/, '');
  if (head && !head.includes('*') && (kind === 'memory' || head.endsWith('/'))) return w(`area.${kind}Prefix`, { prefix: head });
  return w(`area.${kind}Pattern`, { pattern });
}

/** A first question starts with everything ticked. Later the ticks say what is allowed now, so saving adds nothing the person left out. */
const firstTicks = (data) => new Set((data?.areas || []).filter((a) => a.allowed || data.state === 'none').map((a) => a.id));
/** What the person's answer depends on: the question, and what is allowed of it now. */
const questionOf = (data) => JSON.stringify([data?.asked, (data?.areas || []).filter((a) => a.allowed).map((a) => a.id)]);

export default function ExtensionAllow() {
  const extension = new URLSearchParams(window.location.search).get('extension') || '';
  const session = useSession();
  const [view, setView] = useState({ status: 'loading', data: null });
  const [picked, setPicked] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const path = pathOf(extension);
  const shown = useRef('');
  const status = useRef('');
  status.current = view.status;

  const load = useCallback(() => apiGet(path)
    .then((res) => (res?.data?.asked ? { status: 'ready', data: res.data } : { status: 'gone', data: null }))
    .catch((err) => { swallowed('extension-allow: load', err); return { status: 'gone', data: null }; }), [path]);

  /** Show what the node answered. The ticks are the person's until the question itself changes. */
  const show = useCallback((v) => {
    const question = questionOf(v.data);
    if (question !== shown.current) { shown.current = question; setPicked(firstTicks(v.data)); }
    setView(v);
  }, []);

  // This page is a route of its own, so it opens the live stream itself (the profile shell does it for its tabs).
  useEffect(() => (session ? relayLiveUpdates(() => getSession()?.jwt) : undefined), [session]);
  useEffect(() => {
    if (!session) { setView({ status: 'signin', data: null }); return undefined; }
    if (!extension) { setView({ status: 'gone', data: null }); return undefined; }
    let live = true;
    load().then((v) => { if (live) show(v); });
    // An answer given in another tab or a withdrawal in the Data Wallet arrives as a live event.
    const off = onLiveUpdate(['consent'], () => load().then((v) => { if (live && status.current === 'ready') show(v); }));
    return () => { live = false; off(); };
  }, [extension, session, load, show]);

  const allow = async () => {
    const d = view.data;
    const before = d.state !== 'none';
    setBusy(true); setMessage('');
    try {
      // The answer goes to the extension the node named in the question, which an address can write in another form.
      await apiPut(pathOf(d.extension), { areas: d.areas.filter((a) => picked.has(a.id)).map((a) => a.id), asked: d.asked });
      setView((v) => ({ ...v, status: before ? 'saved' : 'allowed' }));
    } catch (err) {
      swallowed('extension-allow: allow', err);
      if (err?.code === 'ASK_CHANGED') { shown.current = ''; show(await load()); setMessage(w('changed')); }
      else if (err?.status === 404) show(await load());
      else setMessage(w('failed'));
    }
    setBusy(false);
  };

  const tag = html`<${Label}>${w('badge')}<//>`;
  const toWallet = html`<${Action} control href="/v1/profile?tab=dataWallet&section=dw-extensions">${w('toWallet')}<//>`;

  if (view.status === 'loading') return html`<${AskPage} message=${t('common.loading')} />`;
  if (view.status === 'signin') {
    return html`
      <${AskPage} tag=${tag} title=${w('signInTitle')}
        doors=${html`<${Loud} control onClick=${() => showLoginModal({})}>${w('signIn')}<//>`}>
        <${Note} kind="lead">${w('signInLead')}<//>
      <//>`;
  }
  if (view.status === 'gone' || !view.data) {
    return html`
      <${AskPage} tag=${tag} title=${w('goneTitle')} doors=${toWallet}>
        <${Note} kind="lead">${w('gone')}<//>
      <//>`;
  }

  const d = view.data;
  const own = d.extension.split('/').pop();
  const who = { name: d.extension, meta: w('by', { installer: d.installer }), text: (own[0] || 'E').toUpperCase() };
  const title = w('title', { extension: d.extension });
  const answered = ['allowed', 'saved', 'declined'].includes(view.status);
  if (answered) {
    const said = view.status === 'allowed' ? 'done' : view.status === 'saved' ? 'saved' : d.state === 'none' ? 'declined' : 'declinedKept';
    return html`
      <${AskPage} who=${who} tag=${tag} title=${title} doors=${toWallet}>
        <${Note} kind="lead">${w(said)}<//>
      <//>`;
  }

  const some = d.state !== 'none';
  const same = d.areas.every((a) => a.allowed === picked.has(a.id) && !a.allowed_purpose);
  const toggle = (id, on) => setPicked((cur) => { const next = new Set(cur); if (on) next.add(id); else next.delete(id); return next; });
  const hintOf = (a) => html`${w('reason', { purpose: a.purpose })}${a.allowed_purpose ? html`<br />${w('reasonBefore', { purpose: a.allowed_purpose })}` : null}${some && !a.allowed ? html`<br /><b>${w('notAllowed')}</b>` : null}`;
  return html`
    <${AskPage} who=${who} tag=${tag} title=${title}
      doors=${html`
        ${some && !d.waiting ? toWallet : html`<${Action} control onClick=${() => setView((v) => ({ ...v, status: 'declined' }))} disabled=${busy}>${w('deny')}<//>`}
        <${Loud} control onClick=${allow} disabled=${busy || !picked.size || same}>${w(some ? 'save' : 'allow')}<//>`}>
      ${d.waiting?.via === 'purchase' ? html`<${Note} kind="lead">${w('purchase', { buyer: d.waiting.buyer || '-' })}<//>` : null}
      <${Note} kind="lead">${w(d.state === 'allowed' ? 'already' : some ? 'leadPartial' : 'lead')}<//>
      <${Box} tone="dim">
        ${d.areas.map((a) => html`<${Check} key=${a.id} checked=${picked.has(a.id)} disabled=${busy} hint=${hintOf(a)} onChange=${(on) => toggle(a.id, on)}>${areaWords(a)}<//>`)}
      <//>
      <${Note}>${w('after')}<//>
      ${message ? html`<${Note} kind="message" error>${message}<//>` : null}
    <//>`;
}
