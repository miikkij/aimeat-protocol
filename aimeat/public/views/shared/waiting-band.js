/**
 * @file public/views/shared/waiting-band.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The first band of the home: everything that waits for this person, in one list.
 *
 *   WHY ONE LIST. The home said "something waits for you" in six bands and the top bar in three more
 *   places, none of them showed all of it, and the first of them stood several screens down. A person
 *   who opens the home asks one question first: what needs me now. This band answers it in one place,
 *   and an AI reads the same answer with the MCP tool aimeat_home_waiting.
 *
 *   WHAT IT DRAWS. One sentence that says how many things wait (or that nothing does, so the band
 *   keeps its place on a quiet day), then the items in three groups: a yes or a no to give, an answer
 *   somebody waits for, and counts to open. A row with a yes and a no is decided here; every other
 *   row opens the place where the person acts.
 *
 *   THE WORDS. The server sends names and previews as data (`from`, `subject`, `detail`); the sentence
 *   of a row is made here from its kind, so it reads in the person's language. A kind this file does
 *   not know yet is shown by its subject and opens its page.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure WaitingBand({ data, navigate, showToast }) · WaitingRows({ data, navigate, showToast, groups }) · wordsOf(item) ·
 *   moreThanShown(data) · moreWords(n) · GROUPS
 * @usage html`<${WaitingBand} data=${data} navigate=${ctx?.navigate} />` (views/surface/blocks-home.js)
 * @version-history
 *   2026-12-30 — A request to open a public form reads as one that makes something public.
 *   2026-12-29 — An agent proposal's row, its approval and the words after it are the ones of the two
 *     other lists of proposals (js/services/agent-proposal.js): the row shows the permissions the approval
 *     gives, the approval names them, and the answer names the schedule or says why none was saved. A
 *     refused approval keeps its buttons (security review portion 90). What came of a press is also said
 *     in the page's toast (`showToast`), because the row goes when the list is read again.
 *   v1.12.0 — 2026-12-28 — A request to publish an action in the catalogue reads as one that makes something public.
 *   v1.11.0 — 2026-12-26 — `stacked`, the new home's rows: one list without the group names, the detail
 *     under the name, and one loud action, the first row's (`quiet`: none). The count of unread messages
 *     has no row when each of them already has its own.
 *   v1.10.0 — 2026-12-26 — An agent proposal that names a rhythm says it on its row, and Approve sends
 *     the person's time zone, because the approval makes the schedule (services/schedule/proposal-schedule.ts).
 *   2026-12-27 — Moved from views/home/ (folder boundaries).
 *   v1.9.0 — 2026-12-25 — The posts that wait on one of the person's accounts at other services, one row
 *     per account (security review, decisions of portions 53 and 54).
 *   v1.8.0 — 2026-12-24 — Kind `team_handover`: work that came to a team, and the person's own work that came back.
 *   v1.7.0 — 2026-12-24 — Kind `team_unit`: what a lead decides between a unit and its teams.
 *   v1.6.0 — 2026-12-24 — Kind `team_proposal`: what the person's AI proposes to a team of theirs.
 *   v1.5.0 — 2026-12-23 — Kind `matter`: a shared matter that needs the person, worded by what it needs.
 *   v1.4.0 — 2026-12-13 — Who asks is said as what it is (`from_kind`): "Your agent X", "The app X". An
 *     agent that came with an app is said to come with it, not proposed by the person to themself. A
 *     publish request says what it would publish (a record, a file, an app) and that anyone can then
 *     read it, or that it asks a permission; the kind's code word ("memory") is no longer shown.
 *   v1.3.0 — 2026-12-02 — Kind `agent_task`: an agent's task that waits for the person's OK, with one
 *     Start press and no no (a row without `decide.decline` draws only its yes).
 *   v1.2.0 — 2026-11-27 — The count stands in the heading (a count Mark); the state bar under it that
 *     said the heading again ("9 things wait for you") is drawn only when nothing waits.
 *   v1.1.0 — 2026-11-26 — Two kinds more: an organism's approvals the person can decide and a request to
 *     join an organism they run. The rows moved to WaitingRows, which the Settings overview draws too,
 *     so the home and the overview show one list; the band looks as before.
 *   v1.0.0 — 2026-11-25 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { apiPost } from '/js/api.js';
import { rowWords, approvalBody, approvedWords } from '/js/services/agent-proposal.js';
import { Band, BandNote } from '/components/Band.js';
import { NamedRow } from '/components/NamedRow.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { HelpTip } from '/components/HelpTip.js';
import { Mark } from '/components/Mark.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const fill = (text, values) => Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v ?? '')), text);

/** The groups in the order the server sends them, each with the name its rows stand under. */
export const GROUPS = [
  { group: 'decide', label: () => tr('home.waiting.group.decide', 'For you to decide') },
  { group: 'answer', label: () => tr('home.waiting.group.answer', 'For you to answer') },
  { group: 'look', label: () => tr('home.waiting.group.look', 'For you to open') },
];

