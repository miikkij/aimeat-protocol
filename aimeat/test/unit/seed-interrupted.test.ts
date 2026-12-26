/**
 * @file test/unit/seed-interrupted.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node that stopped between the write of a seeded record and the write of its stamp goes
 *   on taking the updates of later builds, and a record that a person changed is still left alone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/seed-interrupted.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 */
import { describe, expect, it } from 'vitest';
import { seedStamped } from '../../src/services/seed/stamped-seed.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';

function node() {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  let live: string | null = null;
  const boot = (shipped: string) => seedStamped(storage, {
    store: 'profile-schema', name: 'profile.bio', shipped,
    read: async () => (live === null ? null : { content: live }),
    write: async content => { live = content; },
  });
  /** A start of the node that ends after the record is written and before its stamp is. */
  const bootThatStops = async (shipped: string) => {
    const real = storage.setMemory.bind(storage);
    storage.setMemory = () => Promise.reject(new Error('the process ended here'));
    await expect(boot(shipped)).rejects.toThrow('the process ended here');
    storage.setMemory = real;
  };
  return { boot, bootThatStops, edit: (text: string) => { live = text; }, live: () => live };
}

describe('a start that stopped between a seeded record and its stamp', () => {
  it('does not end the updates of that record', async () => {
    const n = node();
    expect(await n.boot('first')).toBe('create');
    await n.bootThatStops('second');
    expect(n.live()).toBe('second');
    expect(await n.boot('second')).toBe('adopt');
    expect(await n.boot('second')).toBe('current');
    expect(await n.boot('third')).toBe('update');
    expect(n.live()).toBe('third');
  });

  it('still leaves a record that a person changed as it is', async () => {
    const n = node();
    await n.boot('first');
    n.edit('our own words');
    expect(await n.boot('second')).toBe('keep-edited');
    expect(await n.boot('third')).toBe('keep-edited');
    expect(n.live()).toBe('our own words');
  });
});
