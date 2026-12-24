/**
 * @file pnl/invoices.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Invoices section of the Profit & loss page (canvas board O07, block 04): the list
 *   of sales invoices with their state and the sentence that says what happened to each, a new
 *   invoice with the buyer found by name, and what a person does with one invoice. A draft is sent
 *   as an e-invoice or by email, and a way that is not possible is shown with its reason
 *   (`delivery` of GET /v1/finance/invoices/:id). A sent invoice is marked paid, credited, or
 *   downloaded as a PDF. A send an agent asked for waits here for the owner, who sends or declines
 *   it; the setting under the list lets the owner's agents send without asking.
 *
 *   Reads GET /v1/finance/invoices?view=summary, /v1/finance/invoices/:id, /v1/finance/buyers,
 *   /v1/finance/vat-codes, /v1/finance/settings and /v1/companies; re-reads on the
 *   aimeat-live-update event when the finance domain ticks. Every part is a kit component.
 * @structure euros · day · stateOf · sentenceOf · why · nameOf · InvoiceActions · NewInvoice · InvoicesSection
 * @usage html`<${InvoicesSection} num="04" showToast=${showToast} />`
 * @version-history
 *   v1.2.0 — 2026-12-24 — A sent invoice that an agent asks to send another way waits here: approve and send,
 *     or do not send (Jouni, 2026-12-24).
 *   v1.1.0 — 2026-12-23 — A send names the draft the person was shown (content_hash), a draft that changed
 *     after an agent asked says which parts changed, and a draft opens as a PDF. An e-invoice whose answer
 *     never came can be sent again after a question. A credit note has no due date and is marked paid only
 *     when money came in (security review portion 44: F-4a7cf9aab4, F-b652131d98, F-2d347a3473).
 *   2026-12-23 — A company outside the VAT register: the form offers no VAT rate, and the totals show no VAT.
 *   v1.0.2 — 2026-12-06 — The box "An invoice my agent sends waits for my approval" reads and sets
 *     send_waits_for_owner, off by default: an agent's send goes out at once unless the person ticks it.
 *   v1.0.1 — 2026-12-05 — The PDF is saved under the name the node gives it ("Lasku 2026-3 <buyer>.pdf",
 *     a credit note "Hyvityslasku …"), read from the answer; it was saved as "<number>.pdf".
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { authHeaders } from '/js/services/auth.js';
import { date as formatDate } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { downloadBlob, downloadNameOf } from '/js/utils.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Num, Cell, Doors, RowOpen } from '/components/List.js';
import { Card } from '/components/Card.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { Mark } from '/components/Mark.js';
import { Check } from '/components/Check.js';
import { Select } from '/components/Select.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { TextField } from '/components/TextField.js';
import { Row as Line, Stack, Space } from '/components/Layout.js';
import { changedPartNames } from '../pnl-quotes/format.js';

const K = 'profile.pnl.inv.';
const tt = (key, vars) => {
  let s = t(K + key);
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replace(`{${k}}`, v);
  return s;
};

function euros(minor) {
  // The no-break space, the minus and the euro sign as escapes (lint: no-irregular-whitespace).
  const whole = Math.floor(Math.abs(minor) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  return `${minor < 0 ? '\u2212' : ''}${whole},${String(Math.abs(minor) % 100).padStart(2, '0')}\u00a0\u20ac`;
}

/**
 * A date in the reader's own format, without the year: 3.12. An invoice date and a due date are
 * calendar days, the same day for everybody, so they are read in UTC; a payment is an instant.
 */
function day(iso) {
  if (!iso) return '';
  const short = { day: 'numeric', month: 'numeric' };
  return iso.length === 10 ? formatDate(`${iso}T12:00:00Z`, { ...short, timeZone: 'UTC' }) : formatDate(iso, short);
}

/** A sentence ends with a full stop; a date that ends with one (3.12.) already closed it. */
const closed = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The state mark of one invoice: its word and its tone. */
function stateOf(inv) {
  if (inv.sendRequest) return ['waits', 'attention'];
  if (inv.status === 'draft') return ['draft', 'off'];
  if (inv.status === 'paid') return ['paid', 'fine'];
  if (inv.status === 'overdue') return ['overdue', 'danger'];
  if (inv.status === 'credited') return ['credited', 'off'];
  // An operator confirms that an e-invoice arrived. A mail only left this server, and an invoice
  // marked as sent went out by the person's own means, so neither reads Delivered.
  if (inv.deliveryMethod === 'finvoice') {
    if (inv.deliveryStatus === 'rejected') return ['notDelivered', 'danger'];
    return inv.deliveryStatus === 'delivered' ? ['delivered', 'fine'] : ['sent', 'attention'];
  }
  if (inv.deliveryMethod === 'email' && inv.deliveryStatus !== 'delivered') return ['mailWaits', 'danger'];
  return ['sent', 'fine'];
}

