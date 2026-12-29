/**
 * @file public/views/agents-hub/hub-start.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agents page's first screen in the new view (js/home-view.js): one sentence makes an
 *   agent, what waits for the person, and every agent with its newest result.
 *
 *   ONE SENTENCE, ONE CONFIRMATION. The field's sentence is drafted under the field itself
 *   (views/home/agent-new.js with `say`), as one card with "Change" and "Start". An idea either fills
 *   the field or, when this AIMEAT can do it alone, opens its own card (server-ideas.js); nothing is
 *   made before the press on the card.
 *
 *   A ROW IS THE AGENT AND ITS RESULT: its name, what it is for, the newest result in one sentence and
 *   the way to it. What stops an agent stands in the result's place, and the row opens the agent, where
 *   the problem card has the button (hub-problem.js). Work this AIMEAT does on a clock with no agent
 *   (`server_work`) is a row of the same list, because to the person both are work an AI does.
 *
 *   The activity of all agents is a fold, "Stop all agents" follows it, and the settings of all agents
 *   (the former Agent status page) open in this same page (hub-all.js).
 * @structure AskPart · inOrder(rows, problems) · HubStart(props)
 * @usage html`<${HubStart} data=${hub} waiting=${waiting.data} items=${items} problems=${byName} computers=${pcs}
 *          navigate=${navigate} onOpen=${open} onOpenServer=${openServer} onDone=${made} onServerDone=${started} onSettings=${all} />`
 * @version-history
 *   2026-12-29 — `sayDecided`, the page's toast, for what came of a press on a waiting row (security
 *     review portion 90).
 *   v1.1.0 — 2026-12-26 — The ideas this AIMEAT does by itself, and its work among the agents. The
 *     activity is a fold.
 *   v1.0.0 — 2026-12-26 — Initial (the new view's agents page).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { ago } from '/js/format.js';
import { tOr } from '/js/i18n.js';
import { Box } from '/components/Box.js';
import { TextField } from '/components/TextField.js';
import { Note } from '/components/Note.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { SubHeading } from '/components/SubHeading.js';
import { Card, CardGrid } from '/components/Card.js';
import { FoldSection } from '/components/FoldSection.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { basicAgentText } from '/js/services/seeded-text.js';
import { WaitingRows } from '/views/shared/waiting-band.js';
import AgentNewView from '/views/home/agent-new.js';
import { AGENT_WAITS, ActivityTable } from '/views/agents-hub/hub-overview.js';
import { LatestLink, latestWords } from '/views/agents-hub/hub-now.js';
import { serverLine } from '/views/agents-hub/hub-server-work.js';
import { ServerIdeaCard, ideaWords, needsWords, openIdeas, useTextAi } from '/views/agents-hub/server-ideas.js';
import { w, whereLine, stateLine, isTalkAi } from '/views/agents-hub/hub-words.js';

/** The field, the card of what it drafted or of the idea that was taken, and the ideas. */
function AskPart({ computers, serverWork, ideasOpen, navigate, onDone, onServerDone }) {
  const [text, setText] = useState('');
  const [asked, setAsked] = useState('');
  const [taken, setTaken] = useState(/** @type {any} */ (null));
  const [problem, setProblem] = useState('');
  const [showIdeas, setShowIdeas] = useState(ideasOpen);
  const ai = useTextAi();
  const ideas = openIdeas(serverWork);

  const ask = () => {
    const wanted = text.trim();
    if (wanted.length < 10) { setProblem(tOr('home.agentNew.tooShort', 'Say a little more: what should the agent do, and with what?')); return; }
    setProblem(''); setTaken(null);
    setAsked(wanted);
  };
  const take = (idea) => {
    setAsked(''); setProblem(''); setShowIdeas(false);
    if (idea.source) setTaken(idea); else { setTaken(null); setText(ideaWords(idea).say); }
  };
  const back = () => { setTaken(null); setShowIdeas(true); };

  return html`
    <${Box} name=${w('start.title', 'What do you want the agent to do?')}>
      <${Stack} gap="small">
        <${TextField} value=${text} onInput=${setText} onEnter=${ask} ariaLabel=${w('start.title', 'What do you want the agent to do?')}
          placeholder=${w('start.placeholder', 'Record the orders that arrive. Ask me when a price differs from the contract.')}
          actions=${html`<${Loud} control onClick=${ask}>${tOr('home.agentNew.show', 'Show the agent')}<//>`} />
        <${Note} kind="hint">${computers.length
          ? w('start.where', 'The agent works on your own computer when the computer is on.')
          : w('start.whereNone', 'The agent works on your own computer when the computer is on. You have not connected a computer yet; you can do it after you make the agent.')}<//>
        ${problem ? html`<${Note} kind="message" error>${problem}<//>` : null}
        ${asked ? html`<${AgentNewView} key=${asked} say=${asked} navigate=${navigate} embedded onDone=${onDone} onBack=${() => setAsked('')} />` : null}
        ${taken ? html`<${ServerIdeaCard} key=${taken.id} idea=${taken} ai=${ai} navigate=${navigate} onCancel=${back} onDone=${(id) => { setTaken(null); onServerDone(id); }} />` : null}
        ${!showIdeas && !asked && !taken ? html`<${Actions}><${Action} small onClick=${() => setShowIdeas(true)}>${w('start.ideas', 'Show ideas')}<//><//>` : null}
      <//>
    <//>
    ${showIdeas && !asked && !taken ? html`
      <${Stack} gap="small" above="medium">
        <${SubHeading} level=${3}>${w('start.ideasTitle', 'Ideas')}<//>
        <${CardGrid} cols="fit">
          ${ideas.map((idea) => {
            const words = ideaWords(idea);
            return html`<${Card} key=${idea.id} tone="framed" name=${words.name} text=${words.gets}
              meta=${needsWords(idea, ai)} onOpen=${() => take(idea)} openLabel=${tOr('home.ideas.useThis', 'Use')} />`;
          })}
        <//>
      <//>` : null}`;
}

/** The rows that need the person first, then the ones at work, then by the newest result or work. */
function inOrder(rows, problems) {
  const lastOf = (it) => Date.parse(it.latest?.at || it.last_at || it.last_seen || '') || 0;
  const needs = (it) => Number(it.server ? it.latest?.status === 'failed' : problems.has(it.name));
  return [...rows].sort((a, b) => (needs(b) - needs(a))
    || (Number(!a.server && isTalkAi(a)) - Number(!b.server && isTalkAi(b)))
    || ((b.active > 0 ? 1 : 0) - (a.active > 0 ? 1 : 0))
    || (lastOf(b) - lastOf(a)));
}

/** What a result's time line says: when, and that the run failed. */
const whenLine = (latest) => (latest ? `${latest.status === 'failed' ? w('task.failed', 'Failed') + ' · ' : ''}${ago(latest.at)}` : undefined);

/** Work of this AIMEAT as a row of the list. */
function ServerRow({ work, onOpen }) {
  return html`
    <${Row}>
      <${Name} onOpen=${onOpen} meta=${serverLine(work)}>${work.name}<//>
      <${Desc} sub=${whenLine(work.latest)}>${work.latest?.said || w('server.notYet', 'Not run yet')}<//>
      <${Doors}>${work.latest ? html`<${Action} small row onClick=${onOpen}>${work.latest.status === 'failed' ? w('now.openFailed', 'See what happened') : w('now.open', 'Open the result')}<//>` : null}<//>
    <//>`;
}

