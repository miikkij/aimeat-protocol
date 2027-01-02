/**
 * @file src/services/ephemeral-claims.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Short-lived values every process of a node sees: one-time values (an authorization
 *   code, a connection ticket, a sign-in ceremony, an upload address), values spent once (a signature,
 *   a request nonce), and window counters (a per-account limit, the sign-in tarpit, wrong admin
 *   passwords). One table in both storage providers (EphemeralClaimRepository) under three shapes.
 *
 *   WHY. Ten Maps held these, one per process, so a code minted on one process failed on a second
 *   one over the same database, a nonce spent on one could be spent again on the other, and a limit
 *   counted N times on N processes (codebase analysis 2026-11-03, high-availability report section
 *   2c and 2d). With one active process the answers are the ones the Maps gave: the same lifetimes,
 *   the same limits, the same refusals.
 *
 *   WHERE A VALUE LIVES. In the storage of the node the code runs as (auth/node-auth.ts
 *   sessionStorage, registered at boot). Where none is registered (a unit test, a CLI command that
 *   opens no node) it lives in this process's memory, which is also what each `here` form uses: the
 *   synchronous functions some callers and their tests keep (a socket ticket minted for a test, a
 *   signed message checked in one call) answer from this process's memory only.
 *
 *   NO PLAIN VALUE AT REST. The row's id is a SHA-256 of the kind and the value, and its payload is
 *   sealed with AES-256-GCM under a key derived (HKDF-SHA256) from the value itself. A connection
 *   ticket carries the bearer it was minted with, and an upload address the signed upload token: a
 *   copy of the table, a backup or a log of its statements names neither, and opens nothing without
 *   the value, which only its holder has.
 *
 *   THE CLOCK. Every time is epoch milliseconds from this process (`now`, defaulting to Date.now()),
 *   compared in the statement, so a rule reads the same here and in the database.
 *
 *   EXPIRED ROWS are deleted by a sweep that runs at most once a minute per storage, started by a
 *   write. A row that has expired and is not swept yet answers as expired; nothing reads it as valid.
 * @structure ClaimEntry · ClaimCodec · oneTimeStore(kind, codec) · spendOnce / spendOnceHere / unspend ·
 *   windowCounter(kind) · takeLock(kind, key, { standMs, waitMs, renew })
 * @usage
 *   const codes = oneTimeStore<AuthCode>('mcp-oauth-code');
 *   await codes.put(code, record, Date.now() + 600_000);
 *   const entry = await codes.take(code);              // null, or { data, expiresAt } (expired or not)
 *   if (!await spendOnce('signature', sig, Date.now() + 300_000)) refuse();
 *   const c = await windowCounter('mail-send').bump(account, { windowMs: 60_000 });
 * @version-history
 *   v1.3.0 — 2027-01-02 — takeLock { renew }: a lock that stands as long as its holder works, for a section whose length
 *     is not known (a forwarded call, services/federation/member-act/pacing.ts; Core 2027-01 FED-52).
 *   2026-12-22 — unspend(kind, value): a place held for a check and a write is given back after them
 *     (security review portion 37, services/invitation/invitations-agent-door.ts).
 *   v1.2.2 — 2026-12-23 — A lock released after its time leaves the next holder's alone (portion 48).
 *   v1.2.1 — 2026-12-23 — takeLock looks before it counts, so the lock of a process that stopped ends after
 *     `standMs` while others wait for it; each try moved its end (security review portion 48).
 *   v1.2.0 — 2026-12-22 — takeLock: the roster's seat lock (services/app/member-approve.ts) moved here, since
 *     the daily morsel ceiling takes one too (security review portion 34, F-1cfb949def).
 *   v1.1.1 — 2026-11-08 — spendOnce spends in this process's memory when the registered storage has no
 *     spend (a partial storage registered for the session checks alone), as with no storage at all
 *     (secaudit2026nov08 round 14, after the operator confirm token began to spend through spendOnce).
 *   v1.1.0 — 2026-11-08 — windowCounter(kind).release(key): take back a count reserved before a check
 *     (secaudit2026nov08 round 14, services/admin-password.ts).
 *   v1.0.1 — 2026-11-04 — The payload's AES-GCM goes through utils/aes-gcm.ts, the node's one
 *     implementation; the stored form is unchanged (codebase analysis 2026-11-03, item B9).
 *   v1.0.0 — 2026-11-04 — Initial (codebase analysis 2026-11-03, high-availability stage 2, items 2.3 and 2.4).
 */
