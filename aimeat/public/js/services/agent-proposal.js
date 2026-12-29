/**
 * @file public/js/services/agent-proposal.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A waiting agent proposal on the lists where a person approves it: what its row says
 *   before the press, what the approval sends, and what the answer says after it. One copy, so the
 *   home's agents block, Settings > Agents and the waiting list say one thing in the same words. No
 *   markup.
 *
 *   THE ROW SAYS WHAT THE APPROVAL DOES. An approval makes the schedule the proposal names
 *   (services/schedule/proposal-schedule.ts) and gives the permissions in `holds`
 *   (services/agent/proposals.ts approvalPreview), so both are on the row, and the approval names the
 *   permissions the row showed: the node refuses a permission added since (SCOPES_CHANGED).
 *
 *   ONE PRESS THAT PROPOSES AND APPROVES (the new-agent page, the panel's Create) asks approvalStop()
 *   between the two calls: the proposal that came back can hold permissions the page did not show, or
 *   be one that an agent of the person had already made under the same name.
 * @structure clockWords(cron, timezone) · reachWords(proposal) · rowWords(proposal) · approvalBody(proposal) ·
 *   approvedWords(data, name) · approvalStop(answer, shown, name)
 * @usage
 *   import { rowWords, approvalBody, approvedWords } from '/js/services/agent-proposal.js';
 *   const resp = await apiPost(approveUrl, approvalBody(p));
 *   showToast(approvedWords(resp.data, p.display_name).text);
 * @version-history
 *   v1.0.1 — 2026-12-29 — approvalStop() also stops for a permission recorded as the crew runtime's own
 *     that is not one every agent gets (security review portion 92, L-1).
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90): the two lists showed neither the
 *     schedule nor every permission their approval gives.
 */
import { t } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { cronWordsIn } from '/js/cron-words.js';
import { resolvedTimeZone } from '/js/display-prefs.js';
import { areaLine, scopeSentence, invitesPeople, invitesSentence, NOT_IN_WILDCARD } from '/js/consent-vocab.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const n = (key, fallback) => tr('profile.agents.new.' + key, fallback);

/** When an agent works on a clock ("On a schedule, weekdays at 07:00"), or '' without a schedule. */
export function clockWords(cron, timezone) {
  return cron ? tr('home.agents.when.clockAt', 'On a schedule, {words}').replace('{words}', cronWordsIn(cron, timezone)) : '';
}

/** Every permission the approval gives, as the server listed it; the asked list where it sent no other. */
const heldBy = (proposal) => proposal?.holds ?? proposal?.scopes;

/**
 * What the agent may reach once it is approved, in the words of the new-agent page: the areas, or on a
 * store place the sentence about the place's default and what the proposal asks beyond it.
 */
export function reachWords(proposal) {
  const holds = heldBy(proposal) ?? [];
  if (holds.includes('*')) return n('scopesFull', 'All your permissions');
  if (!proposal?.place_default) return areaLine(holds, t);
  const beyond = Array.isArray(proposal.beyond_place) ? proposal.beyond_place : [];
  return [
    tr('home.agentNew.reachPlace', 'Every tool of this AIMEAT, so its work does not stop at a missing permission. It cannot pay, read your secrets, share your data, change permissions, send in your name or delete anything for good.'),
    ...(beyond.length ? [tr('home.agentNew.reachBeyond', 'Additional permissions in this proposal:'), ...beyond.map((s) => scopeSentence(s, t))] : []),
  ].join(' ');
}

/** The line under a proposal's purpose: when it would work, what it may reach, and that it may invite people. */
export function rowWords(proposal) {
  return [
    clockWords(proposal?.schedule),
    reachWords(proposal),
    invitesPeople(heldBy(proposal) ?? []) ? invitesSentence(t) : '',
  ].filter(Boolean).join(' · ');
}

