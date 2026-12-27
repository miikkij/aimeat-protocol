/**
 * @file test/unit/attachment-copy-after-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A message's file is copied to its recipient only while the message is still theirs
 *   (services/message-attachments/duplication.ts), on both storage providers. Reading the file takes time, and
 *   the account can be erased, its name registered again, or the message deleted meanwhile.
 * @usage cd aimeat && pnpm exec vitest run test/unit/attachment-copy-after-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65, F-a777d8176c).
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, now, type Held, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { duplicateMessageAttachments } from '../../src/services/message-attachments/duplication.js';
import { wrapStorageWithFileStores } from '../../src/storage/blob/file-store-wrap.js';
import type { DirectMessageRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('attachment-copy-after-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
beforeAll(() => setThisNodeId(NODE));

let held: Held | null = null;
let putBack = (): void => { /* nothing is held */ };
afterEach(() => putBack());

/** Whether the bytes go to an object store, on the storage the case uses. */
let inStore = false;
const objects = new Map<string, Buffer>();
const store = {
  kind: 's3', async put(k: string, b: Buffer) { objects.set(k, b); }, async delete(k: string) { objects.delete(k); }, async get(k: string) { return objects.get(k)!; },
};
const resolver = {
  forWrite: async () => (inStore ? { storeId: 'st1', store, prefix: 'p/', takes: null } : null),
  forRead: async () => store,
};

/** Bob's message to alice with one file, and the copy of it that is being made: its read of the file is held open. */
async function copying(s: TestStorage) {
  wrapStorageWithFileStores(s, resolver as never);
  const p = await people(s);
  const key = `photo-${randomUUID()}.png`;
  await s.createStorageFile({ key, ownerGaii: p.bobGhii, visibility: 'private', mimeType: 'image/png', size: 5, data: Buffer.from('photo'), tags: [], createdAt: now() });
  const id = randomUUID();
  const at = new Date(Date.now() + 1000).toISOString();
  const message: DirectMessageRecord = {
    id, ownerGhii: p.aliceGhii, conversationId: `conv-${id}`, senderGhii: p.bobGhii, recipientGhii: p.aliceGhii, body: 'A photo',
    attachments: [{ id: 'a1', inline: false, storageKey: key, ownerGhii: p.bobGhii, originNodeId: NODE, mode: 'reference', mime: 'image/png', size: 5, kind: 'image' }],
    status: 'delivered', direction: 'inbound', origin: 'local', originNodeId: NODE, createdAt: at, deliveredAt: at,
  } as DirectMessageRecord;
  await s.createDirectMessage(message);
  // The read is the file store wrapper's own method, so it is put back as it was, not deleted.
  const read = s.getStorageFile;
  held = holdFirst(s, 'getStorageFile', 'after', a => a[0] === p.bobGhii);
  putBack = () => { s.getStorageFile = read; };
  const copy = duplicateMessageAttachments({ config, storage: s, peers: new Map() }, p.aliceGhii, message);
  await held.began;
  const localKey = `dm/conv-${id}/${id}/a1`;
  return { p, id, localKey, copy, file: () => s.getStorageFile(p.aliceGhii, localKey) };
}

const CASES = names.flatMap(n => [[n, 'the database'], [n, 'an object store']] as const);
describe.each(CASES)('%s, the bytes in %s', (which, where) => {
  const start = async () => { inStore = where === 'an object store'; objects.clear(); const s = storageOf(which); return { s, ...await copying(s) }; };

  it('use kept: the file is copied to the recipient, once', async () => {
    const c = await start();
    held!.release();
    const out = await c.copy;
    expect(out).toMatchObject({ changed: true, attachments: [{ mode: 'duplicate', localKey: c.localKey }] });
    expect((await c.file())?.data.toString()).toBe('photo');
  });

  it('the recipient erased while the file is read: nothing is stored under the name', async () => {
    const c = await start();
    await eraseOwner(c.s, NODE, c.p.alice, config);
    held!.release();
    expect((await c.copy).changed).toBe(false);
    expect(await c.file()).toBeNull();
    // Of the two objects, bob's own file stays and the copy goes.
    if (inStore) expect(objects.size).toBe(1);
  });

  it('the name registered again meanwhile: the next holder has no file of it', async () => {
    const c = await start();
    await eraseOwner(c.s, NODE, c.p.alice, config);
    const at = now();
    // The erasure of a person with traces keeps the name for a while; the row stands in for the time after it.
    await c.s.deleteOwner(c.p.alice).catch(() => false);
    await c.s.createOwner({ name: c.p.alice, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
    await c.s.createGHII({ ghii: c.p.aliceGhii, username: c.p.alice, nodeId: NODE, ownerName: c.p.alice, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    held!.release();
    expect((await c.copy).changed).toBe(false);
    expect(await c.file()).toBeNull();
  });

  it('the recipient deleted the message meanwhile: no file is left without its message', async () => {
    const c = await start();
    expect(await c.s.deleteDirectMessage(c.id, c.p.aliceGhii)).toBe(true);
    held!.release();
    expect((await c.copy).changed).toBe(false);
    expect(await c.file()).toBeNull();
  });
});
