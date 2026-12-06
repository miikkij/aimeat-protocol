/**
 * @file public/js/mandate-words.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words of an agent mandate, for the two pages that show one: the Valtakirjat part of
 *   an agent's card (views/profile/agents/agent-card-mandates.js) and the public check page
 *   (views/mandate-record.js, on the signed-record page views/attestation-open.js). One place says a state, a limit and the facts of a mandate, so the owner
 *   reads before signing exactly what the counterparty reads after.
 * @structure STATE_TONE · stateWord · limitWords · untilDate · permWord · mandateRows
 * @usage html`<${Facts} rows=${mandateRows(mandate)} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import { t } from '/js/i18n.js';
import { money, date } from '/js/format.js';

const m = (key, vars) => t('mandate.' + key, vars);

/** The tone of a state mark (components/Mark.js, kind "status"). */
export const STATE_TONE = {
  prepared: 'attention', in_force: 'fine', withdrawn: 'off', expired: 'off', narrowed: 'danger', agent_removed: 'danger',
};

export function stateWord(state) {
  return m('state.' + (STATE_TONE[state] ? state : 'withdrawn'));
}

/** "at most 500,00 € per order", or the sentence that says the mandate names no amount. */
export function limitWords(limit) {
  if (!limit || typeof limit.amount !== 'number') return m('limit.none');
  return m('limit.' + (['order', 'day', 'month', 'total'].includes(limit.per) ? limit.per : 'order'), { amount: money(limit.amount, limit.currency || 'EUR') });
}

/**
 * The last day of a mandate. The end is the end of that day in UTC (the server stores a picked date
 * that way), so the day is written in UTC: the reader's own clock would move it to the next day.
 */
export function untilDate(s) {
  return s ? date(s, { timeZone: 'UTC' }) : '';
}

/** One permission word as a counterparty reads it ("send messages"); a word with no text of its own stays as it is. */
export function permWord(word) {
  const key = 'mandate.perm.' + String(word).replace(':', '_');
  const v = t(key);
  return v && v !== key ? v : String(word);
}

/**
 * The facts of one mandate as rows for Facts: the agent, in whose name, what it may do, the limit,
 * until when, and who signed. `x` is a mandate as GET /v1/mandates or GET /v1/mandates/:id answers
 * it; `signer` is the name of the service that signs or signed.
 * @param {any} x
 * @param {{ signer?: string }} [opts]
 */
export function mandateRows(x, opts = {}) {
  const { signer } = opts;
  const permissionWords = (x.permissions || []).map(permWord);
  return [
    { k: m('facts.agent'), v: x.agent_name || x.agent, sub: x.agent && x.agent !== x.agent_name ? x.agent : undefined },
    {
      k: m('facts.inNameOf'), v: x.in_name_of?.name || '',
      sub: x.in_name_of?.kind === 'company'
        ? (x.in_name_of.business_id ? m('facts.companyWithId', { id: x.in_name_of.business_id }) : m('facts.company'))
        : m('facts.person'),
    },
    { k: m('facts.may'), v: x.what },
    { k: m('facts.limit'), v: limitWords(x.limit) },
    { k: m('facts.until'), v: untilDate(x.valid_until) || '—' },
    permissionWords.length ? { k: m('facts.permissions'), v: permissionWords.join(' · ') } : null,
    signer ? { k: m('facts.signer'), v: signer } : null,
  ];
}
