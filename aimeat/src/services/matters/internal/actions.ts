/**
 * @file src/services/matters/internal/actions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person's side does in a shared matter. Each function is one act; the REST routes
 *   (routes/matters/matters.ts) and the MCP tool aimeat_matter (mcp/matters.ts) call the same one.
 *
 *   AN AGREEMENT NEEDS BOTH, ON THE SAME WORDS. A proposal has a revision number, and agreeing names
 *   it. A new proposal takes the next number and no earlier yes counts for it, so nobody is held to
 *   words that changed after they agreed. When the second person agrees, the text is frozen with its
 *   hash and each person gets a copy in their OWN memory (`matter.<id>`), which stays when the matter
 *   itself is deleted.
 *
 *   WHO DOES IT. A person in person does everything. Their AI does it with matters:write, and agrees
 *   in their name with matters:agree; both are outside every wildcard. Every entry says which
 *   principal wrote it and whether that was an AI, so the other person sees who agreed.
 *
 *   CONTRIBUTING IS JOINING. An invited person joins with `join`, or by adding, asking, answering or
 *   proposing: their first act says yes to the matter.
 *
 *   WORK HANDED OVER (work.ts) is a proposal with `work`. The other person sees it only with the
 *   sender's yes on it: it starts as a draft that `send` gives them, or goes at once with `agree`.
 * @structure startMatter · joinMatter · leaveMatter · addPoints · answerPoint · withdrawPoint · propose ·
 *   sendWork · agree · returnProposal · setTaskDone · writeNote
 * @version-history
 *   2026-12-30 — A notice's detail is cut between characters (cutText).
 *   v1.1.2 — 2026-12-26 — startMatter and sendWork refuse 403 NOT_POSSIBLE when the other person blocked
 *     the calling agent itself, the rule messages use; the owner in person is not refused by it
 *     (security review U5 decision 2, C5).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.1.1 — 2026-12-26 — startMatter and sendWork count the unanswered matters and write in one step
 *     (store.ts withinUnansweredBound), so starts or sends at the same moment stop at the bound
 *     (change-prover of security review portion 69, fix FC69).
 *   v1.1.0 — 2026-12-26 — startMatter and sendWork refuse 429 TOO_MANY_UNANSWERED when the starter already holds
 *     UNANSWERED_WITH_ONE matters with the other person that they have not joined (store.ts refuseUnansweredWith;
 *     security review portion 69, F-e95baaa12b).
 *   v1.0.1 — 2026-12-23 — An agreement's copy never stays in an account erased meanwhile, and work that is
 *     not ready is refused before the other person gets any record of it (change-prover).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { createHash } from 'node:crypto';
import type { CallerContext } from '../../caller-context.js';
import { localAccountName, localAccountOf } from '../../../utils/gaii.js';
import { stableStringify } from '../../../utils/stable-json.js';
import { logger } from '../../../utils/logger.js';
import { updateMemoryRecord } from '../../record-cas.js';
import { windowCounter } from '../../ephemeral-claims.js';
import { notify } from '../../notify.js';
import {
  byOf, changeMatter, createMatter, mayAgree, mayWrite, openMatter, otherOf, personIn, removeDraft, sameAccount, sendDraft, setNote, withinUnansweredBound,
} from '../store.js';
import { readyToSend, whyOf, workOf } from '../work.js';
import { cutText } from '../../../utils/stored-value.js';
import {
  MatterRefusal, newId, text, MAX_GOAL, MAX_ITEMS, MAX_NOTE, MAX_POINTS, MAX_RETURNS, MAX_TEXT, MAX_TITLE, STARTS_PER_DAY,
  type Matter, type MatterAgreement, type MatterBy, type MatterDeps, type MatterPoint, type MatterTask, type MatterWork,
} from '../types.js';

type Body = Record<string, unknown>;
const DAY_MS = 24 * 60 * 60 * 1000;
const startTurns = windowCounter('matter-start');

type Told = 'invited' | 'joined' | 'question' | 'answered' | 'proposal' | 'returned' | 'agreed' | 'done' | 'ended'
  | 'work' | 'work_returned' | 'work_taken';

const TITLES: Record<Told, string> = {
  invited: '{name} wants to settle something with you: {title}',
  joined: '{name} is in: {title}',
  question: '{name} asks you something: {title}',
  answered: '{name} answered: {title}',
  proposal: '{name} proposes how to settle it: {title}',
  returned: '{name} wants the proposal changed: {title}',
  agreed: 'Agreed: {title}',
  done: 'Everything agreed is done: {title}',
  ended: '{name} ended the matter: {title}',
  work: '{name} hands work to you: {title}',
  work_returned: '{name} returned your work: {title}',
  work_taken: '{name} took your work forward: {title}',
};

/** Tell the other person, in their own language (notiftext.matter_<what>). */
async function tell(deps: MatterDeps, m: Matter, from: string, what: Told, detail = ''): Promise<void> {
  const to = otherOf(m, from);
  if (to.state === 'declined' || to.state === 'left') return;
  const name = m.people.find(p => p.ghii === from)?.name ?? '';
  await notify(deps.storage, to.ghii, {
    type: `matter_${what}`, title: TITLES[what].replace('{name}', () => name).replace('{title}', () => m.title), body: cutText(detail, 300),
    link: `/v1/profile?tab=matters&matter=${m.id}`,
    i18n: { key: `matter_${what}`, vars: { name, title: m.title, detail: cutText(detail, 300) } },
    existingAccountOnly: true, wordsBy: from,
  });
}

