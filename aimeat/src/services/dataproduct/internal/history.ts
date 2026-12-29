/**
 * @file src/services/dataproduct/internal/history.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The history a data product collects (`history: { keep_months, column }`): each run adds
 *   the rows of the current state to a time series, marked with the day of the run.
 *
 *   THE HISTORY IS IN THE PACKAGE'S OWN VERSION. A run reads the rows of the version before it, takes
 *   out the ones of today and the ones older than the keeping time, and adds today's. So there is no
 *   second store: the audience, the labels, a share, a withdrawal and the deletion of an account reach
 *   the history as they reach every row of the package.
 *
 *   ONE STATE PER DAY. A later run of the same day replaces the day's rows. The day is the one in the
 *   schedule's time zone, else the owner's, else the node's.
 *
 *   A DAY IS NEVER LOST TO ANOTHER RUN. Runs of one product wait for each other in this process, and
 *   the publish names the version its rows were built on, so a version another process published in
 *   between is refused and the run builds again on that one (../datapackage/store.ts expectCurrent).
 *
 *   PERSONAL DATA. The history also keeps what the source later deletes, so a product with a personal
 *   column is defined only when the owner confirms it (`confirm_personal`); an app does not confirm its
 *   own. A lowest, highest, summed or average value of a personal column is one too; a count is not. The
 *   confirmation is for the source column and the keeping time it was asked about: another source column
 *   under the same name, or a longer time, asks again. A run never stops for it: one that meets a column
 *   nobody confirmed publishes, warns and tells the owner (./unconfirmed-personal.ts; Jouni, 2026-12-29). A
 *   column taken out of the product leaves the earlier days too.
 *
 *   AN EARLIER DAY KEEPS THE AUDIENCE IT WAS READ UNDER. A source opened later says nothing of the rows
 *   it gave before: an extension's action may read another item, and an app's private record may be
 *   deleted from under its prefix. So the narrowest audience of any day holds, and a personal column of
 *   an earlier day stays personal. Both are on the package's own record, written with the version
 *   (../datapackage/audience-record.ts HistoryOrigin), so they outlive the product's definition.
 *
 *   FROM ROWS TO FIGURES THE HISTORY STARTS AGAIN (Jouni, 2026-12-29). A product that now publishes figures
 *   (`aggregate`) does not go on from a version with rows: its earlier days would put the rows beside the
 *   figures. Its `since` is the run that made the change, and nothing of the days left out, their audience,
 *   personal columns and labels, is carried on. Those days stay in the versions before it. In every other
 *   change, from figures to rows too, the history goes on.
 *
 *   EARLIER VERSIONS. Every version has the whole history, so the versions since the collecting began
 *   are kept to the newest HISTORY_VERSIONS; the ones from before it, and one a share pins, stay.
 * @structure HISTORY_VERSIONS · columnTaken · unconfirmedPersonal · personalRefusal · dayIn · markDay · historyBase ·
 *   cutoffDay · mergeHistory · historyTooLarge · nextState · pruneHistory · oneAtATime
 * @usage
 *   const base = await historyBase(deps, ownerGhii, def);
 *   const merged = mergeHistory(base, markDay(resources, column, day), def.history, day);
 * @version-history
 *   2026-12-29 — unconfirmedPersonal: a run warns about a personal column nobody confirmed and does not stop
 *     (Jouni, 2026-12-29).
 *   2026-12-29 — A product that turns from rows to figures starts its history again (historyBase `daysIn`; security
 *     review portion 90, A-1; Jouni, 2026-12-29).
 *   2026-12-29 — A sum and an average of a personal column are asked about (security review portion 90, A-4;
 *     Jouni, 2026-12-29).
 *   2026-12-29 — historyBase goes on from the version the last run recorded, not from the newest one that
 *     says it has a history (security review portion 90, A-3). It asks the owner also about a personal
 *     column that came through another package of theirs or straight from a memory record (A-5).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { createHash } from 'node:crypto';
import type { PackageContent, TableSchema, SchemaField, Descriptor } from '../../datapackage-record/contract.js';
import { bare, descriptorKey, resourceKey } from '../../datapackage-record/contract.js';
import { fits, fromCsv, inferSchema, toCsv } from '../../datapackage/table.js';
import { trustedAudienceOf, type HistoryOrigin, type PersonalColumn } from '../../datapackage-record/audience-record.js';
import { readPointer } from '../../datapackage/version-audience.js';
import { versionLabelSources } from '../../datapackage-record/source-labels.js';
import { pruneOldVersions } from '../../datapackage/retention.js';
import type { ContentLabelTarget } from '../../../storage/interface.js';
import { stableStringify } from '../../../utils/stable-json.js';
import { DataProductError, type DataProductDefinition, type HistorySpec, type SourceSpec } from '../../dataproduct-record/definition.js';
import { audienceFits, narrowest, type SourceDeps } from './source-common.js';
import type { Combined } from './combine.js';
import { figuresOverRows } from './earlier-rows.js';

type Row = Record<string, unknown>;
type Resource = Combined['resources'][number];

/** How many versions with a history a package keeps, the current one included. */
export const HISTORY_VERSIONS = 10;

