/**
 * @file public/views/agents-hub/hub-panel.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The panel beside an open agent on the Agents page (canvas K1 and K2, 2026-12-12), in
 *   three parts:
 *
 *   - Activity: its routines (the schedules that name it, each with its own switch, so the scheduler
 *     is reached through the agent that runs the job and not as one long list), what wakes it, the
 *     computer it runs on, and how it works (hub-howto.js).
 *   - Outputs: the work it finished, each opening what it produced (views/home/agent-work.js).
 *   - Connections: what it is tied to: this AIMEAT always, where its finished work goes, the
 *     workspace spaces it watches (a contract agent), the apps that show its work, its permissions
 *     in plain words, and for an agent of an app, that an app uses its key.
 *
 *   The controls that need a form of their own (moving to another computer, choosing where the work
 *   goes, its definition and permissions) open the pages that already hold them, so nothing is
 *   built twice.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure HubPanel({ item, record, connectors, tasks, navigate, onChanged })
 * @usage html`<${HubPanel} item=${worker} record=${rec} connectors=${list} tasks=${tasks} navigate=${navigate} onChanged=${reload} />`
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { ago, dateTime } from '/js/format.js';
import { areaLine, invitesPeople, invitesSentence } from '/js/consent-vocab.js';
import { Tabs } from '/components/Tabs.js';
import { Facts } from '/components/Facts.js';
import { Switch } from '/components/Switch.js';
import { Note } from '/components/Note.js';
import { LineList } from '/components/LineList.js';
import { Action } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { listAgentSchedules, setScheduleEnabled } from '/js/services/schedules.js';
import { machineName, whenWords } from '/views/home/agents-band.js';
import { placeWords } from '/views/home/agent-ties-parts.js';
import { HowItWorks } from '/views/agents-hub/hub-howto.js';
import { w } from '/views/agents-hub/hub-words.js';

const HOME = '/v1/home';
const yes = () => w('yes', 'Yes');
const no = () => w('no', 'No');

/** @param {{ item: any, record: any, connectors: Array<any>, tasks: Array<any>|null, navigate: (p: string) => void, onChanged: () => void }} props */
export function HubPanel({ item, record, tasks, onChanged }) {
  const [part, setPart] = useState('activity');
  const [jobs, setJobs] = useState(/** @type {any[]|null} */ (null));
  const [busy, setBusy] = useState(false);
  const name = item.name;
  const isAi = item.kind === 'ai';

  const loadJobs = useCallback(async () => {
    if (isAi) { setJobs([]); return; }
    const out = await listAgentSchedules(name).catch((err) => { swallowed('agents hub: schedules', err); return null; });
    setJobs(out?.data?.managed ?? []);
  }, [name, isAi]);
  useEffect(() => { setJobs(null); loadJobs(); }, [loadJobs]);

  const toggle = async (job) => {
    if (busy) return;
    setBusy(true);
    try { await setScheduleEnabled(job.id, !job.enabled); await loadJobs(); onChanged?.(); }
    catch (err) { swallowed('agents hub: schedule switch', err); }
    finally { setBusy(false); }
  };

  const settings = `/v1/profile?tab=agents&agent=${encodeURIComponent(name)}`;
  const page = `${HOME}?agent=${encodeURIComponent(name)}`;
  const scopes = record?.default_scopes ?? [];
  const lastFailed = (tasks ?? []).find((x) => x.status === 'failed' || x.status === 'done');

  const activity = html`
    <${Facts} tiles rows=${[
      !isAi && { k: w('panel.routines', 'Routines'),
        v: jobs === null ? '…' : jobs.length === 0 ? w('panel.noRoutines', 'None') : html`
          <${Stack} gap="tight">${jobs.map((job) => html`
            <${Switch} key=${job.id} on=${job.enabled} disabled=${busy} onToggle=${() => toggle(job)}
              label=${`${job.displayName || job.display_name || job.name || job.cron}${job.nextRunAt ? ' · ' + w('panel.next', 'next {when}').replace('{when}', dateTime(job.nextRunAt, { dateStyle: 'short', timeStyle: 'short' })) : ''}`} />`)}
          <//>`,
        sub: lastFailed?.status === 'failed'
          ? w('panel.routineFailed', 'The schedule fired, but the work failed {when}.').replace('{when}', ago(lastFailed.updatedAt))
          : undefined },
      !isAi && { k: w('panel.wakes', 'What wakes it'), v: html`
        <${Stack} gap="tight">
          <span>${w('wake.routine', 'A routine')}: ${item.schedule || (jobs ?? []).some((j) => j.enabled) ? yes() : no()}</span>
          <span>${w('wake.message', 'A message from you')}: ${item.hears_messages ? yes() : item.hears_messages === false ? no() : w('wake.unknown', 'Not known')}</span>
          <span>${w('wake.record', 'A new record in a workspace')}: ${(item.watches ?? []).length ? yes() : no()}</span>
          <span>${w('wake.task', 'A task from your AI, another agent or an app')}: ${yes()}</span>
        <//>` },
      !isAi && { k: w('panel.computer', 'Computer'),
        v: item.connector ? `${machineName(item.connector)} · ${item.connector.online ? w('panel.on', 'On') : w('panel.off', 'Not connected')}` : w('panel.noComputer', 'No computer has taken it on yet'),
        sub: item.when ? whenWords(item) : undefined,
        action: html`<${Action} small href=${page}>${w('panel.move', 'Move')}<//>` },
      isAi && { k: w('panel.seen', 'Last online'), v: item.last_seen ? ago(item.last_seen) : w('row.neverSeen', 'Not seen yet') },
    ].filter(Boolean)} />
    <${HowItWorks} item=${item} record=${record} onChanged=${onChanged} />`;

  const done = (tasks ?? []).filter((x) => x.status === 'done');
  const outputs = isAi
    ? html`<${Note} kind="quiet">${w('outputs.ai', 'What it made is in the places it wrote to: your memory, workspaces and apps.')}<//>`
    : done.length === 0
      ? html`<${Note} kind="quiet">${w('outputs.none', 'It has finished no work yet.')}<//>`
      : html`<${LineList} rows=${done.slice(0, 15).map((x) => ({
          id: x.id, name: x.title || x.id, text: ago(x.updatedAt || x.createdAt),
          href: `${HOME}?agent=${encodeURIComponent(name)}&work=${encodeURIComponent(x.id)}`,
        }))} />`;

  const links = html`
    ${item.kind === 'app' ? html`<${Note} kind="message">${w('links.appKey', 'An app or a service uses this agent\'s key to do one job. You do not talk to it; you see here what it may do.')}<//>` : null}
    <${Facts} tiles rows=${[
      { k: 'AIMEAT', v: w('links.aimeat', 'Always: memory, workspaces, tasks') },
      !isAi && { k: w('links.goes', 'Where its work goes'),
        v: item.work_goes_to ? placeWords(item.work_goes_to) : w('links.goesOwn', 'Its own memory, only you see it'),
        action: html`<${Action} small href=${page}>${w('links.change', 'Change')}<//>` },
      !isAi && (item.watches ?? []).length > 0 && { k: w('links.watches', 'Workspaces it watches'),
        v: item.watches.map((s) => s.space).join(', '), sub: w('links.watchesSub', 'A record published there gives it work.') },
      !isAi && (item.apps ?? []).length > 0 && { k: w('links.apps', 'Apps that show its work'),
        v: item.apps.map((a) => a.name || a.filename).join(', ') },
      { k: w('links.rights', 'Permissions'), v: areaLine(scopes, t),
        sub: (record?.invites_people ?? invitesPeople(scopes)) ? invitesSentence(t) : undefined,
        action: html`<${Action} small href=${settings}>${w('links.narrow', 'Narrow')}<//>` },
    ].filter(Boolean)} />
    <${Action} href=${settings}>${w('links.all', 'All its settings →')}<//>`;

  return html`
    <${Stack} gap="medium">
      <${Tabs} kind="view" tone="filter" label=${w('panel.label', 'About the agent')} value=${part} onSelect=${setPart}
        items=${[
          { value: 'activity', label: w('panel.activity', 'Activity') },
          { value: 'outputs', label: w('panel.outputs', 'Outputs') },
          { value: 'links', label: w('panel.links', 'Connections') },
        ]} />
      ${part === 'activity' ? activity : part === 'outputs' ? outputs : links}
    <//>`;
}

export default HubPanel;
