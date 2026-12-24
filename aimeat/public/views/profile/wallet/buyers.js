/**
 * @file public/views/profile/wallet/buyers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The wallet's list of the contracts buyers hold with this account on the EXCHANGE: what
 *   each may use, how much they used and paid, what they paid for and have not used, and the button that
 *   ends the contract: at once when nothing paid is left, otherwise when the paid term ends, with a button
 *   that takes that back until then. A contract goes on after its listing is taken down, so this is where
 *   the seller finds it (Jouni, 2026-12-22). Read from GET /v1/exchange/provider/entitlements by
 *   wallet-tab.js, ended with POST /v1/exchange/provider/entitlements/end.
 * @structure secBuyers(ctx, n) · buyerRow(row, ctx) · buyerAction(row, key, ctx)
 * @usage import { secBuyers } from './buyers.js';
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, coherence C3).
 */
import { h } from 'preact';
import htm from 'htm';
import { Section } from '/components/Section.js';
import { List, Row, Name, Num, When, Doors, More } from '/components/List.js';
import { Figure } from '/components/Figure.js';
import { Action } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { x, money, dateWord, shortName } from './frame.js';

const html = htm.bind(h);

/** What the buyer has paid for and not used, or that nothing is left, or that the contract has ended. */
function leftWords(row) {
  if (row.state === 'revoked') return x('buyers.ended');
  if (row.granted) return x('buyers.granted');
  if (!row.paidLeft) return x('buyers.nothingLeft');
  const month = row.paidLeft.model === 'subscription';
  const value = month ? { date: dateWord(row.paidLeft.validUntil) } : { n: row.paidLeft.callsRemaining };
  if (row.endsWithTerm) return x(month ? 'buyers.endsOn' : 'buyers.endsAfterCalls', value);
  return x(month ? 'buyers.paidUntil' : 'buyers.callsLeft', value);
}

/** What the seller can do with a live contract: end it now, end it with its paid term, or take that end back. */
function buyerAction(row, key, ctx) {
  const busy = ctx.busy === `buyer:${key}`;
  if (row.paidLeft && row.endsWithTerm) {
    return html`<${Action} small soft disabled=${busy} onClick=${() => ctx.keepContract(row, key)}>${x('buyers.keep')}<//>`;
  }
  return html`<${Action} small soft tone="danger" disabled=${busy} onClick=${() => ctx.endContract(row, key)}>${x(row.paidLeft ? 'buyers.endWithTerm' : 'buyers.end')}<//>`;
}

/** One contract: the buyer, what it is for, what is left of it, and what the seller can do with it. */
function buyerRow(row, ctx) {
  const key = `${row.granted ? 'grant' : 'contract'}|${row.consumerGaii}|${row.ext}|${row.action}`;
  const live = row.state !== 'revoked';
  // Free access the seller gave is withdrawn where it was given, so it has no button here.
  const doors = !live || row.granted
    ? html`<${Mark} kind="status" tone="off">${x(live ? 'buyers.guest' : 'buyers.ended')}<//>`
    : buyerAction(row, key, ctx);
  return html`
    <${Row} key=${key}>
      <${Name} meta=${`${row.capability} · ${leftWords(row)}`}>${shortName(row.consumerGaii)}<//>
      <${When}>${dateWord(row.lastUsedAt)}<//>
      <${Num}><${Figure} small end tone=${live ? undefined : 'dim'} n=${row.unit === 'money' ? money(row.settledUnits, row.currency) : x('buyers.free')}
        sub=${x('buyers.uses', { n: row.calls })} /><//>
      <${Doors}>${doors}<//>
    <//>`;
}

/** The section: drawn only when somebody holds a contract with this account. */
export function secBuyers(ctx, n) {
  const { rows, total } = ctx.buyers;
  return html`
    <${Section} id="wal-buyers" num=${n} title=${x('secBuyers')} count=${x('secBuyersSub', { n: total })}>
      <${Note} kind="lead">${x('buyers.intro')}<//>
      <${List} cols="name-when-amount-doors" keepCols apart head=${[x('buyers.colBuyer'), x('buyers.colChanged'), { label: x('buyers.colPaid'), num: true }, '']}>
        ${rows.map((row) => buyerRow(row, ctx))}
      <//>
      <${More} label=${x('showMore', { shown: rows.length, total })} onMore=${rows.length < total ? () => ctx.moreBuyers() : null} />
    <//>`;
}
