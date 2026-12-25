/**
 * @file public/views/appcat/stats/events.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Statistics section "Events": what was published or happened outside the apps, day by
 *   day, with the opens before and after it side by side. The posts come from the connected accounts;
 *   the person adds, corrects and removes the rest here, or their AI does, in one memory record
 *   (statistics-events.ts names its key). The section states numbers and never a cause.
 * @structure EventsSection({ s }) · EventForm · EventRow
 * @usage html`<${EventsSection} s=${s} />` (s: the page's readings, view.js)
 * @version-history
 *   v1.0.1 — 2026-12-25 — parseUrl() instead of URL.parse, which Safari has only from 18.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Cell, When, Doors, More } from '/components/List.js';
import { Box } from '/components/Box.js';
import { Space } from '/components/Layout.js';
import { Action, Loud } from '/components/Action.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Note } from '/components/Note.js';
import { calendar, num } from '/js/format.js';
import { parseUrl } from '/js/parse-url.js';
import { swallowed } from '/js/swallowed.js';
import { x, lang } from '/views/appcat/i18n.js';
import { confirmAsk } from '/views/appcat/dialogs/confirm.js';
import { AROUND_DAYS, eventRows } from '/views/appcat/stats/model.js';
import { placeName } from '/views/appcat/stats/names.js';
import { writeEvent } from '/views/appcat/stats/data.js';

const html = htm.bind(h);
const SHOWN = 10;
/** A post's text can be a page long: this much of it is shown before a press. */
const TEXT_SHOWN = 160;
const isLink = (v) => { const u = parseUrl(v); return !!u && (u.protocol === 'https:' || u.protocol === 'http:'); };
/** An average: a decimal only where it says something. */
const mean = (n) => num(n, { maximumFractionDigits: n < 10 ? 1 : 0 });

/** Add an event, or correct one: `event` is the one corrected, null for a new one. */
function EventForm({ report, event, onDone, onClose }) {
  const [v, setV] = useState(event
    ? { day: event.day, where: event.where, message: event.message || '', app: event.apps[0] || '', url: event.url || '', campaign: event.campaign || '' }
    : { day: report.to, where: '', message: '', app: '', url: '', campaign: '' });
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null);
  const set = (key) => (value) => { setSaid(null); setV((cur) => ({ ...cur, [key]: value })); };
  const names = [...report.apps, ...report.quiet.apps].map((a) => ({ value: a.filename, label: a.name })).sort((a, b) => a.label.localeCompare(b.label, lang()));

  const save = async () => {
    const wrong = !v.day ? 'day' : !v.where.trim() && !v.message.trim() ? 'empty' : v.url.trim() && !isLink(v.url.trim()) ? 'url' : null;
    if (wrong) { setSaid(x('stats.events.wrong.' + wrong)); return; }
    setBusy(true);
    setSaid(null);
    const kept = Object.fromEntries(Object.entries(v).map(([k, value]) => [k, value.trim()]).filter(([, value]) => value));
    try {
      await writeEvent(report.events.key, event ? event.id : null, { id: event?.id || `ev-${Date.now().toString(36)}`, ...kept });
      onDone(v.day);
    } catch (err) {
      swallowed('appcat statistics: event not saved', err);
      setSaid(x('stats.events.notSaved'));
      setBusy(false);
    }
  };
  return html`<${Box} name=${x(event ? 'stats.events.editTitle' : 'stats.events.addTitle')}>
    <${Fields} cols=${2}>
      <${TextField} label=${x('stats.events.day')} type="date" max=${report.to} value=${v.day} onInput=${set('day')} />
      <${TextField} label=${x('stats.events.where')} placeholder=${x('stats.events.whereExample')} maxLength=${120} value=${v.where} onInput=${set('where')} autoFocus />
      <${TextArea} wide label=${x('stats.events.message')} rows=${3} maxLength=${1000} value=${v.message} onInput=${set('message')} />
      <${Select} label=${x('stats.events.app')} hint=${x('stats.events.appHint')} placeholder=${x('stats.events.wholeApp')} value=${v.app} onChange=${set('app')} options=${names} />
      <${TextField} label=${x('stats.events.campaign')} hint=${x('stats.events.campaignHint')} maxLength=${60} value=${v.campaign} onInput=${set('campaign')} />
      <${TextField} wide label=${x('stats.events.url')} placeholder="https://" maxLength=${2000} value=${v.url} onInput=${set('url')} />
    <//>
    ${said ? html`<${Space} above="small" below="small"><${Note} kind="message" error role="alert">${said}<//><//>` : null}
    <${FormActions}><${Loud} control disabled=${busy} onClick=${save}>${x('stats.events.save')}<//>
      <${Action} control disabled=${busy} onClick=${onClose}>${x('stats.events.cancel')}<//><//>
  <//>`;
}

