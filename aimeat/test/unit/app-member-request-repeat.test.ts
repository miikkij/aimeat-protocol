/**
 * @file test/unit/app-member-request-repeat.test.ts
 * @description requestMembership against real SQLite: asking again while the ask is open updates its
 *   note and does not ring the owner again (security review portion 25, F-9a2c4a0879). Use kept: the
 *   first ask rings the owner, and another person's ask rings them too.
 * @usage pnpm exec vitest run test/unit/app-member-request-repeat.test.ts
 * @version-history
 *   2026-12-17 — Initial. Red on the old code: five asks put five notifications in the owner's bell.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { requestMembership } from '../../src/services/app/roster-ops.js';
import { getRequest } from '../../src/services/app-members/members.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });
const N = 'node-test';
const ALICE = `alice@${N}`;
const FILE = 'club.html';
const config = { nodeId: N, baseUrl: 'http://localhost:40319' } as unknown as AimeatConfig;
const as = (name: string) => ({ sub: `${name}@${N}`, owner: name, roles: ['owner'], scopes: [] as string[] });

async function setup() {
  const storage = new SqliteStorage(':memory:'); stores.push(storage);
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob', 'carol']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  }
  await storage.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: FILE, versionNumber: 1, manifest: { name: 'Club', description: 'A club.' } as never,
    mimeType: 'text/html', size: 4, data: Buffer.from('club'), createdAt: at,
  });
  return storage;
}

const bell = async (storage: SqliteStorage) => (await storage.listMemoryKeysByPrefix('notif.')).filter(r => r.ownerGaii === ALICE).length;

describe('a repeated membership request (F-9a2c4a0879)', () => {
  it('rings the owner once while the ask is open, and keeps the newest note', async () => {
    const storage = await setup();
    const first = await requestMembership(storage, config, as('bob'), { owner: 'alice', filename: FILE }, 'let me in');
    expect(first.ok).toBe(true);
    expect(await bell(storage)).toBe(1);
    const answers = [];
    for (let n = 0; n < 4; n++) answers.push(await requestMembership(storage, config, as('bob'), { owner: 'alice', filename: FILE }, `please ${n}`));
    expect(await bell(storage)).toBe(1);
    for (const again of answers) expect(again.ok && again.data.alreadyAsked).toBe(true);
    expect((await getRequest(storage, `alice/${FILE}`, 'bob'))?.note).toBe('please 3');
    // Use kept: another person's ask rings the owner.
    await requestMembership(storage, config, as('carol'), { owner: 'alice', filename: FILE }, 'me too');
    expect(await bell(storage)).toBe(2);
  });
});
