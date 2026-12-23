/**
 * @file public/views/home/machines-matrix.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which agent runs on which computer, as one table: a row per agent and a column per
 *   computer. The cell of the computer an agent runs on says so; every other cell moves the agent
 *   there with one press (POST /v1/agents/v2/agents/{name}/move). A computer that is not connected
 *   takes only an agent that still waits for a computer, as the node allows. Drawn by the computers
 *   view (views/home/machines.js) when there are two computers or more, so one agent is moved
 *   without moving all of a computer's agents.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure AgentComputerMatrix({ machines, onChanged })
 * @usage html`<${AgentComputerMatrix} machines=${list} onChanged=${reload} />`
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-ja-tietokoneet-matriisissa-agentin-siirto-yhdell-pai).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { DataTable } from '/components/DataTable.js';
import { Action } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { moveAgent } from '/js/services/agent-draft.js';
import { machineName } from '/views/home/agents-band.js';

const html = htm.bind(h);
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const m = (key, fallback) => tr('home.machines.matrix.' + key, fallback);

/**
 * Every agent held on or waiting for one of the computers, once, with the computer it is on.
 * @param {Array<any>} machines
 * @returns {Array<{ name: string, on: string, waits: boolean }>}
 */
function agentsOf(machines) {
  const out = new Map();
  for (const c of machines) {
    for (const name of c.agents ?? []) out.set(name, { name, on: c.id, waits: false });
    for (const name of c.waiting ?? []) if (!out.has(name)) out.set(name, { name, on: c.id, waits: true });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** @param {{ machines: Array<any>, onChanged: () => void }} props */
export function AgentComputerMatrix({ machines, onChanged }) {
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));
  const agents = agentsOf(machines);
  if (agents.length === 0) return null;

  const move = async (agent, target) => {
    if (busy) return;
    setBusy(agent.name); setSaid(null);
    try {
      await moveAgent(agent.name, target.id);
      setSaid({ ok: true, text: m('moved', '{name} now runs on {pc}.').replace('{name}', agent.name).replace('{pc}', machineName(target)) });
      onChanged();
    } catch (err) {
      setSaid({ ok: false, text: err?.message || String(err) });
    } finally { setBusy(''); }
  };

  const cell = (agent, c) => {
    if (agent.on === c.id) {
      return agent.waits
        ? html`<${Mark} kind="status" tone="attention">${m('waits', 'Waits for this computer')}<//>`
        : html`<${Mark} kind="status" tone="fine">✓ ${m('here', 'Runs here')}<//>`;
    }
    const allowed = c.online || agent.waits;
    return html`<${Action} small disabled=${!allowed || !!busy}
      title=${allowed ? undefined : m('offHint', 'This computer is not connected. Only an agent that still waits for its computer can be moved here.')}
      onClick=${() => move(agent, c)}>${busy === agent.name ? m('moving', 'Moving…') : m('move', 'Move here')}<//>`;
  };

  return html`
    <${DataTable} stack
      headers=${[m('agent', 'Agent'), ...machines.map((c) => `${machineName(c)}${c.online ? '' : ` · ${m('off', 'not connected')}`}`)]}
      rows=${agents.map((a) => [
        html`<a href=${`/v1/home?agents=1&a=${encodeURIComponent(a.name)}`}>${a.name}</a>`,
        ...machines.map((c) => cell(a, c)),
      ])} />
    ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}`;
}

export default AgentComputerMatrix;