/** What happened to the invoice, in one or two sentences. */
function sentenceOf(inv) {
  if (inv.status === 'draft') {
    if (!inv.sendRequest) return tt('s.draft');
    return tt(`s.asks.${inv.sendRequest.deliveryMethod}`, { who: inv.sendRequest.requestedBy.split('#')[0] });
  }
  const how = inv.deliveryMethod === 'finvoice' ? 'finvoice' : inv.deliveryMethod === 'email' ? 'email' : 'manual';
  const parts = [tt(`s.sent.${how}`, { day: day(inv.invoiceDate) })];
  if (how === 'finvoice' && inv.deliveryStatus === 'delivered') parts.push(tt('s.operatorDelivered'));
  if (how === 'finvoice' && inv.deliveryStatus === 'rejected') parts.push(tt('s.operatorRejected'));
  if (how === 'finvoice' && inv.deliveryStatus === 'pending') parts.push(tt('s.operatorPending'));
  if (how === 'email' && inv.deliveryStatus !== 'delivered') parts.push(tt('s.mailNotGone'));
  // An agent asks to send it another way than the one the owner approved.
  if (inv.sendRequest) parts.push(tt(`s.asksToo.${inv.sendRequest.deliveryMethod}`, { who: inv.sendRequest.requestedBy.split('#')[0] }));
  const credit = inv.type === 'credit_note';
  if (inv.status === 'paid') parts.push(tt('s.paid', { day: day(inv.paidAt) }));
  else if (credit) return parts.map(closed).join(' '); // it gives money back, so nothing falls due
  else if (inv.status === 'overdue') parts.push(tt('s.dueWas', { day: day(inv.dueDate) }));
  else if (inv.status === 'credited') parts.push(tt('s.credited'));
  else parts.push(tt('s.dueIs', { day: day(inv.dueDate) }));
  return parts.map(closed).join(' ');
}

/** Why a way of sending is not possible: the page's words for the code, else the server's sentence. */
function why(option) {
  const key = `${K}why.${option.code}`;
  const words = t(key);
  return words === key ? option.reason : words;
}

/** The row's name: the number and the buyer, a credit note said as one. */
function nameOf(inv) {
  const credit = inv.type === 'credit_note' ? tt('creditNoteWord') : '';
  if (!inv.invoiceNumber) return credit ? `${credit}, ${inv.buyerName}` : inv.buyerName;
  return `${credit ? `${credit} ` : ''}${inv.invoiceNumber}, ${inv.buyerName}`;
}

async function downloadPdf(inv) {
  const res = await fetch(`/v1/finance/invoices/${inv.id}/pdf`, { headers: authHeaders() });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // The node names the file ("Lasku 2026-3 <buyer>.pdf"); the fallback is for an answer with no name.
  downloadBlob(await res.blob(), downloadNameOf(res, `Lasku ${inv.invoiceNumber || inv.id}.pdf`));
}

