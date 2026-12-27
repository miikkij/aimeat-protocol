/**
 * @file agent-card-mandates.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The "Mandates" line of an agent's opened card (Settings & Controls > Agents), and what
 *   opens under it: the mandates that wait for the owner's signature, the mandates in force and the
 *   ended ones with how many times each was shown, the form that makes one with what the counterparty
 *   will see before the owner signs, and the mandates other parties' agents showed to this agent.
 *   A mandate is a signed statement for a counterparty outside this AIMEAT: what the agent may do, in
 *   whose name, within which limit and until when (services/mandate/ on the server).
 *
 *   The owner signs here, signed in themselves: POST /v1/mandates and POST /v1/mandates/:id/sign
 *   refuse every other caller. The line draws nothing while the operator has the feature off and the
 *   account has no mandate. It reads again on `aimeat-live-update`.
 * @structure MandatesLine({ agent, showToast })
 * @usage html`<${MandatesLine} agent=${agent} showToast=${showToast} />`
 * @version-history
 *   v1.0.1 -- 2026-12-07 -- The line is named part "mandates", so the Agents page scrolls to it when
 *     the address asked for it.
 *   v1.0.0 -- 2026-12-05 -- Initial (NextGen 2026-12, feature 4; board O06-Agentit).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { date } from '/js/format.js';
import { STATE_TONE, stateWord, limitWords, mandateRows, untilDate, permWord } from '/js/mandate-words.js';
import { CardLine } from '/components/OpenCard.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { Fields } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Check } from '/components/Check.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { useConfirm } from '/components/Modal.js';
import { NOT_IN_WILDCARD } from '/js/scope-model.js';

const m = (key, vars) => t('mandate.' + key, vars);

/** The agent's permissions a mandate usually names: the ones that reach another party. */
const OUTWARD_WORDS = ['messages:send', 'commerce:buy', 'exchange:write', 'work:request', 'mcp:use', 'finance:write'];
const PERS = ['order', 'day', 'month', 'total'];
const DAY_MS = 86400000;

/**
 * Whether the address asks for the Mandates part (`?tab=agents&agent=<name>&section=mandates`, the
 * address a prepared mandate's notice gives). The Agents page opens the agent's card from `agent`
 * and the profile shell keeps `section`; the first card that draws takes it out of the address, so
 * a card opened later stays closed.
 */
function takeAsked() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('section') !== 'mandates') return false;
    url.searchParams.delete('section');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    return true;
  } catch (err) { swallowed('agent-card: mandates address', err); return false; }
}

const holds = (scopes, word) => scopes.includes(word) || scopes.includes(`${word.split(':')[0]}:*`)
  || (scopes.includes('*') && !NOT_IN_WILDCARD.includes(word));
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
/** "1 500,50" or "1500.5" as a number; NaN for anything else. */
const amountOf = (text) => Number(String(text).replace(/\s/g, '').replace(',', '.'));
/** An identity as a person reads it: the agent's name and whose agent it is. */
function whoOf(identity) {
  const at = String(identity || '').lastIndexOf('@');
  const local = at > 0 ? identity.slice(0, at) : String(identity || '');
  const [agent, owner] = local.includes('#') ? local.split('#') : ['', local];
  return agent ? `${agent} (${owner})` : owner;
}

/** The sentence under a mandate's name: in whose name, the limit, until when, how often it was shown. */
function rowWords(x) {
  const parts = [m('row.inNameOf', { name: x.in_name_of?.name || '' })];
  if (x.limit) parts.push(`${limitWords(x.limit)}.`);
  if (x.state === 'prepared') {
    parts.push(m('row.until', { date: untilDate(x.valid_until) }));
    parts.push(x.prepared_by ? m('row.prepared', { by: whoOf(x.prepared_by) }) : m('row.preparedNoWho'));
    return parts.join(' ');
  }
  if (x.state === 'withdrawn') { parts.push(m('row.withdrawn', { date: date(x.withdrawn_at || x.valid_until) })); return parts.join(' '); }
  if (x.state === 'expired') { parts.push(m('row.expired', { date: untilDate(x.valid_until) })); return parts.join(' '); }
  parts.push(m('row.until', { date: untilDate(x.valid_until) }));
  parts.push(x.shown > 0 ? tn('mandate.row.shown', x.shown) : m('row.notShown'));
  if (x.checked > 0) parts.push(tn('mandate.row.checked', x.checked));
  return parts.join(' ');
}

