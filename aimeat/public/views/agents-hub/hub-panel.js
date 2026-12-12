/**
 * @file public/views/agents-hub/hub-panel.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The panel beside an open agent on the Agents page (canvas L2 and L4, 2026-12-12), in
 *   three parts named by the question a person has:
 *
 *   - What it does: its routines (hub-routines.js), when it starts work (only the ways that hold),
 *     whether it starts by itself (hub-howto.js), and its computer.
 *   - Results: where its results are saved, changed here, and the work it finished.
 *   - Connections: what it can reach, one row each: this AIMEAT always, the workspace spaces it
 *     watches, the apps that show its work, what it may do; and the expert details folded under
 *     "More settings".
 *
 *   EVERYTHING IS CHANGED WHERE IT IS SHOWN. The first version sent Move, Change and Narrow to three
 *   older pages that spoke their own words and had no way back; a person stopped there. Moving to
 *   another computer and choosing where the results go now open in place. The full settings card is
 *   reached only from "More settings", which says that it opens Settings & Controls.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure HubPanel({ item, record, tasks, connectors, onChanged })
 * @usage html`<${HubPanel} item=${worker} record=${rec} tasks=${tasks} connectors=${hub.connectors} onChanged=${reload} />`
 * @version-history
 *   v2.0.0 — 2026-12-12 — The parts are What it does, Results and Connections; routines, the computer
 *     and where results are saved are changed in place; "What wakes it" with its Yes and No rows goes
 *     for the ways that hold; the words follow canvas L3.
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { ago } from '/js/format.js';
import { areaLine, invitesPeople, invitesSentence } from '/js/consent-vocab.js';
import { Tabs } from '/components/Tabs.js';
import { Facts } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { LineList } from '/components/LineList.js';
import { Choice } from '/components/Choice.js';
import { Collapsible } from '/components/Collapsible.js';
import { Code } from '/components/Mark.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { moveAgent } from '/js/services/agent-draft.js';
import { machineName } from '/views/home/agents-band.js';
import { placeWords, WorkplaceEditor } from '/views/home/agent-ties-parts.js';
import { HowItWorks } from '/views/agents-hub/hub-howto.js';
import { HubRoutines } from '/views/agents-hub/hub-routines.js';
import { w, isTalkAi } from '/views/agents-hub/hub-words.js';

/** The computer the agent works on, with the way to move it to another one in place. */
function ComputerPart({ item, connectors, onChanged }) {
  const [moving, setMoving] = useState(false);
  const others = (connectors ?? []).filter((c) => c.id !== item.connector?.id);
  const [target, setTarget] = useState((others.find((c) => c.online) ?? others[0])?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));
  const pc = item.connector;
  const seen = (connectors ?? []).find((c) => c.id === pc?.id)?.last_seen;
  const move = async () => {
    if (busy || !target) return;
    setBusy(true); setSaid(null);
    try { await moveAgent(item.name, target); setMoving(false); setSaid({ ok: true, text: w('problem.moved', 'Moved. It goes on with the work on that computer.') }); onChanged?.(); }
    catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };
  return html`
    <${Facts} tiles rows=${[{
      k: w('panel.computer', 'Computer'),
      v: pc ? machineName(pc) : w('panel.noComputer', 'No computer runs it yet'),
      state: pc ? (pc.online ? 'fine' : 'attention') : 'attention',
      sub: pc ? (pc.online ? w('panel.on', 'On now') : (seen ? w('panel.offSeen', 'Not on · last connected {when}').replace('{when}', ago(seen)) : w('panel.off', 'Not on'))) : undefined,
      action: !moving && others.length > 0 ? html`<${Action} small onClick=${() => setMoving(true)}>${w('panel.move', 'Change')}<//>` : undefined,
    }]} />
    ${moving ? html`
      <${Choice} boxed cols=${1} ariaLabel=${w('problem.moveTo', 'Move it to')} value=${target} onChange=${setTarget}
        options=${others.map((c) => ({ value: c.id, label: machineName(c), hint: c.online ? w('problem.pcOn', 'On now') : w('problem.pcOff', 'Not on') }))} />
      <${Actions}>
        <${Loud} control disabled=${busy || !target} onClick=${move}>${w('panel.moveDo', 'Move it here')}<//>
        <${Action} disabled=${busy} onClick=${() => setMoving(false)}>${w('problem.cancelMove', 'Cancel')}<//>
      <//>` : null}
    ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}`;
}

/** The ways this agent starts work that hold now, one sentence each. */
function startsOf(item, hasRoutines) {
  if (isTalkAi(item)) return [w('starts.talk', 'When you talk to it in its own program, and when it reads a task you gave it here.')];
  const out = [w('starts.task', 'When you, your AI, another agent or an app gives it a task')];
  if (hasRoutines || item.schedule) out.push(w('starts.routine', 'At the time of its routines'));
  if (item.hears_messages) out.push(w('starts.message', 'When you write to it'));
  for (const s of item.watches ?? []) out.push(w('starts.record', 'When a new record comes to {space}').replace('{space}', s.space));
  return out;
}

/** @param {{ item: any, record: any, tasks: Array<any>|null, connectors: Array<any>, onChanged: () => void }} props */
export function HubPanel({ item, record, tasks, connectors, onChanged }) {
  const [part, setPart] = useState('does');
  const [placing, setPlacing] = useState(false);
  const [more, setMore] = useState(false);
  const talk = isTalkAi(item);
  const scopes = record?.default_scopes ?? [];
  const settings = `/v1/profile?tab=agents&agent=${encodeURIComponent(item.name)}`;

  const does = html`
    ${item.description ? html`<${Note} kind="lead">${item.description}<//>` : null}
    <${SubHeading} level=${3}>${w('panel.routines', 'Routines')}<//>
    <${HubRoutines} name=${item.name} onChanged=${onChanged} />
    <${SubHeading} level=${3}>${w('panel.starts', 'When it starts work')}<//>
    <${Stack} gap="tight">${startsOf(item, !!item.schedule).map((s, i) => html`<${Note} key=${i} kind="hint">${s}<//>`)}<//>
    ${talk ? null : html`
      <${SubHeading} level=${3}>${w('how.label', 'Does it start by itself')}<//>
      <${HowItWorks} item=${item} record=${record} onChanged=${onChanged} />
      <${ComputerPart} item=${item} connectors=${connectors} onChanged=${onChanged} />`}`;

  const done = (tasks ?? []).filter((x) => x.status === 'done');
  const results = html`
    ${talk ? null : html`
      <${Facts} tiles rows=${[{
        k: w('results.saved', 'Results are saved'),
        v: item.work_goes_to ? placeWords(item.work_goes_to) : w('results.own', 'In the agent\'s own memory, only you see them'),
        action: placing ? undefined : html`<${Action} small onClick=${() => setPlacing(true)}>${w('results.change', 'Change')}<//>`,
      }]} />
      ${placing ? html`<${WorkplaceEditor} name=${item.name} current=${item.work_goes_to}
        onDone=${async () => { setPlacing(false); onChanged?.(); }} onCancel=${() => setPlacing(false)} />` : null}`}
    <${SubHeading} level=${3}>${w('results.latest', 'Latest results')}<//>
    ${talk
      ? html`<${Note} kind="quiet">${w('results.ai', 'What it made is where it wrote it: your memory, workspaces and apps. The conversation shows what it did here.')}<//>`
      : done.length === 0
        ? html`<${Note} kind="quiet">${w('results.none', 'It has finished no work yet.')}<//>`
        : html`<${LineList} rows=${done.slice(0, 15).map((x) => ({
            id: x.id, name: x.title || x.id, text: ago(x.updatedAt || x.createdAt),
            // What it produced opens on the work's own page, whose way back returns to this agent here.
            href: `/v1/home?agent=${encodeURIComponent(item.name)}&work=${encodeURIComponent(x.id)}`,
          }))} />`}`;

  const links = html`
    <${Note} kind="hint">${w('links.lede', 'What it can reach.')}<//>
    <${Facts} tiles rows=${[
      { k: 'AIMEAT', v: w('links.aimeat', 'Reads and writes your memory, workspaces and tasks'), sub: w('links.always', 'Always on') },
      ...(item.watches ?? []).map((s) => ({ k: w('links.space', 'Workspace space'), v: s.space, sub: w('links.watchesSub', 'A new record there gives it work') })),
      ...(item.apps ?? []).map((a) => ({ k: w('links.app', 'App'), v: a.name || a.filename, sub: w('links.appSub', 'Shows its work') })),
      item.kind === 'app' && { k: w('links.appKey', 'Used by an app'), v: w('links.appKeyText', 'An app uses this agent to do one job. You see here what it may do.') },
      { k: w('links.rights', 'What it may do'), v: areaLine(scopes, t),
        sub: (record?.invites_people ?? invitesPeople(scopes)) ? invitesSentence(t) : undefined },
    ].filter(Boolean)} />
    <${Collapsible} title=${w('links.more', 'More settings')} open=${more} onToggle=${() => setMore(!more)}>
      <${Stack} gap="small">
        <${Facts} rows=${[
          { k: w('links.id', 'Its identifier (GAII)'), v: html`<${Code}>${record?.gaii || item.name}<//>` },
          record?.credential?.state && { k: w('links.signin', 'Sign-in'), v: record.credential.state === 'ok' ? w('links.signinOk', 'In order') : w('links.signinAttention', 'Needs a look') },
        ].filter(Boolean)} />
        <${Action} href=${settings}>${w('links.all', 'All its settings in Settings & Controls →')}<//>
      <//>
    <//>`;

  return html`
    <${Stack} gap="medium">
      <${Tabs} kind="view" tone="filter" label=${w('panel.label', 'About the agent')} value=${part} onSelect=${setPart}
        items=${[
          { value: 'does', label: w('panel.does', 'What it does') },
          { value: 'results', label: w('panel.results', 'Results') },
          { value: 'links', label: w('panel.links', 'Connections') },
        ]} />
      ${part === 'does' ? does : part === 'results' ? results : links}
    <//>`;
}

export default HubPanel;
