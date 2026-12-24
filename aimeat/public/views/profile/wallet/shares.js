/**
 * @file public/views/profile/wallet/shares.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shares of a sale between two people, in the wallet. Two lists: the entries owed to the
 *   person (inside the money section), and the shares the person owes to others (a section of its own).
 *   A share paid outside this server, for example by bank transfer, is recorded here: the one who owes it
 *   marks it paid with a reference, and the one who receives it sees the mark and may report that the
 *   money did not arrive (Jouni, 2026-12-24). Read from GET /v1/commerce/beneficiary/earnings and
 *   /obligations by wallet-tab.js, written with POST /v1/commerce/beneficiary/paid-outside and .../contest.
 * @structure shareRow(entry, i, ctx) · secOwed(ctx, n) · owedRow(entry, ctx) · shareForm(ctx, form)
 * @usage import { shareRow, secOwed } from './shares.js';
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial; shareRow moved here from rows.js, with the receiver's answer.
 */
import { h } from 'preact';
import htm from 'htm';
import { Section } from '/components/Section.js';
import { Tabs } from '/components/Tabs.js';
import { List, Row, Name, Desc, Num, Doors, Panel, More } from '/components/List.js';
import { Figure } from '/components/Figure.js';
import { Action } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { TextField } from '/components/TextField.js';
import { x, money, dateWord, timeWord, shortName } from './frame.js';

const html = htm.bind(h);

const shareWord = (status) => (x('share.' + status) !== 'walpage.share.' + status ? x('share.' + status) : status);
const PAID = new Set(['released', 'paid']);

/** What the share came from: the sold thing, else its reference. */
function whatOf(entry) {
  const code = String(entry.tracking_code || entry.reference || '');
  const m = code.match(/apptool:[^/]+\/([^:]+):([^:]+)/);
  return m ? `${m[1]} · ${m[2]}` : (entry.reference || code || x('share.entry'));
}

/** One text field with its button, opened under a share: the reference of a payment, or why none was received. */
function shareForm(ctx, { lead, label, placeholder = undefined, max,button, need, onSend }) {
  const value = ctx.shareDraft;
  const send = () => onSend(value.trim());
  const ready = !need || !!value.trim();
  return html`
    <${Panel}>
      <${Note} kind="lead">${lead}<//>
      <${TextField} box label=${label} maxLength=${max} value=${value} placeholder=${placeholder} spellCheck=${false}
        onInput=${(v) => ctx.setShareDraft(v)} onEnter=${() => { if (ready && ctx.busy !== 'share') send(); }}
        actions=${html`<${Action} small disabled=${ctx.busy === 'share' || !ready} onClick=${send}>${button}<//>`} />
      ${ctx.shareMsg ? html`<${Note} kind="message" error=${!!ctx.shareMsg.error}>${ctx.shareMsg.text}<//>` : null}
    <//>`;
}

/** What was said of a payment made outside the server, as one line under a share. `mine` is the receiver's reading. */
function outsideWords(o, mine) {
  if (!o) return '';
  if (o.contested) {
    return `${x(mine ? 'share.contestedByYou' : 'share.contested', { date: dateWord(o.contested_at), reference: o.reference })}${o.contest_reason ? `: ${o.contest_reason}` : ''}`;
  }
  return x(mine ? 'share.markedPaid' : 'share.youMarkedPaid', { date: dateWord(o.marked_at), reference: o.reference });
}

