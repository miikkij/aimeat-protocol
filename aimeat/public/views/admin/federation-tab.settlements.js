/**
 * @file federation-tab.settlements.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 09 of the Federation page: the daily settlements of work with other servers
 *   (federation phase 5.4, services/federation/work/settlement.ts). Each row is one settlement both
 *   servers signed, with its net in morsels from this server's view and, at a period's end, the
 *   statement of money use the creditor invoices on. A proposal still waiting for its answer, the last day
 *   the two books differed and the money uses that no statement has stand above the list. It reads
 *   `work_settlements` of the page's one
 *   overview read, so it refreshes with the page on the federation live event; nothing here is pressed.
 *
 *   The parts draw library components and pass them data; they write no class.
 * @structure WorkSettlements({ overview })
 * @usage html`<${WorkSettlements} overview=${overview} />` in FederationTab (federation-tab.js)
 * @version-history
 *   v1.2.0 — 2026-12-24 — A server that has not confirmed that an erased person's name is out of finished work is named
 *     above the list, with the tracking codes for its operator (Jouni, 2026-12-24).
 *   v1.1.1 — 2026-12-23 — An older difference that names money uses in no statement is shown beside the newest one (security
 *     review portion 47, prover round 5).
 *   v1.1.0 — 2026-12-23 — The newest difference with each server is shown (it was the oldest) with the rows it names, and money
 *     uses that no statement has are told in words of their own (security review portion 47).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.4).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { dt, day, num } from './shared.js';
import { money as fmtMoney } from '/js/format.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Num } from '/components/List.js';
import { Note } from '/components/Note.js';
import { Stack } from '/components/Layout.js';

const S = (key, params) => t('admin.fed.work.' + key, params);
const signed = (n) => (n > 0 ? `+${num(n)}` : num(n));
/** Money amounts are integer micro-units (6 decimals), as every money row of the node. */
const money = (net) => Object.entries(net ?? {}).map(([cur, n]) => `${n > 0 ? '+' : ''}${fmtMoney(n / 1_000_000, cur)}`).join(', ');

/** The meta line of one settlement: when, who proposed it and, at a period's end, the money statement. */
function metaOf(s) {
  const base = S('meta', { date: dt(s.at), node: s.proposed_by });
  if (!s.money) return base;
  return `${base}. ${S('money', { from: day(s.money.period_start), to: day(s.money.period_end), net: money(s.money.net) || '0' })}`;
}

/**
 * A difference that names its rows holds back only those rows; one that names none held back the whole proposal. An older
 * one tells only of the money uses that are in no statement and in no newer difference, so each use is counted once.
 */
function differText(m, newest) {
  const codes = (newest ? m.tracking_codes : m.unstated_codes) ?? [];
  const n = newest ? m.differing : m.unstated;
  if (!n || !codes.length) return S('differed', { peer: m.peer, at: dt(m.at) });
  const shown = codes.slice(0, 5).join(', ') + (n > 5 ? ' …' : '');
  return S('differedPart', { peer: m.peer, at: dt(m.at), n: num(n), codes: shown });
}

/** One server that has not confirmed that an erased person's name is out of finished work: how far the asking is, and why. */
function erasedText(r) {
  const n = r.waiting + r.given_up;
  const codes = r.tracking_codes.slice(0, 5).join(', ') + (n > 5 ? ' …' : '');
  const why = r.last ? ` ${S('erasedLast_' + r.last)}` : '';
  if (r.waiting) return S('erasedAsking', { node: r.node_id, n: num(n), until: r.ends_at ? dt(r.ends_at) : '—', codes }) + why;
  return S('erasedGivenUp', { node: r.node_id, n: num(n), codes }) + why;
}

/** The settlements, the proposals waiting, the latest disagreement with each server and those that name money in no statement. */
export function WorkSettlements({ overview }) {
  const w = overview?.work_settlements ?? { settlements: [], waiting: [], mismatches: [] };
  // The list is newest first: the first row of a server is its last difference. An older one is shown too when it names
  // money uses that are in no statement and in no newer row.
  const newest = new Map(w.mismatches.filter(m => !m.reason).reverse().map(m => [m.peer, m]));
  const differ = w.mismatches.filter(m => !m.reason && (m.unstated || newest.get(m.peer) === m));
  // Money uses that no statement has need the operator, so each such row is shown.
  const outside = w.mismatches.filter(m => m.reason);
  return html`
    <${Section} id="adm-fed-09" num="09" title=${S('title')}>
      <${Stack}>
        <${Note} kind="lead">${S('lead')}<//>
        ${(overview?.erased_names?.unanswered ?? []).map(r => html`<${Note} key=${'e' + r.node_id} kind="state" tone=${r.waiting ? undefined : 'attention'}>${erasedText(r)}<//>`)}
        ${w.waiting.map(p => html`<${Note} key=${'w' + p.peer} kind="meta">${S('waiting', { peer: p.peer, at: dt(p.at), n: p.items })}<//>`)}
        ${differ.map(m => html`<${Note} key=${'m' + m.peer + m.at + (m.id ?? '')} kind="meta">${differText(m, newest.get(m.peer) === m)}<//>`)}
        ${outside.map((m, i) => html`<${Note} key=${'o' + m.peer + m.at + i} kind="meta">${S(m.reason === 'late_rows' ? 'lateRows' : 'notStated', { peer: m.peer, at: dt(m.at), n: num(m.differing), id: m.id ?? '' })}<//>`)}
        <${List} cols="name-n-n" labels empty=${S('none')} head=${[S('colServer'), S('colItems'), S('colNet')]}>
          ${w.settlements.map(s => html`
            <${Row} key=${s.id}>
              <${Name} meta=${metaOf(s)}>${s.peer}<//>
              <${Num}>${num(s.items)}<//>
              <${Num} strong>${signed(s.net_morsels)}<//>
            <//>`)}
        <//>
        ${w.settlements.length ? html`<${Note} kind="meta">${S('sign')}<//>` : null}
      <//>
    <//>`;
}
