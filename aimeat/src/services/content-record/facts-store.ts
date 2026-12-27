/**
 * @file src/services/content-record/facts-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the content class pipeline keeps what it learned about each source (wish
 *   wish-sis-ll-n-purku-luokittelu-ja-owl, 2026-10-20).
 *
 *   SHARDS, NOT ONE KEY PER SOURCE. A node allows 1000 keys per principal by default, and one owner
 *   on production held 1883 files on 2026-10-20, so one key per source would spend the whole budget.
 *   The facts of every source are folded into FACT_SHARDS records, `contentclass.facts.00` to `.31`,
 *   value `{ v: 1, items: { [sourceId]: ContentFacts } }`. The shard is chosen by the sha256 of the
 *   source id, so the same source always lands in the same shard and the shards fill evenly. A shard
 *   is written on the version that was read (classes.ts updateOwnRecord), so two sources in the same
 *   shard written at the same moment both survive. A value may hold 1024 kB; a write that would take
 *   a shard past SHARD_LIMIT_BYTES is refused with SHARD_FULL instead of failing at the ceiling.
 *
 *   TEXT IS A FILE. The text read from a source (a PDF's text layer, a model's reading of a picture)
 *   is stored as a private file `contentclass-text/<sourceHash>.txt`, never inside a memory value,
 *   so the shards stay small. ContentFacts.textKey names it. A profile's sections (their headings
 *   and claims) are a private file the same way, `contentclass-profile/<sourceHash>.json`, named by
 *   ContentFacts.profile.detailKey; the facts keep only the compact profile, about 1 kB.
 *
 *   STALE. listFacts({ stale: true }) answers the facts whose `readFrom` differs from their
 *   `technical.contentHash`: the technical stage read a new version of the source and the AI stages
 *   have not run on it yet. Whether the source changed since the technical stage ran is the
 *   caller's to compare, since this file does not read sources.
 * @structure FACT_SHARDS · SHARD_PREFIX · SHARD_LIMIT_BYTES · sourceIdOf() · sourceHash() · shardKeyOf() ·
 *   ownWriter() · getFacts() · changeFacts() · putFacts() · deleteFacts() · deleteFactsWhere() · sourceStored() ·
 *   whereSourceIs() · isBinnedOnly() · marksOnlyFacts() ·
 *   removeFactsOf() · removeFactsWhere() · pruneFacts() · allFacts() · listFacts() · coverage() ·
 *   textKeyOf() · textHashOf() · putText() ·
 *   getText() · keptTextOf() · deleteText() · profileKeyOf() · putProfileDetail() · getProfileDetail() ·
 *   deleteProfileDetail()
 * @usage
 *   const id = sourceIdOf({ kind: 'file', owner, key: 'docs/a.pdf' });
 *   await putFacts(deps, writer, facts);
 *   const page = await listFacts(storage, ownerGhii, { kind: 'pdf', limit: 50 });
 * @version-history
 *   2026-12-23 — whereSourceIs: a record restored while its removal is worked through keeps its facts and
 *     its hold (security review portion 41).
 *   2026-12-23 — The risk marks of a deleted memory record stay with it while it is in the bin, and no read
 *     of facts shows them (isBinnedOnly); removeFactsOf `forGood` removes them too. A delete and a restore
 *     ended a hold (security review portion 41).
 *   2026-12-23 — changeFacts and putFacts `base`: an inspection keeps what others stored while it worked;
 *     removeFactsOf, removeFactsWhere and pruneFacts are the one removal of an item's facts and files;
 *     textHashOf and keptTextOf: a kept text that is not the one written is not read; listFacts takes
 *     the reader's own test in `only`. isPipelineFileKey moved to own-files.ts (security review portion
 *     41: F-f930c0e47f, F-fe9e7db167, F-82abdb6879, F-f7fd1ba68d, F-d52d69b5cf, F-9240ab0ad0).
 *   2026-11-08 — isPipelineFileKey: the exact shape of the pipeline's own file names, for the
 *     leftovers job (secaudit2026nov08b round 15).
 *   2026-11-08 — deleteFactsWhere removes every entry a test picks, one write per shard; allFacts and
 *     SHARD_PREFIX are exported for the removal of the fingerprint loop's leftovers (leftovers.ts).
 *   2026-11-04 — No per-shard getMemory for a storage without getMemoryByKeys: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.0.0 — 2026-10-20 — Initial.
 *   v1.1.0 — 2026-11-02 — The profile's sections as a private file (putProfileDetail and its kin).
 *   v1.2.0 — 2026-11-03 — listFacts filters by `keyPrefix` and `hasProfile`; `isStale` is exported.
 */