/** The refusal when a table has a column of the name the history writes its day in. */
export function columnTaken(spec: HistorySpec, resources: Resource[]): DataProductError | undefined {
    const taken = resources.find(r => (r.schema === 'infer' ? inferSchema(r.rows) : r.schema).fields.some(f => f.name === spec.column));
    return taken && new DataProductError('HISTORY_COLUMN_TAKEN',
        `The history writes the day of each state in the column "${spec.column}", and the table "${taken.name}" has a column of that name. Give history.column another name.`,
        400, undefined, { column: spec.column });
}

/** Where a source column comes from: all that says which rows the source reads, and the path of the value in a row. */
function originOf(spec: SourceSpec | undefined, from: string): string {
    if (!spec) return from;
    const { id, resource_name, columns, ...reads } = spec;
    void id; void resource_name;
    const path = columns && !Array.isArray(columns) ? columns[from] ?? from : from;
    return `${spec.kind}:${createHash('sha256').update(stableStringify(reads)).digest('hex').slice(0, 16)}#${path}`;
}

/** The measures that say how many rows or values there are, and no value itself. */
const COUNTS: ReadonlySet<string> = new Set(['count', 'count_distinct']);

/**
 * The columns of the published tables that show these columns: as they are, or through a summary that shows a
 * value. A sum and an average are such a summary, because of one row they are that row's value (Jouni, 2026-12-29).
 */
function publishedColumns<T extends { name: string }>(def: Pick<DataProductDefinition, 'aggregate'>, columns: T[]): T[] {
    if (!def.aggregate?.length) return columns;
    const shownAs = (column: string | undefined, name: string) => columns.filter(p => p.name === column).map(p => ({ ...p, name }));
    return def.aggregate.flatMap(a => [
        ...a.by.flatMap(b => shownAs(b.column, b.name)),
        ...a.measures.filter(m => !COUNTS.has(m.fn)).flatMap(m => shownAs(m.column, m.name)),
    ]);
}

/** The output columns of a build that show personal data, with where each is from: the ones a history asks the owner about. */
export function personalOutputs(
    def: Pick<DataProductDefinition, 'sources' | 'columns' | 'aggregate'>, { personalIncluded, personalShown }: Pick<Combined, 'personalIncluded' | 'personalShown'>,
): PersonalColumn[] {
    // An included column goes by the name the mapping gives it, as the confirmations the definitions keep name it.
    const included = (def.columns ?? []).filter(c => personalIncluded.includes(`${c.source}.${c.from}`)).map(c => ({ name: c.name ?? c.from, source: c.source, from: c.from }));
    return publishedColumns(def, [...included, ...personalShown.filter(c => !personalIncluded.includes(`${c.source}.${c.from}`))])
        .map(c => ({ name: c.name, from: originOf(def.sources.find(s => s.id === c.source), c.from) }));
}

/** The names in the published tables of the columns with personal data, an earlier day's of a history included: what the package's record keeps. */
export function personalNames(def: Pick<DataProductDefinition, 'aggregate'>, { personalShown }: Pick<Combined, 'personalShown'>, state: HistoryOrigin | undefined): string[] {
    return [...new Set([...publishedColumns(def, personalShown), ...(state?.personal ?? [])].map(c => c.name))];
}

