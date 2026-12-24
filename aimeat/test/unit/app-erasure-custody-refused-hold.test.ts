/**
 * @file test/unit/app-erasure-custody-refused-hold.test.ts
 * @description handAppsOnBeforeErasure against real SQLite: an app the person left to the operator,
 *   whose custody is refused because the custody account already has an app of that name, stays with
 *   the person and is deleted with the account. Its audit log, a record a law asks to keep, is held
 *   first, and the log names the app (security review portion 25, u007 note). An app planned for
 *   deletion is held as before (use kept).
 * @usage pnpm exec vitest run test/unit/app-erasure-custody-refused-hold.test.ts
 * @version-history
 *   2026-12-24 — An app of an operator who erases the own account goes to another active operator (security
 *     review, item 45.2). Red on the old code: the erased account was chosen, and the app was deleted.
 *   2026-12-17 — Initial. Red on the old code: no hold record for the refused app's audit log.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { handAppsOnBeforeErasure } from '../../src/services/app/transfer/erasure-apps.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });
const N = 'node-test';
const ALICE = `alice@${N}`;
const config = { nodeId: N, baseUrl: 'http://localhost:40319', appLegalRecords: 'keep', appTransferOfferDays: 14 } as unknown as AimeatConfig;

async function app(storage: SqliteStorage, ownerGaii: string, ownerName: string, filename: string) {
  await storage.createApp({
    ownerGaii, ownerName, filename, versionNumber: 1, manifest: { name: filename, description: 'An app.' } as never,
    mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: new Date().toISOString(),
  });
  const now = new Date().toISOString();
  await storage.setMemory({
    key: `audit.apps.${filename}`, ownerGaii, value: { entries: [{ at: now, action: 'app.published', by: ownerGaii }] }, visibility: 'private',
    tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
}

async function holds(storage: SqliteStorage): Promise<string[]> {
  const rows = await storage.listMemoryKeysByPrefix('legalhold.');
  const apps: string[] = [];
  for (const r of rows) apps.push(String(((await storage.getMemory(r.ownerGaii, r.key))?.value as { app?: string })?.app));
  return apps;
}

describe('an app whose custody is refused at the erasure', () => {
  it('has its legal records held before the erasure deletes it, and the log names it', async () => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'opal', displayName: 'opal', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: at } as never);
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await app(storage, ALICE, 'alice', 'shop.html');
    await app(storage, ALICE, 'alice', 'gone.html');
    // The custody account already has an app named shop.html, so alice's cannot go there.
    await app(storage, `opal@${N}`, 'opal', 'shop.html');
    const log = await handAppsOnBeforeErasure({ storage, config }, {
      name: 'alice', ghii: ALICE, pseudonym: 'erased-1', by: ALICE, choices: { 'shop.html': 'operator', 'gone.html': 'delete' },
    });
    expect(log).toContain('app_custody_refused:shop.html');
    expect(log).toContain('app_deleted_no_holder:shop.html');
    const held = await holds(storage);
    expect(held).toContain('erased-1/shop.html');
    // Use kept: the app planned for deletion is held as before.
    expect(held).toContain('erased-1/gone.html');
  });
});

describe('an operator who erases the own account and leaves an app to the operator', () => {
  it.each([['', 'opal'], ['alice', 'opal'], ['ada', 'opal'], ['opal', 'opal']])('gives it to another active operator (the setting names "%s")', async (named, holder) => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    const operator = (name: string, createdAt: string, disabledAt: string | null = null) => storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner', 'operator'], createdAt, disabledAt } as never);
    await operator('ada', '2026-01-01T00:00:00.000Z');
    await operator('alice', '2026-02-01T00:00:00.000Z', new Date().toISOString());
    await storage.updateOwner('alice', { disabledAt: new Date().toISOString() } as never);
    await operator('opal', '2026-03-01T00:00:00.000Z');
    await app(storage, `ada@${N}`, 'ada', 'shop.html');
    const log = await handAppsOnBeforeErasure({ storage, config: { ...config, appCustodyAccount: named } as AimeatConfig }, {
      name: 'ada', ghii: `ada@${N}`, pseudonym: 'erased-2', by: `ada@${N}`, choices: { 'shop.html': 'operator' },
    });
    expect(log).toContain('apps_to_custody:1');
    expect((await storage.getAppIdentityByApp(`${holder}@${N}`, 'shop.html'))?.custody).toBe('operator');
  });
});
