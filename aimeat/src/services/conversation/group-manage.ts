/**
 * @file src/services/conversation/group-manage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Group chat as a person (or an agent acting for them) uses it: open a group with the
 *   people they choose, add and remove members, leave, and answer an invitation. The thread itself,
 *   its fan-out and its sends are conversation-group.ts; this file decides WHO is in it.
 *
 *   Four rulings by Jouni, 2026-10-21 (wish-ryhm-keskustelu-viestit-puolelle):
 *     1. Members live on this node. Another node's identity is refused per person, by name.
 *     2. A person joins DIRECTLY only when their contact book already accepts the one who adds them.
 *        Everybody else is INVITED: they read and receive nothing until they accept. Without this a
 *        group is a way round the first-contact gate, since a group send has no gate of its own.
 *     3. A member who joins later sees what is written from then on, not the history. That is what
 *        the mailbox model gives (one copy per mailbox, written at send time), so nothing is copied.
 *     4. The one who opened the group manages its members. Anybody may leave. When the manager's
 *        account leaves, the role passes to the next person still in the thread.
 *
 *   An account is one party throughout, as everywhere in messaging: an owner's agent acts for the
 *   owner (isSameOwner), so the owner may manage a group their agent opened, and an owner's own
 *   agents join directly.
 *
 *   A thread opened through a named address (`support@operators`) is not a group anybody manages:
 *   its membership is a role, resolved by message-alias.ts. Every change here refuses it.
 * @structure
 *   - classifyMember() — added, invited or refused, for one identity, as the one adding them sees it
 *   - startGroupConversation() — open a group and send its first message
 *   - changeGroupMembers() — the manager adds and removes
 *   - leaveGroupConversation() — a member leaves
 *   - takeRemovedAgentOutOfGroups() — a removed agent's place goes to its owner
 *   - answerGroupInvitation() — an invitee accepts or declines
 *   - listGroupInvitations() — the open invitations of one mailbox
 *   - groupView() — the thread's membership as a reader is told it
 *   - readGroupFor() — the same, read by id, for a member only
 * @usage
 *   const r = await startGroupConversation(ctx, { actor, members: ['bob', 'carol'], subject, body });
 * @version-history
 *   2026-12-28 — With the message limits on, a person the actor added to an organism directly is invited to
 *     the group, not taken in at once (contact/acceptance.ts `limited`; security review portion 85, D-1).
 *   2026-12-27 — The limits toward new people are asked for the sending account (consumer accounts phase 6).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.5.0 — 2026-12-27 — An invitation counts as a person the account writes to for the first time today
 *     (NEW_PEOPLE_LIMIT), and with messages.one_until_accepted on, nobody with a message of the account
 *     waiting is invited (AWAITING_ACCEPTANCE; message/account-limits.ts; consumer accounts phase 5).
 *   v1.4.5 — 2026-12-26 — A change of the members and leaving answer CONVERSATION_NOT_FOUND to an account with no
 *     relation to the group (group.ts knowsGroup; consumer accounts phase 3).
 *   v1.4.4 — 2026-12-26 — An unlisted agent hidden from the one who adds it answers as one that does not
 *     exist (known/agent.ts).
 *   v1.4.3 — 2026-12-25 — A removed agent's invitations are read page by page to the end (security review
 *     portion 59, F-735a81df22).
 *   v1.4.2 — 2026-12-23 — readGroupFor writes the owner's feed line for an agent that reaches the group
 *     only on messages:read-as-owner (security review portion 38, F-910faa33af).
 *   v1.4.1 — 2026-12-22 — A group the removed agent had left but still managed is its owner's too, also when
 *     only an outside app of the owner is still in it (security review portion 31, rounds 12 and 13).
 *   v1.4.0 — 2026-12-22 — takeRemovedAgentOutOfGroups(): a removed agent's place goes to its owner, so a new
 *     agent of the same name reads no group of the old one (security review portion 31).
 *   v1.3.0 — 2026-12-22 — Security review portion 32. Removing a person takes their agents out too, and names
 *     each (F-6fa58f7d09). Every change is made on the stored member list with the row held, so two
 *     changes that cross each other both hold (F-53679ba314). A change that adds somebody asks the team
 *     approval and takes the account's send limit, and one person is invited to groups by one account at
 *     most MAX_INVITATIONS_PER_DAY times a day (F-9bb51bf44e, F-6bf89ca395). A co-member of a closed
 *     organism joins directly, as their direct message is accepted (contact/acceptance.ts, C4).
 *   v1.2.1 — 2026-12-16 — An add or a remove by a home address is compared as the member account the group holds; the
 *     invitation copy says to answer with as_owner (change-prover run of phase B.3).
 *   v1.2.0 — 2026-12-16 — A person of another server joins through their member account here, and their home hears of the
 *     invitation or the add (federation phase B.3).
 *   2026-12-16 — readGroupFor asks readsGroupThread (group.ts): an agent that reaches a group only through
 *     its owner reads its members with messages:read-as-owner; sending and managing members unchanged
 *     (decision-an-agent-reads-its-owner-s-group-dm-copies-with-messages-rea, security review portion 20).
 *   v1.1.1 — 2026-11-14 — notify() passes i18n so the notification is written in its recipient's
 *     language (notiftext.group_invitation, group_added and their _untitled forms).
 *   v1.1.0 — 2026-10-26 — classifyMember adds a colleague directly on a node with members see each other
 *     on (areColleagues, services/contact/colleagues.ts); a block still refuses first.
 *   v1.0.0 — 2026-10-21 — Initial: user-created group chat on the Messages page.
 */
