/**
 * @file quota/quota.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Quota enforcement — RFC §8.2, §8.4, §5.7.4
 *
 * Memory:        default 10 MB for each owner and for each agent (quota.memory_mb); archived memory does
 *                not count and has a limit of its own, none by default (quota.memory_archived_mb), and the
 *                versions the node keeps of a published skill do not count (services/skills.ts bounds them)
 * Storage:       default 100 MB for each owner and for each agent (quota.storage_mb)
 *
 * A write that would grow what is stored past its quota is refused with QUOTA_EXCEEDED, and the refusal
 * says how full it is and what to do (./quota/full-words.ts). A write that adds nothing, a smaller
 * replacement and a delete always pass, over the quota or not, so somebody who is over it keeps
 * everything and can read, shrink and delete. Morsels have no part here: a morsel paces and comes back
 * every day, and stored bytes stay (Jouni, 2026-12-22). Until then a write past the quota was let
 * through against morsels from the owner's balance.
 *
 * These checks measure. A write that adds then asks once more as it is made (./quota/room.ts), so two at
 * the same moment do not both take the last room, and the bin of deleted records has a bound.
 *
 * WHOSE. Each principal has a quota of its own, or, with quota.per_account, a person and all their agents
 * and apps have one together. ../quota-record/account-scope.ts says who is counted; every total here is asked there.
 *
 * @version-history
 *   2026-12-29 — The total of an extension's namespace leaves out what it deleted (security review portion 92).
 *   2026-12-27 — A quota is the account's own when the operator gave it one (consumer accounts phase 6).
 *   2026-12-27 — countedFileBytes moved to quota-record/account-scope.ts (folder boundaries).
 *   2026-12-27 — quota.per_account: the totals are the account's when it is counted together, and the
 *     refusal says so. heldBytesFor takes the config, and getStorageTotalBytes is fileBytesOf in
 *     ../quota-record/account-scope.ts (consumer accounts phase 5).
 *   2026-12-26 — The kept versions of published skills are outside the memory quota; heldBytesFor counts
 *     them for a write to such a key (Jouni, 2026-12-26; security review portion 81).
 *   2026-12-26 — Archived memory is outside the memory quota on both providers (Jouni, 2026-12-26).
 *   2026-12-22 — The checks answer `addedBytes`, what the write's own step is asked with (./quota/room.ts;
 *     security review portion 34).
 *   2026-12-22 — A write past the quota is refused; the overage in morsels (chargeOverage and its two
 *     settings) is removed (Jouni, 2026-12-22; security review portion 30, FY2 item 3).
 *   2026-12-22 — checkStorageQuota takes `replacesKey`: a file stored over one with the same key counts
 *     the difference, for a person's file and an app space's. Both sizes counted, so a new version of a
 *     file near the quota was billed or refused for space it did not take (security review portion 30, C1).
 *   2026-12-18 — checkStorageQuota takes `inFlightBytes`: bytes the same writer has asked for and not
 *     stored yet count toward the projected total, while the store's own size test reads this file
 *     alone (ctx.files.write through the shared write, security review portion 26, FY3).
 *   2026-12-08 — A file of an app's own space (`app:<appId>`) meets the app space limits
 *     (services/quota/app-space.ts), and chargeOverage bills the app's owner, never the space.
 *   2026-11-08 — checkStorageQuota takes the file's media type: a small file the person's store does
 *     not take stays in the database and counts toward the node's quota (store-takes.ts).
 *   2026-11-04 — checkMemoryQuota takes the byte total its caller already read (codebase analysis
 *     2026-11-03, item C3); storage.sumMemoryBytes reads the kept total instead of summing the rows.
 *   v1.4.1 — 2026-10-30 — checkStorageQuota takes the store the writer named: a file put in one of the
 *     owner's own stores passes, one put in a node store counts (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.4.0 — 2026-10-29 — The storage quota leaves out the files kept in storage their owner connected,
 *     and a file that goes there passes the check (services/file-store/).
 *   v1.3.0 — 2026-10-25 — enforceExtensionMemoryLimits() refuses a new key past the operator's total
 *     per extension namespace (extensions.namespace_max_mb, no limit by default); an update of an
 *     existing key is not refused (secaudit2026oct22, lead 750).
 *   v1.2.1 — 2026-09-26 — The overage check reads the balance of the account localAccountOf names, so
 *     a visitor from another node never reads the local namesake's balance (secaudit 2026-09, F-1).
 *   v1.2.0 — 2026-08-09 — enforceExtensionMemoryLimits() raises the 80%/95% quota alarm, and its
 *     key-limit error names FOLDING rather than deletion as the remedy (memory-key-shape audit).
 *   v1.1.0 — 2026-06-20 — Security (H-5): add enforceExtensionMemoryLimits() so
 *     extension ctx.memory.set respects the per-value-size + per-key-count limits.
 */

