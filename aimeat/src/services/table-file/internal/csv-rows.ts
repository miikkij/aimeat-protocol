/**
 * @file src/services/table-file/internal/csv-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of a delimited text file as people and authorities write them: UTF-8, UTF-16 or
 *   Windows-1252, separated by a comma, a semicolon, a tab or a vertical bar.
 *
 *   The published version of a table is canonical CSV and has its own parser (datapackage/table.ts
 *   `fromCsv`); this one reads what comes from outside.
 * @structure decodeText(bytes) · sniffSeparator(text) · eachCsvRow(text, separator, onRow)
 * @usage eachCsvRow(text, sniffSeparator(text), cells => builder.add(cells));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */

/** The text of the bytes: by the byte-order mark, else UTF-8 when it is valid, else Windows-1252. */
export function decodeText(bytes: Uint8Array): string {
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (err) {
        // Not UTF-8: every byte is a character in Windows-1252, so this one cannot fail.
        if (!(err instanceof TypeError)) throw err;
        return new TextDecoder('windows-1252').decode(bytes);
    }
}

const SEPARATORS = [',', ';', '\t', '|'];
/** How many lines are looked at: a file may start with a title that has no separator. */
const SNIFF_LINES = 20;

/** The separator the first line that has one uses most, outside quotes. Comma when no line has one. */
export function sniffSeparator(text: string): string {
    let from = 0;
    for (let line = 0; line < SNIFF_LINES && from < text.length; line++) {
        let end = text.indexOf('\n', from);
        if (end < 0) end = text.length;
        const counts = SEPARATORS.map(() => 0);
        let quoted = false;
        for (let i = from; i < end; i++) {
            const ch = text[i]!;
            if (ch === '"') quoted = !quoted;
            else if (!quoted) { const s = SEPARATORS.indexOf(ch); if (s >= 0) counts[s]!++; }
        }
        const most = Math.max(...counts);
        if (most > 0) return SEPARATORS[counts.indexOf(most)]!;
        from = end + 1;
    }
    return ',';
}

/**
 * Every record, in order. A field is quoted when it STARTS with a quote, as RFC 4180 has it: a quote
 * further in (5" pipe) is a character. An empty field is null.
 */
export function eachCsvRow(text: string, separator: string, onRow: (cells: Array<string | null>) => void): void {
    const sep = separator.charCodeAt(0);
    const len = text.length;
    let row: Array<string | null> = [];
    let i = 0;
    while (i < len) {
        let value: string;
        if (text.charCodeAt(i) === 34) {
            value = '';
            i++;
            for (;;) {
                const q = text.indexOf('"', i);
                if (q < 0) { value += text.slice(i); i = len; break; }
                value += text.slice(i, q);
                i = q + 1;
                if (text.charCodeAt(i) !== 34) break;
                value += '"';
                i++;
            }
            const from = i;
            while (i < len && !ends(text.charCodeAt(i), sep)) i++;
            if (i > from) value += text.slice(from, i);
        } else {
            const from = i;
            while (i < len && !ends(text.charCodeAt(i), sep)) i++;
            value = text.slice(from, i);
        }
        row.push(value === '' ? null : value);
        if (i < len && text.charCodeAt(i) === sep) {
            i++;
            if (i === len) row.push(null);
            continue;
        }
        if (text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) === 10) i++;
        i++;
        onRow(row);
        row = [];
    }
    if (row.length) onRow(row);
}

const ends = (code: number, sep: number): boolean => code === sep || code === 10 || code === 13;
