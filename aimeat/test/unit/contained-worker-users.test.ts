/**
 * @file test/unit/contained-worker-users.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The four users of ContainedWorker when a message to the child process does not go through:
 *   the PDF reader, the picture metadata reader, the table reader and the script obfuscator. A failed
 *   heap question changes no answer, and a message the worker needed ends the read with an answer to the
 *   caller. No read here has a time limit that could end it instead, or the limit is far above the test's.
 *
 *   The incident: CI run 52812127758, "write EPIPE" from the memory poll of a PDF that was read whole.
 * @structure a heap question fails · the first message fails · the job fails to reach a waiting worker
 * @usage pnpm exec vitest run test/unit/contained-worker-users.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as ChildProcessModule from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { failSends } from '../helpers/failing-ipc.js';
import { aiMarkedPng, invoicePdf } from '../helpers/content-class-fixtures.js';
import { readPdfBounded } from '../../src/services/file-text/pdf-bounded.js';
import { readExifrBounded } from '../../src/services/content/internal/media-read-bounded.js';
import { tableFileLimits } from '../../src/services/table-file/contract.js';
import { readTable } from '../../src/services/table-file/read-bounded.js';
import { obfuscatedScripts } from '../../src/services/isolation/script-obfuscator.js';
import { OBFUSCATOR_OPTIONS } from '../../src/utils/app-obfuscate.js';

type Sent = { t?: string };
/** Which messages fail in the test that runs, and how many did. */
const ipc = vi.hoisted(() => ({ fails: (_m: { t?: string }): boolean => false, failed: 0 }));
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcessModule>();
  const spawn = (command: string, args: string[], options: ChildProcessModule.SpawnOptions): ChildProcess => {
    const child = original.spawn(command, args, options);
    failSends(child, (m) => { const fails = ipc.fails(m); if (fails) ipc.failed++; return fails; });
    return child;
  };
  return { ...original, spawn };
});
afterEach(() => { ipc.fails = () => false; ipc.failed = 0; });

const heapQuestion = (m: Sent): boolean => m.t === 'heap';
const firstMessage = (m: Sent): boolean => m.t === undefined;
const post = (m: Sent): boolean => m.t === 'post';

const NO_TIME_LIMIT = { timeMs: 0, memoryMb: 512 };
const exif = (memoryMb = NO_TIME_LIMIT.memoryMb) =>
  readExifrBounded(aiMarkedPng(), { ihdr: true, mergeOutput: false }, { ihdr: ['ImageWidth', 'ImageHeight'] }, { ...NO_TIME_LIMIT, memoryMb });
const table = () => readTable(Buffer.from('a,b\n1,x\n2,y\n'), { kind: 'csv' }, tableFileLimits(undefined));
const script = (name: string) => `(function(){var secretName="${name}";window.go=function(){return secretName;};})();`;

describe('a heap question that fails', () => {
  it('leaves the PDF read whole', async () => {
    ipc.fails = heapQuestion;
    const got = await readPdfBounded(await invoicePdf(), NO_TIME_LIMIT, { text: true, meta: [] });
    expect(got.text).toContain('LASKU / INVOICE 2026-041');
    expect(got.pages).toBe(1);
    expect(ipc.failed).toBeGreaterThan(0);
  }, 30_000);

  it('leaves the picture\'s metadata read', async () => {
    ipc.fails = heapQuestion;
    const got = await exif();
    expect((got.parsed?.ihdr as Record<string, unknown>).ImageWidth).toBe(24);
    expect(ipc.failed).toBeGreaterThan(0);
  }, 30_000);
});

describe('the first message fails, so the worker never starts', () => {
  it('the PDF read, the metadata read and the table read reject', async () => {
    ipc.fails = firstMessage;
    await expect(readPdfBounded(await invoicePdf(), NO_TIME_LIMIT, { text: true })).rejects.toThrow('write EPIPE');
    // Another memory limit than the reads before it, so that a new worker is started.
    await expect(exif(300)).rejects.toThrow('write EPIPE');
    await expect(table()).rejects.toThrow('write EPIPE');
  }, 30_000);

  it('the script is served as written, and is obfuscated at the next serve', async () => {
    ipc.fails = firstMessage;
    const code = script('bakery');
    expect((await obfuscatedScripts('alice/bakery.html', [code], OBFUSCATOR_OPTIONS)).get(code)).toBeNull();
    ipc.fails = () => false;
    const next = (await obfuscatedScripts('alice/bakery.html', [code], OBFUSCATOR_OPTIONS)).get(code);
    expect(next).toEqual(expect.any(String));
    expect(next).not.toContain('secretName');
  }, 60_000);
});

describe('a job that does not reach a waiting worker', () => {
  it('ends the metadata read with an answer, and the next read gets a new worker', async () => {
    await exif();
    ipc.fails = post;
    await expect(exif()).rejects.toThrow('the metadata reader stopped before it answered');
    ipc.fails = () => false;
    expect((await exif()).parsed).toBeDefined();
  }, 30_000);
});
