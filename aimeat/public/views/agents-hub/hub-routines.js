/**
 * @file public/views/agents-hub/hub-routines.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's routines, on its own page (canvas L4, 2026-12-12): the work it does by itself
 *   on a timetable. A routine belongs to the agent that runs it, as a bot's routines do in a bot
 *   console, so it is shown and changed here and not as a row of a list of its own
 *   (decision-agentit-sivulla-yksi-lista-ilman-lajiryhmi-rutiinit-ovat-age).
 *
 *   Each routine says what it does, when, and how its last run went, and is changed in place: switched
 *   on or off, run now, given another time, removed. "Add a routine" asks what the agent should do and
 *   how often, and makes an agent_task schedule for this agent (POST /v1/agents/:name/schedules), the
 *   same schedule the new-agent page makes.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure choiceOf(cron) · cronOf(often, at, day) · WhenFields(props) · HubRoutines({ name, onChanged })
 * @usage html`<${HubRoutines} name=${item.name} onChanged=${reload} />`
 * @version-history
 *   v1.4.0 — 2026-12-26 — cronOf and WhenFields are exported and choiceOf reads a cron back: the work
 *     this AIMEAT does by itself asks for its time with the same fields (hub-server-work.js). "Run now"
 *     says a skipped or failed run as one (it said "Started" for every outcome but busy).
 *   v1.3.0 — 2026-12-12 — The tab's line explains what a routine is (concept.routine).
 *   v1.2.0 — 2026-12-12 — Opening the form brings it into view, for a phone where it stands below.
 *   v1.1.0 — 2026-12-12 —In the wide Routines tab (canvas M1): the form for a new routine stands
 *     beside the list, how often has "Once a week" with its day, and the form says when the routine
 *     would first run.
 *   v1.0.0 — 2026-12-12 — Initial (canvas L4).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { swallowed } from '/js/swallowed.js';
import { ago, dateTime } from '/js/format.js';
import { runOutcomeWords } from '/js/refusal-words.js';
import { Box } from '/components/Box.js';
import { Note } from '/components/Note.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Switch } from '/components/Switch.js';
import { Choice } from '/components/Choice.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Fields, FormActions } from '/components/Field.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Stack, Columns } from '/components/Layout.js';
import { Select } from '/components/Select.js';
import { listAgentSchedules, setScheduleEnabled, triggerSchedule, deleteSchedule, setScheduleCron, createAgentSchedule } from '/js/services/schedules.js';
import { w, cadenceWords } from '/views/agents-hub/hub-words.js';

const OFTEN = ['hourly', 'daily', 'weekdays', 'weekly'];
const DAYS = ['1', '2', '3', '4', '5', '6', '0'];

/** Hours and minutes from "8.00" or "08:00"; 8.00 when the words are not a time. */
function timeOf(at) {
  const m = /^(\d{1,2})[.:](\d{2})$/.exec(String(at || '').trim());
  return { hh: m ? Math.min(23, Number(m[1])) : 8, mm: m ? Math.min(59, Number(m[2])) : 0 };
}

