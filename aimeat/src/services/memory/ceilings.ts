/**
 * @file src/services/memory/ceilings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three limits a memory write answers to, in one place.
 *
 *   A value may hold at most `memoryMaxValueSizeKb`. A principal may hold at most
 *   `memoryMaxKeysPerAgent` keys. And the bytes together must fit the principal's quota: a
 *   write that would grow them past it is refused (services/quota/quota.ts).
 *
 *   They were written out twice: once in services/memory/write.ts for a single record, and once in
 *   services/workspace/operations/write-guards.ts for a workspace batch. The workspace path deliberately does
 *   NOT go through writeMemoryRecord — it has its own owner-collapse rule, one owner per key — but
 *   that is a reason to share the CEILINGS, not a reason to copy them. Two copies of a limit agree
 *   until the day somebody raises one, and nobody notices a ceiling that stopped holding.
 *
 *   Written for a SET of records, because the batch case is the general one: a single write is a set
 *   of one, and the byte budget has to be measured over the whole set or a batch of fifty small
 *   records each passes on its own and the batch still lands over the line.
 *
 *   With quota.per_account the keys and the bytes are those of the whole account (services/quota-record/account-scope.ts).
 *   The limits of the archive are asked of each principal by itself, with the setting or without.
 * @structure
 *   - memoryCeilingRefusal() — value size, key count and byte budget for a planned set
 *   - newKeyRefusal() — the key limit alone, for a copy of a public record
 *   - flipWithinCeilings() — a restore or unarchive kept only when it leaves every principal it grew within the limits
 *   - archiveWithinCeiling() — an archive kept only when it leaves every principal it grew within the archive's limits (keys, bytes)
 *   - archivedKeyCount() — a principal's archived keys, counted from the rows on both providers
 * @usage
 *   const refusal = await memoryCeilingRefusal({ storage, config }, target, [{ key, value }]);
 *   if (refusal) return { ok: false, ...refusal };
 *   const kept = await flipWithinCeilings({ storage, config }, [owner], () => storage.restoreMemory(owner, key), words);
 * @version-history
 *   2026-12-27 — The key limit and the quota are the account's own when the operator gave it them (consumer accounts phase 6).
 *   2026-12-27 — quota.per_account: the keys, the bytes and the lock are the account's when it is counted
 *     together, and the refusals say so (consumer accounts phase 5).
 *   2026-12-26 — newKeyRefusal, and the key limit's words in one place (security review portion 72, C4).
 *   2026-12-26 — A set that writes a key of a kept skill version is measured with those versions counted
 *     (services/quota/quota.ts heldBytesFor; Jouni, 2026-12-26).
 *   2026-12-26 — An operator can limit the bytes of one principal's archive (memoryArchivedQuotaMb), asked
 *     where the archived keys are; archived bytes are outside the memory quota on both providers (Jouni, 2026-12-26).
 *   2026-12-22 — memoryCeilings answers `addedBytes`, and a restore holds the principal's write lock
 *     (services/quota/room.ts; security review portion 34).
 *   2026-12-22 — Past the byte quota a set that adds is refused; it was let through against morsels, and
 *     `measureOnly`, which left the charge out, is gone with it (Jouni, 2026-12-22).
 *   2026-12-01 — The key-limit refusal says that published workspace records hold keys too (PUBLISHED_RECORDS_COUNT).
 *   2026-11-28 — memoryCeilings takes `measureOnly`, which answers without charging overage, for a set
 *     measured before each record is written through writeMemoryRecord (secaudit2026nov26 F1).
 *   2026-11-08 — archiveWithinCeiling: archived memory keys get a ceiling of their own,
 *     memoryMaxArchivedKeysPerAgent, asked when an archive adds to a principal's archived keys; and
 *     flipWithinCeilings asks it too, for a restore from the bin of a record that was archived
 *     (secaudit2026nov08b round 15b, storage/memory-totals:postgres-archived-rows-count-no-bytes).
 *   2026-11-08 — flipWithinCeilings: a restore from the bin and an unarchive ask the key ceiling and
 *     the byte quota, and a refusal names the setting (secaudit2026nov08 round 14,
 *     services/memory-ceilings:count-returning-transitions-skip-ceiling).
 *   2026-11-04 — No countMemory and sumMemoryBytes for a storage without getMemoryTotals: it is
 *     required on Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-11-04 — The key count and the byte total come from one read of the kept totals
 *     (storage.getMemoryTotals), and a record the caller already read is passed in `known` instead
 *     of being read again; the answers are the same (codebase analysis 2026-11-03, item C3).
 *   v1.0.1 — 2026-10-25 — The node's own UCP records under a seller (NODE_BOOKKEEPING_PREFIXES) are
 *     left out of the owner's key count (secaudit2026oct22).
 *   v1.0.0 — 2026-08-11 — Extracted after the audit's own diff was checked for duplication: the same
 *     three ceilings existed in memory-write.ts and workspace-write-guards.ts.
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { checkMemoryQuota, heldBytesFor } from '../quota/quota.js';
import { archiveFullWords, quotaFullWords } from '../quota/full-words.js';
import { accountWords, binnedBytesOf, keysTogetherWords, memoryTotalsOf, quotaKeyOf } from '../quota-record/account-scope.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { lockMemoryRoom } from '../quota/room.js';
import { PUBLISHED_RECORDS_COUNT } from '../quota/alarm.js';
import { MEMORY_COUNT_EXCLUDED_PREFIXES } from '../../storage/memory-totals.js';

export interface CeilingRefusal {
    status: number;
    code: 'QUOTA_EXCEEDED';
    message: string;
    /** Which item of the planned set failed, for a batch that wants to say so. */
    index?: number;
}

