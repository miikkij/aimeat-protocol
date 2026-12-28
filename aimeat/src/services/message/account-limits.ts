/**
 * @file src/services/message/account-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two message limits of an account toward people who have not accepted it
 *   (config/account-limits.ts), asked by every path that writes to a person for the first time: a
 *   direct message, a broadcast, a group invitation and a message from another node.
 *
 *     - messages.new_people_per_day: how many such people one account writes to in a UTC day. A person,
 *       their agents and their apps are one account; the same person counts once a day.
 *     - messages.one_until_accepted: one message waits with such a person, and the next one is refused.
 *       Somebody who blocked the account gets the same answer as somebody who has not answered, so the
 *       refusal tells the sender nothing about which of the two it is.
 *
 *   WHO HAS ACCEPTED THE SENDER is contact/acceptance.ts's answer, and one more: the addressed agent or
 *   app wrote to the sender first, so its own contact with the sender is accepted. For a recipient on
 *   another node, whose contacts are not here, a message from them in the thread is the acceptance.
 *
 *   THE COUNT IS STORED, one record per account and day under `message-people.` in the account's service
 *   namespace: a restart or a second process does not reset it. It holds a hash of each person, never a
 *   name, ends by itself two days after its day began (the node's TTL sweep), and goes with the account
 *   (services/owner/erasure.ts removes the namespace).
 *
 *   NOT LIMITED: support (support@operators and support@<another node>), a notice the node itself sends,
 *   and an operator who writes in person; the caller says the last two.
 * @structure messageLimitsOn() · standingWith() · senderIsOperator() · newPeopleAmong() · takeNewPeople() ·
 *   withFirstMessage() · claimFirstMessage() · awaitingAcceptanceWords()
 * @usage
 *   if (messageLimitsOn(config)) { const refusal = await takeNewPeople(deps, senderGhii, [mailbox]); }
 * @version-history
 *   2026-12-28 — An organism the sender added the person to directly is no acceptance (contact/acceptance.ts
 *     `limited`; security review portion 85, D-1).
 *   2026-12-28 — A message that failed before it was stored gives its place back, and one another node
 *     repeats takes its own place again, unless it was stored once (withFirstMessage; security review
 *     portion 85, D-4).
 *   v1.1.0 — 2026-12-27 — An account can have a number of people a day of its own, from its first day, on a
 *     node with no limit too (phase 6).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { ContactConsentRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { conversationIdFor, deliveryTargetFor } from '../../utils/messaging.js';
import { RESERVED_NAMES, isSameOwner, localAccountOf, ownerGhiiOf, parseGaiiLoose } from '../../utils/gaii.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { accountsNow } from '../account/late-write.js';
import { acceptedAlready, settleFirstContact } from '../contact/acceptance.js';
import { blockedSenderAccount } from '../contact-record/same-account.js';
import { movedAddress } from '../identity-record/move-store.js';
import { localIdentityExists } from '../account-name/local-identity.js';
import { serviceRecords } from '../service-records.js';
import { ownLimit } from '../quota-record/own-limits.js';

type Deps = { storage: Storage; config: AimeatConfig };

const DAY_MS = 86_400_000;

/** Is either limit on for this sender. With both off no path here reads or writes anything more. */
export async function messageLimitsOn(deps: Deps, senderGhii: string): Promise<boolean> {
  const { config } = deps;
  return config.messagesOneUntilAccepted || config.messagesNewPeoplePerDay > 0 || config.messagesNewAccountPeoplePerDay > 0
    || (await ownLimit(deps, senderGhii, 'new_people_per_day') ?? 0) > 0;
}

/** Whether a person has accepted the account that writes: 'waiting' when a message of it already waits. */
export type Standing = 'accepted' | 'waiting' | 'new';

/**
 * How `senderGhii` stands with the person who reads what is sent to `recipientGhii`. A block is not
 * asked here: the caller asks it first (blockedSenderAccount).
 *
 * `alsoAccepted` is a reason only the caller knows; `conversationId` is the thread the sender names;
 * `mailboxGhii` is given when the message lands in another mailbox than the recipient's own address says.
 */
