/**
 * @file src/services/service-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The per-owner service namespace: records one service of this node keeps for an
 *   account, stored under `svc:<owner>@<node>` instead of the owner's own identity, and the typed
 *   helper `serviceRecords<T>(storage, prefix)` that is the one code path reading and writing them.
 *
 *   WHY. A record a service ACTS on (a payment hold, a verified name, a goal) has lived in the
 *   owner's own namespace, where an app grant and an agent writing as the owner also write. Each such
 *   prefix had to be added to SERVICE_OWNED_KEY_PREFIXES in utils/reserved-keys.ts, and every memory
 *   route had to refuse it; a prefix that was forgotten was a hole until an audit found it
 *   (codebase analysis 2026-11-03, security-architecture.md finding 2). A record in this namespace
 *   needs no list entry: no principal resolves to `svc:...` (an owner name and an agent name are
 *   lowercase letters, digits and hyphens, utils/gaii.ts), so no memory route writes there, the
 *   owner-scope reads (services/owner-scope/memory.ts: the GHII, the agents, the ecosystem apps) never
 *   include it, and the routes that take a namespace from the caller refuse it
 *   (utils/own-door-keys.ts ownDoorRefusal, services/memory-bin/bin.ts).
 *
 *   OWNERSHIP. The records are the account's. The account holder's data export
 *   (GET /v1/owners/:name/export) carries them beside the records of their own identity, and the
 *   account erasure removes them (services/owner/erasure.ts). A service record is always written
 *   `private`, so no public listing or public read reaches it.
 *
 *   MOVING A PREFIX HERE. A prefix whose records already exist in the owners' namespaces moves with
 *   moveServicePrefixOnce, a once-only boot step (AIMEAT-PURPOSE rule 6; services/once-only-step.ts,
 *   so two processes that start together run it once). The step copies each row, reads the copy
 *   back, and removes the old row only when the copy holds the same value; a row it cannot verify
 *   stays where it was. Until the step has finished, a helper made with `legacyOwnerNamespace`
 *   resolves a key the namespace does not hold yet from the owner's own namespace. A step whose
 *   process stopped in the middle leaves its claim standing for 15 minutes, and the account can write
 *   the old address all that time, so a row written after the node first tried the step counts as
 *   nothing, or as what the prefix's `fromOwnNamespace` makes of it, on a read and in the move alike.
 *   Before a prefix
 *   moves, every way the owner sees its records today (GET /v1/memory, GET /v1/memory/:key, the
 *   exports, the quota) has to keep its answer: a record the owner reads through a memory route
 *   today cannot move here without changing that answer, because no memory route reads this
 *   namespace.
 * @structure ServiceRecords<T> · FromOwnNamespace · serviceRecords<T>(storage, prefix, opts?) · serviceMoveStepKey(prefix) ·
 *   moveServicePrefixOnce(storage, config, prefix); the namespace names are re-exported from
 *   utils/service-namespace.ts
 * @usage
 *   const holds = serviceRecords<Hold>(storage, 'example-holds.', { parse: parseHold });
 *   await holds.put(ownerGhii, id, hold); const hold = await holds.get(ownerGhii, id);
 * @version-history
 *   v1.4.1 -- 2026-12-29 -- A prefix without the option works for the accounts of a node whose id is one
 *     word (utils/service-namespace.ts; security review portion 90).
 *   v1.4.0 -- 2026-12-22 -- A row of the owner's own namespace written after the move was first tried is
 *     not read or moved as it stands (`fromOwnNamespace`): a move whose process stopped left the old
 *     address open to the account. `ownNamespaceWithoutServiceOne`, for a node whose id is one word: only
 *     an account of that node keeps its records in its own namespace, never a visitor from such a node
 *     (recordNamespaceOf; security review portion 31).
 *   v1.3.0 -- 2026-12-22 -- moveServicePrefixOnce takes `visitors`, for the AI allowance, which this node
 *     also keeps for the accounts of other nodes (F-26de5f11ee).
 *   v1.3.0 -- 2026-12-25 -- `update` takes `existingOnly`: a record that is gone is not made again.
 *   v1.2.1 -- 2026-12-23 -- `put` and `update` wait a random moment after a lost attempt and try 20 times,
 *     not 5 in a row: ten simultaneous writes of one record are all kept on PostgreSQL.
 *   v1.2.0 -- 2026-12-12 -- `put` and `update` take `ttlHours`, so a record kept for a while (an AI function's cache) ends with the TTL sweep.
 *   v1.1.0 -- 2026-12-12 -- `create` (only when no record exists) and `update` (a change computed from
 *     the live value, run again after a concurrent write), for the AI function record, where a
 *     create and a version publish computed from a stale read lost a writer's work (AI functions phase 1).
 *   v1.0.0 -- 2026-11-04 -- Initial (codebase analysis 2026-11-03, item B6).
 */