/** What the caller intends to write. `value` is the stored value, before serialisation. */
export interface PlannedWrite { key: string; value: unknown }

/** What the check measured, for the caller's own alarm and reporting. */
export interface CeilingMeasurement {
    /** Keys held before this write, taken only when the set adds at least one new key. */
    keyCount?: number;
    /** Bytes held after this write would land. */
    usedBytes: number;
    /** What the set adds to what is held, for the write's own last question (services/quota/room.ts). */
    addedBytes: number;
}

export type CeilingResult =
    | { ok: true; measured: CeilingMeasurement }
    | { ok: false; refusal: CeilingRefusal };

/** The refusal of a new key past the key limit. */
function keyLimitRefusal(config: AimeatConfig, targetGaii: string): CeilingRefusal {
    // The remedy named here matters: "delete unused keys" sends someone who hit the wall
    // through one-key-per-small-fact off to delete data instead of fixing the shape that
    // will refill the space next week.
    return {
        status: 413, code: 'QUOTA_EXCEEDED',
        message: `Memory key limit reached (${config.memoryMaxKeysPerAgent}). One value may hold `
            + `${config.memoryMaxValueSizeKb} kB, so fold a set of small keys into one record holding `
            + `an array or an object keyed by id, rather than deleting data. ${PUBLISHED_RECORDS_COUNT}${keysTogetherWords(config, targetGaii)}`,
    };
}

/**
 * The key limit alone, for a writer of one new key that asks the byte quota itself and stores a value of
 * any size: a copy of a public record (routes/memory/copy.ts), whose source can be larger than one value.
 */
export async function newKeyRefusal(deps: { storage: Storage; config: AimeatConfig }, targetGaii: string): Promise<CeilingRefusal | null> {
    const { keys } = await memoryTotalsOf(deps, targetGaii);
    const limits = await limitsFor(deps, targetGaii);
    return keys + 1 > limits.memoryMaxKeysPerAgent ? keyLimitRefusal(limits, targetGaii) : null;
}

/**
 * Do these writes fit?
 *
 * Refuses on the first value over the per-value ceiling, then on the key count if the set adds new
 * keys, then on the byte budget for the whole set. A set that adds nothing passes the byte budget, also
 * when the principal is over it already. Measures only, and writes nothing.
 */
