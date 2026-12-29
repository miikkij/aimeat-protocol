/**
 * @file src/services/ai-tools-inventory/import.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's own list of AI tools, as CSV, into the inventory (record.ts): for
 *   example what a network log or a software inventory names. Each program the list names gets or
 *   keeps one row; the row says how many lines of the last imported list named it and when that
 *   list came. A program the node has not seen connect reads `reported`.
 *
 *   THE SHAPE IT TAKES. Comma, semicolon or tab separated, quoted fields allowed. With a header
 *   row, the program is the column named program, name, tool, application, app, client or software,
 *   and optional columns last_seen and first_seen hold dates; without one, the first column is the
 *   program. Nothing else in a line is read or kept: a user name or an address in another column
 *   never reaches the inventory.
 *
 *   ALL OR NOTHING, AND CAPPED. A list over IMPORT_MAX_CHARS characters or IMPORT_MAX_ROWS lines, an
 *   unterminated quote, a line with no program or with a date that is not one, and a list whose new
 *   programs do not fit the collection are refused before anything is written, with the line.
 *
 *   Reading a cell by position goes through Array.prototype.at and iteration, never an index
 *   expression, so every read of the request's text has a name the field-reach measurement places.
 * @structure IMPORT_MAX_CHARS · IMPORT_MAX_ROWS · ParsedToolList · parseToolList · importToolList
 * @usage const out = await importToolList({ storage, config }, csvText);
 * @version-history
 *   v1.0.2 — 2026-12-29 — Comment: the places come from every row nobody signed in with (record.ts).
 *   v1.0.1 — 2026-12-26 — The room for a list counts the registration-only rows past their share,
 *     which give their places to it (security review portion 70, F-c8f4336b28).
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import { programIdOf, programNameOf } from './program-id.js';
import { MAX_PROGRAMS, addSource, registrationRowsOverShare, updateInventory, upsertRow, UNCHANGED, type InventoryDeps } from './internal/record.js';

/** The most characters one list holds (about half a megabyte). */
export const IMPORT_MAX_CHARS = 512_000;
/** The most lines one list holds, the header included. */
export const IMPORT_MAX_ROWS = 5000;
const MAX_CELLS = 50;
const MAX_CELL_CHARS = 500;

const PROGRAM_COLUMNS = ['program', 'name', 'tool', 'application', 'app', 'client', 'software'];
const LAST_COLUMNS = ['last_seen', 'last seen', 'last', 'date', 'timestamp', 'time'];
const FIRST_COLUMNS = ['first_seen', 'first seen', 'first'];

export type ImportRefusal = { ok: false; status: 400 | 413; code: 'INVALID_INPUT' | 'TOO_LARGE'; message: string };
const refuse = (message: string): ImportRefusal => ({ ok: false, status: 400, code: 'INVALID_INPUT', message });
const tooLarge = (message: string): ImportRefusal => ({ ok: false, status: 413, code: 'TOO_LARGE', message });

export interface ParsedToolList {
    ok: true;
    /** Lines read, without the header. */
    rows: number;
    /** One entry per program: its stated name, how many lines named it, and the widest dates the list gave. */
    programs: Map<string, { name: string; rows: number; first?: string; last?: string }>;
}

