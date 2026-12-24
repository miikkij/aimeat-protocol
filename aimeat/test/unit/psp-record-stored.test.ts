/**
 * @file test/unit/psp-record-stored.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seller's payment settings (commerce/psp-record.ts) are changed as stored: two rails
 *   saved at the same moment both stay, and a record sealed at start does not undo a newer one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/psp-record-stored.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (F-3ff974ab6d).
 */
import { describe, it, expect, vi } from 'vitest';
import { checkoutShop, ALICE } from '../helpers/checkout-fixture.js';
import { readPsp, setInvoiceAcceptImmediate } from '../../src/commerce/psp-record.js';
import { sealStoredPspRecords, openPspSecret } from '../../src/commerce/psp-secrets.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

describe('the seller\'s payment settings', () => {
  it('an address saved while the invoice choice is being saved stays', async () => {
    const { storage, config } = await checkoutShop();
    const real = storage.getMemory.bind(storage);
    let between = true;
    vi.spyOn(storage, 'getMemory').mockImplementation(async (owner, key) => {
      const rec = await real(owner, key);
      if (between && key === 'commerce.psp') {
        between = false;
        // Another request writes the payout address after this read.
        await storage.setMemory({ ...rec!, value: { ...(rec!.value as object), payTo: '0xabc' }, version: rec!.version + 1 } as MemoryRecord);
      }
      return rec;
    });
    await setInvoiceAcceptImmediate(storage, config, ALICE, true);
    expect(await readPsp(storage, ALICE)).toMatchObject({ secretKey: 'sk_test_stand_in', payTo: '0xabc', invoiceImmediate: true });
  });

  it('the start\'s pass encrypts a plain key, and leaves a record changed since it read it', async () => {
    const { storage, config } = await checkoutShop();
    const sealing = { ...config, encryptionKey: 'a'.repeat(64) };
    const list = storage.listAllMemory.bind(storage);
    vi.spyOn(storage, 'listAllMemory').mockImplementationOnce(async (o) => {
      const page = await list(o);
      const rec = (await storage.getMemory(ALICE, 'commerce.psp'))!;
      await storage.setMemory({ ...rec, value: { ...(rec.value as object), payTo: '0xabc' }, version: rec.version + 1 } as MemoryRecord);
      return page;
    });
    await sealStoredPspRecords(storage, sealing);
    expect((await readPsp(storage, ALICE)).payTo).toBe('0xabc');
    await sealStoredPspRecords(storage, sealing);
    const psp = await readPsp(storage, ALICE);
    expect(psp).toMatchObject({ payTo: '0xabc', secretKey: { hint: '…d_in' } });
    expect(openPspSecret(sealing, psp.secretKey)).toBe('sk_test_stand_in');
  });
});
