/**
 * @file public/views/agents-hub/hub-list.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The left column of the Agents page: the overview first, then every agent of the person
 *   in ONE list, whatever it is: an AI the person talks to in its own program, an agent on a computer,
 *   an agent this AIMEAT runs, the agent an app uses. Every one of them is an agent with a GAII, as the
 *   Experience Center teaches, so the list does not split them into groups
 *   (decision-agentit-sivulla-yksi-lista-ilman-lajiryhmi-rutiinit-ovat-age). A routine is not a row of
 *   its own: it belongs to the agent that runs it, on that agent's page.
 *
 *   A row says the agent's state, the problem first; where it works is the row's tooltip and the open
 *   agent's head line, since one line of a narrow list holds only one of them whole. The agents that need the
 *   person stand first, then the ones at work, then the rest by when they last did something. A
 *   search field narrows the list by name or description.
 *
 *   It draws the messenger's list (components/ConversationList.js), so the page reads as a place to
 *   talk to one's agents, as Messages is a place to talk to people.
 * @structure HubList({ items, problems, waitingCount, selected, view, pc, computers, onOpen, onOverview, onNew, onComputers })
 * @usage html`<${HubList} items=${items} problems=${byName} waitingCount=${n} selected=${name} view=${v} pc=${id} computers=${pcs}
 *          onOpen=${open} onOverview=${home} onNew=${newAgent} onComputers=${pcsView} />`
 * @version-history
 *   v3.1.1 — 2026-12-29 — An ordered computer that is being set up says so in its row.
 *   v3.1.0 — 2026-12-26 — `results`: in the new view a row shows the agent's newest result.
 *     `serverWork`: the work this AIMEAT does with no agent has a section of its own there.
 *   v3.0.2 — 2026-12-23 — A basic agent's own description is shown and found in the page's language
 *     (js/services/seeded-text.js).
 *   v3.0.1 — 2026-12-19 — The search field reads its text from the input event. It stored the event
 *     itself (SearchLine calls onInput with the event, TextField with the text), so the page failed
 *     at the first character typed. `pnpm check:find-fields` now refuses that handler.
 *   v3.0.0 — 2026-12-12 — "New agent" heads the list and the computers stand at its foot, each
 *     opening in the page's working area (canvas M1), so neither leads to another page. Only the
 *     computer pressed is lit, and the area brings its card into view.
 *   v2.0.0 — 2026-12-12 — One list with no groups; each row says where the agent works and its state
 *     with its problem first (hub-problem.js); the agents that need the person stand first.
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { ConversationList, ConversationRows, ConversationSection, ConversationRow, ConversationTools } from '/components/ConversationList.js';
import { SearchLine } from '/components/List.js';
import { Loud } from '/components/Action.js';
import { machineName } from '/views/home/agents-band.js';
import { basicAgentText } from '/js/services/seeded-text.js';
import { w, whereLine, stateLine, initialsOf, computerState } from '/views/agents-hub/hub-words.js';

/** When the agent last did something, for the order of the list. */
const lastOf = (it) => Date.parse(it.last_at || it.last_seen || '') || 0;

/**
 * @param {{ items: Array<any>, problems: Map<string, any>, waitingCount: number, selected: string|null,
 *   view?: string|null, pc?: string|null, computers?: Array<any>, serverWork?: Array<any>, work?: string|null, results?: boolean,
 *   onOpen: (name: string) => void, onOpenServer?: (id: string) => void, onOverview: () => void,
 *   onNew: () => void, onComputers: (pc: string) => void }} props
 * `pc`: the computer open in the working area (its id, or `add`), the only computer row lit.
 * `results` (the new view): an agent at rest shows its newest result on its row, not when it worked.
 * `serverWork` (the new view): the work this AIMEAT does on a clock with no agent, a section of its own
 * when there is some; `work` is the open one.
 */
