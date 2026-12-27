/**
 * @file contract-hashes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hashes of the versions that a data package contract names.
 * @structure contractVersionHashes
 * @usage import { contractVersionHashes } from '../datapackage-record/contract-hashes.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from exchange/datapackage.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage } from '../../storage/interface.js';
import { descriptorKey, type Descriptor } from './contract.js';
import { hashDef, getInterfaceVersion, type InterfaceDef } from '../app-record/tool-interfaces.js';
import { packageVersionTable, forgetPackageVersions } from './package-versions.js';
import { logger } from '../../utils/logger.js';

/**
 * THE PINNED VERSION RANGE of a contract on interface `ifaceVersion`: the stored versions of the package
 * whose Table Schemas hash to that interface, newest first. Empty when the interface is unknown or no
 * stored version has its schemas any more. The versions come from the package's table (./package-versions.ts);
 * the newest is looked up in the store, because it is the one a read with no version opens.
 */
export async function contractVersionHashes(storage: Storage, ownerGhii: string, name: string, ifaceVersion: number): Promise<string[]> {
    const iface = await getInterfaceVersion(storage, ownerGhii, packageIfaceApp(name), DATAPACKAGE_ACTION, ifaceVersion);
    if (!iface) return [];
    const covered = async (): Promise<string[]> => (await packageVersionTable(storage, ownerGhii, name, async hash => {
        const d = await storedJson<Descriptor>(storage, ownerGhii, descriptorKey(name, hash));
        return d ? hashDef(packageSchemaDef(d)) : null;
    })).filter(v => v.schemaHash === iface.schemaHash).map(v => `sha256:${v.hash}`);
    const versions = await covered();
    if (!versions.length || await storage.getStorageFileMeta(ownerGhii, descriptorKey(name, versions[0]!))) return versions;
    forgetPackageVersions(ownerGhii, name);
    return covered();
}

/** The action of every data package coordinate: one read. */
export const DATAPACKAGE_ACTION = 'read';

/** The interface key a package's schemas are versioned under (services/app-record/tool-interfaces.ts). */
export const packageIfaceApp = (name: string): string => `datapkg:${name}`;

/** The Table Schemas of a version as the interface definition they are versioned and matched by. */
export function packageSchemaDef(d: Pick<Descriptor, 'resources'>): InterfaceDef {
    return {
        inputSchema: {},
        outputSchema: { resources: d.resources.map(r => ({ name: r.name, schema: r.schema })) },
        binding: null,
    };
}

/** A stored JSON file of the owner, or null. */
export async function storedJson<T>(storage: Storage, ownerGhii: string, key: string): Promise<T | null> {
    const file = await storage.getStorageFile(ownerGhii, key);
    if (!file) return null;
    try { return JSON.parse(file.data.toString('utf8')) as T; } catch (err) {
        logger.warn('exchange-datapackage: a stored package file is not readable JSON', { key, error: String(err) });
        return null;
    }
}
