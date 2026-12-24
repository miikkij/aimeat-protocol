/**
 * @file test/unit/prover-fq8-owed-twice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two late copies of a banned server that could not be deleted at once, on SQLite and PostgreSQL: the
 *   second one stays owed also when it fails while a cycle takes the first one away (peer-end.ts settleOwed).
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fq8-owed-twice.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { endFinishedPeerings, settleAfterStore } from '../../src/services/federation/peer-end.js';

requirePostgresWhenAsked('prover-fq8-owed-twice');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('two late copies of a banned server [%s]', (provider) => {
  let storage: Storage;
  let peerId = '';
  let failing = '';
  let afterScan: (() => Promise<unknown>) | null = null;
  let deps: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> };

  beforeEach(() => {
    storage = storageOf(provider);
    peerId = `peer-${randomUUID().slice(0, 8)}`;
    failing = '';
    afterScan = null;
    const watched = new Proxy(storage, {
      get(t, p) {
        const v = Reflect.get(t, p, t) as unknown;
        if (typeof v !== 'function') return v;
        const run = v as (...a: unknown[]) => Promise<unknown>;
        if (p === 'deleteMemory') {
          return async (...args: unknown[]) => {
            if (failing && args[1] === `replica:${peerId}:${failing}`) { failing = ''; throw new Error('the connection to the database was lost'); }
            return run.apply(t, args);
          };
        }
        if (p === 'listAllMemory') {
          return async (...args: unknown[]) => {
            const out = await run.apply(t, args);
            const act = afterScan; afterScan = null;
            await act?.();
            return out;
          };
        }
        return run.bind(t);
      },
    });
    // The ban is over: the server is in no list and has no row.
    deps = { config: { ...loadConfig().config, nodeId: 'unit-fq8-owed' } as AimeatConfig, storage: watched, peers: new Map() };
  });
  const rows = async () => (await storage.listAllMemory({ prefix: `replica:${peerId}:` })).items;
  afterEach(async () => { for (const m of await rows()) await storage.deleteMemory(m.ownerGaii, m.key); });

  /** What POST /v1/federation/replicate does last for a record it was storing while the ban ran, its delete failing once. */
  const lateCopy = async (key: string) => {
    const at = new Date().toISOString();
    await storage.setMemory({ key: `replica:${peerId}:${key}`, ownerGaii: `tool#bob@${peerId}`, value: 'v', visibility: 'public', tags: [`replica:${peerId}`], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    failing = key;
    await expect(settleAfterStore(deps, peerId, 'replicas')).rejects.toThrow('could not be removed');
  };

  it.each(['before the cycle', 'while the cycle takes the first away'])('leaves neither, the second one stored %s', async (when) => {
    await lateCopy('a');
    if (when === 'before the cycle') await lateCopy('b');
    else afterScan = () => lateCopy('b');
    for (let i = 0; i < 3; i++) await endFinishedPeerings(deps);
    expect({ failing, afterScan }).toEqual({ failing: '', afterScan: null });
    expect((await rows()).map(m => `${m.visibility} ${m.key.split(':').at(-1)}`)).toEqual([]);
  }, 60_000);
});
