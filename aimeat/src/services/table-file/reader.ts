/**
 * @file src/services/table-file/reader.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads one table file whole, or the beginning of every sheet as text. It runs in the
 *   process read-bounded.ts starts, so a large file holds up no request and a hostile one ends only
 *   its own read. Everything imported here is loaded at the start of every read: keep it to the readers.
 * @structure readTableFile(bytes, ask, limits) · readSheet · previewWorkbook(bytes, maxBytes) · previewSheets · Job ·
 *   FromReader · run(job, post)
 * @usage const table = await readTableFile(bytes, { kind: 'xlsx', pick: 'largest', header: 'auto' }, limits);
 * @version-history
 *   2026-12-24 — A JSON file is read as a table too (json-rows.ts).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { TableBuilder } from './columns.js';
import { TableFileError, count, type PreviewRead, type TableAsk, type TableFileCode, type TableFileLimits, type TableRead } from './contract.js';
import { decodeText, eachCsvRow, sniffSeparator } from './csv-rows.js';
import { addJsonRows } from './json-rows.js';
import { eachSheetRow, openWorkbook, zipParts, type Parts, type Workbook } from './xlsx-rows.js';

export async function readTableFile(bytes: Buffer, ask: TableAsk, limits: TableFileLimits): Promise<TableRead> {
    if (ask.kind === 'csv') {
        const text = decodeText(bytes);
        const builder = new TableBuilder({ ...limits, header: ask.header });
        eachCsvRow(text, sniffSeparator(text), cells => builder.add(cells));
        return builder.finish();
    }
    if (ask.kind === 'json') {
        // The headings are the names the objects have, or the first list.
        const builder = new TableBuilder(limits);
        addJsonRows(decodeText(bytes), builder, ask.rowsAt);
        return builder.finish();
    }
    const parts = await zipParts(bytes);
    return readSheet(parts, await openWorkbook(parts), ask, limits);
}

export async function readSheet(parts: Parts, book: Workbook, ask: TableAsk, limits: TableFileLimits): Promise<TableRead> {
    const sheets = book.sheets.map(s => s.name);
    const wanted = ask.sheet === undefined ? book.sheets : book.sheets.filter(s => s.name === ask.sheet);
    if (!wanted.length) {
        throw new TableFileError('NO_SUCH_SHEET', `The workbook has no sheet "${ask.sheet}". Its sheets: ${sheets.join(', ')}.`, { sheets });
    }
    let best: { name: string; builder: TableBuilder } | null = null;
    for (const s of wanted) {
        const builder = new TableBuilder({ ...limits, header: ask.header });
        await eachSheetRow(parts, book, s.path, cells => builder.add(cells));
        if (builder.empty) continue;
        if (!best || builder.size > best.builder.size) best = { name: s.name, builder };
        if (ask.pick !== 'largest') break;
    }
    if (!best) throw new TableFileError('NOT_A_TABLE', 'The workbook has no sheet with data.', { sheets });
    try {
        return { ...best.builder.finish(), sheet: best.name, sheets };
    } catch (err) {
        if (err instanceof TableFileError) throw new TableFileError(err.code, err.message, { ...err.details, sheet: best.name, sheets });
        throw err;
    }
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
    | { do: 'preview'; bytes: Uint8Array; maxBytes: number };

export type FromReader =
    /** Rows of a table, a part at a time, so that taking them in never holds the node up for long. */
    | { t: 'rows'; rows: TableRead['rows'] }
    | { t: 'table'; table: Omit<TableRead, 'rows'> }
    | { t: 'preview'; preview: PreviewRead }
    | { t: 'refused'; code: TableFileCode; message: string; details: Record<string, unknown> }
    | { t: 'failed'; message: string };

const ROWS_PER_MESSAGE = 2000;

export async function run(job: Job, post: (message: FromReader) => void): Promise<void> {
    try {
        const bytes = Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength);
        if (job.do === 'preview') { post({ t: 'preview', preview: await previewWorkbook(bytes, job.maxBytes) }); return; }
        const { rows, ...table } = await readTableFile(bytes, job.ask, job.limits);
        for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) post({ t: 'rows', rows: rows.slice(i, i + ROWS_PER_MESSAGE) });
        post({ t: 'table', table });
    } catch (err) {
        if (err instanceof TableFileError) post({ t: 'refused', code: err.code, message: err.message, details: err.details });
        else post({ t: 'failed', message: String((err as Error)?.message ?? err) });
    }
}
