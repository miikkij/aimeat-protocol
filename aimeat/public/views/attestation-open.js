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
 *   AN AGENT MANDATE is shown as its check (./mandate-record.js): whether it is in force now. This is
 *   the one page for a record this node signed: the mandate's own address /v1/mandates/<id> opens it
 *   too, and /v1/attestation-open?id=<mandate> reads the same check, because GET /v1/attestations/:id
 *   sends a mandate on to it (with the presentation `p` when the address carries one).
 *
 *   ANY OTHER SIGNED RECORD is shown with its kind, who signed it, when, the state of the signatures
 *   and its content as it was signed.
 * @structure AttestationOpenPage()
 * @usage '/v1/attestation-open' and /v1/mandates/<id> → () => import('/views/attestation-open.js') in spa.html
 * @version-history
 *   2026-12-26 — An open record shows who has signed and who has not, and its mark is "signatures missing"
 *     (security review portion 66, F-bf4924ce53).
 *   v1.1.0 — 2026-12-06 — One page for every signed record: the mandate check (views/mandate-check.js,
 *     removed) is shown here, at both addresses.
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
import { parseMandatePath, readMandate, MandateRecord, mandateStateWords } from './mandate-record.js';

const html = htm.bind(h);
const a = (key, vars) => t('attestationOpen.' + key, vars);

/** The record as data: the same address a program reads, in the language asked. */
async function readRecord(id, lang, token) {
  const res = await fetch(`/v1/attestations/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}${token ? `&p=${encodeURIComponent(token)}` : ''}`, { headers: { Accept: 'application/json' } });
  let json = null;
  try { json = await res.json(); } catch (err) { swallowed('attestation-open: answer', err); }
  if (!res.ok) { const e = new Error(json?.error?.message || `HTTP ${res.status}`); e.status = res.status; throw e; }
  return json?.data ?? null;
}

function stateMark(att, verified) {
  // An open record is never `verified`, so its state is asked first: signatures missing, not invalid.
  if (att.state !== 'complete') return html`<${Mark} kind="status" tone="attention">${a('open')}<//>`;
  if (!verified) return html`<${Mark} kind="status" tone="danger">${a('invalid')}<//>`;
  return html`<${Mark} kind="status" tone="fine">${a('valid')}<//>`;
}

export default function AttestationOpenPage() {
  const params = new URLSearchParams(window.location.search);
  // A mandate's own address (/v1/mandates/<id>) is this page too; every other record is /v1/attestation-open?id=.
  const mandateId = parseMandatePath(window.location.pathname);
  const id = mandateId || params.get('id') || '';
  const token = params.get('p') || '';
  // The page's own language, chosen in the top bar: the sentences are read again when it changes.
  const lang = getLocale();
  const [state, setState] = useState({ status: 'loading', data: null });

  useEffect(() => {
    if (!id) { setState({ status: 'missing', data: null }); return undefined; }
    let gone = false;
    // GET /v1/attestations/:id sends a mandate on to its own check, so either read may answer one.
    (mandateId ? readMandate(id, token) : readRecord(id, lang, token))
      .then((data) => { if (!gone) setState(data?.attestation || data?.mandate ? { status: 'ready', data } : { status: 'missing', data: null }); })
      .catch((e) => { if (!gone) setState({ status: e.status === 404 ? 'missing' : 'failed', data: null }); });
    return () => { gone = true; };
  }, [id, lang, token, mandateId]);

  const words = mandateId ? mandateStateWords() : { loading: a('loading'), missingTitle: a('missingTitle'), missing: a('missing'), failed: a('failed') };
  if (state.status === 'loading') return html`<${AskPage} message=${words.loading} />`;
  if (state.status !== 'ready') {
    return html`<${AskPage} title=${words.missingTitle}>
      <${Note} kind="lead">${state.status === 'failed' ? words.failed : words.missing}<//>
    <//>`;
  }

  // A mandate's check carries `mandate`: whether it is in force now, which its signature alone cannot say.
  if (state.data.mandate) return html`<${MandateRecord} view=${state.data} />`;

  const { attestation: att, verified, document: doc, signed = [], missing = [] } = state.data;
  const open = !att.kind && att.state !== 'complete';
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
          (!open || signed.length > 0) && { k: a('signedBy'), v: att.kind ? a('thisServer') : (open ? signed : att.parties || []).join(', ') },
          open && missing.length > 0 && { k: a('notSigned'), v: missing.join(', ') },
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
