/**
 * @file public/views/mandate-check.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The public check page of one agent mandate, at /v1/mandates/<id> (routes/mandates.ts
 *   serves the SPA shell to a browser and the record to a program at the same address). A
 *   counterparty opens it with no account: the page says whether the mandate is genuine and in force,
 *   which agent it is for, in whose name, what the agent may do, the limit and the end date, who
 *   showed it and to whom when the address carries a presentation (`?p=`), and what this service
 *   checks itself and what it only states.
 * @structure parseMandatePath · MandateCheck (default)
 * @usage ROUTES: /v1/mandates/<id> → () => import('/views/mandate-check.js')
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { date, dateTime } from '/js/format.js';
import { STATE_TONE, stateWord, mandateRows, untilDate, permWord } from '/js/mandate-words.js';
import { AskPage } from '/components/AskPage.js';
import { Facts } from '/components/Facts.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';
import { Stack } from '/components/Layout.js';

const html = htm.bind(h);
const c = (key, vars) => t('mandate.check.' + key, vars);

/** `/v1/mandates/<id>` → the id, or ''. */
export function parseMandatePath(pathname) {
  const hit = /^\/v1\/mandates\/([^/]+)\/?$/.exec(pathname || '');
  if (!hit) return '';
  try { return decodeURIComponent(hit[1]); } catch (err) { swallowed('mandate-check: path', err); return ''; }
}

/** The one sentence that says where the mandate stands, and its tone. */
function verdictOf(view) {
  if (!view.genuine) return { tone: 'danger', words: c('verdict.notGenuine') };
  const words = (view.missing_permissions || []).map(permWord).join(' · ');
  switch (view.state) {
    case 'in_force': return { tone: 'fine', words: c('verdict.in_force') };
    case 'withdrawn': return { tone: 'danger', words: view.withdrawn_at ? c('verdict.withdrawn', { date: date(view.withdrawn_at) }) : c('verdict.withdrawnNoDate') };
    case 'expired': return { tone: 'danger', words: c('verdict.expired', { date: untilDate(view.mandate.valid_until) }) };
    case 'narrowed': return { tone: 'danger', words: c('verdict.narrowed', { words }) };
    default: return { tone: 'danger', words: c('verdict.agent_removed') };
  }
}

/** Who showed the mandate and to whom, as a note: a fact when the address proves it, a caution when it does not. */
function Presented({ p }) {
  if (!p) return html`<${Note} kind="aside" size="small">${c('presented.none')}<//>`;
  if (!p.valid) return html`<${Note} kind="message" error>${c('presented.invalid')}<//>`;
  return html`<${Note} kind="aside" size="small">${c('presented.valid', { audience: p.audience, date: dateTime(p.presented_at) })} ${c('presented.validHint')}<//>`;
}

export default function MandateCheck() {
  const id = parseMandatePath(window.location.pathname);
  const token = new URLSearchParams(window.location.search).get('p') || '';
  const [state, setState] = useState({ status: 'loading', view: null });
  document.title = `${c('title')} · AIMEAT`;

  useEffect(() => {
    if (!id) { setState({ status: 'missing', view: null }); return; }
    apiGet(`/v1/mandates/${encodeURIComponent(id)}${token ? `?p=${encodeURIComponent(token)}` : ''}`)
      .then(r => setState(r?.data?.mandate ? { status: 'ready', view: r.data } : { status: 'failed', view: null }))
      .catch((err) => {
        swallowed('mandate-check: read', err);
        const code = err?.response?.error?.code || err?.code || '';
        setState({ status: code === 'NOT_FOUND' || err?.status === 404 ? 'missing' : 'failed', view: null });
      });
  }, [id, token]);

  if (state.status === 'loading') return html`<${AskPage} message=${c('loading')} />`;
  if (state.status === 'missing') return html`<${AskPage} title=${c('missingTitle')}><${Note} kind="lead">${c('missing')}<//><//>`;
  if (state.status === 'failed') return html`<${AskPage} title=${c('title')}><${Note} kind="lead">${c('failed')}<//><//>`;

  const view = state.view;
  const x = view.mandate;
  const host = window.location.host;
  const verdict = verdictOf(view);
  const tone = view.genuine ? STATE_TONE[view.state] : 'danger';
  const rows = [
    ...mandateRows(x),
    { k: t('mandate.facts.issuer'), v: x.issuer, mono: true },
    { k: t('mandate.facts.signedOn'), v: date(x.valid_from) },
    { k: t('mandate.facts.signer'), v: host, sub: x.node },
  ];

  return html`
    <${AskPage} title=${c('title')}
      who=${{
        name: x.agent_name || x.agent, meta: x.agent, text: String(x.agent_name || x.agent || '?').slice(0, 1).toUpperCase(),
        mark: html`<${Mark} kind="status" tone=${tone}>${view.genuine ? stateWord(view.state) : stateWord('narrowed')}<//>`,
      }}>
      <${Stack} gap="medium">
        <${Note} kind="state" tone=${verdict.tone}>${verdict.words}<//>
        <${Facts} rows=${rows} />
        <${Presented} p=${view.presentation} />
        <${Stack} gap="small">
          <${SubHeading} level=${3}>${c('checksTitle', { host })}<//>
          <${Note} kind="hint" size="text">${c('checks')}<//>
          <${SubHeading} level=${3}>${c('statedTitle')}<//>
          <${Note} kind="hint" size="text">${c('stated', { host })}<//>
          <${SubHeading} level=${3}>${c('programTitle')}<//>
          <${Note} kind="hint" size="text">${c('program', { url: view.node_keys_url || `${window.location.origin}/.well-known/aimeat` })}<//>
        <//>
      <//>
    <//>`;
}