import type { ConversationRecord, DirectMessageAttachment } from '../../storage/interface.js';
import type { DeliveryCtx } from '../message-delivery/delivery.js';
import {
  MAX_GROUP_PARTICIPANTS, createGroupConversation, emitGroupChange, knowsGroup, readsGroupThread, sendGroupMessage,
} from '../message-group/group.js';
import { isParticipant } from '../message-record/participant.js';
import { agentAddressHidden } from '../known/agent.js';
import { acceptedAlready } from '../contact/acceptance.js';
import { blockedSenderAccount } from '../contact-record/same-account.js';
import { normalizeContactId } from '../contact/contacts.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { isIdentityShaped, localIdentityExists, missingIdentityReason } from '../account-name/local-identity.js';
import { notify } from '../notify.js';
import { isSameOwner, localAccountName, ownerGhiiOf, parseGaiiLoose } from '../../utils/gaii.js';
import { deliveryTargetFor } from '../../utils/messaging.js';
import { isErasureReservation } from '../account/erasure-reservation.js';
import { withoutMembers, managerAfter } from '../../utils/conversation-members.js';
import { checkSendLimit, type SendLimitMark } from '../message-record/send-limit.js';
import { awaitingAcceptanceWords, messageLimitsOn, senderIsOperator, standingWith, takeNewPeople } from '../message/account-limits.js';
import { rateBuckets } from '../rate-buckets.js';
import { teamAgentGate } from '../team-record/action-gate.js';
import { noteStandingUse } from '../ai-standing/use.js';
import { findMemberAccount } from '../member-account/lookup.js';
import { randomUUID } from 'node:crypto';
import { homeOfMemberAccount, forwardToHome } from '../federation/member-account/forward-home.js';

/** A group's title: shown in every member's list, so a group without one cannot be told apart. */
export const MAX_GROUP_SUBJECT = 200;

/**
 * Invitations one account sends one person in a day, all its groups together. An invitation rings the
 * bell of somebody who has not accepted the sender, and it can be sent again after a decline or a
 * removal, so the number is held per person and not per group.
 */
export const MAX_INVITATIONS_PER_DAY = 20;
const takeInvitation = rateBuckets(24 * 60 * 60_000);

export type MemberRefusal = 'INVALID_IDENTITY' | 'NOT_FOUND' | 'CROSS_NODE_UNSUPPORTED' | 'BLOCKED' | 'IS_MANAGER' | 'INVITED_TOO_OFTEN'
  | 'NEW_PEOPLE_LIMIT' | 'AWAITING_ACCEPTANCE';

/** What happened to one name the caller gave. */
export type MemberOutcome =
  | { identity: string; result: 'added' | 'invited' | 'removed' | 'already' }
  | { identity: string; result: 'refused'; code: MemberRefusal; message: string };

export type GroupManageError =
  | 'INVALID_INPUT' | 'NO_MEMBERS' | 'TOO_MANY_PARTICIPANTS' | 'CONVERSATION_NOT_FOUND'
  | 'NOT_A_PARTICIPANT' | 'NOT_THE_MANAGER' | 'NOT_A_GROUP' | 'NOT_INVITED' | 'RATE_LIMITED';

export type GroupFailure = {
  ok: false; message: string; members?: MemberOutcome[]; retryAfterSec?: number;
  /** One of the codes above, or the team approval's own code (services/team-record/action-gate.ts), which
   *  comes with its status. */
  code: GroupManageError | (string & {});
  status?: number;
};

/** The membership of a thread as one reader is told it. Invitations are shown to members only. */
export interface GroupView {
  conversation_id: string;
  subject: string | null;
  manager: string;
  participants: string[];
  invited: string[];
  /** May this reader add and remove members? */
  you_manage: boolean;
}

