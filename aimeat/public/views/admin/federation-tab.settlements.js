/**
 * @file federation-tab.settlements.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 09 of the Federation page: the daily settlements of work with other servers
 *   (federation phase 5.4, services/federation/work/settlement.ts). Each row is one settlement both
 *   servers signed, with its net in morsels from this server's view and, at a period's end, the
 *   statement of money use the creditor invoices on. A proposal still waiting for its answer and a day
 *   the two books differed stand above the list. It reads `work_settlements` of the page's one
 *   overview read, so it refreshes with the page on the federation live event; nothing here is pressed.
 *
 *   The parts draw library components and pass them data; they write no class.
 * @structure WorkSettlements({ overview })
 * @usage html`<${WorkSettlements} overview=${overview} />` in FederationTab (federation-tab.js)
 * @version-history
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

/** The settlements, the proposals waiting and the latest disagreement with each server. */
export function WorkSettlements({ overview }) {
  const w = overview?.work_settlements ?? { settlements: [], waiting: [], mismatches: [] };
  const lastDiffer = [...new Map(w.mismatches.map(m => [m.peer, m])).values()];
  return html`
    <${Section} id="adm-fed-09" num="09" title=${S('title')}>
      <${Stack}>
        <${Note} kind="lead">${S('lead')}<//>
        ${w.waiting.map(p => html`<${Note} key=${'w' + p.peer} kind="meta">${S('waiting', { peer: p.peer, at: dt(p.at), n: p.items })}<//>`)}
        ${lastDiffer.map(m => html`<${Note} key=${'m' + m.peer} kind="meta">${S('differed', { peer: m.peer, at: dt(m.at) })}<//>`)}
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
