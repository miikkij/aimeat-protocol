/**
 * @file public/views/agents-hub/hub-problem.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What stops an agent, said first and with the way out (canvas L1, 2026-12-12).
 *
 *   PROBLEM FIRST. A state word alone ("Stuck") told the person nothing: the node marks a task stalled
 *   when its agent has been quiet for a while, and the reason, such as its computer being off, was on
 *   no page. problemOf() reads the reason from what the page already has (the agent's computer, its
 *   open tasks, its sign-in, the permissions the node refused it, two failed tasks) and HubProblem
 *   says it in one sentence with two or three buttons that do the thing here: move the agent to
 *   another computer, give the task again, cancel it, allow the permission. Nothing opens another page.
 *
 *   The same problem gives the short words of the agent's row in the list (problem.short).
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure problemOf(item, record, tasks, failing, connectors) · HubProblem({ item, record, problem, connectors, onChanged })
 * @usage const problem = problemOf(item, record, work.tasks, failing, hub.connectors);
 *   html`<${HubProblem} item=${item} record=${record} problem=${problem} connectors=${hub.connectors} onChanged=${reload} />`
 * @version-history
 *   2026-12-29 — A computer the operator runs for the account has no steps for the person: the page says who keeps it
 *     on, what the operator wrote about it, and that the agent goes on by itself.
 *   2026-12-29 — An agent whose computer is off, or that has none and no key, waits for a computer also when it
 *     had already taken the work.
 *   v1.3.1 — 2026-12-20 — The server step names `npx aimeat connect serve --http`, which connects the computer.
 *   v1.3.0 — 2026-12-13 — An agent with no computer whose webhook URL is on is not told it needs a
 *     computer: the program behind the webhook gets its work
 *     (wish-agentit-sivu-agentin-her-tysosoite-push-osoite-n-kyy-ja-aset).
 *   v1.2.0 — 2026-12-13 — An app's key is told by `used_by_app` (the page kinds are gone). The ended
 *     sign-in says what to do from signInWords; it no longer claims every agent renews its sign-in.
 *   v1.1.0 — 2026-12-12 — A computer that is off is a matter of bringing it back (canvas M2): three
 *     steps and a line that waits for the computer, which the live stream clears; moving the agent
 *     and cancelling the task are under "Other ways". An agent with no computer offers "Add a
 *     computer" in the working area.
 *   v1.0.0 — 2026-12-12 — Initial (decision-agentit-sivulla-yksi-lista-ilman-lajiryhmi-rutiinit-ovat-age, canvas L1).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { ago } from '/js/format.js';
import { areaLine } from '/js/consent-vocab.js';
import { Box } from '/components/Box.js';
import { Note } from '/components/Note.js';
import { Choice } from '/components/Choice.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { StepList } from '/components/StepList.js';
import { updateAgentScopes } from '/js/services/agents.js';
import { createTask, deleteTask } from '/js/services/agent-tasks.js';
import { moveAgent } from '/js/services/agent-draft.js';
import { machineName, settingUp } from '/views/home/agents-band.js';
import { w, isTalkAi, signInWords, computerState } from '/views/agents-hub/hub-words.js';

/** The sign-in states (GET /v1/agents?include=credentials) in which the agent cannot sign in at all. */
const ENDED = new Set(['dead', 'unreadable']);

/** The open task a problem is about: one the agent stopped on, else one that waits to be picked up. */
const openTaskOf = (tasks) => (tasks ?? []).find((x) => x.status === 'stalled')
  ?? (tasks ?? []).find((x) => x.status === 'queued') ?? null;

/**
 * What stops this agent, or null. The first that holds wins, in the order a person can act on it.
 * @returns {null | { kind: string, short: string, title: string, text: string, task?: any, needed?: string[], pc?: string, hosted?: { notice: string | null } | null }}
 */
