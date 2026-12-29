/**
 * @file src/services/dataproduct/internal/aggregate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The figures of a data product: its combined and filtered rows grouped and counted into
 *   summary tables (`aggregate`). A product with `aggregate` publishes ONLY these tables, so a reader of
 *   the figures never gets the rows behind them.
 *
 *   WHAT THE RESULT IS HELD TO. The audience rule is the sources' own (build.ts): a count over private
 *   rows is private, because a small group can name what it counts. The groups are sorted by their
 *   values, so the same rows always give the same bytes and an unchanged source gives no new version.
 *   An empty cell is a group of its own and is left out of sum, avg, min, max and count_distinct. With
 *   no `by` there is one row, also over no rows: 0 for the counts and the sum, empty for the others.
 *
 *   A TIME GROUP is a day, a week (its Monday) or a month (2026-12), in the aggregate's `timezone`
 *   (UTC without one). A value with no offset is already somebody's wall clock, so its own date counts.
 * @structure SummaryInput · summarise
 * @usage const tables = summarise(def.aggregate, inputs, transformations);
 * @version-history
 *   2026-12-29 — The words of a summary's transformation are what madeFigures reads, said where they are written.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { FieldType, TableSchema } from '../../datapackage-record/contract.js';
import {
    DataProductError, type AggregateSpec, type DatePart, type FilterSpec, type GroupSpec, type MeasureSpec,
} from '../../dataproduct-record/definition.js';

type Row = Record<string, unknown>;

/** One combined table with its types settled. `inferred`: the columns whose type was read off the values. */
export interface SummaryInput { name: string; rows: Row[]; schema: TableSchema; inferred: ReadonlySet<string> }
export interface SummaryTable { name: string; rows: Row[]; schema: TableSchema; inferred: string[] }

const BY = 'dataproduct';

const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === '';
const DATED = /^(\d{4}-\d{2}-\d{2})(?:$|[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$)/;

/** The calendar date of a value in a zone, as 2026-12-22, or null when it is not a date. */
function dateIn(value: unknown, local: Intl.DateTimeFormat): string | null {
    const text = value instanceof Date ? value.toISOString() : String(value).trim();
    const m = DATED.exec(text);
    if (!m) return null;
    const day = new Date(`${m[1]}T00:00:00Z`);
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== m[1]) return null;
    if (!m[2]) return m[1]!;
    const at = new Date(text.replace(' ', 'T'));
    return Number.isNaN(at.getTime()) ? null : local.format(at);
}

/** The group a date belongs to: itself, its week's Monday, or its month. */
function partOf(date: string, part: DatePart): string {
    if (part === 'day') return date;
    if (part === 'month') return date.slice(0, 7);
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
}

/** Numbers as numbers, everything else as text by code unit, an empty value last: one order on every machine. */
function compare(a: unknown, b: unknown): number {
    if (isEmpty(a) || isEmpty(b)) return Number(isEmpty(a)) - Number(isEmpty(b));
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const x = String(a); const y = String(b);
    return x < y ? -1 : x > y ? 1 : 0;
}

/** Without the last digits a floating-point sum leaves (0.1 + 0.2), which would differ with the order of the rows. */
const tidy = (n: number): number => Number(n.toPrecision(14));

function valueOf(m: MeasureSpec, rows: Row[]): unknown {
    if (m.fn === 'count' && !m.column) return rows.length;
    const values = rows.map(r => r[m.column!]).filter(v => !isEmpty(v));
    switch (m.fn) {
        case 'count': return values.length;
        case 'count_distinct': return new Set(values.map(v => (typeof v === 'string' ? v : JSON.stringify(v)))).size;
        case 'sum': return tidy((values as number[]).reduce((s, v) => s + v, 0));
        case 'avg': return values.length ? tidy((values as number[]).reduce((s, v) => s + v, 0) / values.length) : null;
        case 'min': return values.length ? values.reduce((x, v) => (compare(v, x) < 0 ? v : x)) : null;
        case 'max': return values.length ? values.reduce((x, v) => (compare(v, x) > 0 ? v : x)) : null;
    }
}

function typeOf(m: MeasureSpec, types: Map<string, FieldType>): FieldType {
    if (m.fn === 'count' || m.fn === 'count_distinct') return 'integer';
    if (m.fn === 'avg') return 'number';
    const of = types.get(m.column!) ?? 'string';
    return m.fn === 'sum' && of !== 'integer' ? 'number' : of;
}

const whereWords = (where: FilterSpec[]): string => where.map(f => `${f.column} ${f.op} ${JSON.stringify(f.value)}`).join(' and ');
const groupWords = (g: GroupSpec): string => (g.part ? `${g.part} of ${g.column}` : g.column);