function MandateBox({ x, busy, onSign, onWithdraw }) {
  const live = x.state === 'in_force' || x.state === 'narrowed' || x.state === 'agent_removed';
  const tone = x.state === 'prepared' ? 'waiting' : x.state === 'narrowed' ? 'attention' : live ? undefined : 'off';
  return html`
    <${Box} tone=${tone} packed name=${x.what}
      marks=${html`<${Mark} kind="status" tone=${STATE_TONE[x.state]}>${stateWord(x.state)}<//>`}
      doors=${x.state === 'prepared' ? html`
          <${Loud} control disabled=${busy} onClick=${() => onSign(x)}>${m('sign')}<//>
          <${Action} small soft disabled=${busy} onClick=${() => onWithdraw(x)}>${m('decline')}<//>`
        : html`
          ${live ? html`<${Action} small disabled=${busy} onClick=${() => onWithdraw(x)}>${m('withdraw')}<//>` : null}
          ${x.check_url ? html`<${Action} small soft copy=${x.check_url} copiedLabel=${m('copied')}>${m('copyCheck')}<//>` : null}
          ${x.check_url ? html`<${Action} small soft href=${x.check_url} newTab>${m('openCheck')} →<//>` : null}`}>
      <div>${rowWords(x)}</div>
      ${x.state === 'narrowed' ? html`<${Note} kind="message" error>${m('row.narrowed', { words: (x.missing_permissions || []).map(permWord).join(' · ') })}<//>` : null}
    <//>`;
}

function ReceivedBox({ r }) {
  const good = r.genuine && r.presenter_matches && r.state === 'in_force';
  return html`
    <${Box} packed name=${whoOf(r.from)}
      marks=${html`<${Mark} kind="status" tone=${good ? 'fine' : STATE_TONE[r.state] === 'fine' ? 'danger' : STATE_TONE[r.state]}>${good || r.state !== 'in_force' ? stateWord(r.state) : m('state.narrowed')}<//>`}
      doors=${html`<${Action} small soft href=${r.url} newTab>${m('openCheck')} →<//>`}>
      <div>${m('received.row', { name: r.in_name_of?.name || '', what: r.what })} ${r.limit ? `${limitWords(r.limit)}. ` : ''}${m('row.until', { date: untilDate(r.valid_until) })} ${m(r.state_now ? 'received.shownOn' : 'received.checked', { date: date(r.at), node: r.node })}</div>
      ${!r.genuine ? html`<${Note} kind="message" error>${m('received.notGenuine')}<//>` : null}
      ${r.genuine && !r.presenter_matches ? html`<${Note} kind="message" error>${m('received.mismatch')}<//>` : null}
    <//>`;
}

/** The form that makes a mandate, with what the counterparty will see before the owner signs. */
function MakeForm({ agent, data, companies, busy, onMake }) {
  const [what, setWhat] = useState('');
  const [who, setWho] = useState('me');
  const [amount, setAmount] = useState('');
  const [per, setPer] = useState('order');
  const [until, setUntil] = useState('');
  const [picked, setPicked] = useState([]);
  const scopes = agent.default_scopes ?? ['*'];
  const words = OUTWARD_WORDS.filter(w => holds(scopes, w));
  const n = amountOf(amount);
  const amountOk = amount.trim() === '' || (Number.isFinite(n) && n > 0);
  const now = Date.now();
  const maxDays = data.max_days || 365;
  const valid = what.trim().length >= 3 && !!until && amountOk;
  const company = companies.find(c => c.id === who);
  const limit = amount.trim() !== '' && amountOk ? { amount: Math.round(n * 100) / 100, currency: 'EUR', per } : null;
  const body = {
    agent: agent.gaii || agent.name, what: what.trim(), permissions: picked,
    in_name_of: company ? { kind: 'company', company_id: company.id } : { kind: 'person' },
    limit, valid_until: until,
  };
  const preview = {
    agent: agent.gaii, agent_name: agent.display_name || agent.name, what: what.trim() || m('form.whatPlaceholder'),
    in_name_of: company
      ? { kind: 'company', name: company.name, ...(company.businessId ? { business_id: company.businessId } : {}) }
      : { kind: 'person', name: data.person_name || '' },
    limit, valid_until: until || null, permissions: picked,
  };
  const toggle = (w) => setPicked(cur => (cur.includes(w) ? cur.filter(x => x !== w) : [...cur, w]));
  const made = async () => {
    if (await onMake(body)) { setWhat(''); setAmount(''); setUntil(''); setPicked([]); }
  };
  return html`
    <${Stack} gap="medium">
      <${SubHeading}>${m('form.title')}<//>
      <${Fields} cols=${2}>
        <${TextField} label=${m('facts.may')} hint=${m('form.whatHint')} placeholder=${m('form.whatPlaceholder')}
          value=${what} maxLength=${500} onInput=${setWhat} />
        <${Select} label=${m('facts.inNameOf')} value=${who} onChange=${setWho}
          options=${[['me', m('form.me', { name: data.person_name || '' })], ...companies.map(c => [c.id, c.name])]} />
        <${TextField} label=${m('form.limit')} hint=${m('form.limitHint')} inputMode="decimal" value=${amount}
          invalid=${!amountOk} onInput=${setAmount} />
        <${Select} label=${m('form.per')} value=${per} onChange=${setPer} options=${PERS.map(p => [p, m('per.' + p)])} />
        <${TextField} label=${m('facts.until')} hint=${m('form.untilHint', { days: maxDays })} type="date"
          min=${dayOf(now + DAY_MS)} max=${dayOf(now + maxDays * DAY_MS)} value=${until} onInput=${setUntil} />
      <//>
      ${words.length ? html`
        <${Stack} gap="small">
          <${SubHeading} level=${4} desc=${m('form.permsHint')}>${m('form.perms')}<//>
          ${words.map(w => html`<${Check} key=${w} checked=${picked.includes(w)} onChange=${() => toggle(w)}>${permWord(w)}<//>`)}
        <//>` : null}
      <${Box} tone="statement" packed name=${m('form.preview')}>
        <${Facts} rows=${mandateRows(preview, { signer: m('signerThis', { host: window.location.host }) })} />
      <//>
      <${Actions}>
        <${Loud} control disabled=${!valid || busy} onClick=${made}>${m('form.make')}<//>
      <//>
    <//>`;
}

export function MandatesLine({ agent, showToast }) {
  const gaii = agent.gaii || '';
  const [data, setData] = useState(null);
  const [companies, setCompanies] = useState([]);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(takeAsked);
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(() => apiGet('/v1/mandates')
    .then(r => setData(r?.data ?? null))
    .catch(err => { swallowed('agent-card: mandates', err); setData(null); }), []);
  useEffect(() => {
    load();
    window.addEventListener('aimeat-live-update', load);
    return () => window.removeEventListener('aimeat-live-update', load);
  }, [load]);
  // The companies the owner may name are read when the part opens.
  useEffect(() => {
    if (!open) return;
    apiGet('/v1/companies?per_page=100')
      .then(r => setCompanies(r?.data?.companies ?? []))
      .catch(err => { swallowed('agent-card: mandate companies', err); setCompanies([]); });
  }, [open]);

  if (!data) return null;
  const mine = (data.mandates || []).filter(x => x.agent === gaii);
  const received = (data.received || []).filter(r => r.to === gaii);
  // Off and nothing to show: the card stays as it was.
  if (!data.enabled && mine.length === 0 && received.length === 0) return null;

  const count = (states) => mine.filter(x => states.includes(x.state)).length;
  const waiting = count(['prepared']);
  const inForce = count(['in_force']);
  const stopped = count(['narrowed', 'agent_removed']);
  const ended = count(['withdrawn', 'expired']);
  const summary = [
    inForce ? m('sum.inForce', { n: inForce }) : null,
    waiting ? m('sum.waiting', { n: waiting }) : null,
    stopped ? m('sum.notInForce', { n: stopped }) : null,
    ended ? m('sum.ended', { n: ended }) : null,
    received.length ? m('sum.received', { n: received.length }) : null,
  ].filter(Boolean).join(' · ') || m('none');

  async function run(work, done) {
    setBusy(true);
    try {
      await work();
      showToast?.(done, 'success');
      await load();
      return true;
    } catch (err) {
      swallowed('agent-card: mandate change', err);
      showToast?.(err?.message || m('failed'), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }
  const onMake = (body) => run(() => apiPost('/v1/mandates', body), m('made'));
  const onSign = (x) => run(() => apiPost(`/v1/mandates/${encodeURIComponent(x.id)}/sign`, {}), m('made'));
  const onWithdraw = (x) => (x.state === 'prepared'
    ? run(() => apiPost(`/v1/mandates/${encodeURIComponent(x.id)}/withdraw`, {}), m('declined'))
    : confirm(m('withdrawAsk'), () => run(() => apiPost(`/v1/mandates/${encodeURIComponent(x.id)}/withdraw`, {}), m('withdrawn')),
      { danger: true, confirmLabel: m('withdraw'), cancelLabel: m('keep') }));

  const order = { prepared: 0, narrowed: 1, agent_removed: 1, in_force: 2, withdrawn: 3, expired: 3 };
  const sorted = [...mine].sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9));

  return html`
    <${CardLine} part="mandates" label=${html`<${HelpLabel} term="agent.mandate" label=${m('label')}>${m('label')}<//>`} below=${open && html`
      <${Stack} gap="section">
        ${sorted.length ? html`
          <${Stack} gap="medium">
            ${sorted.map(x => html`<${MandateBox} key=${x.id} x=${x} busy=${busy} onSign=${onSign} onWithdraw=${onWithdraw} />`)}
          <//>` : null}
        ${data.enabled
          ? html`<${MakeForm} agent=${agent} data=${data} companies=${companies} busy=${busy} onMake=${onMake} />`
          : html`<${Note} kind="hint">${m('off')}<//>`}
        ${received.length ? html`
          <${Stack} gap="medium">
            <${SubHeading}>${m('received.title')}<//>
            ${received.map(r => html`<${ReceivedBox} key=${r.id} r=${r} />`)}
          <//>` : null}
        <${Note} kind="hint">${m('note')} ${m('note2')}<//>
        <${ConfirmUI} />
      <//>`}>
      <span>${summary}</span>
      <${Action} small soft onClick=${() => setOpen(v => !v)}>${open ? m('close') : m('open')} →<//>
    <//>
  `;
}