function notEnded(m: Matter): void {
  if (m.ended) throw new MatterRefusal(409, 'ENDED', 'This matter has ended. Start a new one to go on.');
}
/** The two people can act on it: it has not ended, and it is not work that was never sent. */
function openForWork(m: Matter): void {
  notEnded(m);
  if (m.state === 'draft') throw new MatterRefusal(409, 'DRAFT', 'This work has not been sent, so the other person does not see it. Change it with "propose", send it with "send", or remove it with "leave".');
}
/** The caller's own place, joined when this is their first act. */
function actIn(m: Matter, ghii: string, at: string): void {
  openForWork(m);
  const me = personIn(m, ghii);
  if (me.state === 'invited') { me.state = 'in'; me.at = at; }
}

/** The points of a body: `points: [{ kind, text, basis }]`, or one point as `text` (with `kind`, `basis`). */
function pointsOf(body: Body, by: MatterBy): MatterPoint[] {
  const raw = Array.isArray(body.points) ? body.points : body.text !== undefined ? [body] : [];
  if (raw.length > MAX_ITEMS) throw new MatterRefusal(400, 'INVALID_INPUT', `At most ${MAX_ITEMS} points in one call.`);
  return raw.map((r, i) => {
    const p = (r && typeof r === 'object' ? r : {}) as Body;
    const kind = p.kind ?? 'info';
    if (kind !== 'info' && kind !== 'question') throw new MatterRefusal(400, 'INVALID_INPUT', 'kind is info or question.');
    const basis = text(p.basis, `points[${i}].basis`, 300);
    return { id: newId('p_', 8), kind, text: text(p.text, `points[${i}].text`, MAX_TEXT, true), ...(basis ? { basis } : {}), by };
  });
}

function put(m: Matter, points: MatterPoint[]): void {
  if (m.points.length + points.length > MAX_POINTS) {
    throw new MatterRefusal(409, 'MATTER_FULL', `A matter holds at most ${MAX_POINTS} points. Propose an agreement on this one and start another for the rest.`);
  }
  m.points.push(...points);
}

/**
 * A block works in both directions here, and the answer does not say whose it is. The other person's
 * block on the calling agent (or app) alone refuses it too, as a message from it is refused
 * (contact-record/same-account.ts blockedSenderAccount); the owner in person is not refused by that block.
 */
