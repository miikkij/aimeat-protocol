/**
 * @file public/views/agents-hub/hub-panel.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three tabs of one agent's working area on the Agents page (canvas M1, 2026-12-12),
 *   each a part that hub-area.js places in its own wide tab:
 *
 *   - Results: where its results are saved, changed here, and the work it finished.
 *   - Connections: what it can reach, one row each: this AIMEAT always, the workspace spaces it
 *     watches, the apps that show its work, what it may do.
 *   - Settings: when it starts work (only the ways that hold), whether it starts by itself
 *     (hub-howto.js), its computer, changed here, and its identifier with the way to all its
 *     settings in Settings & Controls, which says that it opens that page.
 *
 *   EVERYTHING IS CHANGED WHERE IT IS SHOWN. The first version sent Move, Change and Narrow to three
 *   older pages that spoke their own words and had no way back. The routines tab is hub-routines.js.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure ResultsPart({ item, tasks, onChanged }) · LinksPart({ item, record }) · SettingsPart({ item, record, connectors, onChanged })
 * @usage html`<${ResultsPart} item=${item} tasks=${work.tasks} onChanged=${reload} />`
 * @version-history
 *   v3.3.1 — 2026-12-29 — An agent on an ordered computer that is being set up says so.
 *   v3.3.0 — 2026-12-13 — "When it starts work" names the agent's webhook URL when one is on, for an
 *     AI you talk to as well (wish-agentit-sivu-agentin-her-tysosoite-push-osoite-n-kyy-ja-aset).
 *   v3.2.0 — 2026-12-13 — Settings shows its identities in other systems (hub-identities.js) and how
 *     its computer starts it; Connections shows how well it uses AIMEAT (hub-capability.js). An app's
 *     key is told by `used_by_app`, the page kinds being gone. Settings also shows where to wake it
 *     (hub-wake.js, wish-agentit-sivu-agentin-her-tysosoite-push-osoite-n-kyy-ja-aset), and its
 *     sign-in says its state and what to do (hub-words.js signInWords) in place of "Needs a look".
 *   v3.1.0 — 2026-12-12 — Its identity, whether it starts by itself and where its results are saved
 *     explain themselves (concept.agent_identity, agent.self_start, agent.results_place).
 *   v3.0.0 — 2026-12-12 — The narrow panel beside the conversation goes: its parts are tabs of the
 *     wide working area (canvas M1), Settings holding how the agent starts, its computer and its
 *     identifier.
 *   v2.0.0 — 2026-12-12 — The parts are What it does, Results and Connections; routines, the computer
 *     and where results are saved are changed in place.
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { ago } from '/js/format.js';
import { areaLine, invitesPeople, invitesSentence } from '/js/consent-vocab.js';
import { Facts } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { HelpLabel } from '/components/HelpTip.js';
import { LineList } from '/components/LineList.js';
import { Choice } from '/components/Choice.js';
import { Code, Mark } from '/components/Mark.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { moveAgent } from '/js/services/agent-draft.js';
import { machineName, settingUp } from '/views/home/agents-band.js';
import { placeWords, WorkplaceEditor } from '/views/home/agent-ties-parts.js';
import { HowItWorks } from '/views/agents-hub/hub-howto.js';
import { w, isTalkAi, signInWords, computerState } from '/views/agents-hub/hub-words.js';
import { HubIdentities } from '/views/agents-hub/hub-identities.js';
import { HubWake } from '/views/agents-hub/hub-wake.js';
import { HubCapability } from '/views/agents-hub/hub-capability.js';

/** The computer the agent works on, with the way to move it to another one in place. */
function ComputerPart({ item, connectors, onChanged }) {
  const [moving, setMoving] = useState(false);
  const others = (connectors ?? []).filter((c) => c.id !== item.connector?.id);
  const [target, setTarget] = useState((others.find((c) => c.online) ?? others[0])?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));
  const pc = item.connector;
  const row = (connectors ?? []).find((c) => c.id === pc?.id);
  const seen = row?.last_seen;
  const move = async () => {
    if (busy || !target) return;
    setBusy(true); setSaid(null);
    try { await moveAgent(item.name, target); setMoving(false); setSaid({ ok: true, text: w('problem.moved', 'Moved. The agent goes on with the work on the new computer.') }); onChanged?.(); }
    catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };
  return html`
    <${Facts} rows=${[{
      k: w('panel.computer', 'Computer'),
      v: pc ? machineName(pc) : w('panel.noComputer', 'No computer yet'),
      state: pc ? (pc.online ? 'fine' : 'attention') : 'attention',
      sub: settingUp(row) ? computerState(row) : pc ? (pc.online ? w('panel.on', 'On now') : (seen ? w('panel.offSeen', 'Not on · last connected {when}').replace('{when}', ago(seen)) : w('panel.off', 'Not on'))) : undefined,
      action: !moving && others.length > 0 ? html`<${Action} small onClick=${() => setMoving(true)}>${w('panel.move', 'Change')}<//>` : undefined,
    }, item.run_mode && {
      k: w('panel.runMode', 'Startup'),
      v: item.run_mode === 'resident' ? w('panel.resident', 'Always running on the computer') : w('panel.spawn', 'On the computer when work arrives'),
    }].filter(Boolean)} />
    ${moving ? html`
      <${Choice} boxed cols=${2} ariaLabel=${w('problem.moveTo', 'Move to computer')} value=${target} onChange=${setTarget}
        options=${others.map((c) => ({ value: c.id, label: machineName(c), hint: computerState(c) }))} />
      <${Actions}>
        <${Loud} control disabled=${busy || !target} onClick=${move}>${w('panel.moveDo', 'Move here')}<//>
        <${Action} disabled=${busy} onClick=${() => setMoving(false)}>${w('problem.cancelMove', 'Cancel')}<//>
      <//>` : null}
    ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}`;
}

/** The ways this agent starts work that hold now, one sentence each. */
function startsOf(item) {
  const hook = item.webhook && item.webhook.state !== 'off'
    ? w('starts.webhook', 'When this service sends a task or a message to its webhook URL ({host})').replace('{host}', item.webhook.host)
    : null;
  if (isTalkAi(item)) return [w('starts.talk', 'A conversation in the agent\'s own program, or a task given here when the agent reads it'), hook].filter(Boolean);
  const out = [w('starts.task', 'A task from you, your AI, another agent or an app')];
  if (hook) out.push(hook);
  if (item.schedule) out.push(w('starts.routine', 'The timetable of the routines'));
  if (item.hears_messages) out.push(w('starts.message', 'A message from you'));
  for (const s of item.watches ?? []) out.push(w('starts.record', 'A new record in {space}').replace('{space}', s.space));
  return out;
}

/** @param {{ item: any, tasks: Array<any>|null, onChanged: () => void }} props */
export function ResultsPart({ item, tasks, onChanged }) {
  const [placing, setPlacing] = useState(false);
  const talk = isTalkAi(item);
  const done = (tasks ?? []).filter((x) => x.status === 'done');
  return html`
    <${Stack} gap="medium">
      ${talk ? null : html`
        <${Facts} rows=${[{
          k: html`<${HelpLabel} term="agent.results_place">${w('results.saved', 'Data location')}<//>`,
          v: item.work_goes_to ? placeWords(item.work_goes_to) : w('results.own', 'The agent\'s own memory, which only you see'),
          action: placing ? undefined : html`<${Action} small onClick=${() => setPlacing(true)}>${w('results.change', 'Change')}<//>`,
        }]} />
        ${placing ? html`<${WorkplaceEditor} name=${item.name} current=${item.work_goes_to}
          onDone=${async () => { setPlacing(false); onChanged?.(); }} onCancel=${() => setPlacing(false)} />` : null}`}
      <${SubHeading} level=${3}>${w('results.latest', 'Latest results')}<//>
      ${talk
        ? html`<${Note} kind="quiet">${w('results.ai', 'The AI\'s results are where the AI wrote them: in your memory, workspaces and apps. The conversation shows what the AI did in AIMEAT.')}<//>`
        : done.length === 0
          ? html`<${Note} kind="quiet">${w('results.none', 'No results yet.')}<//>`
          : html`<${LineList} rows=${done.slice(0, 20).map((x) => ({
              id: x.id, name: x.title || x.id,
              text: `${x.completionMessage ? x.completionMessage.split('\n')[0].slice(0, 140) + ' · ' : ''}${ago(x.updatedAt || x.createdAt)}`,
            }))} />`}
    <//>`;
}

