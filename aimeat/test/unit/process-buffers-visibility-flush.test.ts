/**
 * @file test/unit/process-buffers-visibility-flush.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shutdown flush (server-bootstrap/process-buffers.ts flushProcessBuffers) writes the
 *   visibility counts and the behaviour counts still waiting in their buffers. Both counters merge on a
 *   ten-second timer (FLUSH_MS), and the shutdown flush asked neither, so the counts of the last ten
 *   seconds were lost at every stop and deploy; flushAllVisibility existed and had no caller (review in
 *   portions, unit M3, item M3-14).
 *
 *   Real SQLite storage. The counts go in through countVisit and recordBehaviour as a served page
 *   sends them, and nothing but flushProcessBuffers merges them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/process-buffers-visibility-flush.test.ts
 * @version-history
 *   2026-12-13 — Initial (review in portions, unit M3, item M3-14): red before flushProcessBuffers
 *     flushed the two counters.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { flushProcessBuffers } from '../../src/server-bootstrap/process-buffers.js';
import { countVisit, flushVisibility } from '../../src/services/visibility/visibility-counter.js';
import { recordBehaviour, flushBehaviour } from '../../src/services/visibility/behaviour-counter.js';
import { VISIBILITY_MONTH_PREFIX } from '../../src/models/visibility-schemas.js';
import { behaviourAppKey } from '../../src/models/behaviour-schemas.js';
import { people, type People } from './erasure-test-kit.js';

let storage: Storage;
let p: People;
const months = async (ghii: string) => (await storage.listMemory(ghii, { prefix: VISIBILITY_MONTH_PREFIX })).map(r => r.key);
const behaviour = (ghii: string) => storage.getMemory(ghii, behaviourAppKey('app.html'));
/** One page load and its behaviour report, as a served app sends them. */
async function visit(ghii: string): Promise<void> {
  countVisit(storage, {} as AimeatConfig, { ownerGaii: ghii, target: 'app.html' });
  recordBehaviour(storage, { ownerGhii: ghii, app: 'app.html', optedOut: false });
  // The visit reads the owner's switch before its count lands in the buffer.
  await new Promise(r => setTimeout(r, 50));
}

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  p = await people(storage);
});

afterAll(async () => {
  await flushVisibility(storage);
  await flushBehaviour(storage);
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

describe('the shutdown flush writes the visibility and behaviour counts still waiting', () => {
  it('FAILURE: counts inside the ten-second window are in the records after flushProcessBuffers', async () => {
    await visit(p.aliceGhii);
    // Nothing merged yet: the counts wait for their timer.
    expect(await months(p.aliceGhii)).toEqual([]);
    expect(await behaviour(p.aliceGhii)).toBeNull();

    await flushProcessBuffers();

    // Before the fix both stayed in the buffer, and a stop lost them.
    expect({ months: (await months(p.aliceGhii)).length, behaviour: (await behaviour(p.aliceGhii)) !== null })
      .toEqual({ months: 1, behaviour: true });
  });

  it('USE KEPT: a count after the shutdown flush still goes in the buffer and merges on its own flush', async () => {
    await visit(p.bobGhii);
    expect(await months(p.bobGhii)).toEqual([]);
    await flushVisibility(storage);
    await flushBehaviour(storage);
    expect((await months(p.bobGhii)).length).toBe(1);
    expect(await behaviour(p.bobGhii)).not.toBeNull();
  });
});
