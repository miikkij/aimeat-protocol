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
 *
 *   THE ADDRESS MAY BE ANYBODY'S SERVER, so a page is parsed where any other table file is
 *   (table-file/read-bounded.ts), and the whole table has one time limit and a number of pages it may take.
 *   The time is ten minutes for a table of the shipped size limit, 50 MB. That is five times what an
 *   ordinary file of that size gets, and lets one through at 90 kB a second: about fifty pages of 32 000
 *   rows with twelve seconds for each. A node with a higher limit gives more time in the same proportion.
 * @structure isDatastoreSearch(url) · readDatastore(url, maxBytes, account) · surveyDatastore(url, account) · datastorePart(url, filter, account)
 * @usage const part = await datastorePart(file.datastore, "vuosi eq 2026", caller.ownerGhii);
 * @version-history
 *   2026-12-29 — A page is parsed in the contained reader, and the whole read has a time limit and a limit on
 *     its pages (security review portion 90).
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: a part of a file past the size limit).
 */
import { readBodyCapped } from '../../utils/read-capped.js';
import { safeFetch } from '../../utils/url-validator.js';
import { DataProductError } from '../dataproduct-record/definition.js';
import { parseFilter } from '../datapackage-record/odata.js';
import { count, DEFAULT_TABLE_FILE_MAX_MB, fileTooLarge, TableFileError, type TableSurvey } from '../table-file/contract.js';
import { readDatastorePage, surveyDatastorePage } from '../table-file/read-bounded.js';
import { eurostatPart, isEurostatTable, surveyEurostat } from './eurostat.js';

const MB = 1024 * 1024;
const PAGE_ROWS = 32_000;
/** Rows read to show what the columns hold. A few hundred meet the values that add up other rows; three did not. */
const SURVEY_ROWS = 500;
const PAGE_MS = 60_000;
const WHOLE_MS = 10 * 60_000;
const SURVEY_BYTES = 4 * MB;

/** Whether the address asks a datastore for its rows and leaves the number of them open. */
export function isDatastoreSearch(url: string): boolean {
    if (!URL.canParse(url)) return false;
    const u = new URL(url);
    return /\/api\/(?:\d\/)?action\/datastore_search$/.test(u.pathname) && u.searchParams.has('resource_id') && !u.searchParams.has('limit') && !u.searchParams.has('offset');
}

/** The bytes of one page, or null when they are past `maxBytes`. */
async function fetchPage(url: string, limit: number, offset: number, maxBytes: number, ms = PAGE_MS): Promise<Buffer | null> {
    const u = new URL(url);
    u.searchParams.set('limit', String(limit));
    if (offset) u.searchParams.set('offset', String(offset));
    const res = await safeFetch(u.href, { method: 'GET', maxRedirects: 3, signal: AbortSignal.timeout(Math.min(ms, PAGE_MS)), headers: { Accept: 'application/json' } });
    if (!res.ok || !res.body) throw new Error(`the datastore answered ${res.status}`);
    return readBodyCapped(res, maxBytes);
}

/** The rows of the pages as one JSON list, in one block, so that the table is not held twice while it is put together. */
class RowList {
    private block: Buffer | null = null;
    private length = 0;
    /** `maxBytes`: what all the added lists come to at most. */
    constructor(private readonly maxBytes: number) {}

    /** Add a page's rows, a JSON list with at least one row. */
    add(rows: Uint8Array): void {
        // Memory that is never written to costs nothing, so the block has room for the largest table at once.
        this.block ??= Buffer.allocUnsafeSlow(this.maxBytes);
        if (this.length) this.block[this.length - 1] = 0x2c;
        this.block.set(this.length ? rows.subarray(1) : rows, this.length);
        this.length += rows.length - (this.length ? 1 : 0);
    }

    bytes(): Buffer {
        const read = this.block!.subarray(0, this.length);
        return this.length * 2 < this.maxBytes ? Buffer.from(read) : read;
    }
}