/** A column that passed because its source leaves it to the definition (combine.ts `knownPersonal`): a public product does not ask about it. */
export const passedAsKnown = (c: PersonalColumn): boolean => /^(datapackage|memory):/.test(c.from);

const samePersonal = (a: PersonalColumn, b: PersonalColumn): boolean => a.name === b.name && a.from === b.from;
const namesOf = (columns: PersonalColumn[]): string[] => [...new Set(columns.map(c => c.name))];

/** The owner's confirmation of a history with these personal columns, as the definition keeps it. */
export function confirmationOf(spec: HistorySpec, by: string, at: string, columns: PersonalColumn[]): NonNullable<HistorySpec['confirmed']> {
    return { by, at, keep_months: spec.keep_months, columns: namesOf(columns), origins: columns };
}

/** The names of the personal columns the history keeps and the owner has not confirmed. */
export function unconfirmedPersonal(spec: HistorySpec, columns: PersonalColumn[]): string[] {
    const given = spec.confirm_personal ? spec.confirmed : undefined;
    return namesOf(given && spec.keep_months <= given.keep_months ? columns.filter(c => !given.origins.some(o => samePersonal(o, c))) : columns);
}

/**
 * The refusal of a definition whose history would keep personal data the owner has not confirmed. Asked when a
 * definition is made or a draft previewed, never by a run (./unconfirmed-personal.ts). `mayConfirm`: this
 * definition is being made by the owner or an agent of theirs, so its own `confirm_personal` is the word.
 */
export function personalRefusal(spec: HistorySpec, columns: PersonalColumn[], mayConfirm: boolean): DataProductError | undefined {
    const open = unconfirmedPersonal(spec, columns);
    if (!open.length || (spec.confirm_personal && mayConfirm)) return undefined;
    return new DataProductError('HISTORY_PERSONAL_DATA',
        `Personal data: ${open.join(', ')}. A history keeps also what is deleted from the source later, so the owner confirms it first. `
        + 'A figure counts too: a sum or an average of few rows can be one person\'s own value. '
        + 'Nothing was written, and readers keep the last version. Leave those columns out, publish a count in place of the figure, turn the history off, or, when the owner agrees, define it again with history.confirm_personal: true.', 409,
        undefined, { columns: open });
}

/** The calendar day of `at` in a time zone, YYYY-MM-DD. */
export const dayIn = (at: Date, timeZone: string): string =>
    // eslint-disable-next-line aimeat/no-raw-locale-format -- a day key in the product's own zone, not a display
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

const dayField = (column: string): SchemaField => ({ name: column, type: 'date', description: 'The day this state is from.' });

/** The tables with the day of the run as their first column. */
export function markDay(resources: Resource[], column: string, day: string): Resource[] {
    return resources.map(r => {
        const schema: TableSchema = r.schema === 'infer' ? inferSchema(r.rows) : r.schema;
        return {
            ...r, rows: r.rows.map(row => ({ [column]: day, ...row })),
            schema: { ...schema, fields: [dayField(column), ...schema.fields] },
            // A primary key names one row of one state, and the history has one per day.
            ...(schema.primaryKey?.length ? { schema: { fields: [dayField(column), ...schema.fields], primaryKey: [column, ...schema.primaryKey] } } : {}),
            ...(r.schema === 'infer' ? { inferred: schema.fields.map(f => f.name) } : {}),
        };
    });
}

/** The version whose rows the next one goes on from. */
export interface HistoryBase {
    version: string;
    column: string;
    since: string;
    tables: Map<string, { schema: TableSchema; rows: Row[] }>;
    /** The labels the version keeps of the items its rows were copied from. */
    labelSources: ContentLabelTarget[];
    /** What its days were made of. */
    state: HistoryOrigin;
}

/**
 * The version the history goes on from: the one the last run recorded, which may be stored only while the
 * owner is asked about a public version. The version the package stands on is the base when that one is not
 * there (a refused write was taken back) or none is recorded. Null when the history starts now. `current`
 * is the version the package stands on, which the publish must still find there.
 *
 * A history of figures does not go on from a version with rows: it starts now, and `daysIn` names that
 * version, which keeps the days. One version has rows only or figures only (./combine.ts), so this is asked
 * of the version and holds for each of its tables.
 */