/** What a person does with one invoice: the opened row's panel. */
function InvoiceActions({ inv, onDone, showToast }) {
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    apiGet(`/v1/finance/invoices/${inv.id}`).then((r) => { if (live) setDetail(r?.data ?? null); }).catch((err) => swallowed('pnl invoices: one invoice', err));
    return () => { live = false; };
  }, [inv.id, inv.status, inv.deliveryStatus, inv.contentHash]);

  // A credit note is marked paid when its money went back, which needs money that came in: whether the invoice it is for was paid.
  const [moneyCameIn, setMoneyCameIn] = useState(inv.type !== 'credit_note');
  useEffect(() => {
    if (inv.type !== 'credit_note' || !inv.creditsInvoiceId) return undefined;
    let live = true;
    apiGet(`/v1/finance/invoices/${inv.creditsInvoiceId}`).then((r) => { if (live) setMoneyCameIn(!!r?.data?.invoice?.paidAt); }).catch((err) => swallowed('pnl invoices: the invoice of a credit note', err));
    return () => { live = false; };
  }, [inv.id, inv.type, inv.status, inv.creditsInvoiceId]);

  const run = useCallback(async (work, doneKey) => {
    setBusy(true);
    try {
      await work();
      if (doneKey) showToast?.(tt(doneKey), 'success');
      await onDone();
    } catch (e) { showToast?.(e?.code === 'INVOICE_CHANGED' ? tt('changedNow') : refusalMessage(e), 'error'); await onDone(); }
    setBusy(false);
  }, [onDone, showToast]);

  const at = `/v1/finance/invoices/${inv.id}`;
  // The send names the draft on the screen: one an agent changed meanwhile is not sent, and the list reads it again.
  const sendAs = (method) => run(async () => {
    if (inv.status === 'draft') await apiPost(`${at}/send`, { delivery_method: method, content_hash: detail?.content_hash ?? inv.contentHash });
    if (method === 'email') await apiPost(`${at}/mail`, {});
  }, method === 'finvoice' ? 'done.finvoice' : method === 'email' ? 'done.email' : 'done.manual');

  const delivery = detail?.delivery;
  const noVat = detail?.invoice?.seller?.vatStatus === 'not_registered';
  const total = detail?.invoice ? html`<${Note} kind="quiet">${tt(noVat ? 'totalsNoVat' : 'totals', {
    net: euros(detail.invoice.totalNetMinor), vat: euros(detail.invoice.totalVatMinor), gross: euros(detail.invoice.totalGrossMinor),
  })}${detail.invoice.referenceNumber ? ` ${tt('reference', { ref: detail.invoice.referenceNumber })}` : ''}<//>` : null;

  if (inv.status === 'draft') {
    const asked = inv.sendRequest;
    return html`
      ${total}
      ${asked && html`<${Note} kind="lead">${tt(`asks.${asked.deliveryMethod}`, { who: asked.requestedBy.split('#')[0] })}<//>`}
      ${asked?.changed?.length > 0 && html`<${Note} kind="message" error>${tt('changed', { parts: changedPartNames(asked.changed) })}<//>`}
      <${Actions} under>
        ${asked && html`<${Loud} control disabled=${busy || (delivery && !delivery[asked.deliveryMethod].ready)} onClick=${() => sendAs(asked.deliveryMethod)}>${tt('approveSend')}<//>`}
        ${asked && html`<${Action} disabled=${busy} onClick=${() => run(() => apiDelete(`${at}/send-request`), 'done.declined')}>${tt('decline')}<//>`}
        ${!asked && html`<${Loud} control disabled=${busy || !delivery?.finvoice?.ready} onClick=${() => sendAs('finvoice')}>${tt('sendFinvoice')}<//>`}
        ${!asked && html`<${Loud} control quiet disabled=${busy || !delivery?.email?.ready} onClick=${() => sendAs('email')}>${tt('sendEmail')}<//>`}
        ${!asked && html`<${Action} disabled=${busy} onClick=${() => sendAs('manual')}>${tt('sendManual')}<//>`}
        <${Action} disabled=${busy} onClick=${() => run(() => downloadPdf(inv), null)}>${tt('preview')}<//>
        <${Action} disabled=${busy} onClick=${() => { if (confirm(tt('confirmDelete'))) run(() => apiDelete(at), 'done.deleted'); }}>${tt('deleteDraft')}<//>
      <//>
      ${delivery && !delivery.finvoice.ready && (!asked || asked.deliveryMethod === 'finvoice') && html`<${Hint}>${tt('why.finvoice')} ${why(delivery.finvoice)}<//>`}
      ${delivery && !delivery.email.ready && (!asked || asked.deliveryMethod === 'email') && html`<${Hint}>${tt('why.email')} ${tt('why.MISSING_EMAIL')}<//>`}`;
  }

  const open = inv.status === 'sent' || inv.status === 'overdue';
  const byOperator = inv.deliveryMethod === 'finvoice';
  // After a refusal nothing went out, so it goes again without a question. With no answer the buyer may have it.
  const deliverAgain = () => {
    const refused = inv.deliveryStatus === 'rejected';
    if (refused || confirm(tt('confirmDeliverAgain'))) run(() => apiPost(`${at}/deliver-finvoice`, refused ? {} : { again: true }), 'done.finvoice');
  };
  const mailLeft = inv.deliveryMethod === 'email' && inv.deliveryStatus !== 'delivered' && inv.status !== 'credited';
  // A way of sending the owner has not approved yet: their press sends it that way, and that is the approval.
  const asked = inv.sendRequest;
  const askedReady = !asked || !delivery || delivery[asked.deliveryMethod].ready;
  const approveOtherWay = () => run(() => (asked.deliveryMethod === 'email' ? apiPost(`${at}/mail`, {}) : apiPost(`${at}/deliver-finvoice`, asked.again ? { again: true } : {})), `done.${asked.deliveryMethod}`);
  return html`
    ${total}
    ${asked && html`<${Note} kind="lead">${tt(`asksToo.${asked.deliveryMethod}`, { who: asked.requestedBy.split('#')[0] })}<//>`}
    ${asked && html`<${Actions} under>
      <${Loud} control disabled=${busy || !askedReady} onClick=${approveOtherWay}>${tt('approveSend')}<//>
      <${Action} disabled=${busy} onClick=${() => run(() => apiDelete(`${at}/send-request`), 'done.declinedToo')}>${tt('decline')}<//>
    <//>`}
    ${!askedReady && html`<${Hint}>${tt(`why.${asked.deliveryMethod}`)} ${why(delivery[asked.deliveryMethod])}<//>`}
    <${Actions} under>
      ${open && moneyCameIn && html`<${Loud} control quiet=${!!asked} disabled=${busy} onClick=${() => run(() => apiPost(`${at}/mark-paid`, {}), 'done.paid')}>${tt('markPaid')}<//>`}
      ${mailLeft && html`<${Action} disabled=${busy || (delivery && !delivery.email.ready)} onClick=${() => sendAs('email')}>${tt('mailAgain')}<//>`}
      ${byOperator && open && inv.deliveryStatus !== 'delivered' && html`<${Action} disabled=${busy} onClick=${() => run(() => apiPost(`${at}/refresh-delivery`, {}), null)}>${tt('askStatus')}<//>`}
      ${byOperator && open && inv.deliveryStatus !== 'delivered' && html`<${Action} disabled=${busy} onClick=${deliverAgain}>${tt('deliverAgain')}<//>`}
      ${inv.status !== 'credited' && inv.type === 'invoice' && html`<${Action} disabled=${busy} onClick=${() => run(() => apiPost(`${at}/credit-note`, {}), 'done.credit')}>${tt('creditNote')}<//>`}
      <${Action} disabled=${busy} onClick=${() => run(() => downloadPdf(inv), null)}>${tt('pdf')}<//>
    <//>`;
}

