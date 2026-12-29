/**
 * @file src/services/notifications/withheld.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's notice of a direct message quotes the message: its sender, its subject, its
 *   first words and the conversation it is in. Who may read those is the mailbox's decision
 *   (services/owner-scope/mailbox-reader.ts), so a reader without that permission gets the notice, its type,
 *   its time and whether it is read, with `withheld` naming the permission, and none of the message.
 *
 *   Asked where a memory value is shown (services/classification/present-memory.ts), so a `notif.`
 *   record answers the same on every memory read as on GET /v1/notifications. A search answer leaves a
 *   withheld notice out, because a match would say which words the message holds.
 * @structure WithheldNotice · FOLLOW_NOTICE_TYPE · quotesMessage(value) · mayReadQuotes(reader) · withheldFrom(reader, record) ·
 *   withoutQuote(value, reader)
 * @usage const value = withheldFrom(reader, record) ? withoutQuote(record.value, reader) : record.value;
 * @version-history
 *   2026-12-29 — The notice of a followed document gives an agent or an app no title and no address: the
 *     list of follows gives them by the reader's own rights.
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32, F-70a23f8c4b).
 */
import { MESSAGES_READ_AS_OWNER_SCOPE, mailboxReaderOf, type MailboxPrincipal } from '../owner-scope/mailbox-reader.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { sourceOf } from './settings.js';

/** The key prefix of a notice (services/notify.ts NOTIF_PREFIX, which this file cannot import). */
const NOTICE_KEY = 'notif.';

/** The type of the notice that a followed document has changed. */
export const FOLLOW_NOTICE_TYPE = 'workspace_follow_changed';

/** What a notice says in place of the message it is about. */
export interface WithheldNotice {
  /** The permission the owner grants for reading it; absent when no permission shows it. */
  permission?: string;
  says: string;
}

/** The part of a content reader (services/classification/reader.ts) this asks. */
export interface NoticeReader { kind: string; auth: MailboxPrincipal | null }

type Notice = { type?: unknown; title?: string; source?: unknown } | null | undefined;

/** Whether this is the node's own notice of a direct message, a request or a group message. */
export function quotesMessage(value: unknown): boolean {
  const n = value as Notice;
  return !!n && typeof n === 'object' && typeof n.type === 'string' && n.type.startsWith('direct_message')
    && sourceOf(n as { type: string }).kind === 'aimeat';
}

/**
 * Whether this notice repeats words that somebody else wrote: a message (quotesMessage), or a title, a name or
 * a reason of another account, which notify() stored as `others_words` (notify.ts NotifyInput.wordsBy).
 */
export function wordsOfOthers(value: unknown): boolean {
  return quotesMessage(value) || (value as { others_words?: unknown } | null | undefined)?.others_words === true;
}

/** Whether this reader may read the owner's messages: the node's own work, the owner in person, or one with the permission. */
export function mayReadQuotes(reader: NoticeReader): boolean {
  return reader.kind === 'system' || (!!reader.auth && mailboxReaderOf(reader.auth, '') !== null);
}

/**
 * Whether this is the notice of a followed document (services/workspace-follow/notices.ts). It was written
 * for the person, by what the person may read: its title, its writer and its address.
 */
function namesFollowedDocument(value: unknown): boolean {
  const n = value as Notice;
  return !!n && typeof n === 'object' && n.type === FOLLOW_NOTICE_TYPE;
}

/** Whether this reader is the person themselves or the node's own work. */
const readsAsPerson = (reader: NoticeReader): boolean => reader.kind === 'system' || isOwnerInPerson(reader.auth);

/** Whether this record is a notice whose words this reader may not read. */
export function withheldFrom(reader: NoticeReader, record: { key: string; value: unknown }): boolean {
  if (!record.key.startsWith(NOTICE_KEY)) return false;
  return namesFollowedDocument(record.value) ? !readsAsPerson(reader) : !mayReadQuotes(reader) && quotesMessage(record.value);
}

/** The notice without the message: what it is, when it came and which permission shows the rest. */
export function withoutQuote(value: unknown, reader: NoticeReader): Record<string, unknown> {
  const n = { ...(value as Record<string, unknown>) };
  delete n.i18n;
  if (namesFollowedDocument(value)) {
    // An agent or an app may be kept out of a document its person reads (a classification, an organism
    // that admits listed agents only), so it reads the title where its own rights are asked.
    const says = 'The document\'s name and address are left out: the list of what the person follows '
      + '(aimeat_workspace_follows, GET /v1/workspace-follows) gives them for each one you may read, with the time it last changed.';
    return { ...n, title: 'A followed document has changed', body: '', link: '', actions: [], withheld: { says } satisfies WithheldNotice };
  }
  const permission = reader.auth?.roles?.includes('app') ? 'messages:read' : MESSAGES_READ_AS_OWNER_SCOPE;
  const withheld: WithheldNotice = {
    permission,
    says: `The sender and the words of the message are left out: reading the owner's messages takes the permission ${permission}, which the owner grants.`,
  };
  return { ...n, title: 'A direct message', body: '', link: '/v1/profile#inbox', actions: [], withheld };
}
