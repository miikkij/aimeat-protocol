/**
 * @file public/views/agents-hub/hub-server-work.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One piece of work this AIMEAT does for the person on a clock, opened in the Agents page's
 *   working area in the new view (`&s=<id>`): its newest answer whole, when it runs next, and the
 *   buttons that stop it, run it now, change it and remove it.
 *
 *   The row comes with the page's own read (`server_work` of GET /v1/home/agents?all=1,
 *   services/home/server-work.ts); the answer is the memory record at `output_key`, read here because
 *   a row carries only its first sentence. The notification of an answer opens this address.
 * @structure serverLine(work) · HubServerWork({ work, onChanged, onGone })
 * @usage html`<${HubServerWork} key=${work.id} work=${work} onChanged=${reload} onGone=${() => open(null)} />`
 * @version-history
 *   v1.1.0 — 2026-12-29 — "Change" keeps a timetable its fields have no choice for (every 30 min, twice a
 *     day) and says it in words; saving new instructions replaced it with once a week (security review
 *     portion 90).
 *   v1.0.0 — 2026-12-26 — Initial (the new view's agents page).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { ago, dateTime } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { runOutcomeWords } from '/js/refusal-words.js';
import { getMemory } from '/js/services/memory.js';
import { getSchedule, setScheduleEnabled, triggerSchedule, deleteSchedule, updateSchedule } from '/js/services/schedules.js';
import { Pane, PaneHead, PaneScroll } from '/components/ConversationPane.js';
import { Box } from '/components/Box.js';
import { Card } from '/components/Card.js';
import { Facts } from '/components/Facts.js';
import { Markdown } from '/components/Markdown.js';
import { Note } from '/components/Note.js';
import { TextArea } from '/components/TextField.js';
import { Fields, FormActions } from '/components/Field.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Row, Stack } from '/components/Layout.js';
import { WhenFields, keptTime } from '/views/agents-hub/hub-routines.js';
import { startingChoice, newCron } from '/views/agents-hub/when-choice.js';
import { costWords, useTextAi } from '/views/agents-hub/server-ideas.js';
import { w, cadenceWords } from '/views/agents-hub/hub-words.js';

/** Where it runs and how often, for a row and for the head. */
export const serverLine = (work) => `${w('server.here', 'In this AIMEAT')} · ${work.enabled ? cadenceWords(work.cron) : w('state.stopped', 'Stopped')}`;

/** A record's value as text: the answer is stored as the model wrote it. */
const asText = (value) => (typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value, null, 2));

/** The time and the instructions, changed in place. */
function ChangeForm({ work, onSaved, onCancel }) {
  const now = startingChoice(work.cron);
  const [often, setOften] = useState(now.often);
  const [at, setAt] = useState(now.at);
  const [day, setDay] = useState(now.day);
  const [say, setSay] = useState(/** @type {string|null} */ (null));
  const [before, setBefore] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    getSchedule(work.id)
      .then((r) => { if (live) { const p = r?.data?.schedule?.input?.prompt ?? ''; setSay(p); setBefore(p); } })
      .catch((err) => { if (live) setProblem(err?.message || String(err)); });
    return () => { live = false; };
  }, [work.id]);

  const save = async () => {
    if (busy || !say?.trim()) return;
    setBusy(true); setProblem('');
    try {
      const cron = newCron(work.cron, { often, at, day });
      await updateSchedule(work.id, { ...(cron ? { cron } : {}), ...(say.trim() !== before ? { prompt: say.trim() } : {}) });
      onSaved();
    } catch (err) { setProblem(err?.message || String(err)); setBusy(false); }
  };

  return html`
    <${Box} name=${w('server.change', 'Change the time or the instructions')}>
      <${Fields}>
        <${WhenFields} often=${often} setOften=${setOften} at=${at} setAt=${setAt} day=${day} setDay=${setDay} />
        ${keptTime(often, work.cron, work.timezone)}
        <${TextArea} label=${w('routine.what', 'Instructions')} value=${say ?? ''} disabled=${say === null} onInput=${setSay} grow />
        <${FormActions}>
          <${Loud} control disabled=${busy || !say?.trim()} onClick=${save}>${w('server.save', 'Save')}<//>
          <${Action} disabled=${busy} onClick=${onCancel}>${w('routine.cancel', 'Cancel')}<//>
        <//>
        ${problem ? html`<${Note} kind="message" error>${problem}<//>` : null}
      <//>
    <//>`;
}

/**
 * @param {{ work: any, onChanged: () => void, onGone: () => void }} props
 */