export async function standingWith(deps: Deps, input: {
  senderGhii: string; recipientGhii: string; mailboxGhii?: string; conversationId?: string; alsoAccepted?: () => Promise<boolean>;
}): Promise<Standing> {
  const { storage, config } = deps;
  const { senderGhii, recipientGhii } = input;
  const mailbox = input.mailboxGhii ?? deliveryTargetFor(recipientGhii);
  if (isSameOwner(senderGhii, mailbox)) return 'accepted';
  // `support@<node>` and the other names no person may have: a role that answers, not a person.
  const { node } = parseGaiiLoose(mailbox);
  if ([...RESERVED_NAMES].some(name => mailbox === `${name}@${node}`)) return 'accepted';
  if (node !== config.nodeId) {
    const threads = new Set([conversationIdFor(senderGhii, recipientGhii), ...(input.conversationId ? [input.conversationId] : [])]);
    // What is sent to an agent of this node lands in its owner's mailbox, so that one is read too.
    for (const id of threads) for (const own of new Set([senderGhii, ownerGhiiOf(senderGhii)])) {
      const { messages } = await storage.listConversation(own, id, { perPage: 200 });
      if (messages.some(m => m.direction === 'inbound' && isSameOwner(m.senderGhii, recipientGhii))) return 'accepted';
    }
    return 'new';
  }
  if ((await storage.getContact(mailbox, senderGhii))?.state === 'accepted') return 'accepted';
  // The agent or app that is addressed wrote to the sender first: sending accepts on its own side.
  if (recipientGhii !== mailbox && (await storage.getContact(recipientGhii, senderGhii))?.state === 'accepted') return 'accepted';
  // This question is asked only while the limits hold for the sender.
  if (await acceptedAlready(deps, mailbox, senderGhii, { limited: true })) return 'accepted';
  if (await input.alsoAccepted?.()) return 'accepted';
  const pending = await storage.listContacts(mailbox, { state: 'pending' });
  return pending.some(c => isSameOwner(c.contactId, senderGhii)) ? 'waiting' : 'new';
}

/** Is `senderGhii` the account of an operator of this node, the person and not an agent or an app of theirs. */
export async function senderIsOperator(storage: Storage, senderGhii: string): Promise<boolean> {
  const name = localAccountOf(senderGhii);
  if (!name || ownerGhiiOf(senderGhii) !== senderGhii) return false;
  const owner = await storage.getOwner(name);
  return !owner?.disabledAt && isOperatorAccount(owner);
}

// ── The people of one day ──

/** The day's limit is reached. */
export interface NewPeopleRefusal {
  /** Whole seconds until the next day begins: the value a Retry-After carries. */
  retryAfterSec: number;
  /** A plain sentence for the sender: the limit, the setting that holds it, and when it opens again. */
  message: string;
}

const peopleOf = (storage: Storage) =>
  serviceRecords<{ people: string[] }>(storage, 'message-people.', { ownNamespaceWithoutServiceOne: null });

/** The record's lifetime: the day it is for, and one more so the sweep's moment does not matter. */
const RECORD_HOURS = 48;

/** Which number holds for this account now, and the setting it comes from. 0: no limit. */
async function dayLimit(deps: Deps, account: string): Promise<{ max: number; setting: string }> {
  const { storage, config } = deps;
  // The operator's number for this account holds from its first day.
  const own = await ownLimit(deps, account, 'new_people_per_day');
  if (own !== undefined) return { max: own, setting: 'the number the operator gave this account' };
  if (config.messagesNewAccountPeoplePerDay > 0 && config.messagesNewAccountDays > 0) {
    const name = localAccountOf(account);
    const madeAt = name ? Date.parse((await storage.getOwner(name))?.createdAt ?? '') : NaN;
    // An account whose age is not known here (another node's) has the number of a new one.
    if (!(Date.now() - madeAt >= config.messagesNewAccountDays * DAY_MS)) {
      return { max: config.messagesNewAccountPeoplePerDay, setting: 'messages.new_account_people_per_day' };
    }
  }
  return { max: config.messagesNewPeoplePerDay, setting: 'messages.new_people_per_day' };
}

/** Thrown inside the write when the people do not fit, so nothing is stored. */
class NoRoomToday extends Error {
  constructor(readonly used: number) { super('no room today'); }
}

