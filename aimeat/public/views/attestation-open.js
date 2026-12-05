/**
 * @file public/views/attestation-open.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page a person sees when they open the address of a signed record
 *   (/v1/attestation-open?id=…): the record and whether its signature holds. A browser that opens
 *   GET /v1/attestations/:id is sent here (routes/attestations.ts); the page reads that same address
 *   as data, with no sign-in, because the record is public to whoever holds its address.
 *
 *   A PRIVACY PROOF (NextGen 2026-12 feature 2) is shown as its document: the sentences the node made
 *   from the signed figures (services/privacy-proof/words.ts), with the signature's state under the
 *   title. The sentences are in the page's language, which the reader chooses in the top bar; the
 *   figures are the same in each. The page prints as it stands.
 *
 *   ANY OTHER SIGNED RECORD is shown with its kind, who signed it, when, the state of the signatures
 *   and its content as it was signed.
 * @structure AttestationOpenPage()
 * @usage '/v1/attestation-open': () => import('/views/attestation-open.js') in spa.html
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { t, getLocale } from '/js/i18n.js';
import { dateTime } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { PageFrame } from '/components/PageFrame.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { AskPage } from '/components/AskPage.js';
import { Box } from '/components/Box.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Mark, Code } from '/components/Mark.js';
import { Action, Actions } from '/components/Action.js';
import { proofDocumentView } from './proof-document.js';

const html = htm.bind(h);
const a = (key, vars) => t('attestationOpen.' + key, vars);

/** The record as data: the same address a program reads, in the language asked. */
async function readRecord(id, lang) {
  const res = await fetch(`/v1/attestations/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`, { headers: { Accept: 'application/json' } });
  let json = null;
  try { json = await res.json(); } catch (err) { swallowed('attestation-open: answer', err); }
  if (!res.ok) { const e = new Error(json?.error?.message || `HTTP ${res.status}`); e.status = res.status; throw e; }
  return json?.data ?? null;
}

function stateMark(att, verified) {
  if (!verified) return html`<${Mark} kind="status" tone="danger">${a('invalid')}<//>`;
  if (att.state !== 'complete') return html`<${Mark} kind="status" tone="attention">${a('open')}<//>`;
  return html`<${Mark} kind="status" tone="fine">${a('valid')}<//>`;
}

export default function AttestationOpenPage() {
  const id = new URLSearchParams(window.location.search).get('id') || '';
  // The page's own language, chosen in the top bar: the sentences are read again when it changes.
  const lang = getLocale();
  const [state, setState] = useState({ status: 'loading', data: null });

  useEffect(() => {
    if (!id) { setState({ status: 'missing', data: null }); return undefined; }
    let gone = false;
    readRecord(id, lang)
      .then((data) => { if (!gone) setState(data?.attestation ? { status: 'ready', data } : { status: 'missing', data: null }); })
      .catch((e) => { if (!gone) setState({ status: e.status === 404 ? 'missing' : 'failed', data: null }); });
    return () => { gone = true; };
  }, [id, lang]);

  if (state.status === 'loading') return html`<${AskPage} message=${a('loading')} />`;
  if (state.status !== 'ready') {
    return html`<${AskPage} title=${a('missingTitle')}>
      <${Note} kind="lead">${state.status === 'failed' ? a('failed') : a('missing')}<//>
    <//>`;
  }

  const { attestation: att, verified, document: doc } = state.data;
  const doors = html`<${Actions}><${Action} small onClick=${() => window.print()}>${a('print')}<//><//>`;

  if (doc) {
    // The signature's state stands under the title, where the reader looks first; the document's
    // last section says the same with its sentences.
    const sig = doc.sections.find((s) => s.id === 'signature');
    return html`<${PageFrame} width="narrow">
      <${SettingsPage} name="attestation-open" title=${doc.title} sub=${doc.subtitle}
        marks=${[html`<${Mark} kind="status" tone=${verified ? 'fine' : 'danger'}>${sig?.state_label || (verified ? a('valid') : a('invalid'))}<//>`]}
        desc=${doc.head.join(' · ')} actions=${doors}>
        <${Box} tone=${verified ? undefined : 'attention'}>${proofDocumentView(doc, { head: false })}<//>
        <${Note}>${a('id')}: ${att.id}<//>
      <//>
    <//>`;
  }

  return html`<${PageFrame} width="narrow">
    <${SettingsPage} name="attestation-open" title=${a('recordTitle')} desc=${a('recordLead')} actions=${doors}>
      <${Box} tone=${verified ? undefined : 'attention'}>
        <${Facts} flush rows=${[
          { k: a('signedBy'), v: att.kind ? a('thisServer') : (att.parties || []).join(', ') },
          att.kind && { k: a('kind'), v: att.kind, mono: true },
          { k: a('made'), v: dateTime(att.completedAt || att.createdAt) },
          { k: a('id'), v: att.id, mono: true },
          { k: a('content'), v: html`<${Code} block scroll>${JSON.stringify(att.payload, null, 2)}<//>` },
        ]} />
        ${stateMark(att, verified)}
      <//>
    <//>
  <//>`;
}