export function HubServerWork({ work, onChanged, onGone }) {
  const [answer, setAnswer] = useState(/** @type {string|null} */ (null));
  const [changing, setChanging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));
  const latest = work.latest;
  const ai = useTextAi();

  // The whole answer, read again when a newer run has written one (the page's own read says when).
  useEffect(() => {
    let live = true;
    getMemory(work.output_key, { soft: true })
      .then((r) => { if (live) setAnswer(asText(r?.data?.value)); })
      .catch((err) => { swallowed('agents hub: the answer of a schedule', err); if (live) setAnswer(''); });
    return () => { live = false; };
  }, [work.output_key, latest?.at]);

  const run = async (fn, okText) => {
    if (busy) return;
    setBusy(true); setSaid(null);
    try { const out = await fn(); setSaid(okText ? okText(out) : null); onChanged(); }
    catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };
  // A failed run says why in the card at the top (latest.said); the others say it here.
  const runNow = () => run(() => triggerSchedule(work.id), (out) => {
    if (out?.outcome === 'ran') return { ok: true, text: w('server.ran', 'Done. The new result is above.') };
    if (out?.outcome === 'error') return { ok: false, text: w('task.failed', 'Failed') };
    const words = runOutcomeWords(out?.outcome);
    return { ok: !words.error, text: words.text };
  });
  const remove = async () => {
    setBusy(true); setSaid(null);
    try { await deleteSchedule(work.id); onChanged(); onGone(); }
    catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); setBusy(false); }
  };

  return html`
    <${Pane}>
      <${PaneHead} name=${work.name} subject=${serverLine(work)} />
      <${PaneScroll}>
        <${Stack} gap="medium">
          ${latest?.status === 'failed' ? html`
            <${Card} tone="framed" kicker=${w('server.failed', 'The latest run failed, {when}').replace('{when}', ago(latest.at))} name=${latest.said || w('task.failed', 'Failed')} />` : null}
          ${answer
            ? html`<${Box} name=${w('server.latest', 'Latest result')} end=${latest?.status === 'done' ? ago(latest.at) : undefined}><${Markdown} text=${answer} /><//>`
            : answer === '' && latest?.status !== 'failed' ? html`<${Card} tone="framed" kicker=${w('now.latestNone', 'Latest result')}
                name=${w('now.none', 'No results yet')} text=${w('server.noneText', 'The result shows here after the first run. You can also run it now.')} />` : null}

          <${Row} wrap justify="between" align="baseline">
            <${Note} kind="lead"><b>${w('now.next', 'Next:')}</b> ${work.enabled
              ? (work.next_run_at ? dateTime(work.next_run_at, { weekday: 'short', day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit' }) : cadenceWords(work.cron))
              : w('server.nextStopped', 'the work is stopped')}<//>
            <${Action} control disabled=${busy} onClick=${() => run(() => setScheduleEnabled(work.id, !work.enabled))}>${work.enabled ? w('now.stop', 'Stop') : w('now.start', 'Start')}<//>
          <//>

          ${changing
            ? html`<${ChangeForm} work=${work} onCancel=${() => setChanging(false)} onSaved=${() => { setChanging(false); setSaid({ ok: true, text: w('routine.saved', 'Saved.') }); onChanged(); }} />`
            : removing ? html`
              <${Box} tone="attention" name=${w('server.removeAsk', 'Remove this work?')}
                doors=${html`<${Loud} control danger disabled=${busy} onClick=${remove}>${w('routine.remove', 'Remove')}<//><${Action} control disabled=${busy} onClick=${() => setRemoving(false)}>${w('routine.cancel', 'Cancel')}<//>`}>
                ${w('server.removeWhat', 'It does not run again. The latest result stays in your memory.')}
              <//>` : html`
              <${Actions}>
                <${Action} small disabled=${busy} onClick=${runNow}>${busy ? w('server.running', 'Working…') : w('routine.runNow', 'Run now')}<//>
                <${Action} small disabled=${busy} onClick=${() => setChanging(true)}>${w('ideas.change', 'Change')}<//>
                <${Action} small tone="danger" disabled=${busy} onClick=${() => setRemoving(true)}>${w('routine.remove', 'Remove')}<//>
              <//>`}
          ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}

          <${Facts} rows=${[
            work.sources.length > 0 && { k: w('ideas.reads', 'Reads'), v: work.sources.map((s) => w(`ideas.source.${s}`, s)).join(', ') },
            work.made_by && { k: w('server.madeBy', 'Made by'), v: work.made_by },
            ai && { k: w('ideas.cost', 'Cost'), v: costWords(ai) },
          ].filter(Boolean)} />
        <//>
      <//>
    <//>`;
}

export default HubServerWork;
