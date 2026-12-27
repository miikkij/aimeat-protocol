/**
 * @file src/services/dataproduct/eurostat.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Eurostat's tables, read so that a person understands them and so that a large one is used
 *   a part at a time.
 *
 *   THE CATALOGUE LISTS THE FILE WITHOUT NAMES. Its CSV holds codes only (FI002C, DE1001V), and its TSV
 *   puts every dimension in one cell, which no filter can read. The same table is served at another
 *   address with the name of each code beside it, and that one is read.
 *
 *   A LARGE TABLE IS NARROWED BY THE PUBLISHER. A table of European cities is over 100 MB, and Eurostat
 *   then answers a queue notice in place of a file. Its structure says which codes the table uses and what
 *   they are called, so a filter written with either (cities eq 'FI002C', contains(cities…, 'Tampere'))
 *   becomes the codes the server is asked for. The rows that arrive are filtered again here.
 * @structure namedTableAddress(url) · isEurostatTable(url) · tellingColumns(head) · eurostatRefusal(text, maxBytes) ·
 *   askEurostat(url, init) · surveyEurostat(url) · eurostatPart(url, filter)
 * @usage const url = namedTableAddress(file.url) ?? file.url;
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { readBodyCapped } from '../../utils/read-capped.js';
import { safeFetch } from '../../utils/url-validator.js';
import type { TableSchema } from '../datapackage-record/contract.js';
import { parseFilter, rowMatcher, type FilterNode } from '../datapackage-record/odata.js';
import { fileTooLarge, TableFileError, type ColumnSurvey, type TableSurvey } from '../table-file/contract.js';
import { isTotal } from '../table-file/survey.js';

const API = 'https://ec.europa.eu/eurostat/api/dissemination/sdmx/';
const ASK = 'format=csvdata&formatVersion=2.0&lang=en&labels=name&compress=true';
const STRUCTURE_MS = 30_000;
const STRUCTURE_BYTES = 24 * 1024 * 1024;
const FEW = 12;
const MORE_TRIES = 3;
const RETRY_MS = 400;
/** The most codes of one dimension asked by name; past it the rows are chosen here. */
const MOST_CODES = 200;

/** The address of the same table with the names of its codes, for an address the catalogue lists; null for any other. */
export function namedTableAddress(url: string): string | null {
    const m = /^https:\/\/ec\.europa\.eu\/eurostat\/api\/dissemination\/sdmx\/2\.1\/data\/([A-Za-z0-9_$]{1,80})\/?\?(?:.*&)?format=(?:SDMX-CSV|TSV)(?:&|$)/i.exec(url);
    return m ? `${API}3.0/data/dataflow/ESTAT/${m[1]!.toLowerCase()}/1.0?${ASK}` : null;
}

const tableCode = (url: string): string | null =>
    /^https:\/\/ec\.europa\.eu\/eurostat\/api\/dissemination\/sdmx\/3\.0\/data\/dataflow\/ESTAT\/([a-z0-9_$]{1,80})\/1\.0\?/.exec(url)?.[1] ?? null;

export const isEurostatTable = (url: string): boolean => tableCode(url) !== null;

/** The columns that say something: the file repeats its own name on each row and has a column for the name of a year. */
const SILENT = /^(STRUCTURE|STRUCTURE_ID|STRUCTURE_NAME|Time|Observation value|CONF_STATUS|Confidentiality status \(flag\))$/;
export const tellingColumns = (names: readonly string[]): string[] => names.filter(n => !SILENT.test(n));

/** What Eurostat's XML answer in place of a table means; null when it is something else. */
export function eurostatRefusal(text: string, maxBytes: number): TableFileError | null {
    if (/<status>SUBMITTED<\/status>/.test(text)) return fileTooLarge(null, maxBytes);
    if (/INVALID_QUERY_DIMENSION_VALUE|No data|NO_RESULTS/i.test(text)) return new TableFileError('NOTHING_LEFT', 'No row of the table passes the filter.');
    return null;
}

interface Dimension { id: string; name: string; codes: Array<{ code: string; name: string }> }
interface Structure { rows: number; first: string; last: string; dimensions: Dimension[] }

