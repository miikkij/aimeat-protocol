/**
 * @file public/views/profile/reports/time-defaults-section.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 03 of the Reports page, "Where the time saved is counted from": the two
 *   sources the value report counts time from (services/value/time-saved.ts). The goals that have a
 *   baseline, with what each counted in the last 30 days. The default minutes per kind of result:
 *   which the person's AI proposed and which the person set, with the controls to change or remove
 *   one. And the kinds of result that have results and no default yet, which count no time, each
 *   with a control to set its minutes and the sentence that has the person's own AI propose them.
 *
 *   THE DEFAULTS are one memory record in the person's own namespace, `value.baseline.kinds`. EVERY
 *   WRITE IS THE WHOLE RECORD ON ITS VERSION (PUT /v1/memory/:key with `version`); a version the AI
 *   wrote meanwhile answers 409 VERSION_CONFLICT and the page reads again. A number the person
 *   saves here is written with `set_by: "owner"` and today's date, so the report says it is theirs.
 *
 *   The rows come from the value report's `time_saved` (the server reads the record the way it
 *   counts with it); the raw record is read only to write it back.
 * @structure KEY · MinutesDialog · TimeDefaultsSection
 * @usage html`<${TimeDefaultsSection} time=${report.time_saved} record=${record} onChanged=${load} toast=${toast} confirm=${confirm} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-hy-tyraportti-kerran-kuussa-s-stetty-aika-ja-raportti-omista, the pages).
 */
import { h } from 'preact';
import htm from 'htm';
import { useState } from 'preact/hooks';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { apiPost, apiPut } from '/js/api.js';
import { num, hoursMinutes } from '/js/format.js';
import { PageSection } from '/components/PageSection.js';
import { SubHeading } from '/components/SubHeading.js';
import { List, Row, Name, Desc, Cell, Doors } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Modal } from '/components/Modal.js';
import { TextField } from '/components/TextField.js';
import { Stack, Space } from '/components/Layout.js';
import { openItem } from '/js/open-item.js';
import { kindWords, kindPattern, sourceWords, rateWords, askDefaultsPrompt } from '../value-words.js';

const x = (k, v) => t('reports.time.' + k, v);
export const KEY = 'value.baseline.kinds';
/** The ceiling the server reads a default's minutes to (services/value/time-saved.ts MAX_MINUTES). */
const MAX_MINUTES = 100000;
const enc = encodeURIComponent;

/** The dialog that sets one kind's minutes and the name the person calls it. */
function MinutesDialog({ edit, busy, onSave, onClose }) {
  const [label, setLabel] = useState(edit.label || '');
  const [minutes, setMinutes] = useState(edit.minutes ? String(edit.minutes) : '');
  const [bad, setBad] = useState(false);
  const save = () => {
    const m = Number(minutes);
    if (!Number.isFinite(m) || m < 1 || m > MAX_MINUTES) { setBad(true); return; }
    onSave({ label: label.trim(), minutes: Math.round(m) });
  };
  const footer = html`
    <${Action} control onClick=${onClose}>${x('cancel')}<//>
    <${Loud} control disabled=${busy} onClick=${save}>${x('save')}<//>`;
  return html`
    <${Modal} open=${true} onClose=${onClose} size="sm" title=${x('dialogTitle')} footer=${footer}>
      <${Stack} gap="medium">
        <${Note} kind="caption">${x('covers', { pattern: kindPattern(edit.kind) })}<//>
        <${TextField} label=${x('fieldLabel')} hint=${x('fieldLabelHint')} value=${label} maxLength=${80} onInput=${setLabel} />
        <${TextField} label=${x('fieldMinutes')} help="value.defaultMinutes" hint=${x('fieldMinutesHint')} type="number" size="short" min="1" max=${String(MAX_MINUTES)} step="1"
          value=${minutes} autoFocus invalid=${bad} message=${bad ? { text: x('invalid'), error: true } : undefined}
          onInput=${(v) => { setMinutes(v); setBad(false); }} onEnter=${save} />
      <//>
    <//>`;
}