import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { isSkillVersionKey } from '../../storage/memory-totals.js';
import { checkMemoryQuotaAlarm } from './alarm.js';
import { writesToOwnStore } from '../file-store/file-store-resolver.js';
import { parseAppSpaceOwner } from '../../utils/app-id.js';
import { checkAppSpaceQuota } from './app-space.js';
import { quotaFullWords } from './full-words.js';
import { accountWords, binnedBytesOf, countedFileBytes, countsTogether, filesOf, memoryTotalsOf, skillVersionBytesOf } from '../quota-record/account-scope.js';
import { limitsFor } from '../quota-record/own-limits.js';

const MB = 1024 * 1024;

// ── Size calculators ──

/** The memory bytes the quota of this principal counts — summed DB-side (no values loaded). Previously this
 *  loaded EVERY record and re-serialised each value on EVERY write (O(N) per write → O(N² for a bulk import);
 *  with ~12k memories that was ~1s per write). Now a stored per-row byteSize is summed in the database. */
async function getMemoryTotalBytes(config: AimeatConfig, storage: Storage, gaii: string): Promise<number> {
    return countsTogether(config, gaii) ? (await memoryTotalsOf({ storage, config }, gaii)).bytes : storage.sumMemoryBytes(gaii);
}

/**
 * The bytes the memory quota measures a write of `keys` against: the kept total its quota counts, and the
 * kept versions of skills when one of the keys has the shape of such a version. The total leaves
 * those versions out (storage/memory-totals.ts SKILL_VERSION_KEYS), and a skill publish has a bound of
 * its own (services/skills.ts); any other write to such a key stays within the memory quota this way.
 */
export async function heldBytesFor(config: AimeatConfig, storage: Storage, gaii: string, keys: readonly string[], keptTotal?: number): Promise<number> {
    const bytes = keptTotal ?? await getMemoryTotalBytes(config, storage, gaii);
    return keys.some(isSkillVersionKey) ? bytes + await skillVersionBytesOf({ storage, config }, gaii) : bytes;
}

/**
 * Enforce the per-value-size and per-key-count hard limits for an extension's
 * `ctx.memory.set`. The REST `/v1/memory` handler enforces these, but extensions
 * write via `storage.setMemory()` directly and would otherwise bypass them — a
 * loop of large writes could exhaust disk/DB. Throws on violation (surfaces as an
 * extension error). `ownerGaii` is the extension namespace (`ext:{name}`).
 */
export async function enforceExtensionMemoryLimits(
    config: AimeatConfig,
    storage: Storage,
    ownerGaii: string,
    key: string,
    value: unknown,
): Promise<void> {
    const maxValueSize = config.memoryMaxValueSizeKb * 1024;
    const valueSize = Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
    if (valueSize > maxValueSize) {
        throw new Error(`QUOTA_EXCEEDED: value size ${valueSize} bytes exceeds limit of ${maxValueSize} bytes`);
    }
    // Only count keys when adding a new one (updates to an existing key don't grow the count).
    const existing = await storage.getMemory(ownerGaii, key);
    if (!existing) {
        const keyCount = await storage.countMemory([ownerGaii]);   // cheap DB count, not a value load-all
        // Warn the installer at 80% / 95% while the namespace can still be reshaped. This is the path
        // an item-per-fetch collector walks, so it is the one that most needs a warning before the wall.
        void checkMemoryQuotaAlarm(config, storage, ownerGaii, { keyCount: keyCount + 1 });
        if (keyCount >= config.memoryMaxKeysPerAgent) {
            // Same wording as the agent-facing route (routes/memory/crud.ts): name FOLDING as the
            // remedy, not deletion. An extension that hits this ceiling got there by writing one key
            // per item fetched, and deleting keys only buys it until the next collection run.
            throw new Error(`QUOTA_EXCEEDED: memory key limit reached (${config.memoryMaxKeysPerAgent}). One value may hold ${config.memoryMaxValueSizeKb} kB, so fold a set of small keys into one record (e.g. one key per period holding that period's array) rather than deleting data.`);
        }
        // The operator's total per extension namespace (extensions.namespace_max_mb, 0 is no limit).
        // Only a NEW key is refused: an extension already over the total keeps updating and reading
        // what it holds (secaudit2026oct22, lead 750).
        const maxMb = config.extensionNamespaceMaxMb ?? 0;
        if (maxMb > 0) {
            // An extension publishes no skill, so a key shaped like a skill version counts here like any other.
            // What it deleted does not count, so a delete makes room at once, as this refusal says; the
            // deleted keys have a bound of their own (extension/internal/ctx.ts ctx.memory.delete).
            const held = await storage.sumMemoryBytes(ownerGaii) + await storage.skillVersionBytes(ownerGaii)
                - (await storage.sumBinnedMemory(ownerGaii, '')).bytes;
            if (held + valueSize > maxMb * 1024 * 1024) {
                throw new Error(`QUOTA_EXCEEDED: this extension's memory holds ${(held / (1024 * 1024)).toFixed(1)} MB, and a new key would take it past the ${maxMb} MB this server allows one extension (the operator setting extensions.namespace_max_mb). Existing keys can still be updated: fold the new data into one of them, delete keys the extension no longer needs, or ask the operator to raise the setting.`);
            }
        }
    }
}

// ── Quota check results ──