/**
 * Who a row names, said so the person knows what it is: one of their agents and an app are named as
 * such, a person by their name alone (`from_kind`, sent with agent proposals and publish requests).
 * @param {{ from?: string, from_kind?: string }} item
 */
function whoOf(item) {
  const name = item.from || '';
  if (!name) return '';
  if (item.from_kind === 'agent') return fill(tr('home.waiting.who.agent', 'Your agent {name}'), { name });
  if (item.from_kind === 'app') return fill(tr('home.waiting.who.app', 'The app {name}'), { name });
  return name;
}

/**
 * The kinds of publish request that make something public; the others ask a permission that makes
 * nothing public (src/services/publish-requests/internal/kinds.ts). A kind not listed here reads as a permission.
 */
const MAKES_PUBLIC = new Set([
  'memory', 'file', 'workspace-share', 'app', 'organism', 'board', 'skill', 'package', 'knowledge',
  'datapackage', 'portfolio', 'company', 'cortex', 'public-update', 'internet-opening', 'action', 'intake-form',
]);

/** What a publish request makes public, in words, for the kinds a person meets most. */
const THING_OF_KIND = {
  memory: ['home.waiting.thing.record', 'a record'],
  file: ['home.waiting.thing.file', 'a file'],
  app: ['home.waiting.thing.app', 'an app'],
};

/** A publish request's row: who asks, for what, and the thing's own name under it; never the kind's code word. */
function publishWords(item) {
  const who = whoOf(item);
  const subject = item.subject || '';
  const kind = item.detail || '';
  const thing = THING_OF_KIND[kind];
  // Posts made for one of the person's accounts at other services: one row per account, with how many.
  if (kind === 'connection-post') {
    return { name: fill(tr('home.waiting.kind.connectionPosts', 'Posts waiting for your answer: {n}. Account: {subject}'), { n: item.count ?? 1, subject }), desc: '' };
  }
  if (!MAKES_PUBLIC.has(kind)) {
    return {
      name: who
        ? fill(tr('home.waiting.kind.permissionBy', '{from} asks for your permission: {subject}'), { from: who, subject })
        : fill(tr('home.waiting.kind.permission', 'Waits for your permission: {subject}'), { subject }),
      desc: '',
    };
  }
  if (thing && who) {
    return {
      name: fill(tr('home.waiting.kind.publishThingBy', '{from} asks your permission to publish {thing}'), { from: who, thing: tr(...thing) }),
      desc: fill(tr('home.waiting.kind.publishWhat', '{subject}. Anyone can read it once it is public.'), { subject }),
    };
  }
  return {
    name: who
      ? fill(tr('home.waiting.kind.publishRequestBy', '{from} asks to make public: {subject}'), { from: who, subject })
      : fill(tr('home.waiting.kind.publishRequest', 'Waits for your permission to become public: {subject}'), { subject }),
    desc: '',
  };
}

/** A proposal's name without the app's name in brackets that an app-bundled proposal carries ("helper (NOTES)"). */
function withoutApp(subject, app) {
  const tail = ` (${app})`;
  return app && subject.endsWith(tail) ? subject.slice(0, -tail.length) : subject;
}

