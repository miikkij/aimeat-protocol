/**
 * @file contract-hashes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hashes of the versions that a data package contract names.
 * @structure contractVersionHashes · packageSchemaDef · storedDescriptor
 * @usage import { contractVersionHashes } from '../datapackage-record/contract-hashes.js';
 * @version-history
 *   2026-12-30 — storedDescriptor takes the place of storedJson: the descriptor is read by ./stored-files.ts
 *     (security review portion 98, V2-5).
 *   v1.0.0 — 2026-12-27 — Moved from exchange/datapackage.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage } from '../../storage/interface.js';
import { descriptorKey, type Descriptor } from './contract.js';
import { hashDef, getInterfaceVersion, type InterfaceDef } from '../app-record/tool-interfaces.js';
import { packageVersionTable, forgetPackageVersions } from './package-versions.js';
import { parseDescriptor } from './stored-files.js';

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
        const d = await storedDescriptor(storage, ownerGhii, name, hash);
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

/** The descriptor of one stored version of the owner's package, or null. */
export async function storedDescriptor(storage: Storage, ownerGhii: string, name: string, hash: string): Promise<Descriptor | null> {
    const key = descriptorKey(name, hash);
    const file = await storage.getStorageFile(ownerGhii, key);
    return file ? parseDescriptor(file.data, `${ownerGhii}/${key}`) : null;
}