import { createHash } from 'node:crypto';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { UNCHANGED } from '../record-cas.js';
import { logger } from '../../utils/logger.js';
import { writeStorageFile, removeStorageFile } from '../stored-files/write.js';
import { ContentClassError, updateOwnRecord, type ContentDeps, type ContentWriter } from './classes.js';
import { mergeRun } from './facts-merge.js';
import { isPipelineFileKey, PROFILE_PREFIX, TEXT_PREFIX } from '../stored-files/own-files.js';
import { aiMarksOf } from './provenance-read.js';
import { binnedRisk, isInMemoryBin } from '../content-risk/risk-keys.js';
import type { RiskMarks } from '../content-risk/risk-types.js';
import type { ContentFacts, ContentKind, ContentSource, ProfileSection } from './types.js';

export const FACT_SHARDS = 32;
export const SHARD_PREFIX = 'contentclass.facts.';
/** A shard is refused past this size, under the 1024 kB value ceiling. */
export const SHARD_LIMIT_BYTES = 900 * 1024;

/** The writer of the owner's own content records, for work the node does by itself. */
export const ownWriter = (ownerGhii: string): ContentWriter => ({ principal: ownerGhii, ownerGhii, scopes: [], roles: ['owner'] });

interface Shard { v: 1; items: Record<string, ContentFacts> }