/** A shared matter's row: what it needs from the person first (`needs`), and from whom it came. */
function matterWords(needs, v) {
  switch (needs) {
    case 'join': return fill(tr('home.waiting.kind.matterJoin', '{from} wants to settle something with you: {subject}'), v);
    case 'agree': return fill(tr('home.waiting.kind.matterAgree', 'A proposal from {from} waits for your approval: {subject}'), v);
    case 'answer': return fill(tr('home.waiting.kind.matterAnswer', '{from} waits for your answer: {subject}'), v);
    case 'propose_again': return fill(tr('home.waiting.kind.matterAgain', '{from} asks for a change to your proposal: {subject}'), v);
    case 'task': return fill(tr('home.waiting.kind.matterTask', 'You have a task to do: {subject}'), v);
    case 'send': return fill(tr('home.waiting.kind.matterSend', 'Check this work and send it to {from}: {subject}'), v);
    case 'take': return fill(tr('home.waiting.kind.matterTake', '{from} hands work to you: {subject}'), v);
    case 'fix': return fill(tr('home.waiting.kind.matterFix', '{from} returned your work: {subject}'), v);
    default: return v.subject;
  }
}

/** What a lead decides between a unit and its teams; `from` is the lead's own team. */
function unitWords(needs, v) {
  switch (needs) {
    case 'ask': return fill(tr('home.waiting.kind.unitAsk', 'A team asks to belong to {from}: {subject}'), v);
    case 'blocker': return fill(tr('home.waiting.kind.unitBlocker', 'Blockers in the teams of {from} that nobody has taken: {n}. The oldest: {subject}'), v);
    case 'decision': return fill(tr('home.waiting.kind.unitDecision', 'Does {from} adopt this decision of its unit? {subject}'), v);
    default: return v.subject;
  }
}

/**
 * The sentence of one row and the line under it, from the item's kind.
 * @param {{ kind: string, from?: string, from_kind?: string, subject?: string, detail?: string, count?: number, needs?: string, schedule?: string, holds?: string[], place_default?: boolean, beyond_place?: string[] }} item
 * @returns {{ name: string, desc: string }}
 */