const number = (text) => Number(String(text).replace(/\s/g, '').replace(',', '.'));

/** A new invoice: the company it is sent as, the buyer found by name, one line. */
function NewInvoice({ onMade, onCancel, showToast }) {
  const [companies, setCompanies] = useState(null);
  const [codes, setCodes] = useState([]);
  const [companyId, setCompanyId] = useState('');
  const [buyerName, setBuyerName] = useState('');
  const [matches, setMatches] = useState([]);
  const [buyer, setBuyer] = useState(null);
  const [fresh, setFresh] = useState({ businessId: '', email: '', einvoiceAddress: '', einvoiceOperator: '' });
  const [line, setLine] = useState({ description: '', quantity: '1', unit: 'h', price: '', vat: '', terms: '14' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet('/v1/companies').then((r) => {
      const list = r?.data?.companies ?? [];
      setCompanies(list);
      if (list.length) setCompanyId(list[0].id);
    }).catch((err) => { swallowed('pnl invoices: companies', err); setCompanies([]); });
    apiGet('/v1/finance/vat-codes').then((r) => {
      const list = r?.data?.vat_codes ?? [];
      setCodes(list);
      const std = [...list].sort((a, b) => b.rateBp - a.rateBp)[0];
      if (std) setLine((l) => ({ ...l, vat: std.id }));
    }).catch((err) => swallowed('pnl invoices: VAT codes', err));
  }, []);

  // The buyer is looked up as the name is typed: earlier invoices, and the contacts.
  useEffect(() => {
    if (buyer || buyerName.trim().length < 2) { setMatches([]); return undefined; }
    const timer = setTimeout(() => {
      apiGet(`/v1/finance/buyers?q=${encodeURIComponent(buyerName.trim())}&limit=5`).then((r) => setMatches(r?.data?.buyers ?? [])).catch((err) => swallowed('pnl invoices: buyer lookup', err));
    }, 250);
    return () => clearTimeout(timer);
  }, [buyerName, buyer]);

  // A company outside the VAT register sells without VAT: its lines carry the code of no VAT.
  const noVat = (companies ?? []).find((c) => c.id === companyId)?.vatStatus === 'not_registered';
  const make = useCallback(async () => {
    setBusy(true);
    try {
      const party = buyer?.party ?? {
        name: buyerName.trim(),
        ...Object.fromEntries(Object.entries(fresh).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])),
      };
      const res = await apiPost('/v1/finance/invoices', {
        company_id: companyId, buyer: party, payment_terms_days: Math.round(number(line.terms)) || 14,
        lines: [{
          description: line.description.trim(), unit: line.unit.trim() || 'kpl', vatCodeId: noVat ? 'fi-exempt' : line.vat,
          quantityMilli: Math.round(number(line.quantity) * 1000), unitPriceMinor: Math.round(number(line.price) * 100),
        }],
      });
      showToast?.(tt('done.draft'), 'success');
      await onMade(res?.data?.invoice?.id);
    } catch (e) { showToast?.(refusalMessage(e), 'error'); }
    setBusy(false);
  }, [buyer, buyerName, fresh, companyId, noVat, line, onMade, showToast]);

  if (companies === null) return null;
  if (!companies.length) {
    return html`<${Card} tone="section" title=${tt('newTitle')}>
      <${Note} kind="quiet">${tt('needCompany')}<//>
      <${Actions} under><${Action} onClick=${() => { location.href = '/v1/profile?tab=companies'; }}>${tt('toCompanies')}<//><${Action} onClick=${onCancel}>${tt('cancel')}<//><//>
    <//>`;
  }

  const ready = companyId && (buyer || buyerName.trim().length >= 2) && line.description.trim() && number(line.quantity) > 0 && number(line.price) >= 0 && line.price !== '' && (noVat || line.vat);
  const how = (b) => (b.has_einvoice_address ? tt('buyer.einvoice') : b.party.email ? tt('buyer.email') : tt('buyer.neither'));
  return html`<${Card} tone="section" title=${tt('newTitle')}>
    <${Stack} gap="medium">
      ${companies.length > 1 && html`<${Select} label=${tt('company')} value=${companyId} onChange=${setCompanyId}
        options=${companies.map((c) => [c.id, c.name])} />`}

      ${buyer ? html`<${Line} gap="medium" align="center" wrap>
          <${Note} kind="quiet" inline>${tt('buyer.chosen', { name: buyer.name })} ${how(buyer)}<//>
          <${Action} small onClick=${() => { setBuyer(null); }}>${tt('buyer.change')}<//>
        <//>` : html`
        <${TextField} label=${tt('buyer.name')} value=${buyerName} placeholder=${tt('buyer.placeholder')} onInput=${setBuyerName} />
        ${matches.length > 0 && html`<${List} cols="name-desc-doors" dense>
          ${matches.map((b) => html`<${Row} key=${b.name + (b.party.businessId || '')}>
            <${Name} meta=${b.party.businessId || ''}>${b.name}<//>
            <${Cell}>${how(b)}<//>
            <${Doors}><${Action} small row onClick=${() => { setBuyer(b); setBuyerName(b.name); }}>${tt('buyer.pick')}<//><//>
          <//>`)}
        <//>`}
        ${buyerName.trim().length >= 2 && html`<${Line} gap="medium" wrap align="end">
          <${TextField} label=${tt('buyer.businessId')} value=${fresh.businessId} onInput=${(v) => setFresh((f) => ({ ...f, businessId: v }))} />
          <${TextField} label=${tt('buyer.emailField')} type="email" value=${fresh.email} onInput=${(v) => setFresh((f) => ({ ...f, email: v }))} />
          <${TextField} label=${tt('buyer.einvoiceAddress')} value=${fresh.einvoiceAddress} onInput=${(v) => setFresh((f) => ({ ...f, einvoiceAddress: v }))} />
          <${TextField} label=${tt('buyer.einvoiceOperator')} value=${fresh.einvoiceOperator} onInput=${(v) => setFresh((f) => ({ ...f, einvoiceOperator: v }))} />
        <//>`}`}

      <${TextField} label=${tt('line.description')} value=${line.description} placeholder=${tt('line.placeholder')} onInput=${(v) => setLine((l) => ({ ...l, description: v }))} />
      <${Line} gap="medium" wrap align="end">
        <${TextField} label=${tt('line.quantity')} inputMode="decimal" value=${line.quantity} onInput=${(v) => setLine((l) => ({ ...l, quantity: v }))} />
        <${TextField} label=${tt('line.unit')} value=${line.unit} onInput=${(v) => setLine((l) => ({ ...l, unit: v }))} />
        <${TextField} label=${tt(noVat ? 'line.priceNoVat' : 'line.price')} inputMode="decimal" value=${line.price} placeholder="85,00" onInput=${(v) => setLine((l) => ({ ...l, price: v }))} />
        ${!noVat && html`<${Select} label=${tt('line.vat')} value=${line.vat} onChange=${(v) => setLine((l) => ({ ...l, vat: v }))}
          options=${codes.map((c) => [c.id, c.label?.[getLocale()] ?? c.label?.en ?? c.id])} />`}
        <${TextField} label=${tt('line.terms')} inputMode="numeric" value=${line.terms} onInput=${(v) => setLine((l) => ({ ...l, terms: v }))} />
      <//>
      <${Hint}>${noVat ? `${tt('line.noVat')} ` : ''}${tt('newHint')}<//>
      <${Actions} under>
        <${Loud} control disabled=${busy || !ready} onClick=${make}>${tt('makeDraft')}<//>
        <${Action} disabled=${busy} onClick=${onCancel}>${tt('cancel')}<//>
      <//>
    <//>
  <//>`;
}