import type { Storage, MemoryRecord } from '../storage/interface.js';
import type { AimeatConfig } from '../config.js';
import { isValidGHII, validateNodeId } from '../utils/gaii.js';
import { stableStringify } from '../utils/stable-json.js';
import { logger } from '../utils/logger.js';
import { claimOnceOnlyStep, firstTriedAt } from './once-only-step.js';
import { serviceNamespaceOf, isServiceNamespace, SERVICE_NAMESPACE_PREFIX } from '../utils/service-namespace.js';

export { SERVICE_NAMESPACE_PREFIX, serviceNamespaceOf, isServiceNamespace, ownerOfServiceNamespace } from '../utils/service-namespace.js';

/** How many times a write reads and writes again when another writer changed the record in between. */
const PUT_ATTEMPTS = 20;

/**
 * The wait after a lost attempt: random, and longer at each one, so writers that started together stop
 * losing to each other. Five attempts without a wait lost four of ten simultaneous writes of one record
 * on PostgreSQL, where a read and its write are two round trips; SQLite in one process never showed it.
 */
const afterLostAttempt = (attempt: number) =>
  new Promise<void>(resolve => { setTimeout(resolve, Math.floor(Math.random() * Math.min(120, 4 * (attempt + 1) ** 2))); });

/** The node part of an account identity. */
function nodeOf(ownerGhii: string): string {
  return ownerGhii.slice(ownerGhii.lastIndexOf('@') + 1);
}

/** The once-only step record that says `prefix` has moved into the service namespaces. */
export function serviceMoveStepKey(prefix: string): string {
  return `migrations.service-records.${prefix}`;
}

/** True when the move step of `prefix` has finished on node `nodeId`. A running claim is not finished. */
async function prefixMoved(storage: Storage, nodeId: string, prefix: string): Promise<boolean> {
  const v = (await storage.getMemory(`system@${nodeId}`, serviceMoveStepKey(prefix)))?.value as { state?: unknown } | undefined;
  return !!v && v.state !== 'running';
}

/** One service's records of one kind. `key` is the part after the prefix. */
export interface ServiceRecords<T> {
  /** The value, or null when there is none (or `parse` refuses it). */
  get(ownerGhii: string, key: string): Promise<T | null>;
  /**
   * Write the value, on the version read, so a concurrent writer is never overwritten unseen.
   * `ttlHours`: the record ends that many hours after this write (the node's TTL sweep removes it).
   */
  put(ownerGhii: string, key: string, value: T, opts?: { ttlHours?: number | null }): Promise<void>;
  /** Write the value only when there is no record yet. False when one exists, whoever wrote it. */
  create(ownerGhii: string, key: string, value: T): Promise<boolean>;
  /**
   * Change the record from the value it holds when it is written: `change` gets the live value (null
   * when there is none) and answers the new one, and runs again on the newer value when a concurrent
   * writer got there first. A throw from `change` writes nothing and passes through.
   */
  update(ownerGhii: string, key: string, change: (live: T | null) => T, opts?: { ttlHours?: number | null; existingOnly?: boolean }): Promise<T>;
  /** Every record of this kind the account holds, in key order. */
  list(ownerGhii: string): Promise<Array<{ key: string; value: T }>>;
  /** Remove one record. True when there was one. */
  delete(ownerGhii: string, key: string): Promise<boolean>;
}

