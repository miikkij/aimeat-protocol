/**
 * @file src/services/dataproduct/data-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the owner's apps and data products connect: which app's data a product is made from
 *   (its origins), and which of the owner's own apps and products read it (its consumers). The one place
 *   that answers either question, so the app's page, the product's page, the MCP tools, the
 *   aimeat-datapackage library and the refusal of a changed shape all say the same.
 *
 *   NOTHING IS STATED FOR THIS LIST. Both directions are worked out from what is there for a reason of
 *   its own (Jouni, 2026-12-22):
 *   - AN ORIGIN: a product's source names a workspace, an app, a memory key, a file or an extension, and
 *     the app's data map says where the app keeps its data (services/data-map-record/app-places.ts). Several
 *     apps that keep data in one workspace are all origins of a product built from it.
 *   - A CONSUMER that is an app says in its data map which packages it reads (`reads`), with the table
 *     and the columns it depends on. One that is a product says so by a source of kind `datapackage`.
 *
 *   WHO IS TOLD. Only the owner's own account is read. The owner is told every product and its readers.
 *   Anybody else who may read an app's data map is told the public products alone, with no readers, and
 *   how many of the packages the app reads are not public, without their names (Jouni, 2026-12-22).
 *   Another account that reads a package shows as a share and a read count (./list-facts.ts).
 *
 *   WHAT IS GONE IS NOT NAMED. An app that no longer exists is neither an origin nor a reader, whatever
 *   record of it is left, and neither is a product with no definition and no published package.
 * @structure Consumer · Origin · AppDataProduct · ownDefinitions · consumersOf · dataLinks ·
 *   productsOfApp · publicReads · withUnseenReads · affectedBy
 * @usage const { origins, consumers } = await dataLinks(deps, ownerGhii);
 * @version-history
 *   v1.1.1 — 2026-12-22 — A deleted app or product leaves both lists; a reader who is not the owner gets the
 *     published package's title, never the definition's; publicReads hands back the rows it leaves out.
 *   v1.1.0 — 2026-12-22 — The other direction: origins, the products of one app, and what a reader who is
 *     not the owner is told. Renamed from consumers.ts.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { packageId } from '../datapackage-record/contract.js';
import { openPackage } from '../datapackage/store.js';
import { readTrustedVisibility } from '../datapackage/version-audience.js';
import { familyMatches, namesExtension, ownDataMaps, statedPlaces, type AppPlace } from '../data-map-record/app-places.js';
import type { DataMap, ReadsRow } from '../data-map-record/data-map-types.js';
import { aggregatedColumns, asDefinition, DATAPRODUCT_KEY_PREFIX, type DataProductDefinition, type ShapeChange, type SourceSpec } from '../dataproduct-record/definition.js';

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

/** One of the owner's apps or data products that a product's data comes from. */
export interface Origin {
    kind: 'app' | 'product';
    /** An app as "owner/name", a data product by its name. */
    ref: string;
    title?: string;
    /** The ids of the product's sources that come from it. */
    sources: string[];
}

/** A data product made from an app's data, as the app's own answer lists it. */
export interface AppDataProduct {
    name: string;
    title?: string;
    /** Who may read the package now; null while no version is published. */
    visibility: string | null;
    /** The owner's own apps and products that read it. Told to the owner only. */
    consumers?: Consumer[];
}

interface LinkDeps { storage: Storage; config: AimeatConfig }

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const texts = (v: unknown): string[] | undefined => {
    const out = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : [];
    return out.length ? out : undefined;
};
/** Does `o`, an account a source or a map row names, mean the account itself? Absent does. */
const isOwn = (o: string | undefined, ownerGhii: string): boolean => !o || o === ownerGhii || o === localAccountName(ownerGhii);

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

/** What the links of one account are worked out from: the data maps and names of the apps it has, and its definitions. */
interface Account { ownerGhii: string; maps: Map<string, DataMap>; defs: DataProductDefinition[]; names: Map<string, string>; exists: (appId: string) => boolean }

async function readAccount(storage: Storage, ownerGhii: string): Promise<Account> {
    const [stated, defs, { apps, total }] = await Promise.all([
        ownDataMaps(storage, ownerGhii), ownDefinitions(storage, ownerGhii),
        storage.listApps({ ownerGaii: ownerGhii, viewerGhii: ownerGhii, limit: 1000 }),
    ]);
    // A map can outlive its app. An account with more apps than one listing holds keeps every map.
    const there = new Set(apps.map(a => appDataMapId(a.filename)));
    const exists = (appId: string) => total > apps.length || there.has(appId);
    return {
        ownerGhii, defs, exists,
        maps: new Map([...stated].filter(([appId]) => exists(appId))),
        names: new Map(apps.flatMap(a => (a.manifest?.name ? [[appDataMapId(a.filename), a.manifest.name] as const] : []))),
    };
}