import { createHash, hkdfSync } from 'node:crypto';
import { gcmOpen, gcmSeal } from '../utils/aes-gcm.js';
import type { Storage } from '../storage/interface.js';
import type { EphemeralCount } from '../storage/repositories/ephemeral-claim.repository.js';
import { sessionStorage } from '../auth/node-auth.js';
import { logger } from '../utils/logger.js';

/** A stored value and when it stops being valid. `expiresAt` is returned so the caller decides. */
export interface ClaimEntry<T> { data: T; expiresAt: number }

/** How a value that is not plain JSON (a Set, a Date) is written and read back. */
export interface ClaimCodec<T> {
  encode(data: T): unknown;
  decode(raw: unknown): T;
}

// ── This process's memory: the store when no storage is registered, and every `here` form ──────────

interface LocalRow { data: unknown; count: number; expiresAt: number }

// process-local: the fallback when no storage is registered (unit tests, CLI) and the `here` forms; a
// node's processes share the EphemeralClaim table instead.
const local = new Map<string, Map<string, LocalRow>>();

/** How many rows one kind may hold before a write first clears the expired ones. */
const LOCAL_SWEEP_AT = 10_000;

function localKind(kind: string): Map<string, LocalRow> {
  let rows = local.get(kind);
  if (!rows) { rows = new Map(); local.set(kind, rows); }
  return rows;
}

function localWrite(kind: string, id: string, row: LocalRow, now: number): void {
  const rows = localKind(kind);
  if (rows.size >= LOCAL_SWEEP_AT) for (const [k, r] of rows) if (r.expiresAt < now) rows.delete(k);
  rows.set(id, row);
}

// ── The node's storage ───────────────────────────────────────────────────────────────────────────

/** The storage of the node the code runs as, or null when none is registered. */
function claimStorage(): Storage | null {
  return sessionStorage();
}

/** When each storage was last swept, so a sweep runs at most once a minute per storage. */
const lastSweep = new WeakMap<Storage, number>();
const SWEEP_EVERY_MS = 60_000;

function sweepSoon(storage: Storage, now: number): void {
  const last = lastSweep.get(storage) ?? 0;
  if (now - last < SWEEP_EVERY_MS) return;
  lastSweep.set(storage, now);
  storage.sweepEphemeralClaims(Date.now()).catch((err: unknown) => {
    logger.warn('[ephemeral-claims] the sweep of expired values failed; it runs again on a later write', { error: String(err) });
  });
}

/** The row id: a hash of the kind and the value, so the table never holds the value itself. */
function rowId(kind: string, value: string): string {
  return createHash('sha256').update(`${kind}\u0000${value}`).digest('hex');
}

/** The payload key: derived from the value, so only a holder of the value can open the payload. */
function payloadKey(kind: string, value: string): Buffer {
  return Buffer.from(hkdfSync('sha256', value, 'aimeat-ephemeral-claim', kind, 32));
}

function seal(kind: string, value: string, data: unknown): string {
  const { iv, tag, ct } = gcmSeal(payloadKey(kind, value), JSON.stringify(data ?? null));
  return Buffer.concat([iv, tag, ct]).toString('base64');
}

function open(kind: string, value: string, sealed: string): unknown {
  const buf = Buffer.from(sealed, 'base64');
  return JSON.parse(gcmOpen(payloadKey(kind, value), { iv: buf.subarray(0, 12), tag: buf.subarray(12, 28), ct: buf.subarray(28) }).toString('utf8'));
}

