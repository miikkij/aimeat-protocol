/**
 * @file security-tab.event-targets.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The event targets and the operator alerts on the admin Security page: where the node
 *   sends its events (the three settings' targets and the operator's list, each with what it has sent,
 *   what waits for it and its last error), a form that adds a target, and what the operators are
 *   told by bell and by email. Reads GET /v1/admin/event-targets and GET /v1/admin/operator-alerts
 *   and writes through the same routes (routes/admin/event-targets.ts), the service the MCP tools
 *   aimeat_admin_event_target_set and aimeat_admin_operator_alerts call; reads again on the live
 *   domains `event-targets` and `config`.
 * @structure EventTargetsSection({ number, confirm, switchPage })
 * @usage html`<${EventTargetsSection} number=${n()} confirm=${confirm} switchPage=${switchPage} />`
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { dateTime } from '/js/format.js';
import { num } from './shared.js';
import { Section } from '/components/Section.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark } from '/components/Mark.js';
import { Facts } from '/components/Facts.js';
import { Select } from '/components/Select.js';
import { Check } from '/components/Check.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Fields, FormActions } from '/components/Field.js';
import { SubHeading } from '/components/SubHeading.js';
import { Space } from '/components/Layout.js';
import { HelpTip } from '/components/HelpTip.js';
import { List, Row, Name, Desc, Cell, Doors } from '/components/List.js';

const html = htm.bind(h);
const S = (key, vars) => t('admin.security.targets.' + key, vars);
const EMPTY = { name: '', type: 'syslog', address: '', format: 'ecs', kinds: [], secret: '', header: '', ca: '' };

/** The state of a target in one word and a tone: off, failing, sending, or nothing sent yet. */
function stateOf(target) {
  if (!target.enabled) return { tone: 'off', word: S('state.off') };
  if (target.status.fails > 0) return { tone: 'danger', word: S('state.failing') };
  if (target.status.sent > 0) return { tone: 'fine', word: S('state.sending') };
  return { tone: 'off', word: S('state.idle') };
}