/** The delimiter of the first line: the most frequent of comma, semicolon and tab outside quotes. */
function delimiterOf(text: string): string {
    const counts = new Map<string, number>([[',', 0], [';', 0], ['\t', 0]]);
    let quoted = false;
    for (const ch of text) {
        if (ch === '"') quoted = !quoted;
        else if (!quoted && (ch === '\n' || ch === '\r')) break;
        else if (!quoted && counts.has(ch)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    let best = ',';
    let most = 0;
    for (const [ch, n] of counts) if (n > most) { best = ch; most = n; }
    return best;
}

/** The text as lines of cells (RFC 4180 quoting), or the first thing wrong with it. Empty lines are left out. */
function cellsOf(text: string, delimiter: string): { lines: { no: number; cells: string[] }[] } | ImportRefusal {
    const lines: { no: number; cells: string[] }[] = [];
    let cells: string[] = [];
    let cell = '';
    let quoted = false;
    let wasQuote = false;
    let lineNo = 1;
    let startedAt = 1;
    const endCell = (): ImportRefusal | null => {
        if (cell.length > MAX_CELL_CHARS) return refuse(`Line ${startedAt}: a field is over ${MAX_CELL_CHARS} characters. This reads a list of programs, one per line.`);
        cells.push(cell);
        cell = '';
        return cells.length > MAX_CELLS ? refuse(`Line ${startedAt}: more than ${MAX_CELLS} fields on one line.`) : null;
    };
    const endLine = (): ImportRefusal | null => {
        const bad = endCell();
        if (bad) return bad;
        if (cells.some(c => c.trim() !== '')) {
            if (lines.length >= IMPORT_MAX_ROWS) return tooLarge(`The list has more than ${IMPORT_MAX_ROWS} lines. Import it in parts, or sum it by program first.`);
            lines.push({ no: startedAt, cells });
        }
        cells = [];
        startedAt = lineNo + 1;
        return null;
    };
    for (const ch of text) {
        if (ch === '\u0000') return refuse(`Line ${lineNo}: the list holds a character that is not text. Send it as CSV text.`);
        if (quoted) {
            if (wasQuote) {
                wasQuote = false;
                if (ch === '"') { cell += '"'; continue; }
                quoted = false;   // the quote before this character closed the field
            } else if (ch === '"') { wasQuote = true; continue; } else {
                if (ch === '\n') lineNo++;
                cell += ch;
                continue;
            }
        }
        if (ch === '"' && cell.trim() === '') { quoted = true; cell = ''; continue; }
        if (ch === delimiter) { const bad = endCell(); if (bad) return bad; continue; }
        if (ch === '\r') continue;
        if (ch === '\n') { const bad = endLine(); if (bad) return bad; lineNo++; continue; }
        cell += ch;
    }
    if (quoted && !wasQuote) return refuse(`Line ${startedAt}: a quoted field is not closed. Close the quote, or write a quote inside a field as two quotes.`);
    const bad = endLine();
    return bad ?? { lines };
}

/** A cell as a time: an ISO date or date-time. Null for an empty cell, false for one that is not a date. */
function timeOf(cell: string | undefined): string | null | false {
    const v = (cell ?? '').trim();
    if (!v) return null;
    if (!/^\d{4}-\d{2}-\d{2}([T ][0-9:.,+Zz-]{2,24})?$/.test(v)) return false;
    const ms = Date.parse(v.replace(' ', 'T'));
    return Number.isNaN(ms) ? false : new Date(ms).toISOString();
}

/** Read a CSV list of programs. Answers the programs it names, summed, or the refusal. */
export function parseToolList(csv: unknown): ParsedToolList | ImportRefusal {
    if (typeof csv !== 'string' || csv.trim() === '') return refuse('csv is required: the list as CSV text, one program per line.');
    if (csv.length > IMPORT_MAX_CHARS) return tooLarge(`The list is ${csv.length} characters; the most one import takes is ${IMPORT_MAX_CHARS}. Import it in parts, or sum it by program first.`);
    const text = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
    const read = cellsOf(text, delimiterOf(text));
    if ('ok' in read) return read;
    const head = read.lines.at(0);
    if (!head) return refuse('The list has no lines.');

    const titles = head.cells.map(c => c.trim().toLowerCase());
    const column = (names: readonly string[]): number => {
        for (const n of names) { const i = titles.indexOf(n); if (i >= 0) return i; }
        return -1;
    };
    const hasHeader = column(PROGRAM_COLUMNS) >= 0;
    const programAt = hasHeader ? column(PROGRAM_COLUMNS) : 0;
    const lastAt = hasHeader ? column(LAST_COLUMNS) : -1;
    const firstAt = hasHeader ? column(FIRST_COLUMNS) : -1;

    const programs: ParsedToolList['programs'] = new Map();
    let rows = 0;
    for (const line of hasHeader ? read.lines.slice(1) : read.lines) {
        const stated = (line.cells.at(programAt) ?? '').trim();
        const id = programIdOf(stated);
        if (!id) return refuse(`Line ${line.no}: no program name${hasHeader ? ` in the column "${titles.at(programAt)}"` : ' in the first field'}.`);
        const last = lastAt >= 0 ? timeOf(line.cells.at(lastAt)) : null;
        const first = firstAt >= 0 ? timeOf(line.cells.at(firstAt)) : null;
        if (last === false || first === false) return refuse(`Line ${line.no}: a date is not a date. Write it as 2026-12-05 or 2026-12-05T10:00:00Z.`);
        rows++;
        const was = programs.get(id);
        if (!was) { programs.set(id, { name: programNameOf(stated) || id, rows: 1, ...(first ? { first } : {}), ...(last ? { last } : {}) }); continue; }
        was.rows++;
        const early = first ?? last;
        if (early && (!was.first || early < was.first)) was.first = early;
        if (last && (!was.last || last > was.last)) was.last = last;
    }
    if (rows === 0) return refuse('The list has a header and no lines under it.');
    return { ok: true, rows, programs };
}

export interface ImportResult { ok: true; rows: number; programs: number; added: number; updated: number; imported_at: string }

/** Parse the list and write it into the inventory in one change. Nothing is written when anything is refused. */
export async function importToolList(deps: InventoryDeps, csv: unknown, now: Date = new Date()): Promise<ImportResult | ImportRefusal> {
    const parsed = parseToolList(csv);
    if (!parsed.ok) return parsed;
    const at = now.toISOString();
    let added = 0;
    let room = 0;
    await updateInventory(deps, (inv) => {
        const known = new Set(inv.programs.map(r => r.id));
        added = [...parsed.programs.keys()].filter(id => !known.has(id)).length;
        // The rows nobody signed in with, past their share, give their places to the list (record.ts upsertRow).
        room = MAX_PROGRAMS - inv.programs.length + registrationRowsOverShare(inv);
        if (added > room) return UNCHANGED;
        for (const [, p] of parsed.programs) {
            const hit = upsertRow(inv, p.name, at, { state: 'reported', source: 'import' });
            if (!hit) continue;
            const { row } = hit;
            addSource(row, 'import');
            row.imported = { rows: p.rows, at };
            // A date in the list is the list's own sighting, never later than now; without one the import is the sighting.
            const last = p.last && p.last < at ? p.last : at;
            const first = p.first && p.first < at ? p.first : (p.last && p.last < at ? p.last : at);
            if (hit.made) { row.first_seen = first; row.last_seen = last; }
            else { if (first < row.first_seen) row.first_seen = first; if (last > row.last_seen) row.last_seen = last; }
        }
        return inv;
    });
    if (added > room) {
        return tooLarge(`The list names ${added} programs the inventory does not hold, and it has room for ${Math.max(room, 0)} more (${MAX_PROGRAMS} in all). Sum the list by program, or leave out what is not an AI tool.`);
    }
    return { ok: true, rows: parsed.rows, programs: parsed.programs.size, added, updated: parsed.programs.size - added, imported_at: at };
}
