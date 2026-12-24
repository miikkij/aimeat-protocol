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
 * @structure headerNames(cells) · TableBuilder (add, finish) · typeColumns(rows, columns) · columnType(values) · decimalPoint(value)
 * @usage const b = new TableBuilder({ maxRows, maxChars, header: 'auto' }); b.add(cells); const t = b.finish();
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial. The type rules moved here from dataproduct/sources-io.ts, with
 *     identifiers and decimal commas, which the publish refused before.
 */
import type { FieldType } from '../datapackage/contract.js';
import { TableFileError, tableTooLarge, tooManyRows, type TableRead } from './contract.js';

const INTEGER = /^-?\d+$/;
const NUMBER = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const COMMA_NUMBER = /^-?\d+(,\d+)?$/;
const BOOLEAN = /^(true|false)$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** An identifier, not a number: a postal code, a business id, an article number. */
const PADDED = /^-?0\d/;

/** How many rows with data are looked at to find the headings below a title. */
const HEADER_SEARCH = 30;

/** Column names from a heading row: an empty one is numbered, a repeated one gets _2, _3. */
export function headerNames(cells: ReadonlyArray<string | null>): string[] {
    const used = new Set<string>();
    return cells.map((cell, i) => {
        const base = cell === null || cell.trim() === '' ? `column_${i + 1}` : cell;
        let name = base;
        for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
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

export interface BuilderOptions {
    maxRows: number;
    maxChars: number;
    header?: 'first' | 'auto';
}

/**
 * Takes the rows of one sheet or file in order. Rows with no value at all are not rows of the table:
 * a spreadsheet writes formatted empty rows by the hundred thousand. Past a limit it goes on counting,
 * so the refusal says how many rows the file has, and keeps nothing.
 */
export class TableBuilder {
    private head: Array<Array<string | null>> = [];
    private header: Array<string | null> | null = null;
    private rows: Array<Array<string | null>> = [];
    private total = 0;
    private chars = 0;
    private skipped = 0;
    private outside = 0;

    constructor(private readonly opts: BuilderOptions) {}

    get empty(): boolean { return this.header === null && this.head.length === 0; }

    /** Rows with data so far, headings included. */
    get size(): number { return this.header ? this.total + 1 : this.head.length; }

    add(cells: Array<string | null>): void {
        const n = filled(cells);
        if (n === 0) return;
        if (this.header) { this.addRow(cells); return; }
        if (this.opts.header !== 'auto') { this.header = trimmedRight(cells); return; }
        this.head.push(cells);
        if (this.head.length >= HEADER_SEARCH) this.settleHeader();
    }

    /** The first row that fills at least two thirds of the widest row: a title above it fills one or two cells. */
    private settleHeader(): void {
        const widest = Math.max(...this.head.map(filled));
        const at = Math.max(0, this.head.findIndex(r => filled(r) * 3 >= widest * 2));
        this.skipped = at;
        this.header = trimmedRight(this.head[at]!);
        const rest = this.head.slice(at + 1);
        this.head = [];
        for (const r of rest) this.addRow(r);
    }

    private addRow(cells: Array<string | null>): void {
        this.total++;
        if (this.total > this.opts.maxRows) { this.rows = []; return; }
        const width = this.header!.length;
        const row = new Array<string | null>(width);
        for (let c = 0; c < width; c++) {
            const v = cells[c] ?? null;
            row[c] = v === '' ? null : v;
            if (v) this.chars += v.length;
        }
        for (let c = width; c < cells.length; c++) if (cells[c] !== null && cells[c] !== '') { this.outside++; break; }
        if (this.chars > this.opts.maxChars) throw tableTooLarge(this.opts.maxChars);
        this.rows.push(row);
    }

    finish(): TableRead {
        if (!this.header) {
            if (!this.head.length) throw new TableFileError('NOT_A_TABLE', 'The file holds no rows.');
            this.settleHeader();
        }
        if (this.total > this.opts.maxRows) throw tooManyRows(this.total, this.opts.maxRows);
        const columns = headerNames(this.header!);
        const types = typeColumns(this.rows, columns);
        return { columns, types, rows: this.rows, skipped: this.skipped, outside: this.outside };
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

/** The type of one column's values. `commas`: they are numbers once decimalPoint() has read them. */
export function columnType(values: ReadonlyArray<string | null | undefined>): { type: FieldType; commas?: boolean } {
    let any = false;
    let integer = true, number = true, comma = true, boolean = true, date = true;
    let decimalComma = false;
    for (const raw of values) {
        if (raw === null || raw === undefined || raw === '') continue;
        any = true;
        const v = raw.trim();
        const padded = PADDED.test(v);
        if (integer && (padded || !INTEGER.test(v))) integer = false;
        if (number && (padded || !NUMBER.test(v))) number = false;
        if (comma) {
            if (padded || !COMMA_NUMBER.test(v)) comma = false;
            else { const at = v.indexOf(','); if (at >= 0 && v.length - at !== 4) decimalComma = true; }
        }
        if (boolean && !BOOLEAN.test(v)) boolean = false;
        if (date && !DATE.test(v)) date = false;
        if (!integer && !number && !comma && !boolean && !date) return { type: 'string' };
    }
    if (!any) return { type: 'string' };
    if (integer) return { type: 'integer' };
    if (number) return { type: 'number' };
    if (comma && decimalComma) return { type: 'number', commas: true };
    if (boolean) return { type: 'boolean' };
    if (date) return { type: 'date' };
    return { type: 'string' };
}
