/**
 * @file test/unit/app-legacy-records-move.test.ts
 * @description A roster record still keyed by the legacy (pre-v2) app segment, against real SQLite. A
 *   transfer moves it with the app, so the former owner's next app of the same name does not take the
 *   member over on its first read; a whole-app delete removes it, so the next app of the name does not
 *   either (services/app/internal/platform-records.ts; security review portion 25, u007 open item, remark 8).
 * @usage pnpm exec vitest run test/unit/app-legacy-records-move.test.ts
 * @version-history
 *   2026-12-17 — Initial. Red on the old code: after the transfer carol was a member of alice's new
 *     app and not of bob's, and after the delete carol was a member of the next app of that name.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { moveApp } from '../../src/services/app/transfer/service.js';
import { deleteOwnedApp } from '../../src/services/app/lifecycle.js';
import { getMemberRow, NS_MEMBER, type AppMemberRecord } from '../../src/services/app-members/members.js';
import { legacyAppSegment } from '../../src/services/app-record/record-keys.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });
const N = 'node-test';
const ALICE = `alice@${N}`;
const FILE = 'club.html';
const config = { nodeId: N, baseUrl: 'http://localhost:40319', aiProvenance: false, appLegalRecords: 'keep', appTransferOfferDays: 14 } as unknown as AimeatConfig;

async function app(storage: SqliteStorage) {
  await storage.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: FILE, versionNumber: 1, manifest: { name: 'Club', description: 'A club.' } as never,
    mimeType: 'text/html', size: 4, data: Buffer.from('club'), createdAt: new Date().toISOString(),
  });
}

/** carol's membership of alice/club.html as a record written before the v2 key segment. */
async function legacyMember(storage: SqliteStorage) {
  const now = new Date().toISOString();
  const value: AppMemberRecord = {
    appId: `alice/${FILE}`, owner: 'carol', role: 'member', level: null, since: now, updatedAt: now, note: '', approvedBy: ALICE,
    offerings: [], expiresAt: null, renewal: null,
  } as AppMemberRecord;
  await storage.setMemory({
    key: `appmember.${legacyAppSegment(`alice/${FILE}`)}.carol`, ownerGaii: NS_MEMBER, value, visibility: 'private',
    tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
}

describe('a legacy roster record follows the app', () => {
  it('a transfer moves it to the new owner\'s app; the former owner\'s next app of the name does not take it', async () => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    await app(storage);
    await legacyMember(storage);
    const id = (await storage.getAppIdentityByApp(ALICE, FILE))!;
    const out = await moveApp({ storage, config }, id, { ownerGhii: `bob@${N}`, ownerName: 'bob' }, { domains: 'remove', opening: 'end', formerOwner: 'none' }, ALICE);
    expect(out.failed).toEqual([]);
    expect((await getMemberRow(storage, `bob/${FILE}`, 'carol'))?.owner).toBe('carol');
    await app(storage);
    expect(await getMemberRow(storage, `alice/${FILE}`, 'carol')).toBeNull();
  });

  it('a whole-app delete removes it; the next app of the name does not take it', async () => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    await app(storage);
    await legacyMember(storage);
    const out = await deleteOwnedApp(storage, { ownerName: 'alice', ownerGhii: ALICE, callerGaii: ALICE, filename: FILE, config });
    expect(out).not.toHaveProperty('refusal');
    await app(storage);
    expect(await getMemberRow(storage, `alice/${FILE}`, 'carol')).toBeNull();
  });

  it('use kept: an app that keeps its name still reads its legacy member, migrated on the first read', async () => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    await app(storage);
    await legacyMember(storage);
    expect((await getMemberRow(storage, `alice/${FILE}`, 'carol'))?.owner).toBe('carol');
  });
});
