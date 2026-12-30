/**
 * @file src/services/table-file/internal/xlsx-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of an .xlsx workbook, one at a time, each cell as the text a person sees.
 *
 *   ONLY THE PARTS A TABLE NEEDS ARE UNPACKED: the workbook, its styles, its shared strings and the
 *   sheets asked for. A workbook full of pictures costs what its cells cost. A sheet is read as a
 *   stream, so its size in memory is that of its rows and not that of its XML.
 *
 *   A DATE IN A SPREADSHEET IS A NUMBER WITH A FORMAT: 25 December 2025 is stored as 46016. The styles
 *   part says which cells are dates, and those are written as dates. Excel counts 1900 as a leap year,
 *   so day zero is 30 December 1899, which is right for every date from 1 March 1900 on; a workbook
 *   from an old Excel for Mac counts from 1904 and says so.
 * @structure Parts · zipParts(bytes) · Workbook · openWorkbook(parts) · eachSheetRow(parts, book, path, onRow)
 * @usage const parts = await zipParts(bytes); const book = await openWorkbook(parts);
 *   await eachSheetRow(parts, book, book.sheets[0].path, cells => builder.add(cells));
 * @version-history
 *   2026-12-30 — A number format is read up to 255 characters (security review portion 98).
 *   v1.0.0 — 2026-12-24 — Initial: replaces file-text/xlsx.ts, which put the whole workbook in memory
 *     and ended a sheet at 2 000 rows without saying so.
 */
import yauzl from 'yauzl';
import { openEntryStream } from '../../compression/inflate-step.js';
import { attr, eachTag } from '../xml.js';
import { TableFileError } from '../contract.js';
import { XmlScan, tagAttr, type XmlHandler } from './xml-scan.js';

/** The last column Excel has (XFD). A cell referenced past it is dropped, not filled up to. */
const MAX_COLUMN_INDEX = 16383;

/** Number formats Excel defines itself as dates or times. Everything else is looked up by code. */
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 22]);
const BUILTIN_TIME_FORMATS = new Set([18, 19, 20, 21, 22, 45, 46, 47]);

/** The parts of a workbook by path. */
export interface Parts {
    names: ReadonlySet<string>;
    chunks(name: string): AsyncIterable<Uint8Array>;
}

/** The parts of a ZIP held in memory. A part is unpacked when it is read, and only then. */
export async function zipParts(bytes: Buffer): Promise<Parts> {
    const entries = new Map<string, yauzl.Entry>();
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
        yauzl.fromBuffer(bytes, { lazyEntries: true, autoClose: false }, (err, z) => {
            if (err || !z) { reject(notAWorkbook()); return; }
            z.on('error', () => reject(notAWorkbook()));
            z.on('entry', (e: yauzl.Entry) => { entries.set(e.fileName, e); z.readEntry(); });
            z.on('end', () => resolve(z));
            z.readEntry();
        });
    });
    return {
        names: new Set(entries.keys()),
        async *chunks(name) {
            const entry = entries.get(name);
            if (!entry) return;
            const stream = await new Promise<AsyncIterable<Uint8Array>>((resolve, reject) => {
                openEntryStream(zip, entry, (err, s) => { if (err || !s) reject(err ?? new Error('could not read the entry')); else resolve(s); });
            });
            yield* stream;
        },
    };
}

const notAWorkbook = (): TableFileError => new TableFileError('NOT_A_TABLE', 'The file does not open as an .xlsx workbook.');

async function partText(parts: Parts, name: string): Promise<string> {
    const decoder = new TextDecoder();
    let out = '';
    for await (const c of parts.chunks(name)) out += decoder.decode(c, { stream: true });
    return out + decoder.decode();
}

async function scanPart(parts: Parts, name: string, to: XmlHandler): Promise<void> {
    const decoder = new TextDecoder();
    const scan = new XmlScan(to);
    for await (const c of parts.chunks(name)) scan.push(decoder.decode(c, { stream: true }));
    scan.push(decoder.decode());
    scan.end();
}