function EventRow({ e, names, onEdit, onRemove }) {
  const [all, setAll] = useState(false);
  const long = (e.message || '').length > TEXT_SHOWN;
  const text = e.message === null ? (e.kind === 'post' ? x('stats.events.noText') : null)
    : long && !all ? `${e.message.slice(0, TEXT_SHOWN).trimEnd()}…` : e.message;
  const reach = e.reach && [['impressions', e.reach.impressions], ['likes', e.reach.likes], ['comments', e.reach.comments], ['shares', e.reach.shares]]
    .filter(([, n]) => n !== null && n !== undefined).map(([k, n]) => x('stats.events.reach.' + k, { n: num(n) })).join(' · ');
  const about = [e.apps.map((f) => names.get(f) || f).join(', '), e.campaign ? x('stats.events.campaignIs', { name: e.campaign }) : '', reach].filter(Boolean).join(' · ');
  const label = `${calendar(e.day)}, ${placeName(e.where) || text || ''}`;
  return html`<${Row}>
    <${When}>${calendar(e.day, { day: 'numeric', month: 'numeric', year: 'numeric' })}<//>
    <${Name} meta=${about} desc=${[html`<span>${text}</span>`, long ? html`<${Action} tone="inline" expanded=${all} onClick=${() => setAll(!all)}>${x(all ? 'stats.events.less' : 'stats.events.whole')}<//>` : null]}>
      ${placeName(e.where) || x('stats.events.unnamed')}<//>
    <${Cell}>${e.around ? x('stats.events.around', { before: mean(e.around.before), after: mean(e.around.after) }) : x('stats.events.noAround')}
      ${e.people === null ? null : html`<br />${x('stats.events.came', { n: num(e.people) })}`}<//>
    <${Doors}>
      ${e.url ? html`<${Action} small href=${e.url} newTab noReferrer ariaLabel=${x('stats.events.openOf', { event: label })}>${x('stats.events.open')}<//>` : null}
      ${e.kind === 'written' ? html`<${Action} small ariaLabel=${x('stats.events.editOf', { event: label })} onClick=${onEdit}>${x('stats.events.edit')}<//>
        <${Action} small ariaLabel=${x('stats.events.removeOf', { event: label })} onClick=${onRemove}>${x('stats.events.remove')}<//>` : null}
    <//>
  <//>`;
}

export function EventsSection({ s }) {
  const { report, picked, reload } = s;
  // null: no form. { event: null }: a new one. { event }: that one is corrected.
  const [form, setForm] = useState(null);
  const [shown, setShown] = useState(SHOWN);
  const [said, setSaid] = useState(null);
  const rows = eventRows(report, picked);
  const names = new Map([...report.apps, ...report.quiet.apps].map((a) => [a.filename, a.name]));

  const saved = (day) => {
    setForm(null);
    setSaid({ text: x(day < report.from ? 'stats.events.savedOutside' : 'stats.events.saved') });
    reload();
  };
  const remove = async (e) => {
    if (!(await confirmAsk(x('stats.events.removeAsk', { event: `${calendar(e.day)}, ${e.where || e.message}` }), { danger: true, confirmLabel: x('stats.events.remove') }))) return;
    try {
      await writeEvent(report.events.key, e.id, null);
      setSaid({ text: x('stats.events.removed') });
      reload();
    } catch (err) {
      swallowed('appcat statistics: event not removed', err);
      setSaid({ text: x('stats.events.notSaved'), error: true });
    }
  };
  const { posts } = report.events;
  return html`<${PageSection} num="3" title=${x('stats.events.title')}
    doors=${form ? null : html`<${Action} onClick=${() => { setSaid(null); setForm({ event: null }); }}>${x('stats.events.add')}<//>`}>
    <${Note} kind="lead">${x('stats.events.lead')}<//>
    ${form ? html`<${EventForm} key=${form.event?.id || 'new'} report=${report} event=${form.event} onDone=${saved} onClose=${() => setForm(null)} />` : null}
    ${said ? html`<${Note} kind="message" error=${said.error} role="status">${said.text}<//>` : null}
    ${rows.length ? html`<${List} cols="name-who-facts-doors" labels head=${[x('stats.events.day'), x('stats.events.what'), x('stats.events.opensADay'), '']}>
        ${rows.slice(0, shown).map((e) => html`<${EventRow} key=${e.id} e=${e} names=${names} onEdit=${() => { setSaid(null); setForm({ event: e }); }} onRemove=${() => remove(e)} />`)}
      <//>
      <${Note} kind="hint" size="note">${x('stats.events.reading', { n: AROUND_DAYS })}<//>`
      : html`<${Note} kind="quiet">${x(picked.length ? 'stats.events.nonePicked' : 'stats.events.none')}<//>`}
    ${rows.length > shown ? html`<${More} label=${x('stats.apps.rest', { n: rows.length - shown })} onMore=${() => setShown(rows.length)} />` : null}
    ${posts.reason === 'connections_off' ? html`<${Note} kind="hint" size="note">${x('stats.events.postsOff')}<//>` : null}
    ${posts.cut ? html`<${Note} kind="hint" size="note">${x('stats.events.cut')}<//>` : null}
  <//>`;
}