export function groupView(convo: ConversationRecord, reader: string): GroupView {
  return {
    conversation_id: convo.id,
    subject: convo.subject ?? null,
    manager: convo.createdBy,
    participants: convo.participants,
    invited: convo.invited ?? [],
    you_manage: !convo.alias && isSameOwner(convo.createdBy, reader),
  };
}

/**
 * The group as `reader` is told it, or null when there is no such group or the reader may not read it.
 * The two answers are one on purpose: the subject and the members are the members' business. The rule
 * is the thread read's (group.ts readsGroupThread): an agent that reaches the group only through its
 * owner reads it with messages:read-as-owner (`readsOwnerMailbox`; decision of 2026-12-16).
 */
export async function readGroupFor(ctx: Pick<DeliveryCtx, 'storage'>, conversationId: string, reader: string, readsOwnerMailbox = false): Promise<GroupView | null> {
  const convo = await ctx.storage.getConversation(conversationId);
  if (!convo || !readsGroupThread(convo, reader, readsOwnerMailbox)) return null;
  if (readsOwnerMailbox && !readsGroupThread(convo, reader, false)) noteStandingUse(reader, ['messages:read-as-owner']);
  return groupView(convo, reader);
}

/** The live member account here of `homeGhii`, a person of another server, or null. */
async function liveMemberAccountOf(storage: DeliveryCtx['storage'], homeGhii: string): Promise<string | null> {
  const rec = await findMemberAccount(storage, homeGhii);
  if (!rec) return null;
  const owner = await storage.getOwner(localAccountName(rec.ghii));
  return owner && !owner.disabledAt && owner.managedBy === `federation:${parseGaiiLoose(homeGhii).node}` ? rec.ghii : null;
}

/** An identity as a group holds it: a person of another server as their live member account here, if any. */
async function asGroupIdentity(ctx: DeliveryCtx, identity: string): Promise<string> {
  if (!identity || parseGaiiLoose(identity).node === ctx.config.nodeId) return identity;
  return (await liveMemberAccountOf(ctx.storage, identity)) ?? identity;
}

/**
 * Added, invited or refused: one identity, as `actor` adding them sees it.
 *
 * Added means the person's own contact book already accepts the actor's account (the actor, the
 * account behind it, or an agent of it they accepted), or the identity is the actor's own account.
 * A block on either refuses, and says so the way a 1:1 send says so. Everything else is an invitation.
 * `limited`: the limits toward new people hold for the actor (limitsHold), so a person the actor added
 * to an organism directly is invited.
 */
export async function classifyMember(ctx: DeliveryCtx, actor: string, raw: string, limited = false): Promise<MemberOutcome> {
  const { config, storage } = ctx;
  let identity = normalizeContactId(String(raw ?? ''), config.nodeId);
  if (!isIdentityShaped(identity)) {
    return { identity, result: 'refused', code: 'INVALID_IDENTITY', message: `"${raw}" is not a person, an agent or an app on this node.` };
  }
  if (parseGaiiLoose(identity).node !== config.nodeId) {
    // A person of another server takes part through their member account here: the thread stays on
    // this server, and each message reaches them at home as a copy (federation phase B.3).
    const account = await liveMemberAccountOf(storage, identity);
    if (!account) {
      return { identity, result: 'refused', code: 'CROSS_NODE_UNSUPPORTED', message: `${identity} is on another server and has no member account here. They get one by signing in here once with their home account; then they can be added.` };
    }
    identity = account;
  }
  if (!(await localIdentityExists(storage, config, identity)) || await agentAddressHidden(storage, config, identity, { principal: actor })) {
    return { identity, result: 'refused', code: 'NOT_FOUND', message: missingIdentityReason(identity) };
  }
  if (isSameOwner(identity, actor)) return { identity, result: 'added' };

  const mailbox = deliveryTargetFor(identity);
  if (await blockedSenderAccount(storage, mailbox, actor)) {
    return { identity, result: 'refused', code: 'BLOCKED', message: `${identity} is not taking messages from you.` };
  }
  // A contact with the actor, or with the account behind an agent that acts for it. Past that, the
  // reasons a direct message is accepted for (contact/acceptance.ts).
  const actorAccount = deliveryTargetFor(actor);
  const contacts = await Promise.all([...new Set([actor, actorAccount])].map(id => storage.getContact(mailbox, id)));
  if (contacts.some(c => c?.state === 'accepted') || await acceptedAlready(ctx, mailbox, actor, { limited })) {
    return { identity, result: 'added' };
  }
  return { identity, result: 'invited' };
}

/**
 * Do the limits toward people who have not accepted the actor hold here (message/account-limits.ts)? Not
 * for an operator in person; `byAgent` says that an agent acts in the owner's name.
 */