/** Every row the address finds, as JSON. Throws a TableFileError when they are more than the node reads. */
export async function readDatastore(url: string, maxBytes: number, account?: string): Promise<Buffer> {
    const rows = new RowList(maxBytes);
    let got = 0;
    let left = maxBytes;
    const wholeMs = WHOLE_MS * Math.max(1, maxBytes / (DEFAULT_TABLE_FILE_MAX_MB * MB));
    const until = Date.now() + wholeMs;
    const tooLarge = (total: number | null) => {
        const e = fileTooLarge(null, maxBytes);
        return total === null ? e : new TableFileError(e.code, `The publisher's table has ${count(total)} rows here, more than ${Math.floor(maxBytes / MB)} MB. Nothing was read.`, { ...e.details, rows: total }, 'Its server narrows the rows by the eq conditions of the filter: add one, such as a year or a place.');
    };
    const stopped = (why: string) => new DataProductError('SOURCE_UNREACHABLE', `${why} The reading was stopped, and nothing was read.`, 502);
    const tooSlow = () => stopped(`The publisher's server had not handed out the whole table in ${Math.round(wholeMs / 60_000)} minutes.`);
    let most = Infinity;
    for (let pages = 1; ; pages++) {
        const ms = until - Date.now();
        if (ms <= 0) throw tooSlow();
        let bytes: Buffer | null;
        try {
            bytes = await fetchPage(url, PAGE_ROWS, got, left, ms);
        } catch (err) {
            throw Date.now() >= until ? tooSlow() : err;
        }
        if (!bytes) throw tooLarge(null);
        const p = await readDatastorePage(bytes, PAGE_ROWS, left, { account });
        if (!p.rows) throw tooLarge(p.total);
        if (p.count) rows.add(p.rows);
        got += p.count;
        left -= Math.max(bytes.length, p.rows.length);
        if (!p.count || (p.total !== null && got >= p.total)) break;
        if (p.total === null && p.count < PAGE_ROWS) break;
        // The first page says what the rest weighs, so a table far past the limit is not fetched up to it.
        if (p.total !== null && (bytes.length / p.count) * (p.total - got) > left) throw tooLarge(p.total);
        // It also says how many pages there are. Twice that many leave room for rows that are added
        // meanwhile and for a server that hands out fewer in a later page.
        if (pages === 1 && p.total !== null) most = 2 * Math.ceil(p.total / p.count) + 2;
        if (pages >= most) throw stopped(`The publisher's server said that the table has more rows at each page: ${pages} pages did not reach its end.`);
    }
    if (!got) throw new TableFileError('NOTHING_LEFT', 'No row of the publisher\'s table passes the filter.');
    return rows.bytes();
}

/** What the publisher's table holds: its size, its columns and its first rows. */
export async function surveyDatastore(url: string, account?: string): Promise<TableSurvey> {
    if (isEurostatTable(url)) return surveyEurostat(url);
    const bytes = await fetchPage(url, SURVEY_ROWS, 0, SURVEY_BYTES);
    if (!bytes) throw new Error('the datastore answered more than a few rows');
    return surveyDatastorePage(bytes, SURVEY_ROWS, { account });
}

/** The address of the rows a filter keeps, as far as the publisher's server applies it: its eq conditions. */
export async function datastorePart(url: string, filter: string, account?: string): Promise<string> {
    if (isEurostatTable(url)) return eurostatPart(url, filter);
    const survey = await surveyDatastore(url, account);
    const got = parseFilter(filter, { fields: survey.columns.map(c => ({ name: c.name, type: c.type })) }, 'filter');
    if (!got.ok) throw new TableFileError('BAD_FILTER', got.message, { table: survey });
    const equal = got.value.filter(f => f.op === 'eq' && !f.lower && f.value !== null);
    const u = new URL(url);
    if (equal.length) u.searchParams.set('filters', JSON.stringify(Object.fromEntries(equal.map(f => [f.field, f.value]))));
    return u.href;
}
