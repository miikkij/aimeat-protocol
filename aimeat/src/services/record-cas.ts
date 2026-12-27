/**
 * @file src/services/record-cas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Change one stored record without losing a concurrent writer's change: read it, apply
 *   the change, and write only if nobody wrote it meanwhile (storage setMemoryIfVersion, and
 *   createMemoryIfAbsent for the first write); on a conflict, read again and re-apply. Moved out of
 *   services/classification/system-record.ts, which now calls it, so every service record that more
 *   than one request writes has one way to do it (secaudit 2026-10, PKG-7: the package entitlement
 *   and claim records were written as a stale copy plus one change, so concurrent grants wiped each
 *   other's).
 * @structure CAS_ATTEMPTS · casPause() · storeAgain() · deleteFrom() · UNCHANGED · updateRecord() · updateMemoryRecord()
 * @usage await updateRecord(storage, 'package-entitlements', key, parse, cur => ({ ...cur, n: 1 }), { tag: 'x' });
 *   await updateMemoryRecord(storage, owner, key, rec => rec ? { tags: [...rec.tags, 't'] } : UNCHANGED);
 * @version-history
 *   2026-12-26 — storeAgain(): a listed record stored again unchanged, on the version read; deleteFrom() from
 *     services/agent-record/clearing.ts (portion 77).
 *   2026-12-26 — updateMemoryRecord leaves the flag count to storage, so a flag raised between its read and
 *     its write is kept (security review portion 72, C2).
 *   2026-12-23 — updateRecord and updateMemoryRecord wait a short random time between tries and take more of
 *     them: eight purchases of one seller at the same moment used up ten tries on PostgreSQL, and some were
 *     refused, also after payment (security review portion 48). `opts.firstVersion` for a key that is deleted
 *     and made again (portion 43).
 *   2026-12-24 — `opts.busy`: more attempts with a random wait between them, for a record that many requests
 *     write at the same moment (security review portion 41).
 *   2026-12-16 — A change of updateMemoryRecord may set `trackable`, for a record that keeps its
 *     history (an app's config values; security review portion 23, F-b9802553ae).
 *   2026-11-04 — No plain setMemory when the storage lacks setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on the Storage interface now (codebase analysis 2026-11-03, item D-e).
 *   v1.3.0 — 2026-10-19 — `opts.visibility` also takes a function of the stored record, for a caller
 *     whose blind write kept the stored record's visibility (wish
 *     wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j, G6).
 *   v1.2.0 — 2026-10-19 — updateMemoryRecord(): the same conditional write for a caller that sets the
 *     record's tags or visibility as well as its value, or keeps the stored ones (check:atomic-writes).
 *   v1.1.0 — 2026-10-18 — `opts.tags`: the whole tag list, or a function of the stored record, for a
 *     caller whose blind write kept more than one tag or the stored record's own tags (wish
 *     wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.0.0 — 2026-10-05 — Moved from classification/system-record.ts (secaudit 2026-10, PKG-7).
 */
import type { Storage, MemoryRecord } from '../storage/interface.js';

export const CAS_ATTEMPTS = 10;

/** Tries updateRecord and updateMemoryRecord take, with casPause between them: many requests may change one record at once. */
const UPDATE_ATTEMPTS = 60;

/** Wait a short random time after lost try number `attempt` (from 0), longer at each one, so that writers of one record do not go on losing to each other. */
export const casPause = (attempt: number): Promise<void> =>
  new Promise(resolve => { setTimeout(resolve, Math.floor(Math.random() * Math.min(250, 4 * (attempt + 1) ** 2))); });

/**
 * Store `listed` again with its content unchanged, so that what the storage computes from it (its search
 * text) is computed again. Only on the version that was read: a record that changed since is read again, and
 * one that was deleted stays deleted. Answers whether it was stored; throws when it changed at every try.
 */
