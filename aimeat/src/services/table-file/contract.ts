/**
 * @file src/services/table-file/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a table file (XLSX or CSV) is read into, the limits it is read under, and the one
 *   error a read ends with.
 *
 *   NOTHING IS CUT IN SILENCE. A table past a limit is refused with the limit and the table's own size;
 *   no reader returns the first part of it as if it were all of it. The preview is the one reader that
 *   answers a part, and it says how many rows the sheet has.
 *
 *   CELLS ARE TEXT. A cell is the text the file holds (a date as an ISO date), and `types` says what each
 *   column is. Text keeps a number's own digits, so the same file publishes the same bytes every time.
 *
 *   THE ROW LIMIT IS FOR A WORKBOOK. A few MB of XLSX can unpack to millions of rows, so its size says
 *   little about its table. A CSV or a JSON file has no row limit; its size and its cells bound it.
 *
 *   CELLS ARE COUNTED TOO. A row is as wide as the headings, so short rows under many headings become a
 *   table many times the size of the file. The limit is one cell for each byte of the largest file. A CSV
 *   writes at least one byte for each cell, its separator, so a CSV whose rows are as wide as its headings
 *   never reaches the limit, also when most of its cells are empty. A workbook writes nothing for an empty
 *   cell: under the shipped limits, 50 000 rows of 1000 columns fit. A table of more than 1000 columns
 *   takes six times the memory for a cell, so in such a table the cells that the file does not hold are at
 *   most half of the limit.
 * @structure TableFileLimits · tableFileLimits(config) · TableAsk · TableRead · ColumnSurvey · TableSurvey · PreviewRead · TableFileCode · TableFileError
 * @usage import { TableFileError, tableFileLimits } from './contract.js';
 * @version-history
 *   2026-12-26 — A limit on the cells of a table, and READER_BUSY (security review, portion 80).
 *   2026-12-24 — The row limit is for an Excel sheet alone; a CSV or JSON file has none.
 *   2026-12-24 — `filter` and `columns` take a part of a table, and a survey says what one holds.
 *   2026-12-24 — The kind `json` and `rowsAt`: a table inside a JSON file (json-rows.ts).
 *   v1.0.0 — 2026-12-24 — Initial: one reader for every table file, 50 MB and 50 000 rows by default.
 */
import type { AimeatConfig } from '../../config.js';
import type { FieldType } from '../datapackage-record/contract.js';

export interface TableFileLimits {
    /** The largest file, in bytes. */
    maxBytes: number;
    /** The most rows under the heading row of an Excel sheet. A CSV or JSON file has no row limit. */
    maxRows: number;
    /** The most characters all the cells may hold together. */
    maxChars: number;
    /** The most cells the table may have, rows times columns, empty ones included. */
    maxCells?: number;
}

export const DEFAULT_TABLE_FILE_MAX_MB = 50;
export const DEFAULT_TABLE_FILE_MAX_ROWS = 50_000;

const MB = 1024 * 1024;

/** The node's limits for one table file. The text of the cells may be twice the file's largest size. */
export function tableFileLimits(config: Partial<Pick<AimeatConfig, 'tableFileMaxMb' | 'tableFileMaxRows'>> | undefined): TableFileLimits {
    const mb = config?.tableFileMaxMb && config.tableFileMaxMb > 0 ? config.tableFileMaxMb : DEFAULT_TABLE_FILE_MAX_MB;
    const maxRows = config?.tableFileMaxRows && config.tableFileMaxRows > 0 ? config.tableFileMaxRows : DEFAULT_TABLE_FILE_MAX_ROWS;
    return { maxBytes: mb * MB, maxRows, maxChars: 2 * mb * MB, maxCells: mb * MB };
}

export type TableFileKind = 'xlsx' | 'csv' | 'json';

export interface TableAsk {
    kind: TableFileKind;
    /** The sheet by name. Absent: the first sheet that holds data, or the largest one with `pick`. */
    sheet?: string;
    pick?: 'first' | 'largest';
    /** Where the headings are: the first row with data, or the first row as wide as the table ('auto'). */
    header?: 'first' | 'auto';
    /** JSON: the dotted path to the list of rows. Absent: the longest list of objects near the top. */
    rowsAt?: string;
    /** The rows to keep, as a data package's row search has it (datapackage-record/odata.ts): `year eq 2026 and city eq 'Turku'`. */
    filter?: string;
    /** The columns to keep, by name. */
    columns?: string[];
    /** A refusal about the size or the choice carries a survey of the table (`details.table`). It costs one more pass. */
    explain?: boolean;
}

