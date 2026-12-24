/**
 * @file src/services/exchange/package-versions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored versions of one data package with the hash of each version's Table Schemas:
 *   the table contractVersionHashes (./datapackage.ts) reads the version range of a contract from.
 *
 *   WHY A TABLE. Every read under a contract asks for the range, and the descriptor and metadata reads
 *   take nothing from its budget. Each of them listed every file of the seller's account and opened the
 *   descriptor of every stored version, so one request took longer with each version a seller kept: a
 *   package published every hour has over eight thousand after a year (security review portion 36,
 *   F-2ca78e7b0d). The table is built once for the state the package is in, from the package's own files
 *   only, and a new version adds one descriptor to it.
 *
 *   WHEN IT IS READ AGAIN. Every publish and withdrawal writes the package's service-owned record
 *   (services/datapackage/audience-record.ts), and the table belongs to one version of that record, so a
 *   new version is covered at once in every process. Retention and a purge remove files without such a
 *   write and call forgetPackageVersions. A file removed in another way is noticed after
 *   TABLE_FRESH_MS, and at once when it is the version a read would open.
 * @structure PackageVersionRow · TABLE_FRESH_MS · VERSION_ROWS_KEPT · packageVersionTable · forgetPackageVersions
 * @usage const rows = await packageVersionTable(storage, ownerGhii, name, hash => schemaHashOfVersion(hash));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, F-2ca78e7b0d).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { audienceRecordKey } from '../datapackage/audience-record.js';
import { packageKeyRoot } from '../datapackage/contract.js';

/** One stored version: its content hash (bare hex) and the hash of its Table Schemas, null when its descriptor names none. */
export interface PackageVersionRow { hash: string; schemaHash: string | null; at: string }

/** How long a table is used with no change of the package's record: the time a file removed past the service stays in it. */
export const TABLE_FRESH_MS = 60_000;

/**
 * How many version rows are kept over all packages, about 20 MB. An ordinary package keeps some tens of
 * versions, so this is thousands of packages; the ones read longest ago leave first and are built again.
 */
export const VERSION_ROWS_KEPT = 100_000;

/** The page of a listing, the most a storage provider answers at a time. */
const PAGE = 1000;

interface Row extends PackageVersionRow { stamp: string }
interface Table { state: string; builtAt: number; rows: Promise<Row[]>; size: number }

// process-local: a cache of what the stored files say, tied to the version of the package's own record; a second process builds its own.
const tables = new Map<string, Table>();

const tableKey = (ownerGhii: string, name: string): string => `${ownerGhii}/${name}`;

/** The descriptor files of the package, whatever else the account stores. */
async function descriptorFiles(storage: Storage, ownerGhii: string, name: string): Promise<Array<{ hash: string; at: string; stamp: string }>> {
    const root = `${packageKeyRoot(name)}/`;
    const out: Array<{ hash: string; at: string; stamp: string }> = [];
    for (let after: string | undefined; ;) {
        const page = await storage.listStorageFilesPage(ownerGhii, { prefix: root, limit: PAGE, ...(after ? { after } : {}) });
        for (const f of page) {
            const [hash = '', file, more] = f.key.slice(root.length).split('/');
            if (file !== 'datapackage.json' || more !== undefined || !/^[a-f0-9]{64}$/.test(hash)) continue;
            out.push({ hash, at: f.createdAt, stamp: `${f.rowVersion ?? ''}|${f.createdAt}|${f.size}` });
        }
        if (page.length < PAGE) return out;
        after = page[page.length - 1]!.key;
    }
}

/** Build the table, reading only the descriptors `known` does not have as they are stored now. */
async function build(
    storage: Storage, ownerGhii: string, name: string, known: Row[], schemaHashOf: (hash: string) => Promise<string | null>,
): Promise<Row[]> {
    const before = new Map(known.map(r => [r.hash, r]));
    const rows: Row[] = [];
    for (const f of await descriptorFiles(storage, ownerGhii, name)) {
        const seen = before.get(f.hash);
        rows.push(seen?.stamp === f.stamp ? seen : { ...f, schemaHash: await schemaHashOf(f.hash) });
    }
    return rows.sort((a, b) => b.at.localeCompare(a.at));
}

/** Drop the tables read longest ago until the rows kept are within VERSION_ROWS_KEPT; the newest always stays. */
function trim(): void {
    let total = 0;
    for (const t of tables.values()) total += t.size;
    for (const [key, t] of tables) {
        if (total <= VERSION_ROWS_KEPT || tables.size === 1) return;
        tables.delete(key);
        total -= t.size;
    }
}

/**
 * The stored versions of `ownerGhii`'s package `name`, newest first. `schemaHashOf` reads one version's
 * descriptor and answers the hash of its schemas; it is asked once per stored descriptor. Requests that
 * arrive while the table is being built wait for the same build.
 */
export async function packageVersionTable(
    storage: Storage, ownerGhii: string, name: string, schemaHashOf: (hash: string) => Promise<string | null>,
): Promise<PackageVersionRow[]> {
    const key = tableKey(ownerGhii, name);
    const record = await storage.getMemory(ownerGhii, audienceRecordKey(name));
    const state = record ? `${record.version}|${record.updatedAt}` : 'none';
    const held = tables.get(key);
    if (held && held.state === state && Date.now() - held.builtAt < TABLE_FRESH_MS) {
        // Read now, so it leaves last (a Map keeps the order of insertion).
        tables.delete(key);
        tables.set(key, held);
        return held.rows;
    }
    // An earlier build that failed gives no rows to start from; its own caller has the error.
    const known = held ? await held.rows.catch((err: unknown): Row[] => {
        logger.info('data package versions: an earlier read of the versions failed, so all are read again', { name, error: String(err) });
        return [];
    }) : [];
    const rows = build(storage, ownerGhii, name, known, schemaHashOf);
    const table: Table = { state, builtAt: Date.now(), rows, size: known.length };
    tables.delete(key);
    tables.set(key, table);
    try {
        table.size = (await rows).length;
    } catch (err) {
        if (tables.get(key) === table) tables.delete(key);
        throw err;
    }
    trim();
    return rows;
}

/** Read the package's files again at the next question: called after files of it were removed. */
export function forgetPackageVersions(ownerGhii: string, name: string): void {
    tables.delete(tableKey(ownerGhii, name));
}
