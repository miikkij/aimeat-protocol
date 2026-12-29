/**
 * @file src/services/datapackage-record/share-versions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which stored versions of a data package a named share without a pinned version opens
 *   (Jouni, 2026-12-29). The reader is an outside party or a person on another AIMEAT node.
 *
 *   THE RULE.
 *     1. The newest version, always.
 *     2. The version that was the newest when the share was made, and every later one. A version the
 *        package came back to after the share (./version-returns.ts) is a later one.
 *     3. An earlier version only when it has no table and no column that the version of the share lacks.
 *        So a share of a package that left a personal column out opens no earlier version with the
 *        column, and one of an unchanged shape opens the whole history.
 *     4. A share made when the package had the figures of a data product (`aggregate`) opens no earlier
 *        version with rows, also when every table and column has the same name.
 *
 *   FIGURES OR ROWS is what the version's own `transformations` say (madeFigures); every version made with an
 *   `aggregate` has them. A version that does not say it is figures counts as rows: one published by hand, or
 *   a copy of the figures of another package. So it is closed to a share made on figures, and a share made on
 *   it goes by the names alone.
 *
 *   THE VERSION OF THE SHARE is written on the share when it is made (services/parties/shares.ts
 *   `sharedFrom`), with whether it had figures. A share stored before 2026-12-29 has only its date, and
 *   versionAt finds the version from the chain of `supersedes`. When that version is not known, or retention
 *   removed it, the names are compared with the newest version's.
 *
 *   A descriptor still names the version before it (`supersedes`): the descriptor's bytes are the
 *   version's permanent identity, and the read of the version it names is refused here.
 * @structure SharedFrom · madeFigures · sharedFromVersion · sharedVersionOpens
 * @usage if (!(await sharedVersionOpens(storage, ownerGhii, name, from, currentHash, hash))) refuse();
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-1).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { bare, descriptorKey, type Descriptor } from './contract.js';
import { readVersionReturns, type VersionReturn } from './version-returns.js';

/**
 * When a share was made, and the version that was the newest then. `figures`: that version had the figures of a
 * data product. `version` and `figures` are absent on a share stored before 2026-12-29.
 */
export interface SharedFrom { at: string; version?: string; figures?: true }

/** The tables of a version with their column names. */
type Shape = Map<string, Set<string>>;
interface StoredVersion { shape: Shape; figures: boolean; created: number; supersedes?: string }

/**
 * Do these transformations of a version say that its tables are the figures of a data product? They are the
 * words that `summarise` (services/dataproduct/internal/aggregate.ts) writes for each table of an `aggregate`.
 */
export const madeFigures = (transformations: ReadonlyArray<{ by: string; what: string }> | undefined): boolean =>
    Array.isArray(transformations) && transformations.some(t => t?.by === 'dataproduct' && /^(?:grouped|summarised) \S.* into \S/s.test(String(t.what)));

/** How many versions back versionAt looks. A package published every hour has this many in twelve weeks. */
const LOOK_BACK = 2000;
const REMEMBERED = 5000;

/**
 * The version of an older share by package and date. A found version does not change; `null` (not found)
 * holds while the package stands on `current`.
 */
// process-local: a cache of what the stored descriptors say; a second process finds the same.
const found = new Map<string, { version: string | null; current: string | undefined }>();

/** What one version is, from its descriptor; undefined when it is not stored, null when it is not readable JSON. */
async function storedVersion(storage: Storage, ownerGhii: string, name: string, hash: string): Promise<StoredVersion | null | undefined> {
    const key = descriptorKey(name, hash);
    const file = await storage.getStorageFile(ownerGhii, key);
    if (!file) return undefined;
    try {
        const d = JSON.parse(file.data.toString('utf8')) as Descriptor;
        const before = d.aimeat?.supersedes?.split('@').pop();
        return {
            shape: new Map((d.resources ?? []).map(r => [r.name, new Set((r.schema?.fields ?? []).map(f => f.name))])),
            figures: madeFigures(d.aimeat?.transformations),
            created: Date.parse(d.created),
            ...(before ? { supersedes: bare(before) } : {}),
        };
    } catch (err) {
        logger.warn('datapackage: a version descriptor is not readable JSON', { key, error: String(err) });
        return null;
    }
}

