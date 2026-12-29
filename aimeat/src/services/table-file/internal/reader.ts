/**
 * @file src/services/table-file/internal/reader.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads one table file whole, or the beginning of every sheet as text. It runs in the
 *   process read-bounded.ts starts, so a large file holds up no request and a hostile one ends only
 *   its own read. Everything imported here is loaded at the start of every read: keep it to the readers.
 * @structure readTableFile(bytes, ask, limits) · surveyTableFile(bytes, ask) · readSheet · previewWorkbook(bytes, maxBytes) · previewSheets · Job ·
 *   FromReader · run(job, post)
 * @usage const table = await readTableFile(bytes, { kind: 'xlsx', pick: 'largest', header: 'auto' }, limits);
 * @version-history
 *   2026-12-29 — A page of a datastore on the web is read here too (security review portion 90).
 *   2026-12-26 — The builder is told that a CSV writes its empty cells (security review, portion 80).
 *   2026-12-24 — The row limit is asked of a workbook only.
 *   2026-12-24 — A part of a table (`filter`, `columns`) and a survey of one.
 *   2026-12-24 — A JSON file is read as a table too (json-rows.ts).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { TableBuilder, type HeadedRows, type RowPick } from '../columns.js';
import {
    TableFileError, count, type PreviewRead, type TableAsk, type TableFileCode, type TableFileLimits, type TableRead, type TableSurvey,
} from '../contract.js';
import { decodeText, eachCsvRow, sniffSeparator } from './csv-rows.js';
import { pageRows, surveyPage, type DatastorePage } from './datastore-page.js';
import { addJsonRows } from './json-rows.js';
import { rowPicker, Surveyor } from '../survey.js';
import { eachSheetRow, openWorkbook, zipParts, type Parts, type Workbook } from './xlsx-rows.js';

/** One pass over the rows of the table that `ask` means, into a sink of the caller's. A pass can be made again. */
type Pass = <S extends HeadedRows>(sink: () => S) => Promise<{ sink: S; sheet?: string; sheets?: string[] }>;

export async function readTableFile(bytes: Buffer, ask: TableAsk, limits: TableFileLimits): Promise<TableRead> {
    return readPass(await passOf(bytes, ask), ask, limits);
}

export async function surveyTableFile(bytes: Buffer, ask: TableAsk): Promise<TableSurvey> {
    return survey(await passOf(bytes, ask), ask);
}

export async function readSheet(parts: Parts, book: Workbook, ask: TableAsk, limits: TableFileLimits): Promise<TableRead> {
    return readPass(sheetPass(parts, book, ask), ask, limits);
}

async function passOf(bytes: Buffer, ask: TableAsk): Promise<Pass> {
    if (ask.kind === 'xlsx') {
        const parts = await zipParts(bytes);
        return sheetPass(parts, await openWorkbook(parts), ask);
    }
    const text = decodeText(bytes);
    const each = ask.kind === 'csv'
        ? (to: HeadedRows) => eachCsvRow(text, sniffSeparator(text), cells => to.add(cells))
        : (to: HeadedRows) => addJsonRows(text, to, ask.rowsAt);
    return async make => { const sink = make(); each(sink); return { sink }; };
}

// The headings of a JSON table are the names its objects have, or its first list.
const headerOf = (ask: TableAsk): 'first' | 'auto' | undefined => (ask.kind === 'json' ? 'first' : ask.header);

async function survey(pass: Pass, ask: TableAsk): Promise<TableSurvey> {
    const { sink, ...where } = await pass(() => new Surveyor(headerOf(ask)));
    return { ...sink.finish(), ...where };
}

async function readPass(pass: Pass, ask: TableAsk, limits: TableFileLimits): Promise<TableRead> {
    let where: { sheet?: string; sheets?: string[] } = {};
    let about: TableSurvey | undefined;
    try {
        let pick: RowPick | undefined;
        if (ask.filter?.trim() || ask.columns?.length) {
            const { sink, ...at } = await pass(() => new Surveyor(headerOf(ask)));
            where = at;
            about = { ...sink.finish(), ...at };
            pick = rowPicker(sink, ask);
        }
        const { sink, ...at } = await pass(() => new TableBuilder({ ...limits, ...(ask.kind === 'xlsx' ? {} : { maxRows: Infinity }), everyCellWritten: ask.kind === 'csv', header: headerOf(ask), ...(pick ? { pick } : {}) }));
        where = at;
        return { ...sink.finish(), ...at };
    } catch (err) {
        if (!(err instanceof TableFileError)) throw err;
        const chosen = ['TOO_MANY_ROWS', 'TABLE_TOO_LARGE', 'BAD_FILTER', 'NO_SUCH_COLUMN', 'NOTHING_LEFT'].includes(err.code);
        const table = ask.explain && chosen ? about ?? await survey(pass, ask) : undefined;
        throw new TableFileError(err.code, err.what, { ...err.details, ...where, ...(table ? { table } : {}) }, err.advice);
    }
}

