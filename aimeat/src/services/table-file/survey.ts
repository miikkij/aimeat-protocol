/**
 * @file src/services/table-file/survey.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a table holds, without keeping its rows: how many there are, and for each column its
 *   type, its values when there are few, or the first and the last of them. It is read before a filter
 *   is applied, because a filter compares by the type of the whole column, and it is what a caller needs
 *   to choose a part of a table that is past the row limit.
 *
 *   A ROW THAT ADDS UP OTHERS ("Yhteensä", "Total") is named: a sum over such a column counts everything
 *   twice, and nothing in the result shows it.
 * @structure Surveyor (add, finish) · surveyRows(columns, rows) · totalsIn(columns, rows) ·
 *   rowPicker(survey, ask) · tableInWords(survey)
 * @usage const s = new Surveyor('auto'); each(cells => s.add(cells)); const { rows, columns } = s.finish();
 * @version-history
 *   2026-12-26 — A row is looked at as far as it goes, not as far as the headings (security review, portion 80).
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: a part of a large file).
 */
import type { FieldType } from '../datapackage-record/contract.js';
import { columnsByName, parseFilter, ROW_KEY, rowMatcher } from '../datapackage-record/odata.js';
import { ColumnTyper, decimalPoint, HeadedRows, headerNames, type RowPick } from './columns.js';
import { count, TableFileError, type ColumnSurvey, type TableAsk, type TableSurvey } from './contract.js';

const VALUES_KEPT = 12;
const EXAMPLES = 3;
const SAMPLE_ROWS = 3;
const COLUMNS_NAMED = 60;
const TEXT_KEPT = 60;

/** The words a statistics table names its totals with, at the start of the cell or at its end ("Rented homes, total"). */
const TOTAL = /^(yhteensä|kaikki|koko maa|summa|total|totals|all|sum|grand total|totalt|samtliga|hela landet|insgesamt|totaal|ensemble)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(yhteensä|total|totals|totalt|insgesamt|totaal)\s*[)\]]?$/iu;
const TOTALS_KEPT = 12;

/** Whether a cell names the sum of others. */
export const isTotal = (cell: string): boolean => TOTAL.test(cell.trim());

const short = (s: string): string => (s.length > TEXT_KEPT ? `${s.slice(0, TEXT_KEPT - 1)}…` : s);

class Column {
    private readonly typer = new ColumnTyper();
    private values: Set<string> | null = new Set();
    private readonly examples: string[] = [];
    private low: string | null = null;
    private high: string | null = null;
    private min = Infinity;
    private max = -Infinity;
    private readonly totals = new Set<string>();

    see(raw: string | null | undefined): void {
        if (raw === null || raw === undefined || raw === '') return;
        this.typer.see(raw);
        if (this.values && !this.values.has(raw)) {
            if (this.examples.length < EXAMPLES) this.examples.push(raw);
            this.values.add(raw);
            if (this.values.size > VALUES_KEPT) this.values = null;
        }
        if (this.low === null || raw < this.low) this.low = raw;
        if (this.high === null || raw > this.high) this.high = raw;
        if (this.typer.numeric) {
            const n = Number(decimalPoint(raw));
            if (n < this.min) this.min = n;
            if (n > this.max) this.max = n;
        } else if (this.totals.size < TOTALS_KEPT && !this.totals.has(raw) && isTotal(raw)) this.totals.add(raw);
    }

    kind(): { type: FieldType; commas?: boolean } { return this.typer.result(); }

    about(name: string): ColumnSurvey {
        const { type } = this.kind();
        const number = type === 'integer' || type === 'number';
        // A period written as text (2026-M01, 2026Q3) has an order a reader understands; other text has none.
        const range = this.low !== null && (number || type === 'date' || (/^\d{4}\D/.test(this.low) && /^\d{4}\D/.test(this.high!)));
        return {
            name, type,
            ...(this.values ? { values: [...this.values].map(short) }
                : range ? { from: number ? String(this.min) : this.low!, to: number ? String(this.max) : this.high! }
                    : { examples: this.examples.map(short) }),
            ...(this.totals.size ? { totals: [...this.totals].map(short) } : {}),
        };
    }
}

export class Surveyor extends HeadedRows {
    private names: string[] = [];
    private cols: Column[] = [];
    private readonly sample: Array<Array<string | null>> = [];
    private rows = 0;

    protected headed(header: Array<string | null>): void {
        this.names = headerNames(header);
        this.cols = this.names.map(() => new Column());
    }

    protected take(cells: Array<string | null>): void {
        this.rows++;
        if (this.sample.length < SAMPLE_ROWS) this.sample.push(cells.slice(0, this.names.length));
        // A short row under a wide heading row has nothing to see past its own end.
        const width = Math.min(this.cols.length, cells.length);
        for (let c = 0; c < width; c++) this.cols[c]!.see(cells[c]);
    }

    /** Every column's type, for the comparison of a filter. */
    kinds(): Array<{ name: string; type: FieldType; commas?: boolean }> {
        return this.names.map((name, i) => ({ name, ...this.cols[i]!.kind() }));
    }

