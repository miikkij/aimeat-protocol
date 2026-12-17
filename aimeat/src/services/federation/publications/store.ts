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
 *   FeedbackRecord · Followers · readPublication() · changePublication() · readChanges() · appendChange() ·
 *   readFeedback() · changeFeedback() · readFollowers() · changeFollowers() · listOwnerPublications() ·
 *   publicationRecordsOf() · erasePublicationsOf()
 * @usage const pub = await readPublication(storage, owner, id);
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 *   v1.1.0 — 2026-12-17 — Every write fires a `publications` change for the owner, so the owner's Publications page loads again when a partner's feedback or a status arrives.
 */
import { createHash } from 'node:crypto';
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
export const FEEDBACK_KEPT = 300;
export const ISSUED_KEPT = 2000;

const pubKey = (owner: string, id: string) => `pub:${owner}:${id}`;
export const keys = {
  publication: pubKey,
  changes: (owner: string, id: string) => `${pubKey(owner, id)}:changes`,
  feedback: (owner: string, id: string) => `${pubKey(owner, id)}:feedback`,
  followers: (owner: string, id: string) => `${pubKey(owner, id)}:followers`,
  follow: (owner: string, publisher: string, id: string) => `follow:${owner}:${publisher}:${id}`,
};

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
  revoked: string[];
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
  /** Who passed the credential on, from the publisher's partner down (P18). */
  via?: string[];
  target?: { version?: string; section?: string; lang?: string; region?: string; device?: string };
  /** For a known issue: the publisher's own wording and the audience it is shown to (P19). */
  known?: { title: string; audience?: Tags; at: string };
  /** For a safety observation: when the publisher acknowledged it. Such an item is never withdrawn. */
  acknowledgedAt?: string;
}

export interface FeedbackRecord { spec: typeof APP_FEEDBACK_SPEC; appId: string; items: PublicationFeedbackItem[]; updatedAt: string }

export interface Followers {
  /** seq → holder id → when it acknowledged that safety notice. */
  acks: Record<string, Record<string, string>>;
  /** serial → where a holder asked to be told of a change. */
  notify: Record<string, { url: string; holder: string; tags: Tags; at: string }>;
}

const nowIso = () => new Date().toISOString();
const asRecord = <T>(v: unknown): T | null => (v && typeof v === 'object' ? v as T : null);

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

/** Append one change, numbered after the head and chained to its hash. */
export async function appendChange(
  storage: Storage, owner: string, id: string, input: Omit<ChangeEntry, 'seq' | 'at' | 'prev' | 'hash'>,
): Promise<ChangeEntry> {
  let made: ChangeEntry | null = null;
  await updateRecord<ChangeStream>(storage, PUB_GAII, keys.changes(owner, id),
    v => asRecord<ChangeStream>(v) ?? { head: 0, head_hash: '', entries: [] }, cur => {
      const body: Omit<ChangeEntry, 'hash'> = { seq: cur.head + 1, at: nowIso(), ...input, prev: cur.head_hash };
      made = { ...body, hash: entryHash(body) };
      return { head: made.seq, head_hash: made.hash, entries: [...cur.entries, made].slice(-CHANGES_KEPT) };
    }, { tag: 'publication' });
  emitChange('publications', owner);
  return made as unknown as ChangeEntry;
}

export async function readFeedback(storage: Storage, owner: string, id: string): Promise<FeedbackRecord> {
  const v = asRecord<FeedbackRecord>((await storage.getMemory(PUB_GAII, keys.feedback(owner, id)))?.value);
  return v && Array.isArray(v.items) ? v : { spec: APP_FEEDBACK_SPEC, appId: `publication:${owner}/${id}`, items: [], updatedAt: nowIso() };
}

/** Change the feedback record on the version it read; `change` may throw to refuse. Closed items leave first past the cap. */
export async function changeFeedback(
  storage: Storage, owner: string, id: string, change: (rec: FeedbackRecord) => void,
): Promise<FeedbackRecord> {
  const out = await updateRecord<FeedbackRecord>(storage, PUB_GAII, keys.feedback(owner, id),
    v => asRecord<FeedbackRecord>(v) ?? { spec: APP_FEEDBACK_SPEC, appId: `publication:${owner}/${id}`, items: [], updatedAt: nowIso() },
    cur => {
      const rec = structuredClone(cur);
      change(rec);
      for (let i = rec.items.length - 1; rec.items.length > FEEDBACK_KEPT && i >= 0; i--) {
        const it = rec.items[i];
        if (it.status === 'fixed' || it.status === 'declined' || it.status === 'duplicate') rec.items.splice(i, 1);
      }
      rec.updatedAt = nowIso();
      return rec;
    }, { tag: 'publication' });
  emitChange('publications', owner);
  return out;
}

export async function readFollowers(storage: Storage, owner: string, id: string): Promise<Followers> {
  const v = asRecord<Followers>((await storage.getMemory(PUB_GAII, keys.followers(owner, id)))?.value);
  return { acks: v?.acks ?? {}, notify: v?.notify ?? {} };
}

export async function changeFollowers(storage: Storage, owner: string, id: string, change: (f: Followers) => void): Promise<Followers> {
  const out = await updateRecord<Followers>(storage, PUB_GAII, keys.followers(owner, id),
    v => ({ acks: asRecord<Followers>(v)?.acks ?? {}, notify: asRecord<Followers>(v)?.notify ?? {} }),
    cur => { const f = structuredClone(cur); change(f); return f; }, { tag: 'publication' });
  emitChange('publications', owner);
  return out;
}

/** Every publication `owner` keeps on this node. */
export async function listOwnerPublications(storage: Storage, owner: string): Promise<PublicationRecord[]> {
  const rows = await storage.listMemory(PUB_GAII, { prefix: `pub:${owner}:`, limit: 1000 });
  return rows.map(r => asRecord<PublicationRecord>(r.value)).filter((v): v is PublicationRecord => !!v && v.spec === 'aimeat.publication/1');
}

/** Every record of `owner`'s publications and follows, for the account export. */
export async function publicationRecordsOf(storage: Storage, owner: string): Promise<Array<{ key: string; value: unknown }>> {
  const out: Array<{ key: string; value: unknown }> = [];
  for (const prefix of [`pub:${owner}:`, `follow:${owner}:`]) {
    for (const r of await storage.listMemory(PUB_GAII, { prefix, limit: 5000 })) out.push({ key: r.key, value: r.value });
  }
  return out;
}

/** Remove every publication record of `owner` and every publication they follow; the count removed. */
export async function erasePublicationsOf(storage: Storage, owner: string): Promise<number> {
  let n = 0;
  for (const prefix of [`pub:${owner}:`, `follow:${owner}:`]) {
    for (const r of await storage.listMemory(PUB_GAII, { prefix, limit: 5000 })) {
      if (await storage.deleteMemory(PUB_GAII, r.key)) n++;
    }
  }
  return n;
}
