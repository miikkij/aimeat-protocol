/**
 * @file src/services/parties/activity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an outside party's reads leave behind, without a write per request (plan
 *   doc-mvwxcas3dom3, D2.9, D3.5; lead decision L3).
 *
 *   THREE THINGS ARE KEPT, EACH BATCHED:
 *     - the read log, `party-reads.<yyyy-mm>` per owner: every read a party made, served or refused,
 *       held in this process and written at most once every READ_LOG_FLUSH_MS per owner;
 *     - the party's own counters on the `parties` record: `lastSeenAt`, each key's `lastUsedAt` and
 *       `failedAttempts`, written at most once a minute per owner (TOUCH_FLUSH_MS);
 *     - the rate limit: a fixed one-minute window per party uid, in this process only.
 *   An owner read of the parties or the read log flushes that owner's pending entries first
 *   (flushOwner), so what the owner sees is current. A process that stops loses at most the entries
 *   of the last few seconds of the read log and the last minute of counters; nothing a read decides
 *   depends on them.
 *
 *   THE CAP. A month's record holds at most READ_LOG_MONTH_CAP entries (a record is at most 1024 kB;
 *   an entry is about 200 bytes, and `what` is cut to WHAT_MAX). A refusal repeated within a minute is
 *   one entry with `times`. In a full log every party keeps a share: the reads of the party that holds
 *   the most entries are counted, newest first, to make room for a party that holds fewer, so one
 *   party's reads never leave another party's without a trace. `dropped` counts every read that is not
 *   listed and `notKept` says whose they were and when the last one was.
 * @structure READ_LOG_MONTH_CAP · PartyReadEntry · PartyReadLog · addReads · logPartyRead · noteKeyUse ·
 *   noteFailedAttempt · takeReadSlot · flushOwner · flushAll · readLogKey · parseReadLog ·
 *   holdPartyActivityForErasure
 * @usage logPartyRead(storage, ownerGhii, { at, share, party, uid, what, verdict: 'served' });
 * @version-history
 *   v1.3.0 — 2026-12-22 — One party cannot fill the month's log for the others: each party keeps a share,
 *     repeated refusals are one entry, and a long name is cut (security review portion 30, F-89684cf7e8).
 *   v1.2.0 — 2026-11-14 — holdPartyActivityForErasure: before the erasure cascade, the owner's waiting
 *     read entries and counters are dropped and a write in progress answers, and none of the owner's is
 *     kept until it ends. A waiting entry wrote the month's read log back under the erased GHII
 *     (register finding f-2026-11-13-write-buffers-and-erasure).
 *   v1.1.0 — 2026-11-01 — A served entry names the version read when it is known (plan D6.4).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D2.9, D3.5).
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { logger } from '../../utils/logger.js';
import { PARTIES_KEY, PARTY_READS_PREFIX, parsePartiesValue } from './contract.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';

/** The most read entries one owner's month record keeps; past it they are counted in `dropped`. */
export const READ_LOG_MONTH_CAP = 4000;
/** The longest `what` an entry keeps: a package and a resource name of the longest kind fit. */
const WHAT_MAX = 160;
/** How long read entries wait before they are written, per owner. */
const READ_LOG_FLUSH_MS = 2_000;
/** The shortest time between two writes of an owner's party counters. */
const TOUCH_FLUSH_MS = 60_000;

/** One read a party made. */
export interface PartyReadEntry {
    at: string;
    /** The share (consent id) the read was decided on, or null when no share named the package. */
    share: string | null;
    /** The party's name, and its uid so a name reused later is told apart. */
    party: string;
    uid: string;
    /** What was read: `<package>` or `<package>/<resource>`, and the endpoint kind. */
    what: string;
    rows?: number;
    /** The version read, when the request or the share named one (sha256:<hex>). A read of the newest
     *  version names none; services/datapackage/versions-in-use.ts places it on the version that was
     *  newest at its time. */
    version?: string;
    verdict: 'served' | 'refused';
    /** The refusal's code, for a refused read. */
    code?: string;
    /** How many times the same refusal came within the entry's minute, when more than once. */
    times?: number;
}

export interface PartyReadLog {
    month: string;
    entries: PartyReadEntry[];
    /** The reads that are counted and not listed, of every party. */
    dropped: number;
    /** The same count for each party (uid), with the time of its last one. A record from before
     *  2026-12-22 has none for the reads it dropped then. */
    notKept?: Record<string, { n: number; last: string }>;
}

/** The read log key of the month `at` falls in. */
export function readLogKey(at: string | Date = new Date()): string {
    return `${PARTY_READS_PREFIX}${new Date(at).toISOString().slice(0, 7)}`;
}

export function parseReadLog(v: unknown, month: string): PartyReadLog {
    const r = (v && typeof v === 'object' ? v : {}) as Partial<PartyReadLog>;
    return {
        month: typeof r.month === 'string' ? r.month : month, entries: Array.isArray(r.entries) ? r.entries : [], dropped: Number(r.dropped) || 0,
        ...(r.notKept && typeof r.notKept === 'object' ? { notKept: r.notKept } : {}),
    };
}

