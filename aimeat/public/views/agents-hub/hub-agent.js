/**
 * @file public/views/agents-hub/hub-agent.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Conversation tab of one agent on the Agents page (canvas M1, 2026-12-12): the
 *   thread, and under the working area the field that gives the agent work. The area around it, with
 *   the head, what stops the agent and the other tabs, is hub-area.js.
 *
 *   THE CONVERSATION OF A WORKER is one thread: its tasks, each one a turn with what it asks, its
 *   state and where it came from, and the messages between the person and the agent, in time order.
 *   The field gives work by writing: a message when the agent's definition wakes on one, else a task,
 *   and the line over the field says which, so nothing written waits for an agent that never reads it.
 *
 *   AN AI THE PERSON TALKS TO in its own program shows what it did here for the person: the node's
 *   own record of its changes, never what it says about itself.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure ConversationBody({ item, work, problem }) · useSendToAgent(item, work, onChanged) · ConversationComposer({ item, work, onChanged })
 * @usage html`<${PaneScroll}><${ConversationBody} item=${item} work=${work} problem=${p} /><//>
 *          <${ConversationComposer} item=${item} work=${work} onChanged=${reload} />`
 * @version-history
 *   v3.3.0 — 2026-12-26 — The sending is a hook of its own (useSendToAgent), shared with the new
 *     view's first tab (hub-now.js); the conversation's field works as before.
 *   v3.2.0 — 2026-12-13 — An AI's trail lines are in the person's language (hub-words.js trailLine),
 *     not the server's English phrase.
 *   v3.1.0 — 2026-12-12 — The conversation opens at its newest turn and follows a new one, as
 *     Messages does; an agent with a problem keeps its problem card in view instead.
 *   v3.0.0 — 2026-12-12 — Split into the thread and the field, which the working area (hub-area.js)
 *     places around its tabs (canvas M1); a task that waits for its computer says so.
 *   v2.0.0 — 2026-12-12 — What stops the agent stands over the conversation; a task is shown by what
 *     it asks and its state, with no link to the old work page; "Write a task" for an agent that reads
 *     no messages.
 *   v1.1.0 — 2026-12-12 — `onPanel` on a phone.
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import { useState, useRef, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { ago, dateTime } from '/js/format.js';
import { PaneNote } from '/components/ConversationPane.js';
import { Thread, Message } from '/components/Message.js';
import { MessageComposer } from '/components/MessageComposer.js';
import { Note } from '/components/Note.js';
import { LineList } from '/components/LineList.js';
import { createTask } from '/js/services/agent-tasks.js';
import { taskTitle, taskDescription } from '../profile/task-words.js';
import { sendMessage } from '/js/services/agent-messages.js';
import { w, isTalkAi, taskWord, originWord, trailLine } from '/views/agents-hub/hub-words.js';

const when = (iso) => (iso ? `${dateTime(iso, { dateStyle: 'short', timeStyle: 'short' })} · ${ago(iso)}` : '');

/** Where a task came from, read from its scope rows as services/home/internal/agent-work-feed.ts reads them. */
function originOfTask(task) {
  const names = new Set((task.scope ?? []).map((s) => s?.name));
  if (names.has('schedule')) return 'schedule';
  if (names.has('workflow-run')) return 'workflow';
  if (names.has('goal')) return 'goal';
  if (names.has('offer')) return 'offer';
  return 'person';
}

/** What the conversation of a worker holds, oldest first. A task its computer holds up says so. */
function turnsOf(tasks, messages, problem) {
  const turns = [];
  const waitsForPc = problem && (problem.kind === 'computer' || problem.kind === 'nocomputer');
  for (const t of tasks) {
    // What the task asks, then its state. The title is often the agent's own name (a routine or a
    // proposal named it so), so the description is shown when there is one.
    const asks = t.description && t.description !== t.title ? taskDescription(t.description) : (taskTitle(t.title) || t.id);
    const open = t.status === 'queued' || t.status === 'stalled';
    const state = waitsForPc && open ? w('task.waitsPc', 'Waits for its computer') : taskWord(t.status);
    const result = t.status === 'done' && t.completionMessage ? `\n\n${t.completionMessage}` : '';
    turns.push({ key: 't-' + t.id, at: t.updatedAt || t.createdAt, mine: false, task: t, body: `${asks}\n\n**${state}**${result}` });
  }
  for (const m of messages) {
    turns.push({ key: 'm-' + (m.id || m.createdAt), at: m.createdAt, mine: m.direction === 'inbound', body: m.content || '', plain: m.direction !== 'outbound' });
  }
  return turns.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
}

/**
 * @param {{ item: any, work: { tasks: any[]|null, messages: any[], trail: any[]|null }, problem?: any, active?: boolean }} props
 * `active`: the conversation's tab is the one shown, so it may move the working area's scroll.
 */
