/**
 * @file public/js/waiting-data.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One read of what waits for the signed-in person (GET /v1/home/waiting, the answer an
 *   AI reads with aimeat_home_waiting), shared by every part that shows it: the home's "Waiting for
 *   you" band, the count on the top bar's Home link, the count on the side menu's way home and the
 *   counts on the side menu's rows. They all read the same cache entry (surface/shared-read.js), so a
 *   page asks the node once, and they never disagree. The read repeats when the live stream says an
 *   agent, a message, a question, an organism or an open item changed; nothing polls.
 *
 *   `total` is what needs a yes, a no or words from the person (the groups decide and answer);
 *   `unread` is the unread messages, which the node counts apart because a thread that waits for an
 *   answer is already in `total`. `byTab` says on which Settings & Controls page each kind is acted
 *   on, for the kinds whose address is one page: an agent's proposal and an agent's sign-in
 *   (agents, the two the Agents page itself counts as waiting), an invitation, a team's waiting
 *   records, an organism's approvals and a request to join one (organisms), a request to publish (notifications) and a workflow's question (workflows).
 *   A message is answered in Messages, whose row has its own unread count.
 * @structure WAITING_MAX · WAITING_DOMAINS · waitingKey(max) · waitingPath(max) · useWaiting(on) · waitingByTab(data)
 * @usage const waiting = useWaiting(!!session); // waiting.total, waiting.unread, waiting.byTab.agents
 * @version-history
 *   2026-12-27 — Moved from views/home/ (folder boundaries).
 *   v1.7.0 — 2026-12-25 — A post that waits on a connected account, or its answer, reads the list again
 *     (live domain `connections`; security review, decisions of portions 53 and 54).
 *   v1.6.0 — 2026-12-24 — Work between teams counts on the Organisms row.
 *   v1.5.0 — 2026-12-24 — What a lead decides between a unit and its teams counts on the Organisms row.
 *   v1.4.0 — 2026-12-24 — What the person's AI proposes to a team of theirs counts on the Organisms row
 *     (live domain `team-proposals`).
 *   v1.3.0 — 2026-12-23 — A shared matter that needs the person counts on the Shared matters row, and
 *     a change to one (live domain `matters`) reads the list again.
 *   v1.2.0 — 2026-12-02 — An agent's task that waits for the person's OK counts on the Agents row, and a
 *     change to a task (live domain `agent-tasks`) reads the list again.
 *   v1.1.0 — 2026-11-26 — useWaiting also gives the whole answer (`data`), which the Settings overview
 *     lists; an organism's approvals and a request to join one count on the Organisms row.
 *   v1.0.0 — 2026-11-26 — Initial: the home band's read under a shared name, so the top bar and the
 *     side menu show the same numbers from the same request.
 */
import { useShared } from '/js/shared-read.js';

/** How many rows the home band lists by default; the counts cover everything whatever the limit. */
export const WAITING_MAX = 12;

/** The live-update domains that can change what waits. */
export const WAITING_DOMAINS = ['agents', 'agent-tasks', 'messages', 'help', 'matters', 'learned-rules', 'team-proposals', 'organisms', 'memory', 'open-items', 'work', 'connections'];

export const waitingKey = (max = WAITING_MAX) => `home-waiting|${max}`;
export const waitingPath = (max = WAITING_MAX) => `/v1/home/waiting?limit=${max}`;

/** The Settings & Controls page a kind is acted on, for the kinds whose address is one page. */
const TAB_OF_KIND = {
  agent_proposal: 'agents',
  agent_sign_in: 'agents',
  agent_task: 'agents',
  invitation: 'organisms',
  team: 'organisms',
  approval: 'organisms',
  join_request: 'organisms',
  publish_request: 'notifications',
  workflow_input: 'workflows',
  matter: 'matters',
  learned_rule: 'learned-rules',
  team_proposal: 'organisms',
  team_unit: 'organisms',
  team_handover: 'organisms',
};

/**
 * How many things wait on each Settings & Controls page: { agents: 2, organisms: 1 }.
 * @param {{ by_kind?: Record<string, number> } | null | undefined} data the answer of GET /v1/home/waiting
 * @returns {Record<string, number>}
 */
export function waitingByTab(data) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const [kind, n] of Object.entries(data?.by_kind || {})) {
    const tab = TAB_OF_KIND[kind];
    if (tab && typeof n === 'number' && n > 0) out[tab] = (out[tab] || 0) + n;
  }
  return out;
}

/**
 * What waits for the signed-in person. `on` false asks nothing (nobody is signed in).
 * @param {boolean} on
 * @returns {{ ready: boolean, total: number, unread: number, byTab: Record<string, number>, data: any }}
 */
export function useWaiting(on) {
  const { data, ready } = useShared(waitingKey(), on ? waitingPath() : '', WAITING_DOMAINS);
  return {
    ready,
    // The whole answer, for a part that lists the rows (the Settings overview).
    data: data ?? null,
    total: Number(data?.total) || 0,
    unread: Number(data?.by_kind?.unread) || 0,
    byTab: waitingByTab(data),
  };
}
