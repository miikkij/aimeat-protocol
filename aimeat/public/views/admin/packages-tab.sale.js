/**
 * @file public/views/admin/packages-tab.sale.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 07 of the operator's Packages page: the packages of a package repository this
 *   node sells to other AIMEATs. The requests that wait for a decision, the packages on sale with
 *   their price and review, the form that adds one, and who the node sells as. A row opens the
 *   author's terms, what the version on sale can do (profile/packages/capabilities.js, the same words a
 *   person reads before an install), the review, the price and the sale's state.
 *
 *   The work is the node's: GET/PUT /v1/package-sales/catalogue, POST .../catalogue/review, GET
 *   .../author-offer, GET .../requests, POST .../requests/:id/decision, GET/PUT .../seller-profile
 *   (src/routes/package-sales.ts, routes/packages/place-purchases.ts). An AI does the same with
 *   aimeat_package_sale. Drawn only from library components: the page passes data and writes no class.
 * @structure SaleBoard() · reviewStateOf(entry, offer) · priceBody(form) · EntryPanel · SellerForm · RequestRows
 * @usage <${Section} num="07" title=${P('sale')}><${SaleBoard} /><//>
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-paketin-myynnin-ruudut-asennuksen-esikatselu-myynti-ja-katse).
 */
import { h, Fragment } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { onLiveUpdate } from '/lib/live-updates.js';
import { t } from '/js/i18n.js';
import { money as fmtMoney } from '/js/format.js';
import { microsFromInput } from '/js/utils.js';
import { api, apiGet, apiPost, apiPut } from '/js/api.js';
import { refusalMessage } from '/js/refusal-words.js';
import { swallowed } from '/js/swallowed.js';
import { when, Badge } from './shared.js';
import { Note } from '/components/Note.js';
import { List, Row, Name, Cell } from '/components/List.js';
import { Facts } from '/components/Facts.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Fields, FormActions } from '/components/Field.js';
import { Action, Loud } from '/components/Action.js';
import { Space } from '/components/Layout.js';
import { versionWhen } from '/views/profile/packages/get-state.js';
import { capsFromItems, capabilityRows, permissionLines } from '/views/profile/packages/capabilities.js';

const P = (key, vars) => t('dashboard.pkgPage.' + key, vars);
const keyOf = (e) => `${e.repository}|${e.group_id}`;
const moneyWord = (m) => (m ? fmtMoney(m.amount / 1e6, m.currency) : '');
const words = (m) => (m ? `${moneyWord(m)} / ${P('saleDays', { n: m.period_days })}` : '');
const lines = (items) => html`${items.filter(Boolean).map((s, i) => html`<div key=${i}>${s}</div>`)}`;
/** The author's terms are read from the repository one by one, a few at a time. */
const AT_ONCE = 4;

/**
 * Whether a new sale of the entry can open, as the node decides it (package-sale-checkout.ts
 * reviewCurrent): only while what the version on sale can do is what the operator reviewed.
 * 'unread' while the repository has not answered.
 */
export function reviewStateOf(entry, offer) {
  if (!offer || offer.error) return entry.reviewed ? 'unread' : 'waiting';
  if (!offer.latest) return 'nothing';
  return entry.reviewed?.capabilities_hash === offer.latest.hash ? 'done' : 'waiting';
}

/**
 * The price fields as the endpoint takes them, or `{ bad }` with the word of the field that cannot be
 * read. An empty price or renewal is none.
 */
export function priceBody(form) {
  const body = { price: null, renewal: null };
  if (String(form.price).trim()) {
    const amount = microsFromInput(form.price);
    if (!amount) return { bad: 'salePriceBad' };
    body.price = { amount, currency: form.currency };
  }
  if (String(form.renewal).trim()) {
    const amount = microsFromInput(form.renewal);
    const days = Number(form.days);
    if (!amount) return { bad: 'salePriceBad' };
    if (!Number.isInteger(days) || days < 1 || days > 3650) return { bad: 'saleDaysBad' };
    body.renewal = { amount, currency: form.currency, period_days: days };
  }
  return { body };
}

const formOf = (e) => ({
  price: e?.price ? String(e.price.amount / 1e6) : '', currency: e?.price?.currency || e?.renewal?.currency || 'EUR',
  renewal: e?.renewal ? String(e.renewal.amount / 1e6) : '', days: String(e?.renewal?.period_days ?? 365),
});

/** The buttons under a form or a text, at the right edge, with space above them. */
const Foot = ({ children }) => html`<${Space} above="medium"><${FormActions} end>${children}<//><//>`;

