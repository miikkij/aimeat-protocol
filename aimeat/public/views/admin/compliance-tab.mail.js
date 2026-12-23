/**
 * @file compliance-tab.mail.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Report by email" of the admin Compliance page: which addresses get the
 *   compliance report, how often, in which language, and whether the whole report goes along. Each
 *   address has its own row with what was sent last; an opened row changes the address, sends a test
 *   and removes it. Reads GET /v1/admin/compliance/report-mail and writes through the routes beside it
 *   (routes/admin/compliance-mail.ts), the functions aimeat_compliance_snapshot calls too.
 *
 *   The section reads its own list, apart from the report, because a changed address must not make the
 *   page build the report again; it reads again on the live domain `compliance`.
 *
 *   What an act answered stands where the act was made: in the opened row, or over the list.
 * @structure ReportMailSection (default)
 * @usage html`<${ReportMailSection} num="17" switchPage=${switchPage} />`
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t, getLocale } from '/js/i18n.js';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { refusalText } from '/js/refusal-words.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { date, dateTime, num } from '/js/format.js';
import { useConfirm } from '/components/Modal.js';
import { Section } from '/components/Section.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Select } from '/components/Select.js';
import { Check } from '/components/Check.js';
import { TextField } from '/components/TextField.js';
import { Fields, FormActions } from '/components/Field.js';
import { SubHeading } from '/components/SubHeading.js';
import { Space } from '/components/Layout.js';
import { List, Row, RowOpen, Name, Desc, When, Doors } from '/components/List.js';

const html = htm.bind(h);
const M = (key, vars) => t('admin.compliance.mail.' + key, vars);
const BASE = '/v1/admin/compliance/report-mail';
/** The languages the mail is written in, each by its own name. */
const LANGS = [['en', 'English'], ['fi', 'Suomi'], ['es', 'Español']];
const words = (err) => refusalText(err, 'admin.compliance.mail.refusal.', 'admin.compliance.mail.refusal.failed');
const openWords = (n) => (n === 1 ? M('openThenOne') : M('openThen', { n: num(n) }));

/** How often, which language, and whether the whole report goes along: the same three in both forms. */
function Choices({ value, set }) {
  return html`
    <${Select} label=${M('everyLabel')} value=${value.every} onChange=${(v) => set({ every: v })}
      options=${[['week', M('week')], ['month', M('month')]]} />
    <${Select} label=${M('language')} value=${value.lang} onChange=${(v) => set({ lang: v })} options=${LANGS} />
    <${Check} checked=${value.full} onChange=${(on) => set({ full: on })} hint=${M('fullHint')}>${M('fullCheck')}<//>`;
}

/** One address opened: what was sent, what comes next, and its settings. */
function RecipientPanel({ r, busy, mailOn, onSave, onTest, onRemove, report }) {
  const stored = { every: r.every, lang: r.lang, full: r.full };
  const [draft, setDraft] = useState(stored);
  useEffect(() => { setDraft({ every: r.every, lang: r.lang, full: r.full }); }, [r.every, r.lang, r.full]);
  const changed = draft.every !== r.every || draft.lang !== r.lang || draft.full !== r.full;
  return html`
    <${Facts} rows=${[
      { k: M('lastK'), v: r.last_sent_at ? dateTime(r.last_sent_at) : M('never'), sub: r.last_sent_at && r.last_open !== null ? openWords(r.last_open) : '' },
      { k: M('nextK'), v: dateTime(r.next_at) },
    ]} />
    ${r.last_error ? html`<${Note} kind="state" tone="danger">${M('failed', { at: dateTime(r.last_error.at) })}<//>` : null}
    <${Space} above="medium"><${Fields}>
      <${Choices} value=${draft} set=${(patch) => setDraft((d) => ({ ...d, ...patch }))} />
      <${FormActions}>
        <${Action} disabled=${busy || !changed} onClick=${() => onSave(r, draft)}>${M('save')}<//>
        <${Action} soft disabled=${busy || !mailOn} onClick=${() => onTest(r)}>${busy === 'test:' + r.id ? M('testing') : M('test')}<//>
        <${Action} soft tone="danger" disabled=${!!busy} onClick=${() => onRemove(r)}>${M('remove')}<//>
      <//>
    <//><//>
    ${report}`;
}

/** The form that adds an address. */
function AddRecipient({ busy, onAdd, onCancel }) {
  const [draft, setDraft] = useState({ email: '', every: 'week', full: false, lang: getLocale() });
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const save = () => { if (draft.email.trim()) onAdd({ ...draft, email: draft.email.trim() }); };
  return html`
    <${SubHeading} level=${3}>${M('add')}<//>
    <${Fields}>
      <${TextField} type="email" label=${M('email')} placeholder="name@example.com" value=${draft.email}
        onInput=${(v) => set({ email: v })} onEnter=${save} />
      <${Choices} value=${draft} set=${set} />
      <${FormActions}>
        <${Loud} control disabled=${busy || !draft.email.trim()} onClick=${save}>${M('addSave')}<//>
        <${Action} soft onClick=${onCancel}>${M('cancel')}<//>
      <//>
    <//>`;
}