async function notBlocked(deps: MatterDeps, caller: CallerContext, other: string, who: string): Promise<void> {
  const own = caller.ownerGhii;
  const acting = caller.principal !== own ? caller.principal : null;
  const [theirs, ours, onActing] = await Promise.all([
    deps.storage.getContact(other, own), deps.storage.getContact(own, other),
    acting ? deps.storage.getContact(other, acting) : Promise.resolve(null),
  ]);
  if (theirs?.state === 'blocked' || ours?.state === 'blocked' || onActing?.state === 'blocked') {
    throw new MatterRefusal(403, 'NOT_POSSIBLE', `A shared matter with ${who} cannot be started.`);
  }
}

/**
 * Start a matter with one other person of this node. They are invited; nothing binds them. With `work`
 * it hands work over: a draft only this side sees, or sent at once with `agree`.
 */
export async function startMatter(deps: MatterDeps, caller: CallerContext, body: Body): Promise<Matter> {
  mayWrite(caller);
  const work = body.work === undefined ? null : workOf(body.work);
  const sends = !!work && body.agree === true;
  if (sends) { mayAgree(caller); readyToSend(work); }
  const title = text(body.title, 'title', MAX_TITLE, true);
  const goal = text(body.goal, 'goal', MAX_GOAL, true);
  const note = text(body.note, 'note', MAX_NOTE);
  const who = text(body.with, 'with', 200, true);
  const account = localAccountOf(who);
  if (!account) {
    throw new MatterRefusal(409, 'NOT_ON_THIS_NODE', `${who} has their account on another node. A shared matter is between two people of the same node: invite them here (aimeat_contact_invite), or send them a message.`);
  }
  const other = await deps.storage.getGHIIByOwner(account);
  if (!other) throw new MatterRefusal(404, 'NO_SUCH_PERSON', `There is no member called ${who} on this node. Look in the person's contacts (aimeat_contact_list), or invite them by e-mail (aimeat_contact_invite).`);
  if (other.ghii === caller.ownerGhii) throw new MatterRefusal(400, 'INVALID_INPUT', 'with is the other person, not the owner.');
  const starter = await deps.storage.getGHIIByOwner(caller.owner);
  if (!starter) throw new MatterRefusal(403, 'ACCOUNT_REQUIRED', 'A shared matter is between two people who have an account on this node.');
  await notBlocked(deps, caller, other.ghii, who);
  const make = async (): Promise<Matter> => {
    const at = new Date().toISOString();
    const by = byOf(caller, at);
    const points = pointsOf(body, by);
    const turn = await startTurns.bump(caller.ownerGhii, { windowMs: DAY_MS });
    if (turn.count > STARTS_PER_DAY) throw new MatterRefusal(429, 'START_LIMIT', `One person starts at most ${STARTS_PER_DAY} matters in 24 hours. Try again after ${new Date(turn.expiresAt).toISOString()}.`);
    const made: Matter = {
      id: newId('mt_', 20), title, goal, state: work && !sends ? 'draft' : 'open',
      people: [
        { ghii: caller.ownerGhii, name: starter.displayName || starter.username, state: 'in', at },
        { ghii: other.ghii, name: other.displayName || other.username, state: 'invited', at },
      ],
      points, agreement: null, created_at: at, updated_at: at,
      ...(work ? {
        proposal: { rev: 1, summary: goal, decisions: [], tasks: [], work, by, agreed: sends ? { [caller.ownerGhii]: by } : {} },
        last_rev: 1, ...(sends ? { sent_at: at } : {}),
      } : { proposal: null, last_rev: 0 }),
    };
    await createMatter(deps, made, note);
    return made;
  };
  // The count and the write are one step (withinUnansweredBound). A draft reaches nobody until it is
  // sent, and sendWork asks the same then.
  const m = await (!work || sends ? withinUnansweredBound(deps, caller.ownerGhii, { ghii: other.ghii, name: who }, make) : make());
  if (m.state !== 'draft') await tell(deps, m, caller.ownerGhii, work ? 'work' : 'invited', goal);
  return m;
}

