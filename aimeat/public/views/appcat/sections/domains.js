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
 *   v1.0.1 — 2026-12-22 — A taken domain shows the TXT record that proves it is the person's, with its copy
 *     button; a step is ticked only when it happened (domain-steps.js); an add that comes back suspended
 *     says so; the Remove question has a title and its own button word; after an act whose button is
 *     gone the focus is on the domain's row or the add field.
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { h } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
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
import { domainSteps, asksForRecords } from '/views/appcat/sections/domain-steps.js';
import { x } from '/views/appcat/i18n.js';

const html = htm.bind(h);
const X = (key, vars) => x('domains.' + key, vars);

export const meta = { id: 'domains', title: 'domains.title', show: (d) => !!(d && d.isOwnPublished) };

/** The TXT record that proves a domain another account has is this person's ({ name, value }), when the refusal gives one. */
const proofOf = (err) => (err && err.response && err.response.error && err.response.error.details && err.response.error.details.proof) || null;

/** Why the server refused, in the page's language when the code is one this section knows. */
export function refusalText(err) {
  const code = err && err.code;
  if (proofOf(err)) return X('refused.takenProof');
  return code ? tOr('appcat.domains.refused.' + code, err.message) : ((err && err.message) || X('failed'));
}

const ADD_FIELD = 'own-domain-add';
const rowId = (domain) => `own-domain-${domain}`;
/**
 * After an act whose own button is gone (Remove, Make primary, Check now of a domain that went live) the
 * focus is on nothing: it goes to that domain's first control, else to the add field, else to the
 * section's own. A focus the person has moved meanwhile stays where it is.
 */
const focusAfter = (domain) => {
  if (document.activeElement && document.activeElement !== document.body) return;
  const el = document.getElementById(rowId(domain))?.querySelector('a, button') || document.getElementById(ADD_FIELD)
    || document.querySelector('#appcat-sec-domains :is(button, summary, a)');
  if (el instanceof HTMLElement) el.focus();
};

const TONE = { live: 'fine', failing: 'attention', waiting_dns: 'attention', waiting_approval: 'attention', waiting_certificate: 'attention', suspended: 'danger', declined: 'danger', ended: 'off' };

/** The five steps, ticked as the server's answer proves them (domain-steps.js); the current one says whose turn it is. */
function Steps({ dom }) {
  const rows = domainSteps(dom).map(({ n, done, now }) => {
    const words = n === 3 && !dom.approval.required ? X('step.3none') : X('step.' + n);
    return { key: String(n), k: `${n}`, v: now ? html`<strong>${words}</strong>` : words, sub: now ? turnWords(dom) : (done ? '✓' : undefined), state: now ? 'attention' : (done ? 'fine' : undefined) };
  });
  return html`<${Facts} rows=${rows} />`;
}

/** One DNS record as a fact, its value with a copy button. */
const recordRow = (r) => ({
  key: `${r.type}-${r.value}`, k: r.type,
  v: html`<${Code}>${r.name}<//> → <${Code}>${r.value}<//> <${CopyButton} text=${r.value} />`,
  sub: r.why === 'ownership' ? X('records.ownership') : X('records.pointsHere'),
});

/** The records the owner adds where the domain was bought. */
function Records({ dom }) {
  return html`
    <${Note} kind="quiet">${X('records.lead')}<//>
    <${Facts} rows=${dom.records.map(recordRow)} />
    ${dom.cname_instead ? html`<${Note} kind="aside" size="small">${X('records.cname', { target: dom.cname_instead.value })}<//>` : null}`;
}

function stateWords(dom) {
  if (dom.state === 'live' && dom.certificate.expires_at) return X('liveUntil', { date: date(dom.certificate.expires_at) });
  if (dom.state === 'waiting_certificate' && dom.certificate.status === 'failed') return X('state.certificateFailed');
  return X('state.' + dom.state);
}

