/**
 * @file src/services/datapackage/purge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing what a data package stores, with no scope check of its own: the caller has decided
 *   that the package goes. Two callers: a withdrawal with `purge` (./withdraw.ts, which checks the caller
 *   first), and an import that made a package new and was then refused (services/reuse/internal/import-table.ts):
 *   the import takes back what it made, and nothing an earlier import or publish made.
 *
 *   WHAT A NEW PACKAGE LEAVES. A publish writes the package's files and its pointer, its catalogue entry
 *   (`packages/{id}/manifest` and its per-resource entries), its audience record (./audience-record.ts) and,
 *   for a version with labelled sources, a label source record per version (./source-labels.ts).
 *   removeNewPackage removes each of these. A package whose name had an audience record before the import
 *   (a package purged earlier keeps one, with its withdrawal) keeps that record, withdrawn again, so a later
 *   publish of the name asks what a withdrawn package asks.
 *
 *   A PACKAGE THAT STOOD BEFORE keeps its files, and returnToVersionBefore moves it back to the version it
 *   stood on when the refused write published a new one.
 * @structure removeCatalogueEntry · purgePackageFiles · PackageBefore · packageBefore · removeNewPackage ·
 *   returnToVersionBefore
 * @usage
 *   const before = await packageBefore(deps, ownerGhii, name);
 *   // ... the write that may make the package or give it a new version, then a refusal ...
 *   if (!before.pointer) await removeNewPackage(deps, ownerGhii, name, before.record);
 *   else await returnToVersionBefore(deps, ownerGhii, name, before);
 * @version-history
 *   2026-12-29 — The record of returns moved to ../datapackage-record/version-returns.ts.
 *   2026-12-26 — Initial. removeCatalogueEntry and the purge block moved from ./withdraw.ts unchanged
 *     (purgePackageFiles); removeNewPackage for an import refused after it wrote (security review U5,
 *     decision 7, hint u008). returnToVersionBefore for a package that stood before the refused write.
 */
import type { StoreDeps } from './store.js';
import { invalidateDatasetFacts } from './catalogue-facts.js';
import { deleteSaleTerms } from '../datapackage-record/sale-terms-record.js';
import { audienceRecordKey, forgetRecordedVersion, recordPackageWithdrawal, trustedPackageOf } from '../datapackage-record/audience-record.js';
import { recordVersionLabelSource } from '../datapackage-record/source-labels.js';
import { bare, emitPackageChange, latestKey, packageKeyRoot } from '../datapackage-record/contract.js';
import { readPointer, setVersionAudience } from './version-audience.js';
import { recordVersionReturn } from '../datapackage-record/version-returns.js';
import { forgetPackageVersions } from '../datapackage-record/package-versions.js';
import { emitChange } from '../event-bus.js';
import { localAccountName } from '../../utils/gaii.js';
import { catalogueKeyRoot } from '../../utils/package-catalogue-key.js';
import { logger } from '../../utils/logger.js';
import type { Storage } from '../../storage/interface.js';

/** Remove the package's catalogue manifest and its per-resource entries. True when anything was removed. */
export async function removeCatalogueEntry(deps: StoreDeps, ownerGhii: string, packageId: string): Promise<boolean> {
    const root = catalogueKeyRoot(packageId);
    const manifest = await deps.storage.getMemory(ownerGhii, `${root}/manifest`);
    if (!manifest) return false;
    const entries = ((manifest.value as { entries?: Array<{ key?: unknown }> } | undefined)?.entries ?? [])
        .map(e => e.key).filter((k): k is string => typeof k === 'string' && k.startsWith(`${root}/`));
    for (const key of entries) await deps.storage.deleteMemory(ownerGhii, key, ownerGhii);
    await deps.storage.deleteMemory(ownerGhii, `${root}/manifest`, ownerGhii);
    // The node-wide package listing (./catalogue-facts.ts) is cached; this package leaves it now.
    invalidateDatasetFacts();
    return true;
}