/**
 * @param {{ data: any, waiting: any, items: Array<any>, problems: Map<string, any>, computers: Array<any>,
 *   navigate: (p: string) => void, sayDecided?: (text: string, error?: boolean) => void,
 *   onOpen: (name: string) => void, onOpenServer: (id: string) => void,
 *   onDone: (name: string) => void, onServerDone: (id: string) => void, onSettings: () => void }} props
 */
export function HubStart({ data, waiting, items, problems, computers, navigate, sayDecided, onOpen, onOpenServer, onDone, onServerDone, onSettings }) {
  const [activity, setActivity] = useState(false);
  const recent = data?.recent ?? [];
  const serverWork = data?.server_work ?? [];
  const waits = { ...(waiting ?? {}), items: (waiting?.items ?? []).filter((it) => AGENT_WAITS.has(it.kind)) };
  const workers = items.filter((it) => !isTalkAi(it));
  const rows = inOrder([...items, ...serverWork.map((s) => ({ ...s, server: true }))], problems);

  return html`
    <${AskPart} computers=${computers} serverWork=${serverWork} ideasOpen=${workers.length + serverWork.length === 0}
      navigate=${navigate} onDone=${onDone} onServerDone=${onServerDone} />

    ${waits.items.length ? html`
      <${PageSection} group ends title=${w('waits.title', 'Waits for you')}>
        <${WaitingRows} data=${waits} navigate=${navigate} showToast=${sayDecided} stacked quiet />
      <//>` : null}

    <${PageSection} group ends title=${w('start.yours', 'Your agents')}>
      <${List} cols="name-desc-doors" empty=${w('start.noAgents', 'You have no agents yet. Write above what the first one should do.')}
        rows=${rows} render=${(it) => {
          if (it.server) return html`<${ServerRow} key=${it.id} work=${it} onOpen=${() => onOpenServer(it.id)} />`;
          const problem = problems.get(it.name);
          const said = latestWords(it.latest);
          return html`
            <${Row} key=${it.name}>
              <${Name} onOpen=${() => onOpen(it.name)} desc=${basicAgentText(it.name, it.description) || undefined} meta=${whereLine(it)}>${it.display_name || it.name}<//>
              <${Desc} sub=${problem ? undefined : whenLine(it.latest)}>${problem ? problem.short : (said || stateLine(it, null))}<//>
              <${Doors}>${problem
                ? html`<${Action} small row onClick=${() => onOpen(it.name)}>${w('start.fix', 'Fix')}<//>`
                : it.latest?.href ? html`<${LatestLink} latest=${it.latest} navigate=${navigate} row />` : null}<//>
            <//>`;
        }} />
      ${items.length ? html`<${Stack} above="small"><${Actions}><${Action} small onClick=${onSettings}>${w('all.open', 'Settings and sign-ins of all agents')}<//><//><//>` : null}
    <//>

    <${FoldSection} title=${w('feed.title', 'Activity')} open=${activity} onToggle=${() => setActivity(!activity)}>
      <${ActivityTable} recent=${recent} onOpen=${onOpen} />
    <//>`;
}

export default HubStart;