/** One entry for a refusal repeated within a minute. Past the rate limit the name asked for says nothing. */
const repeatKey = (e: PartyReadEntry): string => `${e.uid}\n${e.code ?? ''}\n${e.at.slice(0, 16)}\n${e.code === 'RATE_LIMITED' ? '' : `${e.share ?? ''}\n${e.what}`}`;

/**
 * Add a batch of reads to a month's log (see THE CAP in the file header). A full log makes room for a
 * party by counting, in place of listing, one read of the party that holds the most entries: its newest
 * refused one, or its newest. So a party with few reads is always listed, whatever another party does.
 */
export function addReads(cur: PartyReadLog, batch: readonly PartyReadEntry[], cap = READ_LOG_MONTH_CAP): PartyReadLog {
    const entries: Array<PartyReadEntry | null> = [...cur.entries];
    const held = new Map<string, number>();
    const refusals = new Map<string, number>();
    cur.entries.forEach((e, i) => {
        held.set(e.uid, (held.get(e.uid) ?? 0) + 1);
        if (e.verdict === 'refused') refusals.set(repeatKey(e), i);
    });
    let size = entries.length;
    let dropped = cur.dropped;
    const notKept = { ...(cur.notKept ?? {}) };
    const count = (e: PartyReadEntry): void => {
        const n = e.times ?? 1;
        const was = notKept[e.uid];
        dropped += n;
        notKept[e.uid] = { n: (was?.n ?? 0) + n, last: was && was.last > e.at ? was.last : e.at };
    };
    for (const e of batch) {
        const same = e.verdict === 'refused' ? refusals.get(repeatKey(e)) : undefined;
        const first = same === undefined ? null : entries[same];
        if (first) { entries[same!] = { ...first, times: (first.times ?? 1) + 1 }; continue; }
        if (size >= cap) {
            let most = e.uid;
            for (const [uid, n] of held) if (n > (held.get(most) ?? 0)) most = uid;
            // Its own share is as large as anybody's: the read is counted and not listed.
            if (most === e.uid || (held.get(most) ?? 0) <= (held.get(e.uid) ?? 0) + 1) { count(e); continue; }
            let out = -1;
            for (let i = entries.length - 1; i >= 0; i--) {
                const x = entries[i];
                if (x?.uid !== most) continue;
                if (out < 0) out = i;
                if (x.verdict === 'refused') { out = i; break; }
            }
            count(entries[out]!);
            entries[out] = null;
            held.set(most, held.get(most)! - 1);
            size--;
        }
        if (e.verdict === 'refused') refusals.set(repeatKey(e), entries.length);
        entries.push(e);
        held.set(e.uid, (held.get(e.uid) ?? 0) + 1);
        size++;
    }
    return {
        month: cur.month, entries: entries.filter((e): e is PartyReadEntry => e !== null), dropped,
        ...(Object.keys(notKept).length ? { notKept } : {}),
    };
}

interface Touch { failed: number; lastSeenAt?: string; keys: Map<string, string> }
interface OwnerPending {
    storage: Storage;
    reads: PartyReadEntry[];
    readTimer?: ReturnType<typeof setTimeout>;
    touches: Map<string, Touch>;
    touchTimer?: ReturnType<typeof setTimeout>;
    lastTouchFlush: number;
}

const pending = new Map<string, OwnerPending>();
/** The owners whose erasure runs now, whose entries are not kept, and the writes in progress an
 *  erasure waits for (holdPartyActivityForErasure). */
const erasing = new ErasureHolds();

function pendingOf(storage: Storage, ownerGhii: string): OwnerPending {
    let p = pending.get(ownerGhii);
    if (!p) { p = { storage, reads: [], touches: new Map(), lastTouchFlush: 0 }; pending.set(ownerGhii, p); }
    p.storage = storage;
    return p;
}

function touchOf(p: OwnerPending, uid: string): Touch {
    let t = p.touches.get(uid);
    if (!t) { t = { failed: 0, keys: new Map() }; p.touches.set(uid, t); }
    return t;
}

function scheduleTouchFlush(ownerGhii: string, p: OwnerPending): void {
    if (p.touchTimer) return;
    const wait = Math.max(0, p.lastTouchFlush + TOUCH_FLUSH_MS - Date.now());
    p.touchTimer = setTimeout(() => { void flushTouches(ownerGhii); }, wait);
    p.touchTimer.unref?.();
}

/** A key of the party was used: the key's lastUsedAt and the party's lastSeenAt move, at most once a minute. */
export function noteKeyUse(storage: Storage, ownerGhii: string, uid: string, kid: string, at = new Date().toISOString()): void {
    if (erasing.covers(ownerGhii)) return;
    const p = pendingOf(storage, ownerGhii);
    const t = touchOf(p, uid);
    t.lastSeenAt = at;
    t.keys.set(kid, at);
    scheduleTouchFlush(ownerGhii, p);
}

/** A wrong key was presented for the party (D2.9). */
export function noteFailedAttempt(storage: Storage, ownerGhii: string, uid: string): void {
    if (erasing.covers(ownerGhii)) return;
    const p = pendingOf(storage, ownerGhii);
    touchOf(p, uid).failed++;
    scheduleTouchFlush(ownerGhii, p);
}

