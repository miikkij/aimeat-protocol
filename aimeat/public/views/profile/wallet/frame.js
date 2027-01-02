/**
 * @file public/views/profile/wallet/frame.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the wallet page's views share: the words (x), a ledger row said in words (who
 *   did what, from its kind, its tracking code, its counterparty and the agent that made the call),
 *   the sources the morsels came from and went to, money in the reader's own currency format, a
 *   morsel amount with its sign and its unit, dates, the crumb and the rail links.
 * @structure x · money · morsels · dateWord · timeWord · shortName · rowWords · rowKind · sourcesOf ·
 *   crumb · pageLinks · openTab
 * @usage import { x, rowWords, sourcesOf } from './frame.js';
 * @version-history
 *   v1.2.3 — 2026-12-22 — A bought pacing pack whose payment was refunded has its own row (pacingPackRefund).
 *   v1.2.2 — 2026-11-14 — `help-reward` is a grant: morsels for a question the person's answer solved
 *     (Ask someone who knows), worded by walpage.kind.help-reward.
 *   v1.2.1 — 2026-10-12 — A pacing row names its use in words (pacingWhat; a checkout is "a use", never
 *     its session id), and "your agent …" shows only for an agent of this wallet's own owner.
 *   v1.2.0 — 2026-10-11 — Pacing rows in words (pacing_charge, pacing_burn, pacing_earn, pacing_refund,
 *     the operator's share, and a pacing pack bought with money), named by the use their tracking code
 *     carries (ruling "morseli on tahdistus, ei hinta").
 *   v1.1.0 — 2026-09-26 — On the component kit (page group G7): the crumb and the rail's page links are
 *     data for SettingsPage (components/Crumb.js, Rail.js), and openTab is Rail.js's.
 *   v1.0.0 — 2026-09-04 — Initial (design canvas "AIMEAT Lompakko-sivu", direction A).
 */
import { t } from '/js/i18n.js';
import { openTab } from '/components/Rail.js';
import { date as fmtDate, time as fmtTime, money as fmtMoney } from '/js/format.js';

export const x = (key, vars) => t('walpage.' + key, vars);

/** Row kinds that are the pace or a gift, not something earned from somebody. */
export const GRANTED = new Set(['allowance', 'daily_allowance', 'welcome_bonus', 'mint', 'help-reward']);

/**
 * The pacing rows one use writes (src/services/metered-settlement.ts chargePacing): what left the
 * user's balance, the part of it that burned, what reached the provider, a reversal when the use
 * failed, and the operator's share (a marketplace_fee row with a pacing tracking code).
 */
const PACING_ROW = {
  pacing_charge: 'row.pacingCharge',
  pacing_burn: 'row.pacingBurn',
  pacing_earn: 'row.pacingEarn',
  pacing_refund: 'row.pacingRefund',
  marketplace_fee: 'row.pacingFee',
};

// The six copies of localeTag() that used to live here derived the FORMAT from the LANGUAGE, and
// they had already drifted: five gave English en-GB while the money path special-cased en-US. The
// format is the reader's own now, from their profile, falling back to their browser. /js/format.js

/** Money micro-units (6 decimals) in the reader's format: "1,37 €"; a share with no currency is morsels. */
export function money(micros, currency) {
  const v = (Number(micros) || 0) / 1_000_000;
  if (!currency) return morsels(Number(micros) || 0);
  const digits = v !== 0 && Math.abs(v) < 0.01 ? 4 : 2;
  try {
    return fmtMoney(v, currency);
  } catch {
    // An unknown currency code prints as a plain number, which is the answer.
    return `${v.toFixed(digits)} ${currency}`;
  }
}

/** "1 murunen", "27 murusta". */
export const morsels = (n) => x(Math.abs(Number(n) || 0) === 1 ? 'morselOne' : 'morselMany', { n: Math.abs(Number(n) || 0) });

/** "+190", "−82", with the proper minus sign. */
export const signed = (n) => `${Number(n) > 0 ? '+' : Number(n) < 0 ? '−' : ''}${Math.abs(Number(n) || 0)}`;

