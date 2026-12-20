/**
 * @file public/views/profile/agents/agent-guide.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agents page's first section, "What should an agent do?", the connector's install
 *   steps, and the examples a person with no agents starts from (guided journey P4, brief
 *   doc-mupor242l3cq).
 *
 *   WHY A CHOOSER BEFORE THE FORMS. The page offered three different things side by side (two basic
 *   agents on the person's computer, an agent of their own, and connecting the AI they already use)
 *   and nothing compared them, so the person had to know the answer before they could pick. Here the
 *   question is what the agent should do; the answer names the kind, where it runs, what it needs and
 *   who pays, and opens the one place that makes it. For a worker the second question is where it
 *   runs, because that is what decides whether anything must be installed.
 *
 *   THE CONNECTOR IS SAID, NOT ASSUMED. Until 2026-10-01 the basic agents' section said "You do not
 *   have to set anything up" and kept its button disabled until a connector ran. ConnectorSteps is the
 *   install, inline, wherever a worker on the person's computer is offered.
 *
 *   A NODE THAT TAKES NO COMPUTERS SAYS SO. With the connector tunnel off, `aimeat connect serve`
 *   is refused (an nginx 502 on orgnode.example, 2026-10-14) and no computer ever appears, so the
 *   steps ask the operator to turn it on and restart instead of showing commands that cannot work.
 * @structure AgentGuide({ session, onConnect, onNew }) · ConnectorSteps({ session, accepting? }) ·
 *   NoComputersHere({ session }) · nodeTakesComputers() · NoAgentsYet({ onPick })
 * @usage <${AgentGuide} session=${session} onConnect=${openConnect} onNew=${openNew} first />
 * @version-history
 *   v1.4.0 — 2026-12-20 — connectorInstallCommand(), the one first command both pages show.
 *     CrewaimeatNote under the commands: they connect a computer for an AI client or a program of
 *     the person's own, and the agents made here run in crewaimeat, which connects the computer itself.
 *   v1.3.2 — 2026-12-20 — ConnectorSteps' second command is `npx aimeat connect serve --http`: without
 *     --http it is a stdio MCP server for one AI client, and the computer never connected.
 *   v1.3.1 — 2026-12-04 — "Get apps →" opens Get apps on the Apps page (/v1/appcat?view=get), where
 *     an app with its own agent is installed now; it opened the Packages page.
 *   v1.3.0 — 2026-11-24 — AgentGuide takes `num`: the Agents page numbers it 02.1, a part of its
 *     "Add an agent" section (agents-tab.js v4.28.0).
 *   v1.2.0 — 2026-11-08 — The "Where agents run" fold is gone: the four places are explained in the
 *     page's question mark, concept.agent (.claude/rules/page-guidance.md: no fold hides an explanation).
 *   v1.1.0 — 2026-10-14 — ConnectorSteps shows NoComputersHere when the node's connector tunnel is
 *     off (GET /v1/agents/v2/connectors tunnel_enabled), with the setting for the operator (Jouni,
 *     2026-10-14: "ei saisi näyttää lisää tietokone jos 502 ja enable tunnel ei ole laitettu true:ksi").
 *   v1.0.0 — 2026-10-01 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { getNodeUrl } from '/js/services/auth.js';
import { Section } from '/components/Section.js';
import { Note } from '/components/Note.js';
import { Choice } from '/components/Choice.js';
import { Code } from '/components/Mark.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Stack } from '/components/Layout.js';

/** crewaimeat, the program that runs the agents made here on a computer (its README has the steps). */
export const CREWAIMEAT_REPO = 'https://github.com/miikkij/crewaimeat';

/**
 * What the two commands are for, and what runs the agents made here instead. The commands connect a
 * computer for an AI client or a program of the person's own; an agent made in AIMEAT runs in
 * crewaimeat, which connects the computer itself, with its own connector home (seen on a Linux
 * computer on 2026-12-20: the commands alone run no crew agent).
 */
export function CrewaimeatNote() {
  return html`
    <${Note} kind="quiet">${g('crewaimeat')}<//>
    <${Actions}><${Action} small href=${CREWAIMEAT_REPO} newTab>${g('crewaimeatLink')}<//><//>
  `;
}

/**
 * The first command of the two that join a computer to this AIMEAT. It asks no agent:write: that
 * word also lets the agent approve new agents by itself, and a computer joined for an AI client or a
 * program of the person's own takes on no agents made here (those run in crewaimeat, which connects
 * the computer itself). A computer asked to take one on anyway is answered COMPUTER_SCOPE_MISSING,
 * naming the agent and the word.
 */
export function connectorInstallCommand(session) {
  return `npx aimeat connect --url ${getNodeUrl()} --owner ${session?.owner ?? ''}`;
}

const g = (key, vars) => t('profile.agents.guide.' + key, vars);

let takesComputers = null;
/**
 * Whether this node takes computers at all: `tunnel_enabled` of GET /v1/agents/v2/connectors, asked
 * once per page load. A failed read answers yes, so the commands show as they did before.
 * @returns {Promise<boolean>}
 */
export function nodeTakesComputers() {
  takesComputers ??= apiGet('/v1/agents/v2/connectors')
    .then((r) => r?.data?.tunnel_enabled !== false)
    .catch((err) => { swallowed('agent-guide: tunnel state', err); return true; });
  return takesComputers;
}

