/**
 * @file public/views/sign-link.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page a mailed acceptance link opens, at /v1/sign-link?request=<id>#t=<token>: a
 *   customer reads a quote and accepts it with one press, with no account. The same page serves an
 *   email party of any signing request (it then shows the document's name and its SHA-256 in place
 *   of the quote's lines).
 *
 *   The token sits after #, so it reaches no server log; the page sends it in the body of POST
 *   /v1/docsign/link/:id/card (what the link opens), …/document (the quote's PDF) and …/sign (the
 *   acceptance). A wrong, used or expired link answers one refusal, and the page says that in one
 *   way: it does not know which of them it was, and does not guess.
 *
 *   WHAT THE PAGE SAYS THE ACCEPTANCE IS. That it is recorded for the email address the link was
 *   sent to, with the time. It never calls it a signature: an emailed link proves who could read a
 *   mailbox, and nothing more (services/docsign/email-link.ts).
 * @structure default export SignLink() — loading · gone · the offer or the document · accepted
 * @usage routed at /v1/sign-link by spa.html (and SPA_PAGE_PATHS in src/data/spa-page-paths.ts)
 * @version-history
 *   2026-12-23 — A quote whose seller is outside the VAT register shows its lines and one total, no VAT.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { swallowed } from '/js/swallowed.js';
import { AskPage } from '/components/AskPage.js';
import { Action, Loud } from '/components/Action.js';
import { Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { List, Row, Name, Num, Cell } from '/components/List.js';
import { Stack } from '/components/Layout.js';
import { euros, dayFull, moment, words, quantity, percent, downloadBlob } from './profile/pnl-quotes/format.js';

const html = htm.bind(h);
const x = words('signLink.');

/** The token after # in the link. */
const tokenOf = () => new URLSearchParams(window.location.hash.replace(/^#/, '')).get('t') || '';

/** One call with the link's token in the body. Answers the envelope's data, or throws with the status. */
async function withToken(id, what, token, blob) {
  const res = await fetch(`/v1/docsign/link/${encodeURIComponent(id)}/${what}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
  });
  if (!res.ok) {
    // The refusal's body is not read here; cancelling it ends the request instead of leaving it open.
    await res.body?.cancel();
    const e = new Error(`HTTP ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return blob ? res.blob() : (await res.json())?.data;
}

/** The quote's lines and sums, as the customer reads them. */
function Offer({ quote }) {
  const noVat = quote.seller?.vatStatus === 'not_registered';
  const facts = [
    { key: 'for', k: x('f.for'), v: quote.buyerName },
    { key: 'valid', k: x('f.validUntil'), v: dayFull(quote.validUntil) },
    { key: 'terms', k: x('f.terms'), v: x('f.termsDays', { n: String(quote.paymentTermsDays) }) },
  ];
  return html`
    <${Facts} rows=${facts} />
    <${List} cols="name-n-n" keepCols head=${[x('col.what'), x('col.amount'), x(noVat ? 'col.sum' : 'col.net')]}>
      ${quote.lines.map((l, i) => html`<${Row} key=${i}>
        <${Name} desc=${x(noVat ? 'line.detailNoVat' : 'line.detail', { price: euros(l.unitPriceMinor), unit: l.unit, vat: percent(l.vatRateBp) })}>${l.description}<//>
        <${Num} quiet>${quantity(l.quantityMilli)} ${l.unit}<//>
        <${Num}>${euros(l.netMinor)}<//>
      <//>`)}
      ${noVat ? null : html`<${Row} key="net"><${Name}>${x('sum.net')}<//><${Cell} /><${Num}>${euros(quote.totalNetMinor)}<//><//>`}
      ${(noVat ? [] : quote.vatBreakdown).map((v, i) => html`<${Row} key=${`vat${i}`}><${Name}>${x('sum.vat', { rate: percent(v.vatRateBp) })}<//><${Cell} /><${Num}>${euros(v.vatMinor)}<//><//>`)}
      <${Row} key="gross"><${Name}>${x('sum.gross')}<//><${Cell} /><${Num} strong>${euros(quote.totalGrossMinor)}<//><//>
    <//>
    ${quote.notes ? html`<${Note}>${quote.notes}<//>` : null}`;
}

export default function SignLink() {
  const id = new URLSearchParams(window.location.search).get('request') || '';
  const [token, setToken] = useState(tokenOf);
  // A new link opened in the same tab changes only the part after #, which loads no page.
  useEffect(() => {
    const onHash = () => setToken(tokenOf());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const [view, setView] = useState({ status: 'loading', data: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  const load = useCallback(async () => {
    if (!id || !token) { setView({ status: 'gone', data: null }); return; }
    try { setView({ status: 'ready', data: await withToken(id, 'card', token) }); }
    catch (e) { swallowed('sign-link: card', e); setView({ status: e.status === 429 ? 'slow' : 'gone', data: null }); }
  }, [id, token]);
  useEffect(() => { load(); }, [load]);

  const accept = async () => {
    setBusy(true); setError('');
    try { setDone(await withToken(id, 'sign', token)); }
    catch (e) {
      swallowed('sign-link: sign', e);
      if (e.status === 404) setView({ status: 'gone', data: null });
      else setError(x(e.status === 429 ? 'slow.lead' : 'failed'));
    } finally { setBusy(false); }
  };
  const pdf = async () => {
    try { downloadBlob(await withToken(id, 'document', token, true), view.data?.card?.document?.name || 'tarjous.pdf'); }
    catch (e) { swallowed('sign-link: document', e); setError(x('failed')); }
  };

  if (view.status === 'loading') return html`<${AskPage} message=${x('loading')} />`;
  if (view.status === 'gone' || view.status === 'slow') {
    return html`<${AskPage} tag=${html`<${Label}>${x('tag.link')}<//>`} title=${x(view.status === 'slow' ? 'slow.title' : 'gone.title')}>
      <${Stack} gap="small">
        <${Note} kind="lead">${x(view.status === 'slow' ? 'slow.lead' : 'gone.lead')}<//>
        ${view.status === 'gone' ? html`<${Note}>${x('gone.next')}<//>` : null}
      <//>
    <//>`;
  }

  const { card, quote } = view.data;
  const seller = quote?.seller;
  const who = seller
    ? { name: seller.name, meta: [seller.businessId, seller.city].filter(Boolean).join(' · '), text: (seller.name[0] || 'A').toUpperCase() }
    : undefined;
  const tag = html`<${Label}>${quote ? x('tag.quote', { number: quote.number ?? '' }) : x('tag.document')}<//>`;
  const title = quote ? quote.title : card.title;

  if (done) {
    return html`<${AskPage} who=${who} tag=${tag} title=${title}>
      <${Stack} gap="small">
        <${Note} kind="lead"><b>${x(quote ? 'done.quote' : 'done.document')}</b> ${x('done.recorded', { email: done.accepted.email, when: moment(done.accepted.at) })}<//>
        <${Note}>${quote ? x('done.nextQuote', { seller: seller.name }) : x('done.nextDocument')}<//>
      <//>
    <//>`;
  }

  return html`
    <${AskPage} who=${who} tag=${tag} title=${title}
      doors=${html`
        ${quote ? html`<${Action} control disabled=${busy} onClick=${pdf}>${x('pdf')}<//>` : null}
        <${Loud} control disabled=${busy} onClick=${accept}>${busy ? x('working') : x(quote ? 'accept.quote' : 'accept.document')}<//>`}>
      <${Stack} gap="medium">
        ${quote
          ? html`<${Note} kind="lead">${x(seller.vatStatus === 'not_registered' ? 'lead.quoteNoVat' : 'lead.quote', { seller: seller.name, total: euros(quote.totalGrossMinor) })}<//><${Offer} quote=${quote} />`
          : html`
            <${Note} kind="lead">${x('lead.document')}<//>
            ${card.message ? html`<${Note}>${card.message}<//>` : null}
            <${Facts} rows=${[
              { key: 'doc', k: x('f.document'), v: card.document.name },
              { key: 'sha', k: x('f.sha'), v: card.document.sha256 },
              { key: 'until', k: x('f.linkUntil'), v: moment(card.expires_at) },
            ]} />`}
        <${Note} kind="hint">${x('what', { email: card.email })}<//>
        ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
      <//>
    <//>`;
}
