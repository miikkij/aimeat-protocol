/**
 * @file src/services/app/feedback.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The feedback people give on one app, kept in one record beside it: what they said, of
 *   what kind, where the author's handling of it stands, and the conversation it travels in.
 *
 *   A RECORD OF ITS OWN, NOT A ROADMAP LINE. Feedback is somebody telling the author something: a
 *   fault, a wish, a question, a thank-you. The roadmap's wanted half is what the builders mean to
 *   do. One feedback item becomes a wish only when somebody in the build raises it there
 *   (services/app/feedback-ops.ts raiseFeedbackFor), and the item keeps the id of the wish it became
 *   (Jouni, 2026-12-12).
 *
 *   THE CONVERSATION IS THE CHANNEL. Every item carries the id of the direct-message thread between
 *   the person who gave it and the app's owner (services/app/feedback-notice.ts), because the node's
 *   first feedback channel kept its reports on a page of their own and nobody opened them
 *   (services/message/alias.ts). This record is what the App Catalog section and the agent tools
 *   read and change; the thread is where the people talk.
 *
 *   HOW IT GOES STALE. A closed item (fixed and published, declined, a duplicate) leaves the record
 *   CLOSED_KEEP_DAYS after it was closed, at the next write and in every read. An open item nobody
 *   has touched for STALE_DAYS reads as `stale`, so the author sees what they have let lie. The
 *   record goes with the app when the app is deleted, with the author's account when it is erased,
 *   and a giver's items go when the giver's account is erased.
 *
 *   SHAPE. One key per app (`appfeedback.<app segment>`) in the platform namespace `app-feedback`,
 *   so nobody writes it through the memory API. The record is one collection read as a unit, capped
 *   at APP_FEEDBACK_MAX items, of which one account may hold APP_FEEDBACK_OPEN_PER_ACCOUNT open ones. A
 *   new item takes the place of the oldest closed one; when every item is open it is refused
 *   (services/app/feedback-ops.ts sendFeedbackFor), so no open item is dropped and the cap holds.
 *   Every change is written on the version it read.
 * @structure
 *   - AppFeedbackItem / AppFeedbackRecord / APP_FEEDBACK_SPEC — the record
 *   - FEEDBACK_KINDS / FEEDBACK_STATUSES / FEEDBACK_MODES / appFeedbackMode — the vocabulary
 *   - readAppFeedback / changeAppFeedback — storage, written on the version read
 *   - isOpen / isStale / liveItems — the lifecycle
 *   - eraseAppFeedbackOf / eraseFeedbackGivenBy / appFeedbackRecordsOf — the erasures and the author's overview
 * @usage
 *   const rec = await readAppFeedback(storage, 'alice/club.html');
 *   await changeAppFeedback(storage, appId, rec => { rec.items.unshift(item); });
 * @version-history
 *   2026-12-29 — The header says what happens when every item is open (security review portion 92, K-4).
 *   2026-12-13 — feedbackGivenBy: what eraseFeedbackGivenBy removes, for the giver's data export.
 *   v1.0.1 — 2026-12-13 — FEEDBACK_KINDS and FEEDBACK_STATUSES moved to utils/app-feedback-words.ts
 *     and re-exported here, so the tool catalog imports no service.
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AppManifest } from '../../storage/types/apps.js';
import {
  appKeySegment, readAuthorAppRecord, eraseAppRecordsOfAuthor, appRecordsOfAuthor, listAppRecords, equalAppId,
} from '../app-record/record-keys.js';

export const APP_FEEDBACK_SPEC = 'aimeat.appfeedback/1' as const;

/** The platform's own namespace, so the record is not writable through the memory API. */
export const NS_APP_FEEDBACK = 'app-feedback';
export const APP_FEEDBACK_PREFIX = 'appfeedback.';

/** Items one app holds at most. A full record drops its oldest closed items first, and takes no new item when all are open. */
export const APP_FEEDBACK_MAX = 500;
/** Open items one account may hold on one app: room for real feedback, not for a flood. */
export const APP_FEEDBACK_OPEN_PER_ACCOUNT = 10;
/** Feedback items one account may send in 24 hours, over every app on the node. */
export const APP_FEEDBACK_PER_DAY = 20;
/** Days a closed item stays readable after it was closed. */
export const CLOSED_KEEP_DAYS = 90;
/** Days an open item may lie untouched before it reads as stale. */
export const STALE_DAYS = 60;

export const FEEDBACK_TEXT_MAX = 4000;
export const FEEDBACK_REPLY_MAX = 2000;

