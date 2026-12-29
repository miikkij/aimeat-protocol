/**
 * @file public/views/agents-hub/hub-overview.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agents page's overview, the first row of its list:
 *
 *   1. Waits for you: every agent something stops (hub-problem.js: its computer is off, it does not
 *      answer, it needs a permission, its sign-in ends, it failed twice), each in the words its row
 *      uses and opening that agent, where the card says what to do; then the agent kinds of the home's
 *      "Waiting for you" (GET /v1/home/waiting through js/waiting-data.js): a proposal, a
 *      sign-in, a task that waits for the person's yes, a workflow question, decided right here.
 *   2. Done and in progress: the person's newest tasks across all agents, with who did it and where
 *      the task came from (GET /v1/home/agents?all=1 `recent`).
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure AGENT_WAITS · ActivityTable({ recent, onOpen }) · HubOverview({ data, waiting, items, problems, navigate, onOpen })
 * @usage html`<${HubOverview} data=${hub} waiting=${waiting.data} items=${items} problems=${byName} navigate=${navigate} onOpen=${open} />`
 * @version-history
 *   2026-12-29 — `sayDecided`, the page's toast, for what came of a press on a waiting row (security
 *     review portion 90).
 *   v2.1.0 — 2026-12-26 — The activity table is a component of its own, shared with the new view's
 *     first screen (hub-start.js); this overview draws the same as before.
 *   v2.0.0 — 2026-12-12 — Waits for you lists what stops each agent, in its row's words, and opens the
 *     agent instead of Settings; the per-group counts go with the groups
 *     (decision-agentit-sivulla-yksi-lista-ilman-lajiryhmi-rutiinit-ovat-age).
 *   v1.2.0 — 2026-12-12 — Done and in progress is a table (agent, task, state, from, when), so each
 *     fact stands in its own column; on a phone each row folds into one block.
 *   v1.1.0 — 2026-12-12 — Waits for you also names the agents that cannot work as they are.
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { ago } from '/js/format.js';
import { PageSection } from '/components/PageSection.js';
import { Note } from '/components/Note.js';
import { DataTable } from '/components/DataTable.js';
import { LineList } from '/components/LineList.js';
import { WaitingRows } from '/views/shared/waiting-band.js';
import { w, taskWord, originWord } from '/views/agents-hub/hub-words.js';

/** The kinds of "Waiting for you" that are about agents. */
/** A word that starts a table cell starts with a capital (the origin words are written to stand mid-line). */
const upFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export const AGENT_WAITS = new Set(['agent_proposal', 'agent_sign_in', 'agent_task', 'workflow_input']);

/**
 * The newest tasks across all agents, one row each. The new view's first screen draws it too
 * (hub-start.js).
 * @param {{ recent: Array<any>, onOpen: (name: string) => void }} props
 */
export function ActivityTable({ recent, onOpen }) {
  if (recent.length === 0) return html`<${Note} kind="quiet">${w('feed.none', 'Your agents have not done any work yet.')}<//>`;
  return html`<${DataTable} stack
    headers=${[w('feed.col.agent', 'Agent'), w('feed.col.task', 'Task'), w('feed.col.state', 'Status'), w('feed.col.from', 'Source'), w('feed.col.when', 'Date')]}
    rows=${recent.slice(0, 20).map((r) => [
      html`<a href=${`/v1/home?agents=1&a=${encodeURIComponent(r.agent)}`} onClick=${(e) => { e.preventDefault(); onOpen(r.agent); }}>${r.display_name}</a>`,
      r.title,
      taskWord(r.status),
      upFirst(originWord(r.origin)),
      { text: ago(r.updated_at), mono: true, title: r.updated_at },
    ])} />`;
}

/**
 * @param {{ data: any, waiting: any, items: Array<any>, problems: Map<string, any>, navigate: (p: string) => void, sayDecided?: (text: string, error?: boolean) => void, onOpen: (name: string) => void }} props
 */
export function HubOverview({ data, waiting, items, problems, navigate, sayDecided, onOpen }) {
  const recent = data?.recent ?? [];
  const byName = new Map(items.map((it) => [it.name, it]));
  const waits = { ...(waiting ?? {}), items: (waiting?.items ?? []).filter((it) => AGENT_WAITS.has(it.kind)) };
  const stopped = [...problems.entries()];
  const nothing = stopped.length === 0 && waits.items.length === 0;

  return html`
    <${PageSection} group ends title=${w('waits.title', 'Waits for you')}>
      ${nothing ? html`<${Note} kind="quiet">${w('waits.none', 'Nothing waiting.')}<//>` : null}
      ${stopped.length ? html`<${LineList} rows=${stopped.map(([name, p]) => ({
          id: name, name: byName.get(name)?.display_name || name, text: p.short,
          href: `/v1/home?agents=1&a=${encodeURIComponent(name)}`,
          onClick: (e) => { e?.preventDefault?.(); onOpen(name); },
        }))} />` : null}
      ${waits.items.length ? html`<${WaitingRows} data=${waits} navigate=${navigate} showToast=${sayDecided} />` : null}
    <//>

    <${PageSection} group ends title=${w('feed.title', 'Activity')}>
      <${ActivityTable} recent=${recent} onOpen=${onOpen} />
    <//>`;
}

export default HubOverview;
