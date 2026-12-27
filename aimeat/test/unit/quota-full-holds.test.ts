/**
 * @file test/unit/quota-full-holds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account may hold is bounded by its quota: content that waits in the bin does not
 *   grow without end, and writes at the same moment do not each take the last room.
 * @structure the bin · checkouts opened and removed · writes at the same moment
 * @usage cd aimeat && pnpm exec vitest run test/unit/quota-full-holds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (change-prover, second run).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { deleteMemoryRecord, restoreMemoryRecord } from '../../src/services/memory-bin/bin.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { sessionCeilingRefusal, sessionRecordKey } from '../../src/commerce/session-record.js';
import { removeSession } from '../../src/commerce/session-service.js';
import { putRecord } from '../../src/commerce/platform-fee.js';
import type { CheckoutSessionRecord } from '../../src/commerce/types.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('quota-full-holds');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-local-001-dev';
const KB = 1024, MB = 1024 * KB;
const config = { ...loadConfig().config, nodeId: NODE, memoryQuotaMb: 1, storageQuotaMb: 1, memoryMaxValueSizeKb: 1024 } as AimeatConfig;

describe.each(names)('on %s', (backend) => {
  let storage: Storage;
  let bob = '', BOB = '';
  beforeEach(async () => {
    storage = storageOf(backend);
    bob = `bob${randomUUID().slice(0, 8)}`;
    BOB = `${bob}@${NODE}`;
    const at = new Date().toISOString();
    await storage.createOwner({ name: bob, displayName: bob, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: bob, nodeId: NODE, ghii: BOB, displayName: bob, verificationLevel: 0, ownerName: bob, createdAt: at, updatedAt: at } as never);
  });
  const write = async (key: string, bytes: number): Promise<string> => {
    const r = await writeMemoryRecord({ storage, config }, { principal: BOB, targetGaii: BOB, scopes: [], roles: ['owner'] },
      { key, value: 'x'.repeat(bytes - 2), visibility: 'private', pipeline: 'test' } as never);
    return r.ok ? 'ok' : r.code;
  };
  const who = (key: string) => ({ caller: BOB, ownerName: bob, roles: ['owner'], scopes: [], key }) as never;
  /** Every byte the database keeps for the account, the bin included. */
  const kept = async (): Promise<number> => storage.sumMemoryBytes(BOB);

  it('writing and deleting in turn does not keep many times the quota, each of it ready to be put back', async () => {
    for (let i = 0; i < 8; i++) {
      await write(`note.${i}`, 900 * KB);
      await deleteMemoryRecord({ storage, config } as never, who(`note.${i}`));
    }
    const back = await restoreMemoryRecord({ storage, config } as never, who('note.0'));
    expect(back.ok || (back as { code?: string }).code === 'NOT_RESTORABLE').toBe(true);
    expect(Math.round(await kept() / MB), 'megabytes kept under a quota of 1 MB').toBeLessThanOrEqual(2);
  });

  it('a full account opens at most two memory values of checkouts in a day, also when it removes them', async () => {
    expect(await write('fill', MB - 10)).toBe('ok');
    let opened = 0;
    for (let i = 0; i < 8; i++) {
      const now = new Date().toISOString();
      const s = { id: `cs_${randomUUID()}`, status: 'open', buyerOwner: bob, buyerGhii: BOB, items: [{ input: 'x'.repeat(900 * KB) }], total: 0, createdAt: now, updatedAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } as unknown as CheckoutSessionRecord;
      if (await sessionCeilingRefusal(storage, config, s)) continue;
      await putRecord(storage, BOB, sessionRecordKey(s.id), s, 25);
      opened++;
      expect(await removeSession(storage, BOB, s.id)).toBe(true);
    }
    expect(opened).toBeLessThanOrEqual(2);
  });

  it('memory writes at the same moment take the last room once', async () => {
    const out = await Promise.all(Array.from({ length: 8 }, (_, i) => write(`at-once.${i}`, 600 * KB)));
    expect(out.filter(o => o === 'ok')).toHaveLength(1);
  });

  it('files stored at the same moment take the last room once', async () => {
    const out = await Promise.all(Array.from({ length: 8 }, (_, i) => writeStorageFile({ storage, config }, BOB, { key: `f${i}.png`, data: Buffer.alloc(600 * KB, 1), mimeType: 'image/png', visibility: 'private' })));
    expect(out.filter(o => o.ok)).toHaveLength(1);
  });
});