/** The choice a cron of cronOf() was made from, or null for a timetable the form cannot show. */
export function choiceOf(cron) {
  const m = /^(\d{1,2}) (\*|\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(String(cron || '').trim());
  if (!m || (m[2] === '*' && m[3] !== '*')) return null;
  const often = m[2] === '*' ? 'hourly' : m[3] === '*' ? 'daily' : m[3] === '1-5' ? 'weekdays' : 'weekly';
  return { often, at: `${m[2] === '*' ? 0 : m[2]}.${m[1].padStart(2, '0')}`, day: often === 'weekly' ? m[3] : '1' };
}

/** The cron for a choice of how often, a time and, weekly, a day (0 Sunday … 6 Saturday). */
export function cronOf(often, at, day) {
  const { hh, mm } = timeOf(at);
  if (often === 'hourly') return `${mm} * * * *`;
  if (often === 'weekdays') return `${mm} ${hh} * * 1-5`;
  if (often === 'weekly') return `${mm} ${hh} * * ${day}`;
  return `${mm} ${hh} * * *`;
}

/** When a routine with this choice would first run, in this browser's time, so the person sees what they chose. */
function firstRun(often, at, day) {
  const { hh, mm } = timeOf(at);
  const now = new Date();
  const next = new Date(now);
  next.setSeconds(0, 0);
  if (often === 'hourly') {
    next.setMinutes(mm);
    if (next <= now) next.setHours(next.getHours() + 1);
    return next;
  }
  next.setHours(hh, mm);
  const fits = (d) => (often === 'weekdays' ? d.getDay() >= 1 && d.getDay() <= 5 : often === 'weekly' ? String(d.getDay()) === day : true);
  while (next <= now || !fits(next)) next.setDate(next.getDate() + 1);
  return next;
}

/** How often, on which day, at what time, and when it would first run. */
export function WhenFields({ often, setOften, at, setAt, day, setDay }) {
  return html`
    <${Choice} boxed cols=${4} label=${w('routine.often', 'Frequency')} value=${often} onChange=${setOften}
      options=${OFTEN.map((o) => ({ value: o, label: w(`routine.often.${o}`, { hourly: 'Every hour', daily: 'Every day', weekdays: 'On weekdays', weekly: 'Once a week' }[o]) }))} />
    ${often === 'weekly' ? html`<${Select} label=${w('routine.day', 'Day')} value=${day} onChange=${setDay}
      options=${DAYS.map((d) => [d, w(`cadence.day${d}`, d)])} />` : null}
    ${often !== 'hourly' ? html`<${TextField} label=${w('routine.at', 'Time')} value=${at} onInput=${setAt} placeholder="8.00" maxLength=${5} />` : null}
    <${Note} kind="hint">${w('routine.first', 'First run: {when}').replace('{when}', dateTime(firstRun(often, at, day).toISOString(), { dateStyle: 'full', timeStyle: 'short' }))}<//>`;
}

/** One routine with its switch and the acts on it. */
function Routine({ job, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [often, setOften] = useState('daily');
  const [at, setAt] = useState('8.00');
  const [day, setDay] = useState('1');
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));
  const run = async (fn, okText) => {
    if (busy) return;
    setBusy(true); setSaid(null);
    try { const out = await fn(); setSaid(okText ? { ok: true, text: typeof okText === 'function' ? okText(out) : okText } : null); onChanged(); }
    catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };
  // A run that was skipped or failed is said as one, never as a start.
  const runNow = () => run(async () => {
    const out = await triggerSchedule(job.id);
    const words = runOutcomeWords(out?.outcome);
    if (words.error) throw new Error(words.text);
  }, w('routine.ran', 'Started. The result comes to the conversation.'));
  const task = job.input?.taskTemplate?.description || job.input?.taskTemplate?.title || '';
  const last = job.lastRunAt
    ? (job.lastRunResult === 'error'
      ? w('routine.lastFailed', 'Last run failed {when}').replace('{when}', ago(job.lastRunAt))
      : w('routine.last', 'Last run {when}').replace('{when}', ago(job.lastRunAt)))
    : w('routine.never', 'Not run yet');
  return html`
    <${Box} tone="row" name=${job.displayName || job.input?.taskTemplate?.title || w('routine.unnamed', 'Routine')}
      end=${html`<${Switch} on=${job.enabled} disabled=${busy} label=${job.enabled ? w('routine.on', 'On') : w('routine.off', 'Off')}
        onToggle=${() => run(() => setScheduleEnabled(job.id, !job.enabled))} />`}>
      <${Stack} gap="tight">
        <${Note} kind="hint">${cadenceWords(job.cron)}${job.enabled && job.nextRunAt ? ' · ' + w('routine.next', 'next {when}').replace('{when}', dateTime(job.nextRunAt, { dateStyle: 'short', timeStyle: 'short' })) : ''}<//>
        ${task ? html`<span>${task}</span>` : null}
        ${job.lastRunResult === 'error' ? html`<${Note} kind="message" error>${last}<//>` : html`<${Note} kind="hint">${last}<//>`}
        ${editing ? html`
          <${Fields}>
            <${WhenFields} often=${often} setOften=${setOften} at=${at} setAt=${setAt} day=${day} setDay=${setDay} />
            <${FormActions}>
              <${Loud} control disabled=${busy} onClick=${() => run(async () => { await setScheduleCron(job.id, cronOf(often, at, day)); setEditing(false); }, w('routine.saved', 'Saved.'))}>${w('routine.saveTime', 'Save the time')}<//>
              <${Action} disabled=${busy} onClick=${() => setEditing(false)}>${w('routine.cancel', 'Cancel')}<//>
            <//>
          <//>` : html`
          <${Actions}>
            <${Action} small disabled=${busy} onClick=${() => setEditing(true)}>${w('routine.change', 'Change the time')}<//>
            <${Action} small disabled=${busy} onClick=${runNow}>${w('routine.runNow', 'Run now')}<//>
            <${Action} small tone="danger" disabled=${busy} onClick=${() => run(() => deleteSchedule(job.id), w('routine.removed', 'Removed.'))}>${w('routine.remove', 'Remove')}<//>
          <//>`}
        ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
      <//>
    <//>`;
}

