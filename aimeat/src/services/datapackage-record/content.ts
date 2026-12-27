/**
 * @file src/services/datapackage-record/content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the rows of a data package are: the latest state (`current`), values over time
 *   (`time_series`) or one event per row (`events`), and which column says when. A producer states it;
 *   this file checks the statement against the tables and counts the days the rows cover, so the period
 *   a reader is shown comes from the rows and never from the producer's words.
 *
 *   With several tables, the time column is the one of every table that has a date column of that name.
 * @structure readContent(raw) · contentView(content) · checkContent(content, tables) · timeColumnOf(content, schema) · periodOf(rows, column)
 * @usage
 *   const c = readContent(body.content); if (typeof c === 'string') return refuse(c);
 *   const bad = checkContent(c, tables);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (content kind, time column, period).
 */
import { CONTENT_KINDS, type ContentKind, type PackageContent, type ResourcePeriod, type TableSchema } from './contract.js';

/** `{ kind, time_column? }` as a caller sends it, normalised; undefined when absent, or a sentence naming what is wrong. */
export function readContent(raw: unknown): PackageContent | undefined | string {
    if (raw === undefined || raw === null) return undefined;
    const c = raw as { kind?: unknown; time_column?: unknown; timeColumn?: unknown };
    if (typeof raw !== 'object' || Array.isArray(raw) || !CONTENT_KINDS.includes(c.kind as ContentKind)) {
        return `content is { kind, time_column? }, kind one of ${CONTENT_KINDS.join(', ')}.`;
    }
    const column = c.time_column ?? c.timeColumn;
    if (column !== undefined && (typeof column !== 'string' || !column.trim())) return 'content.time_column is the name of a date column.';
    const timeColumn = typeof column === 'string' ? column.trim() : undefined;
    if (c.kind !== 'current' && !timeColumn) return `content.kind "${String(c.kind)}" needs content.time_column: the date column that says when each row is from.`;
    return { kind: c.kind as ContentKind, ...(timeColumn ? { timeColumn } : {}) };
}

/** The content as an API answer names it. */
export function contentView(c: PackageContent): Record<string, unknown> {
    return {
        kind: c.kind, ...(c.timeColumn ? { time_column: c.timeColumn } : {}),
        ...(c.history ? { history: { keep_months: c.history.keepMonths, since: c.history.since } } : {}),
    };
}

/** The time column of one table, or undefined when the content names none or this table has no such date column. */
export function timeColumnOf(content: PackageContent | undefined, schema: TableSchema): string | undefined {
    const f = content?.timeColumn ? schema.fields.find(x => x.name === content.timeColumn) : undefined;
    return f && (f.type === 'date' || f.type === 'datetime') ? f.name : undefined;
}

/** Why the content does not hold for these tables, or null. */
export function checkContent(content: PackageContent | undefined, tables: Array<{ name: string; schema: TableSchema }>): string | null {
    if (!content?.timeColumn || tables.some(t => timeColumnOf(content, t.schema))) return null;
    const named = tables.map(t => t.schema.fields.find(f => f.name === content.timeColumn)).find(Boolean);
    const dated = [...new Set(tables.flatMap(t => t.schema.fields).filter(f => f.type === 'date' || f.type === 'datetime').map(f => f.name))];
    return `content.time_column "${content.timeColumn}" ${named ? `has the type ${named.type}, and a time column is a date or a datetime` : 'is no column of the tables'}. `
        + (dated.length ? `The date columns are ${dated.join(', ')}.` : 'The tables have no date column: give one the type date in columns.');
}

/** The days the rows cover, by the day each cell names. Undefined when no row has one. */
export function periodOf(rows: Array<Record<string, unknown>>, column: string | undefined): ResourcePeriod | undefined {
    if (!column) return undefined;
    const days = new Set<string>();
    for (const r of rows) {
        const v = r?.[column];
        if (v === null || v === undefined || v === '') continue;
        days.add((v instanceof Date ? v.toISOString() : String(v).trim()).slice(0, 10));
    }
    if (!days.size) return undefined;
    let from = ''; let to = '';
    for (const d of days) { if (!from || d < from) from = d; if (d > to) to = d; }
    return { from, to, days: days.size };
}