const plain = (s: string): string => s.replace(/&(lt|gt|quot|apos|amp|#\d{1,6});/g, (_, e: string) =>
    ({ lt: '<', gt: '>', quot: '"', apos: '\'', amp: '&' })[e] ?? String.fromCodePoint(Math.min(Number(e.slice(1)), 0x10ffff)));
const english = (xml: string): string => plain(/<(?:\w+:)?Name xml:lang="en">([^<]*)</.exec(xml)?.[1] ?? '');
const parts = (xml: string, tag: string): Array<{ id: string; body: string }> =>
    [...xml.matchAll(new RegExp(`<(\\w+:)?${tag}\\b([^>]*)>([\\s\\S]*?)</\\1${tag}>`, 'g'))].map(m => ({ id: /\bid="([^"]*)"/.exec(m[2]!)?.[1] ?? '', body: m[3]! }));

/** Read the structure message: the dimensions in order, the codes the table uses, and its size. */
export function readStructure(xml: string): Structure {
    const said = (type: string): string => plain(new RegExp(`AnnotationTitle>([^<]*)</(?:\\w+:)?AnnotationTitle><(?:\\w+:)?AnnotationType>${type}<`).exec(xml)?.[1] ?? '');
    const lists = new Map(parts(xml, 'Codelist').map(l => [l.id, parts(l.body, 'Code').map(c => ({ code: c.id, name: english(c.body) || c.id }))]));
    const names = new Map(parts(xml, 'Concept').map(c => [c.id, english(c.body)]));
    return {
        rows: Number(said('OBS_COUNT')) || 0, first: said('OBS_PERIOD_OVERALL_OLDEST'), last: said('OBS_PERIOD_OVERALL_LATEST'),
        dimensions: parts(xml, 'Dimension').map(d => {
            const list = /<Ref\b[^>]*class="Codelist"[^>]*>/.exec(d.body)?.[0] ?? '';
            return { id: d.id, name: names.get(d.id) || d.id, codes: lists.get(/\bid="([^"]*)"/.exec(list)?.[1] ?? '') ?? [] };
        }),
    };
}

/** Eurostat answers one request in ten with a server error and the same one a moment later with the rows (measured 2026-12-24). */
export async function askEurostat(url: string, init: Parameters<typeof safeFetch>[1]): Promise<Response> {
    for (let again = 0; ; again++) {
        const res = await safeFetch(url, init);
        if (res.status < 500 || again === MORE_TRIES) return res;
        await res.body?.cancel();
        await new Promise(r => setTimeout(r, RETRY_MS * (again + 1)));
    }
}

async function structureOf(url: string): Promise<Structure> {
    const res = await askEurostat(`${API}2.1/dataflow/ESTAT/${tableCode(url)}?references=descendants&detail=referencepartial`, {
        method: 'GET', maxRedirects: 3, signal: AbortSignal.timeout(STRUCTURE_MS), headers: { Accept: 'application/xml, */*;q=0.5' },
    });
    if (!res.ok || !res.body) throw new Error(`Eurostat answered ${res.status}`);
    const bytes = await readBodyCapped(res, STRUCTURE_BYTES);
    if (!bytes) throw new Error('the structure of the table is too large to read');
    const s = readStructure(bytes.toString('utf8'));
    if (!s.dimensions.length) throw new Error('Eurostat answered no dimensions');
    return s;
}

/** The columns of the file, in the words of the structure. */
function surveyOf(s: Structure): TableSurvey {
    const held = (all: string[]): Pick<ColumnSurvey, 'values' | 'examples' | 'totals'> => {
        const totals = all.filter(isTotal).slice(0, FEW);
        return { ...(all.length <= FEW ? { values: all } : { examples: all.slice(0, FEW) }), ...(totals.length ? { totals } : {}) };
    };
    return {
        rows: s.rows,
        columns: [
            ...s.dimensions.flatMap((d): ColumnSurvey[] => [
                { name: d.id, type: 'string', ...held(d.codes.map(c => c.code)) },
                ...(d.name !== d.id ? [{ name: d.name, type: 'string' as const, ...held(d.codes.map(c => c.name)) }] : []),
            ]),
            { name: 'TIME_PERIOD', type: /^\d{4}$/.test(s.first) ? 'integer' : 'string', ...(s.first ? { from: s.first, to: s.last } : {}) },
            { name: 'OBS_VALUE', type: 'number' },
        ],
        sample: [],
    };
}

/** What the table holds, from its structure: no row is read. */
export const surveyEurostat = async (url: string): Promise<TableSurvey> => surveyOf(await structureOf(url));

const TIME_OPS: Partial<Record<FilterNode['op'], string>> = { eq: '', ge: 'ge:', gt: 'gt:', le: 'le:', lt: 'lt:' };

/** The address with the conditions its server applies. Throws a TableFileError when the filter names no code of the table. */
export function narrowed(url: string, s: Structure, filter: string): string {
    const table = surveyOf(s);
    const schema: TableSchema = { fields: table.columns.map(c => ({ name: c.name, type: c.type })) };
    const got = parseFilter(filter, schema, 'filter');
    if (!got.ok) throw new TableFileError('BAD_FILTER', got.message, { table });
    const u = new URL(url);
    let asked = false;
    for (const d of s.dimensions) {
        const mine = got.value.filter(f => f.field === d.id || f.field === d.name);
        if (!mine.length) continue;
        const passes = rowMatcher(mine, schema);
        const codes = d.codes.filter(c => passes({ [d.name]: c.name, [d.id]: c.code })).map(c => c.code);
        if (!codes.length) throw new TableFileError('NOTHING_LEFT', `No value of "${d.id}" (${d.name}) in the table passes the filter.`, { table });
        if (codes.length > MOST_CODES || codes.length === d.codes.length) continue;
        u.searchParams.set(`c[${d.id}]`, codes.join(','));
        asked = true;
    }
    const time = got.value.filter(f => f.field === 'TIME_PERIOD' && TIME_OPS[f.op] !== undefined && /^\d{4}(-[A-Z0-9-]{1,6})?$/.test(String(f.value)));
    // Several conditions on the period are joined with +; one that names a single period stands alone.
    const one = time.find(f => f.op === 'eq');
    if (time.length) {
        u.searchParams.set('c[TIME_PERIOD]', (one ? [one] : time).map(f => `${TIME_OPS[f.op]}${String(f.value)}`).join('+'));
        asked = true;
    }
    if (!asked) throw new TableFileError('FILE_TOO_LARGE', `This filter does not make the table small enough to read. Add a condition on a place, a subject or a period.`, { table });
    return u.href;
}

export const eurostatPart = async (url: string, filter: string): Promise<string> => narrowed(url, await structureOf(url), filter);