export async function joinMatter(deps: MatterDeps, caller: CallerContext, id: string): Promise<Matter> {
  mayWrite(caller);
  let first = false;
  const m = await changeMatter(deps, caller.ownerGhii, id, (live, at) => {
    first = personIn(live, caller.ownerGhii).state === 'invited';
    actIn(live, caller.ownerGhii, at);
  });
  if (first) await tell(deps, m, caller.ownerGhii, 'joined');
  return m;
}

/**
 * Say no to an invitation, or leave. Either ends the matter; an agreement already made stays with both.
 * A draft is removed, and the other person, who never saw it, is told nothing.
 */
export async function leaveMatter(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayWrite(caller);
  const reason = text(body.reason, 'reason', MAX_TEXT);
  const before = (await openMatter(deps.storage, caller.ownerGhii, id)).matter;
  const m = await changeMatter(deps, caller.ownerGhii, id, (live, at) => {
    const me = personIn(live, caller.ownerGhii);
    // It stays a draft until it is removed, so the other person never reads it, and a `send` that
    // runs at the same moment finds that it ended.
    if (live.state === 'draft') { live.ended = { reason, by: byOf(caller, at) }; return; }
    me.state = me.state === 'invited' ? 'declined' : 'left';
    me.at = at;
    if (live.state !== 'ended') {
      live.state = 'ended';
      live.proposal = null;
      live.ended = { reason, by: byOf(caller, at) };
    }
  });
  if (m.state === 'draft') {
    await removeDraft(deps, m);
    return { ...m, state: 'ended' };
  }
  if (before.state !== 'ended') await tell(deps, m, caller.ownerGhii, 'ended', reason);
  return m;
}

/** Tell the other side something, or ask them. */
export async function addPoints(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayWrite(caller);
  const points = pointsOf(body, byOf(caller, new Date().toISOString()));
  if (!points.length) throw new MatterRefusal(400, 'INVALID_INPUT', 'Give points: [{ kind: "info" or "question", text, basis }].');
  const m = await changeMatter(deps, caller.ownerGhii, id, (live, at) => {
    actIn(live, caller.ownerGhii, at);
    put(live, points);
  });
  const asked = points.find(p => p.kind === 'question');
  if (asked) await tell(deps, m, caller.ownerGhii, 'question', asked.text);
  return m;
}

function pointIn(m: Matter, raw: unknown): MatterPoint {
  const p = m.points.find(x => x.id === raw);
  if (!p) throw new MatterRefusal(404, 'NO_SUCH_POINT', 'There is no point with that id in this matter.');
  return p;
}

/** Answer a question the other side asked. A later answer replaces the earlier one. */
export async function answerPoint(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayWrite(caller);
  const answer = text(body.text, 'text', MAX_TEXT, true);
  const m = await changeMatter(deps, caller.ownerGhii, id, (live, at) => {
    actIn(live, caller.ownerGhii, at);
    const p = pointIn(live, body.point_id);
    if (p.kind !== 'question' || p.withdrawn) throw new MatterRefusal(409, 'NOT_A_QUESTION', 'That point is not a question that waits for an answer.');
    if (p.by.person === caller.ownerGhii) throw new MatterRefusal(409, 'OWN_QUESTION', 'Your own side asked this. The other person answers it.');
    p.answer = { text: answer, by: byOf(caller, at) };
  });
  await tell(deps, m, caller.ownerGhii, 'answered', answer);
  return m;
}

/** Take back the words of one's own point or answer. What the other side already read cannot be unread. */
export async function withdrawPoint(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayWrite(caller);
  return changeMatter(deps, caller.ownerGhii, id, live => {
    openForWork(live);
    const p = pointIn(live, body.point_id);
    if (p.by.person === caller.ownerGhii) {
      p.text = '';
      delete p.basis;
      p.withdrawn = true;
    } else if (p.answer?.by.person === caller.ownerGhii) {
      delete p.answer;
    } else {
      throw new MatterRefusal(403, 'NOT_YOURS', 'Only the side that wrote a point or an answer takes it back.');
    }
  });
}