/** @param {{ item: any, record: any }} props */
export function LinksPart({ item, record }) {
  const scopes = record?.default_scopes ?? [];
  return html`
    <${Stack} gap="medium">
      <${Note} kind="hint">${w('links.lede', 'The data and apps available to the agent.')}<//>
      <${Facts} rows=${[
        { k: 'AIMEAT', v: w('links.aimeat', 'Read and write access to your memory, workspaces and tasks'), sub: w('links.always', 'Always on') },
        ...(item.watches ?? []).map((s) => ({ k: w('links.space', 'Record space'), v: s.space, sub: w('links.watchesSub', 'Each new record becomes a task for the agent') })),
        ...(item.apps ?? []).map((a) => ({ k: w('links.app', 'App'), v: a.name || a.filename, sub: w('links.appSub', 'Shows the agent\'s work') })),
        item.used_by_app && { k: w('links.appKey', 'Used by an app'), v: w('links.appKeyText', 'An app uses this agent to do one job. You see here what it may do.') },
        { k: w('links.rights', 'Permission'), v: areaLine(scopes, t),
          sub: (record?.invites_people ?? invitesPeople(scopes)) ? invitesSentence(t) : undefined },
      ].filter(Boolean)} />
      <${HubCapability} item=${item} />
    <//>`;
}