/** @param {{ name: string, onChanged?: () => void }} props */
export function HubRoutines({ name, onChanged }) {
  const [jobs, setJobs] = useState(/** @type {any[]|null} */ (null));
  const [adding, setAdding] = useState(false);
  const [what, setWhat] = useState('');
  const [often, setOften] = useState('daily');
  const [at, setAt] = useState('8.00');
  const [day, setDay] = useState('1');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // On a phone the form stands under the list (and under a problem card), so opening it brings it
  // into view; where it already shows, nothing moves.
  const formId = `routine-new-${name}`;
  useEffect(() => {
    if (!adding) return;
    const el = document.getElementById(formId);
    const box = el?.closest('.conversation-pane-scroll');
    if (!el || !box) return;
    // Only the working area scrolls, and only when the form's foot is below what it shows.
    const below = el.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
    if (below > 0) box.scrollTo({ top: box.scrollTop + Math.min(below + 12, el.getBoundingClientRect().top - box.getBoundingClientRect().top), behavior: 'smooth' });
  }, [adding, formId]);

  const load = useCallback(async () => {
    const out = await listAgentSchedules(name).catch((err) => { swallowed('agents hub: routines', err); return null; });
    setJobs(out?.data?.managed ?? []);
  }, [name]);
  useEffect(() => { setJobs(null); load(); }, [load]);
  const changed = () => { load(); onChanged?.(); };

  const add = async () => {
    if (busy || !what.trim()) return;
    setBusy(true); setProblem('');
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const title = what.trim().split(/[.\n]/)[0].slice(0, 80);
      await createAgentSchedule(name, {
        kind: 'agent_task', cron: cronOf(often, at, day), ...(zone ? { timezone: zone } : {}),
        display_name: title, task_title: title, task_description: what.trim(),
      });
      setAdding(false); setWhat('');
      changed();
    } catch (err) { setProblem(err?.message || String(err)); }
    finally { setBusy(false); }
  };

  // The list and, beside it in the wide area, the form for a new routine (canvas M1). Its words stay
  // while the person looks at another tab, because the working area keeps every tab mounted.
  const list = html`
    <${Stack} gap="small">
      <${Note} kind="hint"><${HelpLabel} term="concept.routine">${w('routine.lede', 'The agent\'s scheduled work.')}<//><//>
      ${jobs === null ? html`<${Note} kind="loading" />`
        : jobs.length === 0 ? html`<${Note} kind="quiet">${w('routine.none', 'No routines yet.')}<//>`
        : jobs.map((job) => html`<${Routine} key=${job.id} job=${job} onChanged=${changed} />`)}
      ${adding ? null : html`<${Actions}><${Loud} control onClick=${() => setAdding(true)}>+ ${w('routine.add', 'Add a routine')}<//><//>`}
    <//>`;
  if (!adding) return list;
  return html`
    <${Columns}>
      ${list}
      <${Box} id=${formId} tone="raised" name=${w('routine.new', 'New routine')}>
        <${Fields}>
          <${TextArea} label=${w('routine.what', 'Instructions')} value=${what} onInput=${setWhat}
            placeholder=${w('routine.whatPlaceholder', 'Write the instructions as you would to a person.')} />
          <${WhenFields} often=${often} setOften=${setOften} at=${at} setAt=${setAt} day=${day} setDay=${setDay} />
          <${FormActions}>
            <${Loud} control disabled=${busy || !what.trim()} onClick=${add}>${w('routine.addDo', 'Save the routine')}<//>
            <${Action} disabled=${busy} onClick=${() => setAdding(false)}>${w('routine.cancel', 'Cancel')}<//>
          <//>
          ${problem ? html`<${Note} kind="message" error>${problem}<//>` : null}
        <//>
      <//>
    <//>`;
}

export default HubRoutines;
