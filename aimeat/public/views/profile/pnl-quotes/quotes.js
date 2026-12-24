/**
 * @file pnl-quotes/quotes.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Quotes section of the Profit & loss page (canvas board O07, block 05): the list
 *   of sales quotes with their state and the sentence that says what happened to each, a new quote,
 *   and what a person does with one quote. A draft is sent to the customer by email; the customer
 *   accepts it through a link with no account, and the invoice draft is made at that moment. A send
 *   an agent asked for waits here for the owner, who sends or declines it. An accepted quote says
 *   how it was accepted (the address and the time) and leads to its invoice.
 *
 *   Reads GET /v1/finance/quotes, /v1/finance/quotes/:id, /v1/finance/buyers, /v1/finance/vat-codes
 *   and /v1/companies; re-reads on the aimeat-live-update event when the finance domain ticks (a
 *   customer's acceptance is one). Every part is a kit component.
 * @structure stateOf · sentenceOf · QuoteActions · NewQuote · QuotesSection
 * @usage html`<${QuotesSection} num="05" showToast=${showToast} />`
 * @version-history
 *   v1.1.0 — 2026-12-23 — A send names the draft the person was shown (content_hash), and a draft that changed
 *     after an agent asked says which parts changed (security review portion 44: F-4a7cf9aab4).
 *   2026-12-23 — A company outside the VAT register: the form offers no VAT rate, and the totals show no VAT.
 *   v1.0.1 — 2026-12-05 — The PDF is saved under the name the node gives it (the kind, the number,
 *     the title, the seller; a draft's day), read from the answer; it was saved as "tarjous.pdf".
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { getLocale } from '/js/i18n.js';
import { apiGet, apiPost, apiDelete } from '/js/api.js';
import { authHeaders } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { downloadNameOf } from '/js/utils.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Num, Cell, Doors, RowOpen } from '/components/List.js';
import { Card } from '/components/Card.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { Mark } from '/components/Mark.js';
import { Select } from '/components/Select.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { TextField } from '/components/TextField.js';
import { Row as Line, Stack, Space } from '/components/Layout.js';
import { euros, day, moment, closed, words, number, downloadBlob, changedPartNames } from './format.js';

const tt = words('profile.pnl.quo.');

/** The state mark of one quote: its word and its tone. */
function stateOf(q) {
  if (q.status === 'draft') return q.sendRequest ? ['waitsYou', 'attention'] : ['draft', 'off'];
  if (q.status === 'accepted') return ['accepted', 'fine'];
  if (q.status === 'expired') return ['expired', 'off'];
  return q.mailed ? ['waits', 'attention'] : ['mailWaits', 'danger'];
}

/** What happened to the quote, in one or two sentences. */
function sentenceOf(q) {
  if (q.status === 'draft') {
    return q.sendRequest ? tt('s.asks', { who: q.sendRequest.requestedBy.split('#')[0] }) : tt('s.draft');
  }
  const parts = [tt('s.sent', { day: day(q.quoteDate) })];
  if (q.status === 'sent') {
    if (!q.mailed) parts.push(tt('s.mailNotGone'));
    parts.push(tt('s.validUntil', { day: day(q.validUntil) }));
  } else if (q.status === 'expired') {
    parts.push(tt('s.expired', { day: day(q.validUntil) }));
  } else {
    parts.push(tt('s.accepted', { day: day(q.acceptedAt) }));
    if (!q.invoice) parts.push(tt('s.noInvoice'));
    else if (q.invoice.status === 'draft') parts.push(tt('s.invoiceDraft'));
    else parts.push(tt('s.invoiceSent', { number: q.invoice.invoiceNumber ?? '' }));
  }
  return parts.map(closed).join(' ');
}

const nameOf = (q) => (q.quoteNumber ? `${q.quoteNumber}, ${q.title}` : q.title);

