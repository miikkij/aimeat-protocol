/**
 * @file src/services/table-file/internal/json-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The table inside a JSON file: open data interfaces answer with one more often than with
 *   a spreadsheet. Runs in the reader's own process (./read-bounded.ts), so parsing never holds the node up.
 *
 *   WHICH LIST IS THE TABLE: the one at `rowsAt` when it is named, else the longest list of objects (or
 *   of rows with a heading row) within four levels of the top. A GeoJSON feature is its properties, and
 *   a point's coordinates as `longitude` and `latitude`.
 *
 *   A CELL IS TEXT, as in the other formats, and the column types are read from all of the values. An
 *   object inside a row becomes columns named `outer.inner`; a list inside a row is kept as JSON text.
 * @structure addJsonRows(text, builder, rowsAt?)
 * @usage addJsonRows(decodeText(bytes), builder); return builder.finish();
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: material from the web is taken into a project).
 */
import type { HeadedRows } from '../columns.js';
import { TableFileError } from '../contract.js';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** A list a table can be made of: every item an object, or every item a list (the first one the headings). */
const isTable = (v: unknown): v is unknown[] => Array.isArray(v) && v.length > 0 && (v.every(isObject) || (v.length > 1 && v.every(Array.isArray)));

const LEVELS = 4;

function longestTable(root: unknown): unknown[] | null {
    let best: unknown[] | null = null;
    let level: unknown[] = [root];
    for (let depth = 0; depth <= LEVELS && level.length; depth++) {
        const next: unknown[] = [];
        for (const v of level) {
            if (isTable(v)) { if (!best || v.length > best.length) best = v; } else if (isObject(v)) next.push(...Object.values(v));
        }
        level = next;
    }
    return best;
}

function atPath(root: unknown, path: string): unknown {
    let v = root;
    for (const part of path.split('.').filter(Boolean)) v = isObject(v) || Array.isArray(v) ? (v as Json)[part] : undefined;
    return v;
}

const cell = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** One item as a flat row. A Map, because a file's own names may be `__proto__` or `constructor`. */
function flat(item: Json, into = new Map<string, string | null>(), prefix = '', depth = 0): Map<string, string | null> {
    for (const [k, v] of Object.entries(item)) {
        if (isObject(v) && depth < LEVELS) flat(v, into, `${prefix}${k}.`, depth + 1);
        else into.set(prefix + k, cell(v));
    }
    return into;
}

function feature(item: Json): Json {
    if (item.type !== 'Feature' || !isObject(item.properties)) return item;
    const g = isObject(item.geometry) ? item.geometry : {};
    const at = g.type === 'Point' && Array.isArray(g.coordinates) ? g.coordinates : null;
    return { ...item.properties, ...(at ? { longitude: at[0], latitude: at[1] } : {}) };
}

export function addJsonRows(text: string, builder: HeadedRows, rowsAt?: string): void {
    let root: unknown;
    try {
        root = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
        throw new TableFileError('NOT_A_TABLE', `The file is not valid JSON: ${String((err as Error).message).slice(0, 200)}`);
    }
    const named = rowsAt ? atPath(root, rowsAt) : undefined;
    const table = rowsAt ? (isTable(named) ? named : null) : longestTable(root);
    if (!table) {
        const fields = isObject(root) ? Object.keys(root).slice(0, 20) : [];
        throw new TableFileError('NOT_A_TABLE', `The JSON file has no list of rows${rowsAt ? ` at "${rowsAt}"` : ''}.${fields.length ? ` It holds: ${fields.join(', ')}.` : ''}`, { fields });
    }
    if (Array.isArray(table[0])) {
        for (const row of table as unknown[][]) builder.add(row.map(cell));
        return;
    }
    const rows = (table as Json[]).map(r => flat(feature(r)));
    const columns = new Set<string>();
    for (const r of rows) for (const k of r.keys()) columns.add(k);
    const names = [...columns];
    builder.add(names);
    for (const r of rows) builder.add(names.map(n => r.get(n) ?? null));
}
