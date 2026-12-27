/**
 * @file src/services/message/internal/thread-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which thread a 1:1 message that names a conversation id lands in (secaudit2026oct26,
 *   agent-dm-reads.ts:readOneToOneWithOwner:caller-chosen-conversation-id-merges-owner-mailbox).
 *
 *   WHY. The send doors (POST /v1/messages, aimeat_dm_send, aimeat_dm_ask) and a peer's delivery took
 *   any conversation id the sender wrote as the thread id. A pair thread's id is a public hash of the
 *   two identities (utils/messaging.ts conversationIdFor), so any sender could compute the id of a
 *   recipient's existing thread with a third party and place a message inside it, and an agent could
 *   place a row under its owner's thread with somebody else.
 *
 *   THE RULE. The recipient's copy keeps a named id when it is the pair's own id, when the two already
 *   share the thread, or when the recipient holds nothing under it, such as a new subject thread. When
 *   the recipient's mailbox holds a thread under it that the sender's account is not part of, the
 *   recipient's copy goes to the pair's own thread. The sender's copy keeps the named id in both cases,
 *   so the answer is the one an unused id gets. An agent that names a thread of its owner's that it may
 *   not read is the one exception: both copies go to the pair's own thread. Group threads are routed
 *   before this and never reach it.
 * @structure boundConversationId(storage, input) · boundInboundConversationId(storage, input)
 * @usage
 *   const { sender, recipient } = await boundConversationId(storage, { requested, senderGhii, recipientGhii, recipientMailbox, senderReadsOwnerMailbox });
 * @version-history
 *   v1.2.0 — 2026-12-26 — boundConversationId answers a thread for each copy. The sender's copy keeps the id
 *     it named also when the recipient's copy goes to the pair's thread: the answer named the pair's
 *     thread then, and so said that the recipient holds a thread under the id (consumer accounts phase 3).
 *   v1.1.2 — 2026-12-23 — The rows an agent holds are the ones newer than itself: a thread of a removed
 *     agent of its name is not its thread (services/agent-record/dm-since.ts; security review portion 31, D6).
 *   v1.1.1 — 2026-12-12 — The recipient's mailbox is asked before the sender's own rows. A sender who
 *     first sent the computed id of two others' thread to a third person held a row under it, and the
 *     next send with that id landed inside the two others' thread (unit review 2026-12-10, F-ee85392514).
 *     A row the sender already shares with the recipient under the id still keeps it, so a third person
 *     the opener put in a subject thread answers in it (change-prover run 2026-12-12).
 *   v1.1.0 — 2026-12-11 — A reply from the node that answers this node's support (`supportNode`) keeps
 *     the ticket id a person here opened with `support@<that node>`, whichever of its operators
 *     answers: the person's own row is addressed to that address, so the reply had gone to the pair
 *     thread and the answer sat apart from the question. Only for a ticket id that is not the
 *     computable pair hash, and only from that node (change-prover run 2026-12-11).
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import type { Storage } from '../../../storage/interface.js';
import { conversationIdFor, deliveryTargetFor } from '../../../utils/messaging.js';
import { parseGaiiLoose } from '../../../utils/gaii.js';
import { SUPPORT_LOCAL_PART } from '../../message-record/support-route.js';
import { agentSince, reachedSince } from '../../agent-record/dm-since.js';

type ThreadStorage = Pick<Storage, 'listConversation' | 'listAgentDmThread'>;

/**
 * True when some row of `mailbox` under `id` names nobody of the account `account` (a person and their
 * agents). `sideNode` is a node whose every identity stands for the sender as well: the support side
 * of a ticket (boundInboundConversationId), where the rows on this side are addressed to
 * `support@<that node>` and any of its operators may answer.
 */
async function holdsThreadWithout(storage: ThreadStorage, mailbox: string, id: string, account: string, sideNode?: string): Promise<boolean> {
  const { messages } = await storage.listConversation(mailbox, id, { page: 1, perPage: 200 });
  const theirs = (ghii: string) => deliveryTargetFor(ghii) === account
    || (!!sideNode && parseGaiiLoose(ghii).node.toLowerCase() === sideNode);
  return messages.some(m => !theirs(m.senderGhii) && !theirs(m.recipientGhii));
}

/** True when `mailbox` holds a thread under `id` and no row of it names the account `account`. */
async function holdsOnlyOthers(storage: ThreadStorage, mailbox: string, id: string, account: string): Promise<boolean> {
  const { messages } = await storage.listConversation(mailbox, id, { page: 1, perPage: 200 });
  return messages.length > 0 && !messages.some(m => deliveryTargetFor(m.senderGhii) === account || deliveryTargetFor(m.recipientGhii) === account);
}

/** True when `mailbox` holds any row under `id`. */
async function holdsAny(storage: ThreadStorage, mailbox: string, id: string): Promise<boolean> {
  return (await storage.listConversation(mailbox, id, { page: 1, perPage: 1 })).messages.length > 0;
}