// ── One-time values ──────────────────────────────────────────────────────────────────────────────

export interface OneTimeStore<T> {
  /** Store `data` under `id` until `expiresAt`, replacing what was there. */
  put(id: string, data: T, expiresAt: number): Promise<void>;
  /** The value under `id`, expired or not, or null. It stays. */
  get(id: string): Promise<ClaimEntry<T> | null>;
  /** Delete the value under `id` and answer it, expired or not, or null. One caller receives it. */
  take(id: string): Promise<ClaimEntry<T> | null>;
  /** Delete the value under `id`. */
  remove(id: string): Promise<void>;
  /** How many values of this kind are valid at `now`. */
  count(now?: number): Promise<number>;
  /** The same store in this process's memory only, for a caller that cannot wait. */
  here: {
    put(id: string, data: T, expiresAt: number): void;
    take(id: string): ClaimEntry<T> | null;
    /** Forget every value of this kind this process holds in memory (a test's clean start). */
    clear(): void;
  };
}

/**
 * The one-time values of one kind. `kind` names the store in the table and is never reused for
 * another meaning. A value that is not plain JSON passes a `codec`.
 */
export function oneTimeStore<T>(kind: string, codec?: ClaimCodec<T>): OneTimeStore<T> {
  const encode = (d: T): unknown => (codec ? codec.encode(d) : d);
  const decode = (raw: unknown): T => (codec ? codec.decode(raw) : raw as T);
  const here = {
    put(id: string, data: T, expiresAt: number): void {
      localWrite(kind, id, { data, count: 0, expiresAt }, Date.now());
    },
    take(id: string): ClaimEntry<T> | null {
      const rows = local.get(kind);
      const row = rows?.get(id);
      if (!row) return null;
      rows!.delete(id);
      return { data: row.data as T, expiresAt: row.expiresAt };
    },
    clear(): void {
      local.delete(kind);
    },
  };
  return {
    async put(id, data, expiresAt) {
      const storage = claimStorage();
      if (!storage) { here.put(id, data, expiresAt); return; }
      await storage.putEphemeralClaim(kind, rowId(kind, id), seal(kind, id, encode(data)), expiresAt);
      sweepSoon(storage, Date.now());
    },
    async get(id) {
      const storage = claimStorage();
      if (!storage) {
        const row = local.get(kind)?.get(id);
        return row ? { data: row.data as T, expiresAt: row.expiresAt } : null;
      }
      const row = await storage.getEphemeralClaim(kind, rowId(kind, id));
      return row ? { data: decode(open(kind, id, row.payload)), expiresAt: row.expiresAt } : null;
    },
    async take(id) {
      const storage = claimStorage();
      if (!storage) return here.take(id);
      const row = await storage.takeEphemeralClaim(kind, rowId(kind, id));
      return row ? { data: decode(open(kind, id, row.payload)), expiresAt: row.expiresAt } : null;
    },
    async remove(id) {
      const storage = claimStorage();
      if (!storage) { local.get(kind)?.delete(id); return; }
      await storage.deleteEphemeralClaim(kind, rowId(kind, id));
    },
    async count(now = Date.now()) {
      const storage = claimStorage();
      if (!storage) {
        let n = 0;
        for (const row of local.get(kind)?.values() ?? []) if (row.expiresAt > now) n++;
        return n;
      }
      return storage.countEphemeralClaims(kind, now);
    },
    here,
  };
}

// ── Values spent once ────────────────────────────────────────────────────────────────────────────

/**
 * Spend `value` of `kind` until `expiresAt`, in this process's memory only. True the first time, and
 * again once an earlier spend's time has passed (expiresAt <= now); false while it holds.
 */
export function spendOnceHere(kind: string, value: string, expiresAt: number, now = Date.now()): boolean {
  const held = local.get(kind)?.get(value);
  if (held && held.expiresAt > now) return false;
  localWrite(kind, value, { data: null, count: 0, expiresAt }, now);
  return true;
}