/**
 * Count these mailboxes as people the sender's account writes to today: all of them, or none when they
 * do not fit. Null: they may be written to. A person counted already today is not counted again.
 *
 * Two calls at once are one after the other: the write holds the account's lock (on SQLite the open
 * transaction is that lock), so the second one reads what the first one stored.
 */
export async function takeNewPeople(deps: Deps, senderGhii: string, mailboxes: readonly string[]): Promise<NewPeopleRefusal | null> {
  const { storage } = deps;
  const account = ownerGhiiOf(senderGhii);
  if (!mailboxes.length) return null;
  const { max, setting } = await dayLimit(deps, account);
  if (!(max > 0)) return null;
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const people = [...new Set(mailboxes)].map(m => createHash('sha256').update(`${account} ${m}`).digest('hex').slice(0, 24));
  try {
    await (await accountsNow(storage, account)).write(async () => {
      await storage.lockAppSpaceWrites(`message-people:${account}`);
      await peopleOf(storage).update(account, day, live => {
        const counted = live?.people ?? [];
        const all = [...new Set([...counted, ...people])];
        if (all.length > max && all.length > counted.length) throw new NoRoomToday(counted.length);
        return { people: all };
      }, { ttlHours: RECORD_HOURS });
    });
    return null;
  } catch (err) {
    if (!(err instanceof NoRoomToday)) throw err;
    const retryAfterSec = Math.max(1, Math.ceil((Date.parse(`${day}T00:00:00.000Z`) + DAY_MS - now) / 1000));
    const left = Math.max(0, max - err.used);
    return {
      retryAfterSec,
      message: `This account may write to ${max} ${max === 1 ? 'person' : 'people'} a day who have not accepted it (${setting}); `
        + `${left} ${left === 1 ? 'is' : 'are'} left today, and this reaches ${people.length}. The person, their agents and their apps count together, and a broadcast and a group `
        + `invitation count each person. It opens again at 00:00 UTC, in ${wait(retryAfterSec)}. Until then the account can answer people who wrote to it and write to people who accepted it.`,
    };
  }
}

const wait = (seconds: number): string => (seconds >= 5400 ? `${Math.round(seconds / 3600)} hours` : `${Math.max(1, Math.round(seconds / 60))} minutes`);

/**
 * The mailboxes among `recipients` that the sender's account would write to for the first time. Left
 * out are the ones the send itself refuses, each with its own answer: nobody has the address, the
 * person blocked the account, or a message of the account waits there already.
 */
export async function newPeopleAmong(deps: Deps, senderGhii: string, recipients: readonly string[]): Promise<string[]> {
  const { storage, config } = deps;
  const out = new Set<string>();
  for (const named of recipients) {
    const local = parseGaiiLoose(deliveryTargetFor(named)).node === config.nodeId;
    const moved = local ? await movedAddress(storage, named) : null;
    if (moved && !moved.forward) continue;
    const recipientGhii = moved ? moved.to : named;
    const mailbox = deliveryTargetFor(recipientGhii);
    if (out.has(mailbox)) continue;
    if (await localIdentityExists(storage, config, recipientGhii) === false) continue;
    if (await blockedSenderAccount(storage, mailbox, senderGhii)) continue;
    const standing = await standingWith(deps, { senderGhii, recipientGhii });
    if (standing === 'new' || (standing === 'waiting' && !config.messagesOneUntilAccepted)) out.add(mailbox);
  }
  return [...out];
}

// ── One message until accepted ──

/** The refusal in words (its code: message-record/awaiting-acceptance.ts). The same for a person who blocked the account and for one who has not answered. */
export function awaitingAcceptanceWords(recipientGhii: string): string {
  return `Nothing was sent. ${recipientGhii} has not accepted messages from this account, and until a person does, one message at a time waits with them `
    + '(messages.one_until_accepted). You can write again when they answer or accept you as a contact.';
}

interface FirstMessage {
  senderGhii: string; recipientGhii: string; mailboxGhii?: string; messageId: string; conversationId?: string;
  marks: { mailbox: string | null; sender: string | null }; alsoAccepted?: () => Promise<boolean>;
}
type FirstMessageAnswer = 'go' | 'refused' | 'gone';
/** What a send or a delivery does with the place of a first message. */
export interface FirstMessagePlace {
  /** Take it (claimFirstMessage). */
  claim: (input: FirstMessage) => Promise<FirstMessageAnswer>;
  /** Store the person's copy: `write` answers it, or nothing when it stored nothing. */
  store: <R>(write: () => Promise<R>) => Promise<R>;
}