/** What is known of a row found in an account's own namespace while its prefix moves. */
export interface OwnNamespaceRow {
  /** Written after this node first tried the move, so by the account itself: no version that has the
   *  move writes there. */
  late: boolean;
  updatedAt: string;
}

/** What such a row counts as: the value to read and to move, or null for nothing. Pure, so a move that
 *  is run again after a stop finds the copy it made. */
export type FromOwnNamespace = (value: unknown, row: OwnNamespaceRow) => unknown;

export interface ServiceRecordsOptions<T> {
  /** Turns a stored value into a T, or null for a value that is not one. Default: the value as it is. */
  parse?: (value: unknown) => T | null;
  /**
   * The prefix has records in the owners' own namespaces that moveServicePrefixOnce has not moved
   * yet: until its step has finished, a key the service namespace does not hold is read from the
   * owner's own namespace.
   */
  legacyOwnerNamespace?: boolean;
  /** What a row of the owner's own namespace counts as. Default: a late one nothing, any other its value.
   *  The same function goes to moveServicePrefixOnce. */
  fromOwnNamespace?: FromOwnNamespace;
  /**
   * The id of THIS node (null: not known), for a prefix that was in the accounts' own namespaces
   * before it moved here and that also exists for accounts whose node id is one word (`localhost`).
   * With it recordNamespaceOf says where the records are. Without it such an account has its records in
   * its service namespace on its own node (hasServiceNamespace), and on every other node, where it is a
   * visitor, every method throws for it.
   */
  ownNamespaceWithoutServiceOne?: string | null;
}

/**
 * Where the records of `ghii` are on the node `thisNodeId`, for a prefix that takes every account:
 *   - its service namespace, when its identity is a valid GHII;
 *   - its own namespace, when it is an account of THIS node and this node's id is not a valid node id
 *     (utils/gaii.ts validateNodeId; `localhost`). Its records have been there from the start;
 *   - `svc:` and its identity, when it is a visitor whose home node has such an id. No principal writes
 *     there. The account's own namespace would be the visitor's to write on this node.
 */
function recordNamespaceOf(ghii: string, thisNodeId: string | null): string {
  if (isValidGHII(ghii)) return serviceNamespaceOf(ghii);
  const accountHere = thisNodeId !== null && nodeOf(ghii) === thisNodeId;
  return accountHere && validateNodeId(thisNodeId) !== null ? ghii : `${SERVICE_NAMESPACE_PREFIX}${ghii}`;
}

/** A row the account wrote after the move was first tried counts as nothing. */
const ignoreLate: FromOwnNamespace = (value, row) => (row.late ? null : value);

/** `rec` as OwnNamespaceRow, where the move was first tried at `since` (null: not tried yet). */
function ownRowOf(rec: Pick<MemoryRecord, 'updatedAt'>, since: string | null): OwnNamespaceRow {
  return { late: since !== null && Date.parse(rec.updatedAt) > Date.parse(since), updatedAt: rec.updatedAt };
}

/**
 * The records of `prefix` (ending in a dot, e.g. `example-holds.`) in each account's service
 * namespace. The one code path to them: check:trusted-keys counts the reads of a service-owned key
 * that do not come through here.
 */
