/**
 * @file public/views/agents-hub/hub-now.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The first tab of one agent in the new view of the Agents page (js/home-view.js): what
 *   the agent last gave, when it works next with the button that stops it, and a field to write to it.
 *
 *   THE RESULT COMES FIRST. `item.latest` (GET /v1/home/agents?all=1, services/home/latest-results.ts)
 *   carries the newest finished or failed task in one sentence with the page that shows it whole. An
 *   agent with a problem has the problem card above the tabs (hub-problem.js).
 *
 *   An AI the person talks to in its own program does not have this tab: it gets no tasks here, so its
 *   first tab stays the conversation, which lists what it did.
 * @structure latestWords(latest) · nextWords(item) · LatestLink({ latest, onOpen }) · HubNow({ item, work, onChanged, navigate })
 * @usage html`<${HubNow} item=${item} work=${work} onChanged=${reload} navigate=${navigate} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new view's agents page).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { ago, dateTime, dayWord, sameDay, time } from '/js/format.js';
import { Card } from '/components/Card.js';
import { TextField } from '/components/TextField.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';
import { Row, Stack } from '/components/Layout.js';
import { setAgentStopped } from '/js/services/agent-draft.js';
import { useSendToAgent } from '/views/agents-hub/hub-agent.js';
import { w } from '/views/agents-hub/hub-words.js';

/** A moment near today as "today at 9.12"; any other as its date and time. */
function momentWords(iso) {
  if (!sameDay(iso, Date.now())) return dateTime(iso, { dateStyle: 'short', timeStyle: 'short' });
  return w('now.todayAt', '{today} at {time}').replace('{today}', dayWord(0)).replace('{time}', time(iso, { timeStyle: 'short' }));
}

/** What the agent last gave, in one sentence: its own words, else the task's name. */
export const latestWords = (latest) => (latest ? latest.said || latest.title : '');

/** When the agent works next, from what starts it. */
export function nextWords(item) {
  if (item.stopped) return w('now.nextStopped', 'the agent is stopped');
  if (item.schedule?.next_run_at) return dateTime(item.schedule.next_run_at, { weekday: 'short', day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit' });
  const space = (item.watches ?? [])[0]?.space;
  if (space) return w('now.nextRecord', 'when a new record arrives in {space}').replace('{space}', space);
  if (item.hears_messages) return w('now.nextMessage', 'when you write to it');
  return w('now.nextTask', 'when you give it a task');
}

/** The way to the whole result. */
export function LatestLink({ latest, navigate, row }) {
  if (!latest?.href) return null;
  const inApp = latest.href.startsWith('/v1/');
  return html`<${Action} small row=${row} href=${latest.href}
    onClick=${inApp ? (e) => { e.preventDefault(); navigate(latest.href); } : undefined}>${
    latest.status === 'failed' ? w('now.openFailed', 'See what happened') : w('now.open', 'Open the result')}<//>`;
}

/**
 * @param {{ item: any, work: { reload: () => Promise<void> }, onChanged: () => void, navigate: (p: string) => void }} props
 */
export function HubNow({ item, work, onChanged, navigate }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const { send, sending, said, hears } = useSendToAgent(item, work, onChanged);
  const latest = item.latest;
  const failed = latest?.status === 'failed';

  const submit = () => send(text, () => setText(''));
  const toggle = async () => {
    if (busy) return;
    setBusy(true); setProblem('');
    try { await setAgentStopped(item.name, !item.stopped); onChanged?.(); }
    catch (err) { setProblem(err?.message || String(err)); }
    finally { setBusy(false); }
  };

  return html`
    <${Stack} gap="medium">
      ${latest
        ? html`<${Card} tone="framed"
            kicker=${(failed ? w('now.latestFailed', 'The latest task failed, {when}') : w('now.latest', 'Latest result, {when}')).replace('{when}', momentWords(latest.at))}
            name=${latestWords(latest)} text=${latest.said && latest.title !== latest.said ? latest.title : undefined}
            doors=${html`<${LatestLink} latest=${latest} navigate=${navigate} />`} />`
        : html`<${Card} tone="framed" kicker=${w('now.latestNone', 'Latest result')}
            name=${w('now.none', 'No results yet')} text=${w('now.noneText', 'The result shows here when the agent has done its first task.')} />`}

      <${Row} wrap justify="between" align="baseline">
        ${item.active > 0 && !item.stopped
          ? html`<${Note} kind="lead"><b>${w('state.working', 'Working now')}</b><//>`
          : html`<${Note} kind="lead"><b>${w('now.next', 'Next:')}</b> ${nextWords(item)}${item.last_at && !latest ? ` · ${w('state.last', 'Last worked {when}').replace('{when}', ago(item.last_at))}` : ''}<//>`}
        <${Action} control disabled=${busy} onClick=${toggle}>${item.stopped ? w('now.start', 'Start') : w('now.stop', 'Stop')}<//>
      <//>
      ${problem ? html`<${Note} kind="message" error>${problem}<//>` : null}

      <${Stack} gap="tight">
        <${TextField} value=${text} onInput=${setText} onEnter=${submit} disabled=${sending}
          label=${w('now.write', 'Write to the agent')}
          placeholder=${hears ? w('now.writeMessage', 'Ask or tell it something') : w('now.writeTask', 'Give it a task')}
          actions=${html`<${Action} control disabled=${sending || !text.trim()} onClick=${submit}>${w('composer.send', 'Send')}<//>`} />
        ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
      <//>
      ${item.connector ? html`<${Note} kind="hint">${w('now.pays', 'You pay for the AI with your own key: the one on the agent\'s computer or the one in your settings.')}<//>` : null}
    <//>`;
}

export default HubNow;
