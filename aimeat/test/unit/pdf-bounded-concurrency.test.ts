/**
 * @file test/unit/pdf-bounded-concurrency.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bounded PDF reads (pdf-bounded.ts) run a few at a time. Each one starts a child process
 *   whose memory limit is the node's setting (1 GB by default), and nothing capped how many ran at
 *   once, so several PDFs arriving together each took their own gigabyte. Reads past the cap now wait
 *   for a free slot and are then read as before: none is refused, and a read that fails frees its
 *   slot. The child process is replaced here by a stand-in that counts how many are alive.
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: every unmeasured PDF starts its own child process, with no cap on
 *     how many run at once.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';

const live = vi.hoisted(() => ({ now: 0, max: 0, started: 0 }));

vi.mock('../../src/services/isolation/contained-worker.js', () => ({
  ContainedWorker: class extends EventEmitter {
    private alive = true;
    constructor(_source: string, opts: { workerData: { bytes: ArrayBuffer } }) {
      super();
      live.started++;
      live.now++;
      live.max = Math.max(live.max, live.now);
      const first = new Uint8Array(opts.workerData.bytes)[0];
      setTimeout(() => this.emit('message', first === 0x21
        ? { ok: false, name: 'InvalidPDFException', message: 'Invalid PDF structure.' }
        : { ok: true, out: { text: `read ${first}` } }), 20);
    }
    getHeapStatistics() { return Promise.resolve({ used_heap_size: 0, external_memory: 0 }); }
    terminate() { if (this.alive) { this.alive = false; live.now--; } return Promise.resolve(0); }
  },
}));

const { readPdfBounded } = await import('../../src/services/file-text/pdf-bounded.js');

const limits = { timeMs: 10_000, memoryMb: 1024 };

beforeEach(() => { live.now = 0; live.max = 0; live.started = 0; });

describe('bounded PDF reads', () => {
  it('eight reads at once run at most two child processes at a time, and every one is read', async () => {
    const got = await Promise.all(Array.from({ length: 8 }, (_, i) => readPdfBounded(Buffer.from([i]), limits, { text: true })));
    expect(got.map((g) => g.text)).toEqual(Array.from({ length: 8 }, (_, i) => `read ${i}`));
    expect(live.started).toBe(8);
    expect(live.max).toBeLessThanOrEqual(2);
  });

  it('a read that fails frees its slot for the next one', async () => {
    const reads = [0x21, 1, 0x21, 2, 3].map((b) => readPdfBounded(Buffer.from([b]), limits, { text: true }).then((g) => g.text, (e: Error) => e.name));
    expect(await Promise.all(reads)).toEqual(['InvalidPDFException', 'read 1', 'InvalidPDFException', 'read 2', 'read 3']);
    expect(live.max).toBeLessThanOrEqual(2);
    expect(live.now).toBe(0);
  });

  it('one read alone is read as before', async () => {
    expect(await readPdfBounded(Buffer.from([7]), limits, { text: true })).toEqual({ text: 'read 7' });
    expect(live.max).toBe(1);
  });
});