/** Is this waiting contact the place that `messageId` took and was never stored in. */
const holdsPlace = (contact: ContactConsentRecord | null, messageId: string): contact is ContactConsentRecord =>
  contact?.state === 'pending' && contact.firstMessageId === messageId && contact.firstMessageUnstored === true;

/**
 * Run one send or delivery that claims the place of a first message and stores the message through `place`.
 * When it throws before the message is in the person's mailbox, the place is free again: without this, a
 * contact would wait for a message that nobody can accept, and refuse every later one. The store and the
 * note of it on the contact are one transaction, so a message that was stored never takes the place again,
 * also when the person deleted it.
 */
export async function withFirstMessage<T>(deps: Deps, run: (place: FirstMessagePlace) => Promise<T>): Promise<T> {
  const { storage } = deps;
  let taken: FirstMessage | null = null;
  const claim: FirstMessagePlace['claim'] = async input => {
    const answer = await claimFirstMessage(deps, input);
    if (answer === 'go') taken = input;
    return answer;
  };
  const store: FirstMessagePlace['store'] = async write => {
    const first = taken;
    if (!first) return write();
    return storage.transaction(async () => {
      const stored = await write();
      if (stored) await noteStored(storage, first);
      return stored;
    }, { againOnDeadlock: true });
  };
  try {
    return await run({ claim, store });
  } catch (err) {
    if (taken) await freePlace(storage, taken).catch((e: unknown) => logger.warn('messages: the place of a message that was not stored stays taken', { error: String(e) }));
    throw err;
  }
}

/** The first message is in the mailbox: its contact is an ordinary request from here on. */
async function noteStored(storage: Storage, { recipientGhii, mailboxGhii = deliveryTargetFor(recipientGhii), senderGhii, messageId }: FirstMessage): Promise<void> {
  const contact = await storage.getContact(mailboxGhii, senderGhii);
  if (!contact?.firstMessageUnstored || contact.firstMessageId !== messageId || contact.state === 'blocked') return;
  await storage.settleContactState(mailboxGhii, senderGhii, contact.state, undefined, 'message');
}

async function freePlace(storage: Storage, { recipientGhii, mailboxGhii = deliveryTargetFor(recipientGhii), senderGhii, messageId }: FirstMessage): Promise<void> {
  const contact = await storage.getContact(mailboxGhii, senderGhii);
  if (!holdsPlace(contact, messageId) || await storage.getDirectMessage(messageId, mailboxGhii)) return;
  await storage.deleteContact(mailboxGhii, senderGhii, contact);
}

/**
 * With messages.one_until_accepted on: take the one place a message of the sender's account has with
 * this person, before the message is stored. 'refused': a message waits already, or the person blocked
 * the account. 'gone': there is no such mailbox any more. 'go': the message may be stored.
 *
 * The question and the contact it stores are one transaction under a lock for the pair, so of two
 * messages at the same moment one goes. The message that took the place before and was never stored takes it
 * again: another node repeats a delivery that failed here under the same id.
 */
export async function claimFirstMessage(deps: Deps, input: FirstMessage): Promise<FirstMessageAnswer> {
  const { storage } = deps;
  const { senderGhii, messageId, marks, alsoAccepted } = input;
  const mailboxGhii = input.mailboxGhii ?? deliveryTargetFor(input.recipientGhii);
  return storage.transaction(async () => {
    await storage.lockAppSpaceWrites(`first-contact:${mailboxGhii}:${ownerGhiiOf(senderGhii)}`);
    if (await blockedSenderAccount(storage, mailboxGhii, senderGhii)) return 'refused';
    const standing = await standingWith(deps, input);
    if (standing === 'waiting' && holdsPlace(await storage.getContact(mailboxGhii, senderGhii), messageId)) return 'go';
    if (standing !== 'new') return standing === 'accepted' ? 'go' : 'refused';
    const state: ContactConsentRecord['state'] | null = await settleFirstContact(deps, { mailboxGhii, senderGhii, messageId, marks, callerAccepts: alsoAccepted, unstored: true, limited: true });
    return state === null ? 'gone' : state === 'blocked' ? 'refused' : 'go';
  });
}