/**
 * Delete every stored file of package `name`, the pointer last, and its sale terms record. Answers how
 * many files were deleted. The caller has decided the package goes: nothing is asked here.
 */
export async function purgePackageFiles(deps: StoreDeps, ownerGhii: string, name: string, packageId: string): Promise<number> {
    const { storage } = deps;
    let filesDeleted = 0;
    // Every stored file of the package, the pointer last, so a failure part way leaves a pointer
    // that still says withdrawn rather than versions with no pointer.
    const root = `${packageKeyRoot(name)}/`;
    const files = (await storage.listStorageFiles(ownerGhii)).filter(f => f.key.startsWith(root));
    const pointerKey = latestKey(name);
    for (const f of files.filter(x => x.key !== pointerKey)) if (await storage.deleteStorageFile(ownerGhii, f.key)) filesDeleted++;
    if (await storage.deleteStorageFile(ownerGhii, pointerKey)) filesDeleted++;
    forgetPackageVersions(ownerGhii, name);
    // The package is gone, so are its sale terms; a later publish of the name starts off the market.
    await deleteSaleTerms(storage, ownerGhii, name);
    logger.info('datapackage: purged', { package: packageId, files: filesDeleted });
    return filesDeleted;
}

/** What stood of a package before a write that may make it. */
export interface PackageBefore {
    /** Whether its pointer (`latest.json`) was stored: a package that stands. */
    pointer: boolean;
    /** Its audience record as it was, or null when it had none. */
    record: { withdrawnAt?: string } | null;
    /** The version it stood on and that version's audience, as the service recorded them; absent with none. */
    current?: { contentHash: string; visibility: string };
    /** The versions whose descriptor was stored, by bare hash. */
    versions: string[];
    /** The versions the audience record had an entry for, by bare hash. */
    recordedVersions: string[];
}

/** The bare hash of each version of `name` whose descriptor is stored. */
async function storedVersions(storage: Storage, ownerGhii: string, name: string): Promise<string[]> {
    const root = `${packageKeyRoot(name)}/`;
    return (await storage.listStorageFiles(ownerGhii))
        .filter(f => f.key.startsWith(root) && f.key.endsWith('/datapackage.json'))
        .map(f => f.key.slice(root.length).split('/')[0]!);
}

/** Read what stands of package `name` now, before a write that may make it new or give it a new version. */
export async function packageBefore(deps: StoreDeps, ownerGhii: string, name: string): Promise<PackageBefore> {
    const { storage, config } = deps;
    const pointer = !!(await storage.getStorageFileMeta(ownerGhii, latestKey(name)));
    const rec = (await storage.getMemory(ownerGhii, audienceRecordKey(name)))?.value as { withdrawnAt?: unknown; versions?: unknown } | null | undefined;
    const record = rec && typeof rec === 'object' ? (typeof rec.withdrawnAt === 'string' && rec.withdrawnAt ? { withdrawnAt: rec.withdrawnAt } : {}) : null;
    const recordedVersions = rec && typeof rec === 'object' && rec.versions && typeof rec.versions === 'object' ? Object.keys(rec.versions) : [];
    const trusted = pointer ? (await trustedPackageOf(storage, config.nodeId, ownerGhii, name))?.trusted : undefined;
    const current = trusted?.current ? { contentHash: trusted.current, visibility: trusted.visibility ?? 'private' } : undefined;
    return { pointer, record, ...(current ? { current } : {}), versions: pointer ? await storedVersions(storage, ownerGhii, name) : [], recordedVersions };
}

