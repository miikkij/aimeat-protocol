/**
 * @file public/views/agents-hub/hub-overview.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agents page's overview (canvas J1, 2026-12-12), the first row of its list:
 *
 *   1. Waits for you: the agents whose last two tasks failed (the schedule says "success" when it
 *      fires, so nothing else says so), then the agent kinds of the home's "Waiting for you"
 *      (GET /v1/home/waiting through views/home/waiting-data.js): a proposal, a sign-in, a task
 *      that waits for the person's OK, a workflow question. A yes or a no is decided right here.
 *   2. Done and in progress: the person's newest tasks across all agents, with who did it and where
 *      the task came from (GET /v1/home/agents?all=1 `recent`).
 *   3. The doers: how many agents each group has, and what the group means.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure HubOverview({ data, waiting, items, records, navigate, onOpen })
 * @usage html`<${HubOverview} data=${hub} waiting=${waiting.data} items=${items} records=${records} navigate=${navigate} onOpen=${open} />`
 * @version-history
 *   v1.1.0 — 2026-12-12 — Waits for you also names the agents that cannot work as they are: a sign-in
 *     that ran out or runs out soon, a problem verdict, a refused permission (agentNeedsAttention, the
 *     rule the Settings page "Your agents" counts with), and links there, where the fix is.
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { ago } from '/js/format.js';
import { PageSection } from '/components/PageSection.js';
import { Note } from '/components/Note.js';
import { LineList } from '/components/LineList.js';
import { Facts } from '/components/Facts.js';
import { Action } from '/components/Action.js';
import { WaitingRows } from '/views/home/waiting-band.js';
import { agentNeedsAttention } from '/js/services/agents.js';
import { w, KIND_ORDER, kindLabel, kindMeans, taskWord, originWord } from '/views/agents-hub/hub-words.js';

/** The kinds of "Waiting for you" that are about agents. */
const AGENT_WAITS = new Set(['agent_proposal', 'agent_sign_in', 'agent_task', 'workflow_input']);

/**
 * @param {{ data: any, waiting: any, items: Array<any>, records?: Array<any>, navigate: (p: string) => void, onOpen: (name: string) => void }} props
 */
export function HubOverview({ data, waiting, items, records = [], navigate, onOpen }) {
  const recent = data?.recent ?? [];
  const failing = data?.failing ?? [];
  const byName = new Map(items.map((it) => [it.name, it]));
  const waits = { ...(waiting ?? {}), items: (waiting?.items ?? []).filter((it) => AGENT_WAITS.has(it.kind)) };
  // Stopped agents are the owner's choice, not something that waits for them.
  const stuck = records.filter((r) => !r.stopped && agentNeedsAttention(r));
  const nothing = failing.length === 0 && waits.items.length === 0 && stuck.length === 0;

  return html`
    <${PageSection} group ends title=${w('waits.title', 'Waits for you')}>
      ${nothing ? html`<${Note} kind="quiet">${w('waits.none', 'Nothing about your agents waits for you.')}<//>` : null}
      ${failing.map((name) => {
        const it = byName.get(name);
        const last = recent.find((r) => r.agent === name);
        return html`
          <${Note} key=${name} kind="message" error>
            <b>${w('waits.failingTitle', '{name} failed twice in a row').replace('{name}', it?.display_name || name)}</b>
            ${last ? ` ${last.title} · ${ago(last.updated_at)}` : ''}
            ${' '}<${Action} small onClick=${() => onOpen(name)}>${w('waits.failingOpen', 'See what happened')}<//>
          <//>`;
      })}
      ${stuck.length ? html`
        <${Note} kind="message" error>
          <b>${w('waits.stuckTitle', '{n} agents need you.').replace('{n}', String(stuck.length))}</b>${' '}
          ${w('waits.stuckText', 'Their sign-in has run out or runs out soon, or they lack a permission they need: {names}.')
            .replace('{names}', stuck.slice(0, 6).map((r) => byName.get(r.name)?.display_name || r.name).join(', ') + (stuck.length > 6 ? ' …' : ''))}
          ${' '}<${Action} small href="/v1/profile?tab=fleet">${w('waits.stuckOpen', 'Fix it in Settings →')}<//>
        <//>` : null}
      ${waits.items.length ? html`<${WaitingRows} data=${waits} navigate=${navigate} />` : null}
    <//>

    <${PageSection} group ends title=${w('feed.title', 'Done and in progress')}>
      ${recent.length === 0
        ? html`<${Note} kind="quiet">${w('feed.none', 'Your agents have not done any work yet.')}<//>`
        : html`<${LineList} rows=${recent.slice(0, 20).map((r) => ({
            id: r.id,
            name: `${r.display_name} · ${r.title}`,
            text: `${taskWord(r.status)} · ${originWord(r.origin)} · ${ago(r.updated_at)}`,
            href: `/v1/home?agents=1&a=${encodeURIComponent(r.agent)}`,
            onClick: (e) => { e?.preventDefault?.(); onOpen(r.agent); },
          }))} />`}
    <//>

    <${PageSection} group ends title=${w('doers.title', 'Your agents')}>
      <${Facts} wide rows=${KIND_ORDER.map((kind) => ({
        k: kindLabel(kind),
        v: String(items.filter((it) => it.kind === kind).length),
        sub: kindMeans(kind),
      }))} />
    <//>`;
}

export default HubOverview;
