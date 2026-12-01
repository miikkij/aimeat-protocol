/**
 * @file public/views/appcat/sections/domains.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Own addresses", on the person's own published app: the app on a
 *   domain they hold, such as calendar.example.com, beside its address on this node
 *   (services/app-domains/, wish-appille-oma-domain-fqdn). Each address says whose turn it is and what
 *   the node saw last; one waiting for the owner shows the DNS records to copy, the five steps, and
 *   "Check now". The add form asks for the reason and the end date only where an operator approves.
 *   With more than one address, the owner picks what the others do: redirect to the primary one, or
 *   each serve the app on its own. One read, GET /v1/apps/:owner/:filename/domains, re-read on the SSE
 *   change domain `app-domains`.
 * @structure meta · DomainsSection({ d }) · DomainRow · Records · Steps · AddForm · OthersChoice · refusalText
 * @usage const mod = await import('./sections/domains.js'); html`<${mod.default} d=${d} />`
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { h } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { tOr } from '/js/i18n.js';
import { date, dateTime } from '/js/format.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark, Code } from '/components/Mark.js';
import { Facts } from '/components/Facts.js';
import { Box } from '/components/Box.js';
import { Stack } from '/components/Layout.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Fields } from '/components/Field.js';
import { Choice } from '/components/Choice.js';
import { CopyButton } from '/components/CopyButton.js';
import { getAppDomains, addAppDomain, setAppDomains, checkAppDomain, removeAppDomain, turnWords } from '/js/services/app-domains.js';
import { confirmAsk } from '/views/appcat/dialogs/confirm.js';
import { x } from '/views/appcat/i18n.js';

const html = htm.bind(h);
const X = (key, vars) => x('domains.' + key, vars);

export const meta = { id: 'domains', title: 'domains.title', show: (d) => !!(d && d.isOwnPublished) };

/** Why the server refused, in the page's language when the code is one this section knows. */
export function refusalText(err) {
  const code = err && err.code;
  return code ? tOr('appcat.domains.refused.' + code, err.message) : ((err && err.message) || X('failed'));
}

const TONE = { live: 'fine', failing: 'attention', waiting_dns: 'attention', waiting_approval: 'attention', waiting_certificate: 'attention', suspended: 'danger', declined: 'danger', ended: 'off' };

/** The five steps and where this address stands on them; the current one is named whose turn it is. */
function Steps({ dom }) {
  const step = dom.turn.step;
  const rows = [1, 2, 3, 4, 5].map((n) => {
    const done = n < step || dom.state === 'live';
    const now = n === step && dom.state !== 'live';
    const words = n === 3 && !dom.approval.required ? X('step.3none') : X('step.' + n);
    return { key: String(n), k: `${n}`, v: now ? html`<strong>${words}</strong>` : words, sub: now ? turnWords(dom) : (done ? '✓' : undefined), state: now ? 'attention' : (done ? 'fine' : undefined) };
  });
  return html`<${Facts} rows=${rows} />`;
}

/** The records the owner adds where the domain was bought, each with a copy button. */
function Records({ dom }) {
  const row = (r) => ({
    key: `${r.type}-${r.value}`, k: r.type,
    v: html`<${Code}>${r.name}<//> → <${Code}>${r.value}<//> <${CopyButton} text=${r.value} />`,
    sub: r.why === 'ownership' ? X('records.ownership') : X('records.pointsHere'),
  });
  return html`
    <${Note} kind="quiet">${X('records.lead')}<//>
    <${Facts} rows=${dom.records.map(row)} />
    ${dom.cname_instead ? html`<${Note} kind="aside" size="small">${X('records.cname', { target: dom.cname_instead.value })}<//>` : null}`;
}

function stateWords(dom) {
  if (dom.state === 'live' && dom.certificate.expires_at) return X('liveUntil', { date: date(dom.certificate.expires_at) });
  if (dom.state === 'waiting_certificate' && dom.certificate.status === 'failed') return X('state.certificateFailed');
  return X('state.' + dom.state);
}