/** One target opened: its counts, its last error, and what the operator can do with it. */
function TargetPanel({ target, onTest, onToggle, onDelete, switchPage, report }) {
  const st = target.status;
  const fromSettings = target.source === 'settings';
  return html`
    <${Facts} rows=${[
      { k: S('f.address'), v: target.address, mono: true },
      { k: S('f.format'), v: S('format.' + target.format) },
      { k: S('f.takes'), v: target.takes.join(', '), mono: true, sub: target.kinds.length ? '' : S('f.takesDefault') },
      { k: S('f.sent'), v: num(st.sent), sub: st.last_ok_at ? S('f.lastOk', { at: dateTime(st.last_ok_at) }) : '' },
      { k: S('f.queued'), v: num(st.queued), sub: st.next_try_at && Date.parse(st.next_try_at) > Date.now() ? S('f.nextTry', { at: dateTime(st.next_try_at) }) : '' },
      { k: S('f.dropped'), v: num(st.dropped), sub: st.dropped ? S('f.droppedWhy') : '' },
      st.last_error && { k: S('f.lastError'), v: st.last_error, sub: st.last_error_at ? dateTime(st.last_error_at) : '' },
      { k: S('f.secret'), v: target.has_secret ? (target.secret_readable ? S('f.secretSet') : S('f.secretUnreadable')) : S('f.secretNone') },
      target.header && { k: S('f.header'), v: target.header, mono: true },
      target.has_ca && { k: S('f.ca'), v: S('f.caSet') },
      fromSettings ? { k: S('f.source'), v: S('f.sourceSettings'), sub: target.name } : (target.updated_by && { k: S('f.changed'), v: target.updated_by, sub: dateTime(target.updated_at) }),
    ]} />
    <${Space} above="medium"><${Actions}>
      <${Action} onClick=${() => onTest(target)}>${S('test')}<//>
      ${fromSettings
        ? html`<${Action} soft onClick=${() => switchPage?.('config')}>${S('toConfig')}<//>`
        : html`
          <${Action} onClick=${() => onToggle(target)}>${S(target.enabled ? 'switchOff' : 'switchOn')}<//>
          <${Action} soft tone="danger" onClick=${() => onDelete(target)}>${S('delete')}<//>`}
    <//><//>
    ${report}`;
}

/** The form that adds a target: only the fields its transport takes. */
function AddTarget({ view, busy, onAdd, onCancel }) {
  const [draft, setDraft] = useState(EMPTY);
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const tls = draft.type === 'syslog' && draft.address.trim().toLowerCase().startsWith('tls://');
  const takesSecret = draft.type !== 'syslog';
  const toggleKind = (kind) => set({ kinds: draft.kinds.includes(kind) ? draft.kinds.filter((k) => k !== kind) : [...draft.kinds, kind] });
  const save = () => onAdd({
    name: draft.name.trim(), type: draft.type, address: draft.address.trim(), format: draft.format, kinds: draft.kinds,
    ...(takesSecret && draft.secret ? { secret: draft.secret } : {}),
    ...(draft.type === 'otlp' && draft.header.trim() ? { header: draft.header.trim() } : {}),
    ...(tls && draft.ca.trim() ? { ca: draft.ca.trim() } : {}),
  }, () => setDraft(EMPTY));
  return html`
    <${Fields}>
      <${TextField} label=${S('add.name')} value=${draft.name} onInput=${(v) => set({ name: v })} />
      <${Select} label=${S('add.type')} help="eventTargets.type" value=${draft.type} onChange=${(v) => set({ type: v })}
        options=${['syslog', 'otlp', 'webhook'].map((k) => [k, S('type.' + k)])} />
      <${TextField} code label=${S('add.address')} hint=${S('add.addressHint.' + draft.type)} value=${draft.address} onInput=${(v) => set({ address: v })} />
      <${Select} label=${S('add.format')} help="eventTargets.format" value=${draft.format} onChange=${(v) => set({ format: v })}
        options=${view.formats.map((f) => [f, S('format.' + f)])} />
      <${Fields} plain>
        <${SubHeading} level=${4}>${S('add.kinds')} <${HelpTip} term="eventTargets.kinds" label=${S('add.kinds')} /><//>
        ${view.kinds.map((kind) => html`
          <${Check} key=${kind} inline checked=${draft.kinds.includes(kind)} onChange=${() => toggleKind(kind)}>${kind}<//>`)}
        <${Note} kind="hint">${S('add.kindsHint', { kinds: view.default_kinds.join(', ') })}<//>
      <//>
      ${draft.type === 'otlp' ? html`
        <${TextField} code label=${S('add.header')} placeholder="Authorization" value=${draft.header} onInput=${(v) => set({ header: v })} />` : null}
      ${takesSecret ? html`
        <${TextField} unmanaged label=${S(draft.type === 'otlp' ? 'add.secretOtlp' : 'add.secretWebhook')}
          hint=${view.secrets_storable ? S('add.secretHint') : S('add.secretNoKey')} disabled=${!view.secrets_storable}
          value=${draft.secret} onInput=${(v) => set({ secret: v })} />` : null}
      ${tls ? html`
        <${TextArea} code rows=${4} label=${S('add.ca')} hint=${S('add.caHint')} value=${draft.ca} onInput=${(v) => set({ ca: v })} />` : null}
      <${FormActions}>
        <${Loud} control disabled=${busy || !draft.name.trim() || !draft.address.trim()} onClick=${save}>${S('add.save')}<//>
        <${Action} soft onClick=${onCancel}>${S('add.cancel')}<//>
      <//>
    <//>`;
}