/** One address: its name, whether it is primary, its state; the records and the steps while it waits. */
function DomainRow({ dom, onCheck, onPrimary, onRemove }) {
  return html`
    <${Box} id=${rowId(dom.domain)} tone=${dom.turn.whose === 'owner' ? 'waiting' : undefined} name=${dom.display}
      marks=${dom.primary ? html` <${Mark} kind="status">${X('primary')}<//>` : null}
      end=${html`<${Mark} kind="status" tone=${TONE[dom.state] || 'off'}>${stateWords(dom)}<//>`}
      doors=${html`
        ${dom.served ? html`<${Action} small href=${dom.url} newTab>${X('open')}<//>` : null}
        ${dom.state === 'live' ? null : html`<${Action} small onClick=${() => onCheck(dom)}>${X('checkNow')}<//>`}
        ${dom.primary ? null : html`<${Action} small onClick=${() => onPrimary(dom)}>${X('makePrimary')}<//>`}
        <${Action} small tone="danger" onClick=${() => onRemove(dom)}>${X('remove')}<//>`}>
      <${Note} kind=${dom.turn.whose === 'owner' ? 'report' : 'hint'}>${dom.turn.whose ? X('whose.' + dom.turn.whose) + ' ' : ''}${turnWords(dom)}<//>
      ${dom.state === 'live' && !dom.primary && dom.others === 'redirect' ? html`<${Note} kind="quiet">${X('redirects')}<//>` : null}
      ${asksForRecords(dom) ? html`<${Records} dom=${dom} />` : null}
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
      <${TextField} id=${ADD_FIELD} label=${X('add.domain')} hint=${X('add.domainHint')} code value=${domain} placeholder="calendar.example.com"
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
  // Why the last change was refused, and the record that answers it: { text, proof } or null.
  const [refused, setRefused] = useState(null);
  // The domain an act was on, until the list after it is on the page (focusAfter).
  const acted = useRef(null);
  useEffect(() => {
    if (acted.current) focusAfter(acted.current);
    acted.current = null;
  }, [view]);
  const load = useCallback(async () => {
    try {
      const r = await getAppDomains(d.owner, d.filename);
      setView(r.data);
      setError('');
    } catch (err) {
      console.warn('[appcat] the app addresses could not be read', err);
      acted.current = null;
      setError(refusalText(err));
    }
  }, [d.owner, d.filename]);
  useEffect(() => { setView(null); setRefused(null); load(); }, [load]);
  useEffect(() => onLiveUpdate(['app-domains'], () => load()), [load]);

  /** Run one change, on `domain` when it is one's; the refusal stands under the section in words. True when it went through. */
  const act = async (fn, word, domain) => {
    setRefused(null);
    try {
      const r = await fn();
      if (word) d.notice(typeof word === 'function' ? word(r) : word, 'success');
      acted.current = domain || null;
      await load();
      return true;
    } catch (err) {
      console.warn('[appcat] an app address change was refused', err);
      setRefused({ text: refusalText(err), proof: proofOf(err) });
      return false;
    }
  };
  /** What an add led to. One that came back suspended waits for an operator, not for the records. */
  const addedWords = (r) => {
    const { outcome, domain } = (r && r.data) || {};
    return domain && domain.state === 'suspended' ? X('done.addedSuspended') : X('done.' + (outcome || 'added'));
  };
  const add = (body) => act(() => addAppDomain(d.owner, d.filename, body), addedWords);
  const check = (dom) => act(() => checkAppDomain(d.owner, d.filename, dom.domain), X('done.checked'), dom.domain);
  const primary = (dom) => act(() => setAppDomains(d.owner, d.filename, { primary: dom.domain }), X('done.primary'), dom.domain);
  const others = (value) => act(() => setAppDomains(d.owner, d.filename, { others: value }), X('done.others'));
  const remove = async (dom) => {
    if (!(await confirmAsk(X('removeAsk', { domain: dom.display }), { danger: true, title: X('removeTitle'), confirmLabel: X('remove') }))) return;
    await act(() => removeAppDomain(d.owner, d.filename, dom.domain), X('done.removed'), dom.domain);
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
    ${refused ? html`<${Note} kind="report" tone="refused" chapter>${refused.text}<//>` : null}
    ${refused && refused.proof ? html`<${Facts} rows=${[recordRow({ type: 'TXT', why: 'ownership', ...refused.proof })]} />` : null}
    <${Note} kind="aside" chapter>${X('beforeSelling')}<//>
    <${Note} kind="aside" tone="suggestion" chapter>${X('aiExample')}<//>`;
}