export function wordsOf(item) {
  const v = { from: item.from || '', subject: item.subject || '', n: item.count ?? 0 };
  const detail = item.detail || '';
  switch (item.kind) {
    case 'agent_proposal': {
      // When it would work and what it may reach, said before the press that starts it with both.
      const desc = [detail, rowWords(item)].filter(Boolean).join(' · ');
      // An agent that came with an app is said to come with it: the install proposed it in the
      // person's own name, and "<you> proposes an agent" read as the person proposing to themself.
      if (v.from && item.from_kind === 'app') {
        return {
          name: fill(tr('home.waiting.kind.agentProposalApp', 'An agent came with the app {from}: {subject}'), { from: v.from, subject: withoutApp(v.subject, v.from) }),
          desc,
        };
      }
      return {
        name: v.from
          ? fill(tr('home.waiting.kind.agentProposalBy', '{from} proposes an agent: {subject}'), { ...v, from: whoOf(item) })
          : fill(tr('home.waiting.kind.agentProposal', 'Proposed agent: {subject}'), v),
        desc,
      };
    }
    case 'agent_sign_in':
      return { name: fill(tr('home.waiting.kind.agentSignIn', '{subject} asks to connect as your agent'), v), desc: detail };
    case 'agent_task':
      // A first run's title is the agent's own name, so the name is said once.
      return {
        name: v.from && v.from === v.subject
          ? fill(tr('home.waiting.kind.agentTaskOwn', '{from} waits for your OK to start its work'), v)
          : fill(tr('home.waiting.kind.agentTask', '{from} waits for your OK to start: {subject}'), v),
        desc: detail,
      };
    case 'reply':
      return { name: v.from || v.subject, desc: detail || (v.from ? v.subject : '') };
    case 'help_question':
      return { name: v.from ? fill(tr('home.waiting.kind.helpQuestionBy', '{from} asks'), v) : tr('home.waiting.kind.helpQuestion', 'A question for you'), desc: v.subject || detail };
    case 'matter':
      return { name: matterWords(item.needs, v), desc: detail };
    case 'learned_rule':
      return {
        name: item.needs === 'approve'
          ? fill(tr('home.waiting.kind.ruleApprove', '{from} proposes a rule for your AIs: {subject}'), { ...v, from: v.from || tr('home.waiting.kind.anAi', 'An AI') })
          : fill(tr('home.waiting.kind.ruleLook', 'Does this rule for your AIs still hold? {subject}'), v),
        desc: detail,
      };
    case 'team_unit':
      return { name: unitWords(item.needs, v), desc: detail };
    case 'team_handover':
      return {
        name: item.needs === 'take'
          ? fill(tr('home.waiting.kind.handoverTake', 'Work for the team {from} that nobody has taken: {n}. The oldest: {subject}'), v)
          : fill(tr('home.waiting.kind.handoverFix', 'Your work came back to the team {from}: {subject}. Correct it and send it again.'), v),
        desc: detail,
      };
    case 'team_proposal':
      return { name: fill(tr('home.waiting.kind.teamProposal', 'From your work to the team {from}: {subject}. Waiting for your yes: {n}'), v), desc: detail };
    case 'team':
      return { name: v.subject, desc: fill(tr('home.waiting.kind.team', 'Waiting for you in this team: {n}'), v) };
    case 'invitation':
      return {
        name: v.from
          ? fill(tr('home.waiting.kind.invitationBy', '{from} invites you to {subject}'), v)
          : fill(tr('home.waiting.kind.invitation', 'Invitation: {subject}'), v),
        desc: detail,
      };
    case 'approval':
      return {
        name: v.from && v.from !== v.subject ? `${v.from} / ${v.subject}` : v.subject,
        desc: fill(tr('home.waiting.kind.approval', 'Waiting for your approval: {n}'), v),
      };
    case 'join_request':
      return {
        name: v.from
          ? fill(tr('home.waiting.kind.joinRequestBy', '{from} asks to join {subject}'), v)
          : fill(tr('home.waiting.kind.joinRequest', 'Request to join {subject}'), v),
        desc: detail,
      };
    case 'publish_request':
      return publishWords(item);
    case 'workflow_input':
      return { name: fill(tr('home.waiting.kind.workflowInput', 'The workflow {subject} waits for your answer'), v), desc: detail };
    case 'open_item':
      return { name: fill(tr('home.waiting.kind.openItem', 'Open items: {n}'), v), desc: detail };
    case 'unread':
      return { name: fill(tr('home.waiting.kind.unread', 'Unread messages: {n}'), v), desc: detail };
    default:
      return { name: v.subject || item.kind, desc: detail };
  }
}

/**
 * The two words of a row's yes and no: an invitation is joined or declined, an agent's waiting task
 * is started, everything else approved or declined.
 */
function decideWords(kind) {
  if (kind === 'invitation') return { yes: tr('home.waiting.do.join', 'Join'), no: tr('home.waiting.do.refuse', 'Decline') };
  if (kind === 'agent_task') return { yes: tr('home.waiting.do.start', 'Start'), no: '' };
  return { yes: tr('profile.agents.new.approve', 'Approve'), no: tr('profile.agents.new.decline', 'Decline') };
}

/**
 * What came of a press, for the row and the page's toast; `data` is what the node answered it. `error`: the
 * agent was made and its schedule was not.
 * @returns {{ text: string, error: boolean }}
 */
function settledWords(item, answer, data) {
  const said = (text) => ({ text, error: false });
  if (answer !== 'approve') return said(tr('home.waiting.done.decline', 'Declined.'));
  if (item.kind === 'agent_proposal') {
    const subject = item.subject || '';
    return approvedWords(data, item.from_kind === 'app' ? withoutApp(subject, item.from) : subject);
  }
  return said(item.kind === 'agent_task' ? tr('home.waiting.done.started', 'Started. The result comes under its recent work.') : tr('home.waiting.done.approve', 'Approved.'));
}

