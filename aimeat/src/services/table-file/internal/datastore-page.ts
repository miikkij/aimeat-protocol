/**
 * @file src/services/table-file/internal/datastore-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One page of a CKAN datastore's answer, read into its rows or into a survey of the table.
 *   It runs in the reader's own process for a large page and in the node for a small one: which of the two
 *   is decided in ../read-bounded.ts, because a few bytes of JSON become an object of many.
 *
 *   A PAGE HOLDS AT MOST THE ROWS THAT WERE ASKED FOR. A server that answers more is no datastore that
 *   can be read page by page, so its answer is refused.
 *
 *   THE ROWS COME AS ONE JSON LIST and not as objects, so that they are not in the node as objects at all:
 *   the file they are put together into is read as a table in the reader's process as well.
 * @structure DatastorePage · pageRows(bytes, limit, maxBytes) · surveyPage(bytes, limit)
 * @usage const page = pageRows(bytes, 32_000, left);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial: moved from dataproduct/datastore.ts, with the limit on the rows of a
 *     page (security review portion 90).
 */
import type { FieldType } from '../../datapackage-record/contract.js';
import { count, TableFileError, type TableSurvey } from '../contract.js';
import { totalsIn } from '../survey.js';

export interface DatastorePage {
    /** The rows as a JSON list; null when they are longer than `maxBytes` written out. */
    rows: Uint8Array | null;
    count: number;
    /** The rows the publisher says that the whole table has. */
    total: number | null;
}

const SHOWN_ROWS = 3;
const EXAMPLES = 12;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});

function answerOf(bytes: Buffer, limit: number): { records: Json[]; total: number | null; fields: unknown } {
    const r = obj(obj(JSON.parse(bytes.toString('utf8'))).result);
    if (!Array.isArray(r.records)) throw new Error('the datastore answered no rows');
    if (r.records.length > limit) {
        throw new TableFileError('NOT_A_TABLE', `The address answered ${count(r.records.length)} rows where ${count(limit)} at most were asked for, so its rows cannot be read page by page. Nothing was read.`);
    }
    return {
        // The publisher's own row number is no column of the table.
        records: r.records.map(x => { const { _id, ...row } = obj(x); void _id; return row; }),
        total: typeof r.total === 'number' ? r.total : null, fields: r.fields,
    };
}

export function pageRows(bytes: Buffer, limit: number, maxBytes: number): DatastorePage {
    const { records, total } = answerOf(bytes, limit);
    const rows = Buffer.from(JSON.stringify(records));
    return { rows: rows.length > maxBytes ? null : rows, count: records.length, total };
}

const typeOf = (t: string): FieldType => (/^(int|bigint|smallint)/.test(t) ? 'integer' : /^(numeric|float|double|real)/.test(t) ? 'number' : /^bool/.test(t) ? 'boolean' : /^timestamp/.test(t) ? 'datetime' : /^date/.test(t) ? 'date' : 'string');

/** What the publisher's table holds, from its first page: its size, its columns and its first rows. */
export function surveyPage(bytes: Buffer, limit: number): TableSurvey {
    const { records, total, fields: said } = answerOf(bytes, limit);
    const fields = (Array.isArray(said) ? said : []).map(obj).filter(f => typeof f.id === 'string' && f.id !== '_id').map(f => ({ id: f.id as string, type: String(f.type) }));
    const text = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
    const totals = totalsIn(fields.map(f => f.id), records);
    const ofColumn = (name: string): string[] => totals.filter(t => t.column === name).map(t => t.value);
    return {
        rows: total ?? records.length,
        columns: fields.map(f => ({
            name: f.id, type: typeOf(f.type), examples: [...new Set(records.map(r => text(r[f.id])).filter((v): v is string => !!v))].slice(0, EXAMPLES),
            ...(ofColumn(f.id).length ? { totals: ofColumn(f.id) } : {}),
        })),
        sample: records.slice(0, SHOWN_ROWS).map(r => Object.fromEntries(fields.map(f => [f.id, text(r[f.id])]))),
    };
}