export function dateWord(iso) {
  if (!iso) return '';
  return fmtDate(iso, { day: 'numeric', month: 'numeric', year: 'numeric' });
}
export function timeWord(iso) {
  if (!iso) return '';
  return fmtTime(iso, { hour: '2-digit', minute: '2-digit' });
}

/** "exchange-composer#jounidude@node" → "exchange-composer (jounidude)"; "alice@node" → "alice". */
export function shortName(gaii) {
  const s = String(gaii || '');
  if (!s) return '';
  const at = s.indexOf('@');
  const local = at > 0 ? s.slice(0, at) : s;
  const hash = local.indexOf('#');
  return hash > 0 ? `${local.slice(0, hash)} (${local.slice(hash + 1)})` : local;
}

/**
 * The use a pacing row's label names, in words: an offer, an app tool, an extension action, an app
 * bought in the store, or an EXCHANGE coordinate. A checkout's own id is no use to a reader, and the
 * word "checkout" beside a morsel amount reads as a purchase, so it becomes "a use".
 */
function pacingWhat(label) {
  const [flow, a = '', b = ''] = label;
  if (!flow) return x('row.noCode');
  if (flow === 'checkout') return x('row.pacingUse');
  if (flow === 'offer') return [a, b].filter(Boolean).join(' · ');
  if (flow === 'app-store') return a.split('/').pop() || a;
  if (flow.startsWith('apptool')) return b || a.split('/').pop() || a;
  if (flow === 'ext') return [a, b].filter(Boolean).join(' · ');
  if (flow === 'exchange') return [a.replace(/^(apptool|agentwork):/, ''), b].filter(Boolean).join(' · ');
  return label.join(' · ');
}

/** The owner half of a GAII: "exchange-composer#jounidude@node" → "jounidude". */
const ownerOf = (gaii) => { const s = shortName(gaii); const i = s.indexOf(' ('); return i > 0 ? s.slice(i + 2, -1) : s; };

/** 'in' | 'out' | 'granted'. */
export function rowKind(tx) {
  if (GRANTED.has(tx.type)) return 'granted';
  return Number(tx.amount) > 0 ? 'in' : 'out';
}

/**
 * One row in words. The kind, the tracking code, the counterparty and the initiator each say a
 * part; what none of them says, the row says is missing.
 * @returns {{ title: string, sub: string, who: string }}
 */
