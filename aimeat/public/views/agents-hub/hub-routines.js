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
 * @structure HubRoutines({ name, onChanged })
 * @usage html`<${HubRoutines} name=${item.name} onChanged=${reload} />`
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (canvas L4).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { swallowed } from '/js/swallowed.js';
import { ago, dateTime } from '/js/format.js';
import { Box } from '/components/Box.js';
import { Note } from '/components/Note.js';
import { Switch } from '/components/Switch.js';
import { Choice } from '/components/Choice.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Fields, FormActions } from '/components/Field.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { listAgentSchedules, setScheduleEnabled, triggerSchedule, deleteSchedule, setScheduleCron, createAgentSchedule } from '/js/services/schedules.js';
import { w, cadenceWords } from '/views/agents-hub/hub-words.js';

const OFTEN = ['hourly', 'daily', 'weekdays', 'monday'];

/** The cron for a choice of how often and a time "8.00" or "08:00". */
function cronOf(often, at) {
  const m = /^(\d{1,2})[.:](\d{2})$/.exec(String(at || '').trim());
  const hh = m ? Math.min(23, Number(m[1])) : 8;
  const mm = m ? Math.min(59, Number(m[2])) : 0;
  if (often === 'hourly') return `${mm} * * * *`;
  if (often === 'weekdays') return `${mm} ${hh} * * 1-5`;
  if (often === 'monday') return `${mm} ${hh} * * 1`;
  return `${mm} ${hh} * * *`;
}

/** How often and when, as a pair of fields. */
function WhenFields({ often, setOften, at, setAt }) {
  return html`
    <${Choice} boxed cols=${2} label=${w('routine.often', 'How often')} value=${often} onChange=${setOften}
      options=${OFTEN.map((o) => ({ value: o, label: w(`routine.often.${o}`, { hourly: 'Every hour', daily: 'Every day', weekdays: 'On weekdays', monday: 'On Mondays' }[o]) }))} />
    ${often !== 'hourly' ? html`<${TextField} label=${w('routine.at', 'At what time')} value=${at} onInput=${setAt} placeholder="8.00" maxLength=${5} />` : null}`;
}

/** One routine with its switch and the acts on it. */
function Routine({ job, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [often, setOften] = useState('daily');
  const [at, setAt] = useState('8.00');
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));
  const run = async (fn, okText) => {
    if (busy) return;
    setBusy(true); setSaid(null);
    try { const out = await fn(); setSaid(okText ? { ok: true, text: typeof okText === 'function' ? okText(out) : okText } : null); onChanged(); }
    catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };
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
            <${WhenFields} often=${often} setOften=${setOften} at=${at} setAt=${setAt} />
            <${FormActions}>
              <${Loud} control disabled=${busy} onClick=${() => run(async () => { await setScheduleCron(job.id, cronOf(often, at)); setEditing(false); }, w('routine.saved', 'Saved.'))}>${w('routine.saveTime', 'Save the time')}<//>
              <${Action} disabled=${busy} onClick=${() => setEditing(false)}>${w('routine.cancel', 'Cancel')}<//>
            <//>
          <//>` : html`
          <${Actions}>
            <${Action} small disabled=${busy} onClick=${() => setEditing(true)}>${w('routine.change', 'Change the time')}<//>
            <${Action} small disabled=${busy} onClick=${() => run(() => triggerSchedule(job.id), (out) => (out?.outcome === 'busy'
              ? w('routine.busy', 'Not run now: {why}').replace('{why}', out.reason || '')
              : w('routine.ran', 'Started. The result comes to the conversation.')))}>${w('routine.runNow', 'Run now')}<//>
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
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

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
        kind: 'agent_task', cron: cronOf(often, at), ...(zone ? { timezone: zone } : {}),
        display_name: title, task_title: title, task_description: what.trim(),
      });
      setAdding(false); setWhat('');
      changed();
    } catch (err) { setProblem(err?.message || String(err)); }
    finally { setBusy(false); }
  };

  return html`
    <${Stack} gap="small">
      <${Note} kind="hint">${w('routine.lede', 'The work it does by itself on a timetable.')}<//>
      ${jobs === null ? html`<${Note} kind="loading" />`
        : jobs.length === 0 && !adding ? html`<${Note} kind="quiet">${w('routine.none', 'No routines yet.')}<//>`
        : jobs.map((job) => html`<${Routine} key=${job.id} job=${job} onChanged=${changed} />`)}
      ${adding ? html`
        <${Fields}>
          <${TextArea} label=${w('routine.what', 'What should it do')} value=${what} onInput=${setWhat}
            placeholder=${w('routine.whatPlaceholder', 'Say it as you would say it to a person.')} />
          <${WhenFields} often=${often} setOften=${setOften} at=${at} setAt=${setAt} />
          <${FormActions}>
            <${Loud} control disabled=${busy || !what.trim()} onClick=${add}>${w('routine.addDo', 'Add the routine')}<//>
            <${Action} disabled=${busy} onClick=${() => setAdding(false)}>${w('routine.cancel', 'Cancel')}<//>
          <//>
          ${problem ? html`<${Note} kind="message" error>${problem}<//>` : null}
        <//>` : html`<${Actions}><${Action} small onClick=${() => setAdding(true)}>+ ${w('routine.add', 'Add a routine')}<//><//>`}
    <//>`;
}

export default HubRoutines;
