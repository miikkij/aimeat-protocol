/**
 * @file test/unit/file-store-direct-upload-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A direct upload that has a row keeps its bytes. A small file the store does not take
 *   moves to the database when it completes; when that move fails, the file stays in the store and
 *   reads back. When the row was written and an error follows, its object stays. An upload with no row
 *   leaves no object.
 *
 *   Real SQLite with the node's file stores installed, the real upload router on express, real upload
 *   tokens and an S3 service in this process that checks every signature (test/helpers/fake-s3.ts).
 *   The database's own answers are what fails, once, at the step each test names.
 * @structure upload · cases
 * @usage cd aimeat && pnpm exec vitest run test/unit/file-store-direct-upload-kept.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-71637fb4d0).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPair } from 'jose';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { initUploadTokenKeys } from '../../src/services/upload/token.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { mintStorageUploadUrl } from '../../src/services/stored-files/write.js';
import { installFileStores } from '../../src/services/file-store/file-store-resolver.js';
import { startFakeS3, type FakeS3 } from '../helpers/fake-s3.js';

const NODE_ID = 'direct-upload-kept-node';
const ALICE = `alice@${NODE_ID}`;
const BUCKET = 'node-files';

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let s3: FakeS3;
let base = '';
/** What fails the next time it is asked; each is taken back by the call that fails. */
const fails = { move: false, afterCreate: false, create: false };

const listen = (s: http.Server): Promise<number> => new Promise(r => { s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)); });

beforeAll(async () => {
  setThisNodeId(null);
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise<void>(r => { probe.close(() => r()); });
  s3 = await startFakeS3({ port, buckets: [BUCKET], accessKeyId: 'id', secretAccessKey: 'secret' });
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test',
    fileStore: 's3', fileStoreS3Endpoint: s3.url, fileStoreS3Bucket: BUCKET, fileStoreS3Region: 'us-east-1',
    fileStoreS3AccessKeyId: 'id', fileStoreS3SecretAccessKey: 'secret',
    // The store takes a file of about 1 kB and more; a smaller one belongs in the database.
    fileStoreMinMb: 1 / 1024, fileStoreKinds: [],
  } as AimeatConfig;
  const create = storage.createStorageFile.bind(storage);
  storage.createStorageFile = async f => {
    if (fails.create) { fails.create = false; throw new Error('the database refused the row'); }
    const written = await create(f);
    if (fails.afterCreate) { fails.afterCreate = false; throw new Error('the connection ended after the row was written'); }
    return written;
  };
  const move = storage.moveStorageFileBytes.bind(storage);
  storage.moveStorageFileBytes = async (...a) => {
    if (fails.move) { fails.move = false; throw new Error('the database was busy'); }
    return move(...a);
  };
  installFileStores(storage, config);
  const kp = await generateKeyPair('EdDSA', { extractable: true });
  initUploadTokenKeys(kp.privateKey as CryptoKey, kp.publicKey as CryptoKey);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 60_000).toISOString() } as never);
  const app = express();
  app.use(uploadRouter(config, storage));
  server = http.createServer(app);
  base = `http://127.0.0.1:${await listen(server)}`;
});

beforeEach(() => { fails.move = fails.afterCreate = fails.create = false; });

afterAll(async () => {
  await new Promise<void>(r => { server.close(() => r()); });
  await s3.close();
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

/** The whole direct upload: the address, the PUT to the store, the complete. */
async function upload(key: string, bytes: Buffer): Promise<{ status: number; body: { error?: { code: string } } & Record<string, unknown> }> {
  const minted = await mintStorageUploadUrl({ storage, config }, ALICE, { key, mimeType: 'application/octet-stream', visibility: 'private', direct: true });
  if (!minted.ok || !minted.completeUrl || !minted.uploadHeaders) throw new Error('no direct upload address');
  const put = await fetch(minted.uploadUrl, { method: 'PUT', headers: minted.uploadHeaders, body: new Uint8Array(bytes) });
  expect(put.status).toBe(200);
  const res = await fetch(minted.completeUrl.replace(config.baseUrl, base), { method: 'POST' });
  return { status: res.status, body: await res.json() as { error?: { code: string } } & Record<string, unknown> };
}
const readBack = async (key: string): Promise<string | undefined> => (await storage.getStorageFile(ALICE, key))?.data.toString();
const inStore = async (key: string): Promise<boolean> => !!(await storage.getStorageFileMeta(ALICE, key))?.blobRef;

describe('a direct upload that has a row keeps its bytes', () => {
  it('a small upload replaces an earlier file and its move to the database fails: the new file is stored and reads back', async () => {
    const earlier = 'e'.repeat(3000);
    expect((await upload('report.bin', Buffer.from(earlier))).status).toBe(200);
    expect(await readBack('report.bin')).toBe(earlier);

    fails.move = true;
    const res = await upload('report.bin', Buffer.from('the new report'));
    expect(fails.move, 'the move was tried').toBe(false);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await readBack('report.bin')).toBe('the new report');
    // Where it is: in the store, until the daily tidy moves it.
    expect(await inStore('report.bin')).toBe(true);
    expect(s3.objects(BUCKET)).toHaveLength(1);
    await storage.deleteStorageFile(ALICE, 'report.bin');
  });

  it('an error after the row was written leaves the object the row names', async () => {
    fails.afterCreate = true;
    const res = await upload('kept.bin', Buffer.from('k'.repeat(2000)));
    expect({ status: res.status, error: res.body.error?.code }).toEqual({ status: 500, error: 'PROCESSING_FAILED' });
    expect(await readBack('kept.bin')).toBe('k'.repeat(2000));
    await storage.deleteStorageFile(ALICE, 'kept.bin');
  });

  // The uses that must stay.
  it('an upload whose row was not written leaves no object behind', async () => {
    fails.create = true;
    const res = await upload('none.bin', Buffer.from('n'.repeat(2000)));
    expect({ status: res.status, error: res.body.error?.code }).toEqual({ status: 500, error: 'PROCESSING_FAILED' });
    expect(await storage.getStorageFileMeta(ALICE, 'none.bin')).toBeNull();
    expect(s3.objects(BUCKET)).toEqual([]);
  });

  it('a small upload moves to the database and leaves no object, and a larger one stays in the store', async () => {
    expect((await upload('small.bin', Buffer.from('small'))).status).toBe(200);
    expect([await inStore('small.bin'), await readBack('small.bin')]).toEqual([false, 'small']);
    expect(s3.objects(BUCKET)).toEqual([]);
    expect((await upload('large.bin', Buffer.from('l'.repeat(5000)))).status).toBe(200);
    expect([await inStore('large.bin'), await readBack('large.bin')]).toEqual([true, 'l'.repeat(5000)]);
  });
});
