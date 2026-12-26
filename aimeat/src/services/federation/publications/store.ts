/**
 * @file src/services/federation/publications/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records of a publication network (federation phase E): the publication, its change
 *   stream, the feedback its holders sent back, and who acknowledged a safety notice or asked to be told
 *   of a change. Every record is kept under the node's own namespace PUB_GAII, which no account can
 *   write, so a revocation, a change log or a feedback status changes only through the operations in
 *   publisher.ts and holder-ops.ts; the owner's account is part of each key.
 *
 *   SIZE. A memory value holds 1024 kB. A change keeps at most CHANGE_TEXT_MAX characters and the stream
 *   its newest CHANGES_KEPT entries; a holder asking for changes older than those is told the stream was
 *   cut (`truncated`). Feedback keeps FEEDBACK_KEPT items, closed ones leaving first.
 * @structure PUB_GAII · keys · PublicationRecord · ChangeEntry · ChangeStream · PublicationFeedbackItem ·
 *   FeedbackRecord · Followers · readPublication() · changePublication() · readChanges() · PublicationRef ·
 *   changeRecordOf() · appendChange() · readFeedback() · changeFeedback() · NotifyEntry · readFollowers() ·
 *   changeFollowers() · publicationKeys() · erasedMeanwhile() · listOwnerPublications() · publicationRecordsOf() · erasePublicationsOf()
 * @usage const pub = await readPublication(storage, owner, id);
 * @version-history
 *   v1.2.0 — 2026-12-23 — The publisher's revocations keep when their credential ends; a notice address keeps its
 *     credential's serials and end; the export and the erasure read every row and the chain records; a list of
 *     publications reads no stream or feedback (security review portion 47). A write that crosses the
 *     erasure of the publisher's account leaves nothing: changeRecordOf, erasedMeanwhile, and the erasure
 *     removes the publications first (change-prover run on portion 47). erasedMeanwhile takes the account
 *     that was read, never a missing one (run 2).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 *   v1.1.0 — 2026-12-17 — Every write fires a `publications` change for the owner, so the owner's Publications page loads again when a partner's feedback or a status arrives.
 */
import { createHash, randomInt } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { emitChange } from '../../event-bus.js';
import { APP_FEEDBACK_SPEC, FEEDBACK_KINDS, type AppFeedbackItem } from '../../app/feedback.js';
import type { Tags } from './documents.js';

/** The system identity the publication records are kept under; no account can write it. */
export const PUB_GAII = '__publications__';

export const PUBLICATION_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const CHANGES_KEPT = 200;
export const CHANGE_TEXT_MAX = 3000;
/** The entries of one changes document hold at most this many characters: a follower reads at most 65 536. */
export const CHANGE_SIGNED_MAX = 60_000;
export const FEEDBACK_KEPT = 300;
export const ISSUED_KEPT = 2000;

const pubKey = (owner: string, id: string) => `pub:${owner}:${id}`;
export const keys = {
  publication: pubKey,
  changes: (owner: string, id: string) => `${pubKey(owner, id)}:changes`,
  feedback: (owner: string, id: string) => `${pubKey(owner, id)}:feedback`,
  followers: (owner: string, id: string) => `${pubKey(owner, id)}:followers`,
  /** What is kept of a credential's chain, by the serial of its first link (chain-record.ts). */
  chain: (owner: string, rootSerial: string) => `pubchain:${owner}:${rootSerial}`,
  follow: (owner: string, publisher: string, id: string) => `follow:${owner}:${publisher}:${id}`,
};
/** Every key prefix that holds records of `owner`: what the export reads and an erasure removes. */
const ownerPrefixes = (owner: string): string[] => [`pub:${owner}:`, `pubchain:${owner}:`, `follow:${owner}:`];
const PAGE = 500;

/** The keys under `prefix`, without their values, page after page. */
export async function* publicationKeys(storage: Storage, prefix: string): AsyncGenerator<string> {
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listMemoryMeta(PUB_GAII, { prefix, limit: PAGE, ...(after ? { after } : {}) });
    for (const r of rows) yield r.key;
    if (rows.length < PAGE) return;
    after = rows[rows.length - 1]!.key;
  }
}

export interface IssuedEntry { serial: string; holder: string; label?: string; tags: Tags; expires_at: string; at: string }