export function problemOf(item, record, tasks, failing, connectors) {
  if (!item || item.stopped) return null;
  const name = item.display_name || item.name;
  const task = openTaskOf(tasks);
  const waiting = task ? 1 : (item.queued || 0);
  const refusal = (record?.refusals ?? [])[0];
  if (refusal?.needed?.length) {
    return { kind: 'permission', needed: refusal.needed,
      short: w('problem.permission.short', 'Waits for you: it needs a permission'),
      title: w('problem.permission.title', '{name} needs a permission').replace('{name}', name),
      text: w('problem.permission.text', 'It tried to do something it may not do yet: {what}. Allow it, and it goes on with the work.')
        .replace('{what}', areaLine(refusal.needed, t)) };
  }
  // A sign-in that has ended is a problem. One that ends soon is said on the Settings tab with what to
  // do (hub-words.js signInWords), and "never" is an agent whose computer has not picked it up yet,
  // which the computer rows below say. Only an agent with its own key renews its sign-in itself.
  const signInEnded = ENDED.has(record?.credential?.state);
  const signin = signInEnded ? { kind: 'signin',
    short: w('problem.signin.shortEnded', 'Cannot start: its sign-in has ended'),
    title: w('problem.signin.titleEnded', '{name} cannot sign in').replace('{name}', name),
    text: signInWords(record.credential)?.todo ?? '' } : null;
  if (isTalkAi(item) || item.used_by_app) return signin;
  // A computer that is off comes first: the agent can renew nothing while it is off.
  // Work it had already taken stands still too, so "working now" would be wrong of it.
  const held = waiting || item.active || 0;
  if (item.connector && !item.connector.online && held > 0) {
    const pc = (connectors ?? []).find((c) => c.id === item.connector.id);
    return { kind: 'computer', task, pc: machineName(item.connector), hosted: pc?.hosted ?? null,
      short: w('problem.computer.short', 'Waits for its computer {pc}').replace('{pc}', machineName(item.connector)),
      title: w('problem.computer.title', '{name} waits for its computer').replace('{name}', name),
      text: (settingUp(pc) ? w('problem.computer.settingUp', '{name} works on the computer {pc}, which is still being set up.')
        : w('problem.computer.text', '{name} works on the computer {pc}, and that computer is not on.')).replace('{name}', name).replace('{pc}', machineName(item.connector))
        + (pc?.last_seen && !settingUp(pc) ? ' ' + w('problem.computer.seen', 'It was last connected {when}.').replace('{when}', ago(pc.last_seen)) : '')
        + ' ' + w('problem.waiting', '{n} tasks wait.').replace('{n}', String(held)) };
  }
  // An agent its webhook URL wakes needs no computer: the outside program that runs it gets the work.
  const wokenByWebhook = item.webhook && item.webhook.state !== 'off';
  // An agent with no key yet works nowhere, so work it had taken before stands still too. One that has a key
  // and no computer can run in a program of its own, so its taken work goes on.
  const still = item.has_key === false ? held : waiting;
  if (!item.connector && still > 0 && !wokenByWebhook) {
    return { kind: 'nocomputer', task,
      short: w('problem.nocomputer.short', 'Cannot start: no computer'),
      title: w('problem.nocomputer.title', '{name} needs a computer').replace('{name}', name),
      text: w('problem.nocomputer.text', 'The agent has no computer yet.') + ' ' + w('problem.waiting', '{n} tasks wait.').replace('{n}', String(still)) };
  }
  if (signin) return signin;
  if (task?.status === 'stalled') {
    return { kind: 'quiet', task,
      short: w('problem.quiet.short', 'Stalled: the agent does not answer'),
      title: w('problem.quiet.title', '{name} does not answer').replace('{name}', name),
      text: w('problem.quiet.text', 'The computer is on, but the agent has reported nothing about the task. The last report came {when}. The agent may have stopped.')
        .replace('{when}', ago(task.lastEventAt || task.updatedAt || task.createdAt)) };
  }
  if (failing) {
    const last = (tasks ?? []).find((x) => x.status === 'failed');
    return { kind: 'failed', task: last,
      short: w('problem.failed.short', 'Failed twice in a row'),
      title: w('problem.failed.title', '{name} failed twice in a row').replace('{name}', name),
      text: last ? w('problem.failed.text', 'The last one: "{task}", {when}.').replace('{task}', last.title || last.id).replace('{when}', ago(last.updatedAt || last.createdAt)) : '' };
  }
  return null;
}

/**
 * @param {{ item: any, record: any, problem: any, connectors: Array<any>, onChanged: () => void, onAddComputer?: () => void }} props
 */