const limitsHold = async (ctx: DeliveryCtx, actor: string, byAgent: boolean): Promise<boolean> =>
  await messageLimitsOn(ctx, actor) && !(!byAgent && await senderIsOperator(ctx.storage, actor));

/**
 * Count each invitation among the outcomes against the account that sends it, and refuse by name the
 * person it has invited too often today: MAX_INVITATIONS_PER_DAY times, or once with
 * messages.one_until_accepted on. Everybody else on the list goes.
 *
 * An invitee has not accepted the actor, so the limits toward such people hold too
 * (message/account-limits.ts): the number of them in a day, and nobody with a message of this account
 * waiting. `limits` is limitsHold's answer.
 */
async function countInvitations(ctx: DeliveryCtx, actor: string, outcomes: MemberOutcome[], limits: boolean): Promise<MemberOutcome[]> {
  const oneUntilAccepted = limits && ctx.config.messagesOneUntilAccepted;
  const most = oneUntilAccepted ? 1 : MAX_INVITATIONS_PER_DAY;
  const out: MemberOutcome[] = [];
  for (const o of outcomes) {
    // Somebody who blocked the account has the answer of somebody whose message waits.
    if (oneUntilAccepted && o.result === 'refused' && o.code === 'BLOCKED') {
      out.push({ ...o, code: 'AWAITING_ACCEPTANCE', message: awaitingAcceptanceWords(o.identity) });
      continue;
    }
    if (o.result !== 'invited') { out.push(o); continue; }
    if (limits) {
      const standing = await standingWith(ctx, { senderGhii: actor, recipientGhii: o.identity });
      if (oneUntilAccepted && standing === 'waiting') {
        out.push({ identity: o.identity, result: 'refused', code: 'AWAITING_ACCEPTANCE', message: awaitingAcceptanceWords(o.identity) });
        continue;
      }
      const full = standing === 'accepted' ? null : await takeNewPeople(ctx, actor, [deliveryTargetFor(o.identity)]);
      if (full) {
        out.push({ identity: o.identity, result: 'refused', code: 'NEW_PEOPLE_LIMIT', message: full.message });
        continue;
      }
    }
    const counted = takeInvitation(`${ownerGhiiOf(actor)} ${deliveryTargetFor(o.identity)}`, most);
    if (counted.ok) { out.push(o); continue; }
    out.push({
      identity: o.identity, result: 'refused', code: 'INVITED_TOO_OFTEN',
      message: `${o.identity} has had ${most} group invitation${most === 1 ? '' : 's'} from this account in a day, the most one person gets from one account. `
        + `Try again in ${Math.ceil(counted.retryAfterSec / 3600)} hours, or ask them to accept you as a contact: then they join at once.`,
    });
  }
  return out;
}

const joins = (o: MemberOutcome): boolean => o.result === 'added' || o.result === 'invited';

/** Classify a list once per distinct identity, leaving out the actor and anyone already listed. */
async function classifyAll(ctx: DeliveryCtx, actor: string, raws: string[], skip: Set<string>, limits: boolean): Promise<MemberOutcome[]> {
  const out: MemberOutcome[] = [];
  const seen = new Set<string>();
  for (const raw of raws) {
    // A person of another server is compared as the member account the group holds (change-prover run of phase B.3).
    const identity = await asGroupIdentity(ctx, normalizeContactId(String(raw ?? ''), ctx.config.nodeId));
    if (!identity || seen.has(identity) || identity === actor) continue;
    seen.add(identity);
    if (skip.has(identity)) { out.push({ identity, result: 'already' }); continue; }
    out.push(await classifyMember(ctx, actor, identity, limits));
  }
  return out;
}

/** Tell the people a change reached: an invitee is asked, a person added directly is told. */
async function tellMembers(ctx: DeliveryCtx, convo: ConversationRecord, actor: string, outcomes: MemberOutcome[]): Promise<void> {
  const subject = convo.subject ?? 'a group';
  for (const o of outcomes) {
    if (o.result !== 'invited' && o.result !== 'added') continue;
    const mailbox = deliveryTargetFor(o.identity);
    if (mailbox === deliveryTargetFor(actor)) continue;
    await notify(ctx.storage, mailbox, o.result === 'invited'
      ? {
        type: 'group_invitation', wordsBy: actor,
        title: `${actor} invites you to the group "${subject}"`,
        body: 'You see the group and its messages once you accept.',
        link: '/v1/profile#inbox',
        i18n: { key: convo.subject ? 'group_invitation' : 'group_invitation_untitled', vars: { who: actor, subject } },
      }
      : {
        type: 'group_added', wordsBy: actor,
        title: `${actor} added you to the group "${subject}"`,
        body: 'You see the messages written from now on.',
        link: `/v1/profile#inbox/${convo.id}`,
        i18n: { key: convo.subject ? 'group_added' : 'group_added_untitled', vars: { who: actor, subject } },
      });
    // A member account of a person of another server: their home is told too, with how to answer
    // through it (federation phase B.3).
    const home = await homeOfMemberAccount(ctx.storage, mailbox);
    if (home) {
      void forwardToHome(ctx, mailbox, home, {
        id: randomUUID(), senderGhii: ownerGhiiOf(actor),
        subject: o.result === 'invited' ? `Invitation to the group "${subject}"` : `Added to the group "${subject}"`,
        body: o.result === 'invited'
          ? `${actor} invites you to the group "${subject}" (${convo.id}) on ${ctx.config.nodeId}. Ask your AI to accept it there: aimeat_dm_group_answer with node ${ctx.config.nodeId} and as_owner true (it answers in your name).`
          : `${actor} added you to the group "${subject}" (${convo.id}) on ${ctx.config.nodeId}. Its messages reach you here; your AI answers there with node ${ctx.config.nodeId}.`,
        createdAt: new Date().toISOString(),
      });
    }
  }
}

