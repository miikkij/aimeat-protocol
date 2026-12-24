/**
 * @file src/services/dataproduct/source-url.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data product's source on the open web: a CSV, XLSX or JSON file at an address, read
 *   again at each run, so a table built from open data follows its publisher.
 *
 *   WHAT THE FILE IS, IS READ FROM ITS FIRST BYTES. A catalogue lists web pages, PDFs and archives beside
 *   tables, and a server's content type is often text/plain, so neither the listing nor the header
 *   decides. Something that is no table is refused with what it is.
 *
 *   THE ADDRESS IS SOMEBODY'S INPUT: safeFetch refuses an address inside the operator's network, at every
 *   redirect too. The file is held to the node's limit for a table file while it arrives, and three
 *   files at most arrive at once in one process, because each may be as large as the limit.
 *
 *   ONE BUILD READS AN ADDRESS ONCE: `fetched` carries the file from the check of a definition to the run
 *   that follows it at once.
 * @structure FetchedFile · fetchTableFile(url, maxBytes) · kindOfBytes(bytes) · readUrlSource(call)
 * @usage const src = await readUrlSource(call);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: material from the web is taken into a project).
 */
import { readBodyCapped } from '../../utils/read-capped.js';
import { Semaphore } from '../../utils/semaphore.js';
import { safeFetch } from '../../utils/url-validator.js';
import { logger } from '../../utils/logger.js';
import { fileTooLarge, tableFileLimits, type TableFileKind } from '../table-file/contract.js';
import { DataProductError } from './definition.js';
import { presenceOf } from './shape.js';
import { needWord, shapeRows, sourceError, tableOf, type ResolvedSource, type SourceCall } from './source-common.js';
import { tableOfFile, typedFromStrings } from './sources-io.js';

export interface FetchedFile { bytes: Buffer; kind: TableFileKind; at: string }

const FETCH_MS = 120_000;
const MAX_AT_ONCE = 3;

// process-local: it bounds the memory of this process.
const fetches = new Semaphore(MAX_AT_ONCE);

/** What a file is by its first bytes: a table's format, or the words for what it is instead. */
export function kindOfBytes(bytes: Buffer): TableFileKind | { not: string } {
    if (bytes.length === 0) return { not: 'an empty file' };
    const head = bytes.subarray(0, 4096);
    if (head[0] === 0x50 && head[1] === 0x4b) return 'xlsx';
    if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return { not: 'an Excel file of the old .xls format' };
    const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
    if (!utf16 && head.includes(0)) return { not: 'a file of a binary format' };
    const start = head.toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (start.startsWith('%PDF')) return { not: 'a PDF document' };
    if (/^<(!doctype html|html|head|body)/i.test(start)) return { not: 'a web page' };
    if (start.startsWith('<')) return { not: 'an XML file' };
    return start.startsWith('{') || start.startsWith('[') ? 'json' : 'csv';
}

/** The file at an address. Throws a DataProductError that says why there is none. */
export function fetchTableFile(url: string, maxBytes: number): Promise<FetchedFile> {
    return fetches.run(() => fetchOne(url, maxBytes));
}

async function fetchOne(url: string, maxBytes: number): Promise<FetchedFile> {
    const no = (code: string, message: string, status: number, details?: Record<string, unknown>) => new DataProductError(code, message, status, undefined, details);
    let bytes: Buffer | null;
    try {
        const res = await safeFetch(url, {
            method: 'GET', maxRedirects: 5, signal: AbortSignal.timeout(FETCH_MS),
            headers: { Accept: 'text/csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/json;q=0.9, */*;q=0.5' },
        });
        if (!res.ok || !res.body) throw no('SOURCE_UNREACHABLE', `The address answered ${res.status}, so there is no file to read.`, 502);
        bytes = await readBodyCapped(res, maxBytes);
    } catch (err) {
        if (err instanceof DataProductError) throw err;
        logger.warn('dataproduct: a file on the web could not be fetched', { error: String(err) });
        throw no('SOURCE_UNREACHABLE', 'The file could not be fetched from its address.', 502);
    }
    if (bytes === null) {
        const large = fileTooLarge(null, maxBytes);
        throw no(large.code, large.message, 413, large.details);
    }
    const kind = kindOfBytes(bytes);
    if (typeof kind === 'object') throw no('NOT_ROWS', `The address answers with ${kind.not}, not with a table (CSV, XLSX or JSON).`, 400);
    return { bytes, kind, at: new Date().toISOString() };
}

const nameOf = (url: string): string => {
    const u = new URL(url);
    return decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? u.hostname).slice(0, 200);
};

/** A table at an address on the open web. What anybody can read there may be shown to anybody here. */
export async function readUrlSource(call: SourceCall): Promise<ResolvedSource> {
    const { deps, spec } = call;
    needWord(call, 'storage:read');
    const url = spec.url!;
    const limits = tableFileLimits(deps.config);
    let file = call.fetched?.get(url);
    if (!file) {
        try {
            file = await fetchTableFile(url, limits.maxBytes);
        } catch (err) {
            throw err instanceof DataProductError ? sourceError(spec, err.code, err.message, err.status, err.details) : err;
        }
        call.fetched?.set(url, file);
    }
    const raw = await tableOfFile(call, file.bytes, {
        kind: file.kind, header: 'auto', ...(spec.sheet ? { sheet: spec.sheet } : { pick: 'largest' as const }), ...(spec.rows_at ? { rowsAt: spec.rows_at } : {}),
    });
    const table = tableOf(spec.id, shapeRows(raw, spec.columns));
    const typed = typedFromStrings(table.rows, table.columns);
    return {
        ...table, types: typed.types, typesInferred: true, presence: presenceOf(raw, spec.columns), audience: 'public', fetchedAt: file.at,
        provenance: { kind: 'url', address: url, title: nameOf(url) },
    };
}
