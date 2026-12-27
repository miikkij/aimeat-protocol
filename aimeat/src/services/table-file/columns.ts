/**
 * @file src/services/table-file/columns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description From the rows of a file to a table: which row holds the headings, what the columns are
 *   called, and what type each one is.
 *
 *   A COLUMN'S TYPE IS ONE THE QUALITY GATE ACCEPTS (services/datapackage/table.ts `fits`). Digits that
 *   start with a zero are an identifier, so such a column stays text. A decimal comma becomes a point
 *   when the column shows that the comma is a decimal one: a value such as "1,234" alone may as well be
 *   one thousand two hundred, and then the column stays text and nobody's number changes.
 * @structure headerNames(cells) · HeadedRows · TableBuilder (add, finish) · RowPick · typeColumns(rows, columns) · ColumnTyper ·
 *   columnType(values) · decimalPoint(value)
 * @usage const b = new TableBuilder({ maxRows, maxChars, header: 'auto' }); b.add(cells); const t = b.finish();
 * @version-history
 *   2026-12-26 — The builder counts cells, and repeated headings are numbered in one pass (security review, portion 80).
 *   2026-12-24 — A part of a table: the builder keeps the rows and columns `pick` names. HeadedRows and
 *     ColumnTyper are shared with survey.ts.
 *   v1.0.0 — 2026-12-24 — Initial. The type rules moved here from dataproduct/internal/sources-io.ts, with
 *     identifiers and decimal commas, which the publish refused before.
 */
import type { FieldType } from '../datapackage-record/contract.js';
import { TableFileError, count, tableTooLarge, tooManyCells, tooManyRows, type TableRead } from './contract.js';

const INTEGER = /^-?\d+$/;
const NUMBER = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const COMMA_NUMBER = /^-?\d+(,\d+)?$/;
const BOOLEAN = /^(true|false)$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** An identifier, not a number: a postal code, a business id, an article number. */
const PADDED = /^-?0\d/;

/** More columns than this make a wide table: its rows as named fields take about 50 bytes a cell, and 8 below it (measured). */
const WIDE = 1000;

/** How many rows with data are looked at to find the headings below a title. */
const HEADER_SEARCH = 30;

/** Column names from a heading row: an empty one is numbered, a repeated one gets _2, _3. */
export function headerNames(cells: ReadonlyArray<string | null>): string[] {
    const used = new Set<string>();
    // The next number to try for a heading, so that one that repeats a thousand times is not counted from 2 each time.
    const next = new Map<string, number>();
    return cells.map((cell, i) => {
        const base = cell === null || cell.trim() === '' ? `column_${i + 1}` : cell;
        let name = base;
        if (used.has(name)) {
            let n = next.get(base) ?? 2;
            do name = `${base}_${n++}`; while (used.has(name));
            next.set(base, n);
        }
        used.add(name);
        return name;
    });
}

const filled = (cells: ReadonlyArray<string | null>): number => cells.reduce((n, c) => n + (c === null || c.trim() === '' ? 0 : 1), 0);

function trimmedRight(cells: ReadonlyArray<string | null>): Array<string | null> {
    let end = cells.length;
    while (end > 0 && (cells[end - 1] === null || cells[end - 1]!.trim() === '')) end--;
    return cells.slice(0, end);
}

/**
 * Takes the rows of one sheet or file in order and finds the headings. Rows with no value at all are not
 * rows of the table: a spreadsheet writes formatted empty rows by the hundred thousand.
 */
export abstract class HeadedRows {
    private head: Array<Array<string | null>> = [];
    protected header: Array<string | null> | null = null;
    protected skipped = 0;
    /** Rows with data under the headings. */
    protected seen = 0;

    constructor(private readonly find: 'first' | 'auto' = 'first') {}

    /** The headings are found: `take` gets the rows under them from here on. */
    protected abstract headed(header: Array<string | null>): void;
    protected abstract take(cells: Array<string | null>): void;

    get empty(): boolean { return this.header === null && this.head.length === 0; }

    /** Rows with data so far, headings included. */
    get size(): number { return this.header ? this.seen + 1 : this.head.length; }

    add(cells: Array<string | null>): void {
        const n = filled(cells);
        if (n === 0) return;
        if (this.header) { this.seen++; this.take(cells); return; }
        if (this.find !== 'auto') { this.setHeader(cells); return; }
        this.head.push(cells);
        if (this.head.length >= HEADER_SEARCH) this.settleHeader();
    }

    private setHeader(cells: Array<string | null>): void {
        this.header = trimmedRight(cells);
        this.headed(this.header);
    }

    /** No more rows come: the headings of a short file are decided now. */
    protected settle(): void {
        if (this.header) return;
        if (!this.head.length) throw new TableFileError('NOT_A_TABLE', 'The file holds no rows.');
        this.settleHeader();
    }

    /** The first row that fills at least two thirds of the widest row: a title above it fills one or two cells. */
    private settleHeader(): void {
        const widest = Math.max(...this.head.map(filled));
        const at = Math.max(0, this.head.findIndex(r => filled(r) * 3 >= widest * 2));
        this.skipped = at;
        const rest = this.head.slice(at + 1);
        this.setHeader(this.head[at]!);
        this.head = [];
        for (const r of rest) { this.seen++; this.take(r); }
    }
}

/** The rows that stay, and the columns by their place, in the order the table gets them. */
export interface RowPick {
    keep?: (cells: Array<string | null>) => boolean;
    at?: number[];
}