interface DateStyle { date: boolean; time: boolean }

export interface Workbook {
    /** In the order of the tabs. */
    sheets: Array<{ name: string; path: string }>;
    strings: string[];
    styles: DateStyle[];
    /** Day zero of the workbook's dates, in ms. */
    epoch: number;
}

export async function openWorkbook(parts: Parts): Promise<Workbook> {
    const book = await partText(parts, 'xl/workbook.xml');
    const sheets = sheetOrder(parts, book, await partText(parts, 'xl/_rels/workbook.xml.rels'));
    if (!sheets.length) throw notAWorkbook();
    return {
        sheets,
        strings: await sharedStrings(parts),
        styles: cellStyles(await partText(parts, 'xl/styles.xml')),
        epoch: /date1904\s*=\s*["'](1|true)["']/i.test(book) ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30),
    };
}

const localName = (name: string): string => name.slice(name.indexOf(':') + 1);

/**
 * The sheets by their tabs: a workbook whose tabs were reordered keeps its original file names. When
 * the workbook part does not say where they are, they are taken in file order under made-up names.
 */
function sheetOrder(parts: Parts, workbook: string, rels: string): Array<{ name: string; path: string }> {
    const target = new Map<string, string>();
    for (const tag of eachTag(rels)) {
        if (localName(tag.name) !== 'Relationship' || tag.kind === 'close') continue;
        const id = attr(tag.raw, 'Id');
        const to = attr(tag.raw, 'Target');
        if (id && to) target.set(id, to.replace(/^\/?(xl\/)?/, 'xl/'));
    }
    const found: Array<{ name: string; path: string }> = [];
    for (const tag of eachTag(workbook)) {
        if (localName(tag.name) !== 'sheet' || tag.kind === 'close') continue;
        const rid = /\s(?:\w+:)?id\s*=\s*"([^"]*)"/.exec(tag.raw)?.[1];
        const path = rid ? target.get(rid) : undefined;
        if (path && parts.names.has(path)) found.push({ name: attr(tag.raw, 'name') ?? `Sheet ${found.length + 1}`, path });
    }
    if (found.length) return found;
    const numberOf = (p: string): number => Number(/sheet(\d+)\.xml$/.exec(p)?.[1] ?? 0);
    return [...parts.names]
        .filter(p => /^xl\/worksheets\/sheet\d+\.xml$/.test(p))
        .sort((a, b) => numberOf(a) - numberOf(b))
        .map((path, i) => ({ name: `Sheet ${i + 1}`, path }));
}

/**
 * The shared string table. A string that is partly bold is split into runs, which join with nothing
 * between them. `rPh` holds the reading aid of a Japanese word, which is not part of the word.
 */
async function sharedStrings(parts: Parts): Promise<string[]> {
    const out: string[] = [];
    let current = '';
    let inText = false;
    let phonetic = false;
    await scanPart(parts, 'xl/sharedStrings.xml', {
        open(name) {
            if (name === 'si') current = '';
            else if (name === 'rPh') phonetic = true;
            else if (name === 't') inText = !phonetic;
        },
        close(name) {
            if (name === 'si') out.push(current);
            else if (name === 'rPh') phonetic = false;
            else if (name === 't') inText = false;
        },
        wantsText: () => inText,
        text(value) { current += value; },
    });
    return out;
}

/** For each cell style, whether the number behind it is a date, a time, or a number. */
function cellStyles(xml: string): DateStyle[] {
    const custom = new Map<number, DateStyle>();
    const styles: DateStyle[] = [];
    let inCellXfs = false;
    for (const tag of eachTag(xml)) {
        const name = localName(tag.name);
        if (name === 'numFmt' && tag.kind === 'open') {
            const id = Number(attr(tag.raw, 'numFmtId'));
            if (Number.isFinite(id)) custom.set(id, classifyFormat(attr(tag.raw, 'formatCode') ?? ''));
        } else if (name === 'cellXfs') inCellXfs = tag.kind === 'open' && !tag.selfClosing;
        else if (inCellXfs && name === 'xf' && tag.kind === 'open') {
            const id = Number(attr(tag.raw, 'numFmtId') ?? 0);
            styles.push(custom.get(id) ?? { date: BUILTIN_DATE_FORMATS.has(id), time: BUILTIN_TIME_FORMATS.has(id) });
        }
    }
    return styles;
}

