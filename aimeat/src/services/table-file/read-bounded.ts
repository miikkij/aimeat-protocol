/**
 * @file src/services/table-file/read-bounded.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A table file read in a process of its own, under a time and a memory limit. Reading 50 MB
 *   takes seconds of computing; in the node's own thread every other request would wait for it, and a
 *   file built to exhaust memory would end the node.
 *
 *   At most MAX_CONCURRENT reads run at once in one node process; the next one waits, and its time limit
 *   starts when it starts.
 * @structure readTable(bytes, ask, limits) · previewTable(bytes, maxBytes) · READ_SECONDS · READ_MEMORY_MB · MAX_CONCURRENT
 * @usage const table = await readTable(file.data, { kind: 'xlsx', sheet }, tableFileLimits(config));
 * @version-history
 *   v1.1.0 — 2026-12-24 — A reader that stopped without an answer is named with its exit code.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Semaphore } from '../../utils/semaphore.js';
import { ContainedWorker } from '../isolation/contained-worker.js';
import { TableFileError, fileTooLarge, type PreviewRead, type TableAsk, type TableFileLimits, type TableRead, type TableSurvey } from './contract.js';
import type { FromReader, Job } from './reader.js';

export const READ_SECONDS = 120;
export const READ_MEMORY_MB = 1536;
export const MAX_CONCURRENT = 2;

// From source (tsx, vitest) the process loads TypeScript through tsx; the built node loads the .js file.
const FROM_SOURCE = import.meta.url.endsWith('.ts');
const ENTRY = new URL(FROM_SOURCE ? './reader.ts' : './reader.js', import.meta.url).href;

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
const reads = new Semaphore(MAX_CONCURRENT);

export interface ReadBounds { seconds?: number; memoryMb?: number }

/** The whole table, or a TableFileError that says why there is none. Never a part of it. */
export async function readTable(bytes: Buffer, ask: TableAsk, limits: TableFileLimits, bounds: ReadBounds = {}): Promise<TableRead> {
    if (bytes.length > limits.maxBytes) throw fileTooLarge(bytes.length, limits.maxBytes);
    const rows: TableRead['rows'] = [];
    const last = await reads.run(() => oneRead({ do: 'table', bytes, ask, limits }, bounds, part => { for (const r of part) rows.push(r); }));
    if (last.t !== 'table') throw new Error(`the table reader answered "${last.t}"`);
    return { ...last.table, rows };
}

/** What the table holds, whatever its number of rows. */
export async function surveyTable(bytes: Buffer, ask: TableAsk, limits: TableFileLimits, bounds: ReadBounds = {}): Promise<TableSurvey> {
    if (bytes.length > limits.maxBytes) throw fileTooLarge(bytes.length, limits.maxBytes);
    const last = await reads.run(() => oneRead({ do: 'survey', bytes, ask }, bounds, () => undefined));
    if (last.t !== 'survey') throw new Error(`the table reader answered "${last.t}"`);
    return last.survey;
}

/** The beginning of a workbook as text, with how much of it that is. */
export async function previewTable(bytes: Buffer, maxBytes: number, bounds: ReadBounds = {}): Promise<PreviewRead> {
    const last = await reads.run(() => oneRead({ do: 'preview', bytes, maxBytes }, bounds, () => undefined));
    if (last.t !== 'preview') throw new Error(`the table reader answered "${last.t}"`);
    return last.preview;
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