/** What an approval from a row sends: the permissions the row showed, and the clock the schedule's hour is on. */
export function approvalBody(proposal) {
  const seen = heldBy(proposal);
  return { ...(Array.isArray(seen) ? { seen_scopes: seen } : {}), timezone: resolvedTimeZone() };
}

/**
 * What came of an approval, from its answer: whether the agent runs, and the schedule that was made or
 * why none was. `error` is true when a schedule was asked for and not made.
 * @returns {{ text: string, error: boolean }}
 */
export function approvedWords(data, name) {
  const made = data?.attached ? n('done', '{name} is running.')
    : data?.waiting_for_connector ? n('madeWaiting', '{name} exists and is waiting for your connector.')
      : n('madeNotRunning', '{name} was created, but your connector did not start it.');
  const schedule = data?.schedule;
  const clock = schedule?.problem
    ? n('scheduleNotSaved', 'Its schedule was not saved: {reason}').replace('{reason}', schedule.problem.message || schedule.problem.code || '')
    : schedule?.id ? `${clockWords(schedule.cron, schedule.timezone)}.` : '';
  return { text: [made.replaceAll('{name}', name), clock].filter(Boolean).join(' '), error: !!schedule?.problem };
}

/**
 * The words the node adds to every proposal so that the agent can run at all (proposals.ts
 * proposalScopesFor). Another word that a crew runtime says it needs is not among them: the page shows it.
 */
const EVERY_AGENT = ['memory:read', 'memory:write', 'ai:use'];

/** The permissions of a proposal just made that the page did not show, `shown` being the list it showed. */
function wordsNotShown(proposal, shown) {
  const check = proposal.scope_check ?? {};
  const covered = (w) => (shown.includes('*') && !NOT_IN_WILDCARD.includes(w)) || shown.includes(w) || shown.includes(`${w.split(':')[0]}:*`);
  return [...new Set([...(check.added ?? []), ...(proposal.scopes ?? []).filter((w) => !EVERY_AGENT.includes(w))])].filter((w) => !covered(w));
}

/**
 * Why a page that proposed an agent must not approve it in the same press, or null when it may. The
 * proposal then waits in the person's lists, where its row shows it whole.
 * @param {{ proposal: any, already_waiting?: boolean }} answer what the propose call answered
 * @param {string[]} shown the permissions the page showed
 * @param {string} name the agent's name as the person wrote it
 * @returns {Promise<{ reason: 'other_proposal' | 'permissions', text: string, areas?: string } | null>}
 */
export async function approvalStop(answer, shown, name) {
  const proposal = answer.proposal;
  // The node answers a second proposal of one name with the one that waits. The person's own is theirs
  // to approve again after a failed press; one that an agent made or an app brought has instructions of its
  // own, which this page did not show.
  const [agent, account] = String(proposal.proposed_by ?? '').split('#');
  const by = proposal.source_app?.app_id?.split('/').pop() ?? (account ? agent : '');
  if (answer.already_waiting && by) {
    return {
      reason: 'other_proposal',
      text: n('nameWaits', '{name} was not created: {who} has already proposed an agent with the same name, and that proposal waits for you. Approve or decline it first, or choose another name.')
        .replaceAll('{name}', name).replace('{who}', by),
    };
  }
  let unseen = wordsNotShown(proposal, shown);
  if (unseen.length > 0) {
    // On a store place every agent gets the place's default, so only a word beyond it is news.
    const waiting = (await apiGet('/v1/agents/v2/agent-proposals'))?.data?.proposals ?? [];
    const row = waiting.find((x) => x.id === proposal.id);
    if (row?.place_default) unseen = unseen.filter((w) => (row.beyond_place ?? []).includes(w));
  }
  if (unseen.length === 0) return null;
  const areas = areaLine(unseen, t);
  return {
    reason: 'permissions', areas,
    text: n('wordsWaitHome', 'The proposal also asks for permissions that this page did not show: {words}. Nothing was created yet. The proposal waits on your home with all its permissions, and you approve it there.').replace('{words}', areas),
  };
}