/** One address: its name, whether it is primary, its state; the records and the steps while it waits. */
function DomainRow({ dom, onCheck, onPrimary, onRemove }) {
  const waiting = dom.state === 'waiting_dns' || dom.state === 'failing';
  return html`
    <${Box} tone=${dom.turn.whose === 'owner' ? 'waiting' : undefined} name=${dom.display}
      marks=${dom.primary ? html` <${Mark} kind="status">${X('primary')}<//>` : null}
      end=${html`<${Mark} kind="status" tone=${TONE[dom.state] || 'off'}>${stateWords(dom)}<//>`}
      doors=${html`
        ${dom.served ? html`<${Action} small href=${dom.url} newTab>${X('open')}<//>` : null}
        ${dom.state === 'live' ? null : html`<${Action} small onClick=${() => onCheck(dom)}>${X('checkNow')}<//>`}
        ${dom.primary ? null : html`<${Action} small onClick=${() => onPrimary(dom)}>${X('makePrimary')}<//>`}
        <${Action} small tone="danger" onClick=${() => onRemove(dom)}>${X('remove')}<//>`}>
      <${Note} kind=${dom.turn.whose === 'owner' ? 'report' : 'hint'}>${dom.turn.whose ? X('whose.' + dom.turn.whose) + ' ' : ''}${turnWords(dom)}<//>
      ${dom.state === 'live' && !dom.primary && dom.others === 'redirect' ? html`<${Note} kind="quiet">${X('redirects')}<//>` : null}
      ${waiting ? html`<${Records} dom=${dom} />` : null}
      ${dom.state !== 'live' ? html`<${Steps} dom=${dom} />` : null}
      ${dom.dns ? html`<${Note} kind="quiet" size="small">${X('lastCheck', { when: dateTime(dom.dns.checked_at) })}<//>` : null}
    <//>`;
}

/** The add form: the address, whether it is primary, and the reason and end date where an operator approves. */
function AddForm({ view, onAdd }) {
  const [domain, setDomain] = useState('');
  const [primary, setPrimary] = useState('extra');
  const [reason, setReason] = useState('');
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const asks = !view.may_add_directly;
  const send = async () => {
    if (!domain.trim() || busy) return;
    setBusy(true);
    const done = await onAdd({
      domain: domain.trim(), ...(primary === 'primary' ? { primary: true } : {}),
      ...(asks ? { reason: reason.trim(), ...(until ? { until } : {}) } : {}),
    });
    setBusy(false);
    if (done) { setDomain(''); setReason(''); setUntil(''); setPrimary('extra'); }
  };
  return html`
    <${Fields} plain chapter>
      <${TextField} label=${X('add.domain')} hint=${X('add.domainHint')} code value=${domain} placeholder="calendar.example.com"
        onInput=${setDomain} onEnter=${send} />
      ${view.domains.length ? html`<${Choice} label=${X('add.role')} value=${primary} onChange=${setPrimary}
        options=${[['extra', X('add.extra')], ['primary', X('add.primary')]]} />` : null}
      ${asks ? html`
        <${TextArea} label=${X('add.reason')} hint=${X('add.reasonHint')} rows=${2} maxLength=${500} value=${reason} onInput=${setReason} />
        <${TextField} label=${X('add.until')} hint=${X('add.untilHint')} type="date" value=${until} onInput=${setUntil} />` : null}
    <//>
    <${Note} kind="aside" size="small" chapter>${asks ? X('add.asideOperator') : X('add.asideDirect')}<//>
    <${Actions} chapter><${Loud} control disabled=${busy || !domain.trim()} onClick=${send}>${X('add.send')}<//><//>`;
}

/** What the app's other addresses do. Shown when it has more than one. */
function OthersChoice({ value, onChange }) {
  return html`
    <${Fields} plain chapter>
      <${Choice} boxed dot name="domains-others" label=${X('others.label')} value=${value} onChange=${onChange}
        options=${[
          { value: 'redirect', label: X('others.redirect'), hint: X('others.redirectHint') },
          { value: 'site', label: X('others.site'), hint: X('others.siteHint') },
        ]} />
    <//>`;
}

export default function DomainsSection({ d }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [refused, setRefused] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await getAppDomains(d.owner, d.filename);
      setView(r.data);
      setError('');
    } catch (err) {
      console.warn('[appcat] the app addresses could not be read', err);
      setError(refusalText(err));
    }
  }, [d.owner, d.filename]);
  useEffect(() => { setView(null); setRefused(''); load(); }, [load]);
  useEffect(() => onLiveUpdate(['app-domains'], () => load()), [load]);

  /** Run one change; the refusal stands under the section in words. True when it went through. */
  const act = async (fn, word) => {
    setRefused('');
    try {
      const r = await fn();
      if (word) d.notice(typeof word === 'function' ? word(r) : word, 'success');
      await load();
      return true;
    } catch (err) {
      console.warn('[appcat] an app address change was refused', err);
      setRefused(refusalText(err));
      return false;
    }
  };
  const add = (body) => act(() => addAppDomain(d.owner, d.filename, body), (r) => X('done.' + ((r && r.data && r.data.outcome) || 'added')));
  const check = (dom) => act(() => checkAppDomain(d.owner, d.filename, dom.domain), X('done.checked'));
  const primary = (dom) => act(() => setAppDomains(d.owner, d.filename, { primary: dom.domain }), X('done.primary'));
  const others = (value) => act(() => setAppDomains(d.owner, d.filename, { others: value }), X('done.others'));
  const remove = async (dom) => {
    if (!(await confirmAsk(X('removeAsk', { domain: dom.display }), { danger: true }))) return;
    await act(() => removeAppDomain(d.owner, d.filename, dom.domain), X('done.removed'));
  };

  if (error) return html`<${Note} kind="hint" chapter>${error}<//>`;
  if (!view) return html`<${Note} kind="hint" chapter>${X('loading')}<//>`;
  if (!view.ready) return html`<${Note} kind="lead" chapter>${X('notReady')}<//>`;

  const full = view.domains.length >= view.max_per_app;
  return html`
    <${Note} kind="lead" chapter>${X('lead')}<//>
    ${view.domains.length ? html`<${Stack} gap="medium">${view.domains.map((dom) => html`<${DomainRow} key=${dom.domain} dom=${dom} onCheck=${check} onPrimary=${primary} onRemove=${remove} />`)}<//>` : null}
    ${view.app_url ? html`<${Facts} rows=${[{ key: 'own', k: X('appHost'), v: html`<${Code}>${view.app_url}<//>`, sub: X('appHostSub') }]} />` : null}
    ${view.domains.length > 1 ? html`<${OthersChoice} value=${view.others} onChange=${others} />` : null}
    ${view.mode === 'off'
      ? html`<${Note} kind="aside" chapter>${X('off')}<//>`
      : full ? html`<${Note} kind="aside" chapter>${X('full', { n: view.max_per_app })}<//>` : html`<${AddForm} view=${view} onAdd=${add} />`}
    ${view.certificates ? null : html`<${Note} kind="aside" size="small" chapter>${X('noCertificates')}<//>`}
    ${refused ? html`<${Note} kind="report" tone="refused" chapter>${refused}<//>` : null}
    <${Note} kind="aside" chapter>${X('beforeSelling')}<//>
    <${Note} kind="aside" tone="suggestion" chapter>${X('aiExample')}<//>`;
}