    finish(): TableSurvey {
        this.settle();
        const shown = this.names.slice(0, COLUMNS_NAMED);
        return {
            rows: this.rows, columns: shown.map((n, i) => this.cols[i]!.about(n)),
            ...(this.names.length > shown.length ? { more_columns: this.names.length - shown.length } : {}),
            sample: this.sample.map(r => Object.fromEntries(shown.map((n, i) => [n, r[i] === null || r[i] === undefined || r[i] === '' ? null : short(r[i])]))),
        };
    }
}

/** The cells that add up others, by column. A table crossed by several subjects has a total of each. */
export function totalsIn(columns: string[], rows: ReadonlyArray<Record<string, unknown>>): Array<{ column: string; value: string }> {
    return columns.flatMap(column => {
        const seen = new Set<string>();
        for (const r of rows) {
            const v = r[column];
            if (typeof v !== 'string' || seen.has(v)) continue;
            seen.add(v);
        }
        return [...seen].filter(isTotal).slice(0, TOTALS_KEPT).map(v => ({ column, value: short(v) }));
    });
}

const WORDS_COLUMNS = 25;
const WORDS_CHARS = 2000;

/** The survey as a sentence, for a refusal that has to say what the caller can choose. */
export function tableInWords(t: TableSurvey): string {
    const one = (c: ColumnSurvey): string => {
        const holds = c.values?.length ? c.values.join(', ') : c.from !== undefined ? `${c.from} to ${c.to}` : c.examples?.length ? `for example ${c.examples.join(', ')}` : '';
        return `${c.name} (${c.type === 'string' ? 'text' : c.type}${holds ? `: ${holds}` : ''})`;
    };
    let words = '';
    let shown = 0;
    for (const c of t.columns.slice(0, WORDS_COLUMNS)) {
        const next = `${words ? '; ' : ''}${one(c)}`;
        if (words.length + next.length > WORDS_CHARS) break;
        words += next;
        shown++;
    }
    const rest = t.columns.length + (t.more_columns ?? 0) - shown;
    return `The table has ${count(t.rows)} rows. Its columns: ${words}${rest > 0 ? `; and ${rest} more` : ''}.`;
}

/** The same for a table that is read already. */
export function surveyRows(columns: string[], rows: ReadonlyArray<Record<string, unknown>>): TableSurvey {
    const s = new Surveyor('first');
    s.add(columns);
    for (const r of rows) s.add(columns.map(c => (r[c] === null || r[c] === undefined ? null : String(r[c]))));
    return s.finish();
}

/** The rows and columns `ask` keeps, or a TableFileError that says what in it does not fit the table. */
export function rowPicker(survey: Surveyor, ask: Pick<TableAsk, 'filter' | 'columns'>): RowPick {
    const kinds = survey.kinds();
    const names = kinds.map(k => k.name);
    let at: number[] | undefined;
    if (ask.columns?.length) {
        const missing = ask.columns.filter(c => !names.includes(c));
        if (missing.length) throw new TableFileError('NO_SUCH_COLUMN', `The table has no column ${missing.map(c => `"${short(c)}"`).join(', ')}.${columnList(names)}`);
        at = [...new Set(ask.columns)].map(c => names.indexOf(c));
    }
    if (!ask.filter?.trim()) return at ? { at } : {};
    const schema = { fields: kinds.map(k => ({ name: k.name, type: k.type })) };
    const known = columnsByName(schema);
    if (!names.includes(ROW_KEY)) known.delete(ROW_KEY);
    const got = parseFilter(ask.filter, schema, 'filter', known);
    if (!got.ok) throw new TableFileError('BAD_FILTER', `${got.message}${columnList(names)}`);
    // Text sorts letter by letter, so "9" comes after "10" and "1,234" before "1000".
    const asText = got.value.find(f => ['gt', 'ge', 'lt', 'le'].includes(f.op) && schema.fields.find(x => x.name === f.field)?.type === 'string' && /^-?[\d.,]+$/.test(String(f.value)) && !/^(19|20)\d{2}$/.test(String(f.value)));
    if (asText) throw new TableFileError('BAD_FILTER', `The column "${short(asText.field)}" holds text, not only numbers, so it has no order that ${asText.op} ${String(asText.value)} could mean. Compare it with eq or contains.`);
    const passes = rowMatcher(got.value, schema);
    const read = [...new Set(got.value.map(f => f.field))].map(field => ({ field, i: names.indexOf(field), kind: kinds.find(k => k.name === field)! }));
    return {
        ...(at ? { at } : {}),
        keep: cells => {
            const row = Object.create(null) as Record<string, unknown>;
            for (const { field, i, kind } of read) row[field] = typed(cells[i], kind);
            return passes(row);
        },
    };
}

const columnList = (names: string[]): string => ` Its columns: ${names.slice(0, COLUMNS_NAMED).join(', ')}.`;

/** A cell as the finished table holds it, so a filter here and one on the stored rows choose the same rows. */
function typed(raw: string | null | undefined, kind: { type: FieldType; commas?: boolean }): unknown {
    if (raw === null || raw === undefined || raw === '') return null;
    switch (kind.type) {
        case 'integer':
        case 'number': return Number(kind.commas ? decimalPoint(raw) : raw);
        case 'boolean': return raw.trim().toLowerCase() === 'true';
        case 'date': return raw.trim();
        default: return raw;
    }
}