/**
 * Move package `name` back to the version it stood on before a run that a refused take followed
 * (`before`, from packageBefore): the pointer, the audience record and the catalogue entry name that version
 * again, through the same path a run that returns to earlier bytes takes (./version-audience.ts
 * setVersionAudience). The version the refused run published is removed when the run made it (its
 * descriptor was not stored before), with its label source record and, when the record named it only since
 * the run, its entry on the audience record; a version that was stored before stays, and the return is recorded in
 * the history (../datapackage-record/version-returns.ts). A package withdrawn before keeps its withdrawal. A version
 * published or a withdrawal made since the run stands, and nothing moves. Scope-free: the caller's run
 * published the version a moment ago.
 */
export async function returnToVersionBefore(deps: StoreDeps, ownerGhii: string, name: string, before: PackageBefore): Promise<{ returned: boolean; removed: number }> {
    const { storage } = deps;
    const earlier = before.current;
    const now = await readPointer(deps, ownerGhii, name);
    if (!earlier || !now?.contentHash || bare(now.contentHash) === bare(earlier.contentHash)) return { returned: false, removed: 0 };
    const left = now.contentHash;
    const withdrawnAt = before.record?.withdrawnAt;
    const moved = await setVersionAudience(deps, ownerGhii, name, earlier.contentHash, earlier.visibility, { catalogue: !withdrawnAt, expectCurrent: left, restore: !!withdrawnAt });
    if (!moved.ok) {
        logger.warn('datapackage: the package was not moved back to its earlier version', { package: name, reason: moved.message });
        return { returned: false, removed: 0 };
    }
    if (withdrawnAt) await recordPackageWithdrawal(storage, ownerGhii, name, withdrawnAt);
    let removed = 0;
    if (!before.versions.includes(bare(left))) {
        const root = `${packageKeyRoot(name)}/${bare(left)}/`;
        for (const f of (await storage.listStorageFiles(ownerGhii)).filter(x => x.key.startsWith(root))) if (await storage.deleteStorageFile(ownerGhii, f.key)) removed++;
        await recordVersionLabelSource(storage, ownerGhii, name, left, null);
        // The record's entry for it goes too, unless the record named the version before the run.
        if (!before.recordedVersions.includes(bare(left))) await forgetRecordedVersion(storage, ownerGhii, name, left);
        forgetPackageVersions(ownerGhii, name);
    } else {
        await recordVersionReturn(storage, ownerGhii, name, earlier.contentHash, left);
    }
    emitChange('files');
    emitPackageChange(ownerGhii, name);
    return { returned: true, removed };
}

/**
 * Remove package `name` that a write made new: its files and pointer, its catalogue entry, its sale terms,
 * the label source records of its versions and its audience record. `earlier` is the audience record that
 * stood before the write (packageBefore): when there was one, it stays, withdrawn again on its own date
 * when it was withdrawn. The caller calls this only for a package whose pointer was not stored before.
 * Scope-free: the caller made the package a moment ago and decided it goes.
 */
export async function removeNewPackage(
    deps: StoreDeps, ownerGhii: string, name: string, earlier: PackageBefore['record'] = null,
): Promise<{ filesDeleted: number }> {
    const { storage } = deps;
    const packageId = `pkg:${localAccountName(ownerGhii)}/${name}`;
    const record = (await storage.getMemory(ownerGhii, audienceRecordKey(name)))?.value as { versions?: Record<string, unknown> } | null | undefined;
    const catalogueRemoved = await removeCatalogueEntry(deps, ownerGhii, packageId);
    const filesDeleted = await purgePackageFiles(deps, ownerGhii, name, packageId);
    for (const hash of Object.keys(record?.versions ?? {})) await recordVersionLabelSource(storage, ownerGhii, name, hash, null);
    if (!earlier) await storage.deleteMemory(ownerGhii, audienceRecordKey(name), ownerGhii);
    else if (earlier.withdrawnAt) await recordPackageWithdrawal(storage, ownerGhii, name, earlier.withdrawnAt);
    emitChange('files');
    emitPackageChange(ownerGhii, name);
    if (catalogueRemoved || record) emitChange('memory');
    return { filesDeleted };
}
