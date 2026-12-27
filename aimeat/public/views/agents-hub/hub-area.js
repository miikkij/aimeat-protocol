/**
 * @file public/views/agents-hub/hub-area.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One agent in the Agents page's large working area (canvas M1 and M2, 2026-12-12): its
 *   head (name, what it does, where it works, its state), what stops it (hub-problem.js), and five
 *   tabs across the whole width: Conversation, Routines, Results, Connections, Settings.
 *
 *   ONE PLACE. Every tab changes its own things in place; no button leads to another page. The way to
 *   all its settings in Settings & Controls is the only exit, on the Settings tab, and says so.
 *
 *   THE TABS KEEP WHAT WAS DONE IN THEM. Every tab stays mounted (TabPanel `hidden`), so a routine form
 *   half filled in is still there when the person comes back from another tab. Which tab is open is
 *   in the address (`t=`), so the browser's Back returns to it.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure AREA_TABS · firstTab(item, focus) · HubArea({ item, record, work, problem, connectors, tab, onTab, onChanged, onAddComputer, focus, navigate })
 * @usage html`<${HubArea} item=${item} record=${rec} work=${work} problem=${p} connectors=${list} tab=${t} onTab=${setTab} onChanged=${reload} onAddComputer=${addPc} />`
 * @version-history
 *   v1.3.0 — 2026-12-26 — In the new view a worker opens on "Now" (hub-now.js), before the five tabs.
 *   v1.2.1 — 2026-12-23 — A basic agent's own description is shown in the page's language (js/services/seeded-text.js).
 *   v1.2.0 — 2026-12-13 — The subject ends with how well it uses AIMEAT (capabilityWord).
 *   v1.1.0 — 2026-12-12 — The head's mark is one short word (needs you, working now, stopped) and
 *     the state line leads the subject, so a phone shows the agent's whole name.
 *   v1.0.0 — 2026-12-12 — Initial (canvas M1 and M2, decision-agentit-sivulla-yksi-lista-ilman-lajiryhmi-rutiinit-ovat-age).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { Pane, PaneHead, PaneScroll } from '/components/ConversationPane.js';
import { Tabs, TabPanel } from '/components/Tabs.js';
import { Mark } from '/components/Mark.js';
import { AgentAvatar } from '/components/AgentAvatar.js';
import { HubProblem } from '/views/agents-hub/hub-problem.js';
import { ConversationBody, ConversationComposer } from '/views/agents-hub/hub-agent.js';
import { HubRoutines } from '/views/agents-hub/hub-routines.js';
import { ResultsPart, LinksPart, SettingsPart } from '/views/agents-hub/hub-panel.js';
import { howItWorks } from '/views/agents-hub/hub-howto.js';
import { basicAgentText } from '/js/services/seeded-text.js';
import { HubNow } from '/views/agents-hub/hub-now.js';
import { w, whereLine, stateLine, capabilityWord, isTalkAi } from '/views/agents-hub/hub-words.js';

/** The tabs of one agent, in their order. */
export const AREA_TABS = ['talk', 'routines', 'results', 'links', 'settings'];
/** The new view's tabs: a worker opens on what it last gave (hub-now.js). */
const NOW_TABS = ['now', ...AREA_TABS];

/** The tab an agent opens on when the address names none. */
export const firstTab = (item, focus) => (focus && !isTalkAi(item) ? 'now' : 'talk');

/** Whether it starts by itself, in the head's words. */
function startWord(item, record) {
  const how = howItWorks(item, record);
  if (how === 'self') return w('head.self', 'starts automatically');
  if (how === 'ask') return w('head.ask', 'starts after approval');
  if (how === 'stopped') return w('head.stopped', 'stopped');
  return '';
}

/**
 * @param {{ item: any, record: any, work: any, problem: any, connectors: Array<any>, tab: string,
 *   onTab: (t: string) => void, onChanged: () => void, onAddComputer?: () => void, focus?: boolean, navigate?: (p: string) => void }} props
 * `focus`: the new view (js/home-view.js), where a worker's first tab is hub-now.js.
 */
export function HubArea({ item, record, work, problem, connectors, tab, onTab, onChanged, onAddComputer, focus = false, navigate }) {
  const first = firstTab(item, focus);
  const tabs = first === 'now' ? NOW_TABS : AREA_TABS;
  const open = tabs.includes(tab) ? tab : first;
  const reload = () => { work.reload(); onChanged?.(); };
  // The head's mark is one short word, so the name keeps its room on a phone; the whole state line
  // leads the line under the name, and a problem is said in full by its card just below.
  const mark = problem ? w('head.needs', 'Waiting for you')
    : item.stopped ? w('state.stopped', 'Stopped')
      : item.active > 0 ? w('state.working', 'Working now') : '';
  const subject = [problem ? '' : stateLine(item, null), basicAgentText(item.name, item.description),
    whereLine({ ...item, client: record?.mcp_client || item.client }), startWord(item, record), capabilityWord(item)]
    .filter(Boolean).join(' · ');
  const label = (t) => w(`tab.${t}`, { now: 'Now', talk: 'Conversation', routines: 'Routines', results: 'Results', links: 'Connections', settings: 'Settings' }[t]);
  return html`
    <${Pane}>
      <${PaneHead} name=${item.display_name || item.name} nameTitle=${record?.gaii || item.name} subject=${subject}
        before=${record?.avatar ? html`<${AgentAvatar} avatar=${record.avatar} size="small" />` : null}>
        ${mark ? html`<${Mark} kind="status" tone=${problem ? 'attention' : 'fine'}>${mark}<//>` : null}
      <//>
      <${Tabs} kind="view" label=${w('area.label', 'About {name}').replace('{name}', item.display_name || item.name)} value=${open} onSelect=${onTab}
        items=${tabs.map((t) => ({ value: t, label: label(t) }))} />
      <${PaneScroll}>
        <${HubProblem} item=${item} record=${record} problem=${problem} connectors=${connectors} onChanged=${reload} onAddComputer=${onAddComputer} />
        ${tabs.includes('now') ? html`<${TabPanel} value="now" label=${label('now')} hidden=${open !== 'now'}>
          <${HubNow} item=${item} work=${work} onChanged=${reload} navigate=${navigate} />
        <//>` : null}
        <${TabPanel} value="talk" label=${label('talk')} hidden=${open !== 'talk'}>
          <${ConversationBody} item=${item} work=${work} problem=${problem} active=${open === 'talk'} />
        <//>
        <${TabPanel} value="routines" label=${label('routines')} hidden=${open !== 'routines'}>
          <${HubRoutines} name=${item.name} onChanged=${onChanged} />
        <//>
        <${TabPanel} value="results" label=${label('results')} hidden=${open !== 'results'}>
          <${ResultsPart} item=${item} tasks=${work.tasks} onChanged=${reload} />
        <//>
        <${TabPanel} value="links" label=${label('links')} hidden=${open !== 'links'}>
          <${LinksPart} item=${item} record=${record} />
        <//>
        <${TabPanel} value="settings" label=${label('settings')} hidden=${open !== 'settings'}>
          <${SettingsPart} item=${item} record=${record} connectors=${connectors} onChanged=${reload} />
        <//>
      <//>
      ${open === 'talk' ? html`<${ConversationComposer} item=${item} work=${work} onChanged=${onChanged} />` : null}
    <//>`;
}

export default HubArea;