/** One column: every value it has when they are few, the first and the last, or some of them. */
export interface ColumnSurvey {
    name: string;
    type: FieldType;
    values?: string[];
    from?: string;
    to?: string;
    examples?: string[];
    /** The values that stand for the sum of others: "Yhteensä", "Rented homes, total". */
    totals?: string[];
}

/** What a table holds, without its rows. */
export interface TableSurvey {
    rows: number;
    columns: ColumnSurvey[];
    more_columns?: number;
    /** The first rows. */
    sample: Array<Record<string, string | null>>;
    sheet?: string;
    sheets?: string[];
}

/** One table, whole. */
export interface TableRead {
    columns: string[];
    types: Record<string, FieldType>;
    rows: Array<Array<string | null>>;
    /** The sheet read, and every sheet the workbook has. */
    sheet?: string;
    sheets?: string[];
    /** Rows with data above the headings, which are not part of the table. */
    skipped: number;
    /** Rows that hold a value to the right of the last heading. Those values are not in the table. */
    outside: number;
    /** With a filter: the rows the whole table has. */
    of?: number;
}

/** The beginning of every sheet as CSV text, for a model to read. */
export interface PreviewRead {
    text: string;
    /** Rows shown and rows held, over all sheets. They differ when the text is a part. */
    shown: number;
    total: number;
}

export type TableFileCode =
    | 'TOO_MANY_ROWS' | 'FILE_TOO_LARGE' | 'TABLE_TOO_LARGE'
    | 'NOT_A_TABLE' | 'NO_SUCH_SHEET' | 'READ_LIMIT' | 'READER_BUSY'
    | 'BAD_FILTER' | 'NO_SUCH_COLUMN' | 'NOTHING_LEFT';

export class TableFileError extends Error {
    /** `what` happened, and the `advice` for somebody whose own file it is; the message is both. */
    constructor(public readonly code: TableFileCode, public readonly what: string, public readonly details: Record<string, unknown> = {}, public readonly advice = '') {
        super(advice ? `${what} ${advice}` : what);
        this.name = 'TableFileError';
    }
}

/** A row count as people write it: 50 000. */
export const count = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');

export function tooManyRows(rows: number, maxRows: number): TableFileError {
    return new TableFileError('TOO_MANY_ROWS',
        `The sheet has ${count(rows)} rows, and this node reads at most ${count(maxRows)} from one Excel sheet. Nothing was read.`,
        { rows, max_rows: maxRows }, 'Save the sheet as CSV, which has no row limit, or ask the operator to raise quota.table_file_max_rows.');
}

/** `bytes` is null when the reading stopped at the limit, so the whole size is not known. */
export function fileTooLarge(bytes: number | null, maxBytes: number): TableFileError {
    return new TableFileError('FILE_TOO_LARGE',
        `The file is ${bytes === null ? `larger than ${Math.floor(maxBytes / MB)}` : Math.ceil(bytes / MB)} MB, and this node reads a table file of at most ${Math.floor(maxBytes / MB)} MB. Nothing was read.`,
        { ...(bytes === null ? {} : { bytes }), max_bytes: maxBytes, max_mb: Math.floor(maxBytes / MB) }, 'Split the file, or ask the operator to raise quota.table_file_max_mb.');
}

/** `added`: the cells past the limit are the ones that the file leaves out of its short rows. */
export function tooManyCells(columns: number, maxCells: number, added = false): TableFileError {
    return new TableFileError('TABLE_TOO_LARGE',
        `The table has ${count(columns)} columns, and its rows make more than ${count(maxCells)} ${added ? 'empty cells' : 'cells, empty ones included'}, more than this node reads from one file. Nothing was read.`,
        { columns, max_cells: maxCells }, 'Take the columns or the rows you need, or ask the operator to raise quota.table_file_max_mb.');
}

export function tableTooLarge(maxChars: number): TableFileError {
    return new TableFileError('TABLE_TOO_LARGE',
        `The cells of the table hold more than ${Math.floor(maxChars / MB)} million characters together, more than this node reads from one file. Nothing was read.`,
        { max_chars: maxChars }, 'Split the file, or ask the operator to raise quota.table_file_max_mb.');
}