export async function historyBase(
    deps: SourceDeps, ownerGhii: string, def: DataProductDefinition,
): Promise<{ base: HistoryBase | null; current?: string; daysIn?: string }> {
    const trusted = await trustedAudienceOf(deps.storage, deps.config.nodeId, ownerGhii, def.name, await readPointer(deps, ownerGhii, def.name));
    let last: { hash: string; descriptor: Descriptor; content: PackageContent } | null = null;
    for (const hash of new Set([trusted.history?.version, trusted.current].filter((h): h is string => !!h).map(bare))) {
        const file = await deps.storage.getStorageFile(ownerGhii, descriptorKey(def.name, hash));
        if (!file) continue;
        const descriptor = JSON.parse(file.data.toString('utf8')) as Descriptor;
        const content = descriptor.aimeat.content;
        if (content?.history && content.timeColumn) { last = { hash, descriptor, content }; break; }
    }
    const current = trusted.current ? { current: trusted.current } : {};
    if (!last) return { base: null, ...current };
    const { hash: version, descriptor, content } = last;
    if (figuresOverRows(def, descriptor.aimeat.transformations)) return { base: null, daysIn: version, ...current };
    const tables: HistoryBase['tables'] = new Map();
    for (const r of descriptor.resources) {
        const file = await deps.storage.getStorageFile(ownerGhii, resourceKey(def.name, version, r.name));
        // A run that went on without them would publish a history with its earlier days gone.
        if (!file) throw new DataProductError('HISTORY_UNREADABLE', `The rows of "${r.name}" in the version before this one are not in storage, so its history cannot be continued. Nothing was written.`, 409);
        tables.set(r.name, { schema: r.schema, rows: fromCsv(file.data, r.schema) });
    }
    return {
        base: {
            version,
            // The service writes the record with the version. Without one nothing is known of the days: they
            // are the owner's, and every column of theirs may be personal.
            state: trusted.history ?? { audience: 'private',
                personal: [...tables.values()].flatMap(t => t.schema.fields.filter(f => f.name !== content.timeColumn).map(f => ({ name: f.name, from: 'unknown' }))) },
            column: content.timeColumn!, since: content.history!.since, tables,
            labelSources: await versionLabelSources(deps.storage, ownerGhii, def.name, version),
        },
        ...current,
    };
}

