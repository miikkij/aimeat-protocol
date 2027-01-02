/**
 * @file test/unit/presigned-store-chooser-rights.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A presigned storage upload asks the store its writer named again when the bytes land,
 *   with the rights the writer had at the mint. The mint (services/stored-files/write.ts
 *   mintStorageUploadUrl) asks the store choice with the caller's real status; PUT /v1/upload/:token
 *   asked it again as an operator would, so a node store the operator closed to people after the mint
 *   still took a person's file for the token's hour. The chunked upload had the same gap and was fixed
 *   in b871e1dee; this is the presigned twin (review in portions, unit M2, item M2-10).
 *
 *   Real SQLite storage with the node's file stores installed, the real upload router on express, and
 *   real upload tokens. The store is a named node store whose rule keeps a small text file in the
 *   database, so no object store is contacted and the store choice is still asked.
 * @usage cd aimeat && pnpm exec vitest run test/unit/presigned-store-chooser-rights.test.ts
 * @version-history
 *   2026-12-13 — Initial (review in portions, unit M2, item M2-10): red before the token carried
 *     `store_by_operator`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { generateKeyPair } from 'jose';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { initUploadTokenKeys, generateUploadToken } from '../../src/services/upload/token.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { mintStorageUploadUrl } from '../../src/services/stored-files/write.js';
import { installFileStores } from '../../src/services/file-store/file-store-resolver.js';
import { updateNodeStores, sealNodeCredential } from '../../src/services/file-store/node-file-stores.js';

const NODE_ID = 'presigned-store-rights-node';
const PERSON = 'alice';
const OPERATOR = 'carol';
const PERSON_GHII = `${PERSON}@${NODE_ID}`;
const OPERATOR_GHII = `${OPERATOR}@${NODE_ID}`;
const STORE = 'node:archive';

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

/** Open or close the named node store `archive` to people, as the operator's page does. */
async function archiveSelectable(selectable: boolean): Promise<void> {
  await updateNodeStores({ storage, config }, (cur) => ({
    ...cur,
    stores: [...cur.stores.filter((s) => s.name !== 'archive'), {
      name: 'archive',
      target: { kind: 's3', endpoint: 'https://s3.example.test', region: 'us-east-1', bucket: 'archive-files', addressing: 'path' },
      prefix: `aimeat/${NODE_ID}/stores/archive/`,
      credential: sealNodeCredential(config, { accessKeyId: 'key-id', secretAccessKey: 'key-secret' })!,
      selectable,
      addedAt: '2026-12-13T00:00:00.000Z',
      addedBy: OPERATOR_GHII,
    }],
  }));
}

/** The token at the end of a mint's upload URL. */
const tokenOf = (uploadUrl: string): string => uploadUrl.slice(uploadUrl.lastIndexOf('/') + 1);

/** PUT a small text file to the upload route with `token`. */
async function put(token: string, body: string): Promise<{ status: number; body: { error?: { code: string } } & Record<string, unknown> }> {
  const res = await fetch(`${base}/v1/upload/${token}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body });
  return { status: res.status, body: await res.json() as { error?: { code: string } } & Record<string, unknown> };
}

/** Mint a presigned URL for `owner` naming the archive store, with the writer's operator status. */
async function mint(ownerGhii: string, key: string, operator: boolean): Promise<string> {
  const minted = await mintStorageUploadUrl({ storage, config }, ownerGhii, {
    key, mimeType: 'text/plain', visibility: 'private', store: { id: STORE, operator },
  });
  if (!minted.ok) throw new Error(`mint refused: ${minted.code} ${minted.message}`);
  return tokenOf(minted.uploadUrl);
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test',
    encryptionKey: randomBytes(32).toString('hex'),
  } as AimeatConfig;
  installFileStores(storage, config);
  const kp = await generateKeyPair('EdDSA', { extractable: true });
  initUploadTokenKeys(kp.privateKey as CryptoKey, kp.publicKey as CryptoKey);
  const createdAt = new Date(Date.now() - 60_000).toISOString();
  for (const name of [PERSON, OPERATOR]) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt } as never);
  }
  const app = express();
  app.use(uploadRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

describe('a presigned upload asks the named store with the rights its writer had at the mint', () => {
  it('USE KEPT: a person\'s URL for a store open to people stores the file', async () => {
    await archiveSelectable(true);
    const token = await mint(PERSON_GHII, 'a/open.txt', false);
    const res = await put(token, 'to an open store');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await storage.getStorageFileMeta(PERSON_GHII, 'a/open.txt')).not.toBeNull();
  });

  it('FAILURE: a store the operator closes to people after a person\'s mint does not take the file', async () => {
    await archiveSelectable(true);
    const token = await mint(PERSON_GHII, 'a/closed-later.txt', false);
    await archiveSelectable(false);
    const res = await put(token, 'closed after the mint');
    // Before the fix the PUT asked the store as an operator would, so the closed store took it.
    expect({ status: res.status, error: res.body.error?.code }).toEqual({ status: 403, error: 'STORE_NOT_SELECTABLE' });
    expect(await storage.getStorageFileMeta(PERSON_GHII, 'a/closed-later.txt')).toBeNull();
  });

  it('USE KEPT: the operator\'s URL for the same store still stores the file after the store is closed to people', async () => {
    await archiveSelectable(true);
    const token = await mint(OPERATOR_GHII, 'op/closed-later.txt', true);
    await archiveSelectable(false);
    const res = await put(token, 'the operator chose it');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await storage.getStorageFileMeta(OPERATOR_GHII, 'op/closed-later.txt')).not.toBeNull();
  });

  it('USE KEPT: a URL minted before the token named its writer\'s rights keeps the answer it had', async () => {
    // A token minted before this change carries `store` and no `store_by_operator`: it lands as it
    // would have when it was handed out, for the rest of its hour.
    await archiveSelectable(true);
    const token = await generateUploadToken({
      sub: PERSON_GHII, utype: 'storage', meta: { key: 'a/older.txt', mime_type: 'text/plain', visibility: 'private', store: STORE },
      maxBytes: 1024 * 1024, contentType: 'text/plain',
    });
    await archiveSelectable(false);
    const res = await put(token, 'an older token');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});