async function downloadPdf(q) {
  const res = await fetch(`/v1/finance/quotes/${q.id}/pdf`, { headers: authHeaders() });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // The node names the file ("Tarjous T-0001 <title> <seller>.pdf"); the fallback is for an answer with no name.
  downloadBlob(await res.blob(), downloadNameOf(res, `Tarjous ${q.quoteNumber || q.title || ''}`.trim() + '.pdf'));
}

/** What a person does with one quote: the opened row's panel. */
function QuoteActions({ q, onDone, showToast }) {
  const [detail, setDetail] = useState(null);
  // The hash of the draft on the screen: one an agent changed meanwhile is not sent, and the list reads it again.
  const [shown, setShown] = useState(undefined);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    apiGet(`/v1/finance/quotes/${q.id}`).then((r) => { if (live) { setDetail(r?.data?.quote ?? null); setShown(r?.data?.content_hash); } }).catch((err) => swallowed('pnl quotes: one quote', err));
    return () => { live = false; };
  }, [q.id, q.status, q.contentHash]);

  const run = useCallback(async (work, doneKey) => {
    setBusy(true);
    try {
      const res = await work();
      // A mail that did not leave is said in the server's own words; the quote has its number by then.
      const mail = res?.data?.mail;
      if (mail && !mail.sent) showToast?.(`${tt('done.mailFailed')} ${mail.message ?? ''}`, 'error');
      else if (doneKey) showToast?.(tt(doneKey), 'success');
      await onDone();
    } catch (e) { showToast?.(e?.code === 'QUOTE_CHANGED' ? tt('changedNow') : refusalMessage(e), 'error'); await onDone(); }
    setBusy(false);
  }, [onDone, showToast]);

  const at = `/v1/finance/quotes/${q.id}`;
  const facts = detail ? html`<${Note} kind="quiet">${tt(detail.seller?.vatStatus === 'not_registered' ? 'factsNoVat' : 'facts', {
    buyer: detail.buyer.name, email: detail.buyer.email || tt('noEmail'),
    net: euros(detail.totalNetMinor), vat: euros(detail.totalVatMinor), gross: euros(detail.totalGrossMinor),
  })} ${q.status === 'draft' ? tt('validDays', { n: String(detail.validDays) }) : ''}<//>` : null;

  if (q.status === 'draft') {
    const asked = q.sendRequest;
    return html`
      ${facts}
      ${asked && html`<${Note} kind="lead">${tt('asks', { who: asked.requestedBy.split('#')[0] })}<//>`}
      ${asked?.changed?.length > 0 && html`<${Note} kind="message" error>${tt('changed', { parts: changedPartNames(asked.changed) })}<//>`}
      <${Actions} under>
        <${Loud} control disabled=${busy || !q.buyerHasEmail} onClick=${() => run(() => apiPost(`${at}/send`, { content_hash: shown ?? q.contentHash }), 'done.sent')}>${asked ? tt('approveSend') : tt('send')}<//>
        ${asked && html`<${Action} disabled=${busy} onClick=${() => run(() => apiDelete(`${at}/send-request`), 'done.declined')}>${tt('decline')}<//>`}
        <${Action} disabled=${busy} onClick=${() => run(() => downloadPdf(q), null)}>${tt('preview')}<//>
        <${Action} disabled=${busy} onClick=${() => { if (confirm(tt('confirmDelete'))) run(() => apiDelete(at), 'done.deleted'); }}>${tt('deleteDraft')}<//>
      <//>
      <${Hint}>${q.buyerHasEmail ? tt('sendHint') : tt('needEmail')}<//>`;
  }

  if (q.status === 'accepted') {
    return html`
      ${facts}
      <${Note} kind="lead">${tt('acceptedHow', { email: q.acceptedEmail ?? '', when: moment(q.acceptedAt) })}<//>
      <${Actions} under>
        ${q.invoice
          ? html`<${Loud} control href="#pnl-invoices">${q.invoice.status === 'draft' ? tt('toInvoiceDraft') : tt('toInvoice')}<//>`
          : html`<${Loud} control disabled=${busy} onClick=${() => run(() => apiPost(`${at}/invoice`, {}), 'done.invoice')}>${tt('makeInvoice')}<//>`}
        <${Action} disabled=${busy} onClick=${() => run(() => downloadPdf(q), null)}>${tt('pdf')}<//>
      <//>
      <${Hint}>${tt('acceptedHint')}<//>`;
  }

  const again = async () => {
    const d = detail ?? (await apiGet(at))?.data?.quote;
    return apiPost('/v1/finance/quotes', {
      ...(d.organismId ? { organism_id: d.organismId } : {}),
      title: d.title, seller: d.seller, buyer: d.buyer, valid_days: d.validDays, payment_terms_days: d.paymentTermsDays,
      lines: d.lines.map((l) => ({ description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitPriceMinor: l.unitPriceMinor, vatCodeId: l.vatCodeId })),
    });
  };
  return html`
    ${facts}
    <${Actions} under>
      ${q.status === 'sent' && html`<${Loud} control quiet=${q.mailed} disabled=${busy} onClick=${() => run(() => apiPost(`${at}/mail`, {}), 'done.mailed')}>${q.mailed ? tt('mailAgain') : tt('mail')}<//>`}
      ${q.status === 'expired' && html`<${Loud} control disabled=${busy} onClick=${() => run(again, 'done.copied')}>${tt('copy')}<//>`}
      <${Action} disabled=${busy} onClick=${() => run(() => downloadPdf(q), null)}>${tt('pdf')}<//>
    <//>
    <${Hint}>${q.status === 'sent' ? tt('mailAgainHint') : tt('expiredHint')}<//>`;
}

