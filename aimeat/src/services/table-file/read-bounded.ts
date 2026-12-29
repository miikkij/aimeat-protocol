/**
 * @file src/services/table-file/read-bounded.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A table file read in a process of its own, under a time and a memory limit. Reading 50 MB
 *   takes seconds of computing; in the node's own thread every other request would wait for it, and a
 *   file built to exhaust memory would end the node.
 *
 *   At most MAX_CONCURRENT reads run at once in one node process; the next one waits, and its time limit
 *   starts when it starts. The wait is in turns between accounts (`account`), so one person's many files
 *   never stand before another person's one. A read that waits holds its file in this process, so one
 *   account keeps at most MAX_WAITING_PER_ACCOUNT files and MAX_WAITING_BYTES waiting; past that a read is
 *   refused with READER_BUSY at once, and can be asked again when the earlier ones are done.
 * @structure readTable(bytes, ask, limits, bounds) · surveyTable(…) · previewTable(bytes, maxBytes, bounds) ·
 *   readDatastorePage(bytes, limit, maxBytes, bounds) · surveyDatastorePage(bytes, limit, bounds) ·
 *   READ_SECONDS · READ_MEMORY_MB · MAX_CONCURRENT · MAX_WAITING_PER_ACCOUNT · MAX_WAITING_BYTES
 * @usage const table = await readTable(file.data, { kind: 'xlsx', sheet }, tableFileLimits(config), { account: ownerGhii });
 * @version-history
 *   2026-12-29 — A page of a datastore on the web is read here too (security review portion 90).
 *   2026-12-26 — The wait is in turns between accounts, with a limit for each (security review, portion 80).
 *   v1.1.0 — 2026-12-24 — A reader that stopped without an answer is named with its exit code.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { SlotPool } from '../process/slot-pool.js';
import { ContainedWorker } from '../isolation/contained-worker.js';
import { TableFileError, fileTooLarge, type PreviewRead, type TableAsk, type TableFileLimits, type TableRead, type TableSurvey } from './contract.js';
import { pageRows, surveyPage, type DatastorePage } from './internal/datastore-page.js';
import type { FromReader, Job } from './internal/reader.js';

export const READ_SECONDS = 120;
export const READ_MEMORY_MB = 1536;
export const MAX_CONCURRENT = 2;
/** What one account may keep waiting: this many files, and this many bytes of them together. */
export const MAX_WAITING_PER_ACCOUNT = 20;
export const MAX_WAITING_BYTES = 256 * 1024 * 1024;
/**
 * The largest page of a datastore that is parsed in the node itself. The most objects JSON of this size
 * can hold take a few milliseconds and some ten megabytes, and starting a process costs more than that.
 */
const PARSED_HERE_BYTES = 256 * 1024;