/** The last day the keeping time leaves out: `months` calendar months before `day`. */
export function cutoffDay(day: string, months: number): string {
    const [y, m, d] = day.split('-').map(Number) as [number, number, number];
    const first = new Date(Date.UTC(y, m - 1 - months, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    first.setUTCDate(Math.min(d, last));
    return first.toISOString().slice(0, 10);
}

/**
 * Today's tables with the earlier days before them. An earlier row keeps the columns the product has now:
 * a new column is empty on it, a column taken out of the product is gone, and a value that does not fit
 * the column's type any more is empty.
 */
export function mergeHistory(base: HistoryBase | null, resources: Resource[], spec: HistorySpec, day: string): Resource[] {
    if (!base) return resources;
    const cutoff = cutoffDay(day, spec.keep_months);
    return resources.map(r => {
        const before = base.tables.get(r.name);
        if (!before || r.schema === 'infer') return r;
        const was = new Map(before.schema.fields.map(f => [f.name, f.type]));
        // A figure that is whole today may have had decimals: the column stays the wider number.
        const fields = r.schema.fields.map(f => (f.type === 'integer' && was.get(f.name) === 'number' ? { ...f, type: 'number' as const } : f));
        const kept = fields.filter(f => f.name !== spec.column && was.has(f.name));
        const earlier: Row[] = [];
        for (const row of before.rows) {
            const d = String(row[base.column] ?? '').slice(0, 10);
            if (!d || d <= cutoff || d === day) continue;
            const out: Row = { [spec.column]: d };
            let some = false;
            for (const f of fields) {
                if (f.name === spec.column) continue;
                const v = was.has(f.name) && fits(row[f.name], f.type) ? row[f.name] : null;
                out[f.name] = v;
                if (v !== null && v !== '') some = true;
            }
            // A row with none of its values left says nothing, unless it said nothing then too.
            if (some || (kept.length && Object.entries(row).every(([k, v]) => k === base.column || v === null))) earlier.push(out);
        }
        return { ...r, schema: { ...r.schema, fields }, rows: [...earlier, ...r.rows] };
    });
}

/** The refusal when a table of the history is over the size of one stored file, with what makes it smaller. */
export function historyTooLarge(deps: SourceDeps, resources: Resource[], spec: HistorySpec): DataProductError | undefined {
    const max = deps.config.storageMaxFileSizeMb * 1024 * 1024;
    for (const r of resources) {
        if (r.schema === 'infer') continue;
        const bytes = toCsv(r.rows, r.schema).length;
        if (bytes <= max) continue;
        return new DataProductError('HISTORY_TOO_LARGE',
            `The history of "${r.name}" is ${Math.ceil(bytes / 1048576)} MB with ${r.rows.length} rows, and one table holds ${deps.config.storageMaxFileSizeMb} MB. Nothing was written, and readers keep the last version. `
            + `Keep a shorter time (history.keep_months is ${spec.keep_months}), leave columns out, or publish figures with aggregate in place of the rows.`, 422,
            undefined, { table: r.name, mb: Math.ceil(bytes / 1048576), max: deps.config.storageMaxFileSizeMb });
    }
    return undefined;
}

/**
 * What the history is made of after this build: the narrowest audience any of its days was read under, and
 * the personal columns of every day. A personal column no table has any more is forgotten.
 */
export function nextState(
    base: HistoryBase | null, sources: Array<{ address: string; audience: string }>, personalNow: PersonalColumn[], resources: Resource[],
): HistoryOrigin {
    const columns = new Set(resources.flatMap(r => (r.schema === 'infer' ? [] : r.schema.fields.map(f => f.name))));
    let audience = base?.state.audience ?? 'public';
    let from = base?.state.from;
    for (const s of sources) {
        const next = narrowest([audience, s.audience]);
        if (next !== audience) { audience = next; from = s.address; }
    }
    const personal = [...(base?.state.personal ?? []), ...personalNow].filter(c => columns.has(c.name));
    return { audience, ...(from ? { from } : {}), personal: personal.filter((c, i) => personal.findIndex(o => samePersonal(o, c)) === i) };
}

/** The refusal when an earlier day was read under an audience narrower than the product's. */
export function audienceRefusal(visibility: string, state: HistoryOrigin): DataProductError | undefined {
    if (audienceFits(visibility, state.audience)) return undefined;
    return new DataProductError('AUDIENCE_WIDER_THAN_SOURCE',
        `The product's audience "${visibility}" is wider than its history allows: ${state.from ? `earlier days came from ${state.from}, which was` : 'its earlier days were'} "${state.audience}" when they were read. Choose that audience or a narrower one. `
        + 'To start the history again without those days, define the product with history null, run it once with accept_shape_change: true, and define the history again.', 409, undefined,
        { allowed: state.audience, source_audience: state.audience });
}

/** Remove the versions of the collecting time beyond HISTORY_VERSIONS, when the package stands on `contentHash`. */
export async function pruneHistory(deps: SourceDeps, ownerGhii: string, name: string, contentHash: string, since: string): Promise<string[]> {
    const trusted = await trustedAudienceOf(deps.storage, deps.config.nodeId, ownerGhii, name, await readPointer(deps, ownerGhii, name));
    if (!trusted.current || bare(trusted.current) !== bare(contentHash)) return [];
    return pruneOldVersions(deps, ownerGhii, name, { keep: HISTORY_VERSIONS, unit: 'versions' }, contentHash, { since: Date.parse(since) });
}

// process-local: a second process does not wait here; its publish is refused as VERSION_MOVED and builds again.
const queues = new Map<string, Promise<unknown>>();
/** Run `fn` after every earlier call with the same key has ended. */
export async function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const before = queues.get(key) ?? Promise.resolve();
    // The run before answers its own caller; this one only waits for its end.
    const mine = before.then(fn, fn);
    const settled = mine.then(() => undefined, () => undefined);
    queues.set(key, settled);
    try { return await mine; } finally { if (queues.get(key) === settled) queues.delete(key); }
}
