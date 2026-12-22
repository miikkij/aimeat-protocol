/**
 * @file quota.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Quota enforcement and overage charging — RFC §8.2, §8.4, §5.7.4, §15
 *
 * Memory:        default 10 MB total per agent, 10 morsels per started MB past it
 * Storage:       default 100 MB total per agent, 100 morsels per started GB past it
 * Micro-memory:  default 500 KB total per agent (hard limit)
 *
 * A write pays for the units it starts past the quota, never for the excess that is there already, and
 * a write that adds nothing passes and is free, over the quota or not (./quota/overage-units.ts).
 *
 * @version-history
 *   2026-12-22 — A write past the quota is charged for what it adds there; every write paid the whole
 *     excess again (Jouni, 2026-12-22; security review portion 30, FY2 item 3).
 *   2026-12-22 — checkStorageQuota takes `replacesKey`: a file stored over one with the same key counts
 *     the difference, for a person's file and an app space's. Both sizes counted, so a new version of a
 *     file near the quota was billed or refused for space it did not take (security review portion 30, C1).
 *   2026-12-18 — checkStorageQuota takes `inFlightBytes`: bytes the same writer has asked for and not
 *     stored yet count toward the projected total, while the store's own size test reads this file
 *     alone (ctx.files.write through the shared write, security review portion 26, FY3).
 *   2026-12-08 — A file of an app's own space (`app:<appId>`) meets the app space limits
 *     (services/app-space/quota.ts), and chargeOverage bills the app's owner, never the space.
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

import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage, StorageFileRecord } from '../storage/interface.js';
import { localAccountOf } from '../utils/gaii.js';
import { checkMemoryQuotaAlarm } from './quota-alarm.js';
import { writesToOwnStore } from './file-store/file-store-resolver.js';
import { parseAppSpaceOwner } from '../utils/app-id.js';
import { checkAppSpaceQuota } from './app-space/quota.js';
import { startedUnits } from './quota/overage-units.js';

const MB = 1024 * 1024;
const GB = 1024 * MB;

/**
 * The account whose balance pays an overage: the one on this node behind the principal, or none. An
 * identity of another node pays nothing here and reads no local balance, even one that shares its name.
 */
function payingAccountOf(gaii: string): string | null {
    return gaii.includes('@') ? localAccountOf(gaii) : null;
}

// ── Size calculators ──

/** Total memory size for an agent — summed DB-side (no values loaded). Previously this loaded EVERY
 *  record and re-serialised each value on EVERY write (O(N) per write → O(N² for a bulk import); with
 *  ~12k memories that was ~1s per write). Now a stored per-row byteSize is summed in the database. */
export async function getMemoryTotalBytes(storage: Storage, gaii: string): Promise<number> {
    return storage.sumMemoryBytes(gaii);
}

/** Calculate total storage file size for an agent (sum of file.size). A file kept in the storage its
 *  owner connected (`owner:` reference) is kept at their expense and is not counted. */
export async function getStorageTotalBytes(storage: Storage, gaii: string): Promise<number> {
    return totalFileBytes(await storage.listStorageFiles(gaii));
}

const totalFileBytes = (files: Array<Pick<StorageFileRecord, 'size' | 'blobRef'>>): number =>
    files.reduce((total, f) => total + countedFileBytes(f), 0);

/** What one stored file uses of its owner's storage quota: its size, or nothing for no file and for
 *  one kept in the storage its owner connected. */
function countedFileBytes(file: Pick<StorageFileRecord, 'size' | 'blobRef'> | null | undefined): number {
    return !file || file.blobRef?.startsWith('owner:') ? 0 : file.size;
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
            const held = await storage.sumMemoryBytes(ownerGaii);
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
    /** Bytes past the quota after the write. */
    overageBytes: number;
    /** Morsels this write pays: for the units it starts past the quota, 0 within it. */
    overageMorsels: number;
    /** If not allowed and no overage charging possible, this explains why. */
    reason?: string;
}

// ── Quota checkers ──

/**
 * Check if a memory write of `additionalBytes` would exceed the quota.
 * If the agent has enough morsels, overage is allowed, and the caller charges what the write adds.
 * `replacingBytes` is subtracted first (for updates to existing keys): a write that adds nothing passes.
 */
