/**
 * @file src/services/isolation/script-obfuscator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Obfuscates an app's scripts in a process of its own, under a time and a memory limit,
 *   and keeps the result per app and script.
 *
 *   WHY A PROCESS. The obfuscator needs about 15 seconds of computing and 450 MB for one megabyte of
 *   script, and an app may hold five. In the node's own thread every other request waited for it.
 *
 *   WHY PER SCRIPT. The page around a script is made for one request (its address, its language, its
 *   marks), so a stored page handed one visitor's page to the next. The script is the app's own text:
 *   what is kept is named by the app and the hash of that text, and nothing else.
 *
 *   A script that reads as no JavaScript is served as written, and the answer is remembered. One that
 *   reached a limit is served as written too, and tried again after RETRY_MS. A process that did not
 *   start is remembered nowhere.
 *
 *   ONLY THE SCRIPT AT THE LIMIT. A limit ends the process, so the scripts it had not finished run in a
 *   new one. The script that was running goes first there: with a process of its own it either finishes
 *   or is the one at the limit. A page gets at most MAX_PROCESSES of them per serve; what is left then
 *   is served as written once and goes on at the next serve.
 * @structure obfuscatedScripts(app, scripts, options, bounds) · dropObfuscatedScripts(app) ·
 *   JOB_SECONDS · MAX_PROCESSES · SMALL_CHARS · KEPT_CHARS · RETRY_MS
 * @usage const done = await obfuscatedScripts('alice/shop.html', codes, OBFUSCATOR_OPTIONS); done.get(code)
 * @version-history
 *   v1.0.1 — 2026-12-26 — A script at the limit no longer takes the obfuscation from the scripts after it.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77, F-2a536986e0, F-56486afe38, F-62fbf87e79).
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { logger } from '../../utils/logger.js';
import { Semaphore } from '../../utils/semaphore.js';
import { ContainedWorker } from './contained-worker.js';

/** The longest one process may take. Two megabytes of script took 31 s, measured 2026-12-26. */
export const JOB_SECONDS = 180;
/** The most processes one page's scripts get in one serve, so a page of slow scripts does not hold a place for hours. */
export const MAX_PROCESSES = 5;
/** A page with at most this much script takes a place among the small ones, so it never waits for a large one. */
export const SMALL_CHARS = 200_000;
/** The most obfuscated text kept in this process; the oldest goes first. */
export const KEPT_CHARS = 64_000_000;
/** How long a script that reached a limit is served as written before it is tried again. */
export const RETRY_MS = 10 * 60_000;

