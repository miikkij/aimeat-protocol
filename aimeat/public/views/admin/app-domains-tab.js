/**
 * @file public/views/admin/app-domains-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operators' page "App addresses": apps answering on domains their owners hold
 *   (services/app-domains/, wish-appille-oma-domain-fqdn). A strip of numbers (live, waiting for you,
 *   waiting for the owner, not working), the requests waiting for an operator's approval (approve,
 *   also before the DNS is right, or decline with a reason the owner reads), every address with its
 *   state, certificate and last DNS check, and under Details its Suspend, Resume and Remove and its history;
 *   and the settings: who may add an address, the limits and server addresses (read here, changed on
 *   the Config page), and the server's certificate task, red after 6 hours without a run. One read,
 *   GET /v1/admin/app-domains, re-read on the SSE change domains `app-domains` and `config`.
 * @structure A · AppDomainsTab(props) · Strip · WaitingSection · AllSection · KeptRow · SettingsSection · HistoryList
 * @usage NAV_GROUPS entry { id: 'app-domains', component: AppDomainsTab } in views/admin.js
 * @version-history
 *   v1.0.1 — 2026-12-22 — Approve and Decline name the request on the screen, so a newer one is not decided;
 *     the list also shows a suspension kept for a domain no app has any more, with its Resume (KeptRow);
 *     after an act the focus is on the Details of its row, or on the picked view when the row is gone.
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { date, dateTime } from '/js/format.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { num, Spinner, useToast, Toast } from './shared.js';
import { useConfirm } from '/components/Modal.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Who, When, Cell, Doors } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark, Marks, Code } from '/components/Mark.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { TextField } from '/components/TextField.js';
import { Fields } from '/components/Field.js';
import { Choice } from '/components/Choice.js';
import { Stack } from '/components/Layout.js';
import { saveConfig } from '/js/services/admin.js';
import {
  getAdminAppDomains, decideAppDomain, suspendAppDomain, resumeAppDomain, adminRemoveAppDomain, seenWords,
} from '/js/services/app-domains.js';
import { swallowed } from '/js/swallowed.js';

const html = htm.bind(h);
/** One word of this page. */
export const A = (key, params) => t('admin.appDomains.' + key, params);

const AI_TOOLS = ['aimeat_admin_domains', 'aimeat_admin_domain_decide'];
const TONE = { live: 'fine', failing: 'attention', waiting_dns: 'off', waiting_approval: 'attention', waiting_certificate: 'attention', suspended: 'danger', declined: 'danger', ended: 'off' };
const FILTERS = ['all', 'failing', 'expiring', 'suspended'];
/** The history kinds whose note a person wrote (a reason, a decision) or the operator needs (a certificate error). */
const NOTE_KINDS = new Set(['added', 'requested', 'approved', 'declined', 'suspended', 'certificate_failed']);
const quoted = (s) => (s ? `“${s}”` : '');
const who = (p) => (!p || p === 'node' ? A('who.node') : String(p).split('@')[0]);
/** Not working: its DNS points away, it is suspended, or its last certificate try failed. */
const broken = (d) => d.state === 'failing' || d.state === 'suspended' || (d.state === 'waiting_certificate' && d.certificate.status === 'failed');
/** The state in words: a certificate that failed is named so, as the strip and the filter count it. */
const stateName = (d) => (d.state === 'waiting_certificate' && d.certificate.status === 'failed' ? A('state.certificateFailed') : A('state.' + d.state));
const expiring = (d) => !!d.certificate.expires_at && new Date(d.certificate.expires_at).getTime() - Date.now() < 30 * 86_400_000;

const doorId = (domain) => `adm-ad-details-${domain}`;
/**
 * Where the focus goes when the control that was pressed is gone: the Details button of that domain's
 * row, else the view that is picked over the list (the row left it).
 */