export function TimeDefaultsSection({ time, failed, record, onChanged, toast, confirm }) {
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const goals = time?.goals ?? [];
  const kinds = time?.kinds ?? [];
  const open = time?.without_default ?? [];
  const problems = time?.defaults?.problems ?? [];

  /** Write the whole record back with one kind changed, on the version the page read. */
  const write = async (change, doneWords) => {
    setBusy(true);
    try {
      const all = { ...(record?.value?.kinds && typeof record.value.kinds === 'object' ? record.value.kinds : {}) };
      change(all);
      const value = { ...(record?.value && typeof record.value === 'object' ? record.value : {}), kinds: all };
      if (record) await apiPut(`/v1/memory/${enc(KEY)}`, { value, version: record.version });
      else await apiPost('/v1/memory', { key: KEY, value });
      toast(doneWords);
      setEdit(null);
    } catch (e) {
      toast(e?.code === 'VERSION_CONFLICT' ? x('conflict') : (e?.message || x('failed')), true);
    } finally { setBusy(false); await onChanged(); }
  };

  const save = ({ label, minutes }) => write((all) => {
    const had = all[edit.kind] && typeof all[edit.kind] === 'object' ? all[edit.kind] : {};
    const next = { ...had, minutes, set_by: 'owner', set_at: new Date().toISOString().slice(0, 10) };
    if (label) next.label = label; else delete next.label;
    all[edit.kind] = next;
  }, x('savedToast', { kind: label || kindPattern(edit.kind), time: hoursMinutes(minutes) }));

  const remove = (k) => confirm(x('removeConfirm', { kind: kindWords(k.kind, k.label).name }),
    () => write((all) => { delete all[k.kind]; }, x('removedToast', { kind: kindWords(k.kind, k.label).name })),
    { danger: true, title: x('remove'), confirmLabel: x('remove') });

  const goalRow = (g) => html`
    <${Row} key=${g.goal_id}>
      <${Name}>${g.title}<//>
      <${Desc}>${rateWords(g.minutes_each, g.per)} · ${tn(`reports.time.counted.${g.per === 'result' ? 'result' : g.per}`, g.counted, { n: num(g.counted) })}<//>
      <${Cell}>${hoursMinutes(g.minutes)}<//>
      <${Doors}>
        <${Action} small row onClick=${() => openItem('goals', g.goal_id)}>${x('openGoal')}<//>
      <//>
    <//>`;

  const kindRow = (k) => {
    const words = kindWords(k.kind, k.label);
    const use = k.counted > 0
      ? tn('reports.time.kindUse', k.counted, { n: num(k.counted), time: hoursMinutes(k.minutes) })
      : x('kindUseNone');
    return html`
      <${Row} key=${k.kind}>
        <${Name} meta=${words.meta}>${words.name}<//>
        <${Desc} sub=${use}>${[sourceWords(k), k.note].filter(Boolean).join(' · ')}<//>
        <${Cell}>${rateWords(k.minutes_each)}<//>
        <${Doors}>
          <${Action} small row disabled=${busy} onClick=${() => setEdit({ kind: k.kind, label: k.label, minutes: k.minutes_each })}>${x('change')}<//>
          <${Action} small row disabled=${busy} onClick=${() => remove(k)}>${x('remove')}<//>
        <//>
      <//>`;
  };

  const openRow = (o) => html`
    <${Row} key=${o.kind} rail="warn">
      <${Name}>${kindPattern(o.kind)}<//>
      <${Desc}>${tn('reports.time.openRow', o.standing, { n: num(o.standing) })}<//>
      <${Cell}><//>
      <${Doors}>
        <${Action} small row disabled=${busy} onClick=${() => setEdit({ kind: o.kind, label: '', minutes: 0 })}>${x('set')}<//>
      <//>
    <//>`;

  const ask = askDefaultsPrompt();
  return html`
    <${PageSection} id="rp-time" num="03" title=${x('title')}>
      <${Note} kind="lead">${x('lead')}<//>
      ${failed ? html`<${Note} kind="quiet">${x('failed')}<//>` : null}
      ${!time && !failed ? html`<${Note} kind="loading" />` : null}
      ${time ? html`
        <${SubHeading} level=${3} desc=${x('goalsDesc')}>${x('goalsTitle')}<//>
        <${List} cols="name-desc-state-doors" head=${[x('col.goal'), x('col.baseline'), x('col.counted'), '']}
          empty=${html`<${Note} kind="quiet">${x('goalsNone')}<//>`}>
          ${goals.map(goalRow)}
        <//>

        <${SubHeading} level=${3} desc=${x('kindsDesc')}>${x('kindsTitle')}<//>
        <${List} cols="name-desc-state-doors" head=${[x('col.kind'), x('col.source'), x('col.minutes'), '']}
          empty=${html`<${Note} kind="quiet">${x('kindsNone')}<//>`}>
          ${kinds.map(kindRow)}
        <//>
        ${problems.length ? html`<${Note} kind="hint">${x('problems', { list: problems.join('; ') })}<//>` : null}

        ${open.length ? html`
          <${SubHeading} level=${3} desc=${x('openDesc')}>${x('openTitle')}<//>
          <${List} cols="name-desc-state-doors">${open.map(openRow)}<//>` : null}

        ${open.length || !kinds.length ? html`
          <${Space} above="large">
            <${Note} kind="aside">
              <b>${x('ask')}</b> ${ask}
              <${Space} above="small"><${Action} small copy=${ask} copiedLabel=${x('askCopied')}>${x('askCopy')}<//><//>
            <//>
          <//>` : null}
      ` : null}
      ${edit ? html`<${MinutesDialog} key=${edit.kind} edit=${edit} busy=${busy} onSave=${save} onClose=${() => setEdit(null)} />` : null}
    <//>`;
}

export default TimeDefaultsSection;
