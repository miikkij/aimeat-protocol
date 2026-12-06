/**
 * @file public/views/mandate-record.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent mandate as the public page of a signed record shows it (views/attestation-open.js,
 *   the one page for a record this node signed). A counterparty opens it with no account: it says
 *   whether the mandate is genuine and in force, which agent it is for, in whose name, what the agent
 *   may do, the limit and the end date, who showed it and to whom when the address carries a
 *   presentation (`?p=`), and what this service checks itself and what it only states.
 *
 *   The page reaches a mandate two ways: at its own address /v1/mandates/<id> (routes/agents/mandates.ts
 *   serves the page to a browser and the record to a program), and at /v1/attestation-open?id=<id>,
 *   whose read of GET /v1/attestations/:id the node sends on to the mandate's check.
 * @structure parseMandatePath · readMandate · MandateRecord
 * @usage import { parseMandatePath, readMandate, MandateRecord } from './mandate-record.js';
 * @version-history
 *   v1.0.1 — 2026-12-06 — The route file is named at its new path (routes/agents/mandates.ts).
 *   v1.0.0 — 2026-12-06 — The body of views/mandate-check.js, moved unchanged in what it shows, so the
 *     mandate check and the signed-record page are one page.
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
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
  try { return decodeURIComponent(hit[1]); } catch (err) { swallowed('mandate-record: path', err); return ''; }
}

/** The mandate's check as data, with the presentation token when the address has one. */
export async function readMandate(id, token) {
  const res = await fetch(`/v1/mandates/${encodeURIComponent(id)}${token ? `?p=${encodeURIComponent(token)}` : ''}`, { headers: { Accept: 'application/json' } });
  let json = null;
  try { json = await res.json(); } catch (err) { swallowed('mandate-record: answer', err); }
  if (!res.ok) { const e = new Error(json?.error?.message || `HTTP ${res.status}`); e.status = res.status; throw e; }
  return json?.data ?? null;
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

/** The words of the page's states for a mandate: loading, not found, could not be read. */
export function mandateStateWords() {
  return { loading: c('loading'), missingTitle: c('missingTitle'), missing: c('missing'), title: c('title'), failed: c('failed') };
}

/** One mandate's check, as GET /v1/mandates/:id answers it. */
export function MandateRecord({ view }) {
  document.title = `${c('title')} · AIMEAT`;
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