export function ConversationBody({ item, work, problem, active = true }) {
  const scrollRef = useRef(null);
  const name = item.name;
  const turns = isTalkAi(item) ? [] : turnsOf(work.tasks ?? [], work.messages, problem);
  const last = turns[turns.length - 1];
  const lastSign = last ? `${last.key}:${String(last.body).length}` : '';
  const lastMine = !!last?.mine;
  const hasProblem = !!problem;
  const seen = useRef(/** @type {{ name: string|null, sign: string, active: boolean, problem: boolean }} */ ({ name: null, sign: '', active: false, problem: false }));
  // The newest turn is at the foot, as in Messages: the conversation opens there, and a new turn or
  // a result arriving follows it when the person was already near the foot or just gave the task.
  // An agent with a problem keeps the problem card in view, so nothing moves then.
  useEffect(() => {
    const el = scrollRef.current;
    const box = el?.closest('.conversation-pane-scroll') || el;
    // Nothing is counted as seen until the turns have loaded, so the first drawn list opens at its foot.
    if (!box || !lastSign) return;
    const before = seen.current;
    seen.current = { name, sign: lastSign, active, problem: hasProblem };
    if (!active) return;
    // The problem can become known a moment after the turns (the open agent's own tasks load
    // second), so the card is brought back into view when it appears.
    if (hasProblem) { if (!before.problem || before.name !== name) box.scrollTop = 0; return; }
    // A problem that went away counts as opening: the turns drawn with it may have been the
    // previous agent's, still loaded while this one's were read.
    const opened = before.name !== name || !before.active || before.problem;
    const grew = before.sign !== lastSign;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 200;
    if (opened || (grew && (near || lastMine))) box.scrollTop = box.scrollHeight;
  }, [name, lastSign, lastMine, active, hasProblem]);
  if (isTalkAi(item)) {
    const trail = work.trail;
    return html`
      <${Note} kind="quiet">${w('ai.lede', 'You talk to this AI in its own program. This page shows what it did for you.')}<//>
      ${trail === null ? null : trail.length === 0
        ? html`<${Note} kind="quiet">${w('ai.none', 'No changes in the last 24 hours.')}<//>`
        : html`<${LineList} rows=${trail.slice(0, 30).map((e, i) => ({
            id: `${e.at}-${i}`, name: trailLine(e), text: `${e.target ? e.target + ' · ' : ''}${ago(e.at)}`,
          }))} />`}`;
  }
  const tasks = work.tasks;
  return html`
    <${Thread} scrollRef=${scrollRef}>
      ${tasks !== null && tasks.length === 0 && work.messages.length === 0
        ? html`<${Note} kind="quiet">${w('turn.none', 'No messages yet. Write below to give the agent work.')}<//>` : null}
      ${turns.map((turn) => html`
        <${Message} key=${turn.key} id=${turn.key} mine=${turn.mine}
          who=${turn.mine ? w('turn.you', 'You') : (item.display_name || name)}
          body=${turn.body} plain=${turn.plain} time=${when(turn.at)}
          marks=${turn.task ? [{ text: originWord(originOfTask(turn.task)) }] : undefined} />`)}
    <//>`;
}

/**
 * Giving the agent work by writing: a message when its definition wakes on one, else a task. Used by
 * the conversation's field and by the new view's first tab (hub-now.js).
 * @param {any} item
 * @param {{ reload: () => Promise<void> }} work
 * @param {(() => void)|undefined} onChanged
 */
export function useSendToAgent(item, work, onChanged) {
  const name = item.name;
  const hears = item.hears_messages !== false;
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState(/** @type {{ ok: boolean, text: string }|null} */ (null));
  const send = async (written, reset) => {
    const text = String(written || '').trim();
    if (!text || sending) return;
    setSending(true);
    setSaid(null);
    try {
      if (hears) await sendMessage(name, text);
      else await createTask(name, { title: text.slice(0, 80), description: text });
      reset?.();
      setSaid({ ok: true, text: item.stopped
        ? w('sent.waits', 'Your text waits. The agent gets it when you start the agent.')
        : hears ? w('sent.message', 'Sent. The agent answers here.') : w('sent.task', 'Sent as a task. The result shows here.') });
      await work.reload();
      onChanged?.();
    } catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setSending(false); }
  };
  return { send, sending, said, hears };
}

/**
 * The field that gives the agent work, with the line that says what it does. Nothing for an AI the
 * person talks to in its own program.
 * @param {{ item: any, work: { reload: () => Promise<void> }, onChanged?: () => void }} props
 */
export function ConversationComposer({ item, work, onChanged }) {
  const name = item.name;
  const { send, sending, said, hears } = useSendToAgent(item, work, onChanged);
  if (isTalkAi(item)) return null;

  return html`
    ${said ? html`<${PaneNote}>${said.text}<//>` : null}
    <${PaneNote}>${hears
      ? w('composer.message', 'A message starts the agent, and the agent answers here.')
      : w('composer.task', 'This agent does not read messages: what you write goes to it as a task.')}<//>
    <${MessageComposer} key=${'hub-' + name} recipient=${name}
      placeholder=${hears ? undefined : w('composer.taskPlaceholder', 'Write a task for {name}').replace('{name}', item.display_name || name)}
      sendLabel=${hears ? w('composer.send', 'Send') : w('composer.give', 'Send task')}
      sending=${sending} onSend=${(_to, markdown, _files, reset) => send(markdown, reset)}
      draftKey=${'aimeat.agents-hub.draft.' + name} />`;
}
