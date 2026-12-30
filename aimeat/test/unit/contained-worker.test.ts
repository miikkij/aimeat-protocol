/**
 * @file test/unit/contained-worker.test.ts
 * SPDX-License-Identifier: MIT
 * @description ContainedWorker (src/services/isolation/contained-worker.ts): a worker that fills its heap ends its
 *   own child process and reports ERR_WORKER_OUT_OF_MEMORY, while this process goes on; and the parts
 *   of the Worker interface the bounded readers use still work (messages, heap statistics, terminate).
 *
 *   ATTACK. The worker below pushes small arrays until its 64 MB heap is full. In a plain worker thread
 *   this aborted the whole process on Node 24.22 (FATAL ERROR: Reached heap limit), with and without a
 *   terminate, which is how CI lost a unit run on 2026-11-14. Run three times here, so one lucky run
 *   through Node's own out-of-memory path does not pass the test.
 * @structure attack · a message that does not reach the child · a child that cannot start · use kept
 * @usage pnpm exec vitest run test/unit/contained-worker.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-30 — A write that fails after send() returned is no error of the worker, and the
 *     answer already sent arrives; a child that cannot start reports its error and exits.
 *   v1.1.0 — 2026-12-24 — The last messages of a worker arrive before its exit, in a busy process too.
 *   v1.0.0 — 2026-11-14 — Initial.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type * as ChildProcessModule from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { failSends } from '../helpers/failing-ipc.js';
import { ContainedWorker, abortedOnMemory } from '../../src/services/isolation/contained-worker.js';

/** The real spawn, with the child kept for the test; `onSpawn` and `instead` hold for one test. */
const children = vi.hoisted(() => ({
  last: undefined as ChildProcess | undefined,
  onSpawn: undefined as ((child: ChildProcess) => void) | undefined,
  instead: undefined as ChildProcess | undefined,
}));
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcessModule>();
  const spawn = (command: string, args: string[], options: ChildProcessModule.SpawnOptions): ChildProcess => {
    const child = children.instead ?? original.spawn(command, args, options);
    children.last = child;
    children.onSpawn?.(child);
    return child;
  };
  return { ...original, spawn };
});
afterEach(() => { children.onSpawn = undefined; children.instead = undefined; });