// From source (tsx, vitest) the process loads TypeScript through tsx; the built node loads the .js file.
const FROM_SOURCE = import.meta.url.endsWith('.ts');
const ENTRY = new URL(FROM_SOURCE ? './internal/reader.ts' : './internal/reader.js', import.meta.url).href;

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  if (workerData.tsx) (await import(workerData.tsx)).register();
  const reader = await import(workerData.entry);
  await reader.run(workerData.job, (m) => parentPort.postMessage(m));
})().catch((err) => parentPort.postMessage({ t: 'failed', message: String((err && err.message) || err) }));
`;

const tsxApi = (): string => pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm/api')).href;

// process-local: the cap is per process, because it bounds this process's children.
const reads = new SlotPool(MAX_CONCURRENT);
// process-local: the bytes each account's waiting reads hold in this process, whose memory they bound.
const waitingBytes = new Map<string, number>();

export interface ReadBounds {
    seconds?: number;
    memoryMb?: number;
    /** The account the file is read for. Its reads take turns with other accounts' reads. */
    account?: string;
}

/** Runs `job` when a place is free, in turns between accounts. */
async function inTurn<T>(bytes: Buffer, account: string | undefined, job: () => Promise<T>): Promise<T> {
    if (account && reads.free === 0) {
        const files = reads.waitingIn(account);
        const held = waitingBytes.get(account) ?? 0;
        if (files >= MAX_WAITING_PER_ACCOUNT || (files > 0 && held + bytes.length > MAX_WAITING_BYTES)) {
            throw new TableFileError('READER_BUSY', `${files} of your table files wait to be read already, and one account keeps at most ${MAX_WAITING_PER_ACCOUNT} files and ${MAX_WAITING_BYTES / 1024 / 1024} MB waiting. Nothing was read. Try again when they are done.`, { waiting: files });
        }
        waitingBytes.set(account, held + bytes.length);
        try {
            await reads.acquire(account);
        } finally {
            const left = (waitingBytes.get(account) ?? 0) - bytes.length;
            if (left > 0) waitingBytes.set(account, left);
            else waitingBytes.delete(account);
        }
    } else {
        await reads.acquire(account);
    }
    try {
        return await job();
    } finally {
        reads.release(account);
    }
}

/** The whole table, or a TableFileError that says why there is none. Never a part of it. */
export async function readTable(bytes: Buffer, ask: TableAsk, limits: TableFileLimits, bounds: ReadBounds = {}): Promise<TableRead> {
    if (bytes.length > limits.maxBytes) throw fileTooLarge(bytes.length, limits.maxBytes);
    const rows: TableRead['rows'] = [];
    const last = await inTurn(bytes, bounds.account, () => oneRead({ do: 'table', bytes, ask, limits }, bounds, part => { for (const r of part) rows.push(r); }));
    if (last.t !== 'table') throw new Error(`the table reader answered "${last.t}"`);
    return { ...last.table, rows };
}

/** What the table holds, whatever its number of rows. */
export async function surveyTable(bytes: Buffer, ask: TableAsk, limits: TableFileLimits, bounds: ReadBounds = {}): Promise<TableSurvey> {
    if (bytes.length > limits.maxBytes) throw fileTooLarge(bytes.length, limits.maxBytes);
    const last = await inTurn(bytes, bounds.account, () => oneRead({ do: 'survey', bytes, ask }, bounds, () => undefined));
    if (last.t !== 'survey') throw new Error(`the table reader answered "${last.t}"`);
    return last.survey;
}

/** The beginning of a workbook as text, with how much of it that is. */
export async function previewTable(bytes: Buffer, maxBytes: number, bounds: ReadBounds = {}): Promise<PreviewRead> {
    const last = await inTurn(bytes, bounds.account, () => oneRead({ do: 'preview', bytes, maxBytes }, bounds, () => undefined));
    if (last.t !== 'preview') throw new Error(`the table reader answered "${last.t}"`);
    return last.preview;
}

/**
 * The rows of one page of a datastore on the web. `limit`: the rows that were asked for; `maxBytes`: what
 * the rows may come to. A page past PARSED_HERE_BYTES is read in the reader's process.
 */
export async function readDatastorePage(bytes: Buffer, limit: number, maxBytes: number, bounds: ReadBounds = {}): Promise<DatastorePage> {
    if (bytes.length <= PARSED_HERE_BYTES) return pageRows(bytes, limit, maxBytes);
    const last = await inTurn(bytes, bounds.account, () => oneRead({ do: 'page', bytes, limit, maxBytes }, bounds, () => undefined));
    if (last.t !== 'page') throw new Error(`the table reader answered "${last.t}"`);
    return last.page;
}

/** What a datastore's table holds, from its first page. */
export async function surveyDatastorePage(bytes: Buffer, limit: number, bounds: ReadBounds = {}): Promise<TableSurvey> {
    if (bytes.length <= PARSED_HERE_BYTES) return surveyPage(bytes, limit);
    const last = await inTurn(bytes, bounds.account, () => oneRead({ do: 'page-survey', bytes, limit }, bounds, () => undefined));
    if (last.t !== 'survey') throw new Error(`the table reader answered "${last.t}"`);
    return last.survey;
}

function oneRead(job: Job, bounds: ReadBounds, onRows: (rows: TableRead['rows']) => void): Promise<FromReader> {
    const seconds = bounds.seconds ?? READ_SECONDS;
    const memoryMb = bounds.memoryMb ?? READ_MEMORY_MB;
    const worker = new ContainedWorker(WORKER_SOURCE, {
        workerData: { entry: ENTRY, tsx: FROM_SOURCE ? tsxApi() : null, job },
        memoryMb,
    });
    return new Promise((resolve, reject) => {
        let settled = false;
        const end = (settle: () => void): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            void worker.terminate();
            settle();
        };
        const timer = setTimeout(() => end(() => reject(new TableFileError('READ_LIMIT',
            `Reading the file took longer than ${seconds} seconds, so it was stopped. Nothing was read. Split the file and try again.`))), seconds * 1000);
        worker.on('message', (m: FromReader) => {
            if (settled) return;
            if (m.t === 'rows') { onRows(m.rows); return; }
            end(() => {
                if (m.t === 'refused') reject(new TableFileError(m.code, m.what, m.details, m.advice));
                else if (m.t === 'failed') reject(new Error(m.message));
                else resolve(m);
            });
        });
        worker.on('error', (err: Error & { code?: string }) => end(() => reject(err.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new TableFileError('READ_LIMIT', `Reading the file took more than ${memoryMb} MB of memory, so it was stopped. Nothing was read. Split the file and try again.`)
            : err)));
        worker.on('exit', (code: number) => end(() => reject(new Error(`the table reader stopped before it answered (exit code ${code})`))));
    });
}
