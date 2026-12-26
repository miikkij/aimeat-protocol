/**
 * @file test/unit/write-tally-flush.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The flush of the memory write tally (security review portion 72): a caller that asks for
 *   it while another flush runs gets its answer when every touch before the call is stored; a failed
 *   write is tried again and counted once; and whoever decides by the last writer does not decide on
 *   counts that could not be stored. On a real SQLite store.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import {
  flushWriteTallyBuffer, holdWriteTallyForErasure, initWriteTallyBuffer, recordMemoryTouch, resetWriteTallyBuffer, shutdownWriteTallyBuffer,
} from '../../src/services/data-map/write-tally-buffer.js';
import { pulseSpender } from '../../src/services/living/pulse-spend.js';

const ALICE = 'alice@node-test';
const APP = `eco:desk#${ALICE}`;
const KEY = 'living.report.config';
const NEVER = 3_600_000;
const config = { nodeId: 'node-test' } as unknown as AimeatConfig;

let storage: SqliteStorage;
beforeEach(() => { storage = new SqliteStorage(':memory:'); resetWriteTallyBuffer(); initWriteTallyBuffer(storage as unknown as Storage, NEVER); });
/** Opens the write a test holds, also when the test failed before it did so itself. */
let openHeld = (): void => {};
afterEach(async () => { openHeld(); await settle(); resetWriteTallyBuffer(); await shutdownWriteTallyBuffer(); storage.close(); });

const settle = () => new Promise(r => setTimeout(r, 20));
const touch = (writer: string, at: string, key = KEY, ownerGaii = ALICE) => recordMemoryTouch({ ownerGaii, key, writerPrincipal: writer, kind: 'write', at });
const rows = async (key = KEY) => (await storage.listMemoryWriteTally({ ownerGaii: ALICE, key })).map(r => [r.writerPrincipal, r.writeCount]).sort();

/** The next key-tally writes wait until `open`, and then go through or fail. */
function hold(outcome: 'store' | 'fail' = 'store') {
  const real = storage.upsertMemoryWriteTally.bind(storage);
  let open = (): void => {};
  let started = (): void => {};
  const gate = new Promise<void>(r => { open = r; });
  const running = new Promise<void>(r => { started = r; });
  openHeld = open;
  let calls = 0;
  storage.upsertMemoryWriteTally = (async (batch: Parameters<typeof real>[0]) => {
    if (calls++ > 0) return real(batch);
    started();
    await gate;
    if (outcome === 'fail') throw new Error('the database did not answer');
    return real(batch);
  }) as typeof storage.upsertMemoryWriteTally;
  return { open, running };
}
const failing = (times: number) => {
  const real = storage.upsertMemoryWriteTally.bind(storage);
  let left = times;
  storage.upsertMemoryWriteTally = (async (batch: Parameters<typeof real>[0]) => {
    if (left > 0) { left--; throw new Error('the database did not answer'); }
    return real(batch);
  }) as typeof storage.upsertMemoryWriteTally;
};
/** Both writers known to the buffer, and the owner the last one of them. */
async function ownerWroteLast() {
  touch(APP, '2026-12-26T10:00:00.000Z');
  touch(ALICE, '2026-12-26T10:00:01.000Z');
  await settle();
}

describe('a flush asked for while another one runs', () => {
  it('answers when the running flush and the touches after it are stored, so the last writer is the last writer', async () => {
    await ownerWroteLast();
    const gate = hold();
    touch(APP, '2026-12-26T10:00:02.000Z');
    const interval = flushWriteTallyBuffer();
    await gate.running;
    touch(APP, '2026-12-26T10:00:03.000Z');
    let answered = false;
    const spender = pulseSpender({ storage: storage as unknown as Storage, config }, ALICE, KEY).then(s => { answered = true; return s; });
    await settle();
    expect(answered).toBe(false);
    gate.open();
    await interval;
    expect(await spender).toBe(APP);
    expect(await rows()).toEqual([[ALICE, 1], [APP, 3]]);
  });

  it('waits for the first touch of a writer, which is written at once', async () => {
    touch(ALICE, '2026-12-26T10:00:00.000Z');
    await settle();
    const gate = hold();
    touch(APP, '2026-12-26T10:00:01.000Z');
    await gate.running;
    const spender = pulseSpender({ storage: storage as unknown as Storage, config }, ALICE, KEY);
    await settle();
    gate.open();
    expect(await spender).toBe(APP);
    await flushWriteTallyBuffer();
    expect(await rows()).toEqual([[ALICE, 1], [APP, 1]]);
  });

  it('a touch of the same writer that comes while the first one is written is counted too', async () => {
    const gate = hold();
    touch(APP, '2026-12-26T10:00:01.000Z');
    await gate.running;
    touch(APP, '2026-12-26T10:00:02.000Z');
    gate.open();
    await settle();
    await flushWriteTallyBuffer();
    expect(await rows()).toEqual([[APP, 2]]);
  });
});