/** The stable id of a source: `file:<owner>:<key>` or `memory:<owner>:<key>`. */
export function sourceIdOf(source: ContentSource): string {
  return `${source.kind}:${source.owner}:${source.key}`;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** The first 24 hex characters of the source id's sha256. */
export function sourceHash(sourceId: string): string { return sha256(sourceId).slice(0, 24); }

/** The shard record that holds a source's facts: `contentclass.facts.00` to `.31`. */
export function shardKeyOf(sourceId: string): string {
  const n = parseInt(sha256(sourceId).slice(0, 8), 16) % FACT_SHARDS;
  return `${SHARD_PREFIX}${String(n).padStart(2, '0')}`;
}

function parseShard(v: unknown): Shard {
  const items = v && typeof v === 'object' && (v as Shard).items && typeof (v as Shard).items === 'object' ? (v as Shard).items : {};
  return { v: 1, items: { ...items } };
}

/**
 * An entry with nothing but the risk marks of a record that went into the deleted-memory bin
 * (removeFactsOf): no facts are known of the item, so every read of facts leaves it out. The marks are
 * read where all marks are (risk-store.ts), and an inspection of the item starts from nothing.
 */
export const isBinnedOnly = (f: ContentFacts | null | undefined): boolean => !!f?.risk?.binned && !f.stages?.technical;

/** One source's facts, or null. */
export async function getFacts(storage: Storage, ownerGhii: string, sourceId: string): Promise<ContentFacts | null> {
  const rec = await storage.getMemory(ownerGhii, shardKeyOf(sourceId));
  const f = parseShard(rec?.value).items[sourceId] ?? null;
  return isBinnedOnly(f) ? null : f;
}

/** The entry of an item that has risk marks and no other facts. */
export function marksOnlyFacts(source: ContentSource, marks: RiskMarks, technical: { kind: ContentKind; mimeType: string; size: number }): ContentFacts {
  const now = new Date().toISOString();
  return {
    source: { kind: source.kind, owner: source.owner, key: source.key }, sourceId: sourceIdOf(source),
    technical: { ...technical, contentHash: marks.contentHash, ai: aiMarksOf({ nodeRecord: null }) },
    stages: { risk: { at: now, ok: true } }, readFrom: marks.contentHash, updatedAt: now, risk: marks,
  };
}

/**
 * Change one source's facts: `change` gets the entry as it is stored at that moment (null when there is
 * none) and answers what it becomes, or UNCHANGED. It runs again when another write got in between, and
 * may throw to refuse. Answers the entry as stored.
 */
export async function changeFacts(
  deps: ContentDeps, writer: ContentWriter, sourceId: string,
  change: (cur: ContentFacts | null) => ContentFacts | typeof UNCHANGED,
): Promise<ContentFacts | null> {
  const key = shardKeyOf(sourceId);
  let stored = null as ContentFacts | null;
  await updateOwnRecord(deps, writer, key, (cur) => {
    const shard = parseShard(cur);
    const now = shard.items[sourceId] ?? null;
    const next = change(now);
    if (next === UNCHANGED) { stored = now; return UNCHANGED; }
    stored = next as ContentFacts;
    shard.items[sourceId] = stored;
    const bytes = Buffer.byteLength(JSON.stringify(shard), 'utf8');
    if (bytes > SHARD_LIMIT_BYTES) {
      const n = Object.keys(shard.items).length;
      throw new ContentClassError('SHARD_FULL', 507,
        `The facts record ${key} would hold ${Math.round(bytes / 1024)} kB with ${n} items, past its ${SHARD_LIMIT_BYTES / 1024} kB limit. `
        + 'Drop the oldest facts in it with deleteFacts, then write again.');
    }
    return shard;
  });
  return stored;
}

/**
 * Store one source's facts in its shard. With `base`, the entry the caller read before its work (null
 * when there was none), what others stored meanwhile is kept (facts-merge.ts: the risk marks always, a
 * correction made since, every part the caller did not change). Without it the entry is replaced.
 * Answers the entry as stored.
 */
export async function putFacts(
  deps: ContentDeps, writer: ContentWriter, facts: ContentFacts, opts: { base?: ContentFacts | null } = {},
): Promise<ContentFacts> {
  if (!facts || typeof facts.sourceId !== 'string' || !facts.sourceId) throw new ContentClassError('INVALID_INPUT', 400, 'facts.sourceId is required.');
  const { base } = opts;
  return (await changeFacts(deps, writer, facts.sourceId, (cur) => (base === undefined ? facts : mergeRun(base, facts, cur))))!;
}

/** Remove one source's facts. Nothing happens when there are none. */
export async function deleteFacts(deps: ContentDeps, writer: ContentWriter, sourceId: string): Promise<void> {
  await updateOwnRecord(deps, writer, shardKeyOf(sourceId), (cur) => {
    const shard = parseShard(cur);
    if (!(sourceId in shard.items)) return UNCHANGED;
    delete shard.items[sourceId];
    return shard;
  });
}

/** Every shard key, in order. */
const SHARD_KEYS: readonly string[] = Array.from({ length: FACT_SHARDS }, (_, i) => `${SHARD_PREFIX}${String(i).padStart(2, '0')}`);

/**
 * Remove every facts entry of the owner that `drop` answers true for: one write per shard that holds
 * one, on the version that was read. Answers how many were removed.
 */
export async function deleteFactsWhere(deps: ContentDeps, writer: ContentWriter, drop: (f: ContentFacts) => boolean): Promise<number> {
  let removed = 0;
  for (const key of SHARD_KEYS) {
    let inShard = 0;
    await updateOwnRecord(deps, writer, key, (cur) => {
      if (cur === undefined || cur === null) return UNCHANGED;
      const shard = parseShard(cur);
      inShard = 0;
      for (const [id, f] of Object.entries(shard.items)) {
        if (f && typeof f === 'object' && drop(f)) { delete shard.items[id]; inShard++; }
      }
      return inShard ? shard : UNCHANGED;
    });
    removed += inShard;
  }
  return removed;
}

/** Whether the item itself is stored now. */
export async function sourceStored(storage: Storage, source: ContentSource): Promise<boolean> {
  return source.kind === 'file'
    ? !!(await storage.getStorageFileMeta(source.owner, source.key))
    : !!(await storage.getMemory(source.owner, source.key));
}

/**
 * Where an item is now: stored, in the deleted-memory bin, or nowhere. What is kept about it for good is
 * removed only for `gone`. A restore between the two reads answers no to both, so the item is asked again.
 */
export async function whereSourceIs(storage: Storage, source: ContentSource): Promise<'stored' | 'bin' | 'gone'> {
  if (await sourceStored(storage, source)) return 'stored';
  if (source.kind === 'file') return 'gone';
  if (await isInMemoryBin(storage, source.key, source.owner)) return 'bin';
  return await sourceStored(storage, source) ? 'stored' : 'gone';
}

/** The kept text and the fingerprint's sections of one source, as its facts name them and as the pipeline names them. */
async function removeKeptFiles(deps: ContentDeps, ownerGhii: string, sourceId: string, f: ContentFacts | null): Promise<void> {
  const keys = new Set([f?.textKey, f?.profile?.detailKey, textKeyOf(sourceId), profileKeyOf(sourceId)]);
  for (const key of keys) if (key && isPipelineFileKey(key)) await deleteKept(deps, ownerGhii, key);
}

/**
 * Remove what is kept about one source: its facts, its kept text and its fingerprint's sections.
 * The one removal every path uses. The entry goes first, so no reader follows it to a missing file.
 * Answers whether there were facts.
 *
 * A deleted memory record is in the bin and can come back, so what was decided on its risk marks (a hold,
 * a release, an acceptance) stays with it: a delete and a restore would else end a hold without the
 * permission a release needs. `forGood`: the record is not in the bin either, and that goes too.
 */
export async function removeFactsOf(deps: ContentDeps, ownerGhii: string, sourceId: string, opts: { forGood?: boolean } = {}): Promise<boolean> {
  let was = null as ContentFacts | null;
  await updateOwnRecord(deps, ownWriter(ownerGhii), shardKeyOf(sourceId), (cur) => {
    const shard = parseShard(cur);
    was = shard.items[sourceId] ?? null;
    if (!was || (!opts.forGood && isBinnedOnly(was))) { was = null; return UNCHANGED; }
    const marks = !opts.forGood && was.source?.kind === 'memory' ? binnedRisk(was.risk) : null;
    if (marks) shard.items[sourceId] = marksOnlyFacts(was.source, marks, { kind: 'text', mimeType: 'text/plain', size: 0 });
    else delete shard.items[sourceId];
    return shard;
  });
  if (!was) return false;
  await removeKeptFiles(deps, ownerGhii, sourceId, was);
  return true;
}

/** removeFactsOf for every entry `drop` answers true for, one write per shard. Answers how many. */
export async function removeFactsWhere(deps: ContentDeps, ownerGhii: string, drop: (f: ContentFacts) => boolean): Promise<number> {
  const gone = new Map<string, ContentFacts>();
  const removed = await deleteFactsWhere(deps, ownWriter(ownerGhii), (f) => {
    if (!drop(f)) return false;
    gone.set(f.sourceId, f);
    return true;
  });
  for (const [sourceId, f] of gone) await removeKeptFiles(deps, ownerGhii, sourceId, f);
  return removed;
}

/**
 * Remove what is kept about the owner's items that are not stored any more. Answers how many entries
 * went. An item is asked again right before its removal, so one stored meanwhile keeps its facts. A record
 * in the deleted-memory bin keeps what was decided on its risk marks until it leaves the bin.
 */
export async function pruneFacts(deps: ContentDeps, ownerGhii: string): Promise<number> {
  let removed = 0;
  const all = (await allFacts(deps.storage, ownerGhii, { binned: true })).filter((f) => f.source?.key && f.source.owner);
  // One listing answers for the files, so the daily run does not read one record per file.
  const files = new Set(Object.entries(await deps.storage.listStorageFilesForOwners(
    [...new Set(all.filter((f) => f.source.kind === 'file').map((f) => f.source.owner))]))
    .flatMap(([owner, list]) => list.map((x) => sourceIdOf({ kind: 'file', owner, key: x.key }))));
  for (const f of all) {
    if (files.has(sourceIdOf(f.source))) continue;
    const where = await whereSourceIs(deps.storage, f.source);
    if (where !== 'stored' && await removeFactsOf(deps, ownerGhii, f.sourceId, { forGood: where === 'gone' })) removed += 1;
  }
  return removed;
}

/**
 * Every stored facts entry of the owner, read from the shards in one query. `binned`: with the entries
 * that hold the risk marks of a record in the bin and nothing else (isBinnedOnly).
 */
export async function allFacts(storage: Storage, ownerGhii: string, opts: { binned?: boolean } = {}): Promise<ContentFacts[]> {
  const rows: Array<MemoryRecord | null> = await storage.getMemoryByKeys(ownerGhii, [...SHARD_KEYS]);
  const out: ContentFacts[] = [];
  for (const r of rows) {
    if (!r || !r.key.startsWith(SHARD_PREFIX)) continue;
    for (const f of Object.values(parseShard(r.value).items)) if (f && typeof f === 'object' && typeof f.sourceId === 'string') out.push(f);
  }
  return opts.binned ? out : out.filter((f) => !isBinnedOnly(f));
}

export interface FactsFilter {
  kind?: ContentKind;
  classId?: string;
  /** true: only facts the AI stages have not caught up with (readFrom differs from technical.contentHash). */
  stale?: boolean;
  /** Only items whose key starts with this. */
  keyPrefix?: string;
  /** true: only items with a fingerprint; false: only items without one. */
  hasProfile?: boolean;
  /** 1 to 1000, default 100. */
  limit?: number;
  /** The `next` cursor of the previous page. */
  after?: string;
  /** Only entries this answers true for: the reader's own limits, applied before the page is cut. */
  only?: (f: ContentFacts) => boolean;
}

/** The facts were read from another version of the item than its technical facts name. */
export const isStale = (f: ContentFacts): boolean => !!f.technical?.contentHash && f.readFrom !== f.technical.contentHash;
const cursorOf = (f: ContentFacts): string => `${f.updatedAt}|${f.sourceId}`;

/** The owner's facts, newest first, filtered; `next` is the cursor of the following page when there is one. */
export async function listFacts(storage: Storage, ownerGhii: string, filter: FactsFilter = {}): Promise<{ items: ContentFacts[]; total: number; next?: string }> {
  const limit = Math.min(1000, Math.max(1, Math.floor(filter.limit ?? 100)));
  const matching = (await allFacts(storage, ownerGhii))
    .filter((f) => !filter.kind || f.technical?.kind === filter.kind)
    .filter((f) => !filter.classId || (f.classes ?? []).some((c) => c.id === filter.classId))
    .filter((f) => filter.stale === undefined || isStale(f) === filter.stale)
    .filter((f) => !filter.keyPrefix || (f.source?.key ?? '').startsWith(filter.keyPrefix))
    .filter((f) => filter.hasProfile === undefined || !!f.profile === filter.hasProfile)
    .filter((f) => !filter.only || filter.only(f))
    .sort((a, b) => (a.updatedAt === b.updatedAt ? (a.sourceId < b.sourceId ? -1 : 1) : (a.updatedAt < b.updatedAt ? 1 : -1)));
  let start = 0;
  if (filter.after) {
    const at = matching.findIndex((f) => cursorOf(f) === filter.after);
    if (at >= 0) start = at + 1;
    else {
      // The entry the cursor named is gone or changed: continue after where it sorted.
      const [u, s] = [filter.after.slice(0, filter.after.indexOf('|')), filter.after.slice(filter.after.indexOf('|') + 1)];
      start = matching.findIndex((f) => f.updatedAt < u || (f.updatedAt === u && f.sourceId > s));
      if (start < 0) start = matching.length;
    }
  }
  const items = matching.slice(start, start + limit);
  const more = start + limit < matching.length;
  return { items, total: matching.length, ...(more && items.length ? { next: cursorOf(items[items.length - 1]) } : {}) };
}

/** How much of the owner's content has facts, a description and content classes. */
export async function coverage(storage: Storage, ownerGhii: string): Promise<{
  total: number; byKind: Record<ContentKind, number>; withDescription: number; withClasses: number; byClass: Record<string, number>;
}> {
  const byKind: Record<ContentKind, number> = { pdf: 0, image: 0, video: 0, text: 0, other: 0 };
  const byClass: Record<string, number> = {};
  let withDescription = 0; let withClasses = 0;
  const all = await allFacts(storage, ownerGhii);
  for (const f of all) {
    const k = f.technical?.kind;
    if (k && k in byKind) byKind[k] += 1;
    if (f.description?.text) withDescription += 1;
    if (f.classes?.length) {
      withClasses += 1;
      for (const c of f.classes) byClass[c.id] = (byClass[c.id] ?? 0) + 1;
    }
  }
  return { total: all.length, byKind, withDescription, withClasses, byClass };
}

/** The stored text file of a source: `contentclass-text/<sourceHash>.txt`. */
export function textKeyOf(sourceId: string): string { return `${TEXT_PREFIX}${sourceHash(sourceId)}.txt`; }

/** "sha256:<hex>" of a text as it is stored. Kept in ContentFacts.textHash. */
export function textHashOf(text: string): string {
  return `sha256:${createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')}`;
}

/** Store one of the pipeline's own files, private, in the owner's files. */
async function putKept(deps: ContentDeps, ownerGhii: string, key: string, data: string, mimeType: string): Promise<string> {
  const r = await writeStorageFile({ storage: deps.storage, config: deps.config }, ownerGhii,
    { key, data: Buffer.from(data, 'utf8'), mimeType, visibility: 'private', pipelineFile: true });
  if (!r.ok) throw new ContentClassError(r.code, r.status, r.message);
  return key;
}

/** Store the text read from a source as a private file of the owner. Answers its key. */
export async function putText(deps: ContentDeps, writer: ContentWriter, sourceId: string, text: string): Promise<string> {
  return putKept(deps, writer.ownerGhii, textKeyOf(sourceId), String(text ?? ''), 'text/plain; charset=utf-8');
}

/** A stored text, or null when there is none. Reads only keys under contentclass-text/. */
export async function getText(storage: Storage, ownerGhii: string, key: string): Promise<string | null> {
  if (!key.startsWith(TEXT_PREFIX)) return null;
  const file = await storage.getStorageFile(ownerGhii, key);
  return file?.data ? Buffer.from(file.data).toString('utf8') : null;
}

/**
 * The kept text of one item, or null when there is none, when its file is gone, or when the file does
 * not hold the text the pipeline wrote (`textHash`): the owner's files are theirs to change, and other
 * words are not what was read from the item. Facts from before the hash was kept are taken as they are.
 */
export async function keptTextOf(storage: Storage, ownerGhii: string, f: Pick<ContentFacts, 'textKey' | 'textHash'>): Promise<string | null> {
  const text = f.textKey ? await getText(storage, ownerGhii, f.textKey) : null;
  return text !== null && f.textHash && textHashOf(text) !== f.textHash ? null : text;
}

/** The stored profile sections of a source: `contentclass-profile/<sourceHash>.json`. */
export function profileKeyOf(sourceId: string): string { return `${PROFILE_PREFIX}${sourceHash(sourceId)}.json`; }

/** Store a profile's sections (headings, claims, per-section axes) as a private file of the owner. Answers its key. */
export async function putProfileDetail(deps: ContentDeps, writer: ContentWriter, sourceId: string, sections: ProfileSection[]): Promise<string> {
  return putKept(deps, writer.ownerGhii, profileKeyOf(sourceId), JSON.stringify({ v: 1, sections }), 'application/json');
}

/** A profile's stored sections, or null. Reads only keys under contentclass-profile/. */
export async function getProfileDetail(storage: Storage, ownerGhii: string, key: string): Promise<ProfileSection[] | null> {
  if (!key.startsWith(PROFILE_PREFIX)) return null;
  const file = await storage.getStorageFile(ownerGhii, key);
  if (!file?.data) return null;
  try {
    const v = JSON.parse(Buffer.from(file.data).toString('utf8')) as { sections?: unknown };
    return Array.isArray(v.sections) ? v.sections as ProfileSection[] : null;
  } catch (err) {
    // A detail file that does not parse is read as none; the compact profile in the facts stays.
    logger.warn('contentclass: a profile sections file does not parse', { key, error: String(err) });
    return null;
  }
}

/** Remove one of the pipeline's own files. Answers false when there was none. */
async function deleteKept(deps: ContentDeps, ownerGhii: string, key: string): Promise<boolean> {
  const r = await removeStorageFile({ storage: deps.storage, config: deps.config }, ownerGhii, key);
  if (r.ok) return true;
  if (r.code === 'NOT_FOUND') return false;
  throw new ContentClassError(r.code, r.status, r.message);
}

/** Remove a profile's stored sections. Answers false when there were none. */
export async function deleteProfileDetail(deps: ContentDeps, ownerGhii: string, key: string): Promise<boolean> {
  if (!key.startsWith(PROFILE_PREFIX)) throw new ContentClassError('INVALID_INPUT', 400, `${key} is not a content class profile file.`);
  return deleteKept(deps, ownerGhii, key);
}

/** Remove a stored text. Answers false when there was none. */
export async function deleteText(deps: ContentDeps, ownerGhii: string, key: string): Promise<boolean> {
  if (!key.startsWith(TEXT_PREFIX)) throw new ContentClassError('INVALID_INPUT', 400, `${key} is not a content class text file.`);
  return deleteKept(deps, ownerGhii, key);
}