export async function memoryCeilings(
    deps: { storage: Storage; config: AimeatConfig },
    targetGaii: string,
    planned: PlannedWrite[],
    /** The records the caller already read by key (storage.getMemory, null for none), so they are not read twice. */
    known?: ReadonlyMap<string, MemoryRecord | null>,
): Promise<CeilingResult> {
    const { storage, config } = deps;
    const maxValueBytes = config.memoryMaxValueSizeKb * 1024;

    let additional = 0;
    let replacing = 0;
    let newKeys = 0;

    for (const [i, p] of planned.entries()) {
        const size = Buffer.byteLength(JSON.stringify(p.value), 'utf8');
        if (size > maxValueBytes) {
            return {
                ok: false,
                refusal: {
                    status: 413, code: 'QUOTA_EXCEEDED', index: i,
                    message: `Value size ${size} bytes exceeds limit of ${maxValueBytes} bytes`,
                },
            };
        }
        additional += size;
        const row = known?.has(p.key) ? known.get(p.key) ?? null : await storage.getMemory(targetGaii, p.key);
        if (row) replacing += Buffer.byteLength(JSON.stringify(row.value), 'utf8');
        else newKeys++;
    }

    // The key count and byte total the writer's quota counts, as the database keeps them
    // (storage/memory-totals.ts), one read of a few rows for each principal counted. Until
    // 2026-11-04 every write summed every row of the writer, and a write that added a key also
    // counted them (codebase analysis 2026-11-03, item C3).
    const totals = await memoryTotalsOf(deps, targetGaii);

    // An UPDATE never grows the key count, so the count is only taken when the set adds a key.
    let keyCount: number | undefined;
    if (newKeys > 0) {
        // The node's own expiring UCP records under a seller (idempotency claims, guest checkouts)
        // are written by the node for platforms with no account here, so they do not use up the
        // owner's own key limit (secaudit2026oct22): the kept totals leave them out
        // (MEMORY_COUNT_EXCLUDED_PREFIXES, storage/memory-totals.ts).
        keyCount = totals.keys;
        const limits = await limitsFor(deps, targetGaii);
        if (keyCount + newKeys > limits.memoryMaxKeysPerAgent) return { ok: false, refusal: keyLimitRefusal(limits, targetGaii) };
    }

    const held = await heldBytesFor(config, storage, targetGaii, planned.map(p => p.key), totals.bytes);
    const quota = await checkMemoryQuota(config, storage, targetGaii, additional, replacing, held);
    if (!quota.allowed) {
        return { ok: false, refusal: { status: 413, code: 'QUOTA_EXCEEDED', message: quota.reason ?? 'Storage quota exceeded' } };
    }

    return {
        ok: true,
        measured: {
            ...(keyCount !== undefined ? { keyCount: keyCount + newKeys } : {}),
            usedBytes: quota.currentBytes - replacing + additional,
            addedBytes: additional - replacing,
        },
    };
}

/** Thrown inside the transaction of flipWithinCeilings to roll the flip back. */
class CeilingRollback extends Error {
    constructor(readonly refusal: CeilingRefusal) { super(refusal.message); }
}

/**
 * Run a flip that returns stored rows to principals' totals (a restore from the bin, an unarchive) and
 * keep it only when no principal it grew ends past the key ceiling or the byte quota
 * (secaudit2026nov08 round 14, count-returning-transitions-skip-ceiling), or past the limits of the
 * archive (keys and bytes), which only a restore of an archived record from the bin can grow (round 15b).
 *
 * The flip runs in one transaction; the kept totals (storage/memory-totals.ts) are read before it and
 * after it in the same transaction, so what the flip returned is measured by the same triggers that
 * count it. An archived row counts no bytes there, so an unarchive adds its bytes to the quota. A
 * principal past a limit rolls the flip back. Only growth is refused: a principal the flip
 * did not grow is never refused for being over a limit already. `owners` may name more principals than
 * the flip touches. Principals of one account counted together are measured as that account, once.
 */
