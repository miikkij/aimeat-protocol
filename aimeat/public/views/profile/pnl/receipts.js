/**
 * @file pnl/receipts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Receipts and entries section of the profit and loss page: the vouchers of the books and
 *   the months the page shows, newest first, each with its number, date, other party and amount. An
 *   opened row shows the VAT per rate, how it was paid, whether it is reversed, and its files: a
 *   picture is drawn, any other file is a link. Read only: a receipt is booked in the person's own AI
 *   chat (aimeat_finance_voucher), and an entry is never edited.
 *
 *   A file may be the person's own or their agent's, so its address comes from attachmentUrl
 *   (js/services/messages.js), which reads either and answers a short-lived download address.
 * @structure ReceiptsSection · nameOf · VoucherPanel · VoucherFile
 * @usage html`<${ReceiptsSection} num=${num} company=${company} companies=${companies} from=${from} to=${to} showToast=${showToast} />`
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { date as formatDate } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { attachmentUrl } from '/js/services/messages.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Num, Doors, RowOpen } from '/components/List.js';
import { Note } from '/components/Note.js';
import { Mark } from '/components/Mark.js';
import { Action, Actions } from '/components/Action.js';
import { Facts } from '/components/Facts.js';
import { ImageView } from '/components/ImageDeliverable.js';

const tt = (key, vars) => t(`profile.pnl.rec.${key}`, vars);
const PAGE = 10;

function euros(minor) {
  // The no-break space, the minus and the euro sign as escapes (lint: no-irregular-whitespace).
  const whole = Math.floor(Math.abs(minor) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  return `${minor < 0 ? '\u2212' : ''}${whole},${String(Math.abs(minor) % 100).padStart(2, '0')}\u00a0\u20ac`;
}

/** A booking date is a calendar day, the same day for everybody, so it is read in UTC. */
const day = (iso) => formatDate(`${iso}T12:00:00Z`, { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** A file reference is "<holder>/<key>" when it is not the person's own (services/file-refs/file-refs.ts parseFileRef). */
function fileOf(ref) {
  const slash = ref.indexOf('/');
  const holder = slash > 0 && ref.slice(0, slash).includes('@') ? ref.slice(0, slash) : '';
  const key = holder ? ref.slice(slash + 1) : ref;
  return { holder, key, name: key.split('/').pop() };
}

const isPicture = (name) => /\.(jpe?g|png|webp|gif)$/i.test(name);

/** One file of an entry: the picture itself, or a link to any other file. */
function VoucherFile({ file }) {
  const { holder, key, name } = fileOf(file);
  const [url, setUrl] = useState(/** @type {string|null|undefined} */ (undefined));
  useEffect(() => {
    let live = true;
    attachmentUrl(key, holder || undefined, name).then((u) => { if (live) setUrl(u); })
      .catch((err) => { swallowed('pnl receipts: a file', err); if (live) setUrl(null); });
    return () => { live = false; };
  }, [holder, key, name]);
  if (url === undefined) return null;
  if (!url) return html`<${Note} kind="quiet">${tt('fileMissing', { name })}<//>`;
  if (isPicture(name)) return html`<${ImageView} desc=${{ url, alt: tt('pictureAlt', { name }), title: tt('openFile', { name }) }} />`;
  return html`<${Actions}><${Action} href=${url} newTab>${tt('openFile', { name })}<//><//>`;
}

/**
 * The entry's name in the reader's language. The server names its own entries in English
 * (invoice-service.ts, vouchers.ts reverseVoucher, session-close.ts, commerce-webhooks.ts) and stores
 * them so for good; a name a person or their AI gave is shown as it is.
 */
function nameOf(v) {
  const d = v.description;
  const undo = v.reversesVoucherId && d.match(/^Reversal of voucher #(\d+): (.*)$/s);
  if (undo) return tt('name.reversal', { n: undo[1], reason: undo[2] });
  const inv = v.source === 'invoice' && d.match(/^(Invoice|Credit note) (\S+) \u2014 (.*)$/s);
  if (inv) return tt(inv[1] === 'Invoice' ? 'name.invoice' : 'name.credit', { n: inv[2], buyer: inv[3] });
  const sale = v.source === 'checkout' && d.match(/^Checkout \S+: (.*)$/s);
  if (sale) return tt('name.checkout', { what: sale[1] });
  if (v.source !== 'stripe') return d;
  if (d === 'Stripe refund') return tt('name.refund');
  if (d === 'Stripe payout to bank account') return tt('name.payout');
  const paid = d.match(/^Stripe charge(?:: (.*))?$/s);
  return !paid ? d : paid[1] ? tt('name.stripe', { what: paid[1] }) : tt('name.stripeOnly');
}

/** What an entry holds: the opened row's panel. */
function VoucherPanel({ voucher, codes }) {
  const [detail, setDetail] = useState(null);
  useEffect(() => {
    let live = true;
    apiGet(`/v1/finance/vouchers/${voucher.id}`).then((r) => { if (live) setDetail(r?.data ?? null); })
      .catch((err) => swallowed('pnl receipts: one entry', err));
    return () => { live = false; };
  }, [voucher.id, voucher.updatedAt]);

  // The code's label without its examples in brackets; the rate and its sign stay on one line.
  const rate = (e) => (codes[e.vatCodeId]?.[getLocale()] ?? codes[e.vatCodeId]?.en ?? `${e.vatRateBp / 100} %`).replace(/ \(.*\)$/, '').replace(' %', '\u00a0%');
  const by = detail?.reversed_by;
  const files = voucher.attachments;
  return html`<${Facts} flush rows=${[
    ...voucher.vatBreakdown.map((e) => ({ k: rate(e), key: e.vatCodeId, v: tt('vatOf', { net: euros(e.netMinor), vat: euros(e.vatMinor) }) })),
    !voucher.vatBreakdown.length && voucher.direction !== 'transfer' && { k: tt('vatK'), v: tt('noVat'), missing: true },
    voucher.paymentMethod && { k: tt('payK'), v: tt(`paid.${voucher.paymentMethod}`) },
    by && { k: tt('reversedK'), v: tt('reversedBy', { n: by.voucherNumber, day: day(by.date) }) },
    files.length > 0 && { k: tt('fileK'), v: files.map((f) => html`<${VoucherFile} key=${f} file=${f} />`) },
    !files.length && voucher.source === 'receipt' && { k: tt('fileK'), v: tt('noFile'), missing: true },
  ]} />`;
}

export function ReceiptsSection({ num, company, companies, from, to, showToast }) {
  const [rows, setRows] = useState(null);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [openId, setOpenId] = useState(null);
  const [codes, setCodes] = useState({});

  const load = useCallback(async () => {
    if (!from || !to) return;
    const at = (page) => apiGet(`/v1/finance/vouchers?from=${from}&to=${to}&per_page=${PAGE}&page=${page}${company ? `&company=${encodeURIComponent(company)}` : ''}`);
    try {
      const got = await Promise.all(Array.from({ length: pages }, (_, i) => at(i + 1)));
      setRows(got.flatMap((r) => r?.data?.vouchers ?? []));
      setTotal(got[0]?.data?.total ?? 0);
    } catch (e) { showToast?.(e?.message || String(e), 'error'); setRows([]); }
  }, [company, from, to, pages, showToast]);

  // Another company or other months start from the newest entries again.
  useEffect(() => { setPages(1); setOpenId(null); }, [company, from, to]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiGet('/v1/finance/vat-codes?all=true').then((r) => setCodes(Object.fromEntries((r?.data?.vat_codes ?? []).map((c) => [c.id, c.label]))))
      .catch((err) => swallowed('pnl receipts: VAT codes', err));
  }, []);

  // Live: a finance-domain tick (a receipt booked in chat, a paid invoice) re-reads the list.
  useEffect(() => {
    const handler = (e) => {
      const domains = e.detail?.domains;
      if (!domains || domains.has('finance')) load();
    };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  const reversed = new Set((rows ?? []).map((v) => v.reversesVoucherId).filter(Boolean));
  // The company is said only when the list holds more than one set of books.
  const bookOf = (v) => (company || !companies.length ? '' : companies.find((c) => c.id === v.companyId)?.name ?? (v.organismId ? '' : tt('own')));
  const signed = (v) => euros(v.direction === 'expense' ? -v.amountMinor : v.amountMinor);
  // The other party is left out when the name already says it ("Invoice 2026-1, Bob's Cafe").
  const party = (v, name) => (v.counterparty && !name.includes(v.counterparty) ? v.counterparty : '');

  return html`
    <${PageSection} id="pnl-receipts" num=${num} title=${tt('title')}>
      ${rows !== null && html`
        <${List} cols="name-kind-doors" head=${rows.length ? [tt('colEntry'), t('profile.pnl.colAmount'), ''] : null} empty=${tt('empty')}>
          ${rows.map((v) => {
            const isOpen = openId === v.id;
            const name = nameOf(v);
            return html`<${Row} key=${v.id} open=${isOpen} onToggle=${() => setOpenId(isOpen ? null : v.id)}
                panel=${isOpen ? html`<${VoucherPanel} voucher=${v} codes=${codes} />` : null}>
              <${Name} desc=${[tt('number', { n: String(v.voucherNumber) }), day(v.date), party(v, name), bookOf(v)].filter(Boolean).join(' \u00b7 ')}
                tag=${reversed.has(v.id) ? html`<${Mark} kind="status" tone="off">${tt('reversed')}<//>` : null}>${name}<//>
              <${Num}>${signed(v)}<//>
              <${Doors}><${RowOpen} open=${isOpen} /><//>
            <//>`;
          })}
        <//>
        ${rows.length < total && html`<${Actions} under><${Action} onClick=${() => setPages((p) => p + 1)}>${tt('more', { n: String(total - rows.length) })}<//><//>`}
        <${Note} kind="quiet">${tt('how')}<//>`}
    <//>
  `;
}