export function rowWords(tx, self, agents) {
  const code = String(tx.tracking_code || '');
  const parts = code.split(':');
  const amount = Number(tx.amount) || 0;
  const cp = tx.counterparty_gaii || '';
  const cpSelf = !!cp && !!self && (cp === self || ownerOf(cp) === ownerOf(self));
  const cpName = cp ? shortName(cp) : '';
  const kind = rowKind(tx);
  let title;
  if (kind === 'granted') {
    title = x('kind.' + (tx.type === 'daily_allowance' ? 'allowance' : tx.type));
  } else if (tx.type === 'home_move_in' || tx.type === 'home_move_out') {
    title = x(tx.type === 'home_move_in' ? 'row.homeMoveIn' : 'row.homeMoveOut');
  } else if (tx.type === 'pacing_pack') {
    title = x('row.pacingPack');
  } else if (tx.type === 'pacing_pack_refund') {
    title = x('row.pacingPackRefund');
  } else if (parts[0] === 'pacing' && PACING_ROW[tx.type]) {
    // pacing[:granted]:<label>:<8 hex>, written by chargePacing; the label names the use.
    title = x(PACING_ROW[tx.type], { what: pacingWhat(parts.slice(parts[1] === 'granted' ? 2 : 1, -1)) });
  } else if (parts[0] === 'exchange' && (parts[1] === 'apptool' || parts[1] === 'agentwork') && parts[2]) {
    const slash = parts[2].indexOf('/');
    const owner = slash > 0 ? parts[2].slice(0, slash) : '';
    const name = slash > 0 ? parts[2].slice(slash + 1) : parts[2];
    const tool = parts[1] === 'apptool';
    if (amount > 0) title = cpSelf ? x(tool ? 'row.toolSelf' : 'row.agentSelf', { name }) : x(tool ? 'row.toolUsed' : 'row.agentUsed', { name });
    else title = cpSelf || owner === ownerOf(self) ? x(tool ? 'row.toolSelf' : 'row.agentSelf', { name }) : x(tool ? 'row.toolPaid' : 'row.agentPaid', { name, owner });
  } else if (parts[0] === 'ext' && parts[1]) {
    title = amount > 0 ? x('row.extEarned', { ext: parts[1], action: parts[2] || '' }) : x('row.extPaid', { ext: parts[1], action: parts[2] || '' });
  } else if (parts[0] === 'exchange' && parts[1]) {
    const what = [parts[1], parts[2]].filter(Boolean).join(' · ');
    title = amount > 0 ? x('row.dataSold', { what }) : x('row.dataBought', { what });
  } else if (parts[0] === 'beneficiary') title = x('row.share');
  else if (tx.type === 'commerce_earn') title = x('row.saleEarned');
  else if (tx.type === 'commerce_spend') title = x('row.purchase');
  else if (tx.type === 'marketplace_fee') title = x('row.listingFee');
  else if (tx.type === 'org_offer_earn') title = x('row.offerEarned');
  else if (tx.type === 'org_offer_spend') title = x('row.offerPaid');
  else title = amount > 0 ? x('row.earned') : x('row.spent');

  // "your agent …" only for one of this owner's own agents: the owner acting in person, or another
  // owner named on an older row, is not an agent of theirs.
  const ini = tx.initiator_gaii || '';
  const ownAgent = !!ini && ini !== self && !!self && ownerOf(ini) === ownerOf(self);
  const agent = ownAgent ? (agents || []).find((a) => a.gaii === ini) : null;
  const who = ownAgent ? x('row.byAgent', { name: agent?.name || shortName(ini) }) : '';
  const sub = [who, cpName && !cpSelf ? x('row.with', { name: cpName }) : '', code || x('row.noCode')].filter(Boolean).join(' · ');
  return { title, sub, who };
}

/**
 * Where the morsels came from and went to: rows grouped by their words, the biggest first, the
 * tail folded into one line. Returns { in: [...], out: [...] } with { title, count, sum }.
 */
export function sourcesOf(rows, self, agents, top = 4) {
  const group = (list) => {
    const by = new Map();
    for (const tx of list) {
      const w = rowWords(tx, self, agents);
      const slot = by.get(w.title) || { title: w.title, count: 0, sum: 0 };
      slot.count += 1;
      slot.sum += Math.abs(Number(tx.amount) || 0);
      by.set(w.title, slot);
    }
    const all = [...by.values()].sort((a, b) => b.sum - a.sum);
    if (all.length <= top + 1) return all;
    const head = all.slice(0, top);
    const rest = all.slice(top);
    head.push({ title: x('sourcesRest', { n: rest.length }), count: rest.reduce((s, r) => s + r.count, 0), sum: rest.reduce((s, r) => s + r.sum, 0), rest: true });
    return head;
  };
  const real = rows.filter((tx) => !GRANTED.has(tx.type));
  return { in: group(real.filter((tx) => Number(tx.amount) > 0)), out: group(real.filter((tx) => Number(tx.amount) < 0)) };
}

/* ── The crumb and the rail ───────────────────────────────────────────────────────────────────── */

/** The crumb's steps (components/Crumb.js): Settings / Account / Wallet, the last one here. */
export const crumb = () => [t('nav.profile'), t('profile.landing.menuAccount'), t('profile.tabs.wallet')];

export { openTab };
/** The sibling pages in the rail (components/Rail.js): each opens a Settings tab, → … →. */
export const pageLinks = () => [
  { tab: 'usage', label: t('profile.tabs.usage') },
  { tab: 'pnl', label: t('profile.tabs.pnl') },
  { tab: 'offers', label: t('profile.tabs.offers') },
  { tab: 'agents', label: t('profile.tabs.agents') },
];