export async function storeAgain(storage: Storage, listed: MemoryRecord): Promise<boolean> {
  let rec: MemoryRecord | null = listed;
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    if (await storage.setMemoryIfVersion({ ...rec, version: rec.version + 1 }, rec.version)) return true;
    await casPause(attempt);
    rec = await storage.getMemory(listed.ownerGaii, listed.key);
    if (!rec) return false;
  }
  throw new Error(`${listed.ownerGaii} ${listed.key} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
}

/**
 * Delete the record `key`, unless it was written after `before`: then only on the version that was read, and
 * one that changed since is read again. Throws when it changed at every try, so the step stays open.
 */
export async function deleteFrom(storage: Storage, ownerGaii: string, key: string, before?: string): Promise<void> {
  if (before === undefined) { await storage.deleteMemory(ownerGaii, key); return; }
  for (let tries = 0; tries < CAS_ATTEMPTS; tries++) {
    const rec = await storage.getMemory(ownerGaii, key);
    if (!rec || rec.updatedAt > before || await storage.deleteMemoryIfVersion(ownerGaii, key, rec.version)) return;
  }
  throw new Error(`${ownerGaii} ${key} changed at every try; try again`);
}

/** A wait of a random part of `most` milliseconds, so writers that met do not meet again. */
const randomWait = (most: number): Promise<void> => new Promise((r) => { setTimeout(r, Math.random() * most); });

/** What a `mutate` answers to write nothing. */
export const UNCHANGED = Symbol('unchanged');

/**
 * Read `owner`'s record `key`, change it with `mutate`, and write it only if nobody wrote it
 * meanwhile; on a conflict read again and re-apply. `mutate` may run more than once, so it depends
 * only on what it is given. It answers UNCHANGED to write nothing. Answers the value as stored.
 */
export async function updateRecord<T>(
  storage: Storage, owner: string, key: string, parse: (v: unknown) => T,
  mutate: (cur: T) => T | typeof UNCHANGED | Promise<T | typeof UNCHANGED>,
  opts: {
    tag: string; ttlHours?: number | null;
    /** The visibility to write (default private), or a function of the stored record (null when absent). */
    visibility?: MemoryRecord['visibility'] | ((stored: MemoryRecord | null) => MemoryRecord['visibility']);
    /** The tags to write in place of `[tag]`, or a function of the stored record (null when absent). */
    tags?: string[] | ((stored: MemoryRecord | null) => string[]);
    /**
     * The version a new record starts at (default 1). A key whose record is deleted and made again gives each one
     * a start of its own, so that a write based on the deleted record does not match the new one.
     */
    firstVersion?: number;
    /** A record many requests write at once: the attempts, and the longest wait after the first conflict in
     *  milliseconds, which grows by itself after each one. Without it: UPDATE_ATTEMPTS attempts with casPause between them. */
    busy?: { attempts: number; waitMs: number };
  },
): Promise<T> {
  const attempts = opts.busy?.attempts ?? UPDATE_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await (opts.busy ? randomWait(opts.busy.waitMs * attempt) : casPause(attempt - 1));
    const rec = await storage.getMemory(owner, key);
    const cur = parse(rec?.value);
    const next = await mutate(cur);
    if (next === UNCHANGED) return cur;
    const now = new Date().toISOString();
    const tags = typeof opts.tags === 'function' ? opts.tags(rec ?? null) : opts.tags ?? [opts.tag];
    const visibility = typeof opts.visibility === 'function' ? opts.visibility(rec ?? null) : opts.visibility ?? 'private';
    const record: MemoryRecord = {
      key, ownerGaii: owner, value: next, visibility, tags, ttlHours: opts.ttlHours ?? null,
      version: rec ? rec.version + 1 : opts.firstVersion ?? 1, createdAt: rec?.createdAt ?? now, updatedAt: now,
    };
    if (!rec) {
      if (await storage.createMemoryIfAbsent(record)) return next;
    } else {
      if (await storage.setMemoryIfVersion(record, rec.version)) return next;
    }
  }
  throw new Error(`${owner} ${key} changed under every one of ${attempts} attempts; try again`);
}

/** What a `change` of updateMemoryRecord answers: the fields this write sets. */
export type MemoryRecordChange = Partial<Pick<MemoryRecord, 'value' | 'visibility' | 'tags' | 'ttlHours' | 'groupId' | 'workspaceRef' | 'trackable'>>;

/**
 * updateRecord for a caller that decides more than the value: `change` gets the stored record (null
 * when there is none) and answers the fields to write, or UNCHANGED. Every other field of the stored
 * record is carried over, as a write of the record that was read always did; a new record starts
 * private, untagged and without a TTL. Written on the version that was read (createMemoryIfAbsent for
 * the first write); on a conflict `change` runs again on a fresh read, so it depends only on what it is
 * given. Answers the record as written, or null when `change` wrote nothing.
 */
export async function updateMemoryRecord(
  storage: Storage, owner: string, key: string,
  change: (rec: MemoryRecord | null) => MemoryRecordChange | typeof UNCHANGED | Promise<MemoryRecordChange | typeof UNCHANGED>,
): Promise<MemoryRecord | null> {
  for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt++) {
    if (attempt) await casPause(attempt - 1);
    const rec = await storage.getMemory(owner, key);
    const patch = await change(rec);
    if (patch === UNCHANGED) return null;
    const now = new Date().toISOString();
    const base: MemoryRecord = rec ?? {
      key, ownerGaii: owner, value: null, visibility: 'private', tags: [], ttlHours: null, version: 0, createdAt: now, updatedAt: now,
    };
    const record: MemoryRecord = {
      ...base, ...patch, key, ownerGaii: owner, version: base.version + 1, createdAt: base.createdAt, updatedAt: now,
      // Not the count that was read: storage keeps the one the row has, with a flag raised meanwhile.
      flagCount: undefined,
    };
    if (!rec) {
      if (await storage.createMemoryIfAbsent(record)) return record;
    } else {
      if (await storage.setMemoryIfVersion(record, rec.version)) return record;
    }
  }
  throw new Error(`${owner} ${key} changed under every one of ${UPDATE_ATTEMPTS} attempts; try again`);
}
