/**
 * @file src/services/dataproduct/datastore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Rows from a CKAN datastore: many open data portals (avoindata.suomi.fi among them) keep a
 *   file's rows in a table of their own and answer the ones a query asks for. A file past this node's
 *   size limit is still used a part at a time that way, because the publisher's server does the choosing.
 *   Eurostat's server does the same in its own way (./eurostat.ts), and the two are asked through here.
 *
 *   EVERY PAGE IS READ. The portal answers 100 rows when no limit is asked, and at most 32 000 at once, and
 *   says in `total` how many there are. An address with no `limit` of its own is therefore read page by
 *   page to the end, within the byte limit of a table file, or refused with the number of rows.
 * @structure isDatastoreSearch(url) · readDatastore(url, maxBytes) · surveyDatastore(url) · datastorePart(url, filter)
 * @usage const part = await datastorePart(file.datastore, "vuosi eq 2026");
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: a part of a file past the size limit).
 */
import { readBodyCapped } from '../../utils/read-capped.js';
import { safeFetch } from '../../utils/url-validator.js';
import type { FieldType } from '../datapackage-record/contract.js';
import { parseFilter } from '../datapackage-record/odata.js';
import { count, fileTooLarge, TableFileError, type TableSurvey } from '../table-file/contract.js';
import { totalsIn } from '../table-file/survey.js';
import { eurostatPart, isEurostatTable, surveyEurostat } from './eurostat.js';

const PAGE_ROWS = 32_000;
/** Rows read to show what the columns hold. A few hundred meet the values that add up other rows; three did not. */
const SURVEY_ROWS = 500;
const SHOWN_ROWS = 3;
const EXAMPLES = 12;
const PAGE_MS = 60_000;
const SURVEY_BYTES = 4 * 1024 * 1024;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});
interface Page { records: Json[]; total: number | null; fields: Array<{ id: string; type: string }>; bytes: number }

/** Whether the address asks a datastore for its rows and leaves the number of them open. */
export function isDatastoreSearch(url: string): boolean {
    if (!URL.canParse(url)) return false;
    const u = new URL(url);
    return /\/api\/(?:\d\/)?action\/datastore_search$/.test(u.pathname) && u.searchParams.has('resource_id') && !u.searchParams.has('limit') && !u.searchParams.has('offset');
}

/** One page, or null when it is past `maxBytes`. */
async function page(url: string, limit: number, offset: number, maxBytes: number): Promise<Page | null> {
    const u = new URL(url);
    u.searchParams.set('limit', String(limit));
    if (offset) u.searchParams.set('offset', String(offset));
    const res = await safeFetch(u.href, { method: 'GET', maxRedirects: 3, signal: AbortSignal.timeout(PAGE_MS), headers: { Accept: 'application/json' } });
    if (!res.ok || !res.body) throw new Error(`the datastore answered ${res.status}`);
    const bytes = await readBodyCapped(res, maxBytes);
    if (!bytes) return null;
    const r = obj(obj(JSON.parse(bytes.toString('utf8'))).result);
    if (!Array.isArray(r.records)) throw new Error('the datastore answered no rows');
    return {
        records: r.records.map(x => { const { _id, ...row } = obj(x); void _id; return row; }), total: typeof r.total === 'number' ? r.total : null,
        fields: (Array.isArray(r.fields) ? r.fields : []).map(obj).filter(f => typeof f.id === 'string' && f.id !== '_id').map(f => ({ id: f.id as string, type: String(f.type) })),
        bytes: bytes.length,
    };
}

/** Every row the address finds, as JSON. Throws a TableFileError when they are more than the node reads. */
export async function readDatastore(url: string, maxBytes: number): Promise<Buffer> {
    const rows: Json[] = [];
    let left = maxBytes;
    const tooLarge = (total: number | null) => {
        const e = fileTooLarge(null, maxBytes);
        return total === null ? e : new TableFileError(e.code, `The publisher's table has ${count(total)} rows here, more than ${Math.floor(maxBytes / 1024 / 1024)} MB. Nothing was read.`, { ...e.details, rows: total }, 'Its server narrows the rows by the eq conditions of the filter: add one, such as a year or a place.');
    };
    for (;;) {
        const p = await page(url, PAGE_ROWS, rows.length, left);
        if (!p) throw tooLarge(null);
        left -= p.bytes;
        rows.push(...p.records);
        if (!p.records.length || (p.total !== null && rows.length >= p.total)) break;
        if (p.total === null && p.records.length < PAGE_ROWS) break;
        // The first page says what the rest weighs, so a table far past the limit is not fetched up to it.
        if (p.total !== null && (p.bytes / p.records.length) * (p.total - rows.length) > left) throw tooLarge(p.total);
    }
    if (!rows.length) throw new TableFileError('NOTHING_LEFT', 'No row of the publisher\'s table passes the filter.');
    return Buffer.from(JSON.stringify(rows));
}

const typeOf = (t: string): FieldType => (/^(int|bigint|smallint)/.test(t) ? 'integer' : /^(numeric|float|double|real)/.test(t) ? 'number' : /^bool/.test(t) ? 'boolean' : /^timestamp/.test(t) ? 'datetime' : /^date/.test(t) ? 'date' : 'string');

/** What the publisher's table holds: its size, its columns and its first rows. */
export async function surveyDatastore(url: string): Promise<TableSurvey> {
    if (isEurostatTable(url)) return surveyEurostat(url);
    const p = await page(url, SURVEY_ROWS, 0, SURVEY_BYTES);
    if (!p) throw new Error('the datastore answered more than a few rows');
    const text = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
    const totals = totalsIn(p.fields.map(f => f.id), p.records);
    const ofColumn = (name: string): string[] => totals.filter(t => t.column === name).map(t => t.value);
    return {
        rows: p.total ?? p.records.length,
        columns: p.fields.map(f => ({
            name: f.id, type: typeOf(f.type), examples: [...new Set(p.records.map(r => text(r[f.id])).filter((v): v is string => !!v))].slice(0, EXAMPLES),
            ...(ofColumn(f.id).length ? { totals: ofColumn(f.id) } : {}),
        })),
        sample: p.records.slice(0, SHOWN_ROWS).map(r => Object.fromEntries(p.fields.map(f => [f.id, text(r[f.id])]))),
    };
}

/** The address of the rows a filter keeps, as far as the publisher's server applies it: its eq conditions. */
export async function datastorePart(url: string, filter: string): Promise<string> {
    if (isEurostatTable(url)) return eurostatPart(url, filter);
    const survey = await surveyDatastore(url);
    const got = parseFilter(filter, { fields: survey.columns.map(c => ({ name: c.name, type: c.type })) }, 'filter');
    if (!got.ok) throw new TableFileError('BAD_FILTER', got.message, { table: survey });
    const equal = got.value.filter(f => f.op === 'eq' && !f.lower && f.value !== null);
    const u = new URL(url);
    if (equal.length) u.searchParams.set('filters', JSON.stringify(Object.fromEntries(equal.map(f => [f.field, f.value]))));
    return u.href;
}