/** `m` is month in `dd/mm/yyyy` and minute in `hh:mm`: a format with an hour or a second is a time. */
function classifyFormat(formatCode: string): DateStyle {
    // The longest format a workbook program keeps is 255 characters.
    const code = formatCode.slice(0, 255);
    // Text inside a format is not a format: the d in `0" days"` is not a day, nor the one in `[Red]`.
    const tokens = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').toLowerCase();
    const time = /[hs]/.test(tokens);
    return { date: /[yd]/.test(tokens) || (/m/.test(tokens) && !time), time };
}

/** Every row of one sheet, in order. An empty cell is null, and holds its column open. */
export async function eachSheetRow(parts: Parts, book: Workbook, path: string, onRow: (cells: Array<string | null>) => void): Promise<void> {
    let row: Array<string | null> | null = null;
    let column = 0;
    let type = 'n';
    let style = -1;
    let value: string | null = null;
    let inValue = false;
    let phonetic = false;
    await scanPart(parts, path, {
        open(name, raw) {
            if (name === 'c') {
                column = columnIndex(raw);
                type = tagAttr(raw, 't') ?? 'n';
                style = Number(tagAttr(raw, 's') ?? -1);
                value = null;
            } else if (name === 'v' || name === 't') { inValue = !phonetic; if (inValue) value ??= ''; }
            else if (name === 'row') row = [];
            else if (name === 'rPh') phonetic = true;
        },
        close(name) {
            if (name === 'c') {
                if (!row) return;
                const at = column < 0 ? row.length : column;
                if (at > MAX_COLUMN_INDEX) return;
                while (row.length < at) row.push(null);
                row[at] = value === null ? null : cellText(value, type, book.styles[style], book);
            } else if (name === 'v' || name === 't') inValue = false;
            else if (name === 'row') { if (row) onRow(row); row = null; }
            else if (name === 'rPh') phonetic = false;
        },
        wantsText: () => inValue,
        text(v) { value = (value ?? '') + v; },
    });
}

/** The column of `<c r="AA3">`: 26. -1 when the cell has no reference, which means the next column. */
function columnIndex(raw: string): number {
    const ref = tagAttr(raw, 'r');
    if (!ref) return -1;
    let n = 0;
    for (let i = 0; i < ref.length; i++) {
        const c = ref.charCodeAt(i) & ~32;
        if (c < 65 || c > 90) break;
        n = n * 26 + (c - 64);
        // Past the last column already: more letters cannot bring it back.
        if (n > MAX_COLUMN_INDEX + 1) return n;
    }
    return n - 1;
}

function cellText(value: string, type: string, style: DateStyle | undefined, book: Workbook): string | null {
    if (type === 's') return book.strings[Number(value)] ?? null;
    if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
    if (type === 'n' && style && (style.date || style.time) && value !== '') {
        const serial = Number(value);
        if (Number.isFinite(serial)) return serialToText(serial, style, book.epoch);
    }
    return value;
}

const two = (n: number): string => String(n).padStart(2, '0');

/** A serial number as `2026-08-17`, `09:30:00` or `2026-08-17 09:30:00`. */
function serialToText(serial: number, style: DateStyle, epoch: number): string {
    // To the second: a time is a fraction of a day, and 09:30 comes back a few ms short of it.
    const d = new Date(Math.round((epoch + serial * 86_400_000) / 1000) * 1000);
    if (!Number.isFinite(d.getTime())) return String(serial);
    const date = `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
    const time = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
    if (style.date && style.time) return `${date} ${time}`;
    return style.date ? date : time;
}