/** One of the account's apps, as a link names it. */
const appLink = (account: Account, appId: string): { kind: 'app'; ref: string; title?: string } => {
    const title = account.names.get(appId);
    return { kind: 'app', ref: `${localAccountName(account.ownerGhii)}/${appId}`, ...(title ? { title } : {}) };
};

/** Every own consumer, by the name of the package of this account it reads. */
function consumersIn(account: Account): Map<string, Consumer[]> {
    const { ownerGhii, maps, defs } = account;
    const out = new Map<string, Consumer[]>();
    const add = (name: string, c: Consumer) => { out.set(name, [...(out.get(name) ?? []), c]); };
    for (const [appId, map] of maps) {
        for (const r of (Array.isArray(map.reads) ? map.reads : []) as unknown[]) {
            const row = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
            const name = text(row.package);
            if (!name || !isOwn(text(row.owner), ownerGhii)) continue;
            const resource = text(row.resource); const fields = texts(row.fields); const what = text(row.what);
            add(name, { ...appLink(account, appId), ...(resource ? { resource } : {}), ...(fields ? { fields } : {}), ...(what ? { what } : {}) });
        }
    }
    for (const def of defs) {
        for (const s of def.sources) {
            if (s.kind !== 'datapackage' || !s.name || !isOwn(s.owner, ownerGhii)) continue;
            const fields = fieldsOfSource(def, s);
            add(s.name, { kind: 'product', ref: def.name, ...(def.title ? { title: def.title } : {}), ...(s.resource ? { resource: s.resource } : {}), ...(fields ? { fields } : {}) });
        }
    }
    return out;
}

/** The owner's own apps and data products that read package `name`. */
export async function consumersOf(deps: { storage: Storage }, ownerGhii: string, name: string): Promise<Consumer[]> {
    return consumersIn(await readAccount(deps.storage, ownerGhii)).get(name) ?? [];
}

/** The key of a file source in the owner's own storage, or undefined for another account's file. */
function ownFileKey(ref: string, ownerGhii: string): string | undefined {
    if (ref.startsWith(`${ownerGhii}/`)) return ref.slice(ownerGhii.length + 1);
    return ref.includes('@') ? undefined : ref;
}

/** Does this app keep the data this source reads? */
function isFromApp(s: SourceSpec, ownerGhii: string, app: { appId: string; map: DataMap | undefined; places: AppPlace[] }): boolean {
    const keeps = (where: string, key: string | undefined) => !!key && (Array.isArray(app.map?.held) ? app.map.held : [])
        .some(r => typeof r?.where === 'string' && r.where.startsWith(where) && familyMatches(r.what, key));
    switch (s.kind) {
        case 'records': return app.places.some(p => p.workspaceId === s.ws && p.organismId === s.organism_id?.toLowerCase());
        case 'app': return appDataMapId(s.app!.slice(s.app!.indexOf('/') + 1)) === app.appId;
        case 'memory': return isOwn(s.owner, ownerGhii) && keeps('owner-memory', s.key);
        case 'file': return keeps('file-storage', ownFileKey(s.key!, ownerGhii));
        case 'extension': return !!app.map && namesExtension(app.map, s.ext!);
        default: return false;
    }
}

/**
 * Every link of one account: for each of its data products, the apps and products its data comes from
 * and, for each package, the apps and products that read it. Four listings, whatever their number, and
 * one look at each package a product is built from that has no definition of its own.
 */
export async function dataLinks(deps: LinkDeps, ownerGhii: string): Promise<{ origins: Map<string, Origin[]>; consumers: Map<string, Consumer[]> }> {
    const account = await readAccount(deps.storage, ownerGhii);
    const { maps, defs } = account;
    const places = await statedPlaces(deps.storage, ownerGhii, maps);
    const titles = new Map(defs.map(d => [d.name, d.title]));
    const appIds = [...new Set([...maps.keys(), ...places.keys()])].filter(account.exists);
    const published = new Map<string, boolean>();
    /** A source product that is there: one with a definition, or a package published without one. */
    const productExists = async (name: string): Promise<boolean> => {
        if (titles.has(name)) return true;
        if (!published.has(name)) published.set(name, await readTrustedVisibility(deps, ownerGhii, name) !== undefined);
        return published.get(name)!;
    };
    const origins = new Map<string, Origin[]>();
    for (const def of defs) {
        const found = new Map<string, Origin>();
        const add = (o: Omit<Origin, 'sources'>, source: string) => {
            const id = `${o.kind}:${o.ref}`;
            const at = found.get(id) ?? { ...o, sources: [] };
            at.sources.push(source);
            found.set(id, at);
        };
        for (const s of def.sources) {
            if (s.kind === 'datapackage') {
                if (s.name && isOwn(s.owner, ownerGhii) && await productExists(s.name)) add({ kind: 'product', ref: s.name, ...(titles.get(s.name) ? { title: titles.get(s.name)! } : {}) }, s.id);
                continue;
            }
            // An app source names its app, with or without a data map of it.
            const named = s.kind === 'app' ? [appDataMapId(s.app!.slice(s.app!.indexOf('/') + 1))].filter(account.exists) : appIds;
            for (const appId of named) {
                if (isFromApp(s, ownerGhii, { appId, map: maps.get(appId), places: places.get(appId) ?? [] })) add(appLink(account, appId), s.id);
            }
        }
        if (found.size) origins.set(def.name, [...found.values()]);
    }
    return { origins, consumers: consumersIn(account) };
}