/** Has `of` a table or a column that `shape` lacks? */
const addsTo = (shape: Shape, of: Shape): boolean =>
    [...of].some(([table, columns]) => { const known = shape.get(table); return !known || [...columns].some(c => !known.has(c)); });

const isAfter = (at: string, from: SharedFrom): boolean => Date.parse(at) > Date.parse(from.at);

/**
 * The version the package stood on at `from.at`. Each version names the one the package stood on before it,
 * so the look goes back from the newest version, or from the version the first return after that date left,
 * to the first one made by then.
 */
async function versionAt(
    storage: Storage, ownerGhii: string, name: string, from: SharedFrom, returns: VersionReturn[], current: string | undefined,
): Promise<string | null> {
    const key = `${ownerGhii}/${name}/${from.at}`;
    const known = found.get(key);
    if (known && (known.version || known.current === current)) return known.version;
    const at = Date.parse(from.at);
    let hash = returns.find(r => isAfter(r.at, from))?.from ?? current;
    let version: string | null = null;
    for (let i = 0; hash && i < LOOK_BACK; i++) {
        const v = await storedVersion(storage, ownerGhii, name, hash);
        if (!v) break;
        if (v.created <= at) { version = bare(hash); break; }
        hash = v.supersedes;
    }
    if (found.size >= REMEMBERED) found.delete(found.keys().next().value!);
    found.set(key, { version, current });
    return version;
}

/** What every earlier version of one share is judged by, read once for one reader. */
interface Basis { version: string | null; shape: Shape | null; figures: boolean; cameBack: Set<string> }
const bases = new WeakMap<SharedFrom, Promise<Basis>>();

async function readBasis(storage: Storage, ownerGhii: string, name: string, from: SharedFrom, current: string | undefined): Promise<Basis> {
    const returns = await readVersionReturns(storage, ownerGhii, name);
    const version = from.version ? bare(from.version) : await versionAt(storage, ownerGhii, name, from, returns, current);
    const of = (version ? await storedVersion(storage, ownerGhii, name, version) : null)
        ?? (current ? await storedVersion(storage, ownerGhii, name, current) : null);
    return {
        version, shape: of?.shape ?? null, figures: from.version ? !!from.figures : !!of?.figures,
        cameBack: new Set(returns.filter(r => isAfter(r.at, from)).map(r => bare(r.contentHash))),
    };
}

/** What a share without a pin made at `at` records, when the package stands on `version`. */
export async function sharedFromVersion(storage: Storage, ownerGhii: string, name: string, at: string, version: string): Promise<SharedFrom> {
    const figures = !!(await storedVersion(storage, ownerGhii, name, version))?.figures;
    return { at, version, ...(figures ? { figures } : {}) };
}

/**
 * Does a share made at `from` open version `contentHash` of `ownerGhii`'s package `name`? `current` is the
 * version the package stands on, as the service recorded it. A version that is not stored answers true:
 * there is nothing to open, and the read answers that it is missing.
 */
export async function sharedVersionOpens(
    storage: Storage, ownerGhii: string, name: string, from: SharedFrom, current: string | undefined, contentHash: string,
): Promise<boolean> {
    const hash = bare(contentHash);
    const newest = current ? bare(current) : undefined;
    if (hash === newest) return true;
    let basis = bases.get(from);
    if (!basis) { basis = readBasis(storage, ownerGhii, name, from, newest); bases.set(from, basis); }
    const { version, shape, figures, cameBack } = await basis;
    if (hash === version || cameBack.has(hash)) return true;
    const asked = await storedVersion(storage, ownerGhii, name, hash);
    if (asked === undefined) return true;
    if (!asked) return false;
    if (asked.created > Date.parse(from.at)) return true;
    return !!shape && !addsTo(shape, asked.shape) && (asked.figures || !figures);
}