/** Every summary table a definition asks for. `passes` is the product filter's own test of one cell. */
export function summarise(
    specs: AggregateSpec[], inputs: SummaryInput[], passes: (cell: unknown, f: FilterSpec) => boolean,
    transformations: Array<{ by: string; what: string }>,
): SummaryTable[] {
    return specs.map(spec => {
        const input = spec.from ? inputs.find(i => i.name === spec.from) : inputs[0];
        if (!input) {
            throw new DataProductError('UNKNOWN_TABLE', `The aggregate "${spec.resource}" reads the table "${spec.from}", which this product does not build. Its tables: ${inputs.map(i => i.name).join(', ')}.`);
        }
        if (!spec.from && inputs.length > 1) {
            throw new DataProductError('UNKNOWN_TABLE', `This product builds several tables, so the aggregate "${spec.resource}" must say which one it reads in \`from\`: ${inputs.map(i => i.name).join(', ')}.`);
        }
        const types = new Map(input.schema.fields.map(f => [f.name, f.type]));
        const known = (column: string, where: string): void => {
            if (!types.has(column)) {
                throw new DataProductError('UNKNOWN_COLUMN', `The aggregate "${spec.resource}" ${where} "${column}", which the table "${input.name}" does not have after the mapping. Its columns: ${[...types.keys()].join(', ')}.`);
            }
        };
        for (const g of spec.by) known(g.column, 'groups by');
        for (const m of spec.measures) {
            if (m.column) known(m.column, `counts "${m.name}" from`);
            for (const f of m.where ?? []) known(f.column, `counts "${m.name}" where`);
            if ((m.fn === 'sum' || m.fn === 'avg') && input.rows.some(r => !isEmpty(r[m.column!]) && typeof r[m.column!] !== 'number')) {
                throw new DataProductError('NOT_A_NUMBER', `"${m.name}" is the ${m.fn} of "${m.column}", and some rows have a value there that is not a number. Give the column the type number in \`columns\`, or count it instead.`, 400);
            }
        }

        // eslint-disable-next-line aimeat/no-raw-locale-format -- a day key in the summary's own zone, not a display
        const local = new Intl.DateTimeFormat('en-CA', { timeZone: spec.timezone ?? 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
        const groups = new Map<string, { key: unknown[]; rows: Row[] }>();
        if (!spec.by.length) groups.set('', { key: [], rows: input.rows });
        else for (const row of input.rows) {
            const key = spec.by.map(g => {
                const cell = row[g.column];
                if (isEmpty(cell)) return null;
                if (!g.part) return cell;
                const date = dateIn(cell, local);
                if (!date) throw new DataProductError('NOT_A_DATE', `The aggregate "${spec.resource}" groups by the ${g.part} of "${g.column}", and some rows have a value there that is not a date (2026-12-22, or 2026-12-22T08:00:00Z).`, 400);
                return partOf(date, g.part);
            });
            const id = JSON.stringify(key);
            const group = groups.get(id);
            if (group) group.rows.push(row); else groups.set(id, { key, rows: [row] });
        }

        const rows = [...groups.values()]
            .sort((a, b) => a.key.map((v, i) => compare(v, b.key[i])).find(n => n !== 0) ?? 0)
            .map(g => Object.fromEntries([
                ...spec.by.map((b, i) => [b.name, g.key[i]]),
                ...spec.measures.map(m => [m.name, valueOf(m, m.where?.length ? g.rows.filter(r => m.where!.every(f => passes(r[f.column], f))) : g.rows)]),
            ]) as Row);

        // madeFigures (services/datapackage-record/share-versions.ts) reads these words: they say that the version has figures.
        transformations.push({ by: BY, what: spec.by.length ? `grouped ${input.name} by ${spec.by.map(groupWords).join(', ')} into ${spec.resource}` : `summarised ${input.name} into ${spec.resource}` });
        for (const m of spec.measures) {
            transformations.push({ by: BY, what: `${m.name} is the ${m.fn} of ${m.column ?? 'rows'}${m.where?.length ? ` where ${whereWords(m.where)}` : ''}` });
        }
        return {
            name: spec.resource, rows,
            schema: {
                fields: [
                    ...spec.by.map(g => ({ name: g.name, type: (g.part ? (g.part === 'month' ? 'string' : 'date') : types.get(g.column)!) as FieldType, ...(g.description ? { description: g.description } : {}) })),
                    ...spec.measures.map(m => ({ name: m.name, type: typeOf(m, types), ...(m.description ? { description: m.description } : {}) })),
                ],
            },
            // A figure whose type follows a column that was typed off its values may settle to the published type.
            inferred: [
                ...spec.by.filter(g => !g.part && input.inferred.has(g.column)).map(g => g.name),
                ...spec.measures.filter(m => m.column && ['sum', 'min', 'max'].includes(m.fn) && input.inferred.has(m.column)).map(m => m.name),
            ],
        };
    });
}