/**
 * The data products made from one app's data. `forOwner` lists every one with its readers; without it
 * the ones anyone may open alone, with no reader and with the title the published package has: a
 * definition's own title can be one the owner has not published yet.
 */
export async function productsOfApp(deps: LinkDeps, ownerGhii: string, appId: string, map: DataMap | null, forOwner: boolean): Promise<AppDataProduct[]> {
    const defs = await ownDefinitions(deps.storage, ownerGhii);
    if (!defs.length) return [];
    const app = { appId, map: map ?? undefined, places: (await statedPlaces(deps.storage, ownerGhii, new Map(map ? [[appId, map]] : []))).get(appId) ?? [] };
    const consumers = forOwner ? consumersIn(await readAccount(deps.storage, ownerGhii)) : null;
    const out: AppDataProduct[] = [];
    for (const def of defs.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!def.sources.some(s => isFromApp(s, ownerGhii, app))) continue;
        if (!consumers) {
            const open = await openPackage(deps, packageId(localAccountName(ownerGhii), def.name), deps.config.nodeId, null);
            if (open?.openToAnyone) out.push({ name: def.name, ...(open.descriptor.title ? { title: open.descriptor.title } : {}), visibility: 'public' });
            continue;
        }
        const visibility = await readTrustedVisibility(deps, ownerGhii, def.name) ?? null;
        out.push({ name: def.name, ...(def.title ? { title: def.title } : {}), visibility, consumers: consumers.get(def.name) ?? [] });
    }
    return out;
}

/** The most packages one read of somebody else's map looks up; a row past them counts as not public. */
const MAX_PACKAGES_LOOKED_UP = 50;

/**
 * An app's `reads` as a reader without the right to the owner's data products is told them: the rows of
 * public packages, and how many other packages it reads. A row that names no package says nothing about
 * one, so it counts too. `unseen` is the rows left out, for a write that has to keep them.
 */
export async function publicReads(deps: LinkDeps, ownerGhii: string, reads: unknown[]): Promise<{ reads: ReadsRow[]; notPublic: number; unseen: ReadsRow[] }> {
    const isPublic = new Map<string, boolean>();
    const shown: ReadsRow[] = [];
    const unseen: ReadsRow[] = [];
    const hidden = new Set<string>();
    for (const [i, r] of reads.entries()) {
        const row = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
        const name = text(row.package);
        const by = text(row.owner);
        const from = isOwn(by, ownerGhii) ? ownerGhii : by!.includes('@') ? by! : `${by}@${deps.config.nodeId}`;
        const id = name ? `${from}/${name}` : `row ${i}`;
        if (name && !isPublic.has(id)) isPublic.set(id, isPublic.size < MAX_PACKAGES_LOOKED_UP && await readTrustedVisibility(deps, from, name) === 'public');
        if (isPublic.get(id)) shown.push(r as ReadsRow); else { hidden.add(id); unseen.push(r as ReadsRow); }
    }
    return { reads: shown, notPublic: hidden.size, unseen };
}

/** What makes two `reads` rows the same one: the package, its owner and the table, or the words of a row that names none. */
const readsRowKey = (r: unknown, ownerGhii: string): string => {
    const row = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const name = text(row.package);
    const by = text(row.owner);
    // The owner's own row may name the owner or leave it out; a name of another node stays whole.
    return JSON.stringify(name ? [isOwn(by, ownerGhii) ? '' : localAccountName(by!), name, text(row.resource) ?? ''] : [text(row.what) ?? '']);
};

/**
 * The `reads` to store when the writer was not shown every row of the map it replaces: what it sent, and
 * the rows it was not shown. Without them, reading the map and sending it back would delete rows
 * the writer never saw.
 */
export async function withUnseenReads(deps: LinkDeps, ownerGhii: string, before: unknown[], sent: ReadsRow[]): Promise<ReadsRow[]> {
    if (!before.length) return sent;
    const named = new Set(sent.map(r => readsRowKey(r, ownerGhii)));
    return [...sent, ...(await publicReads(deps, ownerGhii, before)).unseen.filter(r => !named.has(readsRowKey(r, ownerGhii)))];
}

/** The consumers one of these changes reaches: the ones that name what changes, and the ones that did not say what they read. */
export function affectedBy(consumers: Consumer[], changes: ShapeChange[]): Consumer[] {
    return consumers.filter(c => changes.some(ch => {
        if (c.resource && ch.table && c.resource !== ch.table) return false;
        const column = ch.published_as ?? ch.column;
        return !column || !c.fields || c.fields.includes(column);
    }));
}