export function HubList({ items, problems, waitingCount, selected, view, pc, computers, serverWork = [], work = null, onOpen, onOpenServer, onOverview, onNew, onComputers, results = false }) {
  const [serverOpen, setServerOpen] = useState(true);
  const [find, setFind] = useState('');
  const [open, setOpen] = useState(true);
  const [pcsOpen, setPcsOpen] = useState(true);
  const q = find.trim().toLowerCase();
  const shown = (q
    ? items.filter((it) => `${it.display_name} ${it.name} ${it.description || ''} ${basicAgentText(it.name, it.description) || ''}`.toLowerCase().includes(q))
    : [...items]
  ).sort((a, b) => (Number(problems.has(b.name)) - Number(problems.has(a.name)))
    || ((b.active > 0 ? 1 : 0) - (a.active > 0 ? 1 : 0))
    || (lastOf(b) - lastOf(a)));

  const overviewLine = waitingCount > 0
    ? w('overview.waiting', '{n} wait for you').replace('{n}', String(waitingCount))
    : w('overview.quiet', 'Nothing waiting');

  return html`
    <${ConversationList}>
      <${ConversationTools} count=${q ? `${shown.length} / ${items.length}` : undefined}>
        <${SearchLine} find text value=${find} onInput=${(e) => setFind(e.target.value)} placeholder=${w('find', 'Find an agent')} />
        <${Loud} control onClick=${onNew}>+ ${w('new', 'New agent')}<//>
      <//>
      <${ConversationRows}>
        <${ConversationRow} title=${w('overview.title', 'Overview')}
          preview=${overviewLine} unread=${waitingCount || undefined}
          active=${!selected && !view && !work} onOpen=${onOverview} />
      <//>
      <${ConversationSection} kind="agents" label=${w('list.label', 'Agents')} count=${items.length} unread=${problems.size}
        open=${open} onToggle=${() => setOpen(!open)}>
        ${shown.map((it) => html`
          <${ConversationRow} key=${it.name} title=${it.display_name || it.name}
            mark=${it.avatar ? { avatar: it.avatar } : { word: initialsOf(it.display_name || it.name) }}
            preview=${(results && !problems.has(it.name) && !it.stopped && !(it.active > 0) && (it.latest?.said || it.latest?.title)) || stateLine(it, problems.get(it.name))}
            unread=${problems.has(it.name) ? 1 : undefined}
            active=${selected === it.name} onOpen=${() => onOpen(it.name)}
            openLabel=${`${whereLine(it)}${it.description ? ' · ' + basicAgentText(it.name, it.description) : ''}`} />`)}
      <//>
      ${serverWork.length ? html`
        <${ConversationSection} kind="agents" label=${w('server.here', 'In this AIMEAT')} count=${serverWork.length}
          unread=${serverWork.filter((s) => s.latest?.status === 'failed').length}
          open=${serverOpen} onToggle=${() => setServerOpen(!serverOpen)}>
          ${serverWork.map((s) => html`
            <${ConversationRow} key=${s.id} title=${s.name}
              preview=${!s.enabled ? w('state.stopped', 'Stopped') : s.latest?.said || w('server.notYet', 'Not run yet')}
              unread=${s.latest?.status === 'failed' ? 1 : undefined}
              active=${work === s.id} onOpen=${() => onOpenServer?.(s.id)} />`)}
        <//>` : null}
      <${ConversationSection} kind="agents" label=${w('list.computers', 'Computers')} count=${(computers ?? []).length}
        open=${pcsOpen} onToggle=${() => setPcsOpen(!pcsOpen)}>
        ${(computers ?? []).map((c) => html`
          <${ConversationRow} key=${c.id} title=${machineName(c)}
            preview=${c.online ? w('list.pcOn', 'On') : computerState(c)}
            active=${view === 'computers' && pc === c.id} onOpen=${() => onComputers(c.id)} />`)}
        <${ConversationRow} title=${'+ ' + w('list.addPc', 'Add a computer')} active=${view === 'computers' && pc === 'add'}
          onOpen=${() => onComputers('add')} />
      <//>
    <//>`;
}

export default HubList;