/** The tasks of a proposal: each names what is done and which of the two does it. */
function tasksOf(raw: unknown, m: Matter): MatterTask[] {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > MAX_ITEMS) throw new MatterRefusal(400, 'INVALID_INPUT', `At most ${MAX_ITEMS} tasks.`);
  return list.map((r, i) => {
    const t = (r && typeof r === 'object' ? r : {}) as Body;
    const name = text(t.who, `tasks[${i}].who`, 200, true).toLowerCase();
    const who = m.people.find(p => p.ghii.toLowerCase() === name || localAccountName(p.ghii).toLowerCase() === name || p.name.toLowerCase() === name);
    if (!who) throw new MatterRefusal(400, 'INVALID_INPUT', `tasks[${i}].who is one of the two people: ${m.people.map(p => p.ghii).join(', ')}.`);
    const due = text(t.due, `tasks[${i}].due`, 10);
    if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)))) throw new MatterRefusal(400, 'INVALID_INPUT', `tasks[${i}].due is a date, YYYY-MM-DD.`);
    return { id: `t${i + 1}`, what: text(t.what, `tasks[${i}].what`, 1000, true), who: who.ghii, ...(due ? { due } : {}) };
  });
}

/**
 * Propose what is agreed and who does what, or the changed work. Replaces an open proposal; the earlier
 * agreement holds until the new one is agreed. Work goes to the other person with the sender's yes on
 * it, so in a matter they already see it needs `agree`; in a draft it stays with the sender.
 */
export async function propose(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayWrite(caller);
  const agreeToo = body.agree === true;
  if (agreeToo) mayAgree(caller);
  const work = body.work === undefined ? null : workOf(body.work);
  const said = text(body.summary, 'summary', MAX_TEXT, !work);
  const rawDecisions = Array.isArray(body.decisions) ? body.decisions : [];
  if (rawDecisions.length > MAX_ITEMS) throw new MatterRefusal(400, 'INVALID_INPUT', `At most ${MAX_ITEMS} decisions.`);
  const decisions = rawDecisions.map((d, i) => text(d, `decisions[${i}]`, 1000, true));
  const m = await changeMatter(deps, caller.ownerGhii, id, (live, at) => {
    const draft = live.state === 'draft';
    if (draft) {
      notEnded(live);
      if (!work) throw new MatterRefusal(400, 'INVALID_INPUT', 'This draft hands work over: give the changed `work`.');
      if (agreeToo) throw new MatterRefusal(400, 'INVALID_INPUT', 'A draft is sent with action "send", which takes the changed `work` too.');
    } else {
      actIn(live, caller.ownerGhii, at);
      if (work) {
        if (!agreeToo) throw new MatterRefusal(400, 'INVALID_INPUT', 'The other person sees work only when your owner stands behind it: show it to your owner, then propose it with agree: true.');
        readyToSend(work);
        live.sent_at ??= at;
      }
    }
    const by = byOf(caller, at);
    live.last_rev += 1;
    live.proposal = {
      rev: live.last_rev, summary: said || live.proposal?.summary || live.goal, decisions, tasks: tasksOf(body.tasks, live),
      ...(work ? { work } : {}), by, agreed: agreeToo ? { [caller.ownerGhii]: by } : {},
    };
    if (live.state === 'done') live.state = 'agreed';
  });
  if (m.state !== 'draft') await tell(deps, m, caller.ownerGhii, work ? 'work' : 'proposal', m.proposal?.summary ?? said);
  return m;
}