/** One share owed to the person. */
export function shareRow(entry, i, ctx) {
  const status = entry.status || 'accrued';
  const o = entry.outside_payment;
  const key = `in|${entry.tracking_code}|${entry.from}`;
  const open = ctx.openShare === key;
  const said = status === 'paid' && entry.payout_rail !== 'outside' ? '' : outsideWords(o, true);
  const mayContest = status === 'paid' && entry.payout_rail === 'outside';
  return html`
    <${Row} key=${entry.tracking_code || i} open=${open}>
      <${Name} meta=${`${entry.released_at ? `${dateWord(entry.released_at)} ${timeWord(entry.released_at)} · ` : ''}${shareWord(status)}`} desc=${said || undefined}>${whatOf(entry)}<//>
      <${Desc}>${entry.buyer ? x('share.buyer', { name: shortName(entry.buyer) }) : ''}${entry.note ? ` · ${entry.note}` : ''}<//>
      <${Num}><${Figure} small end tone=${PAID.has(status) ? 'fine' : undefined} n=${money(entry.amount, entry.currency)} /><//>
      <${Doors}>${mayContest
        ? html`<${Action} small soft expanded=${open} onClick=${() => ctx.toggleShare(key)}>${open ? x('close') : x('share.contest')}<//>`
        : html`<${Mark} kind="status" tone=${status === 'accrued' ? 'off' : 'fine'}>${shareWord(status)}<//>`}<//>
      ${open && mayContest ? shareForm(ctx, {
        lead: x('share.contestLead', { name: shortName(entry.from), reference: o?.reference || '' }), label: x('share.contestReason'), max: 500,
        button: x('share.contestSend'), need: false, onSend: (reason) => ctx.contestShare(entry, reason),
      }) : null}
    <//>`;
}

/** One share the person owes: to whom, how much, and the mark that it was paid outside the server. */
function owedRow(entry, ctx) {
  const status = entry.status || 'accrued';
  const key = `out|${entry.tracking_code}|${entry.beneficiary}`;
  const open = ctx.openShare === key;
  const owed = status === 'accrued' || status === 'released';
  const said = status === 'paid' && entry.payout_rail !== 'outside' ? '' : outsideWords(entry.outside_payment, false);
  return html`
    <${Row} key=${key} open=${open}>
      <${Name} meta=${`${dateWord(entry.at)} · ${whatOf(entry)}`} desc=${said || undefined}>${shortName(entry.beneficiary)}<//>
      <${Desc}><${Mark} kind="status" tone=${status === 'paid' ? 'fine' : owed ? 'attention' : 'off'}>${shareWord(status)}<//><//>
      <${Num}><${Figure} small end tone=${owed ? undefined : 'dim'} n=${money(entry.amount, entry.currency)} /><//>
      <${Doors}>${owed ? html`<${Action} small soft expanded=${open} onClick=${() => ctx.toggleShare(key)}>${open ? x('close') : x('owed.markPaid')}<//>` : null}<//>
      ${open && owed ? shareForm(ctx, {
        lead: x('owed.markLead', { name: shortName(entry.beneficiary), sum: money(entry.amount, entry.currency) }), label: x('owed.reference'), placeholder: x('owed.referencePlaceholder'), max: 200,
        button: x('owed.markSend'), need: true, onSend: (reference) => ctx.markSharePaid(entry, reference),
      }) : null}
    <//>`;
}

/** The section: drawn only when the person owes, or has owed, a share of a sale to somebody. */
export function secOwed(ctx, n) {
  const { rows, total, status, all } = ctx.owed;
  return html`
    <${Section} id="wal-owed" num=${n} title=${x('secOwed')} count=${x('secBuyersSub', { n: all })}>
      <${Note} kind="lead">${x('owed.intro')}<//>
      <${Tabs} tone="filter" label=${x('owed.filter')} value=${status} onSelect=${(v) => ctx.filterOwed(v)}
        items=${[{ value: '', label: x('filter.all') }, ...['accrued', 'released', 'paid'].map((v) => ({ value: v, label: shareWord(v) }))]} />
      <${List} cols="name-when-amount-doors" keepCols empty=${x('owed.none')} head=${[x('owed.colReceiver'), x('owed.colState'), { label: x('share.colShare'), num: true }, '']}>
        ${rows.map((e) => owedRow(e, ctx))}
      <//>
      <${More} label=${x('showMore', { shown: rows.length, total })} onMore=${rows.length < total && rows.length < 1000 ? () => ctx.moreOwed() : null} />
    <//>`;
}