/** @param {{ item: any, record: any, connectors: Array<any>, onChanged: () => void }} props */
export function SettingsPart({ item, record, connectors, onChanged }) {
  const talk = isTalkAi(item);
  const settings = `/v1/profile?tab=agents&agent=${encodeURIComponent(item.name)}`;
  const signIn = signInWords(record?.credential);
  return html`
    <${Stack} gap="medium">
      <${SubHeading} level=${3}>${w('panel.starts', 'Triggers')}<//>
      <${Stack} gap="tight">${startsOf(item).map((s, i) => html`<${Note} key=${i} kind="hint">${s}<//>`)}<//>
      ${talk ? null : html`
        <${SubHeading} level=${3}><${HelpLabel} term="agent.self_start">${w('how.label', 'Run mode')}<//><//>
        <${HowItWorks} item=${item} record=${record} onChanged=${onChanged} />
        <${ComputerPart} item=${item} connectors=${connectors} onChanged=${onChanged} />`}
      <${Facts} rows=${[
        { k: html`<${HelpLabel} term="concept.agent_identity">${w('links.id', 'Agent ID')}<//>`, v: html`<${Code}>${record?.gaii || item.name}<//>` },
        signIn && { k: html`<${HelpLabel} term="agent.signin">${w('links.signin', 'Sign-in')}<//>`,
          v: signIn.tone ? html`<${Mark} kind="status" tone=${signIn.tone}>${signIn.text}<//>` : signIn.text, sub: signIn.todo ?? undefined },
      ].filter(Boolean)} />
      <${HubWake} item=${item} record=${record} onChanged=${onChanged} />
      <${HubIdentities} item=${item} />
      <${Actions}><${Action} href=${settings}>${w('links.all', 'All its settings in Settings & Controls →')}<//><//>
    <//>`;
}