/** @param {{ num: string, switchPage?: (page: string) => void }} props */
export default function ReportMailSection({ num: number, switchPage }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [view, setView] = useState(/** @type {any} */ (null));
  const [failed, setFailed] = useState(false);
  const [openId, setOpenId] = useState('');
  const [adding, setAdding] = useState(false);
  // '' while nothing runs, else what runs ('test:<id>' or 'write').
  const [busy, setBusy] = useState('');
  // The answer of the last act; `at` is the opened row's id, or 'list' for the line over the list.
  const [said, setSaid] = useState(/** @type {{ ok: boolean, text: string, at: string } | null} */ (null));

  const load = useCallback(() => apiGet(BASE)
    .then((res) => { setView(res?.data ?? null); setFailed(false); })
    .catch((err) => { swallowed('compliance-tab.mail: load', err); setFailed(true); }), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['compliance'], load), [load]);

  const run = async (call, done, at, what = 'write') => {
    if (busy) return null;
    setBusy(what); setSaid(null);
    try {
      const res = await call();
      setSaid({ ok: true, text: done(res?.data), at });
      if (res?.data?.recipients) setView(res.data);
      return res?.data ?? null;
    } catch (err) {
      swallowed('compliance-tab.mail: write', err);
      setSaid({ ok: false, text: words(err), at });
      return null;
    } finally { setBusy(''); }
  };
  const report = (at) => (said && said.at === at ? html`<${Note} kind="report" keep tone=${said.ok ? 'ok' : 'err'} role="status">${said.text}<//>` : null);

  const onSave = (r, draft) => run(() => apiPut(`${BASE}/recipients`, { email: r.email, ...draft }), () => M('saved'), r.id);
  const onTest = (r) => run(() => apiPost(`${BASE}/test`, { who: r.id }), () => M('tested', { email: r.email }), r.id, 'test:' + r.id);
  const onRemove = (r) => confirm(M('removeAsk', { email: r.email }),
    () => run(() => apiDelete(`${BASE}/recipients/${encodeURIComponent(r.id)}`), () => M('removed', { email: r.email }), 'list'),
    { title: M('remove'), confirmLabel: M('remove'), danger: true });
  const onAdd = async (draft) => {
    const email = draft.email.toLowerCase();
    const rowOf = (data) => data?.recipients?.find((r) => r.email === email);
    const data = await run(() => apiPut(`${BASE}/recipients`, draft), (d) => M('added', { email, at: date(rowOf(d)?.next_at) }), 'list');
    if (data) setAdding(false);
  };

  if (!view) {
    return html`<${Section} id="adm-cmp-17" num=${number} title=${M('title')}>
      <${Note} kind=${failed ? 'quiet' : 'loading'}>${failed ? M('refusal.failed') : ''}<//>
    <//>`;
  }
  const atMax = view.recipients.length >= view.max;
  return html`
    <${Section} id="adm-cmp-17" num=${number} title=${M('title')}>
      <${Note} kind="lead">${M('lead')}<//>
      ${view.mail_on ? null : html`<${Note} kind="state" tone="attention">${M('mailOff')} <${Action} small soft onClick=${() => switchPage?.('email')}>${t('dashboard.email')}<//><//>`}
      ${report('list')}
      <${List} cols="name-who-when-doors" empty=${M('empty')} head=${[M('colAddress'), M('colGets'), M('colLast'), '']}
        rows=${view.recipients} render=${(r) => html`
          <${Row} key=${r.id} open=${openId === r.id} onToggle=${() => { setSaid(null); setOpenId(openId === r.id ? '' : r.id); }}
            panel=${openId === r.id ? html`<${RecipientPanel} r=${r} busy=${busy} mailOn=${view.mail_on}
              onSave=${onSave} onTest=${onTest} onRemove=${onRemove} report=${report(r.id)} />` : null}>
            <${Name} note=${r.last_error ? M('failedShort') : undefined} noteTone="danger">${r.email}<//>
            <${Desc} sub=${M(r.full ? 'fullShort' : 'summary')}>${M(r.every)}<//>
            <${When}>${r.last_sent_at ? date(r.last_sent_at) : M('never')}<//>
            <${Doors}><${RowOpen} open=${openId === r.id} /><//>
          <//>`} />
      <${Space} above="medium">
        ${adding
          ? html`<${AddRecipient} busy=${!!busy} onAdd=${onAdd} onCancel=${() => setAdding(false)} />`
          : html`<${Actions}><${Loud} control disabled=${atMax} onClick=${() => { setSaid(null); setAdding(true); }}>${M('add')}<//><//>
              ${atMax ? html`<${Note} kind="hint">${M('fullList', { max: num(view.max) })}<//>` : null}`}
      <//>
      <${Note} kind="hint">${M('stopNote')}<//>
      <${Note} kind="hint">${M('chat')}<//>
      <${ConfirmUI} />
    <//>`;
}