/**
 * nodeTakesComputers() as a hook: null until the node answered, then true or false.
 * @returns {boolean | null}
 */
export function useTakesComputers() {
  const [takes, setTakes] = useState(/** @type {boolean | null} */ (null));
  useEffect(() => {
    let live = true;
    nodeTakesComputers().then((v) => { if (live) setTakes(v); });
    return () => { live = false; };
  }, []);
  return takes;
}

/**
 * What a person reads in place of the commands when this node takes no computers: the operator
 * must turn the tunnel on and restart, so the commands would only end in a refused connection.
 * The operator is told the setting and given the way to it.
 */
export function NoComputersHere({ session }) {
  const operator = (session?.roles || []).includes('operator');
  return html`
    <${Stack} gap="small">
      <${Note} kind="aside">${g('noTunnel')}<//>
      ${operator && html`
        <${Note} kind="lead">${g('noTunnelOperator')}<//>
        <${Actions}><${Action} small href="/v1/admin?tab=config">${g('noTunnelSettings')} →<//><//>`}
    <//>
  `;
}

/**
 * The connector's two commands, with the copy button, as section 03's developer fold shows them.
 * `accepting` is the node's answer when the caller already has it; without it the steps ask.
 */
export function ConnectorSteps({ session, accepting }) {
  const asked = useTakesComputers();
  if ((accepting ?? asked) === false) return html`<${NoComputersHere} session=${session} />`;
  const install = connectorInstallCommand(session);
  return html`
    <${Code} block>${install}<//>
    <${Code} block>npx aimeat connect serve --http<//>
    <${Actions}><${Loud} copy=${`${install}\nnpx aimeat connect serve --http`}>${t('profile.agents.copyCommand')}<//><//>
    <${CrewaimeatNote} />
  `;
}

const ANSWERS = ['ask', 'away', 'timetable', 'app'];

/** What each answer leads to: its sentence and the one door it opens. */
function Result({ answer, where, setWhere, session, onConnect, onNew }) {
  const takes = useTakesComputers();
  if (answer === 'ask') {
    return html`<${Note} kind="lead">${g('askResult')}<//>
      <${Actions}><${Loud} onClick=${onConnect}>${g('askDoor')}<//><//>`;
  }
  if (answer === 'timetable') {
    return html`<${Note} kind="lead">${g('timetableResult')}<//>
      <${Actions}><${Action} small href="/v1/profile?tab=scheduler">${g('scheduleDoor')} →<//><//>`;
  }
  if (answer === 'app') {
    return html`<${Note} kind="lead">${g('appResult')}<//>
      <${Actions}><${Action} small href="/v1/appcat?view=get">${g('appDoor')} →<//><//>`;
  }
  return html`
    <${Choice} label=${g('whereTitle')} value=${where} onChange=${setWhere} boxed cols=${2}
      options=${['machine', 'node'].map(id => ({ value: id, label: g(`where.${id}`), hint: g(`where.${id}Hint`) }))} />
    ${where === 'machine' && html`
      ${takes !== false && html`<${Note} kind="lead">${g('machineResult')}<//>`}
      <${ConnectorSteps} session=${session} accepting=${takes ?? undefined} />
      <${Actions}><${Action} small onClick=${onNew}>${g('machineDoor')} →<//><//>`}
    ${where === 'node' && html`
      <${Note} kind="lead">${g('nodeResult')}<//>
      <${Actions}><${Action} small href="/v1/profile?tab=scheduler">${g('scheduleDoor')} →<//><//>`}
  `;
}

/** Section 01: the question and the answer. Where agents run is in the page's question mark. */
export function AgentGuide({ session, onConnect, onNew, first = false, num = '01' }) {
  const [answer, setAnswer] = useState(null);
  const [where, setWhere] = useState(null);
  const pick = (v) => { setAnswer(v); setWhere(null); };
  return html`
    <${Section} id="agp-guide" num=${num} title=${g('title')} first=${first}>
      <${Note} kind="lead">${g('lead')}<//>
      <${Stack} gap="medium">
        <${Choice} ariaLabel=${g('title')} value=${answer} onChange=${pick} boxed cols=${4}
          options=${ANSWERS.map(id => ({ value: id, label: g(id), hint: g(`${id}Hint`) }))} />
        ${answer && html`<${Stack} gap="medium"><${Result} answer=${answer} where=${where} setWhere=${setWhere}
          session=${session} onConnect=${onConnect} onNew=${onNew} /><//>`}      <//>
    <//>
  `;
}

/** Three things an agent can do, for a person who has none: each fills the "agent of your own" form. */
/** The example's id → the agent's name, a machine identifier, the same in every language. */
export const EXAMPLES = { watcher: 'page-watcher', inbox: 'inbox-helper', receipts: 'receipt-sorter' };

export function NoAgentsYet({ onPick }) {
  return html`
    <${Note} kind="lead">${g('empty.lead')}<//>
    <${List} cols="name-desc-doors">
      ${Object.entries(EXAMPLES).map(([id, name]) => html`
        <${Row} key=${id}>
          <${Name}>${g(`empty.${id}.title`)}<//>
          <${Desc}>${g(`empty.${id}.purpose`)}<//>
          <${Doors}><${Action} small row onClick=${() => onPick({
            name, displayName: g(`empty.${id}.title`), purpose: g(`empty.${id}.purpose`),
          })}>${g('empty.button')}<//><//>
        <//>`)}
    <//>
  `;
}