const focusRow = (domain) => {
  const el = document.getElementById(doorId(domain)) || document.querySelector('#adm-ad-all [role="radio"][aria-checked="true"]');
  if (el instanceof HTMLElement) el.focus();
};

function Strip({ counts, toSection }) {
  return html`<${FigureStrip} wrap items=${[
    { key: 'live', n: num(counts.live), label: A('strip.live'), onClick: () => toSection('adm-ad-all') },
    { key: 'op', n: num(counts.waiting_operator), label: A('strip.waitingYou'), tone: counts.waiting_operator > 0 ? 'notice' : undefined, onClick: () => toSection('adm-ad-waiting') },
    { key: 'owner', n: num(counts.waiting_owner), label: A('strip.waitingOwner'), onClick: () => toSection('adm-ad-all') },
    { key: 'progress', n: num(counts.in_progress), label: A('strip.inProgress'), onClick: () => toSection('adm-ad-all') },
    { key: 'failing', n: num(counts.failing), label: A('strip.failing'), tone: counts.failing > 0 ? 'warn' : undefined, onClick: () => toSection('adm-ad-all') },
  ]} />`;
}

/** One request in its box, with its own note field. */
function WaitingItem({ d, onDecide }) {
  const [note, setNote] = useState('');
  const [needNote, setNeedNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const decide = async (decision) => {
    if (decision === 'decline' && note.trim().length < 3) { setNeedNote(true); return; }
    setBusy(true);
    const done = await onDecide(d, decision, note.trim());
    setBusy(false);
    if (done) setNote('');
  };
  const dnsOk = d.dns && d.dns.txt && d.dns.points_here;
  return html`
    <${Box} tone="waiting" name=${d.display} marks=${html` <${Code}>${d.app}<//>`}
      end=${html`<${Mark} kind="status" tone=${dnsOk ? 'fine' : 'attention'}>${dnsOk ? A('waiting.dnsOk') : A('waiting.dnsNot')}<//>`}
      doors=${html`
        <${Loud} control disabled=${busy} onClick=${() => decide('approve')}>${dnsOk ? A('waiting.approve') : A('waiting.approveAhead')}<//>
        <${Action} small disabled=${busy} onClick=${() => decide('decline')}>${A('waiting.decline')}<//>`}>
      <${Facts} rows=${[
        { key: 'who', k: A('waiting.asked'), v: dateTime(d.added_at), sub: who(d.added_by) },
        { key: 'reason', k: A('waiting.reason'), v: quoted(d.approval.reason) },
        { key: 'until', k: A('waiting.until'), v: d.approval.until ? date(d.approval.until) : A('waiting.noEnd') },
        { key: 'dns', k: A('waiting.dns'), v: seenWords(d.dns) },
      ]} />
      <${Fields}>
        <${TextField} label=${A('waiting.note')} hint=${A('waiting.noteHint')} value=${note} maxLength=${500}
          invalid=${needNote && note.trim().length < 3}
          message=${needNote && note.trim().length < 3 ? { text: A('waiting.noteNeeded'), error: true } : undefined}
          onInput=${(v) => { setNote(v); if (needNote && v.trim().length >= 3) setNeedNote(false); }} />
      <//>
    <//>`;
}

function WaitingSection({ number, domains, onDecide }) {
  const items = domains.filter(d => d.approval.required && d.approval.status === 'waiting');
  return html`
    <${Section} id="adm-ad-waiting" num=${number} title=${A('waiting.title')} count=${items.length ? num(items.length) : undefined}>
      ${items.length === 0
        ? html`<${Note} kind="quiet">${A('waiting.none')}<//>`
        : html`<${Stack} gap="medium">${items.map(d => html`<${WaitingItem} key=${d.domain} d=${d} onDecide=${onDecide} />`)}<//>`}
    <//>`;
}