export function HubProblem({ item, record, problem, connectors, onChanged, onAddComputer }) {
  const [moving, setMoving] = useState(false);
  const [other, setOther] = useState(false);
  const others = (connectors ?? []).filter((c) => c.id !== item.connector?.id);
  const [target, setTarget] = useState((others.find((c) => c.online) ?? others[0])?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));
  if (!problem) return null;
  const name = item.name;
  const task = problem.task;

  const act = async (fn, okText) => {
    if (busy) return;
    setBusy(true); setSaid(null);
    try { await fn(); setSaid({ ok: true, text: okText }); setMoving(false); onChanged?.(); }
    catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };
  const move = () => act(() => moveAgent(name, target), w('problem.moved', 'Moved. The agent goes on with the work on the new computer.'));
  const cancel = () => act(() => deleteTask(name, task.id), w('problem.cancelled', 'The task is cancelled.'));
  const again = () => act(() => createTask(name, { title: task.title || '', description: task.description || task.title || '' }),
    w('problem.again', 'The task is queued again. It starts when the agent is free.'));
  const allow = () => act(() => updateAgentScopes(name, [...new Set([...(record?.default_scopes ?? []), ...problem.needed])]),
    w('problem.allowed', 'Allowed. The agent goes on with the work.'));

  const canMove = problem.kind === 'computer' || problem.kind === 'nocomputer';
  // A computer that is off: the first way is to bring that computer back, so the agent works where it
  // belongs. Moving it, or cancelling the task, is under "Other ways".
  if (problem.kind === 'computer') {
    return html`
      <${Box} tone="waiting" name=${problem.title}>
        <${Stack} gap="small">
          <${Note} kind="lead">${problem.text}<//>
          ${problem.hosted ? html`
            <${Note}>${w('problem.hosted.text', 'The people who run this server keep that computer on, so you do nothing on it. When it connects, the agent goes on with its task by itself.')}<//>
            ${problem.hosted.notice ? html`<${Note} kind="state" tone="attention">${problem.hosted.notice}<//>` : null}` : html`
            <${StepList} steps=${[
              w('problem.step1', 'Switch on the computer {pc}.').replace('{pc}', problem.pc),
              w('problem.step2', 'Open the AIMEAT Agency app on it, or on a server run "npx aimeat connect serve --http".'),
              w('problem.step3', 'This view updates by itself when the computer connects, and the agent goes on with the task it was given.'),
            ]} />`}
          <${Note} kind="state" tone="attention">${w('problem.waitingFor', 'Waiting for {pc} to connect…').replace('{pc}', problem.pc)}<//>
          ${other ? html`
            ${moving ? html`
              <${Choice} boxed cols=${1} ariaLabel=${w('problem.moveTo', 'Move to computer')} value=${target} onChange=${setTarget}
                options=${others.map((c) => ({ value: c.id, label: machineName(c), hint: computerState(c) }))} />
              <${Actions}>
                <${Loud} control disabled=${busy || !target} onClick=${move}>${w('problem.moveDo', 'Move and go on')}<//>
                <${Action} disabled=${busy} onClick=${() => setMoving(false)}>${w('problem.cancelMove', 'Cancel')}<//>
              <//>` : html`
              <${Note} kind="hint">${w('problem.otherLede', 'Only when that computer is no longer in use:')}<//>
              <${Actions}>
                ${others.length > 0 ? html`<${Action} onClick=${() => setMoving(true)}>${w('problem.move', 'Move to another computer')}<//>` : null}
                ${task ? html`<${Action} disabled=${busy} onClick=${cancel}>${w('problem.cancel', 'Cancel the task')}<//>` : null}
              <//>`}` : html`
            <${Actions}><${Action} small onClick=${() => setOther(true)}>${w('problem.other', 'Other options')}<//><//>`}
          ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
        <//>
      <//>`;
  }
  return html`
    <${Box} tone="attention" name=${problem.title}>
      <${Stack} gap="small">
        <${Note} kind="lead">${problem.text}<//>
        ${problem.kind === 'nocomputer' && onAddComputer && !moving ? html`<${Actions}><${Loud} control onClick=${onAddComputer}>${w('problem.addComputer', 'Add a computer')}<//><//>` : null}
        ${moving ? html`
          <${Choice} boxed cols=${1} ariaLabel=${w('problem.moveTo', 'Move to computer')} value=${target} onChange=${setTarget}
            options=${others.map((c) => ({ value: c.id, label: machineName(c), hint: computerState(c) }))} />
          <${Actions}>
            <${Loud} control disabled=${busy || !target} onClick=${move}>${w('problem.moveDo', 'Move and go on')}<//>
            <${Action} disabled=${busy} onClick=${() => setMoving(false)}>${w('problem.cancelMove', 'Cancel')}<//>
          <//>` : html`
          <${Actions}>
            ${canMove && others.length > 0 ? html`<${Action} onClick=${() => setMoving(true)}>${w('problem.moveExisting', 'Choose from your computers')}<//>` : null}
            ${problem.kind === 'permission' ? html`<${Loud} control disabled=${busy} onClick=${allow}>${w('problem.allow', 'Allow')}<//>` : null}
            ${(problem.kind === 'quiet' || problem.kind === 'failed') && task ? html`<${Loud} control disabled=${busy} onClick=${again}>${w('problem.againDo', 'Retry the task')}<//>` : null}
            ${task && problem.kind !== 'failed' ? html`<${Action} disabled=${busy} onClick=${cancel}>${w('problem.cancel', 'Cancel the task')}<//>` : null}
          <//>`}
        ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
      <//>
    <//>`;
}

export default HubProblem;
