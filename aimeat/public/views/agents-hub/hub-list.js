/**
 * @file public/views/agents-hub/hub-list.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The left column of the Agents page (canvas K1, 2026-12-12): the overview first, then
 *   every agent of the person in four groups (your AIs, agents, routines, agents of your apps), each
 *   group with its count and a fold. A row says in one line how the agent is: online, working, last
 *   work, stopped, or failed twice in a row, which is also the group's count of what needs the
 *   person. A search field narrows every group at once by name or description.
 *
 *   It draws the messenger's list (components/ConversationList.js), so the page reads as a place to
 *   talk to one's agents, as Messages is a place to talk to people.
 * @structure HubList({ items, failing, waitingCount, selected, onOpen, onOverview })
 * @usage html`<${HubList} items=${items} failing=${data.failing} waitingCount=${n} selected=${name} onOpen=${open} onOverview=${home} />`
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { ConversationList, ConversationRows, ConversationSection, ConversationRow, ConversationTools } from '/components/ConversationList.js';
import { SearchLine } from '/components/List.js';
import { w, KIND_ORDER, kindLabel, rowLine, initialsOf } from '/views/agents-hub/hub-words.js';

/**
 * @param {{ items: Array<any>, failing: string[], waitingCount: number, selected: string|null,
 *   onOpen: (name: string) => void, onOverview: () => void }} props
 */
export function HubList({ items, failing, waitingCount, selected, onOpen, onOverview }) {
  const [closed, setClosed] = useState(/** @type {Record<string, boolean>} */ ({}));
  const [find, setFind] = useState('');
  const failSet = new Set(failing || []);
  const q = find.trim().toLowerCase();
  const shown = q
    ? items.filter((it) => `${it.display_name} ${it.name} ${it.description || ''}`.toLowerCase().includes(q))
    : items;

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
          preview=${overviewLine} unread=${failSet.size || undefined}
          active=${!selected} onOpen=${onOverview} />
      <//>
      ${KIND_ORDER.map((kind) => {
        const group = shown.filter((it) => it.kind === kind);
        if (group.length === 0) return null;
        const needs = group.filter((it) => failSet.has(it.name)).length;
        return html`
          <${ConversationSection} key=${kind} kind="agents" label=${kindLabel(kind)} count=${group.length} unread=${needs}
            open=${!closed[kind]} onToggle=${() => setClosed((c) => ({ ...c, [kind]: !c[kind] }))}>
            ${group.map((it) => html`
              <${ConversationRow} key=${it.name} title=${it.display_name || it.name}
                mark=${it.avatar ? { avatar: it.avatar } : { word: initialsOf(it.display_name || it.name) }}
                preview=${rowLine(it, failSet.has(it.name))}
                unread=${failSet.has(it.name) ? 1 : undefined}
                active=${selected === it.name} onOpen=${() => onOpen(it.name)}
                openLabel=${it.description || it.display_name || it.name} />`)}
          <//>`;
      })}
    <//>`;
}

export default HubList;