function PriceFields({ form, onChange, disabled }) {
  const set = (patch) => onChange({ ...form, ...patch });
  return html`<${Fields} cols=${2}>
    <${TextField} label=${P('salePrice')} value=${form.price} inputMode="decimal" onInput=${(v) => set({ price: v })} hint=${P('salePriceHint')} />
    <${Select} label=${P('saleCurrency')} value=${form.currency} onChange=${(v) => set({ currency: v })} disabled=${disabled} options=${[['EUR', 'EUR'], ['USD', 'USD']]} />
    <${TextField} label=${P('saleRenewal')} value=${form.renewal} inputMode="decimal" onInput=${(v) => set({ renewal: v })} hint=${P('saleRenewalHint')} />
    ${String(form.renewal).trim() ? html`<${TextField} label=${P('saleRenewalDays')} value=${form.days} inputMode="numeric" onInput=${(v) => set({ days: v })} />` : null}
  <//>`;
}

/** One package on sale, opened. */
function EntryPanel({ entry, offer, busy, onSave, onReview, onReload }) {
  const [form, setForm] = useState(formOf(entry));
  const [bad, setBad] = useState(null);
  const state = reviewStateOf(entry, offer);
  const latest = offer?.latest;
  const terms = offer?.terms;
  const caps = latest ? capsFromItems(latest.items) : null;
  const perms = caps ? permissionLines(caps) : null;
  const save = () => {
    const out = priceBody(form);
    setBad(out.bad ?? null);
    if (out.body) onSave({ ...out.body });
  };
  return html`<${Fragment}>
    ${!offer ? html`<${Note} kind="loading">${P('saleReading')}<//>` : null}
    ${offer?.error ? html`<${Note} kind="message" error>${P('saleOfferFailed', { reason: offer.error })}<//>
      <${Foot}><${Action} small soft onClick=${onReload}>${P('saleAgain')}<//><//>` : null}
    <${Facts} flush rows=${[
      { k: P('saleRepository'), v: entry.repository, mono: true },
      { k: P('saleSellerK'), v: entry.seller_of_record, mono: true },
      latest && { k: P('colVersion'), v: versionWhen(latest.version) },
      terms && {
        k: P('saleTerms'),
        v: lines([
          P('saleGrant.' + terms.grant),
          terms.price && P('saleAuthorPrice', { price: moneyWord(terms.price) }),
          terms.updates && P('saleAuthorUpdates', { n: terms.updates.included_days }),
          terms.updates?.renewal && P('saleAuthorRenewal', { price: words(terms.updates.renewal) }),
        ]),
        sub: offer.state === 'on_sale' ? undefined : P('saleAuthorClosed'),
      },
      // The words are the installer's own, so the operator reads whom "you" means.
      ...(caps ? capabilityRows(caps).map((r, i) => (i ? r : { ...r, sub: P('saleCodeSub') })) : []),
      perms && { k: t('pkpage.cat.ins.permsK'), v: perms },
      {
        k: P('saleReview'),
        v: state === 'done' ? P('saleReviewDone', { version: versionWhen(entry.reviewed.version), when: when(entry.reviewed.at) })
          : state === 'nothing' ? P('saleReviewNothing') : state === 'unread' ? P('saleReviewUnread') : P('saleReviewWaits'),
        sub: P('saleReviewSub'),
        actions: state === 'waiting' && latest ? html`<${Loud} control disabled=${busy} onClick=${onReview}>${P('saleReviewBtn')}<//>` : undefined,
      },
    ]} />
    <${Space} above="large"><${PriceFields} form=${form} onChange=${setForm} disabled=${busy} /><//>
    ${bad ? html`<${Note} kind="message" error>${P(bad)}<//>` : null}
    <${Foot}>
      <${Action} small disabled=${busy} onClick=${save}>${P('saleSavePrice')}<//>
      ${entry.state === 'on_sale'
    ? html`<${Action} small soft disabled=${busy} onClick=${() => onSave({ state: 'paused' })}>${P('salePause')}<//>`
    : html`<${Action} small soft disabled=${busy} onClick=${() => onSave({ state: 'on_sale' })}>${P('saleResume')}<//>`}
      ${entry.state !== 'ended' ? html`<${Action} small soft tone="danger" disabled=${busy} onClick=${() => onSave({ state: 'ended' })}>${P('saleEnd')}<//>` : null}
    <//>
  <//>`;
}

const SELLER_FIELDS = ['legal_name', 'business_id', 'address', 'contact_email', 'terms_url', 'refund_terms_url'];
const sellerForm = (p) => Object.fromEntries(SELLER_FIELDS.map((k) => [k, p?.[k] ?? '']));