export async function flipWithinCeilings<T>(
    deps: { storage: Storage; config: AimeatConfig },
    owners: readonly string[],
    flip: () => Promise<T>,
    /** What the refusal says the flip was, and what happens to the rows: "Putting it back", "It stays in the bin." */
    words: { act: string; stays: string },
): Promise<{ ok: true; value: T } | { ok: false; refusal: CeilingRefusal }> {
    const { storage, config } = deps;
    const unique = [...new Set(owners)];
    // Whose quotas are asked: the principals, or the account of those counted together.
    const quotas = [...new Set(unique.map(o => quotaKeyOf(config, o)))];
    // A record archived and then deleted keeps its archived flag in the bin, so putting it back adds
    // to the archive; an unarchive only takes from it (secaudit2026nov08b round 15b).
    const archiveLimits = archiveLimitsOf(config);
    const limitsOf = new Map<string, AimeatConfig>();
    for (const o of quotas) limitsOf.set(o, await limitsFor(deps, o));
    const quotaBytesOf = (o: string): number => limitsOf.get(o)!.memoryQuotaMb * 1024 * 1024;
    try {
        const value = await storage.transaction(async () => {
            const before = new Map<string, { keys: number; bytes: number }>();
            const archivedBefore = new Map<string, ArchiveHeld>();
            /** What was in the bin of a principal whose kept total was past the quota; for another, a restore stays under it. */
            const binnedBefore = new Map<string, number>();
            // Two restores at one moment do not both take the last room (services/quota/room.ts). In one
            // order, so two flips of the same principals never wait for each other.
            for (const o of [...quotas].sort()) await lockMemoryRoom(deps, o);
            for (const o of quotas) {
                const totals = await memoryTotalsOf(deps, o);
                before.set(o, totals);
                if (totals.bytes > quotaBytesOf(o)) binnedBefore.set(o, await binnedBytesOf(deps, o));
            }
            for (const o of unique) archivedBefore.set(o, await archiveHeld(storage, archiveLimits, o));
            const out = await flip();
            for (const o of unique) {
                const refusal = archiveRefusal(archiveLimits, o, archivedBefore.get(o)!, await archiveHeld(storage, archiveLimits, o), words);
                if (refusal) throw new CeilingRollback(refusal);
            }
            for (const o of quotas) {
                const was = before.get(o)!;
                const { memoryMaxKeysPerAgent, memoryQuotaMb } = limitsOf.get(o)!;
                const quotaBytes = quotaBytesOf(o);
                const now = await memoryTotalsOf(deps, o);
                if (now.keys > was.keys && now.keys > memoryMaxKeysPerAgent) {
                    throw new CeilingRollback({
                        status: 413, code: 'QUOTA_EXCEEDED',
                        message: `${words.act} would take ${o} past the memory key limit of ${memoryMaxKeysPerAgent} keys `
                            + '(the node setting memoryMaxKeysPerAgent, AIMEAT_MEMORY_MAX_KEYS, which the operator sets on the Config tab). '
                            + `${words.stays} One value may hold ${config.memoryMaxValueSizeKb} kB, so fold a set of small keys into one `
                            + `record holding an array or an object keyed by id, or ask the operator to raise the limit.${keysTogetherWords(config, o)}`,
                    });
                }
                // The kept total counts the bin, and a write's quota does not (services/quota/quota.ts), so a
                // restore grows what counts without changing the total. Read only past the quota.
                if (now.bytes > quotaBytes) {
                    const held = now.bytes - await binnedBytesOf(deps, o);
                    const added = held - (was.bytes - (binnedBefore.get(o) ?? now.bytes - held));
                    if (added > 0 && held > quotaBytes) {
                        throw new CeilingRollback({
                            status: 413, code: 'QUOTA_EXCEEDED',
                            message: `${words.act} would take ${o} past its memory quota (memoryQuotaMb, AIMEAT_MEMORY_QUOTA_MB). ${words.stays} `
                                + quotaFullWords('Memory quota exceeded', held - added, memoryQuotaMb, added, 'quota.memory_mb') + accountWords(config, o),
                        });
                    }
                }
            }
            return out;
        });
        return { ok: true, value };
    } catch (err) {
        if (err instanceof CeilingRollback) return { ok: false, refusal: err.refusal };
        throw err;
    }
}

/** How many archived keys a principal holds: rows archived, not in the bin, outside the excluded prefixes. */
export async function archivedKeyCount(storage: Storage, owner: string): Promise<number> {
    return storage.countMemory([owner], { archived: 'only', excludePrefixes: [...MEMORY_COUNT_EXCLUDED_PREFIXES] });
}

/** The two limits of the archive; null for no limit (0, or a config that does not set it). */
interface ArchiveLimits { keys: number | null; mb: number | null }
/** What a principal's archive holds, 0 for what no limit asks about. */
interface ArchiveHeld { keys: number; bytes: number }