/** The sheet `ask` names, the first one with data, or the largest. */
function sheetPass(parts: Parts, book: Workbook, ask: TableAsk): Pass {
    let chosen: string | undefined = ask.sheet;
    return async <S extends HeadedRows>(make: () => S) => {
        const got = await oneSheet(parts, book, chosen, ask.pick, make);
        chosen = got.sheet;
        return got;
    };
}

async function oneSheet<S extends HeadedRows>(parts: Parts, book: Workbook, sheet: string | undefined, pick: TableAsk['pick'], make: () => S): Promise<{ sink: S; sheet: string; sheets: string[] }> {
    const sheets = book.sheets.map(s => s.name);
    const wanted = sheet === undefined ? book.sheets : book.sheets.filter(s => s.name === sheet);
    if (!wanted.length) {
        throw new TableFileError('NO_SUCH_SHEET', `The workbook has no sheet "${sheet}". Its sheets: ${sheets.join(', ')}.`, { sheets });
    }
    let best: { name: string; sink: S } | null = null;
    for (const s of wanted) {
        const sink = make();
        await eachSheetRow(parts, book, s.path, cells => sink.add(cells));
        if (sink.empty) continue;
        if (!best || sink.size > best.sink.size) best = { name: s.name, sink };
        if (pick !== 'largest') break;
    }
    if (!best) throw new TableFileError('NOT_A_TABLE', 'The workbook has no sheet with data.', { sheets });
    return { sink: best.sink, sheet: best.name, sheets };
}

const csvField = (v: string | null): string => (v === null ? '' : /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Every sheet as CSV under its name, whole rows only, up to `maxBytes` of UTF-8 in all. */
export async function previewSheets(parts: Parts, book: Workbook, maxBytes: number): Promise<PreviewRead> {
    const blocks: string[] = [];
    let left = maxBytes;
    let shown = 0;
    let total = 0;
    for (const s of book.sheets) {
        const lines: string[] = [];
        let rows = 0;
        let full = left <= 0;
        await eachSheetRow(parts, book, s.path, cells => {
            if (cells.every(c => c === null || c === '')) return;
            rows++;
            if (full) return;
            const line = cells.map(csvField).join(',');
            const size = Buffer.byteLength(line) + 1;
            if (size > left) { full = true; return; }
            left -= size;
            lines.push(line);
        });
        if (!rows) continue;
        total += rows;
        shown += lines.length;
        const part = lines.length < rows ? ` (${count(lines.length)} of ${count(rows)} rows shown)` : '';
        blocks.push(`## Sheet: ${s.name}${part}\n\n${lines.join('\n')}`.trimEnd());
        if (full) left = 0;
    }
    return { text: blocks.join('\n\n'), shown, total };
}

export async function previewWorkbook(bytes: Buffer, maxBytes: number): Promise<PreviewRead> {
    const parts = await zipParts(bytes);
    return previewSheets(parts, await openWorkbook(parts), maxBytes);
}

/** What the process is asked; structured-clone serializable. */
export type Job =
    | { do: 'table'; bytes: Uint8Array; ask: TableAsk; limits: TableFileLimits }
    | { do: 'survey'; bytes: Uint8Array; ask: TableAsk }
    | { do: 'preview'; bytes: Uint8Array; maxBytes: number }
    /** A page of a datastore on the web: its rows as JSON, or with `do: 'page-survey'` what its table holds. */
    | { do: 'page'; bytes: Uint8Array; limit: number; maxBytes: number }
    | { do: 'page-survey'; bytes: Uint8Array; limit: number };

export type FromReader =
    /** Rows of a table, a part at a time, so that taking them in never holds the node up for long. */
    | { t: 'rows'; rows: TableRead['rows'] }
    | { t: 'table'; table: Omit<TableRead, 'rows'> }
    | { t: 'preview'; preview: PreviewRead }
    | { t: 'survey'; survey: TableSurvey }
    | { t: 'page'; page: DatastorePage }
    | { t: 'refused'; code: TableFileCode; what: string; advice: string; details: Record<string, unknown> }
    | { t: 'failed'; message: string };

const ROWS_PER_MESSAGE = 2000;

export async function run(job: Job, post: (message: FromReader) => void): Promise<void> {
    try {
        const bytes = Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength);
        if (job.do === 'preview') { post({ t: 'preview', preview: await previewWorkbook(bytes, job.maxBytes) }); return; }
        if (job.do === 'survey') { post({ t: 'survey', survey: await surveyTableFile(bytes, job.ask) }); return; }
        if (job.do === 'page') { post({ t: 'page', page: pageRows(bytes, job.limit, job.maxBytes) }); return; }
        if (job.do === 'page-survey') { post({ t: 'survey', survey: surveyPage(bytes, job.limit) }); return; }
        const { rows, ...table } = await readTableFile(bytes, job.ask, job.limits);
        for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) post({ t: 'rows', rows: rows.slice(i, i + ROWS_PER_MESSAGE) });
        post({ t: 'table', table });
    } catch (err) {
        if (err instanceof TableFileError) post({ t: 'refused', code: err.code, what: err.what, advice: err.advice, details: err.details });
        else post({ t: 'failed', message: String((err as Error)?.message ?? err) });
    }
}