// The kinds and the statuses live in a leaf, so the tool catalog reads the same lists.
export { FEEDBACK_KINDS, FEEDBACK_STATUSES, type FeedbackKind, type FeedbackStatus } from '../../utils/app-feedback-words.js';
import type { FeedbackKind, FeedbackStatus } from '../../utils/app-feedback-words.js';

/**
 * The owner's switch. `off`: nobody can give feedback. `on`: the served app shows the feedback mark.
 * `hidden`: no mark, but the feedback page, a direct link and the agent tool all work, for an app
 * with a feedback button of its own. Absent is off (Jouni, 2026-12-12).
 */
export const FEEDBACK_MODES = ['off', 'on', 'hidden'] as const;
export type FeedbackMode = (typeof FEEDBACK_MODES)[number];

export function appFeedbackMode(m: Pick<AppManifest, 'marks'> | undefined | null): FeedbackMode {
  const v = m?.marks?.feedback;
  return v === 'on' || v === 'hidden' ? v : 'off';
}

/** What the person saw when they gave it: written by the feedback page or the agent, shown to them first. */
export interface AppFeedbackContext {
  /** The app version that was live. */
  version?: number;
  /** The view or address inside the app. */
  view?: string;
  /** The language the app was shown in. */
  lang?: string;
  /** The browser, as the feedback page read it. */
  browser?: string;
}

export interface AppFeedbackItem {
  /** Short and unique within one app. */
  id: string;
  kind: FeedbackKind;
  /** The person's own words. */
  text: string;
  /** The GHII of the person who gave it. An agent gives it in its owner's name. */
  by: string;
  /** The agent that sent it, when one did. */
  viaAgent?: string;
  at: string;
  status: FeedbackStatus;
  statusAt: string;
  /** The account that set the status last. */
  statusBy?: string;
  /** The author's last answer or reason, also sent into the thread. */
  reply?: string;
  /** For `fixed`: the version the fix is in. */
  fixedVersion?: number;
  /** For `fixed`: the fix is in the draft, and the next publish stamps its version and tells the giver. */
  fixPending?: boolean;
  /** For `duplicate`: the item this one repeats. */
  duplicateOf?: string;
  /** The roadmap wish this item was raised into. */
  roadmapEntryId?: string;
  context?: AppFeedbackContext;
  /** The direct-message thread between the giver and the app's owner. */
  conversationId?: string;
}

export interface AppFeedbackRecord {
  spec: typeof APP_FEEDBACK_SPEC;
  appId: string;
  /** Newest first. */
  items: AppFeedbackItem[];
  updatedAt: string;
}

export const appFeedbackKey = (appId: string): string => `${APP_FEEDBACK_PREFIX}${appKeySegment(appId)}`;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Still waiting for the author: new, read or being worked on, or fixed in a draft not yet published. */
export function isOpen(item: AppFeedbackItem): boolean {
  return item.status === 'new' || item.status === 'read' || item.status === 'working'
    || (item.status === 'fixed' && item.fixPending === true);
}

/** An open item nobody has touched for STALE_DAYS. */
export function isStale(item: AppFeedbackItem, now = Date.now()): boolean {
  return isOpen(item) && now - Date.parse(item.statusAt) > STALE_DAYS * DAY_MS;
}

/** A closed item past CLOSED_KEEP_DAYS has left the record, whether or not a write has pruned it yet. */
function expired(item: AppFeedbackItem, now: number): boolean {
  return !isOpen(item) && now - Date.parse(item.statusAt) > CLOSED_KEEP_DAYS * DAY_MS;
}

/** The items that are still in the record now. */
export function liveItems(rec: AppFeedbackRecord | null, now = Date.now()): AppFeedbackItem[] {
  return rec ? rec.items.filter(i => !expired(i, now)) : [];
}

function valueOf(rec: MemoryRecord | null, appId: string): AppFeedbackRecord | null {
  const v = rec?.value as AppFeedbackRecord | undefined;
  if (!v || v.spec !== APP_FEEDBACK_SPEC || !equalAppId(v.appId, appId) || !Array.isArray(v.items)) return null;
  return v;
}

/** This app's feedback, or null when nobody has given any. */
export async function readAppFeedback(storage: Storage, appId: string): Promise<AppFeedbackRecord | null> {
  return valueOf(await readAuthorAppRecord(storage, NS_APP_FEEDBACK, appFeedbackKey(appId), appId), appId);
}

function emptyRecord(appId: string): AppFeedbackRecord {
  return { spec: APP_FEEDBACK_SPEC, appId, items: [], updatedAt: new Date().toISOString() };
}

