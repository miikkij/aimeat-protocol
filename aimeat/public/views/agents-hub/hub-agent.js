/**
 * @file public/views/agents-hub/hub-agent.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One agent opened on the Agents page (canvas K1 and K3, 2026-12-12): its head and the
 *   conversation. The panel beside it is hub-panel.js, drawn by the page next to the list and this
 *   pane, as the canvas has it; both read the same work (hub-work.js).
 *
 *   THE CONVERSATION OF A WORKER is one thread: its tasks, each one a turn with its state and where
 *   it came from, and the messages between the person and the agent, in time order. The field under
 *   it gives work by writing: a message when the agent's definition wakes on one, else a task, and
 *   the line over the field says which, so nothing written waits for an agent that never reads it.
 *
 *   YOUR AI (kind `ai`) is talked to in its own program, so the pane shows what it did here for the
 *   person: the node's own record of its changes, never what it says about itself.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure HubAgent({ item, record, work, onChanged })
 * @usage html`<${HubAgent} item=${worker} record=${rec} work=${useAgentWork(worker)} onChanged=${reload} />`
 * @version-history
 *   v1.1.0 — 2026-12-12 — `onPanel`: on a phone the head has a door to the agent's panel, which the
 *     open pane covers there (views/home/agents-page.js decides when).
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import { useState, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { ago, dateTime } from '/js/format.js';
import { Pane, PaneHead, PaneScroll, PaneNote } from '/components/ConversationPane.js';
import { Action } from '/components/Action.js';
import { Thread, Message } from '/components/Message.js';
import { MessageComposer } from '/components/MessageComposer.js';
import { Note } from '/components/Note.js';
import { LineList } from '/components/LineList.js';
import { AgentAvatar } from '/components/AgentAvatar.js';
import { createTask } from '/js/services/agent-tasks.js';
import { sendMessage } from '/js/services/agent-messages.js';
import { w, kindLabel, taskWord, originWord } from '/views/agents-hub/hub-words.js';

const HOME = '/v1/home';
const when = (iso) => (iso ? `${dateTime(iso, { dateStyle: 'short', timeStyle: 'short' })} · ${ago(iso)}` : '');

/** Where a task came from, read from its scope rows as services/home/agent-work-feed.ts reads them. */
function originOfTask(task) {
  const names = new Set((task.scope ?? []).map((s) => s?.name));
  if (names.has('schedule')) return 'schedule';
  if (names.has('workflow-run')) return 'workflow';
  if (names.has('goal')) return 'goal';
  if (names.has('offer')) return 'offer';
  return 'person';
}

/** What the conversation of a worker holds, oldest first. */
function turnsOf(name, tasks, messages) {
  const turns = [];
  for (const t of tasks) {
    turns.push({
      key: 't-' + t.id, at: t.updatedAt || t.createdAt, mine: false, task: t,
      body: `**${t.title || t.id}**\n\n${taskWord(t.status)} · [${w('turn.open', 'Open the work')}](${HOME}?agent=${encodeURIComponent(name)}&work=${encodeURIComponent(t.id)})`,
    });
  }
  for (const m of messages) {
    turns.push({ key: 'm-' + (m.id || m.createdAt), at: m.createdAt, mine: m.direction === 'inbound', body: m.content || '', plain: m.direction !== 'outbound' });
  }
  return turns.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
}

/**
 * @param {{ item: any, record: any, work: { tasks: any[]|null, messages: any[], trail: any[]|null, reload: () => Promise<void> }, onChanged: () => void, onPanel?: () => void }} props
 */
export function HubAgent({ item, record, work, onChanged, onPanel }) {
  const name = item.name;
  const isAi = item.kind === 'ai';
  const hears = item.hears_messages !== false;
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState(/** @type {{ ok: boolean, text: string }|null} */ (null));
  const scrollRef = useRef(null);

  const send = async (_to, markdown, _files, reset) => {
    const text = String(markdown || '').trim();
    if (!text || sending) return;
    setSending(true);
    setSaid(null);
    try {
      if (hears) await sendMessage(name, text);
      else await createTask(name, { title: text.slice(0, 80), description: text });
      reset?.();
      setSaid({ ok: true, text: item.stopped
        ? w('sent.waits', 'It waits. The agent gets it when you start the agent.')
        : hears ? w('sent.message', 'Sent. The agent answers here.') : w('sent.task', 'The agent has it as a task. The result comes here.') });
      await work.reload();
      onChanged?.();
    } catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setSending(false); }
  };

  const client = record?.mcp_client || item.client;
  const subject = isAi
    ? `${kindLabel('ai')}${client ? ' · ' + client : ''}`
    : `${kindLabel(item.kind)}${item.connector?.name ? ' · ' + item.connector.name : ''}`;
  const head = html`<${PaneHead} name=${item.display_name || name} nameTitle=${record?.gaii || name} subject=${subject}
    before=${record?.avatar ? html`<${AgentAvatar} avatar=${record.avatar} size="small" />` : null}>
    ${onPanel ? html`<${Action} small onClick=${onPanel}>${w('panelDoor', 'Activity and connections')} →<//>` : null}
  <//>`;

  if (isAi) {
    const trail = work.trail;
    return html`
      <${Pane}>
        ${head}
        <${PaneScroll}>
          <${Note} kind="quiet">${w('ai.lede', 'You talk to it in its own program. Here you see what it did for you on this service.')}<//>
          ${trail === null ? null : trail.length === 0
            ? html`<${Note} kind="quiet">${w('ai.none', 'It has changed nothing here in the last 24 hours.')}<//>`
            : html`<${LineList} rows=${trail.slice(0, 30).map((e, i) => ({
                id: `${e.at}-${i}`, name: e.detail || e.action, text: `${e.target ? e.target + ' · ' : ''}${ago(e.at)}`,
                href: `${HOME}?overview=1&focus=${encodeURIComponent('agent:' + name)}`,
              }))} />`}
        <//>
      <//>`;
  }

  const tasks = work.tasks;
  return html`
    <${Pane}>
      ${head}
      <${PaneScroll}>
        <${Thread} scrollRef=${scrollRef}>
          ${tasks !== null && tasks.length === 0 && work.messages.length === 0
            ? html`<${Note} kind="quiet">${w('turn.none', 'Nothing here yet. Write below to give it work.')}<//>` : null}
          ${turnsOf(name, tasks ?? [], work.messages).map((turn) => html`
            <${Message} key=${turn.key} id=${turn.key} mine=${turn.mine}
              who=${turn.mine ? w('turn.you', 'You') : (item.display_name || name)}
              body=${turn.body} plain=${turn.plain} time=${when(turn.at)}
              marks=${turn.task ? [{ text: originWord(originOfTask(turn.task)) }] : undefined} />`)}
        <//>
      <//>
      ${said ? html`<${PaneNote}>${said.text}<//>` : null}
      <${PaneNote}>${hears
        ? w('composer.message', 'A message wakes the agent, and it answers here.')
        : w('composer.task', 'This agent does not read messages: what you write goes to it as a task.')}<//>
      <${MessageComposer} key=${'hub-' + name} recipient=${name}
        sendLabel=${hears ? w('composer.send', 'Send') : w('composer.give', 'Give the task')}
        sending=${sending} onSend=${send} draftKey=${'aimeat.agents-hub.draft.' + name} />
    <//>`;
}

export default HubAgent;
