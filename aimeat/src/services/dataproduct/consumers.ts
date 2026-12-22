/**
 * @file src/services/dataproduct/consumers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of the owner's own apps and data products read a data package, so the owner sees
 *   what a change would break before it does.
 *
 *   AN APP says so in its data map: `reads`, one entry per data package it reads, with the table and
 *   the columns it depends on (services/data-map/data-map-types.ts DataMapRead). A DATA PRODUCT says so
 *   by its own definition: a source of kind `datapackage`.
 *
 *   ONLY THE OWNER'S OWN ACCOUNT is read, in one listing of its data maps and one of its definitions.
 *   Another account that reads the package shows as a share and a read count (./list-facts.ts); what
 *   its apps are is that account's own matter, and this list is told to the owner only: it is on the
 *   owner's answers and never in the words a reader of the package sees.
 * @structure Consumer · ownDefinitions · consumersByPackage · consumersOf · affectedBy
 * @usage const readers = await consumersOf(deps, ownerGhii, 'security-status');
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { DATA_MAP_SPEC, type DataMap } from '../data-map/data-map-types.js';
import { aggregatedColumns, asDefinition, DATAPRODUCT_KEY_PREFIX, type DataProductDefinition, type ShapeChange, type SourceSpec } from './definition.js';

/** One of the owner's apps or data products that reads a package. */
export interface Consumer {
    kind: 'app' | 'product';
    /** An app as "owner/name", a data product by its name. */
    ref: string;
    title?: string;
    /** The table it reads; absent: it did not say, so any of them. */
    resource?: string;
    /** The columns it depends on; absent: it did not say, so any of them. */
    fields?: string[];
    /** What it uses the data for, in the app's own words. */
    what?: string;
}

const DATAMAP_KEY = /^apps\.(.+)\.datamap$/;
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const texts = (v: unknown): string[] | undefined => {
    const out = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : [];
    return out.length ? out : undefined;
};

/** The columns of another package that a source hands on, or undefined for all of them. */
function fieldsOfSource(def: DataProductDefinition, s: SourceSpec): string[] | undefined {
    if (Array.isArray(s.columns)) return s.columns;
    if (s.columns) return [...new Set(Object.values(s.columns).map(p => p.split('.')[0]!))];
    const mapped = (def.columns ?? []).filter(c => c.source === s.id && c.include !== false).map(c => c.from);
    if (mapped.length) return [...new Set(mapped)];
    // The summaries of a product with one source name that source's own columns.
    const read = def.sources.length === 1 ? aggregatedColumns(def) : undefined;
    return read?.size ? [...read] : undefined;
}

/** The data product definitions of one account, the one listing of them. */
export async function ownDefinitions(storage: Storage, ownerGhii: string): Promise<DataProductDefinition[]> {
    const records = await storage.listMemory(ownerGhii, { prefix: DATAPRODUCT_KEY_PREFIX });
    return records.map(r => asDefinition(r.value)).filter((d): d is DataProductDefinition => !!d);
}

/** Every own consumer, by the name of the package of this account it reads. */
export async function consumersByPackage(deps: { storage: Storage }, ownerGhii: string): Promise<Map<string, Consumer[]>> {
    const owner = localAccountName(ownerGhii);
    const out = new Map<string, Consumer[]>();
    const add = (name: string, c: Consumer) => { out.set(name, [...(out.get(name) ?? []), c]); };
    const mine = (o: string | undefined) => !o || o === owner || o === ownerGhii;
    const [maps, defs] = await Promise.all([
        deps.storage.listMemory(ownerGhii, { prefix: 'apps.', tags: ['datamap'] }),
        ownDefinitions(deps.storage, ownerGhii),
    ]);
    for (const rec of maps) {
        const appId = DATAMAP_KEY.exec(rec.key)?.[1];
        const map = rec.value as Partial<DataMap> | null;
        if (!appId || map?.spec !== DATA_MAP_SPEC || !Array.isArray(map.reads)) continue;
        for (const r of map.reads as unknown[]) {
            const row = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
            const name = text(row.package);
            if (!name || !mine(text(row.owner))) continue;
            const resource = text(row.resource); const fields = texts(row.fields); const what = text(row.what);
            add(name, { kind: 'app', ref: `${owner}/${appId}`, ...(resource ? { resource } : {}), ...(fields ? { fields } : {}), ...(what ? { what } : {}) });
        }
    }
    for (const def of defs) {
        for (const s of def.sources) {
            if (s.kind !== 'datapackage' || !s.name || !mine(s.owner)) continue;
            const fields = fieldsOfSource(def, s);
            add(s.name, { kind: 'product', ref: def.name, ...(def.title ? { title: def.title } : {}), ...(s.resource ? { resource: s.resource } : {}), ...(fields ? { fields } : {}) });
        }
    }
    return out;
}

/** The owner's own apps and data products that read package `name`. */
export async function consumersOf(deps: { storage: Storage }, ownerGhii: string, name: string): Promise<Consumer[]> {
    return (await consumersByPackage(deps, ownerGhii)).get(name) ?? [];
}

/** The consumers one of these changes reaches: the ones that name what changes, and the ones that did not say what they read. */
export function affectedBy(consumers: Consumer[], changes: ShapeChange[]): Consumer[] {
    return consumers.filter(c => changes.some(ch => {
        if (c.resource && ch.table && c.resource !== ch.table) return false;
        const column = ch.published_as ?? ch.column;
        return !column || !c.fields || c.fields.includes(column);
    }));
}