/** A new quote: the company it is made as, what it is for, the customer found by name, one line. */
function NewQuote({ onMade, onCancel, showToast }) {
  const [companies, setCompanies] = useState(null);
  const [codes, setCodes] = useState([]);
  const [companyId, setCompanyId] = useState('');
  const [title, setTitle] = useState('');
  const [buyerName, setBuyerName] = useState('');
  const [matches, setMatches] = useState([]);
  const [buyer, setBuyer] = useState(null);
  const [email, setEmail] = useState('');
  const [line, setLine] = useState({ description: '', quantity: '1', unit: 'h', price: '', vat: '', valid: '14' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet('/v1/companies').then((r) => {
      const list = r?.data?.companies ?? [];
      setCompanies(list);
      if (list.length) setCompanyId(list[0].id);
    }).catch((err) => { swallowed('pnl quotes: companies', err); setCompanies([]); });
    apiGet('/v1/finance/vat-codes').then((r) => {
      const list = r?.data?.vat_codes ?? [];
      setCodes(list);
      const std = [...list].sort((a, b) => b.rateBp - a.rateBp)[0];
      if (std) setLine((l) => ({ ...l, vat: std.id }));
    }).catch((err) => swallowed('pnl quotes: VAT codes', err));
  }, []);

  // The customer is looked up as the name is typed: earlier invoices, and the contacts.
  useEffect(() => {
    if (buyer || buyerName.trim().length < 2) { setMatches([]); return undefined; }
    const timer = setTimeout(() => {
      apiGet(`/v1/finance/buyers?q=${encodeURIComponent(buyerName.trim())}&limit=5`).then((r) => setMatches(r?.data?.buyers ?? [])).catch((err) => swallowed('pnl quotes: buyer lookup', err));
    }, 250);
    return () => clearTimeout(timer);
  }, [buyerName, buyer]);

  // A company outside the VAT register sells without VAT: its lines carry the code of no VAT.
  const noVat = (companies ?? []).find((c) => c.id === companyId)?.vatStatus === 'not_registered';
  const make = useCallback(async () => {
    setBusy(true);
    try {
      const mail = email.trim();
      const party = buyer ? { ...buyer.party, ...(mail ? { email: mail } : {}) } : { name: buyerName.trim(), ...(mail ? { email: mail } : {}) };
      const res = await apiPost('/v1/finance/quotes', {
        company_id: companyId, title: title.trim(), buyer: party, valid_days: Math.round(number(line.valid)) || 14,
        lines: [{
          description: line.description.trim(), unit: line.unit.trim() || 'kpl', vatCodeId: noVat ? 'fi-exempt' : line.vat,
          quantityMilli: Math.round(number(line.quantity) * 1000), unitPriceMinor: Math.round(number(line.price) * 100),
        }],
      });
      showToast?.(tt('done.draft'), 'success');
      await onMade(res?.data?.quote?.id);
    } catch (e) { showToast?.(refusalMessage(e), 'error'); }
    setBusy(false);
  }, [buyer, buyerName, email, companyId, noVat, title, line, onMade, showToast]);

  if (companies === null) return null;
  if (!companies.length) {
    return html`<${Card} tone="section" title=${tt('newTitle')}>
      <${Note} kind="quiet">${tt('needCompany')}<//>
      <${Actions} under><${Action} onClick=${() => { location.href = '/v1/profile?tab=companies'; }}>${tt('toCompanies')}<//><${Action} onClick=${onCancel}>${tt('cancel')}<//><//>
    <//>`;
  }

  const hasEmail = !!(email.trim() || buyer?.party?.email);
  const ready = companyId && title.trim().length >= 2 && (buyer || buyerName.trim().length >= 2) && line.description.trim() && number(line.quantity) > 0 && number(line.price) >= 0 && line.price !== '' && (noVat || line.vat);
  return html`<${Card} tone="section" title=${tt('newTitle')}>
    <${Stack} gap="medium">
      ${companies.length > 1 && html`<${Select} label=${tt('company')} value=${companyId} onChange=${setCompanyId}
        options=${companies.map((c) => [c.id, c.name])} />`}
      <${TextField} label=${tt('titleField')} value=${title} placeholder=${tt('titlePlaceholder')} onInput=${setTitle} />

      ${buyer ? html`<${Line} gap="medium" align="center" wrap>
          <${Note} kind="quiet" inline>${tt('buyer.chosen', { name: buyer.name })} ${buyer.party.email ? tt('buyer.hasEmail', { email: buyer.party.email }) : tt('buyer.noEmail')}<//>
          <${Action} small onClick=${() => { setBuyer(null); }}>${tt('buyer.change')}<//>
        <//>` : html`
        <${TextField} label=${tt('buyer.name')} value=${buyerName} placeholder=${tt('buyer.placeholder')} onInput=${setBuyerName} />
        ${matches.length > 0 && html`<${List} cols="name-desc-doors" dense>
          ${matches.map((b) => html`<${Row} key=${b.name + (b.party.businessId || '')}>
            <${Name} meta=${b.party.businessId || ''}>${b.name}<//>
            <${Cell}>${b.party.email || tt('buyer.noEmailShort')}<//>
            <${Doors}><${Action} small row onClick=${() => { setBuyer(b); setBuyerName(b.name); setEmail(''); }}>${tt('buyer.pick')}<//><//>
          <//>`)}
        <//>`}`}
      ${(!buyer || !buyer.party.email) && html`<${TextField} label=${tt('buyer.emailField')} type="email" value=${email} onInput=${setEmail} />`}

      <${TextField} label=${tt('line.description')} value=${line.description} placeholder=${tt('line.placeholder')} onInput=${(v) => setLine((l) => ({ ...l, description: v }))} />
      <${Line} gap="medium" wrap align="end">
        <${TextField} label=${tt('line.quantity')} inputMode="decimal" value=${line.quantity} onInput=${(v) => setLine((l) => ({ ...l, quantity: v }))} />
        <${TextField} label=${tt('line.unit')} value=${line.unit} onInput=${(v) => setLine((l) => ({ ...l, unit: v }))} />
        <${TextField} label=${tt(noVat ? 'line.priceNoVat' : 'line.price')} inputMode="decimal" value=${line.price} placeholder="85,00" onInput=${(v) => setLine((l) => ({ ...l, price: v }))} />
        ${!noVat && html`<${Select} label=${tt('line.vat')} value=${line.vat} onChange=${(v) => setLine((l) => ({ ...l, vat: v }))}
          options=${codes.map((c) => [c.id, c.label?.[getLocale()] ?? c.label?.en ?? c.id])} />`}
        <${TextField} label=${tt('line.valid')} inputMode="numeric" value=${line.valid} onInput=${(v) => setLine((l) => ({ ...l, valid: v }))} />
      <//>
      <${Hint}>${noVat ? `${tt('line.noVat')} ` : ''}${hasEmail ? tt('newHint') : tt('newHintNoEmail')}<//>
      <${Actions} under>
        <${Loud} control disabled=${busy || !ready} onClick=${make}>${tt('makeDraft')}<//>
        <${Action} disabled=${busy} onClick=${onCancel}>${tt('cancel')}<//>
      <//>
    <//>
  <//>`;
}

const SHORT = 5;

export function QuotesSection({ num, showToast }) {
  const [quotes, setQuotes] = useState(null);
  const [total, setTotal] = useState(0);
  const [all, setAll] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [making, setMaking] = useState(false);

  const load = useCallback(async (showAll) => {
    try {
      const res = await apiGet(`/v1/finance/quotes?per_page=${showAll ? 200 : SHORT}`);
      setQuotes(res?.data?.quotes ?? []);
      setTotal(res?.data?.total ?? 0);
    } catch (e) { showToast?.(e?.message || String(e), 'error'); setQuotes([]); }
  }, [showToast]);

  useEffect(() => { load(all); }, [load, all]);

  // Live: a finance-domain tick (a customer's acceptance, an agent's draft, a send that waits) re-reads the list.
  useEffect(() => {
    const handler = (e) => {
      const domains = e.detail?.domains;
      if (!domains || domains.has('finance')) load(all);
    };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load, all]);

  return html`
    <${PageSection} id="pnl-quotes" num=${num} title=${tt('title')}>
      ${quotes !== null && html`
        <${List} cols="name-kind-doors" head=${quotes.length ? [tt('colQuote'), tt('colSum'), ''] : null} empty=${tt('empty')}>
          ${quotes.map((q) => {
            const [word, tone] = stateOf(q);
            const isOpen = openId === q.id;
            return html`<${Row} key=${q.id} open=${isOpen} onToggle=${() => setOpenId(isOpen ? null : q.id)}
                panel=${isOpen ? html`<${QuoteActions} q=${q} showToast=${showToast} onDone=${() => load(all)} />` : null}>
              <${Name} desc=${sentenceOf(q)} tag=${html`<${Mark} kind="status" tone=${tone}>${tt(`state.${word}`)}<//>`}>${nameOf(q)}<//>
              <${Num}>${euros(q.totalGrossMinor)}<//>
              <${Doors}><${RowOpen} open=${isOpen} /><//>
            <//>`;
          })}
        <//>`}

      ${making
        ? html`<${Space} above="medium"><${NewQuote} showToast=${showToast} onCancel=${() => setMaking(false)}
            onMade=${async (id) => { setMaking(false); await load(all); if (id) setOpenId(id); }} /><//>`
        : html`<${Actions} under>
            <${Loud} control onClick=${() => setMaking(true)}>${tt('new')}<//>
            ${!all && total > SHORT && html`<${Action} onClick=${() => setAll(true)}>${tt('all', { n: String(total) })}<//>`}
          <//>`}
      ${!making && html`<${Hint}>${tt('hint')}<//>`}
    <//>
  `;
}
