/**
 * @file src/services/datapackage/current-tables.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tables of a package's newest version as its own producer reads them, to compare a
 *   new version with (services/dataproduct/internal/shape.ts): each table's name and Table Schema, and whether a
 *   column held any value. It answers names and types, never a row, and only the package's own producer
 *   asks, about a package of its own account, so no audience is asked here. Which version is the newest
 *   one is the service's own record, not the pointer file's word (./audience-record.ts).
 *
 *   A withdrawn package answers null: nobody reads it, so there is nothing to keep for a reader.
 * @structure CurrentTables · currentTablesOf · columnHadValue
 * @usage const now = await currentTablesOf(deps, ownerGhii, name);   // null: nothing published
 * @version-history
 *   2026-12-30 — The descriptor is read by ../datapackage-record/stored-files.ts (security review portion 98, V2-13).
 *   2026-12-29 — The answer has the version's `transformations`, which say whether it holds rows or figures.
 *   v1.0.0 — 2026-12-22 — Initial (the data contract of a data product).
 */
import type { DescriptorResource } from '../datapackage-record/contract.js';
import { parseDescriptor } from '../datapackage-record/stored-files.js';
import { descriptorKey, resourceKey } from '../datapackage-record/contract.js';
import type { StoreDeps } from './store.js';
import { readPointer } from './version-audience.js';
import { trustedAudienceOf } from '../datapackage-record/audience-record.js';
import { fromCsv } from './table.js';

export interface CurrentTables {
    contentHash: string;
    tables: Array<Pick<DescriptorResource, 'name' | 'schema' | 'rowCount'>>;
    /** What was done to the sources to make the version, as its descriptor says. */
    transformations?: Array<{ by: string; what: string }>;
}

/** The newest version's tables, or null when none is published or the package is withdrawn. */
export async function currentTablesOf(deps: StoreDeps, ownerGhii: string, name: string): Promise<CurrentTables | null> {
    const trusted = await trustedAudienceOf(deps.storage, deps.config.nodeId, ownerGhii, name, await readPointer(deps, ownerGhii, name));
    if (!trusted.current || trusted.withdrawnAt) return null;
    const file = await deps.storage.getStorageFile(ownerGhii, descriptorKey(name, trusted.current));
    if (!file) return null;
    const descriptor = parseDescriptor(file.data, descriptorKey(name, trusted.current));
    // The version stands and its tables cannot be compared with, so the producer does not go on as if there were none.
    if (!descriptor) throw new Error(`The descriptor of the newest version of "${name}" is not readable, so the new tables cannot be compared with it`);
    const { transformations } = descriptor.aimeat;
    return {
        contentHash: trusted.current, tables: descriptor.resources.map(r => ({ name: r.name, schema: r.schema, rowCount: r.rowCount })),
        ...(transformations ? { transformations } : {}),
    };
}

/** Did `column` of `table` hold a value in any row of this version? */
export async function columnHadValue(deps: StoreDeps, ownerGhii: string, name: string, current: CurrentTables, table: string, column: string): Promise<boolean> {
    const res = current.tables.find(t => t.name === table);
    if (!res || res.rowCount === 0) return false;
    const file = await deps.storage.getStorageFile(ownerGhii, resourceKey(name, current.contentHash, table));
    // A file that is gone cannot say the column was empty, so its type stands.
    if (!file) return true;
    return fromCsv(file.data, res.schema).some(r => r[column] !== null && r[column] !== undefined && r[column] !== '');
}
