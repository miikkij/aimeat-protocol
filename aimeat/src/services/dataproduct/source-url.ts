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
 *   files at most arrive at once in one process, because each may be as large as the limit. One account
 *   has at most two of the three places, and the wait is in turns between accounts, so servers that
 *   answer one person slowly do not stop everybody's fetches.
 *
 *   A FILE PACKED WITH GZIP is unpacked, within the same limit. An address that asks a CKAN datastore for
 *   rows is read page by page (./datastore.ts). A table of Eurostat is read with the names of its codes,
 *   and without the columns that say nothing (./eurostat.ts).
 *
 *   ONE BUILD READS AN ADDRESS ONCE: `fetched` carries the file from the check of a definition to the run
 *   that follows it at once.
 * @structure FetchedFile · fetchTableFile(url, maxBytes, account) · kindOfBytes(bytes) · readUrlSource(call)
 * @usage const src = await readUrlSource(call);
 * @version-history
 *   2026-12-29 — Files are fetched in turns between accounts, and an address with a percent code that is not
 *     UTF-8 is read (security review portion 90).
 *   2026-12-24 — gzip, a CKAN datastore, `filter` and `columns` while the file is read, and the reason a
 *     file could not be fetched.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: material from the web is taken into a project).
 */
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { isGzip, readBodyCapped } from '../../utils/read-capped.js';
import { safeFetch } from '../../utils/url-validator.js';
import { logger } from '../../utils/logger.js';
import { SlotPool } from '../process/slot-pool.js';
import { fileTooLarge, TableFileError, tableFileLimits, type TableFileKind } from '../table-file/contract.js';
import { headerNames } from '../table-file/columns.js';
import { isDatastoreSearch, readDatastore } from './datastore.js';
import { DataProductError } from '../dataproduct-record/definition.js';
import { askEurostat, eurostatRefusal, isEurostatTable, tellingColumns } from './eurostat.js';
import { presenceOf } from './internal/shape.js';
import { needWord, shapeRows, sourceError, tableOf, type ResolvedSource, type SourceCall } from './internal/source-common.js';
import { tableOfFile, tableRefusal, typedFromStrings } from './internal/sources-io.js';

export interface FetchedFile { bytes: Buffer; kind: TableFileKind; at: string }

const FETCH_MS = 120_000;
const MAX_AT_ONCE = 3;
/** The most of them for one account: how long a fetch takes is decided by the server it is made to. */
const MAX_OF_ONE_ACCOUNT = 2;
/** What is read of an answer that is a refusal. */
const ANSWER_BYTES = 64 * 1024;

// process-local: it bounds the memory of this process.
const fetches = new SlotPool(MAX_AT_ONCE, { perLane: MAX_OF_ONE_ACCOUNT });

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

/**
 * The file at an address. Throws a DataProductError that says why there is none, or a TableFileError for
 * one past the limit. `account`: whom it is fetched for; its fetches take turns with other accounts' ones.
 */
export async function fetchTableFile(url: string, maxBytes: number, account?: string): Promise<FetchedFile> {
    await fetches.acquire(account);
    try {
        return await fetchOne(url, maxBytes, account);
    } finally {
        fetches.release(account);
    }
}

/** Why a fetch failed, in words: an address that is wrong and a server that is slow are mended differently. */
function whyNot(err: unknown): string {
    const e = err as { name?: string; message?: string; code?: string; cause?: { code?: string } };
    const code = e.cause?.code ?? e.code ?? '';
    if (e.name === 'TimeoutError' || e.name === 'AbortError' || /TIMEOUT|ETIMEDOUT/.test(code)) return `its server did not answer within ${FETCH_MS / 1000} seconds`;
    if (/ENOTFOUND|EAI_AGAIN/.test(code)) return 'its server\'s name is not found';
    if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET/.test(code)) return 'its server closed the connection';
    if (/CERT|TLS|SSL|SELF_SIGNED/.test(code)) return 'the certificate of its server is not valid';
    return 'the connection to its server failed or is not allowed';
}

const unpack = promisify(gunzip) as (b: Buffer, o: { maxOutputLength: number }) => Promise<Buffer>;

/** The bytes unpacked when they are a gzip file; null when that is more than `maxBytes`. */
async function unpacked(bytes: Buffer, maxBytes: number): Promise<Buffer | null> {
    if (!isGzip(bytes)) return bytes;
    try {
        return await unpack(bytes, { maxOutputLength: maxBytes });
    } catch (err) {
        if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') return null;
        throw new DataProductError('NOT_ROWS', 'The file is packed with gzip and could not be unpacked: it is damaged or cut.', 400);
    }
}