/** The history of one address, newest first. */
function HistoryList({ history }) {
  if (!history || !history.length) return html`<${Note} kind="quiet">${A('history.none')}<//>`;
  return html`
    <${List} tone="log" dense cols="when-kind-name-who">
      ${[...history].reverse().map((e, i) => html`
        <${Row} key=${i}>
          <${When}>${dateTime(e.at)}<//>
          <${Cell}>${t('admin.appDomains.history.kind.' + e.kind, {}) || e.kind}<//>
          <${Name}>${NOTE_KINDS.has(e.kind) && e.note ? e.note : '—'}<//>
          <${Who}>${who(e.by)}<//>
        <//>`)}
    <//>`;
}

/** The suspension's reason under a row, then Suspend or Cancel. */
function SuspendLine({ d, onSuspend, onDone, onCancel }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (reason.trim().length < 3) return;
    setBusy(true);
    const done = await onSuspend(d, reason.trim());
    setBusy(false);
    if (done) onDone();
  };
  return html`
    <${Stack} gap="small">
      <${TextField} label=${A('all.suspendReason')} hint=${A('all.suspendReasonHint')} value=${reason} maxLength=${500} onInput=${setReason} onEnter=${go} />
      <${Marks}>
        <${Action} small control tone="danger" disabled=${busy || reason.trim().length < 3} onClick=${go}>${A('all.suspend')}<//>
        <${Action} small soft disabled=${busy} onClick=${onCancel}>${A('all.cancel')}<//>
      <//>
    <//>`;
}

/**
 * One domain an operator suspended whose app has no address there any more (`kept_suspensions`): in the
 * same columns as the others, with the suspension and its Resume under Details.
 */
function KeptRow({ k, open, onToggle, onResume }) {
  return html`
    <${Row} open=${open} panel=${html`
        <${Stack} gap="small">
          <${Marks}><${Action} small onClick=${() => onResume(k)}>${A('all.resume')}<//><//>
          <${Facts} rows=${[
            { key: 'at', k: A('state.suspended'), v: dateTime(k.at) },
            { key: 'reason', k: A('all.suspendReason'), v: quoted(k.reason) },
          ]} />
          <${Note} kind="quiet">${A('all.keptLead')}<//>
        <//>`}>
      <${Name}>${k.display}<//>
      <${When}>—<//>
      <${Who}>${A('all.keptNoApp')}<//>
      <${Cell} line><${Mark} kind="status" tone=${TONE.suspended}>${A('state.suspended')}<//><//>
      <${When}>—<//>
      <${Doors}><${Action} id=${doorId(k.domain)} small row expanded=${open} onClick=${onToggle}>${A('all.details')}<//><//>
    <//>`;
}