/**
 * Spend `value` of `kind` until `expiresAt` across every process of the node. True the first time,
 * and again once an earlier spend's time has passed; false while it holds, whichever process spent it.
 */
export async function spendOnce(kind: string, value: string, expiresAt: number, now = Date.now()): Promise<boolean> {
  const storage = claimStorage();
  // A registered object without the spend (a partial storage registered for the session checks
  // alone) spends in this process's memory, as with no storage at all.
  if (!storage || typeof (storage as Partial<Storage>).spendEphemeralClaim !== 'function') return spendOnceHere(kind, value, expiresAt, now);
  const first = await storage.spendEphemeralClaim(kind, rowId(kind, value), expiresAt, now);
  sweepSoon(storage, now);
  return first;
}

/**
 * Give back a value spendOnce spent, before its time: for a spend that holds a place while a check
 * and a write run, and never for a nonce or a signature, whose spend is what refuses the second use.
 */
export async function unspend(kind: string, value: string): Promise<void> {
  const storage = claimStorage();
  if (!storage || typeof (storage as Partial<Storage>).spendEphemeralClaim !== 'function') { local.get(kind)?.delete(value); return; }
  await storage.deleteEphemeralClaim(kind, rowId(kind, value));
}

// ── Window counters ──────────────────────────────────────────────────────────────────────────────

/**
 * How one count is made. `staleBefore` (default `now`): a window that ended before it starts again
 * at 1. `sliding`: every count moves the window's end to now + windowMs.
 */
export interface BumpOptions { windowMs: number; now?: number; staleBefore?: number; sliding?: boolean }

export interface WindowCounter {
  /** Count one against `key` and answer the counter after it. */
  bump(key: string, opts: BumpOptions): Promise<EphemeralCount>;
  /** Take back one count under `key` while its window has not ended (a count reserved before a check). */
  release(key: string, now?: number): Promise<void>;
  /** The counter under `key`, its window ended or not, or null. */
  read(key: string): Promise<EphemeralCount | null>;
  /** Forget the counter under `key`. */
  clear(key: string): Promise<void>;
  /** The same counter in this process's memory only, for a caller that cannot wait. */
  here: {
    bump(key: string, opts: BumpOptions): EphemeralCount;
    release(key: string, now?: number): void;
    read(key: string): EphemeralCount | null;
    clear(key: string): void;
    /** Forget every counter of this kind this process holds in memory (a test's clean start). */
    clearAll(): void;
  };
}

/**
 * Move the end of a lock this process holds, every third of `standMs`, until it is released. A renewal is
 * one more count that is given back at once. One that comes after the lock's end, because this process or
 * its database stood still, stops: the lock may be another holder's by then.
 */
function renewedLock(counter: WindowCounter, key: string, standMs: number, firstEnd: number): { release: () => Promise<void> } {
  let end = firstEnd;
  let over = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  const renew = async (): Promise<void> => {
    try {
      if (Date.now() >= end) { over = true; }
      else {
        const c = await counter.bump(key, { windowMs: standMs, sliding: true });
        if (Date.now() >= end) over = true; else end = c.expiresAt;
        // A count of 1 is this holder's own, made again after an end at this very moment.
        if (over || c.count > 1) await counter.release(key);
      }
      if (over) logger.warn('[ephemeral-claims] a lock ended before its holder was done: this process or its database stood still', { standMs });
    } catch (err) {
      logger.warn('[ephemeral-claims] a lock could not be renewed; it is tried again before the lock ends', { error: String(err) });
    }
    if (!over) next();
  };
  const next = (): void => {
    timer = setTimeout(() => { running = renew(); }, Math.floor(standMs / 3));
    timer.unref();
  };
  next();
  return {
    release: async () => {
      const ended = over;
      over = true;   // No renewal starts after this, also not from the one that runs now.
      clearTimeout(timer);
      await running;
      if (!ended && Date.now() < end) await counter.release(key);
    },
  };
}

