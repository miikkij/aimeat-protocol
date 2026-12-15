/**
 * @file test/unit/accountant-untimed-edit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An accountant entry from before grant times were kept stays with the person it was made
 *   for when the client edits the list later (services/finance/accountant-access.ts
 *   untimedEntriesBefore; u005 lead, accountant-access.ts:137). The entry was dated by the list's last
 *   write, so the client adding someone else moved that date past the registration of a later holder
 *   of the released name, who then read the client's books. What stays: an entry the node could not
 *   place reads as before until the client answers, an entry with its own grant time reads, and the
 *   holder from before the list's write reads.
 * @usage cd aimeat && pnpm exec vitest run test/unit/accountant-untimed-edit.test.ts
 * @version-history
 *   2026-12-15 — Initial (u005 lead).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { Request } from 'express';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { resolveFinanceOwner, grantAccountant } from '../../src/services/finance/accountant-access.js';
import { ACCOUNTANT_GRANT_ASK_STEP_KEY } from '../../src/services/finance/accountant-grant-ask.js';

const NODE = 'untimed-node';
const config = { nodeId: NODE, baseUrl: 'https://node.test' } as unknown as AimeatConfig;
const g = (name: string) => `${name}@${NODE}`;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const CLIENT = g('client');

const asReader = (reader: string) => ({ auth: { owner: reader }, query: { owner: 'client' } }) as unknown as Request;
const reads = (s: Storage, reader: string) => resolveFinanceOwner(config, s, asReader(reader)).then(() => true, () => false);

describe('an accountant entry without a grant time, after the client edits the list', () => {
  let storage: Storage;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    // carol held her name before the list began; bobby registered while the list was being written
    // (the node could not place him and asked the client); dave registered after the list's last
    // write and after the node asked, so the entry `dave` names an earlier holder of the name.
    for (const [name, days] of [['client', 100], ['carol', 60], ['bobby', 20], ['dave', 5], ['erin', 50]] as const) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: ago(days) } as never);
    }
    await storage.setMemory({
      key: 'finance.accountants', ownerGaii: CLIENT, value: { list: [g('carol'), g('bobby'), g('dave')] },
      visibility: 'private', tags: ['finance'], ttlHours: null, version: 3, createdAt: ago(30), updatedAt: ago(10),
    } as never);
    // The node first ran the grant question seven days ago.
    await storage.setMemory({
      key: ACCOUNTANT_GRANT_ASK_STEP_KEY, ownerGaii: `system@${NODE}`, value: { state: 'done' },
      visibility: 'private', tags: ['migration'], ttlHours: null, version: 2, createdAt: ago(7), updatedAt: ago(7),
    } as never);
  });

  it('the later holder of a released name does not read the books after the client adds someone else', async () => {
    expect(await reads(storage, 'dave')).toBe(false);
    await grantAccountant(config, storage, CLIENT, 'erin');
    expect(await reads(storage, 'dave')).toBe(false);
  });

  it('the others read as before the edit, and the new entry reads', async () => {
    await grantAccountant(config, storage, CLIENT, 'erin');
    expect([await reads(storage, 'carol'), await reads(storage, 'bobby'), await reads(storage, 'erin')]).toEqual([true, true, true]);
  });

  it('on a node that never ran the question, the list\'s last write dates the entry as before', async () => {
    await storage.deleteMemory(`system@${NODE}`, ACCOUNTANT_GRANT_ASK_STEP_KEY);
    expect([await reads(storage, 'carol'), await reads(storage, 'bobby'), await reads(storage, 'dave')]).toEqual([true, true, false]);
  });
});