/** Give a draft to the other person: the sender's yes to the work, with what they say it rests on. */
export async function sendWork(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayAgree(caller);
  const changed = body.work === undefined ? null : workOf(body.work);
  const { matter: before } = await openMatter(deps.storage, caller.ownerGhii, id);
  // The same send again (a retry after a lost answer) finds the work it sent.
  if (before.state !== 'draft' && before.proposal?.work && before.proposal.agreed[caller.ownerGhii]) return before;
  if (before.state !== 'draft') throw new MatterRefusal(409, 'NOT_A_DRAFT', 'This matter is not a draft. Work that was returned is sent again with "propose", the changed work and agree: true.');
  const given = changed ?? before.proposal?.work;
  if (given) readyToSend(given);
  const to = otherOf(before, caller.ownerGhii);
  await notBlocked(deps, caller, to.ghii, to.name);
  let sentNow = false;
  // The count and the send are one step (withinUnansweredBound), so drafts sent together stop at the bound.
  const m = await withinUnansweredBound(deps, caller.ownerGhii, to, () => sendDraft(deps, before, () => changeMatter(deps, caller.ownerGhii, id, (live, at) => {
    sentNow = false;
    notEnded(live);
    if (live.state !== 'draft') return;
    const p = live.proposal;
    if (!p) throw new MatterRefusal(409, 'NO_PROPOSAL', 'There is no work in this draft.');
    const work: MatterWork | undefined = changed ?? p.work;
    if (!work) throw new MatterRefusal(409, 'NO_PROPOSAL', 'There is no work in this draft.');
    readyToSend(work);
    p.work = work;
    p.agreed = { [caller.ownerGhii]: byOf(caller, at) };
    live.state = 'open';
    live.sent_at = at;
    sentNow = true;
  })), id);
  if (sentNow) await tell(deps, m, caller.ownerGhii, 'work', m.proposal?.summary);
  return m;
}

/** The hash of what was agreed: the words, the tasks and the work, not who pressed when. */
export const agreementHash = (a: { summary: string; decisions: string[]; tasks: MatterTask[]; work?: MatterWork }): string =>
  `sha256:${createHash('sha256').update(stableStringify({
    summary: a.summary, decisions: a.decisions,
    tasks: a.tasks.map(t => ({ id: t.id, what: t.what, who: t.who, due: t.due ?? null })),
    ...(a.work ? { work: a.work } : {}),
  })).digest('hex')}`;

function openProposal(m: Matter, rev: unknown) {
  openForWork(m);
  const p = m.proposal;
  if (!p) throw new MatterRefusal(409, 'NO_PROPOSAL', 'There is no open proposal in this matter.');
  if (p.rev !== rev) throw new MatterRefusal(409, 'PROPOSAL_CHANGED', `The proposal is now revision ${p.rev}. Read it, show it to the person, and name rev ${p.rev}.`);
  return p;
}

/** Say yes to the proposal named by `rev`. The second yes makes the agreement. */
export async function agree(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayAgree(caller);
  let made: MatterAgreement | null = null;
  const m = await changeMatter(deps, caller.ownerGhii, id, (live, at) => {
    made = null;
    // The same yes sent twice (a retry after a lost answer) finds the agreement it made.
    if (live.state !== 'ended' && !live.proposal && live.agreement?.rev === body.rev) return;
    const p = openProposal(live, body.rev);
    if (p.returned) throw new MatterRefusal(409, 'PROPOSAL_RETURNED', 'This proposal was returned with a reason. Propose a changed one.');
    actIn(live, caller.ownerGhii, at);
    p.agreed[caller.ownerGhii] ??= byOf(caller, at);
    if (!live.people.every(x => x.state === 'in' && p.agreed[x.ghii])) return;
    made = {
      rev: p.rev, summary: p.summary, decisions: p.decisions, tasks: p.tasks, ...(p.work ? { work: p.work } : {}),
      by: p.by, agreed: p.agreed, at, hash: agreementHash(p),
    };
    live.agreement = made;
    live.proposal = null;
    live.state = p.tasks.length ? 'agreed' : 'done';
  });
  if (made) {
    const a = made as MatterAgreement;
    await Promise.all(m.people.map(p => keepCopy(deps, m, a, p.ghii)));
    await tell(deps, m, caller.ownerGhii, a.work ? 'work_taken' : 'agreed', a.summary);
  }
  return m;
}