export interface StartGroupInput {
  actor: string;
  members: string[];
  subject: string;
  body: string;
  attachments?: DirectMessageAttachment[];
  aiProvenanceId?: string;
  sentByAgent?: string;
  sentByAgentName?: string;
  sendLimit?: SendLimitMark;
}

export type StartGroupResult =
  | { ok: true; conversation: ConversationRecord; messageId: string; delivered: number; members: MemberOutcome[] }
  | GroupFailure;

/**
 * Open a group and send its first message.
 *
 * The first message is part of opening it, not a second step: the Messages list is built from the
 * copies in each mailbox, so a group with no message would show nowhere, and "start a group" without
 * anything said in it is not what a person does. Members who are refused are named in the answer and
 * the group opens without them, as long as one other member remains.
 */
export async function startGroupConversation(ctx: DeliveryCtx, input: StartGroupInput): Promise<StartGroupResult> {
  const subject = String(input.subject ?? '').trim();
  if (!subject || subject.length > MAX_GROUP_SUBJECT) {
    return { ok: false, code: 'INVALID_INPUT', message: `A group needs a name of 1 to ${MAX_GROUP_SUBJECT} characters.` };
  }
  if (!String(input.body ?? '').trim()) {
    return { ok: false, code: 'INVALID_INPUT', message: 'A group opens with a first message. Write one.' };
  }
  if (input.members.length > MAX_GROUP_PARTICIPANTS * 2) {
    return { ok: false, code: 'TOO_MANY_PARTICIPANTS', message: `A group holds at most ${MAX_GROUP_PARTICIPANTS} participants.` };
  }
  const limits = await limitsHold(ctx, input.actor, !!input.sentByAgent);
  const members = await countInvitations(ctx, input.actor, await classifyAll(ctx, input.actor, input.members, new Set(), limits), limits);
  const added = members.filter(m => m.result === 'added').map(m => m.identity);
  const invited = members.filter(m => m.result === 'invited').map(m => m.identity);
  if (!added.length && !invited.length) {
    return { ok: false, code: 'NO_MEMBERS', message: 'Nobody you named can be in this group. The reasons are in `members`.', members };
  }

  const created = await createGroupConversation(ctx, { createdBy: input.actor, participants: added, invited, subject });
  if (!created.ok) {
    return { ok: false, code: created.code === 'TOO_MANY_PARTICIPANTS' ? 'TOO_MANY_PARTICIPANTS' : 'INVALID_INPUT', message: created.message, members };
  }
  const sent = await sendGroupMessage(ctx, {
    conversationId: created.conversation.id,
    senderGhii: input.actor,
    body: input.body,
    attachments: input.attachments,
    aiProvenanceId: input.aiProvenanceId,
    sentByAgent: input.sentByAgent,
    sentByAgentName: input.sentByAgentName,
    sendLimit: input.sendLimit,
  });
  if (!sent.ok) {
    // Only the send limit can refuse a participant's first message, and the caller took that turn
    // before calling. Answered rather than thrown, so the group is still named in the answer.
    return { ok: false, code: sent.code === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'NOT_A_PARTICIPANT',
      message: sent.code === 'RATE_LIMITED' ? sent.message : 'The first message could not be sent.',
      ...(sent.code === 'RATE_LIMITED' ? { retryAfterSec: sent.retryAfterSec } : {}), members };
  }
  await tellMembers(ctx, created.conversation, input.actor, members.filter(m => m.result === 'invited'));
  return { ok: true, conversation: created.conversation, messageId: sent.messageId, delivered: sent.delivered, members };
}