/** What the operators are told, and how: one channel per alert, the further addresses, and a test. */
function Alerts({ alerts, run, report, said }) {
  // The stored addresses as one line; the field follows them when a save or another operator changes them.
  const stored = alerts.emails.join(', ');
  const [emails, setEmails] = useState(stored);
  useEffect(() => { setEmails(stored); }, [stored]);
  const setChannel = (id, channel) => run(() => apiPut('/v1/admin/operator-alerts', { alerts: { [id]: channel } }), S('alerts.saved'), 'alert:' + id);
  // The answer of a channel change, under that alert's name: the buttons' own line is below the list.
  const rowNote = (id) => (said && said.at === 'alert:' + id ? said : null);
  const saveEmails = () => run(() => apiPut('/v1/admin/operator-alerts', { emails: emails.split(',').map((e) => e.trim()).filter(Boolean) }), S('alerts.saved'), 'alerts');
  const test = (channel) => run(() => apiPost('/v1/admin/operator-alerts/test', { test: channel }), S('alerts.tested.' + channel), 'alerts');
  const nobody = alerts.recipients.operators_with_address + alerts.recipients.further_addresses === 0;
  return html`
    <${SubHeading} level=${3}>${S('alerts.title')} <${HelpTip} term="concept.operatorAlerts" label=${S('alerts.title')} /><//>
    <${Note} kind="lead">${S('alerts.lead')}<//>
    ${!alerts.mail_on ? html`<${Note} kind="state" tone="attention">${S('alerts.mailOff')}<//>`
      : nobody ? html`<${Note} kind="state" tone="attention">${S('alerts.nobody')}<//>` : null}
    <${List} cols="name-desc-doors" head=${[S('alerts.colAlert'), S('alerts.colWhen'), S('alerts.colChannel')]}
      rows=${alerts.alerts} render=${(a) => html`
        <${Row} key=${a.id}>
          <${Name} meta=${a.channel === a.default ? '' : S('alerts.defaultIs', { channel: S('channel.' + a.default) })}
            note=${rowNote(a.id)?.text} noteTone=${rowNote(a.id)?.ok ? 'fine' : undefined}>${S('alert.' + a.id)}<//>
          <${Desc}>${S('alertWhen.' + a.id)}<//>
          <${Doors}>
            <${Select} fit ariaLabel=${S('alerts.channelOf', { alert: S('alert.' + a.id) })} value=${a.channel}
              onChange=${(v) => setChannel(a.id, v)} options=${alerts.channels.map((c) => [c, S('channel.' + c)])} />
          <//>
        <//>`} />
    <${Space} above="medium"><${Fields}>
      <${TextField} label=${S('alerts.emails')} help="operatorAlerts.emails"
        hint=${S('alerts.emailsHint', { operators: num(alerts.recipients.operators_with_address), all: num(alerts.recipients.operators), max: num(alerts.max_emails) })}
        value=${emails} onInput=${setEmails} onEnter=${saveEmails} />
      <${FormActions}>
        <${Action} onClick=${saveEmails}>${S('alerts.saveEmails')}<//>
        <${Action} soft onClick=${() => test('bell')}>${S('alerts.testBell')}<//>
        <${Action} soft disabled=${!alerts.mail_on} onClick=${() => test('email')}>${S('alerts.testEmail')}<//>
      <//>
    <//><//>
    ${report}
    ${alerts.digest.waiting ? html`<${Note} kind="hint">${S('alerts.waiting', { n: num(alerts.digest.waiting) })}<//>` : null}`;
}

/**
 * @param {{ number?: string, confirm: (message: string, onConfirm: () => void, opts?: any) => void,
 *   switchPage?: (page: string) => void }} props
 */
export function EventTargetsSection({ number, confirm, switchPage }) {
  const [view, setView] = useState(/** @type {any} */ (null));
  const [alerts, setAlerts] = useState(/** @type {any} */ (null));
  const [openId, setOpenId] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  // The answer of the last act, shown in the section where the act was made: the page's own message
  // area is at the top of a long page, outside what the person sees.
  // `at`: the open row's id, 'alerts', or 'targets' for the line above the list.
  const [said, setSaid] = useState(/** @type {{ ok: boolean, text: string, at: string } | null} */ (null));
  const ok = (text, at = 'targets') => setSaid({ ok: true, text, at });
  const failed = (text, at = 'targets') => setSaid({ ok: false, text, at });
  const report = (at) => (said && said.at === at ? html`<${Note} kind="report" keep tone=${said.ok ? 'ok' : 'err'} role="status">${said.text}<//>` : null);

  const load = useCallback(() => Promise.all([apiGet('/v1/admin/event-targets'), apiGet('/v1/admin/operator-alerts')])
    .then(([targets, a]) => { setView(targets?.data ?? null); setAlerts(a?.data ?? null); })
    .catch((err) => swallowed('security-tab.event-targets: load', err)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['event-targets', 'config'], load), [load]);

  const run = async (call, done, at = 'targets') => {
    if (busy) return undefined;
    setBusy(true);
    let out;
    try { out = await call(); if (done) ok(done, at); await load(); }
    catch (err) { failed(err?.message || t('common.error'), at); }
    finally { setBusy(false); }
    return out;
  };
  const testWords = (r) => (r?.data?.ok ? (r.data.confirmed ? S('tested.ok') : S('tested.udp')) : S('tested.failed', { error: r?.data?.error ?? '' }));
  // An act made in an open row answers in that row; any other act on a target answers above the list.
  const placeOf = (target) => (openId === target.id ? target.id : 'targets');
  const onTest = async (target) => {
    if (busy) return;
    const at = placeOf(target);
    setBusy(true);
    try {
      const r = await apiPost(`/v1/admin/event-targets/${encodeURIComponent(target.id)}/test`, {});
      if (r?.data?.ok) ok(`${target.name}: ${testWords(r)}`, at); else failed(`${target.name}: ${testWords(r)}`, at);
      await load();
    } catch (err) { failed(err?.message || t('common.error'), at); }
    finally { setBusy(false); }
  };
  const onToggle = (target) => run(() => apiPut(`/v1/admin/event-targets/${encodeURIComponent(target.id)}`, { enabled: !target.enabled }), S(target.enabled ? 'switchedOff' : 'switchedOn'), placeOf(target));
  const onDelete = (target) => confirm(S('deleteAsk', { name: target.name }),
    () => run(() => apiDelete(`/v1/admin/event-targets/${encodeURIComponent(target.id)}`), S('deleted')),
    { title: S('delete'), confirmLabel: S('delete'), danger: true });
  const onAdd = async (body, clear) => {
    const added = await run(() => apiPost('/v1/admin/event-targets', body), S('added'));
    if (!added?.data?.target) return;
    clear();
    setAdding(false);
    setOpenId(added.data.target.id);
  };

  const title = html`${S('title')} <${HelpTip} term="concept.eventTargets" label=${S('title')} />`;
  if (!view || !alerts) return html`<${Section} id="adm-sec-event-targets" num=${number} title=${title}><${Note} kind="loading" /><//>`;

  const failing = view.targets.filter((x) => x.enabled && x.status.fails > 0);
  const listed = view.targets.filter((x) => x.source === 'list').length;
  return html`
    <${Section} id="adm-sec-event-targets" num=${number} title=${title}>
      <${Note} kind="lead">${S('lead')}<//>
      ${failing.length ? html`<${Note} kind="state" tone="danger">${S('failingNote', { names: failing.map((x) => x.name).join(', ') })}<//>` : null}
      ${report('targets')}
      <${List} cols="name-desc-state-doors" empty=${S('empty')}
        head=${[S('col.target'), S('col.takes'), S('col.state'), '']}
        rows=${view.targets} render=${(target) => {
          const st = stateOf(target);
          return html`
            <${Row} key=${target.id} open=${openId === target.id} onToggle=${() => setOpenId(openId === target.id ? '' : target.id)}
              faded=${!target.enabled}
              panel=${openId === target.id ? html`<${TargetPanel} target=${target} onTest=${onTest} onToggle=${onToggle} onDelete=${onDelete} switchPage=${switchPage} report=${report(target.id)} />` : null}>
              <${Name} asKey=${target.source === 'settings'} meta=${`${S('type.' + target.type)} · ${target.address}`}>${target.name}<//>
              <${Desc} sub=${S('format.' + target.format)}>${target.takes.join(', ')}<//>
              <${Cell} line><${Mark} kind="status" tone=${st.tone}>${st.word}<//><//>
              <${Doors}><${Action} small row onClick=${(e) => { e?.stopPropagation?.(); onTest(target); }}>${S('test')}<//><//>
            <//>`;
        }} />
      <${Note} kind="hint">${S('counts')}<//>
      <${Space} above="medium" below="large">
        ${adding
          ? html`<${SubHeading} level=${3}>${S('add.title')}<//><${AddTarget} view=${view} busy=${busy} onAdd=${onAdd} onCancel=${() => setAdding(false)} />`
          : html`<${Actions}><${Loud} control disabled=${listed >= view.max} onClick=${() => setAdding(true)}>${S('add.open')}<//><//>
              ${listed >= view.max ? html`<${Note} kind="hint">${S('add.full', { max: num(view.max) })}<//>` : null}`}
      <//>
      <${Alerts} alerts=${alerts} run=${run} report=${report('alerts')} said=${said} />
      <${Note} kind="hint">${S('chat')}<//>
    <//>`;
}

export default EventTargetsSection;