/** Each person's own copy, in their own memory, where their AIs find it and where it stays. */
async function keepCopy(deps: MatterDeps, m: Matter, a: MatterAgreement, ghii: string): Promise<void> {
  try {
    await updateMemoryRecord(deps.storage, ghii, `matter.${m.id}`, () => ({
      value: {
        type: 'aimeat.matter/v1', matter: m.id, title: m.title, goal: m.goal, with: otherOf(m, ghii).name,
        people: m.people.map(p => ({ account: p.ghii, name: p.name })),
        summary: a.summary, decisions: a.decisions, tasks: a.tasks, ...(a.work ? { work: a.work } : {}),
        agreed: Object.values(a.agreed), agreed_at: a.at, revision: a.rev, hash: a.hash,
      },
      visibility: 'owner', tags: ['matter', 'agreement'],
    }));
    // The account can be erased between the yes and this write: a copy that landed after it goes again.
    if (!await sameAccount(deps.storage, ghii, m)) await deps.storage.deleteMemorySubtree(ghii, `matter.${m.id}`);
  } catch (err) {
    // The agreement stands in the matter itself; the copy is written again by the next agreement.
    logger.warn('matter: the agreement copy was not written', { matter: m.id, person: ghii, error: String(err) });
  }
}

/** Send the proposal back with the reason. It stops being open for a yes until somebody proposes again. */
export async function returnProposal(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayWrite(caller);
  const reason = text(body.reason, 'reason', MAX_TEXT, true);
  const why = whyOf(body.why);
  let work = false;
  const m = await changeMatter(deps, caller.ownerGhii, id, (live, at) => {
    const p = openProposal(live, body.rev);
    actIn(live, caller.ownerGhii, at);
    // One's own work is taken back, not returned: only the receiver's reasons are counted (work.ts).
    work = !!p.work && p.by.person !== caller.ownerGhii;
    if (work && !p.returned) live.returns = [...(live.returns ?? []), { why, at }].slice(-MAX_RETURNS);
    p.returned = { reason, ...(work ? { why } : {}), by: byOf(caller, at) };
    p.agreed = {};
  });
  await tell(deps, m, caller.ownerGhii, work ? 'work_returned' : 'returned', reason);
  return m;
}

/** Mark one's own task of the agreement done, or not done after all. */
export async function setTaskDone(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayWrite(caller);
  let finished = false;
  const m = await changeMatter(deps, caller.ownerGhii, id, (live, at) => {
    openForWork(live);
    const t = live.agreement?.tasks.find(x => x.id === body.task_id);
    if (!t || !live.agreement) throw new MatterRefusal(404, 'NO_SUCH_TASK', 'There is no task with that id in the agreement.');
    if (t.who !== caller.ownerGhii) throw new MatterRefusal(403, 'NOT_YOURS', 'The person who does the task marks it.');
    if (body.done === false) delete t.done_at; else t.done_at ??= at;
    const all = live.agreement.tasks.every(x => x.done_at);
    finished = all && live.state !== 'done';
    live.state = all && !live.proposal ? 'done' : 'agreed';
  });
  if (finished && m.state === 'done') await tell(deps, m, caller.ownerGhii, 'done');
  return m;
}

/** The person's private note on the matter: only they and their own AIs read it. */
export async function writeNote(deps: MatterDeps, caller: CallerContext, id: string, body: Body): Promise<Matter> {
  mayWrite(caller);
  const note = text(body.note, 'note', MAX_NOTE);
  const { matter } = await openMatter(deps.storage, caller.ownerGhii, id);
  await setNote(deps, caller.ownerGhii, id, note);
  return matter;
}
