/**
 * @file test/unit/company-credential-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's mail or e-invoice credential saved while the owner's account is being erased
 *   (security review portion 64, F-8bee8cd3ad): the save answers that the account is gone and stores
 *   nothing. With no erasure the save stores the credential as before. On SQLite and, when DATABASE_URL
 *   is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-credential-beside-erasure.test.ts
 * @version-history
 *   2026-12-26 — The erasure ends before the save goes on. A wait of 0.6 s was too short for it on a busy
 *     PostgreSQL, and the save was then stored first and deleted by the erasure.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { setCompanySmtp } from '../../src/services/company/company-smtp.js';
import { setCompanyEinvoiceAccount } from '../../src/services/company/company-einvoice-account.js';

requirePostgresWhenAsked('company-credential-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, encryptionKey: 'ab'.repeat(32) } as AimeatConfig;

interface Credential {
  /** The read between the ownership check and the store. */
  reads: 'getCompanySmtp' | 'getCompanyEinvoiceAccount';
  save: (s: TestStorage, owner: string, id: string) => Promise<unknown>;
}
const CREDENTIALS: Record<string, Credential> = {
  'mail server password': {
    reads: 'getCompanySmtp',
    save: (s, owner, id) => setCompanySmtp(config, s, owner, id, { host: '93.184.215.14', username: 'mail', password: 'secret', fromAddress: 'post@example.org' }),
  },
  'e-invoice key': {
    reads: 'getCompanyEinvoiceAccount',
    save: (s, owner, id) => setCompanyEinvoiceAccount(config, s, owner, id, { accountId: 'acc-1', key: 'secret' }),
  },
};

describe.each(names)('a company credential on %s', (name) => {
  const company = async (s: TestStorage, ownerGhii: string) => (await createCompany(s, ownerGhii, { name: `Works ${randomUUID().slice(0, 8)}` } as never)).id;

  it.each(Object.entries(CREDENTIALS))('%s: saved with no erasure, it is there', async (_what, c) => {
    const s = storageOf(name);
    const p = await people(s);
    const id = await company(s, p.aliceGhii);
    await c.save(s, p.aliceGhii, id);
    expect(await s[c.reads](id)).toBeTruthy();
  });

  it.each(Object.entries(CREDENTIALS))('%s: saved while the account is erased, it is refused and nothing stays', async (_what, c) => {
    const s = storageOf(name);
    const p = await people(s);
    const id = await company(s, p.aliceGhii);
    const held = holdFirst(s, c.reads, 'after');
    const save = c.save(s, p.aliceGhii, id).then(() => 'stored', (e: { answerCode?: string }) => e.answerCode);
    await held.began;
    // The save is stopped at a read, where it holds no account, so the whole erasure runs before it goes on.
    await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    held.release();
    const answer = await save;
    held.restore();
    expect((await s[c.reads](id)) ?? null).toBeNull();
    expect(answer).toBe('ACCOUNT_GONE');
  });
});
