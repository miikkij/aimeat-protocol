/**
 * @file test/unit/app-transfer-reads.test.ts
 * @description The reads of a moved app against real SQLite. A licence under the app's former name
 *   opens it only when it was bought while the app held that name; one the former owner sold later, for
 *   a new app of the freed name, does not (F-14919e36d0). An account's offer list holds its offers
 *   whatever the rest of the node offers (F-8d38de4177).
 * @usage pnpm exec vitest run test/unit/app-transfer-reads.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 25). Red on the old code: erin's licence for alice's
 *     later app opened bob's app; carol's offer was missing from her list behind 500 others.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppPurchaseRecord } from '../../src/storage/interface.js';
import { hasLicenseUnderAnyName } from '../../src/services/app/transfer/former-names.js';
import { writeOffer, listOffersTo, listOffersFrom, type AppTransferOffer } from '../../src/services/app/transfer/internal/offers.js';
import { newAppId } from '../../src/utils/app-id.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });
const N = 'node-test';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const FILE = 'paid.html';

function store() { const s = new SqliteStorage(':memory:'); stores.push(s); return s; }

async function app(storage: SqliteStorage, ownerGaii: string, ownerName: string) {
  await storage.createApp({
    ownerGaii, ownerName, filename: FILE, versionNumber: 1, manifest: { name: 'Paid', description: 'A paid app.' } as never,
    mimeType: 'text/html', size: 4, data: Buffer.from('paid'), createdAt: new Date().toISOString(),
  });
}

function purchase(buyer: string, at: string): AppPurchaseRecord {
  return {
    transactionId: `mktx_${buyer}_${at}`, buyerGaii: `${buyer}@${N}`, buyerOwner: buyer, sellerGaii: ALICE, sellerOwner: 'alice',
    appFilename: FILE, appName: 'Paid', appVersionNumber: 1, licenseType: 'lifetime', tollMorsels: 5, operatorShareMorsels: 0,
    purchasedAt: at, appContent: '', appManifest: { name: 'Paid' } as never, signature: 'sig', nodeId: N, nodePublicKey: 'key',
  };
}

describe('a licence under a former name (F-14919e36d0)', () => {
  it('opens the moved app only when bought before the move; a later app of the freed name sells no access to it', async () => {
    const storage = store();
    await app(storage, ALICE, 'alice');
    const id = (await storage.getAppIdentityByApp(ALICE, FILE))!.appId;
    await storage.createAppPurchase(purchase('carol', '2026-12-01T10:00:00.000Z'));
    // alice gives the app to bob on 2026-12-05.
    await storage.moveAppOwnership({ ownerGhii: ALICE, filename: FILE }, { ownerGhii: BOB, ownerName: 'bob' });
    await storage.addAppFormerName({ appId: id, ownerGhii: ALICE, ownerName: 'alice', filename: FILE, movedAt: '2026-12-05T10:00:00.000Z' });
    // alice publishes a new app under the freed name and erin buys a lifetime licence for it.
    await app(storage, ALICE, 'alice');
    await storage.createAppPurchase(purchase('erin', '2026-12-06T10:00:00.000Z'));

    // Use kept: carol bought the app before it moved, and it still opens for her under bob.
    expect(await hasLicenseUnderAnyName(storage, `carol@${N}`, BOB, FILE)).toBe(true);
    // erin bought alice's later app: bob's app does not open for that.
    expect(await hasLicenseUnderAnyName(storage, `erin@${N}`, BOB, FILE)).toBe(false);
    // erin's licence still opens the app she bought.
    expect(await hasLicenseUnderAnyName(storage, `erin@${N}`, ALICE, FILE)).toBe(true);
  });
});

function offer(from: string, to: string, at: number): AppTransferOffer {
  const appId = newAppId();
  return {
    appId, filename: `a${at}.html`, from: { ownerGhii: `${from}@${N}`, ownerName: from }, to: { ownerGhii: `${to}@${N}`, ownerName: to },
    choices: { domains: 'remove', opening: 'end', formerOwner: 'none' }, offeredBy: `${from}@${N}`,
    offeredAt: new Date(at).toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
}

describe('an account\'s offer list (F-8d38de4177)', () => {
  it('holds the account\'s offer behind 500 offers of other accounts, both ways', async () => {
    const storage = store();
    for (let n = 0; n < 501; n++) await writeOffer(storage, offer('dave', 'bob', n));
    const mine = offer('alice', 'carol', 1000);
    await writeOffer(storage, mine);
    expect((await listOffersTo(storage, `carol@${N}`)).map(o => o.appId)).toEqual([mine.appId]);
    expect((await listOffersFrom(storage, ALICE)).map(o => o.appId)).toEqual([mine.appId]);
    // Use kept: bob still reads the offers made to him, up to the cap of one list.
    expect((await listOffersTo(storage, BOB)).length).toBe(500);
  });

  it('an expired offer is no offer and is removed', async () => {
    const storage = store();
    const old = { ...offer('alice', 'carol', 1), expiresAt: new Date(Date.now() - 1000).toISOString() };
    await writeOffer(storage, old);
    expect(await listOffersTo(storage, `carol@${N}`)).toEqual([]);
    expect(await storage.getMemory('app-transfer', `apptransfer.${old.appId}`)).toBeNull();
  });
});