export interface QuotaCheckResult {
    allowed: boolean;
    currentBytes: number;
    quotaBytes: number;
    /** When not allowed: how full it is and what to do, for the refusal. */
    reason?: string;
    /** What the write adds to what the quota counts: nothing for a file the owner's own store keeps. */
    addedBytes?: number;
}

// ── Quota checkers ──

/**
 * Check if a memory write of `additionalBytes` would grow what is stored past the quota.
 * `replacingBytes` is subtracted first (for updates to existing keys): a write that adds nothing passes,
 * also over the quota.
 */
export async function checkMemoryQuota(
    config: AimeatConfig,
    storage: Storage,
    gaii: string,
    additionalBytes: number,
    replacingBytes: number = 0,
    /** The byte total this quota counts when the caller already read it (memoryCeilings reads the kept totals once). */
    knownCurrentBytes?: number,
): Promise<QuotaCheckResult> {
    const currentBytes = knownCurrentBytes ?? await getMemoryTotalBytes(config, storage, gaii);
    const added = additionalBytes - replacingBytes;
    const { memoryQuotaMb } = await limitsFor({ storage, config }, gaii);
    const quotaBytes = memoryQuotaMb * MB;
    // Written as "not over", so a config that carries no quota refuses nothing.
    if (added <= 0 || !(currentBytes + added > quotaBytes)) return { allowed: true, currentBytes, quotaBytes, addedBytes: added };
    // The kept total counts a deleted record until the bin is purged. The refusal tells the person to
    // remove something, so what is in the bin makes room at once. Read only on the way to a refusal.
    // How much the bin may hold is the write's own step (./quota/room.ts, ./memory/bin-room.ts).
    const liveBytes = currentBytes - await binnedBytesOf({ storage, config }, gaii);
    if (liveBytes + added <= quotaBytes) return { allowed: true, currentBytes, quotaBytes, addedBytes: added };
    return {
        allowed: false, currentBytes, quotaBytes, addedBytes: added,
        reason: quotaFullWords('Memory quota exceeded', liveBytes, memoryQuotaMb, added, 'quota.memory_mb') + accountWords(config, gaii),
    };
}

/**
 * Check storage file quota for an agent.
 */
export async function checkStorageQuota(
    config: AimeatConfig,
    storage: Storage,
    gaii: string,
    additionalBytes: number,
    /** The store the writer named for the file (`own:<name>`, `node:<name>`), when one was named. */
    storeChoice?: string,
    /** The file's media type: a store takes a small file only when it is of a kind the store is for. */
    mimeType?: string,
    /**
     * Bytes the same writer asked for and has not stored yet (one extension run's writes started
     * together), which the account total does not count yet. They join the projected total; whether
     * the person's own store takes the file is asked about this file's size alone.
     */
    inFlightBytes = 0,
    /**
     * The key the file is stored under: a file already there is replaced, so only the difference is
     * new. A write that adds nothing passes, over the quota or not.
     */
    replacesKey?: string,
): Promise<QuotaCheckResult> {
    // A file of an app's own space meets the app space limits.
    const space = parseAppSpaceOwner(gaii);
    if (space) {
        const app = await storage.getAppIdentity(space.appId);
        if (!app) return { allowed: false, currentBytes: 0, quotaBytes: 0, reason: 'The app this space belongs to is gone.' };
        const replacingBytes = replacesKey ? countedFileBytes(await storage.getStorageFileMeta(gaii, replacesKey)) : 0;
        const grows = additionalBytes > replacingBytes;
        const q = await checkAppSpaceQuota(config, storage, { app, addBytes: additionalBytes + (grows ? inFlightBytes : 0), replacingBytes });
        return {
            allowed: q.allowed, currentBytes: q.app.bytes, quotaBytes: q.app.quotaBytes, ...(q.reason ? { reason: q.reason } : {}),
        };
    }
    const files = await filesOf({ storage, config }, gaii);
    const { storageQuotaMb } = await limitsFor({ storage, config }, gaii);
    const quotaBytes = storageQuotaMb * MB;
    const currentBytes = files.reduce((total, f) => total + countedFileBytes(f), 0);
    // The file replaced is this owner's: another principal of the account can have one under the same key.
    const alone = !countsTogether(config, gaii);
    const replacingBytes = replacesKey ? countedFileBytes(files.find(f => f.key === replacesKey && (alone || f.ownerGaii === gaii))) : 0;
    // A file that goes to the storage its owner connected uses none of the node's. A small file the
    // store does not take stays in the database and counts (store-takes.ts).
    if (additionalBytes > 0 && await writesToOwnStore({ storage, config }, gaii, storeChoice, { size: additionalBytes, mimeType })) {
        return { allowed: true, currentBytes, quotaBytes, addedBytes: 0 };
    }
    const added = additionalBytes - replacingBytes;
    if (added <= 0 || !(currentBytes + inFlightBytes + added > quotaBytes)) return { allowed: true, currentBytes, quotaBytes, addedBytes: added };
    return {
        allowed: false, currentBytes, quotaBytes, addedBytes: added,
        reason: quotaFullWords('Storage quota exceeded', currentBytes + inFlightBytes, storageQuotaMb, added, 'quota.storage_mb') + accountWords(config, gaii),
    };
}