/** The thread, if it is a group this actor may change. */
async function managedGroup(ctx: DeliveryCtx, actor: string, conversationId: string): Promise<{ ok: true; convo: ConversationRecord } | GroupFailure> {
  const convo = await ctx.storage.getConversation(conversationId);
  if (!convo || !(await knowsGroup(ctx.storage, convo, actor))) return { ok: false, code: 'CONVERSATION_NOT_FOUND', message: 'No such group.' };
  if (!isParticipant(convo, actor)) return { ok: false, code: 'NOT_A_PARTICIPANT', message: 'You are not in this group.' };
  if (convo.alias) return { ok: false, code: 'NOT_A_GROUP', message: `${convo.alias} is answered by whoever holds that role; its members are not chosen by hand.` };
  return { ok: true, convo };
}

export interface ChangeMembersInput {
  actor: string; conversationId: string; add?: string[]; remove?: string[];
  /** The caller, when it is an agent that acts in its owner's name: the team approval is asked of it. */
  principal?: string;
}
export type ChangeMembersResult = { ok: true; conversation: ConversationRecord; members: MemberOutcome[] } | GroupFailure;

/**
 * The manager adds and removes members. Adding follows the same rule as opening: a person whose
 * contact book accepts the manager joins, anybody else is invited. Removing takes a member or an open
 * invitation away, and a person goes with their agents, as in leaving: an agent in the thread counts
 * as its owner. The manager's own account cannot be removed here; it leaves instead.
 *
 * A change that adds somebody is a send: a team's agent waits for its lead, and it takes one turn of
 * the account's send limit, as opening the group does (group-open.ts). Nothing is written before both.
 * The names are looked up first, and the change is then made on the member list as it stands.
 */
export async function changeGroupMembers(ctx: DeliveryCtx, input: ChangeMembersInput): Promise<ChangeMembersResult> {
  const found = await managedGroup(ctx, input.actor, input.conversationId);
  if (!found.ok) return found;
  const { convo } = found;
  const notManager = (manager: string): GroupFailure =>
    ({ ok: false, code: 'NOT_THE_MANAGER', message: `Only ${manager}, who manages this group, adds and removes members. You may leave it.` });
  if (!isSameOwner(convo.createdBy, input.actor)) return notManager(convo.createdBy);

  const removals: string[] = [];
  for (const raw of input.remove ?? []) {
    removals.push(await asGroupIdentity(ctx, normalizeContactId(String(raw ?? ''), ctx.config.nodeId)));
  }
  const kept = removeFrom(convo, removals);
  const limits = await limitsHold(ctx, input.actor, (input.principal ?? input.actor) !== input.actor);
  let additions = await classifyAll(ctx, input.actor, input.add ?? [], new Set([...kept.participants, ...kept.invited]), limits);
  if (additions.some(joins)) {
    const teamHeld = await teamAgentGate(ctx, input.principal ?? input.actor, 'send',
      { conversation: convo.id, add: additions.filter(joins).map(o => o.identity) }, 'add people to a group conversation');
    if (teamHeld) return { ok: false, status: teamHeld.status, code: teamHeld.code, message: teamHeld.message };
    const limited = checkSendLimit(input.actor, undefined);
    if (limited) return { ok: false, code: 'RATE_LIMITED', message: limited.message, retryAfterSec: limited.retryAfterSec };
  }
  additions = await countInvitations(ctx, input.actor, additions, limits);

  // Applied to the stored list with the row held: a member who left, or an invitee who answered, since
  // the read above stays as they are now.
  const change: { refused?: GroupFailure; removed: MemberOutcome[]; added: MemberOutcome[] } = { removed: [], added: [] };
  const updated = await ctx.storage.changeConversation(convo.id, current => {
    if (!isParticipant(current, input.actor) || !isSameOwner(current.createdBy, input.actor)) {
      change.refused = notManager(current.createdBy);
      return null;
    }
    const left = removeFrom(current, removals);
    const here = new Set([...left.participants, ...left.invited]);
    change.removed = left.outcomes;
    change.added = additions.map(o => (joins(o) && here.has(o.identity) ? { identity: o.identity, result: 'already' } : o));
    const participants = [...left.participants, ...change.added.filter(o => o.result === 'added').map(o => o.identity)];
    const invited = [...left.invited, ...change.added.filter(o => o.result === 'invited').map(o => o.identity)];
    if (participants.length + invited.length > MAX_GROUP_PARTICIPANTS) {
      change.refused = { ok: false, code: 'TOO_MANY_PARTICIPANTS', message: `A group holds at most ${MAX_GROUP_PARTICIPANTS} participants.`, members: [...change.removed, ...change.added] };
      return null;
    }
    return { participants, invited };
  });
  if (change.refused) return change.refused;
  if (!updated) return { ok: false, code: 'CONVERSATION_NOT_FOUND', message: 'No such group.' };

  const { conversation, additions: settled } = await withoutErasedSince(ctx, updated, change.added);
  await tellMembers(ctx, conversation, input.actor, settled);
  emitGroupChange(conversation, change.removed.filter(o => o.result === 'removed').map(o => o.identity));
  return { ok: true, conversation, members: [...change.removed, ...settled] };
}