/**
 * Change the record on the version it read, retrying against the current one; a lost update is never
 * acknowledged. `change` may throw to refuse, and the refusal is counted against the record actually
 * being written. Expired items are pruned on the way, and a record over the cap drops its oldest
 * closed items. Returns the record as written.
 */
export async function changeAppFeedback(
  storage: Storage, appId: string, change: (rec: AppFeedbackRecord) => void,
): Promise<AppFeedbackRecord> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const existing = await readAuthorAppRecord(storage, NS_APP_FEEDBACK, appFeedbackKey(appId), appId);
    const current = valueOf(existing, appId);
    const rec = current ? structuredClone(current) : emptyRecord(appId);
    const now = Date.now();
    rec.items = rec.items.filter(i => !expired(i, now));
    change(rec);
    if (rec.items.length > APP_FEEDBACK_MAX) {
      let over = rec.items.length - APP_FEEDBACK_MAX;
      for (let i = rec.items.length - 1; i >= 0 && over > 0; i--) {
        if (!isOpen(rec.items[i])) { rec.items.splice(i, 1); over--; }
      }
    }
    rec.updatedAt = new Date(now).toISOString();
    const record = {
      key: appFeedbackKey(appId), ownerGaii: NS_APP_FEEDBACK, value: rec,
      visibility: 'private' as const, tags: ['app-feedback'], ttlHours: null,
      version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? rec.updatedAt, updatedAt: rec.updatedAt,
    };
    const saved = existing
      ? await storage.setMemoryIfVersion(record, existing.version)
      : await storage.createMemoryIfAbsent(record);
    if (saved) return rec;
  }
  throw new Error('The feedback record changed repeatedly. Retry this operation.');
}

/** The feedback records of every app `account` authored, for the author's overview. */
export async function appFeedbackRecordsOf(storage: Storage, account: string): Promise<AppFeedbackRecord[]> {
  const rows = await appRecordsOfAuthor(storage, NS_APP_FEEDBACK, APP_FEEDBACK_PREFIX, account);
  return rows.map(r => r.value as AppFeedbackRecord).filter(v => v?.spec === APP_FEEDBACK_SPEC && Array.isArray(v.items));
}

/** Erase the feedback records of every app `account` authored, for the account erasure. Returns how many went. */
export async function eraseAppFeedbackOf(storage: Storage, account: string): Promise<number> {
  return eraseAppRecordsOfAuthor(storage, NS_APP_FEEDBACK, APP_FEEDBACK_PREFIX, account);
}

/**
 * Delete one app's feedback record for good, for the app's deletion: bulkDeleteMemory, because
 * deleteMemory puts a record in the bin, where the givers' words would outlive the app.
 */
export async function deleteAppFeedback(storage: Storage, appId: string): Promise<boolean> {
  const key = appFeedbackKey(appId);
  const n = await storage.bulkDeleteMemory([{ ownerGaii: NS_APP_FEEDBACK, key }]);
  await storage.pruneMemoryHistory(NS_APP_FEEDBACK, key, 0);
  return n > 0;
}

/**
 * Every item `giverGhii` gave, on every app, with the app it was given on: what eraseFeedbackGivenBy
 * removes, read by the same rule, for the giver's data export.
 */
export async function feedbackGivenBy(storage: Storage, giverGhii: string): Promise<Array<AppFeedbackItem & { appId: string }>> {
  const { items } = await listAppRecords(storage, NS_APP_FEEDBACK, APP_FEEDBACK_PREFIX);
  const out: Array<AppFeedbackItem & { appId: string }> = [];
  for (const row of items) {
    const v = row.value as AppFeedbackRecord | undefined;
    if (!v?.appId || !Array.isArray(v.items)) continue;
    for (const i of v.items) if (i.by === giverGhii) out.push({ ...i, appId: v.appId });
  }
  return out;
}

/**
 * Remove every item `giverGhii` gave, on every app, for the giver's account erasure. The record of
 * each app is changed on its version, so an author's write in between is not lost. Returns how many
 * items went.
 */
export async function eraseFeedbackGivenBy(storage: Storage, giverGhii: string): Promise<number> {
  const { items } = await listAppRecords(storage, NS_APP_FEEDBACK, APP_FEEDBACK_PREFIX);
  let removed = 0;
  for (const row of items) {
    const v = row.value as AppFeedbackRecord | undefined;
    if (!v?.appId || !Array.isArray(v.items) || !v.items.some(i => i.by === giverGhii)) continue;
    let here = 0;
    await changeAppFeedback(storage, v.appId, rec => {
      const before = rec.items.length;
      rec.items = rec.items.filter(i => i.by !== giverGhii);
      here = before - rec.items.length;
    });
    removed += here;
  }
  return removed;
}