/** Who this node sells as: a buyer reads it before the payment, and no sale opens without the name and terms. */
function SellerForm({ profile, busy, onSave, onCancel }) {
  const [form, setForm] = useState(sellerForm(profile));
  return html`<${Fragment}>
    <${Space} above="medium" /><${Fields} cols=${2}>
      ${SELLER_FIELDS.map((k) => html`<${TextField} key=${k} label=${P('saleSeller.' + k)} value=${form[k]} onInput=${(v) => setForm({ ...form, [k]: v })} />`)}
    <//>
    <${Foot}><${Action} small disabled=${busy || !form.legal_name.trim() || !form.terms_url.trim()} onClick=${() => onSave(form)}>${P('saleSellerSave')}<//>
      <${Action} small soft onClick=${onCancel}>${P('cancel')}<//><//>
  <//>`;
}

/** The requests of packages whose author grants on approval. */
function RequestRows({ requests, busy, onDecide }) {
  const [openId, setOpenId] = useState(null);
  return html`<${Fragment}>
    <${Space} above="medium"><${Note} kind="lead">${P('saleRequestsLead')}<//><//>
    <${List} cols="name-id-who-when-mark" labels stackWide
      head=${[P('colPackage'), P('saleForNode'), P('saleBuyer'), P('saleExpires'), '']}>
      ${requests.map((r) => {
    const open = openId === r.id;
    return html`
        <${Row} key=${r.id} open=${open} onToggle=${() => setOpenId(open ? null : r.id)}
          panel=${html`
            <${Note}>${P('saleRequestWhat')}<//>
            <${Foot}>
              <${Loud} control disabled=${busy} onClick=${() => onDecide(r, 'approve')}>${P('approveBtn')}<//>
              <${Action} small soft tone="danger" disabled=${busy} onClick=${() => onDecide(r, 'refuse')}>${P('rejectBtn')}<//>
            <//>`}>
          <${Name}>${r.group_id}<//>
          <${Cell} meta>${r.node?.node_id || P('saleByCode')}<//>
          <${Cell} meta>${r.buyer}<//>
          <${Cell} meta>${when(r.expiresAt)}<//>
          <${Cell}>${open ? '↑' : '↓'}<//>
        <//>`;
  })}
    <//>
  <//>`;
}

