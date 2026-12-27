/**
 * @file src/services/datapackage/search.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The search of a package's rows on every surface but the OData feed itself: the rows
 *   endpoint, aimeat_datapackage_export, the extension capability and the browser library. The caller
 *   names a period (`from`, `to`), conditions (`filter`), an order (`orderby`), columns (`select`) and
 *   a window (`offset`, `limit`). The conditions are the ones of the OData feed (./odata.ts), so there
 *   is one search and not two.
 *
 *   A PERIOD needs the table's time column, which the publisher states (./content.ts). Both days are
 *   included, and the day of a cell is the one it names.
 *
 *   WHAT IS NOT UNDERSTOOD IS REFUSED: a search option this file does not know, a column the table does
 *   not have, a value that does not fit its column, a period on a table with no time column. Ignored, it
 *   would give more rows than were asked for and look like an answer.
 * @structure SEARCH_OPTIONS · unknownSearchOptions(keys) · parseRowSearch(search, schema, timeColumn) ·
 *   readRows(deps, ref, nodeId, resource, search, reader) · SearchRefused
 * @usage
 *   const page = await readRows(store, ref, nodeId, 'rows', { from: '2026-12-01', filter: 'open gt 10' }, reader);
 *   if (page && 'refused' in page) return res.status(400)...
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: period, conditions and order for the rows of a data product.
 *     readRows moved here from ./store.ts, which keeps the unwindowed readAllRows.
 */
import { columnsByName, ROW_KEY, parseFilter, parseOrderby, parseSelect, searchRows, type ParsedQuery } from '../datapackage-record/odata.js';
import type { TableSchema } from '../datapackage-record/contract.js';
import { readAllRows, type StoreDeps } from './store.js';
import type { DatapackageReader } from '../datapackage-record/audience.js';

/** Every option of a row search. */
export const SEARCH_OPTIONS = ['from', 'to', 'filter', 'orderby', 'select', 'offset', 'limit'] as const;

export interface RowSearch {
    /** The first day of the period, YYYY-MM-DD, included. */
    from?: string;
    /** The last day of the period, YYYY-MM-DD, included. */
    to?: string;
    /** `severity eq 'high' and open gt 10`, contains(name,'x'), contains(tolower(name),'x'). */
    filter?: string;
    /** `date desc, name`. */
    orderby?: string;
    select?: string[];
    offset?: number;
    limit?: number;
}

/** A search the node does not run, and the sentence that names what to change. */
export interface SearchRefused { refused: string }

export interface RowPage {
    rows: Array<Record<string, unknown>>;
    /** Rows that pass the search, before the window. */
    total: number;
    schema: TableSchema;
}

/** The options among `keys` that no search has, as a sentence, or null when every one is known. */
export function unknownSearchOptions(keys: Iterable<string>, alsoAllowed: readonly string[] = []): string | null {
    const known = new Set<string>([...SEARCH_OPTIONS, ...alsoAllowed]);
    const unknown = [...keys].filter(k => !known.has(k));
    if (!unknown.length) return null;
    return `Unknown search option: ${unknown.slice(0, 5).join(', ')}. This search reads ${SEARCH_OPTIONS.join(', ')}. `
        + 'A condition goes into filter, such as filter=severity eq \'high\'. '
        + 'An unknown option is refused, because an ignored one would return more rows than you asked for.';
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: string): boolean => DAY.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

/** The search as the query the OData feed runs, or why it is refused. */
export function parseRowSearch(search: RowSearch, schema: TableSchema, timeColumn: string | undefined): ParsedQuery | SearchRefused {
    // The feed's own row key is no column of the table.
    const names = columnsByName(schema);
    if (!schema.fields.some(f => f.name === ROW_KEY)) names.delete(ROW_KEY);
    const out: ParsedQuery = { skip: Math.max(0, search.offset ?? 0), top: Math.min(Math.max(1, search.limit ?? 500), 5000), filters: [], orderby: [], count: true };
    for (const [option, day] of [['from', search.from], ['to', search.to]] as const) {
        if (day === undefined || day === '') continue;
        if (typeof day !== 'string' || !isDay(day)) return { refused: `${option} is a day, YYYY-MM-DD, got "${String(day).slice(0, 40)}".` };
        if (!timeColumn) {
            return { refused: `${option} needs a time column, and this table states none. Its publisher names one in the content of the data product; until then use filter on a date column.` };
        }
        out.filters.push({ field: timeColumn, op: option === 'from' ? 'ge' : 'le', value: day, day: true });
    }
    if (search.from && search.to && search.from > search.to) return { refused: `from (${search.from}) is after to (${search.to}).` };
    if (search.filter?.trim()) {
        const got = parseFilter(search.filter, schema, 'filter', names);
        if (!got.ok) return { refused: got.message };
        out.filters.push(...got.value);
    }
    if (search.orderby?.trim()) {
        const got = parseOrderby(search.orderby, names, 'orderby');
        if (!got.ok) return { refused: got.message };
        out.orderby = got.value;
    }
    if (search.select?.length) {
        const got = parseSelect(search.select, names, 'select');
        if (!got.ok) return { refused: got.message };
        out.select = got.value;
    }
    return out;
}

/**
 * The rows of one resource that pass the search, one window of them (500 unless `limit` says, 5 000 at
 * most). Null when this reader cannot open the package or it has no such resource.
 */
export async function readRows(
    deps: StoreDeps, ref: string, nodeId: string, resource: string, search: RowSearch = {}, reader?: DatapackageReader | null,
): Promise<RowPage | SearchRefused | null> {
    const all = await readAllRows(deps, ref, nodeId, resource, reader);
    if (!all) return null;
    const q = parseRowSearch(search, all.schema, all.timeColumn);
    if ('refused' in q) return q;
    const page = searchRows(all.rows, q, all.schema);
    if (!q.select) return { rows: page.rows, total: page.matched, schema: all.schema };
    const keep = new Set(q.select);
    return {
        rows: page.rows.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k)))),
        total: page.matched,
        schema: { ...all.schema, fields: all.schema.fields.filter(f => keep.has(f.name)) },
    };
}
