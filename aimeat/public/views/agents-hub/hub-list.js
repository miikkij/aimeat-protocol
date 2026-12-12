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
 * @structure HubList({ items, problems, waitingCount, selected, onOpen, onOverview })
 * @usage html`<${HubList} items=${items} problems=${byName} waitingCount=${n} selected=${name} onOpen=${open} onOverview=${home} />`
 * @version-history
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
import { w, whereLine, stateLine, initialsOf } from '/views/agents-hub/hub-words.js';

/** When the agent last did something, for the order of the list. */
const lastOf = (it) => Date.parse(it.last_at || it.last_seen || '') || 0;

/**
 * @param {{ items: Array<any>, problems: Map<string, any>, waitingCount: number, selected: string|null,
 *   onOpen: (name: string) => void, onOverview: () => void }} props
 */
export function HubList({ items, problems, waitingCount, selected, onOpen, onOverview }) {
  const [find, setFind] = useState('');
  const [open, setOpen] = useState(true);
  const q = find.trim().toLowerCase();
  const shown = (q
    ? items.filter((it) => `${it.display_name} ${it.name} ${it.description || ''}`.toLowerCase().includes(q))
    : [...items]
  ).sort((a, b) => (Number(problems.has(b.name)) - Number(problems.has(a.name)))
    || ((b.active > 0 ? 1 : 0) - (a.active > 0 ? 1 : 0))
    || (lastOf(b) - lastOf(a)));

  const overviewLine = waitingCount > 0
    ? w('overview.waiting', '{n} wait for you').replace('{n}', String(waitingCount))
    : w('overview.quiet', 'Nothing waits for you');

  return html`
    <${ConversationList}>
      <${ConversationTools} count=${q ? `${shown.length} / ${items.length}` : undefined}>
        <${SearchLine} find text value=${find} onInput=${setFind} placeholder=${w('find', 'Find an agent')} />
      <//>
      <${ConversationRows}>
        <${ConversationRow} title=${w('overview.title', 'Overview')}
          preview=${overviewLine} unread=${waitingCount || undefined}
          active=${!selected} onOpen=${onOverview} />
      <//>
      <${ConversationSection} kind="agents" label=${w('list.label', 'Agents')} count=${items.length} unread=${problems.size}
        open=${open} onToggle=${() => setOpen(!open)}>
        ${shown.map((it) => html`
          <${ConversationRow} key=${it.name} title=${it.display_name || it.name}
            mark=${it.avatar ? { avatar: it.avatar } : { word: initialsOf(it.display_name || it.name) }}
            preview=${stateLine(it, problems.get(it.name))}
            unread=${problems.has(it.name) ? 1 : undefined}
            active=${selected === it.name} onOpen=${() => onOpen(it.name)}
            openLabel=${`${whereLine(it)}${it.description ? ' · ' + it.description : ''}`} />`)}
      <//>
    <//>`;
}

export default HubList;