/** The word on the action of a row that opens its place. */
function openWord(group) {
  return group === 'answer' ? tr('home.waiting.do.answer', 'Answer') : tr('home.waiting.do.open', 'Open');
}

/**
 * How many things wait for a decision or an answer, as one sentence. The counts to open are not in
 * the number: a count repeats things the rows above it name (an open item made for a proposal, an
 * unread message in a thread that waits for an answer). When only counts are left, the sentence says
 * that no decision and no answer is owed.
 */
function leadOf(total, toOpen) {
  if (!total && toOpen) return tr('home.waiting.lead.noneToDecide', 'Nothing waits for your decision or your answer.');
  if (!total) return tr('home.waiting.lead.none', 'Nothing waits for you now.');
  if (total === 1) return tr('home.waiting.lead.one', 'One thing waits for you.');
  return fill(tr('home.waiting.lead.n', '{n} things wait for you.'), { n: total });
}

/**
 * The rows of the list under their group names, with the yes and the no of a row that has them. The
 * band draws every group; the Settings overview passes `groups` to leave out the counts to open.
 * `stacked` (the new home): one list in the same order without the group names, each row's detail under
 * its name, and the first row's action the only loud one (`quiet`: none, another part of the page has it).
 * `showToast` is the page's own, because the page stays when the last row takes this list away: a decided
 * row is gone about a second after the press, when the live update reads the list again.
 * @param {{ data: { total?: number, items?: Array<any> }, navigate?: (path: string) => void, showToast?: (text: string, error?: boolean) => void, groups?: string[], stacked?: boolean, quiet?: boolean }} props
 */
export function WaitingRows({ data, navigate, showToast, groups, stacked = false, quiet = false }) {
  const [busy, setBusy] = useState(false);
  // What a decided row says until the list is read again: the row keeps its place, so the next row
  // does not move under the pointer of a person who decides several in a row.
  const [settled, setSettled] = useState(/** @type {Record<string, string>} */ ({}));
  // Why an approval of an agent proposal was refused: it still waits, so its row keeps its line and its
  // buttons, and the list as it is read again shows what it asks now.
  const [refused, setRefused] = useState(/** @type {Record<string, string>} */ ({}));

  const items = data.items ?? [];
  const keyOf = (it) => `${it.kind}|${it.id}`;
  const lineOf = (it, words) => settled[keyOf(it)] || [refused[keyOf(it)], words.desc].filter(Boolean).join(' ');

  async function decide(item, answer) {
    const call = item.decide?.[answer];
    if (!call || busy) return;
    setBusy(true);
    const proposal = item.kind === 'agent_proposal';
    try {
      // An approval of a proposal names the permissions the row showed, and the clock its hour is on.
      const resp = await apiPost(call.url, proposal && answer === 'approve' ? approvalBody(item) : {});
      const said = settledWords(item, answer, resp?.data);
      setSettled((s) => ({ ...s, [keyOf(item)]: said.text }));
      showToast?.(said.text, said.error);
    } catch (err) {
      const why = err?.message || tr('home.waiting.done.failed', 'The action failed. Open the item and try again there.');
      (proposal ? setRefused : setSettled)((s) => ({ ...s, [keyOf(item)]: why }));
    } finally {
      setBusy(false);
    }
  }

  const follow = (href) => (e) => {
    if (!navigate || !href || !href.startsWith('/v1/') || href.includes('#')) return;
    e.preventDefault();
    navigate(href);
  };

  const rowOf = (item) => {
    const words = wordsOf(item);
    const done = settled[keyOf(item)];
    const yesNo = decideWords(item.kind);
    return html`
      <${Row} key=${keyOf(item)}>
        <${Name} href=${item.href} onFollow=${follow(item.href)}>${words.name}<//>
        <${Desc}>${lineOf(item, words)}<//>
        <${Doors}>
          ${done ? null : item.decide
            ? html`
              <${Loud} control disabled=${busy} onClick=${() => decide(item, 'approve')}>${yesNo.yes}<//>
              ${item.decide.decline ? html`<${Action} small row disabled=${busy} onClick=${() => decide(item, 'decline')}>${yesNo.no}<//>` : null}`
            : html`<${Action} small row href=${item.href} onClick=${follow(item.href)}>${openWord(item.group)}<//>`}
        <//>
      <//>`;
  };

  const stackedRow = (item, i) => {
    const words = wordsOf(item);
    const done = settled[keyOf(item)];
    const yesNo = decideWords(item.kind);
    // One loud action on the page: the first thing that waits, or on the starting page its own step.
    const First = i === 0 && !quiet ? Loud : Action;
    return html`
      <${Row} key=${keyOf(item)}>
        <${Name} href=${item.href} onFollow=${follow(item.href)} desc=${lineOf(item, words)}>${words.name}<//>
        <${Doors}>
          ${done ? null : item.decide
            ? html`
              <${First} control disabled=${busy} onClick=${() => decide(item, 'approve')}>${yesNo.yes}<//>
              ${item.decide.decline ? html`<${Action} control disabled=${busy} onClick=${() => decide(item, 'decline')}>${yesNo.no}<//>` : null}`
            : html`<${First} control href=${item.href} onClick=${follow(item.href)}>${openWord(item.group)}<//>`}
        <//>
      <//>`;
  };
  if (stacked) {
    // An unread message that waits for an answer has its own row, so the count of unread messages gets
    // a row only when there are more of them than such rows. The bar's Messages link has the count.
    const replies = items.filter((it) => it.kind === 'reply').length;
    const rows = GROUPS.flatMap(({ group }) => items.filter((it) => it.group === group))
      .filter((it) => it.kind !== 'unread' || (it.count || 0) > replies);
    return rows.length ? html`<${List} cols="name-doors">${rows.map(stackedRow)}<//>` : null;
  }

  return GROUPS.filter(({ group }) => !groups || groups.includes(group)).map(({ group, label }) => {
    const rows = items.filter((it) => it.group === group);
    if (!rows.length) return null;
    return html`
      <${NamedRow} key=${group} stack label=${label()}>
        <${List} cols="name-desc-doors">${rows.map(rowOf)}<//>
      <//>`;
  });
}