function AllSection({ number, domains, kept, onSuspend, onResume, onResumeKept, onRemove }) {
  const [filter, setFilter] = useState('all');
  const [shown, setShown] = useState(null);
  const [suspending, setSuspending] = useState(null);
  const pick = (d) => filter === 'all' || (filter === 'failing' && broken(d))
    || (filter === 'expiring' && expiring(d)) || (filter === 'suspended' && d.state === 'suspended');
  const rows = domains.filter(pick);
  // A kept suspension belongs to the views All and Suspended; it has no DNS and no certificate to fail.
  const keptRows = filter === 'all' || filter === 'suspended' ? kept : [];
  const total = domains.length + kept.length;
  const inView = (f) => (f === 'all' ? total
    : f === 'suspended' ? domains.filter(d => d.state === 'suspended').length + kept.length
      : domains.filter(f === 'failing' ? broken : expiring).length);
  return html`
    <${Section} id="adm-ad-all" num=${number} title=${A('all.title')} count=${total ? num(total) : undefined}>
      <${Choice} tone="filter" ariaLabel=${A('all.filter')} value=${filter} onChange=${(v) => setFilter(v || 'all')}
        options=${FILTERS.map(f => ({ value: f, label: A('all.f.' + f), count: inView(f) }))} />
      <${List} cols="name-when-who-state-when-doors" labels apart empty=${total ? A('all.noneFiltered') : A('all.none')}
        head=${[A('all.colAddress'), A('all.colCert'), A('all.colApp'), A('all.colState'), A('all.colDns'), '']}>
        ${rows.map(d => html`
          <${Row} key=${d.domain} open=${shown === d.domain} panel=${html`
              <${Stack} gap="small">
                <${Marks}>
                  ${d.state === 'suspended'
                    ? html`<${Action} small onClick=${() => onResume(d)}>${A('all.resume')}<//>`
                    : html`<${Action} small onClick=${() => setSuspending(suspending === d.domain ? null : d.domain)}>${A('all.suspend')}<//>`}
                  <${Action} small tone="danger" onClick=${() => onRemove(d)}>${A('all.remove')}<//>
                <//>
                <${HistoryList} history=${d.history} />
              <//>`}
            below=${suspending === d.domain ? html`<${SuspendLine} d=${d} onSuspend=${onSuspend} onDone=${() => setSuspending(null)} onCancel=${() => { setSuspending(null); focusRow(d.domain); }} />` : undefined}>
            <${Name} href=${d.served ? d.url : undefined} newTab meta=${d.primary ? A('all.primary') : undefined} desc=${seenWords(d.dns)}>${d.display}<//>
            <${When} warn=${expiring(d)}>${d.certificate.expires_at ? date(d.certificate.expires_at) : d.certificate.status === 'failed' ? A('all.certFailed') : A('all.noCert')}<//>
            <${Who} sub=${d.owner}>${d.filename}<//>
            <${Cell} line><${Mark} kind="status" tone=${broken(d) ? 'danger' : (TONE[d.state] || 'off')}>${stateName(d)}<//><//>
            <${When} warn=${broken(d)}>${d.dns ? dateTime(d.dns.checked_at) : '—'}<//>
            <${Doors}>
              <${Action} id=${doorId(d.domain)} small row expanded=${shown === d.domain} onClick=${() => setShown(shown === d.domain ? null : d.domain)}>${A('all.details')}<//>
            <//>
          <//>`)}
        ${keptRows.map(k => html`<${KeptRow} key=${k.domain} k=${k} open=${shown === k.domain}
          onToggle=${() => setShown(shown === k.domain ? null : k.domain)} onResume=${onResumeKept} />`)}
      <//>
      <${Note} kind="quiet">${A('all.lead')}<//>
    <//>`;
}

function SettingsSection({ number, list, onPolicy, switchPage }) {
  const task = list.task;
  const taskLine = !task.configured ? A('task.notSet')
    : task.late ? A('task.late', { when: task.last_run_at ? dateTime(task.last_run_at) : A('task.never') })
      : task.last_run_at ? A('task.fine', { when: dateTime(task.last_run_at), issued: num(task.last?.issued || 0), present: num(task.last?.present || 0) }) : A('task.waiting');
  const addresses = [...list.ipv4, ...list.ipv6].join(' · ') || A('settings.none');
  return html`
    <${Section} id="adm-ad-settings" num=${number} title=${A('settings.title')}>
      <${Fields} plain>
        <${Choice} boxed dot name="app-domains-policy" help="config.app_domains.policy" label=${A('settings.policy')} value=${list.policy} onChange=${onPolicy}
          options=${['auto', 'self', 'operator', 'off'].map(p => ({ value: p, label: A('policy.' + p), hint: A('policy.' + p + 'Hint') }))} />
      <//>
      <${Facts} rows=${[
        { key: 'mode', k: A('settings.inForce'), v: A('policy.' + list.mode) },
        { key: 'limits', k: A('settings.limits'), v: A('settings.limitsValue', { app: num(list.max_per_app), owner: num(list.max_per_owner) }) },
        { key: 'ips', k: A('settings.addresses'), v: html`<${Code}>${addresses}<//>`, sub: list.cname_target ? A('settings.cname', { target: list.cname_target }) : undefined },
        { key: 'task', k: A('settings.task'), v: taskLine, state: !task.configured || task.late ? 'danger' : 'fine' },
        list.ready ? null : { key: 'ready', k: A('settings.notReady'), v: list.missing.join(', '), state: 'danger' },
      ]} />
      <${Marks}><${Action} small onClick=${() => switchPage?.('config')}>${A('settings.toConfig')}<//><//>
    <//>`;
}