const SMALL_MEMORY_MB = 1024;
const LARGE_MEMORY_MB = 2560;

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const obfuscator = require(workerData.library);
workerData.scripts.forEach((code, i) => {
  let out = null;
  try { out = obfuscator.obfuscate(code, workerData.options).getObfuscatedCode(); } catch { /* not JavaScript: null is the answer */ }
  parentPort.postMessage({ i, out });
});
`;

/** The obfuscated text, or null for a script that is served as written; `until` when that answer ends. */
interface Kept { out: string | null; until?: number }

// process-local: a second process obfuscates the same script once more, to a text that runs the same.
const kept = new Map<string, Kept>();
// process-local: the size of `kept` in this process.
let keptChars = 0;
// process-local: the jobs this process runs; a second process starts its own.
const running = new Map<string, Promise<string | null>>();
// process-local: the caps are per process, because they bound this process's children.
const smallJobs = new Semaphore(2);
const largeJobs = new Semaphore(1);

const nameOf = (app: string, code: string): string => `${app}@${createHash('sha256').update(code).digest('hex')}`;

function drop(name: string): void {
  const entry = kept.get(name);
  if (!entry) return;
  keptChars -= entry.out?.length ?? 0;
  kept.delete(name);
}

function keep(name: string, entry: Kept): void {
  drop(name);
  kept.set(name, entry);
  keptChars += entry.out?.length ?? 0;
  for (const oldest of kept.keys()) {
    if (oldest === name || (keptChars <= KEPT_CHARS && kept.size <= 10_000)) break;
    drop(oldest);
  }
}

function read(name: string): Kept | undefined {
  const entry = kept.get(name);
  if (entry?.until === undefined || entry.until > Date.now()) return entry;
  drop(name);
  return undefined;
}

export interface JobBounds { seconds?: number; memoryMb?: number }

/** What one job answered: a text or null per script it finished, and why it ended before the rest. */
interface JobAnswer { done: Map<number, string | null>; stopped?: 'limit' | 'failed'; why?: string }

function startWorker(scripts: string[], options: object, memoryMb: number): ContainedWorker {
  const library = createRequire(import.meta.url).resolve('javascript-obfuscator');
  return new ContainedWorker(WORKER_SOURCE, { workerData: { scripts, options, library }, memoryMb });
}

function oneJob(scripts: string[], options: object, bounds: Required<JobBounds>): Promise<JobAnswer> {
  const done = new Map<number, string | null>();
  let worker: ContainedWorker;
  try { worker = startWorker(scripts, options, bounds.memoryMb); } catch (err) {
    return Promise.resolve({ done, stopped: 'failed', why: String(err) });
  }
  return new Promise((resolve) => {
    let settled = false;
    const end = (stopped?: 'limit' | 'failed', why?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(done.size === scripts.length ? { done } : { done, stopped: stopped ?? 'failed', why });
    };
    const timer = setTimeout(() => end('limit', `longer than ${bounds.seconds} seconds`), bounds.seconds * 1000);
    worker.on('message', (m: { i: number; out: string | null }) => {
      done.set(m.i, m.out);
      if (done.size === scripts.length) end();
    });
    worker.on('error', (err: Error & { code?: string }) => {
      if (err.code === 'ERR_WORKER_OUT_OF_MEMORY') end('limit', `more than ${bounds.memoryMb} MB of memory`);
      else end('failed', err.message);
    });
    // Ended without an answer: the script that was running ended it, and it ends the next process the same way.
    worker.on('exit', (code: number) => end('limit', `the process ended with code ${code}`));
  });
}

/** Runs the scripts of one page that nobody has run yet, and keeps every answer that lasts. */
async function runJob(app: string, scripts: string[], options: object, bounds: JobBounds): Promise<Map<string, string | null>> {
  const small = scripts.reduce((sum, s) => sum + s.length, 0) <= SMALL_CHARS;
  const limits = {
    seconds: bounds.seconds ?? JOB_SECONDS,
    memoryMb: bounds.memoryMb ?? (small ? SMALL_MEMORY_MB : LARGE_MEMORY_MB),
  };
  const out = new Map<string, string | null>(scripts.map((code) => [code, null]));
  const servedAsWritten = (count: number, chars: number, answer: JobAnswer): void => {
    logger.warn('script-obfuscator: scripts of an app are served as written', {
      app, scripts: count, chars, reason: answer.stopped, why: answer.why,
    });
  };
  // The short ones first: most pages then have only their largest script left when a limit comes.
  let left = [...scripts].sort((a, b) => a.length - b.length);
  for (let processes = 1; left.length > 0; processes++) {
    const batch = left;
    // The place is given back between two processes, so another app's page gets its turn.
    const answer = await (small ? smallJobs : largeJobs).run(() => oneJob(batch, options, limits));
    for (const [i, text] of answer.done) {
      out.set(batch[i], text);
      keep(nameOf(app, batch[i]), { out: text });
    }
    left = batch.filter((_, i) => !answer.done.has(i));
    // The first of its process had the whole limit for itself. A later one had only what was left of it.
    if (answer.stopped === 'limit' && answer.done.size === 0) {
      const [atLimit, ...others] = left;
      keep(nameOf(app, atLimit), { out: null, until: Date.now() + RETRY_MS });
      servedAsWritten(1, atLimit.length, answer);
      left = others;
    }
    if (left.length > 0 && (answer.stopped === 'failed' || processes >= MAX_PROCESSES)) {
      servedAsWritten(left.length, left.reduce((sum, s) => sum + s.length, 0), answer);
      break;
    }
  }
  return out;
}

/**
 * The obfuscated text of each script, or null for one that is served as written. A script two visitors
 * ask for at once is run once. Never throws for a script: the page is served either way.
 */
export async function obfuscatedScripts(
  app: string, scripts: readonly string[], options: object, bounds: JobBounds = {},
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const waiting: Array<Promise<void>> = [];
  const missing: string[] = [];
  for (const code of new Set(scripts)) {
    const name = nameOf(app, code);
    const entry = read(name);
    if (entry) { out.set(code, entry.out); continue; }
    const job = running.get(name);
    if (job) waiting.push(job.then((text) => { out.set(code, text); }));
    else missing.push(code);
  }
  if (missing.length) {
    const job = runJob(app, missing, options, bounds);
    for (const code of missing) {
      const name = nameOf(app, code);
      const one = job.then((texts) => texts.get(code) ?? null).finally(() => running.delete(name));
      running.set(name, one);
      waiting.push(one.then((text) => { out.set(code, text); }));
    }
  }
  await Promise.all(waiting);
  return out;
}

/** Lets go of what is kept for one app (a republish, a changed setting, a removal). */
export function dropObfuscatedScripts(app: string): void {
  for (const name of [...kept.keys()]) if (name.startsWith(`${app}@`)) drop(name);
}
