/**
 * @file src/services/dataproduct/internal/shape.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape a data product promises its readers, and what a run would change in it.
 *
 *   THE RULE. A new column is allowed. A table or a column that goes away, and a column whose type
 *   changes, stop the run (409 SHAPE_CHANGED): no version is published, the readers keep the last one,
 *   and the refusal names each change and the owner's apps and products that read it (./data-links.ts).
 *   A run started by hand accepts the new shape once with `accept_shape_change: true`. A schedule and a
 *   source change never accept.
 *
 *   TWO CHECKS, because one of them is blind to a renamed source field. A source that names its
 *   `columns` publishes every named column whether or not the source still has it, so a field renamed at
 *   the source became a column of empty values with the schema unchanged.
 *     THE SOURCE (settleSource): the definition remembers, per source, which columns every row of the
 *       last good run had (`always`), which only some had (`some`), and which the source's own locked
 *       schema declared (`declared`). A column every row had and no row has now is missing. So is a
 *       column the schema declared and neither the schema nor a row has now. A column only some rows had
 *       is optional: it stays, empty. An emptied source says nothing about its columns, so they all
 *       stay. A source whose own fields changed in the definition starts again with no memory.
 *     THE TABLES (settleTables): the tables about to be published against the newest version's.
 *       A type that was inferred from the rows is not a promise the source made, so the column keeps the
 *       published type while every value still fits it, and a column that never held a value takes the
 *       type of its first values. A whole number is a number, so integer and number replace each other.
 *
 *   A column left out because a data map now marks it personal is not refused: keeping it published
 *   would keep the personal data readable.
 * @structure ShapeChange · SourceShape · specKeyOf · presenceOf · declaredColumns · usesColumn ·
 *   settleSource · settleTables · changeWords · shapeRefusal
 * @usage const { source, missing, shape } = settleSource(resolved, spec, def.sourceShapes?.[spec.id], c => usesColumn(def, spec.id, c), true);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { createHash } from 'node:crypto';
import type { FieldType, SchemaField, TableSchema } from '../../datapackage-record/contract.js';
import { fits, inferSchema } from '../../datapackage/table.js';
import type { CurrentTables } from '../../datapackage/current-tables.js';
import { atPath } from '../../workflow/engine-step-rows.js';
import { coerceTo, type Combined, type SourceTable } from './combine.js';
import {
    aggregatedColumns, DataProductError, type DataProductDefinition, type ShapeChange, type SourceColumns, type SourceShape, type SourceSpec,
} from '../../dataproduct-record/definition.js';

export type { ShapeChange, SourceShape } from '../../dataproduct-record/definition.js';

/** Which definition of a source a remembered shape belongs to: every field that decides what it reads. */
export function specKeyOf(spec: SourceSpec): string {
    // Its id and its table's name decide nothing of what it reads.
    const reads = { ...spec, id: undefined, resource_name: undefined };
    return createHash('sha256').update(JSON.stringify(reads)).digest('hex').slice(0, 16);
}

/** Which columns every row of a source has, and which only some have, before absent ones become empty cells. */
export function presenceOf(rows: unknown[], columns: SourceColumns | undefined): { always: string[]; some: string[] } {
    const count = new Map<string, number>();
    const add = (c: string) => count.set(c, (count.get(c) ?? 0) + 1);
    for (const raw of rows) {
        const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : { value: raw };
        if (!columns) for (const [k, v] of Object.entries(row)) { if (v !== undefined) add(k); }
        else if (Array.isArray(columns)) for (const c of new Set(columns)) { if (row[c] !== undefined) add(c); }
        else for (const [c, path] of Object.entries(columns)) if (atPath(row, path) !== undefined) add(c);
    }
    const all = [...count];
    return { always: all.filter(([, n]) => n === rows.length).map(([c]) => c), some: all.filter(([, n]) => n < rows.length).map(([c]) => c) };
}

/** The columns a source's own schema declares, by the names the source hands them on with. */
export function declaredColumns(names: string[], columns: SourceColumns | undefined): string[] {
    if (!columns) return names;
    const has = new Set(names);
    if (Array.isArray(columns)) return columns.filter(c => has.has(c));
    return Object.entries(columns).filter(([, path]) => has.has(path) || has.has(path.split('.')[0]!)).map(([c]) => c);
}