async function fetchOne(url: string, maxBytes: number, account?: string): Promise<FetchedFile> {
    const no = (code: string, message: string, status: number, details?: Record<string, unknown>) => new DataProductError(code, message, status, undefined, details);
    let bytes: Buffer | null;
    try {
        if (isDatastoreSearch(url)) return { bytes: await readDatastore(url, maxBytes, account), kind: 'json', at: new Date().toISOString() };
        const res = await (isEurostatTable(url) ? askEurostat : safeFetch)(url, {
            method: 'GET', maxRedirects: 5, signal: AbortSignal.timeout(FETCH_MS),
            headers: { Accept: 'text/csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/json;q=0.9, */*;q=0.5' },
        });
        if (!res.ok && isEurostatTable(url)) {
            const said = eurostatRefusal((await readBodyCapped(res, ANSWER_BYTES))?.toString('utf8') ?? '', maxBytes);
            if (said) throw said;
        }
        if (!res.ok || !res.body) throw no('SOURCE_UNREACHABLE', `The address answered ${res.status}, so there is no file to read.`, 502);
        // A size the server states is refused before the file is fetched up to the limit.
        const large = Number(res.headers.get('content-length')) > maxBytes;
        if (large) await res.body.cancel();
        const raw = large ? null : await readBodyCapped(res, maxBytes);
        bytes = raw && await unpacked(raw, maxBytes);
    } catch (err) {
        if (err instanceof DataProductError || err instanceof TableFileError) throw err;
        logger.warn('dataproduct: a file on the web could not be fetched', { error: String(err) });
        throw no('SOURCE_UNREACHABLE', `The file could not be fetched from its address: ${whyNot(err)}.`, 502);
    }
    if (bytes === null) throw fileTooLarge(null, maxBytes);
    const kind = kindOfBytes(bytes);
    // A large table is prepared in a queue, and the answer is then a notice with status 200.
    const said = typeof kind === 'object' && isEurostatTable(url) ? eurostatRefusal(bytes.subarray(0, ANSWER_BYTES).toString('utf8'), maxBytes) : null;
    if (said) throw said;
    if (typeof kind === 'object') throw no('NOT_ROWS', `The address answers with ${kind.not}, not with a table (CSV, XLSX or JSON).`, 400);
    return { bytes, kind, at: new Date().toISOString() };
}

const nameOf = (url: string): string => {
    const u = new URL(url);
    const name = u.pathname.split('/').filter(Boolean).pop() ?? u.hostname;
    try {
        return decodeURIComponent(name).slice(0, 200);
    } catch (err) {
        // Older servers write "ä" as %E4, the code of ISO 8859-1, which is no UTF-8.
        logger.debug('dataproduct: the name of a file on the web is kept as its address has it', { error: String(err) });
        return name.slice(0, 200);
    }
};

/** The columns to read of a file whose publisher adds empty ones; undefined for every other file: all of them. */
export function columnsOf(url: string, bytes: Buffer): string[] | undefined {
    if (!isEurostatTable(url)) return undefined;
    const line = bytes.subarray(0, ANSWER_BYTES).toString('utf8').split(/\r?\n/, 1)[0]!;
    const cells = [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(m => (m[1] !== undefined ? m[1].replaceAll('""', '"') : m[2] ?? ''));
    return tellingColumns(headerNames(cells));
}

/** A table at an address on the open web. What anybody can read there may be shown to anybody here. */
export async function readUrlSource(call: SourceCall): Promise<ResolvedSource> {
    const { deps, spec } = call;
    needWord(call, 'storage:read');
    const url = spec.url!;
    const limits = tableFileLimits(deps.config);
    let file = call.fetched?.get(url);
    if (!file) {
        try {
            file = await fetchTableFile(url, limits.maxBytes, call.caller.ownerGhii);
        } catch (err) {
            if (err instanceof TableFileError) throw tableRefusal(spec, err);
            throw err instanceof DataProductError ? sourceError(spec, err.code, err.message, err.status, err.details) : err;
        }
        call.fetched?.set(url, file);
    }
    const columns = Array.isArray(spec.columns) ? spec.columns : columnsOf(url, file.bytes);
    const raw = await tableOfFile(call, file.bytes, {
        kind: file.kind, header: 'auto', ...(spec.sheet ? { sheet: spec.sheet } : { pick: 'largest' as const }), ...(spec.rows_at ? { rowsAt: spec.rows_at } : {}),
        explain: true, ...(spec.filter ? { filter: spec.filter } : {}), ...(columns ? { columns } : {}),
    });
    const table = tableOf(spec.id, shapeRows(raw, spec.columns));
    const typed = typedFromStrings(table.rows, table.columns);
    return {
        ...table, types: typed.types, typesInferred: true, presence: presenceOf(raw, spec.columns), audience: 'public', fetchedAt: file.at,
        provenance: { kind: 'url', address: url, title: nameOf(url) },
    };
}