function archiveLimitsOf(config: AimeatConfig): ArchiveLimits {
    const limit = (c: unknown): number | null => (typeof c === 'number' && c > 0 ? c : null);
    return { keys: limit(config.memoryMaxArchivedKeysPerAgent), mb: limit(config.memoryArchivedQuotaMb) };
}

async function archiveHeld(storage: Storage, limits: ArchiveLimits, owner: string): Promise<ArchiveHeld> {
    return {
        keys: limits.keys === null ? 0 : await archivedKeyCount(storage, owner),
        bytes: limits.mb === null ? 0 : await storage.archivedMemoryBytes(owner),
    };
}

/** The refusal when a flip grew a principal's archive past one of its limits; null when it did not. */
function archiveRefusal(
    limits: ArchiveLimits, owner: string, was: ArchiveHeld, now: ArchiveHeld, words: { act: string; stays: string },
): CeilingRefusal | null {
    if (limits.keys !== null && now.keys > was.keys && now.keys > limits.keys) {
        return {
            status: 413, code: 'QUOTA_EXCEEDED',
            message: `${words.act} would take ${owner} to ${now.keys} archived memory keys, past the limit of ${limits.keys} `
                + '(the node setting memoryMaxArchivedKeysPerAgent, AIMEAT_MEMORY_MAX_ARCHIVED_KEYS, which the operator sets on the Config tab). '
                + `${words.stays} Delete archived content you no longer need, or ask the operator to raise the limit.`,
        };
    }
    if (limits.mb !== null && now.bytes > was.bytes && now.bytes > limits.mb * 1024 * 1024) {
        return {
            status: 413, code: 'QUOTA_EXCEEDED',
            message: `${words.act} would take ${owner} past the limit of its archived memory (memoryArchivedQuotaMb, AIMEAT_MEMORY_ARCHIVED_QUOTA_MB). `
                + archiveFullWords(was.bytes, limits.mb, now.bytes - was.bytes, words.stays),
        };
    }
    return null;
}

/**
 * Run an archive and keep it only when no principal it grew ends past a limit of the archive: its keys
 * (memoryMaxArchivedKeysPerAgent; secaudit2026nov08b round 15b, storage/memory-totals:
 * postgres-archived-rows-count-no-bytes) and its bytes (memoryArchivedQuotaMb, no limit until an
 * operator sets one; Jouni, 2026-12-26).
 *
 * An archive takes rows out of the kept totals (storage/memory-totals.ts), so it frees room among live
 * keys and in the memory quota; the archived rows are counted here instead, from the rows themselves on
 * both providers, so rows archived before a limit existed are counted as they are, with no stored total
 * to seed. The count is taken before and after the flip in one transaction, and a principal past a
 * limit rolls the archive back whole. Only growth is refused: a principal already past a limit
 * can still bring rows back and delete them, and archives nothing more until it is under the limit.
 * 0 is no limit. With a byte limit the archives of one principal take turns (lockMemoryRoom), so two at
 * the same moment do not both take the last room. `owners` may name more principals than the archive touches.
 */
export async function archiveWithinCeiling<T>(
    deps: { storage: Storage; config: AimeatConfig },
    owners: readonly string[],
    flip: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; refusal: CeilingRefusal }> {
    const { storage, config } = deps;
    const limits = archiveLimitsOf(config);
    const unique = [...new Set(owners)];
    if ((limits.keys === null && limits.mb === null) || unique.length === 0) return { ok: true, value: await flip() };
    try {
        const value = await storage.transaction(async () => {
            const before = new Map<string, ArchiveHeld>();
            if (limits.mb !== null) for (const o of [...new Set(unique.map(u => quotaKeyOf(config, u)))].sort()) await lockMemoryRoom(deps, o);
            for (const o of unique) before.set(o, await archiveHeld(storage, limits, o));
            const out = await flip();
            for (const o of unique) {
                const refusal = archiveRefusal(limits, o, before.get(o)!, await archiveHeld(storage, limits, o),
                    { act: 'Archiving this', stays: 'Nothing was archived.' });
                if (refusal) throw new CeilingRollback(refusal);
            }
            return out;
        });
        return { ok: true, value };
    } catch (err) {
        if (err instanceof CeilingRollback) return { ok: false, refusal: err.refusal };
        throw err;
    }
}
