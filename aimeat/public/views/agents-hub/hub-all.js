/**
 * @file public/views/agents-hub/hub-all.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings that are about all agents at once, on the Agents page of the new view
 *   (js/home-view.js): every agent's sign-in and run mode, the basic agents, "Stop all agents" and
 *   the defaults every agent starts with. They are the parts of the Settings page "Agent status"
 *   (views/profile/fleet-tab.js), drawn from the same components, so the current view's page and this
 *   one never differ in what they do.
 *
 *   A person with no agent sees the basic agents without the commands that start a computer's
 *   program: connecting a computer is a view of this page (view=computers), and the way there is said.
 * @structure HubAll({ session, computers, onComputers, onOpen, showToast })
 * @usage html`<${HubAll} session=${session} computers=${pcs} onComputers=${addPc} onOpen=${open} showToast=${toast} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new view's agents page).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { Pane, PaneHead, PaneScroll } from '/components/ConversationPane.js';
import { Note } from '/components/Note.js';
import { Action, Actions } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import FleetView from '/views/fleet.js';
import BasicAgentsPanel from '/views/profile/agents/basic-agents-panel.js';
import { AgentDefaultsSection } from '/views/profile/agents/agent-defaults-section.js';
import { StopAllSection } from '/views/profile/fleet-tab.stop-all.js';
import { w } from '/views/agents-hub/hub-words.js';

/**
 * @param {{ session: any, computers: Array<any>, onComputers: () => void, onOpen: (name: string) => void, showToast: (text: string, isError?: boolean) => void }} props
 */
export function HubAll({ session, computers, onComputers, onOpen, showToast }) {
  const starter = computers.length
    ? html`<${BasicAgentsPanel} session=${session} showToast=${showToast} emphasis="secondary" num="" />`
    : html`
      <${Stack} gap="small">
        <${Note} kind="lead">${w('all.noComputer', 'An agent needs a computer to work on. Connect one first; after that you can add the basic agents here.')}<//>
        <${Actions}><${Action} control onClick=${onComputers}>${w('list.addPc', 'Add a computer')}<//><//>
      <//>`;
  return html`
    <${Pane}>
      <${PaneHead} name=${w('all.title', 'All agents')} subject=${w('all.sub', 'Sign-ins, basic agents, stopping and defaults')} />
      <${PaneScroll}>
        <${FleetView} embedded listId="fleet-agents" starter=${starter} onOpenAgent=${onOpen} />
        <${StopAllSection} id="fleet-stop-all" showToast=${showToast} />
        <${AgentDefaultsSection} id="fleet-defaults" showToast=${showToast} />
      <//>
    <//>`;
}

export default HubAll;