/** One read, served or refused, for the owner's read log. */
export function logPartyRead(storage: Storage, ownerGhii: string, entry: PartyReadEntry): void {
    // An owner being erased: the cascade deletes the read log, so it is not started again.
    if (erasing.covers(ownerGhii)) return;
    const p = pendingOf(storage, ownerGhii);
    // A refused read may name anything the caller typed, so its name is cut to a fixed length.
    p.reads.push(entry.what.length > WHAT_MAX ? { ...entry, what: `${entry.what.slice(0, WHAT_MAX)}…` } : entry);
    if (p.readTimer) return;
    p.readTimer = setTimeout(() => { void flushReads(ownerGhii); }, READ_LOG_FLUSH_MS);
    p.readTimer.unref?.();
}

async function flushReads(ownerGhii: string): Promise<void> {
    const p = pending.get(ownerGhii);
    if (!p) return;
    if (p.readTimer) { clearTimeout(p.readTimer); p.readTimer = undefined; }
    const batch = p.reads.splice(0);
    if (!batch.length || erasing.covers(ownerGhii)) return;
    // An entry belongs to the month it happened in; a batch across a month boundary writes two records.
    const byKey = new Map<string, PartyReadEntry[]>();
    for (const e of batch) { const k = readLogKey(e.at); (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(e); }
    for (const [key, entries] of byKey) {
        const month = key.slice(PARTY_READS_PREFIX.length);
        try {
            await erasing.track(updateRecord(p.storage, ownerGhii, key, v => parseReadLog(v, month), cur => {
                return { ...addReads(cur, entries), month };
            }, { tag: 'party-reads' }));
        } catch (err) {
            logger.warn('party read log: a batch could not be written; those entries are lost', { owner: ownerGhii, entries: entries.length, error: String(err) });
        }
    }
}

async function flushTouches(ownerGhii: string): Promise<void> {
    const p = pending.get(ownerGhii);
    if (!p) return;
    if (p.touchTimer) { clearTimeout(p.touchTimer); p.touchTimer = undefined; }
    if (!p.touches.size) return;
    const touches = new Map(p.touches);
    p.touches.clear();
    p.lastTouchFlush = Date.now();
    if (erasing.covers(ownerGhii)) return;
    try {
        await erasing.track(updateRecord(p.storage, ownerGhii, PARTIES_KEY, parsePartiesValue, cur => {
            let changed = false;
            const parties = cur.parties.map(party => {
                const t = touches.get(party.uid);
                if (!t) return party;
                changed = true;
                return {
                    ...party,
                    failedAttempts: (party.failedAttempts ?? 0) + t.failed,
                    ...(t.lastSeenAt ? { lastSeenAt: t.lastSeenAt } : {}),
                    keys: party.keys.map(k => (t.keys.has(k.id) ? { ...k, lastUsedAt: t.keys.get(k.id)! } : k)),
                };
            });
            // A party deleted meanwhile is not written back: its touches are dropped.
            return changed ? { parties } : UNCHANGED;
        }, { tag: 'parties' }));
    } catch (err) {
        logger.warn('party counters: could not be written; the last minute of key use is lost', { owner: ownerGhii, error: String(err) });
    }
}

/** Write the owner's pending read entries and counters now. An owner read calls this first. */
export async function flushOwner(ownerGhii: string): Promise<void> {
    await flushReads(ownerGhii);
    await flushTouches(ownerGhii);
}

/** Write every owner's pending entries now: the node-wide counts read this first. */
export async function flushAll(): Promise<void> {
    for (const owner of [...pending.keys()]) await flushOwner(owner);
}

/**
 * An account erasure (services/owner/erasure.ts), before its cascade: no read entry or counter of the
 * owner is kept from now on, a write in progress answers first so the cascade deletes what it stored,
 * and the owner's waiting entries and counters are dropped with their timers. The returned function
 * ends the hold, after the cascade.
 */
export async function holdPartyActivityForErasure(account: ErasedAccount): Promise<() => void> {
    const release = erasing.hold(account);
    await erasing.writesSettled();
    for (const [owner, p] of [...pending]) {
        if (!ErasureHolds.isOf(owner, account)) continue;
        if (p.readTimer) clearTimeout(p.readTimer);
        if (p.touchTimer) clearTimeout(p.touchTimer);
        pending.delete(owner);
    }
    return release;
}

const windows = new Map<string, { start: number; count: number }>();

/**
 * May the party make one more read this minute? A fixed one-minute window per party uid, counted in
 * this process. False past `perMinute`; the caller answers 429.
 */
export function takeReadSlot(uid: string, perMinute: number, now = Date.now()): boolean {
    const w = windows.get(uid);
    if (!w || now - w.start >= 60_000) {
        if (windows.size > 10_000) for (const [k, v] of windows) if (now - v.start >= 60_000) windows.delete(k);
        windows.set(uid, { start: now, count: 1 });
        return true;
    }
    w.count++;
    return w.count <= perMinute;
}