/** The thread of each copy of one message: the sender's own, and the recipient's. */
export interface BoundThread { sender: string; recipient: string }
const both = (id: string): BoundThread => ({ sender: id, recipient: id });

/**
 * The thread id a locally sent 1:1 message lands in. `recipientMailbox` is the recipient's mailbox on
 * this node, or null when the recipient is on another node. `senderReadsOwnerMailbox` is true for an
 * agent that may read its owner's mailbox (messages:read-as-owner); a sender that is not an agent
 * reads its own mailbox anyway.
 *
 * The two ids differ in one case: the recipient holds a thread under the named id that the sender's
 * account is not part of. The recipient's copy goes to the pair's thread, and the sender's copy keeps
 * the id it was given, as for an id nobody has, so the answer does not say that the thread exists.
 */
export async function boundConversationId(storage: ThreadStorage & Pick<Storage, 'getAgent'>, input: {
  requested: string; senderGhii: string; recipientGhii: string; recipientMailbox: string | null;
  senderReadsOwnerMailbox?: boolean;
}): Promise<BoundThread> {
  const { requested, senderGhii, recipientGhii } = input;
  const pair = conversationIdFor(senderGhii, recipientGhii);
  if (requested === pair) return both(requested);
  const senderMailbox = deliveryTargetFor(senderGhii);
  const isAgent = senderMailbox !== senderGhii;
  // The rows the sender holds under this id: its own; for an agent its own sends and the messages
  // addressed to it, and its owner's mailbox when it may read that mailbox.
  const page = { page: 1, perPage: 200 };
  const since = isAgent ? await agentSince(storage, senderGhii) : null;
  const held = isAgent
    ? [
      ...(await storage.listAgentDmThread(senderGhii, requested, page)).messages.filter(m => reachedSince(m, since)),
      ...(input.senderReadsOwnerMailbox ? (await storage.listConversation(senderMailbox, requested, page)).messages : []),
    ]
    : (await storage.listConversation(senderGhii, requested, page)).messages;
  // For an agent, its owner's thread it may not read: the pair's own thread instead.
  if (!held.length && isAgent && await holdsAny(storage, senderMailbox, requested)) return both(pair);
  // The sender and the recipient already share this thread (one wrote to the other under it): kept.
  // A subject thread its opener also sent to a third person is answered in that thread. What the sender
  // wrote counts only when the recipient's mailbox holds it under this id too, because the sender's copy
  // keeps an id that the recipient's copy did not get.
  const recipientAccount = deliveryTargetFor(recipientGhii);
  if (held.some(m => deliveryTargetFor(m.senderGhii) === recipientAccount)) return both(requested);
  // A thread under this id that the sender's account is not part of, in the recipient's mailbox: the
  // recipient's copy goes to the pair's own thread, whatever else the sender holds. Holding the id proves
  // nothing: one send to anybody else with the computed id of two others' thread gives the sender a row
  // under it.
  const recipient = input.recipientMailbox && await holdsOnlyOthers(storage, input.recipientMailbox, requested, senderMailbox) ? pair : requested;
  return { sender: requested, recipient };
}

/**
 * The thread id a message from another node lands in. The peer names the id; it is kept when it is
 * the pair's own id, when the recipient's mailbox holds no thread under it, or when that thread
 * already has the sender in it. Otherwise the pair's own thread.
 *
 * `supportNode` is the node that answers this node's support (a peer with supportUpstream that is up or
 * only down, services/message/alias.ts resolveSupportRoute), when there is one. A reply from that node lands in the ticket a person
 * here opened with `support@<that node>`, whichever of its operators answers: the whole node is the
 * ticket's other side. Only for a ticket id nobody can compute: a send straight to `support@<node>`
 * with no subject has the pair hash of the two addresses as its id, and that thread stays the
 * person's own with that address alone.
 */
export async function boundInboundConversationId(storage: ThreadStorage, input: {
  requested: string; senderGhii: string; recipientGhii: string; recipientMailbox: string; supportNode?: string;
}): Promise<string> {
  const pair = conversationIdFor(input.senderGhii, input.recipientGhii);
  if (input.requested === pair) return input.requested;
  const senderNode = parseGaiiLoose(input.senderGhii).node.toLowerCase();
  const supportAddress = `${SUPPORT_LOCAL_PART}@${senderNode}`;
  const computable = input.requested === conversationIdFor(input.recipientMailbox, supportAddress)
    || input.requested === conversationIdFor(input.recipientGhii, supportAddress);
  const sideNode = input.supportNode && senderNode && input.supportNode.toLowerCase() === senderNode && !computable ? senderNode : undefined;
  return (await holdsThreadWithout(storage, input.recipientMailbox, input.requested, deliveryTargetFor(input.senderGhii), sideNode)) ? pair : input.requested;
}