/** Does the product read this column of the source: through the mapping (all of them without one) or as a join key? */
export function usesColumn(def: Pick<DataProductDefinition, 'columns' | 'combine' | 'aggregate' | 'filter'>, source: string, column: string): boolean {
    const key = def.combine.key;
    if (key && [key.left, ...(Array.isArray(key.right) ? key.right : [key.right])].includes(`${source}.${column}`)) return true;
    const mapped = (def.columns ?? []).filter(c => c.source === source);
    const names = mapped.length ? mapped.filter(c => c.from === column && c.include !== false).map(c => c.name ?? c.from) : [column];
    // A summary reads only the columns it names; a join may have given a right column its source's id.
    const read = aggregatedColumns(def);
    return read ? names.some(n => read.has(n) || read.has(`${n}_${source.toLowerCase()}`)) : names.length > 0;
}

export interface SettledSource<T extends SourceTable> {
    source: T;
    /** Columns the product uses that the source no longer has. */
    missing: string[];
    /** What to remember when this build publishes. */
    shape: SourceShape;
}

/**
 * Compare a source with what the last good run saw, and give back the columns that belong to it.
 * `keepMissing` puts a missing column in as empty cells, so a build that is refused for it can still
 * name every other change; an accepted build leaves it out.
 */
export function settleSource<T extends SourceTable>(
    source: T, spec: SourceSpec, remembered: SourceShape | undefined, uses: (column: string) => boolean, keepMissing: boolean,
): SettledSource<T> {
    const known = remembered && remembered.spec === specKeyOf(spec) ? remembered : undefined;
    const now = source.presence ?? { always: [], some: [] };
    const present = new Set([...now.always, ...now.some]);
    const declared = source.declared ?? [];
    const declaredNow = new Set(declared);
    const empty = source.rows.length === 0;
    const wasDeclared = new Set(known?.declared ?? []);
    const wasAlways = new Set(known?.always ?? []);
    const columnsBefore = known ? [...new Set([...known.always, ...known.some, ...known.declared])] : [];
    const missing: string[] = [];
    const stay: string[] = [];
    for (const c of columnsBefore) {
        if (present.has(c) || declaredNow.has(c)) continue;
        if (uses(c) && (wasDeclared.has(c) || (wasAlways.has(c) && !empty))) missing.push(c);
        else stay.push(c);
    }
    const carried = [...stay, ...(keepMissing ? missing : [])];
    const columns = [...source.columns, ...carried.filter(c => !source.columns.includes(c))];
    // A source whose every column is personal stays so: a carried column is one of them.
    const wasPersonal = new Set(known?.personal ?? []);
    const allPersonal = source.columns.length > 0 && source.columns.every(c => source.personal.has(c));
    const personal = new Set([...source.personal, ...carried.filter(c => allPersonal || wasPersonal.has(c))]);
    const always = empty && known ? known.always.filter(c => !missing.includes(c)) : now.always;
    const some = [...new Set([...now.some, ...stay, ...(known?.always ?? []).filter(c => declaredNow.has(c)), ...(known?.some ?? []).filter(c => declaredNow.has(c))])]
        .filter(c => !always.includes(c));
    return {
        source: { ...source, columns, personal }, missing,
        shape: { spec: specKeyOf(spec), always, some, declared, ...(personal.size ? { personal: [...personal] } : {}) },
    };
}

const NUMERIC: readonly FieldType[] = ['integer', 'number'];
/** May a reader of `from` read `to` without a change on its side? */
const sameToReader = (from: FieldType, to: FieldType): boolean => from === to || from === 'any' || (NUMERIC.includes(from) && NUMERIC.includes(to));

/** Every value as it is, not after a conversion: "007" is a name, and would become 7. */
const fitsAs = (rows: Array<Record<string, unknown>>, column: string, type: FieldType): boolean => rows.every(r => fits(r[column], type));

/**
 * The tables about to be published against the newest version's: the resources with the types that keep
 * the promise, and what still changes for a reader. `hadValue` reads the published rows, and is asked
 * only about a column whose type would change.
 */