/**
 * The membership without the people and agents `removals` names, and what happened to each. A person
 * takes every agent and app of their account out with them, each named in the outcomes; an agent goes
 * alone. The manager's account is refused.
 */
function removeFrom(convo: ConversationRecord, removals: string[]): { participants: string[]; invited: string[]; outcomes: MemberOutcome[] } {
  let left = { participants: convo.participants, invited: convo.invited ?? [], createdBy: convo.createdBy };
  const outcomes: MemberOutcome[] = [];
  for (const identity of removals) {
    if (isSameOwner(identity, convo.createdBy)) {
      outcomes.push({ identity, result: 'refused', code: 'IS_MANAGER', message: 'The manager leaves the group instead of being removed.' });
      continue;
    }
    const goes = goesWith(identity);
    for (const gone of [...left.participants, ...left.invited].filter(goes)) outcomes.push({ identity: gone, result: 'removed' });
    left = withoutMembers(left, goes);
  }
  return { participants: left.participants, invited: left.invited, outcomes };
}

/** Who goes when `identity` goes: a person with their whole account, an agent or an app alone. */
const goesWith = (identity: string): ((member: string) => boolean) =>
  (parseGaiiLoose(identity).agent ? member => member === identity : member => isSameOwner(member, identity));

/**
 * The names a change added, checked once more after the write: an account erased between the lookup
 * and the write had left the thread already, and its name is free for the next person to register.
 */
async function withoutErasedSince(ctx: DeliveryCtx, convo: ConversationRecord, additions: MemberOutcome[]): Promise<{ conversation: ConversationRecord; additions: MemberOutcome[] }> {
  const settled: MemberOutcome[] = [];
  const erased = new Set<string>();
  for (const o of additions) {
    if (!joins(o) || await localIdentityExists(ctx.storage, ctx.config, o.identity) !== false) { settled.push(o); continue; }
    erased.add(o.identity);
    settled.push({ identity: o.identity, result: 'refused', code: 'NOT_FOUND', message: missingIdentityReason(o.identity) });
  }
  if (!erased.size) return { conversation: convo, additions };
  const conversation = await ctx.storage.changeConversation(convo.id, current => withoutMembers(current, m => erased.has(m)));
  return { conversation: conversation ?? convo, additions: settled };
}

export type LeaveGroupResult = { ok: true; conversation: ConversationRecord; manager: string } | GroupFailure;

/**
 * Leave a group. A person leaves with their agents, because an agent in the thread would keep them in
 * it (an agent counts as its owner). An agent leaves alone. When the manager's account is gone, the
 * role passes to the next person still in the thread, or the next identity when no person remains.
 */
export async function leaveGroupConversation(ctx: DeliveryCtx, input: { actor: string; conversationId: string }): Promise<LeaveGroupResult> {
  const found = await managedGroup(ctx, input.actor, input.conversationId);
  if (!found.ok) return found;
  const { convo } = found;
  const updated = await ctx.storage.changeConversation(convo.id, current => withoutMembers(current, goesWith(input.actor))) ?? convo;
  emitGroupChange(updated, [input.actor]);
  return { ok: true, conversation: updated, manager: updated.createdBy };
}

/**
 * A removed agent leaves its groups (services/agent/internal/forget-agent-grants.ts). Its place goes to its owner,
 * whose mailbox the group's messages went to already, so the owner keeps the thread and a new agent of
 * the same name reads none of it. A group the agent opened is the owner's from then on, also one the agent
 * left, which it still managed for the owner (utils/conversation-members.ts managerAfter): a support thread
 * keeps the one who opened it among its members (message/alias.ts refreshSupportParticipants). An open
 * invitation of the agent goes, and one of the owner's when the owner takes the place. An owner with no
 * account any more gets no place: the next holder of the name would read the thread.
 */