export interface PublicationRecord {
  spec: 'aimeat.publication/1';
  id: string;
  owner: string;
  title: string;
  /** Feedback from a narrowed credential: straight to the publisher (P18, the default) or through the one who passed it on. */
  feedback_route: 'direct' | 'chain';
  /** Whether a credential of this publication may be narrowed and passed on (P12; off by default). */
  narrowing: boolean;
  /** The serials the publisher revoked. What a holder revoked of its own is in the chain's record (chain-record.ts). */
  revoked: string[];
  /** When the credential of each of them ends, after which it leaves `revoked`. */
  revoked_until?: Array<{ serial: string; until: string }>;
  issued: IssuedEntry[];
  created_at: string;
  updated_at: string;
}

export const CHANGE_KINDS = ['update', 'notice', 'safety'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export interface ChangeEntry {
  seq: number;
  at: string;
  kind: ChangeKind;
  title: string;
  text?: string;
  version?: string;
  /** Where in the publication: a section, a language. */
  ref?: { section?: string; lang?: string };
  audience?: Tags;
  /** The hash of the entry before this one ('' for the first), and this entry's own. */
  prev: string;
  hash: string;
}

export interface ChangeStream { head: number; head_hash: string; entries: ChangeEntry[] }

/** The kinds of app feedback, and what a publication adds: a proposed correction and a safety observation. */
export const PUB_FEEDBACK_KINDS = [...FEEDBACK_KINDS, 'fix', 'safety'] as const;
export type PubFeedbackKind = (typeof PUB_FEEDBACK_KINDS)[number];

/** One holder's feedback: the app feedback item (P17) and what a publication adds to it. */
export interface PublicationFeedbackItem extends Omit<AppFeedbackItem, 'kind' | 'fixedVersion'> {
  kind: PubFeedbackKind;
  /** For `fixed`: the version of the publication the fix is in. */
  fixedVersion?: string;
  /** The credential holder that sent it, by id; never shown to other holders (P19). */
  holder: string;
  /** The serial of the credential it came with. */
  serial: string;
  /** The serial of the publisher's own link above it, when the credential was narrowed. */
  root?: string;
  /** Who passed the credential on, from the publisher's partner down (P18). */
  via?: string[];
  target?: { version?: string; section?: string; lang?: string; region?: string; device?: string };
  /** For a known issue: the publisher's own wording and the audience it is shown to (P19). */
  known?: { title: string; audience?: Tags; at: string };
  /** For a safety observation: when the publisher acknowledged it. Such an item is never withdrawn. */
  acknowledgedAt?: string;
}

export interface FeedbackRecord { spec: typeof APP_FEEDBACK_SPEC; appId: string; items: PublicationFeedbackItem[]; updatedAt: string }

const asRecord = <T>(v: unknown): T | null => (v && typeof v === 'object' ? v as T : null);

export interface Followers {
  /** seq → holder id → when it acknowledged that safety notice. */
  acks: Record<string, Record<string, string>>;
  /** seq → serial of a first link → how many holders below it are in `acks`. */
  ack_counts?: Record<string, Record<string, number>>;
  /** serial → where a holder asked to be told of a change. */
  notify: Record<string, NotifyEntry>;
}

export interface NotifyEntry {
  url: string; holder: string; tags: Tags; at: string;
  /** Every serial of the credential, the publisher's link first, and its end; absent on one kept before 2026-12-23. */
  serials?: string[];
  expires_at?: string;
}

const followersOf = (v: unknown): Followers => {
  const f = asRecord<Followers>(v);
  return { acks: f?.acks ?? {}, ...(f?.ack_counts ? { ack_counts: f.ack_counts } : {}), notify: f?.notify ?? {} };
};

const nowIso = () => new Date().toISOString();

export async function readPublication(storage: Storage, owner: string, id: string): Promise<PublicationRecord | null> {
  const v = asRecord<PublicationRecord>((await storage.getMemory(PUB_GAII, keys.publication(owner, id)))?.value);
  return v && v.spec === 'aimeat.publication/1' ? v : null;
}

/** Change a publication on the version it read; `change` returns the new record, null to delete, or UNCHANGED. */
export async function changePublication(
  storage: Storage, owner: string, id: string,
  change: (cur: PublicationRecord | null) => PublicationRecord | null | typeof UNCHANGED,
): Promise<PublicationRecord | null> {
  const out = await updateRecord<PublicationRecord | null>(storage, PUB_GAII, keys.publication(owner, id),
    v => asRecord<PublicationRecord>(v), cur => {
      const next = change(cur);
      if (next === UNCHANGED || next === null) return next as PublicationRecord | null | typeof UNCHANGED;
      next.issued = next.issued.slice(-ISSUED_KEPT);
      next.updated_at = nowIso();
      return next;
    }, { tag: 'publication' });
  emitChange('publications', owner);
  return out;
}

export async function readChanges(storage: Storage, owner: string, id: string): Promise<ChangeStream> {
  const v = asRecord<ChangeStream>((await storage.getMemory(PUB_GAII, keys.changes(owner, id)))?.value);
  return v && Array.isArray(v.entries) ? v : { head: 0, head_hash: '', entries: [] };
}

const entryHash = (e: Omit<ChangeEntry, 'hash'>): string => createHash('sha256').update(JSON.stringify(e)).digest('hex');

/** The publication a caller read before it writes: one made later under the same id is another one. */
export type PublicationRef = Pick<PublicationRecord, 'owner' | 'id' | 'created_at'>;

/**
 * Change a record that belongs to `pub`, on the version it read; null when the publication is gone, and
 * then nothing of the write is left. A request may cross the erasure of the publisher's account, and what
 * it wrote would wait for the next person who takes the name. So the publication is read inside the
 * change, and once more after the write: an erasure removes the publications before it lists the other
 * records (erasePublicationsOf), so a record written while the publication was there is on that list, and
 * one written after it is removed here.
 */
export async function changeRecordOf<T>(
  storage: Storage, pub: PublicationRef, key: string, parse: (v: unknown) => T,
  change: (cur: T) => T | typeof UNCHANGED, opts: { ttlHours?: number } = {},
): Promise<{ value: T; wrote: boolean } | null> {
  const current = () => readPublication(storage, pub.owner, pub.id);
  let gone = false;
  let wrote = false;
  const value = await updateRecord<T>(storage, PUB_GAII, key, parse, async cur => {
    wrote = false;
    gone = (await current())?.created_at !== pub.created_at;
    if (gone) return UNCHANGED;
    const next = change(cur);
    wrote = next !== UNCHANGED;
    return next;
  }, { tag: 'publication', firstVersion: randomInt(1, 1_000_000_000), ...opts });
  if (!wrote) return gone ? null : { value, wrote };
  const now = await current();
  if (!now) await storage.deleteMemory(PUB_GAII, key);
  if (now?.created_at !== pub.created_at) return null;
  return { value, wrote };
}

/** Append one change, numbered after the head and chained to its hash; null when the publication is gone. */
export async function appendChange(
  storage: Storage, pub: PublicationRef, input: Omit<ChangeEntry, 'seq' | 'at' | 'prev' | 'hash'>,
): Promise<ChangeEntry | null> {
  let made: ChangeEntry | null = null;
  const out = await changeRecordOf<ChangeStream>(storage, pub, keys.changes(pub.owner, pub.id),
    v => asRecord<ChangeStream>(v) ?? { head: 0, head_hash: '', entries: [] }, cur => {
      const body: Omit<ChangeEntry, 'hash'> = { seq: cur.head + 1, at: nowIso(), ...input, prev: cur.head_hash };
      made = { ...body, hash: entryHash(body) };
      return { head: made.seq, head_hash: made.hash, entries: [...cur.entries, made].slice(-CHANGES_KEPT) };
    });
  emitChange('publications', pub.owner);
  return out ? made : null;
}

export async function readFeedback(storage: Storage, owner: string, id: string): Promise<FeedbackRecord> {
  const v = asRecord<FeedbackRecord>((await storage.getMemory(PUB_GAII, keys.feedback(owner, id)))?.value);
  return v && Array.isArray(v.items) ? v : { spec: APP_FEEDBACK_SPEC, appId: `publication:${owner}/${id}`, items: [], updatedAt: nowIso() };
}

/**
 * Change the feedback record on the version it read; `change` answers false to write nothing. Closed items
 * leave first past the cap. Null when the publication is gone.
 */
export async function changeFeedback(
  storage: Storage, pub: PublicationRef, change: (rec: FeedbackRecord) => void | false,
): Promise<FeedbackRecord | null> {
  const out = await changeRecordOf<FeedbackRecord>(storage, pub, keys.feedback(pub.owner, pub.id),
    v => asRecord<FeedbackRecord>(v) ?? { spec: APP_FEEDBACK_SPEC, appId: `publication:${pub.owner}/${pub.id}`, items: [], updatedAt: nowIso() },
    cur => {
      const rec = structuredClone(cur);
      if (change(rec) === false) return UNCHANGED;
      for (let i = rec.items.length - 1; rec.items.length > FEEDBACK_KEPT && i >= 0; i--) {
        const it = rec.items[i];
        if (it.status === 'fixed' || it.status === 'declined' || it.status === 'duplicate') rec.items.splice(i, 1);
      }
      rec.updatedAt = nowIso();
      return rec;
    });
  if (out?.wrote) emitChange('publications', pub.owner);
  return out?.value ?? null;
}

export async function readFollowers(storage: Storage, owner: string, id: string): Promise<Followers> {
  return followersOf((await storage.getMemory(PUB_GAII, keys.followers(owner, id)))?.value);
}

/**
 * Change the followers record on the version it read; `change` answers false to write nothing. Null when
 * the publication is gone, or is another one than that made at `createdAt`.
 */
export async function changeFollowers(
  storage: Storage, owner: string, id: string, change: (f: Followers) => void | false, createdAt?: string,
): Promise<Followers | null> {
  const created_at = createdAt ?? (await readPublication(storage, owner, id))?.created_at;
  if (!created_at) return null;
  const out = await changeRecordOf<Followers>(storage, { owner, id, created_at }, keys.followers(owner, id), followersOf,
    cur => { const f = structuredClone(cur); return change(f) === false ? UNCHANGED : f; });
  if (out?.wrote) emitChange('publications', owner);
  return out?.value ?? null;
}

/**
 * After `owner`'s own request wrote the record `key`: true when the account was erased meanwhile, and then
 * the record is removed if it is still the one the request wrote (`mine`). `was` is the account as the
 * request found it before it waited for anything: a caller that finds none there says so itself. A later account of the same name, or the reservation of a name whose erasure is not
 * finished, is not it. A record written while the account was still there goes in the erasure's sweep after
 * its commit (services/owner/internal/erasure-sweeps.ts).
 */
export async function erasedMeanwhile(
  storage: Storage, owner: string, was: { createdAt: string }, key: string, mine: (value: unknown) => boolean,
): Promise<boolean> {
  if ((await storage.getOwner(owner))?.createdAt === was.createdAt) return false;
  const left = await storage.getMemory(PUB_GAII, key);
  if (left && mine(left.value)) await storage.deleteMemory(PUB_GAII, key);
  return true;
}

/** Every publication `owner` keeps on this node. Its stream, feedback and followers are not read. */
export async function listOwnerPublications(storage: Storage, owner: string): Promise<PublicationRecord[]> {
  const out: PublicationRecord[] = [];
  for await (const key of publicationKeys(storage, `pub:${owner}:`)) {
    const id = key.slice(`pub:${owner}:`.length);
    // `pub:<owner>:<id>` is the publication, `pub:<owner>:<id>:<part>` one of its other records.
    if (id.includes(':')) continue;
    const pub = await readPublication(storage, owner, id);
    if (pub) out.push(pub);
  }
  return out;
}

/** Every record of `owner`'s publications and follows, for the account export. */
export async function publicationRecordsOf(storage: Storage, owner: string): Promise<Array<{ key: string; value: unknown }>> {
  const out: Array<{ key: string; value: unknown }> = [];
  for (const prefix of ownerPrefixes(owner)) {
    let after: string | undefined;
    for (;;) {
      const rows = await storage.listMemory(PUB_GAII, { prefix, limit: PAGE, ...(after ? { after } : {}) });
      for (const r of rows) out.push({ key: r.key, value: r.value });
      if (rows.length < PAGE) break;
      after = rows[rows.length - 1]!.key;
    }
  }
  return out;
}

/**
 * Remove every publication record of `owner` and every publication they follow; the count removed. The
 * publications go first: a holder's request that is under way then finds none and takes its own write
 * back (changeRecordOf), and what it wrote before that is among the records listed after. In the erasure's
 * transaction on PostgreSQL the other connections still see them until the commit, so it runs once more
 * after the commit, with `writtenUpTo`: then only the records last written at or before that time go, and
 * those of somebody who has taken the name stay (services/owner/internal/erasure-sweeps.ts).
 */
export async function erasePublicationsOf(storage: Storage, owner: string, writtenUpTo?: string): Promise<number> {
  // No key of these records has another one below it (`<key>.`), so the subtree of one is that record.
  const remove = async (key: string): Promise<number> => writtenUpTo
    ? storage.deleteMemorySubtree(PUB_GAII, key, writtenUpTo)
    : (await storage.deleteMemory(PUB_GAII, key)) ? 1 : 0;
  let n = 0;
  for (const pub of await listOwnerPublications(storage, owner)) n += await remove(keys.publication(owner, pub.id));
  for (const prefix of ownerPrefixes(owner)) {
    for await (const key of publicationKeys(storage, prefix)) n += await remove(key);
  }
  return n;
}