const FILL_HEAP = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', () => {
  const keep = [];
  for (;;) keep.push(new Array(1000).fill({ a: Math.random() }));
});
`;

const ECHO = `
const { parentPort, workerData } = require('node:worker_threads');
parentPort.on('message', (m) => parentPort.postMessage({ echo: m, prefix: workerData.prefix, bytes: m.bytes ? m.bytes.byteLength : 0 }));
`;

function runToEnd(worker: ContainedWorker): Promise<{ errors: string[]; exit: number }> {
  return new Promise((resolve) => {
    const errors: string[] = [];
    worker.on('error', (err: Error & { code?: string }) => errors.push(err.code ?? err.message));
    worker.on('exit', (exit: number) => resolve({ errors, exit }));
  });
}

describe('a worker that fills its heap ends its own process, not this one', () => {
  it('reports ERR_WORKER_OUT_OF_MEMORY and exits, three times over', async () => {
    for (let i = 0; i < 3; i++) {
      const worker = new ContainedWorker(FILL_HEAP, { memoryMb: 64 });
      const ended = runToEnd(worker);
      worker.postMessage('go');
      const { errors } = await ended;
      expect(errors).toContain('ERR_WORKER_OUT_OF_MEMORY');
    }
    // Still here: this process was not aborted.
    expect(process.memoryUsage().rss).toBeGreaterThan(0);
  }, 90_000);

  it('a child ended by SIGABRT or exit code 134 counts as the memory limit, a kill does not', () => {
    expect(abortedOnMemory(null, 'SIGABRT')).toBe(true);
    expect(abortedOnMemory(134, null)).toBe(true);
    expect(abortedOnMemory(null, 'SIGKILL')).toBe(false);
    expect(abortedOnMemory(0, null)).toBe(false);
  });
});

describe('a message that does not reach the child', () => {
  /** Holds this thread until the child has ended, so its end and its last messages are not read yet. */
  function blockUntilEnded(pid: number): void {
    const until = Date.now() + 15_000;
    const ended = (): boolean => {
      try { process.kill(pid, 0); } catch { return true; }
      // On Linux an ended child stays as a zombie until this process has read its end.
      try { return / Z /.test(readFileSync(`/proc/${pid}/stat`, 'latin1')); } catch { return false; }
    };
    while (!ended() && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }

  it('is no error of the worker, and the answer the child sent before it ended still arrives', async () => {
    const worker = new ContainedWorker("require('node:worker_threads').parentPort.postMessage('the answer');");
    const heard: unknown[] = [];
    worker.on('message', (m) => heard.push(m));
    const ended = runToEnd(worker);
    blockUntilEnded(children.last!.pid!);
    // The child has ended and this process has not read that: both writes go to a closed pipe.
    const asked = worker.getHeapStatistics().then(() => 'answered', (err: Error) => err.message);
    worker.postMessage('too late');
    expect(await ended).toEqual({ errors: [], exit: 0 });
    expect(heard).toEqual(['the answer']);
    expect(await asked).toMatch(/EPIPE|ended/);
  }, 30_000);

  it('a heap question that fails rejects that question only', async () => {
    const worker = new ContainedWorker(ECHO, { workerData: { prefix: 'p' } });
    const errors: string[] = [];
    worker.on('error', (err: Error) => errors.push(err.message));
    try {
      let fail = true;
      failSends(children.last!, (m) => m.t === 'heap' && fail);
      const lost = worker.getHeapStatistics().then(() => 'answered', (err: Error) => err.message);
      fail = false;
      const next = await worker.getHeapStatistics();
      expect(next.used_heap_size).toBeGreaterThan(0);
      expect(errors).toEqual([]);
      expect(await lost).toBe('write EPIPE');
      const reply = new Promise((resolve) => worker.on('message', resolve));
      worker.postMessage({ hello: 'world' });
      expect(await reply).toMatchObject({ echo: { hello: 'world' } });
    } finally {
      await worker.terminate();
    }
  }, 30_000);

  it('a post that fails is no error, and the worker still ends when its child stays up', async () => {
    const worker = new ContainedWorker(ECHO, { workerData: { prefix: 'p' } });
    const ended = runToEnd(worker);
    await worker.getHeapStatistics();
    failSends(children.last!, (m) => m.t === 'post');
    worker.postMessage({ hello: 'world' });
    try {
      expect((await ended).errors).toEqual([]);
    } finally {
      await worker.terminate();
    }
  }, 10_000);

  it('a first message that fails is reported, because the worker never started', async () => {
    children.onSpawn = (child) => { failSends(child, (m) => m.t === undefined); };
    const worker = new ContainedWorker(ECHO, { workerData: { prefix: 'p' } });
    expect(await new Promise<string>((resolve) => worker.on('error', (err: Error) => resolve(err.message)))).toBe('write EPIPE');
    await worker.terminate();
  }, 10_000);
});

describe('a child that cannot start', () => {
  it('reports its error once, then exits, and leaves nobody waiting', async () => {
    const execPath = process.execPath;
    process.execPath = `${execPath}-that-does-not-exist`;
    let worker: ContainedWorker;
    try { worker = new ContainedWorker(ECHO, { workerData: { prefix: 'p' } }); } finally { process.execPath = execPath; }
    const asked = worker.getHeapStatistics().then(() => 'answered', () => 'refused');
    expect(await runToEnd(worker)).toEqual({ errors: ['ENOENT'], exit: 1 });
    expect(await asked).toBe('refused');
    expect(await worker.terminate()).toBe(1);
  }, 10_000);

  it('reports its error when Node gave the child no channel (too many open files)', async () => {
    // Node returns such a child without send() and emits its 'error' on the next tick.
    const child = new EventEmitter() as ChildProcess;
    children.instead = child;
    const worker = new ContainedWorker(ECHO);
    process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })));
    expect(await runToEnd(worker)).toEqual({ errors: ['EMFILE'], exit: 1 });
  }, 10_000);
});

describe('the Worker interface the bounded readers use', () => {
  it('carries workerData and messages both ways, an ArrayBuffer included', async () => {
    const worker = new ContainedWorker(ECHO, { workerData: { prefix: 'p' } });
    try {
      const reply = new Promise<Record<string, unknown>>((resolve) => worker.on('message', resolve));
      const bytes = new Uint8Array([1, 2, 3, 4, 5]).buffer;
      worker.postMessage({ hello: 'world', bytes }, [bytes]);
      expect(await reply).toMatchObject({ echo: { hello: 'world' }, prefix: 'p', bytes: 5 });
    } finally {
      await worker.terminate();
    }
  }, 30_000);

  it('answers the worker\'s heap statistics, and rejects them once it has ended', async () => {
    const worker = new ContainedWorker(ECHO, { workerData: { prefix: 'p' }, memoryMb: 64 });
    const s = await worker.getHeapStatistics();
    expect(s.used_heap_size).toBeGreaterThan(0);
    expect(typeof s.external_memory).toBe('number');
    const code = await worker.terminate();
    expect(typeof code).toBe('number');
    await expect(worker.getHeapStatistics()).rejects.toThrow(/ended/);
  }, 30_000);

  it('delivers every message of a worker that ends at once, while this process is busy', async () => {
    // The end of the child and its last messages wait together here, and the end was told first: a file
    // that was read whole counted as a reader that stopped before it answered.
    const busy = setInterval(() => { const until = Date.now() + 250; while (Date.now() < until); }, 10);
    try {
      const source = "const { parentPort } = require('node:worker_threads'); for (let i = 0; i < 20; i++) parentPort.postMessage(i);";
      const heard = await Promise.all(Array.from({ length: 12 }, () => new Promise<number>((resolve) => {
        let got = 0;
        const worker = new ContainedWorker(source);
        worker.on('message', () => { got++; });
        worker.on('exit', () => resolve(got));
      })));
      expect(heard).toEqual(Array.from({ length: 12 }, () => 20));
    } finally { clearInterval(busy); }
  }, 30_000);

  it('emits exit once when terminated', async () => {
    const worker = new ContainedWorker(ECHO, { workerData: { prefix: 'p' } });
    let exits = 0;
    worker.on('exit', () => { exits++; });
    await worker.getHeapStatistics();
    await worker.terminate();
    await worker.terminate();
    await new Promise((r) => setTimeout(r, 100));
    expect(exits).toBe(1);
  }, 30_000);
});