export async function takeRemovedAgentOutOfGroups(ctx: Pick<DeliveryCtx, 'storage'>, gaii: string): Promise<void> {
  const ownerGhii = ownerGhiiOf(gaii);
  const owner = await ctx.storage.getOwner(localAccountName(ownerGhii));
  const keeps = !!owner && !isErasureReservation(owner);
  // The agent manages a group it is not in only while somebody of its owner's account is in it.
  const [agents, outsideApps] = await Promise.all([
    loadOwnerAgents(ctx.storage, localAccountName(ownerGhii)), ctx.storage.getEcosystemAppsByOwner(localAccountName(ownerGhii)),
  ]);
  const ofAccount = [gaii, ownerGhii, ...agents.map(a => a.gaii), ...outsideApps.map(a => a.geai)];
  const groups = new Set(Object.values(await ctx.storage.listConversationsForParticipants([...new Set(ofAccount)])).flat().map(g => g.id));
  // Page by page to the end: the storage answers at most 500 of the mailbox's invitations at a time.
  for (let after: string | undefined = ''; after !== undefined;) {
    const page: ConversationRecord[] = await ctx.storage.listConversationsInvitingMailbox(ownerGhii, { limit: 500, after });
    for (const g of page) groups.add(g.id);
    after = page.length === 500 ? page[page.length - 1].id : undefined;
  }
  for (const id of groups) {
    let changed = false;
    const updated = await ctx.storage.changeConversation(id, current => {
      const member = current.participants.includes(gaii);
      const opened = keeps && current.createdBy === gaii;
      if (!member && !(current.invited ?? []).includes(gaii)) {
        if (!opened) return null;
        changed = true;
        return { createdBy: ownerGhii };
      }
      changed = true;
      if (!member || !keeps) return { ...withoutMembers(current, p => p === gaii), ...(opened ? { createdBy: ownerGhii } : {}) };
      return {
        participants: [...new Set(current.participants.map(p => (p === gaii ? ownerGhii : p)))],
        invited: (current.invited ?? []).filter(p => p !== gaii && p !== ownerGhii),
        ...(opened ? { createdBy: ownerGhii } : {}),
      };
    });
    if (updated && changed) emitGroupChange(updated);
  }
}

export type AnswerInvitationResult = { ok: true; conversation: ConversationRecord; accepted: boolean; joined: string[] } | GroupFailure;

/**
 * Accept or decline an invitation. A person answers for themselves and for their own agents; an agent
 * answers for itself only.
 */
export async function answerGroupInvitation(
  ctx: DeliveryCtx, input: { actor: string; conversationId: string; accept: boolean },
): Promise<AnswerInvitationResult> {
  // Read and answered with the row held: an invitation taken back at the same moment is not accepted.
  const answer: { mine: string[]; full?: true } = { mine: [] };
  const updated = await ctx.storage.changeConversation(input.conversationId, current => {
    answer.mine = (current.invited ?? []).filter(p => (parseGaiiLoose(input.actor).agent
      ? p === input.actor
      : p === input.actor || deliveryTargetFor(p) === input.actor));
    if (!answer.mine.length) return null;
    const invited = (current.invited ?? []).filter(p => !answer.mine.includes(p));
    const participants = input.accept ? [...current.participants, ...answer.mine] : current.participants;
    if (participants.length + invited.length > MAX_GROUP_PARTICIPANTS) { answer.full = true; return null; }
    // A group everybody left before this answer is managed by whoever joins it.
    return { participants, invited, createdBy: managerAfter(participants, current.createdBy) };
  });
  if (!updated || !answer.mine.length) return { ok: false, code: 'NOT_INVITED', message: 'You have no open invitation to this group.' };
  if (answer.full) return { ok: false, code: 'TOO_MANY_PARTICIPANTS', message: `This group is full (${MAX_GROUP_PARTICIPANTS} participants).` };
  emitGroupChange(updated, [input.actor]);
  return { ok: true, conversation: updated, accepted: input.accept, joined: input.accept ? answer.mine : [] };
}

/** One open invitation, as the invited mailbox is shown it. Members are named; messages are not. */
export interface GroupInvitation {
  conversation_id: string;
  subject: string | null;
  invited_by: string;
  /** Who of this mailbox is invited: the person, or one of their agents. */
  invitees: string[];
  participants: string[];
  updated_at: string;
}

/**
 * The open invitations `reader` may answer: a person sees their own and their agents', an agent only
 * its own (the same rule answerGroupInvitation applies).
 */
export async function listGroupInvitations(ctx: Pick<DeliveryCtx, 'storage'>, reader: string): Promise<GroupInvitation[]> {
  const mailbox = deliveryTargetFor(reader);
  const isAgent = !!parseGaiiLoose(reader).agent;
  const rows = await ctx.storage.listConversationsInvitingMailbox(mailbox);
  return rows.filter(c => !c.alias).map(c => ({
    conversation_id: c.id,
    subject: c.subject ?? null,
    invited_by: c.createdBy,
    invitees: (c.invited ?? []).filter(p => (isAgent ? p === reader : deliveryTargetFor(p) === mailbox)),
    participants: c.participants,
    updated_at: c.updatedAt,
  })).filter(i => i.invitees.length);
}