export interface BuilderOptions {
    maxRows: number;
    maxChars: number;
    /** The most cells of the rows kept, empty ones included; in a wide table, at most half of it for cells the file does not hold. */
    maxCells?: number;
    /** The file writes an empty cell too, up to the end of its row (a CSV: each one has its separator). */
    everyCellWritten?: boolean;
    header?: 'first' | 'auto';
    pick?: RowPick;
}

/** Keeps the table. Past a limit it goes on counting, so the refusal says how many rows there are, and keeps nothing. */
export class TableBuilder extends HeadedRows {
    private rows: Array<Array<string | null>> = [];
    private total = 0;
    private chars = 0;
    private outside = 0;
    /** The cells of a wide table that its file does not hold. */
    private added = 0;
    private at: number[] = [];

    constructor(private readonly opts: BuilderOptions) { super(opts.header); }

    protected headed(header: Array<string | null>): void {
        this.at = this.opts.pick?.at ?? header.map((_, c) => c);
    }

    protected take(cells: Array<string | null>): void {
        if (this.opts.pick?.keep && !this.opts.pick.keep(cells)) return;
        this.total++;
        if (this.total > this.opts.maxRows) { this.rows = []; return; }
        this.boundCells(cells);
        const width = this.header!.length;
        const row = this.at.map(c => {
            const v = cells[c] ?? null;
            if (v) this.chars += v.length;
            return v === '' ? null : v;
        });
        for (let c = width; c < cells.length; c++) if (cells[c] !== null && cells[c] !== '') { this.outside++; break; }
        if (this.chars > this.opts.maxChars) throw tableTooLarge(this.opts.maxChars);
        this.rows.push(row);
    }

    /** The cells of the table, and of a wide one those the file does not hold: a wide table takes six times the memory for each. */
    private boundCells(cells: Array<string | null>): void {
        const { maxCells, everyCellWritten } = this.opts;
        if (!maxCells) return;
        const width = this.at.length;
        if (this.total * width > maxCells) throw tooManyCells(width, maxCells);
        if (width <= WIDE) return;
        for (const c of this.at) if (everyCellWritten ? c >= cells.length : (cells[c] ?? null) === null) this.added++;
        if (this.added > maxCells / 2) throw tooManyCells(width, Math.floor(maxCells / 2), true);
    }

    finish(): TableRead {
        this.settle();
        if (this.total > this.opts.maxRows) throw tooManyRows(this.total, this.opts.maxRows);
        if (this.opts.pick?.keep && !this.total) throw new TableFileError('NOTHING_LEFT', `None of the ${count(this.seen)} rows passes the filter.`, { rows: this.seen });
        const all = headerNames(this.header!);
        const columns = this.at.map(c => all[c]!);
        const types = typeColumns(this.rows, columns);
        return { columns, types, rows: this.rows, skipped: this.skipped, outside: this.outside, ...(this.opts.pick?.keep ? { of: this.seen } : {}) };
    }
}

/** The type of every column, and a decimal comma turned into a point in the rows where it is one. */
export function typeColumns(rows: Array<Array<string | null>>, columns: string[]): Record<string, FieldType> {
    const types: Record<string, FieldType> = {};
    columns.forEach((name, c) => {
        const t = columnType(rows.map(r => r[c]));
        types[name] = t.type;
        if (t.commas) for (const r of rows) if (r[c]) r[c] = decimalPoint(r[c]!);
    });
    return types;
}

export const decimalPoint = (value: string): string => value.trim().replace(',', '.');

/** Decides one column's type from its values, one at a time. */
export class ColumnTyper {
    private any = false;
    private integer = true;
    private number = true;
    private comma = true;
    private boolean = true;
    private date = true;
    private decimalComma = false;
    /** Some value is plain text, so no later one changes the answer. */
    text = false;

    /** Every value so far may be a number. */
    get numeric(): boolean { return this.number || this.comma; }

    see(raw: string | null | undefined): void {
        if (this.text || raw === null || raw === undefined || raw === '') return;
        this.any = true;
        const v = raw.trim();
        const padded = PADDED.test(v);
        if (this.integer && (padded || !INTEGER.test(v))) this.integer = false;
        if (this.number && (padded || !NUMBER.test(v))) this.number = false;
        if (this.comma) {
            if (padded || !COMMA_NUMBER.test(v)) this.comma = false;
            else { const at = v.indexOf(','); if (at >= 0 && v.length - at !== 4) this.decimalComma = true; }
        }
        if (this.boolean && !BOOLEAN.test(v)) this.boolean = false;
        if (this.date && !DATE.test(v)) this.date = false;
        this.text = !this.integer && !this.number && !this.comma && !this.boolean && !this.date;
    }

    /** `commas`: the values are numbers once decimalPoint() has read them. */
    result(): { type: FieldType; commas?: boolean } {
        if (!this.any || this.text) return { type: 'string' };
        if (this.integer) return { type: 'integer' };
        if (this.number) return { type: 'number' };
        if (this.comma && this.decimalComma) return { type: 'number', commas: true };
        if (this.boolean) return { type: 'boolean' };
        if (this.date) return { type: 'date' };
        return { type: 'string' };
    }
}

/** The type of one column's values. */
export function columnType(values: ReadonlyArray<string | null | undefined>): { type: FieldType; commas?: boolean } {
    const typer = new ColumnTyper();
    for (const v of values) { typer.see(v); if (typer.text) break; }
    return typer.result();
}