const SHORT = 5;

export function InvoicesSection({ num, showToast }) {
  const [invoices, setInvoices] = useState(null);
  const [total, setTotal] = useState(0);
  const [all, setAll] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [making, setMaking] = useState(false);
  // Whether a send by the person's agents waits for their approval (off by default: agents send at once).
  const [waits, setWaits] = useState(null);

  const load = useCallback(async (showAll) => {
    try {
      const res = await apiGet(`/v1/finance/invoices?view=summary&per_page=${showAll ? 200 : SHORT}`);
      setInvoices(res?.data?.invoices ?? []);
      setTotal(res?.data?.total ?? 0);
    } catch (e) { showToast?.(e?.message || String(e), 'error'); setInvoices([]); }
  }, [showToast]);

  useEffect(() => {
    load(all);
    apiGet('/v1/finance/settings').then((r) => setWaits(!!r?.data?.settings?.send_waits_for_owner)).catch((err) => swallowed('pnl invoices: settings', err));
  }, [load, all]);

  // Live: a finance-domain tick (an agent's draft, a send that waits, a payment) re-reads the list.
  useEffect(() => {
    const handler = (e) => {
      const domains = e.detail?.domains;
      if (!domains || domains.has('finance')) load(all);
    };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load, all]);

  const flip = useCallback(async () => {
    try {
      const res = await apiPut('/v1/finance/settings', { send_waits_for_owner: !waits });
      setWaits(!!res?.data?.settings?.send_waits_for_owner);
    } catch (e) { showToast?.(e?.message || String(e), 'error'); }
  }, [waits, showToast]);

  return html`
    <${PageSection} id="pnl-invoices" num=${num} title=${tt('title')}>
      ${invoices !== null && html`
        <${List} cols="name-kind-doors" head=${invoices.length ? [tt('colInvoice'), tt('colSum'), ''] : null} empty=${tt('empty')}>
          ${invoices.map((inv) => {
            const [word, tone] = stateOf(inv);
            const isOpen = openId === inv.id;
            return html`<${Row} key=${inv.id} open=${isOpen} onToggle=${() => setOpenId(isOpen ? null : inv.id)}
                panel=${isOpen ? html`<${InvoiceActions} inv=${inv} showToast=${showToast} onDone=${() => load(all)} />` : null}>
              <${Name} desc=${sentenceOf(inv)} tag=${html`<${Mark} kind="status" tone=${tone}>${tt(`state.${word}`)}<//>`}>${nameOf(inv)}<//>
              <${Num}>${euros(inv.totalGrossMinor)}<//>
              <${Doors}><${RowOpen} open=${isOpen} /><//>
            <//>`;
          })}
        <//>`}

      ${making
        ? html`<${Space} above="medium"><${NewInvoice} showToast=${showToast} onCancel=${() => setMaking(false)}
            onMade=${async (id) => { setMaking(false); await load(all); if (id) setOpenId(id); }} /><//>`
        : html`<${Actions} under>
            <${Loud} control onClick=${() => setMaking(true)}>${tt('new')}<//>
            ${!all && total > SHORT && html`<${Action} onClick=${() => setAll(true)}>${tt('all', { n: String(total) })}<//>`}
          <//>`}

      ${waits !== null && html`<${Space} above="large">
        <${Check} checked=${waits} onChange=${flip} hint=${tt(waits ? 'waitsForMeHint' : 'agentSendsHint')}>${tt('waitsForMe')}<//>
      <//>`}
    <//>
  `;
}