export async function settleTables(
    current: CurrentTables | null, combined: Combined, hadValue: (table: string, column: string) => Promise<boolean>,
): Promise<{ resources: Combined['resources']; changes: ShapeChange[] }> {
    if (!current) return { resources: combined.resources, changes: [] };
    const changes: ShapeChange[] = [];
    const next = new Map(combined.resources.map(r => [r.name, r]));
    const settled = new Map<string, Combined['resources'][number]>();
    for (const before of current.tables) {
        const res = next.get(before.name);
        if (!res) { changes.push({ kind: 'table_removed', table: before.name }); continue; }
        const schema: TableSchema = res.schema === 'infer' ? inferSchema(res.rows) : res.schema;
        const fields = new Map(schema.fields.map(f => [f.name, f]));
        const inferred = res.schema === 'infer' ? null : new Set(res.inferred ?? []);
        const keep = new Map<string, FieldType>();
        for (const was of before.schema.fields) {
            const is = fields.get(was.name);
            if (!is) {
                if (!combined.personalLeftOut.includes(was.name)) changes.push({ kind: 'column_removed', table: before.name, column: was.name });
                continue;
            }
            if (is.type === was.type) continue;
            const isInferred = !inferred || inferred.has(was.name);
            // An inferred number stays the kind of number it was while it can.
            if (sameToReader(was.type, is.type)) {
                if (isInferred && was.type === 'number') keep.set(was.name, was.type);
                continue;
            }
            // A column that never held a value was called a string with nothing to go on.
            if (was.type === 'string' && !(await hadValue(before.name, was.name))) continue;
            if (isInferred && fitsAs(res.rows, was.name, was.type)) { keep.set(was.name, was.type); continue; }
            changes.push({ kind: 'type_changed', table: before.name, column: was.name, from: was.type, to: is.type });
        }
        if (!keep.size) continue;
        const kept: SchemaField[] = schema.fields.map(f => {
            const type = keep.get(f.name);
            return type ? { name: f.name, type, ...(isPlaceholder(f) ? {} : f.description ? { description: f.description } : {}) } : f;
        });
        settled.set(res.name, {
            ...res, schema: { ...schema, fields: kept },
            rows: res.rows.map(r => ({ ...r, ...Object.fromEntries([...keep].map(([c, type]) => [c, coerceTo(r[c], type)])) })),
        });
    }
    return { resources: combined.resources.map(r => settled.get(r.name) ?? r), changes };
}

/** The description inferSchema gives a column with no value: it no longer holds once the type is kept. */
const isPlaceholder = (f: SchemaField): boolean => /^No value in any row/.test(f.description ?? '');

/** One change in a sentence. The words name columns, never who reads them: a package's readers see them. */
export function changeWords(c: ShapeChange): string {
    switch (c.kind) {
        case 'source_column_missing': return `source ${c.source} no longer has the column "${c.column}"${c.published_as ? ` (published as "${c.published_as}")` : ''}`;
        case 'table_removed': return `the table "${c.table}" would be gone`;
        case 'column_removed': return `the column "${c.column}" of the table "${c.table}" would be gone`;
        case 'type_changed': return `the column "${c.column}" of the table "${c.table}" would change from ${c.from} to ${c.to}`;
    }
}

const NAMED = 8;

/** The refusal of a run that would change the shape: every change, and the three ways on. */
export function shapeRefusal(changes: ShapeChange[], details: Record<string, unknown>): DataProductError {
    const named = changes.slice(0, NAMED).map(changeWords).join('; ');
    const more = changes.length > NAMED ? `; and ${changes.length - NAMED} more` : '';
    return new DataProductError('SHAPE_CHANGED',
        `This run would change the shape its readers rely on: ${named}${more}. No version was published, and readers keep the last one. `
        + 'If the change is a mistake, correct the source or the columns of the product. If it is meant and nobody reads what goes away, run it once by hand with accept_shape_change: true. '
        + 'If somebody reads it, publish the new shape as another product beside this one, move the readers, and delete the old one when nobody reads it.',
        409, changes.find(c => c.source)?.source, details);
}