export async function checkMemoryQuota(
    config: AimeatConfig,
    storage: Storage,
    gaii: string,
    additionalBytes: number,
    replacingBytes: number = 0,
    /** The writer's byte total when the caller already read it (memoryCeilings reads the kept totals once). */
    knownCurrentBytes?: number,
): Promise<QuotaCheckResult> {
    const currentBytes = knownCurrentBytes ?? await getMemoryTotalBytes(storage, gaii);
    const projectedBytes = currentBytes - replacingBytes + additionalBytes;
    const quotaBytes = config.memoryQuotaMb * MB;

    if (projectedBytes <= quotaBytes) {
        return { allowed: true, currentBytes, quotaBytes, overageBytes: 0, overageMorsels: 0 };
    }

    // Over quota — check if owner can pay, from the GHII balance, for what this write adds there
    const overageBytes = projectedBytes - quotaBytes;
    const overageMorsels = startedUnits(currentBytes - quotaBytes, overageBytes, MB) * config.memoryOverageMorselsPerMbMonth;

    if (overageMorsels === 0) {
        return { allowed: true, currentBytes, quotaBytes, overageBytes, overageMorsels: 0 };
    }

    const owner = payingAccountOf(gaii);
    const ghiiRecord = owner ? await storage.getGHIIByOwner(owner) : null;
    const balance = ghiiRecord?.morselBalance ?? 0;
    if (!ghiiRecord || balance < overageMorsels) {
        return {
            allowed: false, currentBytes, quotaBytes, overageBytes, overageMorsels,
            reason: `Memory quota exceeded (${(projectedBytes / (1024 * 1024)).toFixed(2)}MB / ${config.memoryQuotaMb}MB). ` +
                `Overage costs ${overageMorsels} morsels but balance is ${balance}.`,
        };
    }

    return { allowed: true, currentBytes, quotaBytes, overageBytes, overageMorsels };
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
     * new. A write that adds nothing passes and costs nothing, over the quota or not.
     */
    replacesKey?: string,
): Promise<QuotaCheckResult> {
    // A file of an app's own space meets the app space limits, and the app's owner pays the excess.
    const space = parseAppSpaceOwner(gaii);
    if (space) {
        const app = await storage.getAppIdentity(space.appId);
        if (!app) return { allowed: false, currentBytes: 0, quotaBytes: 0, overageBytes: 0, overageMorsels: 0, reason: 'The app this space belongs to is gone.' };
        const addBytes = additionalBytes + inFlightBytes;
        const replacingBytes = replacesKey ? countedFileBytes(await storage.getStorageFileMeta(gaii, replacesKey)) : 0;
        const q = await checkAppSpaceQuota(config, storage, { app, addBytes, replacingBytes });
        return {
            allowed: q.allowed, currentBytes: q.app.bytes, quotaBytes: q.app.quotaBytes,
            overageBytes: Math.max(0, q.app.bytes + addBytes - replacingBytes - q.app.quotaBytes), overageMorsels: q.overageMorsels,
            ...(q.reason ? { reason: q.reason } : {}),
        };
    }
    const files = await storage.listStorageFiles(gaii);
    const currentBytes = totalFileBytes(files);
    const replacingBytes = replacesKey ? countedFileBytes(files.find(f => f.key === replacesKey)) : 0;
    // A file that goes to the storage its owner connected uses none of the node's. A small file the
    // store does not take stays in the database and counts (store-takes.ts).
    if (additionalBytes > 0 && await writesToOwnStore({ storage, config }, gaii, storeChoice, { size: additionalBytes, mimeType })) {
        return { allowed: true, currentBytes, quotaBytes: config.storageQuotaMb * 1024 * 1024, overageBytes: 0, overageMorsels: 0 };
    }
    const added = additionalBytes - replacingBytes;
    const projectedBytes = currentBytes + inFlightBytes + added;
    const quotaBytes = config.storageQuotaMb * MB;

    if (projectedBytes <= quotaBytes || (replacingBytes > 0 && added <= 0)) {
        return { allowed: true, currentBytes, quotaBytes, overageBytes: 0, overageMorsels: 0 };
    }

    // The unit is 1 GB, so the first bytes past the quota start one. The balance must cover this write
    // and the ones in flight beside it, which nobody has paid for yet; the charge is this write's own.
    const overageBytes = projectedBytes - quotaBytes;
    const perGb = config.storageOverageMorselsPerGbMonth;
    const overageMorsels = startedUnits(overageBytes - added, overageBytes, GB) * perGb;
    const toCover = startedUnits(currentBytes - quotaBytes, overageBytes, GB) * perGb;
    if (toCover === 0) return { allowed: true, currentBytes, quotaBytes, overageBytes, overageMorsels };

    const owner = payingAccountOf(gaii);
    const ghiiRecord = owner ? await storage.getGHIIByOwner(owner) : null;
    const balance = ghiiRecord?.morselBalance ?? 0;
    if (!ghiiRecord || balance < toCover) {
        return {
            allowed: false, currentBytes, quotaBytes, overageBytes, overageMorsels,
            reason: `Storage quota exceeded (${(projectedBytes / MB).toFixed(2)}MB / ${config.storageQuotaMb}MB). ` +
                `Overage costs ${toCover} morsels but balance is ${balance}.`,
        };
    }

    return { allowed: true, currentBytes, quotaBytes, overageBytes, overageMorsels };
}

/**
 * Charge overage morsels to an agent and log the transaction.
 * Call this after a successful quota check that reported overageMorsels > 0.
 */
export async function chargeOverage(
    storage: Storage,
    gaii: string,
    morsels: number,
    type: 'memory_overage' | 'storage_overage',
): Promise<void> {
    if (morsels <= 0) return;
    // An app space is no account: its app's owner pays (services/app-space/quota.ts).
    const space = parseAppSpaceOwner(gaii);
    const payer = space ? (await storage.getAppIdentity(space.appId))?.ownerGhii : gaii;
    if (!payer) return;

    // Atomic debit — may go negative for overage charges (intentional)
    await storage.debitBalance(payer, morsels);
    await storage.addTransaction({
        id: `tx-${randomUUID()}`,
        gaii: payer,
        type,
        amount: -morsels,
        timestamp: new Date().toISOString(),
    });
}