export default function AppDomainsTab(props) {
  const { reload, switchPage } = props;
  const [list, setList] = useState(null);
  const [failed, setFailed] = useState(false);
  const [toast, showErr, showOk, clearToast] = useToast();
  const { confirm, ConfirmUI } = useConfirm();

  // The domain an act was on: the list that follows draws other controls in its row, or no row, so the
  // focus is put there once that list is on the page.
  const acted = useRef(null);
  const load = useCallback(async () => {
    try {
      const r = await getAdminAppDomains();
      setList(r.data);
      setFailed(false);
    } catch (e) {
      acted.current = null;
      setFailed(true);
      showErr((e && e.message) || t('common.error'));
    }
  }, [showErr]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['app-domains', 'config'], () => load()), [load]);

  useEffect(() => {
    if (acted.current) focusRow(acted.current);
    acted.current = null;
  }, [list]);

  const toSection = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const write = async (fn, word, domain) => {
    try {
      await fn();
      showOk(word);
      acted.current = domain || null;
      await load();
      return true;
    } catch (e) {
      swallowed('app-domains-tab: write', e);
      showErr((e && e.message) || t('common.error'));
      if (domain) focusRow(domain);
      return false;
    }
  };
  const onPolicy = (value) => write(async () => {
    const r = await saveConfig([{ path: 'app_domains.policy', value }]);
    const refused = (r.data && r.data.errors) || [];
    if (refused.length) throw new Error(refused[0].reason || A('settings.refused'));
    reload?.();
  }, A('settings.saved'));
  const decide = (d, decision, note) => write(() => decideAppDomain(d.domain, decision, note, d.approval.request_id), A(decision === 'approve' ? 'approved' : 'declined', { domain: d.display }), d.domain);
  const suspend = (d, reason) => write(() => suspendAppDomain(d.domain, reason), A('suspended', { domain: d.display }), d.domain);
  const resume = (d) => write(() => resumeAppDomain(d.domain), A('resumed', { domain: d.display }), d.domain);
  const resumeKept = (k) => write(() => resumeAppDomain(k.domain), A('keptResumed', { domain: k.display }), k.domain);
  const remove = (d) => confirm(
    A('removeAsk', { domain: d.display, app: d.app }),
    () => write(() => adminRemoveAppDomain(d.domain), A('removed', { domain: d.display }), d.domain),
    { danger: true, title: A('all.remove'), confirmLabel: A('all.remove') },
  );

  if (!list) {
    return html`
      ${toast && html`<${Toast} ...${toast} onDismiss=${clearToast} />`}
      ${failed ? html`<${Note} kind="quiet">${A('loadFailed')}<//>` : html`<${Spinner} />`}`;
  }
  return html`
    <${ConfirmUI} />${toast && html`<${Toast} ...${toast} onDismiss=${clearToast} />`}
    <${Note} kind="lead">${A('lead')}<//>
    <${Strip} counts=${list.counts} toSection=${toSection} />
    <${WaitingSection} number="01" domains=${list.domains} onDecide=${decide} />
    <${AllSection} number="02" domains=${list.domains} kept=${list.kept_suspensions || []} onSuspend=${suspend} onResume=${resume} onResumeKept=${resumeKept} onRemove=${remove} />
    <${SettingsSection} number="03" list=${list} onPolicy=${onPolicy} switchPage=${switchPage} />
    <${Note} kind="aside" size="small">
      <b>${A('ai.title')}</b> ${A('ai.text')}
      <${Marks}>${AI_TOOLS.map(n => html`<${Code} key=${n}>${n}<//>`)}<//>
    <//>`;
}
