/**
 * @file fleet-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Your agents" in Settings & Controls: everything the Agent v2 work produced, in the
 *   one place a person already goes to change things.
 *
 *   IT WAS IN THREE PLACES. The fleet was its own page behind a sidebar link that sat above the
 *   menu rather than in it; the button that makes the basic agents was inside the OLD Agents tab,
 *   which is about one agent at a time; and the two had nothing to do with each other on screen. A
 *   capability a person has to be TOLD the address of is not finished.
 *
 *   IT IS NOT A FOURTH SURFACE. Both halves are the components that already existed, mounted here:
 *   FleetView with `embedded` (the list, the credential health, the run mode, the migration) and
 *   BasicAgentsPanel (the button). /v1/fleet still resolves, so an existing link or bookmark is not
 *   broken; this is where the menu now takes you.
 *
 *   THE OLD AGENTS TAB IS UNTOUCHED. It answers "what about this one" — tags, trust, tasks, the
 *   connect flow — and every row here links into it. This one answers "which one should I look at",
 *   which is the question that had no surface at all.
 *
 *   HOW IT EXPLAINS ITSELF (.claude/rules/page-guidance.md): PageStart "fleet" under the head and
 *   the title's question mark concept.agent.
 *
 * @structure FleetTab (default) — section header, the start, the button, then the fleet
 * @usage registered in views/profile.js TABS as `fleet`, listed in the Automation group of
 *   SIDEBAR_GROUPS (landing-page.cards.js).
 * @version-history
 *   v1.7.0 — 2026-12-05 — The section "Stop all and the drill" (fleet-tab.stop-all.js) between the
 *     starter agents and the defaults (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 *   v1.6.0 — 2026-11-27 — The list is first; the offer of a new sign-in is a closed, numbered row under
 *     it (fleet-signin, from FleetView's `movable` figure). "Need attention" counts with
 *     agentNeedsAttention, the Agents page's rule.
 *   v1.5.0 — 2026-11-26 — The page leads with where things stand: a figure strip (how many agents,
 *     how many cannot sign in, how many are connected now, what they finished this week) from the
 *     counts FleetView reports, then three numbered sections with the contents rail: the agents, the
 *     two starter agents, the defaults every agent carries.
 *   v1.4.0 — 2026-11-08 — The page explains itself the designed way (.claude/rules/page-guidance.md):
 *     PageStart under the head (what the page is for, the prompt that asks one's own AI which agents
 *     have gone quiet, what follows) and the title's question mark concept.agent.
 *   v1.3.1 — 2026-09-27 — The comment names the frame the fleet takes now (css/views/fleet.css went).
 *   v1.3.0 — 2026-09-26 — The page head is SettingsPage (crumb, title, words under it), the page
 *     writes no class (page group G1a); the embedded fleet's own sheet keys on .og-fleet.
 *   v1.2.0 — 2026-09-25 — The crumb is the full trail (Settings & Controls / the menu group / the tab), as in the kit tabs (a unification).
 *   2026-09-25 — The page head is the kit's crumb trail and page head (.og-crumb, .og-mast), the look most tabs use (a unification).
 *   2026-09-13 — V1: compose page and B1 section headings from the shared poster classes.
 *   v1.1.0 — 2026-09-05 — The agent defaults (the rules every agent carries, the token budget) sit
 *     at the foot of this page. They lived on the Access page, which is about who holds a key to
 *     the account; a rule that says "always answer in Finnish" is about the agents, and this is
 *     where the agents are (design canvas "AIMEAT Pääsy-sivu", decision 9).
 *   v1.0.0 — 2026-09-03 — Initial: the Agents v2 section moves into Settings & Controls.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { FigureStrip } from '/components/FigureStrip.js';
import FleetView from '/views/fleet.js';
import BasicAgentsPanel from '/views/profile/agents/basic-agents-panel.js';
import { AgentDefaultsSection } from './agents/agent-defaults-section.js';
import { StopAllSection } from './fleet-tab.stop-all.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageStart } from '/components/PageStart.js';

export default function FleetTab({ session, showToast }) {
  // The agents' counts, which FleetView reports from its own load: the figures under the head.
  const [fig, setFig] = useState(null);
  const x = (key) => t('fleet.' + key);
  const strip = fig === null ? html`<${FigureStrip} loading=${4} />` : html`<${FigureStrip} wrap items=${[
    { key: 'agents', n: fig.agents, label: x('stripAgents'), sub: x('stripAgentsSub') },
    { key: 'problems', n: fig.problems, tone: fig.problems ? 'notice' : undefined, label: x('stripProblems'),
      sub: fig.problems ? x('stripProblemsSub') : x('allFine') },
    { key: 'connected', n: fig.connected, label: x('stripConnected'), sub: x('stripConnectedSub') },
    { key: 'week', n: fig.doneWeek, label: x('stripWeek'), sub: x('stripWeekSub') },
  ]} />`;
  // The sections in the order FleetView draws them, numbered as they are drawn: a person with no
  // agent has no list, and the starter is then the first section. The rail reads the same list.
  const sections = [
    fig?.agents === 0 ? null : { id: 'fleet-agents', label: t('profile.tabs.agents'), count: fig?.agents },
    // The offer of a new sign-in, one closed row under the list, only while some agent can get one.
    fig?.agents > 0 && fig?.movable > 0 ? { id: 'fleet-signin', label: x('migrate.rail'), count: fig.movable } : null,
    { id: 'agp-basic', label: t('profile.agents.basic.title') },
    { id: 'fleet-stop-all', label: t('agentStop.own.title') },
    { id: 'fleet-defaults', label: t('profile.access.adTitle') },
  ].filter(Boolean).map((s, i) => ({ ...s, num: String(i + 1).padStart(2, '0') }));
  const numOf = Object.fromEntries(sections.map(s => [s.id, s.num]));
  // Embedded, the fleet draws no page frame of its own: views/fleet.js wraps it in the PageFrame only
  // when it stands alone at /v1/fleet.
  return html`
    <${SettingsPage} name="fleet"
      crumb=${[t('nav.profile'), t('profile.landing.menuAutomation'), t('profile.tabs.fleet')]}
      title=${t('profile.tabs.fleet')} help="concept.agent"
      desc=${t('fleet.desc')}
      strip=${strip}
      start=${/* No `done`: the agent list is FleetView's own load, which this page does not read. */
        html`<${PageStart} id="fleet" />`}
      railTitle=${t('profile.landing.railTitle')}
      sections=${sections}
      pagesLabel=${t('profile.landing.railPages')}
      pages=${[{ tab: 'agents', label: t('profile.tabs.agents'), key: 'agents' }, { tab: 'goals', label: t('profile.tabs.goals'), key: 'goals' }]}>

      ${/* THE STARTER CARD IS A SLOT, NOT A HEADER. It sat above the fleet at first, and on a
            1280x460 screen the whole first view was an invitation to create MORE agents while
            eighteen were locked out. FleetView draws it after the agents a person has, and first
            for a person with none.

            `emphasis="secondary"`: two .btn-primary buttons, both disabled because the connector is
            down, made the page's two loudest controls the two that do nothing. The fix is which one
            leads, not what either says. The old Agents tab passes nothing and keeps its primary. */''}
      ${/* `embedded`: the section header above is this view's heading, so it does not bring its own. */''}
      <${FleetView} embedded onFigures=${setFig} listId="fleet-agents" listNum=${numOf['fleet-agents']} signinNum=${numOf['fleet-signin']}
        starter=${html`<${BasicAgentsPanel} session=${session} showToast=${showToast} emphasis="secondary" num=${numOf['agp-basic']} />`} />
      ${/* The rules every agent carries unless its own directives say otherwise, and the token budget.
            At the foot: a person comes here for the agents first, and the defaults are the one thing
            on this page that is about all of them at once. */''}
      <${StopAllSection} id="fleet-stop-all" num=${numOf['fleet-stop-all']} showToast=${showToast} />
      <${AgentDefaultsSection} id="fleet-defaults" num=${numOf['fleet-defaults']} showToast=${showToast} />
    <//>
  `;
}