export function serviceRecords<T>(storage: Storage, prefix: string, opts: ServiceRecordsOptions<T> = {}): ServiceRecords<T> {
  if (typeof prefix !== 'string' || !/^[a-z0-9][a-z0-9.-]*\.$/.test(prefix)) {
    throw new Error(`A service record prefix is lowercase letters, digits, dots and hyphens and ends in a dot, not "${prefix}"`);
  }
  const parse = opts.parse ?? ((v: unknown) => v as T);
  const fullKey = (key: string): string => {
    if (typeof key !== 'string' || !key) throw new Error('A service record key is a non-empty string');
    return `${prefix}${key}`;
  };
  const thisNodeId = opts.ownNamespaceWithoutServiceOne;
  const namespaceOf = (ownerGhii: string): string =>
    (thisNodeId === undefined ? serviceNamespaceOf(ownerGhii) : recordNamespaceOf(ownerGhii, thisNodeId));
  const inOwn = (ownerGhii: string): boolean => namespaceOf(ownerGhii) === ownerGhii;
  const fromOwn = opts.fromOwnNamespace ?? ignoreLate;
  /** The reader of the rows in the owner's own namespace, or null once the move has finished. */
  const legacyReader = async (ownerGhii: string): Promise<((rec: MemoryRecord) => unknown) | null> => {
    if (!opts.legacyOwnerNamespace || inOwn(ownerGhii)) return null;
    // First: finishing removes this record after it writes the step's own, so read the other way round
    // a step that finishes in between would look like one that was never tried.
    const since = await firstTriedAt(storage, `system@${nodeOf(ownerGhii)}`, serviceMoveStepKey(prefix));
    if (await prefixMoved(storage, nodeOf(ownerGhii), prefix)) return null;
    return rec => fromOwn(rec.value, ownRowOf(rec, since));
  };

  return {
    async get(ownerGhii, key) {
      const k = fullKey(key);
      const own = await storage.getMemory(namespaceOf(ownerGhii), k);
      if (own) return parse(own.value);
      const legacy = await legacyReader(ownerGhii);
      const old = legacy && await storage.getMemory(ownerGhii, k);
      const value = old ? legacy(old) : null;
      return value === null ? null : parse(value);
    },

    async put(ownerGhii, key, value, opts) {
      const ns = namespaceOf(ownerGhii);
      const k = fullKey(key);
      for (let attempt = 0; attempt < PUT_ATTEMPTS; attempt++) {
        const at = new Date().toISOString();
        const existing = await storage.getMemory(ns, k);
        const record: MemoryRecord = {
          key: k, ownerGaii: ns, value: value as MemoryRecord['value'], visibility: 'private', tags: [], ttlHours: opts?.ttlHours ?? null,
          version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? at, updatedAt: at,
        };
        const written = existing
          ? await storage.setMemoryIfVersion(record, existing.version)
          : await storage.createMemoryIfAbsent(record);
        if (written) return;
        await afterLostAttempt(attempt);
      }
      throw new Error(`Service record ${k} kept changing while it was written; nothing was written`);
    },

    async create(ownerGhii, key, value) {
      const ns = namespaceOf(ownerGhii);
      const k = fullKey(key);
      const at = new Date().toISOString();
      return !!(await storage.createMemoryIfAbsent({
        key: k, ownerGaii: ns, value: value as MemoryRecord['value'], visibility: 'private', tags: [], ttlHours: null,
        version: 1, createdAt: at, updatedAt: at,
      }));
    },

    async update(ownerGhii, key, change, opts) {
      const ns = namespaceOf(ownerGhii);
      const k = fullKey(key);
      for (let attempt = 0; attempt < PUT_ATTEMPTS; attempt++) {
        const at = new Date().toISOString();
        const existing = await storage.getMemory(ns, k);
        const next = change(existing ? parse(existing.value) : null);
        // The account was erased, or the record removed, after the caller read it: nothing comes back.
        if (!existing && opts?.existingOnly) return next;
        const record: MemoryRecord = {
          key: k, ownerGaii: ns, value: next as MemoryRecord['value'], visibility: 'private', tags: [], ttlHours: opts?.ttlHours ?? null,
          version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? at, updatedAt: at,
        };
        const written = existing
          ? await storage.setMemoryIfVersion(record, existing.version)
          : await storage.createMemoryIfAbsent(record);
        if (written) return next;
        await afterLostAttempt(attempt);
      }
      throw new Error(`Service record ${k} kept changing while it was written; nothing was written`);
    },

    async list(ownerGhii) {
      const rows = await storage.listMemory(namespaceOf(ownerGhii), { prefix });
      const byKey = new Map<string, unknown>();
      const legacy = await legacyReader(ownerGhii);
      if (legacy) for (const r of await storage.listMemory(ownerGhii, { prefix })) byKey.set(r.key, legacy(r));
      // The service namespace wins over a copy the move step has not removed yet.
      for (const r of rows) byKey.set(r.key, r.value);
      const out: Array<{ key: string; value: T }> = [];
      for (const k of [...byKey.keys()].sort()) {
        const raw = byKey.get(k);
        const value = raw === null ? null : parse(raw);
        if (value !== null) out.push({ key: k.slice(prefix.length), value });
      }
      return out;
    },

    async delete(ownerGhii, key) {
      const k = fullKey(key);
      const ns = namespaceOf(ownerGhii);
      const removed = await storage.deleteMemory(ns, k, ns);
      // A copy in the owner's namespace the move step has not removed yet would answer get() again.
      if (await legacyReader(ownerGhii) && await storage.getMemory(ownerGhii, k)) {
        return (await storage.deleteMemory(ownerGhii, k, ns)) || removed;
      }
      return removed;
    },
  };
}