describe('a flush that fails', () => {
  it('keeps the counts for the next one, and counts each touch once', async () => {
    await ownerWroteLast();
    touch(APP, '2026-12-26T10:00:02.000Z');
    failing(1);
    await flushWriteTallyBuffer();
    touch(APP, '2026-12-26T10:00:03.000Z');
    await flushWriteTallyBuffer();
    expect(await rows()).toEqual([[ALICE, 1], [APP, 3]]);
  });

  it('a first touch whose write fails is carried by the next flush, once', async () => {
    failing(1);
    touch(APP, '2026-12-26T10:00:01.000Z');
    await settle();
    await flushWriteTallyBuffer();
    expect(await rows()).toEqual([[APP, 1]]);
  });

  it('lets nobody decide by the last writer while the counts are not stored, and lets them decide after', async () => {
    await ownerWroteLast();
    touch(APP, '2026-12-26T10:00:02.000Z');
    failing(1);
    const deps = { storage: storage as unknown as Storage, config };
    await expect(pulseSpender(deps, ALICE, KEY)).rejects.toThrow();
    expect(await pulseSpender(deps, ALICE, KEY)).toBe(APP);
  });

  it('gives up on a count that never goes through, so the later ones are stored', async () => {
    await ownerWroteLast();
    const real = storage.upsertMemoryWriteTally.bind(storage);
    storage.upsertMemoryWriteTally = (async (batch: Parameters<typeof real>[0]) => {
      if (batch.some(r => r.writerPrincipal === APP)) throw new Error('refused');
      return real(batch);
    }) as typeof storage.upsertMemoryWriteTally;
    touch(APP, '2026-12-26T10:00:02.000Z');
    for (let i = 0; i < 3; i++) await flushWriteTallyBuffer();
    touch(ALICE, '2026-12-26T10:00:04.000Z');
    for (let i = 0; i < 6; i++) await flushWriteTallyBuffer();
    expect((await rows()).find(([w]) => w === ALICE)).toEqual([ALICE, 2]);
  });
});

describe('a flush of more rows than one PostgreSQL statement takes', () => {
  it('goes in several statements, and every count is stored', async () => {
    const keys = Array.from({ length: 10_000 }, (_, i) => `many.k${i}`);
    for (const key of keys) touch(APP, '2026-12-26T10:00:00.000Z', key);
    await flushWriteTallyBuffer();
    const real = storage.upsertMemoryWriteTally.bind(storage);
    const sizes: number[] = [];
    storage.upsertMemoryWriteTally = (async (batch: Parameters<typeof real>[0]) => { sizes.push(batch.length); return real(batch); }) as typeof storage.upsertMemoryWriteTally;
    for (const key of keys) touch(APP, '2026-12-26T10:00:01.000Z', key);
    await flushWriteTallyBuffer();
    // 65 535 parameters in one statement, 7 of them per row.
    expect(Math.max(...sizes) * 7).toBeLessThan(65_535);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(keys.length);
    expect(await rows(keys.at(-1))).toEqual([[APP, 2]]);
  });
});

describe('an account erased while its counts could not be stored', () => {
  it('leaves none of them waiting', async () => {
    const other = 'bob@node-test';
    touch(ALICE, '2026-12-26T10:00:00.000Z', 'shared.list', other);
    await settle();
    touch(ALICE, '2026-12-26T10:00:01.000Z', 'shared.list', other);
    failing(1);
    const release = await holdWriteTallyForErasure({ name: 'alice', ghii: ALICE });
    release();
    await flushWriteTallyBuffer();
    const left = await storage.listMemoryWriteTally({ ownerGaii: other, key: 'shared.list' });
    expect(left.map(r => r.writeCount)).toEqual([1]);
  });
});