/**
 * How many decisions and answers the server counted and did not send: what the cap left out.
 * @param {{ total?: number, items?: Array<any> }} data
 */
export function moreThanShown(data) {
  const items = data.items ?? [];
  const shown = items.filter((it) => it.group !== 'look').reduce((sum, it) => sum + (it.count || 1), 0);
  return (data.total ?? items.length) - shown;
}

/** The sentence under a capped list. */
export const moreWords = (n) => fill(tr('home.waiting.more', '{n} more wait for you.'), { n });

/**
 * @param {{ data: { total: number, to_open?: number, items: Array<any>, partial?: string[] }, navigate?: (path: string) => void, showToast?: (text: string, error?: boolean) => void, stacked?: boolean, quiet?: boolean }} props
 */
export function WaitingBand({ data, navigate, showToast, stacked = false, quiet = false }) {
  const total = data.total ?? (data.items ?? []).length;
  const more = moreThanShown(data);
  const title = tr('home.waiting.title', 'Waiting for you');

  // The count stands in the heading; the state bar under it said the heading again ("9 things wait
  // for you" under "Waiting for you"), so it is drawn only when nothing waits, as the empty line.
  return html`
    <${Band} title=${html`${title}${total ? html` <${Mark} kind="count">${total}<//>` : ''} <${HelpTip} term="home.waiting" label=${title} />`}>
      ${total ? null : html`<${Note} kind="state" tone="fine">${leadOf(total, data.to_open ?? 0)}<//>`}
      <${WaitingRows} data=${data} navigate=${navigate} showToast=${showToast} stacked=${stacked} quiet=${quiet} />
      ${more > 0 && html`<${BandNote}>${moreWords(more)}<//>`}
      ${(data.partial ?? []).length > 0 && html`<${Note} kind="quiet">${tr('home.waiting.partial', 'A part of the list could not be read just now.')}<//>`}
    <//>`;
}

export default WaitingBand;