/**
 * Move every record of `prefix` held in an account's own namespace on this node into that account's
 * service namespace, once per node. Only adds: a row is copied with createMemoryIfAbsent, so a record
 * the service already wrote there is never overwritten; the old row is removed only after the copy
 * is read back with the same value. A row whose copy differs, or whose namespace is not an account
 * of this node, stays where it was and is counted as kept. Running it again does nothing: the step's
 * record says it ran.
 * `visitors`: this node also keeps such a record for the accounts of other nodes that use it, so
 * their rows move too, to where recordNamespaceOf says; a row of an agent stays.
 * `fromOwnNamespace`: what a row counts as, the same function the prefix's records are read with. Its
 * answer is what is copied; a row it answers null for stays where it was, and counts as kept.
 */
export async function moveServicePrefixOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, prefix: string,
  opts: { visitors?: boolean; fromOwnNamespace?: FromOwnNamespace } = {},
): Promise<{ ran: boolean; moved: number; kept: number }> {
  serviceRecords(storage, prefix);   // the same prefix rule as the helper
  const system = `system@${config.nodeId}`;
  const claim = await claimOnceOnlyStep(storage, system, serviceMoveStepKey(prefix));
  if (!claim) return { ran: false, moved: 0, kept: 0 };
  try {
    const at = new Date().toISOString();
    let moved = 0;
    let kept = 0;
    // The service namespaces themselves are left out: what is there already is not moved again.
    for (const row of (await storage.listAllMemory({ prefix, archived: 'include', excludeOwnerPrefix: SERVICE_NAMESPACE_PREFIX })).items) {
      if (!row.key.startsWith(prefix) || isServiceNamespace(row.ownerGaii)) continue;
      const ns = opts.visitors
        ? (/^[^#:@]+@[^#:@]+$/.test(row.ownerGaii) ? recordNamespaceOf(row.ownerGaii, config.nodeId) : null)
        : (isValidGHII(row.ownerGaii) && nodeOf(row.ownerGaii) === config.nodeId ? serviceNamespaceOf(row.ownerGaii) : null);
      if (ns === null || ns === row.ownerGaii) { kept++; continue; }
      const own = ownRowOf(row, claim.ruleSince);
      const value = (opts.fromOwnNamespace ?? ignoreLate)(row.value, own) as MemoryRecord['value'];
      if (value === null) {
        logger.warn(`Service records ${prefix}: a record written after the move was first tried is not moved`, { account: row.ownerGaii, key: row.key, updatedAt: row.updatedAt });
        kept++;
        continue;
      }
      if (value !== row.value) logger.warn(`Service records ${prefix}: a record is moved with another value than the account's own namespace holds`, { account: row.ownerGaii, key: row.key, late: own.late });
      await storage.createMemoryIfAbsent({
        ...row, value, ownerGaii: ns, visibility: 'private', groupId: undefined, allowedOrigins: undefined,
        version: 1, updatedAt: at,
      });
      const copy = await storage.getMemory(ns, row.key);
      if (copy && stableStringify(copy.value) === stableStringify(value)) {
        await storage.deleteMemory(row.ownerGaii, row.key, system);
        moved++;
      } else {
        kept++;
      }
    }
    await claim.finish({ at, prefix, moved, kept });
    if (moved || kept) logger.info(`Service records ${prefix}: ${moved} moved to the service namespaces, ${kept} left where they were`);
    return { ran: true, moved, kept };
  } catch (err) {
    await claim.release();
    throw err;
  }
}