export function SaleBoard() {
  const [data, setData] = useState(null);     // { entries, requests, profile, repository } | { error }
  const [offers, setOffers] = useState({});   // key → the author's offer | { error }
  const [openKey, setOpenKey] = useState(null);
  const [adding, setAdding] = useState(null); // null | { group, repository, ...price fields }
  const [seller, setSeller] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null);

  /** Read the lists; answers the packages on sale, none when the read was refused (the page says why). */
  const load = useCallback(async () => {
    let entries = [];
    try {
      const [cat, req, prof, rep] = await Promise.all([
        apiGet('/v1/package-sales/catalogue'), apiGet('/v1/package-sales/requests'), apiGet('/v1/package-sales/seller-profile'),
        // The repository this AIMEAT gets its packages from is the one it most often sells from.
        api('/v1/package-catalogue', { method: 'GET', retries: 0 }).catch((err) => { swallowed('packages-tab.sale: repository', err); }),
      ]);
      if (!cat?.ok) throw cat;
      const next = { entries: cat.data?.entries ?? [], requests: (req?.data?.requests ?? []).filter((r) => r.state === 'waiting'),
        profile: prof?.data?.profile ?? null, repository: rep?.data?.repository?.node_id || '' };
      setData(next);
      entries = next.entries;
    } catch (err) { setData({ error: refusalMessage(err, P('failed')) }); }
    return entries;
  }, []);

  const readOffer = useCallback(async (e) => {
    let got;
    try {
      const r = await api(`/v1/package-sales/author-offer?repository=${encodeURIComponent(e.repository)}&group_id=${encodeURIComponent(e.group_id)}`, { method: 'GET', retries: 0 });
      if (!r?.ok) throw r;
      got = r.data;
    } catch (err) { got = { error: refusalMessage(err, P('failed')) }; }
    setOffers((m) => ({ ...m, [keyOf(e)]: got }));
  }, []);

  useEffect(() => {
    let gone = false;
    (async () => {
      const queue = [...await load()];
      const worker = async () => { while (queue.length && !gone) await readOffer(queue.shift()); };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
    })().catch((err) => swallowed('packages-tab.sale: load', err));
    return () => { gone = true; };
  }, [load, readOffer]);
  useEffect(() => onLiveUpdate(['packages'], () => load()), [load]);

  /** One write, its refusal in words, and the lists read again. Answers whether it was done. */
  const act = async (call, done) => {
    let ok = false;
    setBusy(true);
    setSaid(null);
    try {
      const r = await call();
      if (!r?.ok) throw r;
      ok = true;
      setSaid({ ok, msg: done });
      await load();
    } catch (err) { setSaid({ ok: false, msg: refusalMessage(err, P('failed')) }); } finally { setBusy(false); }
    return ok;
  };

  const save = (e, patch) => act(() => apiPut('/v1/package-sales/catalogue', { repository: e.repository, group_id: e.group_id, ...patch }), P('saleSaved'));
  const review = (e) => act(() => apiPost('/v1/package-sales/catalogue/review', { repository: e.repository, group_id: e.group_id }), P('saleReviewed'));
  const add = async () => {
    const e = { repository: adding.repository.trim(), group_id: adding.group.trim() };
    const out = priceBody(adding);
    if (out.bad) { setSaid({ ok: false, msg: P(out.bad) }); return; }
    // Paused until the operator has read what it can do and opens the sale.
    if (!await act(() => apiPut('/v1/package-sales/catalogue', { ...e, ...out.body, state: 'paused' }), P('saleAdded'))) return;
    setAdding(null);
    setOpenKey(keyOf(e));
    readOffer(e);
  };

  if (!data) return html`<${Note} kind="loading" />`;
  if (data.error) return html`<${Note} kind="message" error>${data.error}<//>`;
  const { entries, requests, profile } = data;
  const mark = (e) => {
    if (e.state !== 'on_sale') return html`<${Badge} type="muted" label=${P('saleState.' + e.state)} />`;
    return reviewStateOf(e, offers[keyOf(e)]) === 'waiting'
      ? html`<${Badge} type="watch" label=${P('saleWaitsReview')} />` : html`<${Badge} type="healthy" label=${P('saleState.on_sale')} />`;
  };
  return html`<${Fragment}>
    <${Note} kind="lead">${P('saleLead')}<//>
    ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.msg}<//>` : null}
    ${requests.length ? html`<${RequestRows} requests=${requests} busy=${busy}
      onDecide=${(r, decision) => act(() => apiPost(`/v1/package-sales/requests/${encodeURIComponent(r.id)}/decision`, { decision }), P(decision === 'approve' ? 'saleApproved' : 'saleRefused'))} />` : null}
    <${Space} above=${requests.length ? 'large' : 'none'}>
      <${List} cols="name-id-who-when-mark" labels stackWide empty=${P('saleNone')}
        head=${[P('colPackage'), P('salePrice'), P('saleRenewal'), P('colStatus'), '']}>
        ${entries.map((e) => {
    const key = keyOf(e);
    const open = openKey === key;
    return html`
          <${Row} key=${key} open=${open} onToggle=${() => setOpenKey(open ? null : key)}
            panel=${html`<${EntryPanel} entry=${e} offer=${offers[key]} busy=${busy} onSave=${(patch) => save(e, patch)} onReview=${() => review(e)}
              onReload=${() => readOffer(e)} />`}>
            <${Name} meta=${e.group_id}>${e.title || offers[key]?.latest?.name || e.group_id.split('::')[0]}<//>
            <${Cell} meta>${moneyWord(e.price) || '–'}<//>
            <${Cell} meta>${words(e.renewal) || '–'}<//>
            <${Cell}>${mark(e)}<//>
            <${Cell}>${open ? '↑' : '↓'}<//>
          <//>`;
  })}
      <//>
    <//>
    ${adding ? html`<${Space} above="large">
      <${Fields} cols=${2}>
      <${TextField} label=${P('saleGroup')} value=${adding.group} onInput=${(v) => setAdding({ ...adding, group: v })} placeholder="name::author" hint=${P('saleGroupHint')} />
      <${TextField} label=${P('saleRepository')} value=${adding.repository} onInput=${(v) => setAdding({ ...adding, repository: v })} hint=${P('saleRepositoryHint')} />
      <//>
      <${Space} above="medium"><${PriceFields} form=${adding} onChange=${setAdding} disabled=${busy} /><//>
      <${Foot}>
        <${Action} small disabled=${busy || !adding.group.includes('::') || !adding.repository.trim()} onClick=${add}>${P('saleAdd')}<//>
        <${Action} small soft onClick=${() => setAdding(null)}>${P('cancel')}<//>
      <//>
    <//>` : html`<${Foot}><${Action} small onClick=${() => setAdding({ group: '', repository: data.repository, ...formOf(null) })}>${P('saleAddOpen')}<//><//>`}
    <${Space} above="large">
      <${Facts} rows=${[{
    k: P('saleSellerK'),
    v: profile ? [profile.legal_name, profile.business_id].filter(Boolean).join(' · ') : P('saleSellerNone'),
    sub: P(profile ? 'saleSellerSub' : 'saleSellerMissing'),
  }]} />
      ${!seller ? html`<${Foot}><${Action} small soft onClick=${() => setSeller(true)}>${P('saleSellerEdit')}<//><//>` : html`<${SellerForm} profile=${profile} busy=${busy}
        onSave=${async (form) => { if (await act(() => apiPut('/v1/package-sales/seller-profile', form), P('saleSellerSaved'))) setSeller(false); }} onCancel=${() => setSeller(false)} />`}
    <//>
  <//>`;
}