/**
 * Hold `key` alone among every process of the node: the bump that answers 1 holds the lock, any other
 * gives its count back and waits. False when it stayed taken for `waitMs`. `standMs` is how long a lock
 * stands when its holder never gives it back (a process that stopped); a `waitMs` past it lets the next
 * one in. With `renew` the lock stands as long as its holder's process works, however long that takes, and
 * `standMs` after the process stopped. Give it back with `release`, in a `finally`.
 */
export async function takeLock(kind: string, key: string, opts: { standMs: number; waitMs: number; renew?: boolean }): Promise<{ release: () => Promise<void> } | false> {
  const counter = windowCounter(kind);
  const until = Date.now() + opts.waitMs;
  for (;;) {
    // Look before the bump: a bump moves the end of the window, so callers that waited with one kept the
    // lock of a process that stopped alive for as long as they came (portion 48).
    const seen = await counter.read(key);
    if (!seen || seen.count <= 0 || seen.expiresAt < Date.now()) {
      // Sliding: the lock stands `standMs` from the bump that takes it. Counted from the window's first
      // bump, a lock taken late in a window ended with it and a second caller held it too (portion 24).
      const c = await counter.bump(key, { windowMs: opts.standMs, sliding: true });
      // A holder slower than `standMs` releases nothing: its hold is over, and the lock may be another's by then.
      if (c.count === 1 && opts.renew) return renewedLock(counter, key, opts.standMs, c.expiresAt);
      if (c.count === 1) return { release: async () => { if (Date.now() < c.expiresAt) await counter.release(key); } };
      await counter.release(key);
    }
    if (Date.now() >= until) return false;
    await new Promise(resolve => setTimeout(resolve, 10 + Math.floor(Math.random() * 30)));
  }
}

/** The window counters of one kind (a limit, a tarpit). */
export function windowCounter(kind: string): WindowCounter {
  const here = {
    bump(key: string, opts: BumpOptions): EphemeralCount {
      const now = opts.now ?? Date.now();
      const staleBefore = opts.staleBefore ?? now;
      const row = local.get(kind)?.get(key);
      const fresh = !row || row.expiresAt < staleBefore;
      const next: LocalRow = {
        data: null,
        count: fresh ? 1 : row!.count + 1,
        expiresAt: fresh || opts.sliding ? now + opts.windowMs : row!.expiresAt,
      };
      localWrite(kind, key, next, now);
      return { count: next.count, expiresAt: next.expiresAt };
    },
    release(key: string, now = Date.now()): void {
      const row = local.get(kind)?.get(key);
      if (row && row.count > 0 && row.expiresAt > now) row.count -= 1;
    },
    read(key: string): EphemeralCount | null {
      const row = local.get(kind)?.get(key);
      return row ? { count: row.count, expiresAt: row.expiresAt } : null;
    },
    clear(key: string): void {
      local.get(kind)?.delete(key);
    },
    clearAll(): void {
      local.delete(kind);
    },
  };
  return {
    async bump(key, opts) {
      const storage = claimStorage();
      if (!storage) return here.bump(key, opts);
      const now = opts.now ?? Date.now();
      const counted = await storage.bumpEphemeralCounter(kind, rowId(kind, key), {
        now, windowMs: opts.windowMs, staleBefore: opts.staleBefore ?? now, sliding: opts.sliding ?? false,
      });
      sweepSoon(storage, now);
      return counted;
    },
    async release(key, now = Date.now()) {
      const storage = claimStorage();
      if (!storage) { here.release(key, now); return; }
      await storage.releaseEphemeralCounter(kind, rowId(kind, key), now);
    },
    async read(key) {
      const storage = claimStorage();
      if (!storage) return here.read(key);
      return storage.readEphemeralCounter(kind, rowId(kind, key));
    },
    async clear(key) {
      const storage = claimStorage();
      if (!storage) { here.clear(key); return; }
      await storage.deleteEphemeralClaim(kind, rowId(kind, key));
    },
    here,
  };
}
