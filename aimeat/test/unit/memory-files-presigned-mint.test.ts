/**
 * @file test/unit/memory-files-presigned-mint.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/memory/files with `mode: 'presigned'` mints its URL through the shared mint
 *   (services/stored-files/write.ts mintStorageUploadUrl), as POST /v1/storage and
 *   aimeat_storage_upload do. The route wrote its own token before, and that copy had drifted: it
 *   asked no anonymous key fence, so the shared anonymous agent got a URL the PUT then refused; it put
 *   a comma-separated `tags` string in the token as it came, and the PUT dropped it, while the inline
 *   write of the same route split it; and it answered a literal 3600 where the shared mint answers
 *   STORAGE_UPLOAD_URL_TTL_SECONDS (review in portions, unit M2, item M2-11).
 *
 *   Real SQLite storage, the real memory files routes and upload router on express, real upload tokens.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-files-presigned-mint.test.ts
 * @version-history
 *   2026-12-13 — Initial (review in portions, unit M2, item M2-11): the anonymous fence and the comma
 *     tags were red before the presigned branch called the shared mint.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPair } from 'jose';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId, resolveIdentity } from '../../src/utils/gaii.js';
import { initUploadTokenKeys } from '../../src/services/upload/token.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { registerFilesRoutes } from '../../src/routes/memory/files.js';
import type { MemoryRouteCtx } from '../../src/routes/memory/shared.js';
import { STORAGE_UPLOAD_URL_TTL_SECONDS } from '../../src/services/stored-files/write.js';

const NODE_ID = 'memory-files-mint-node';
const OWNER = 'alice';
const OWNER_GHII = `${OWNER}@${NODE_ID}`;
const ANON = `shared#anonymous@${NODE_ID}`;

type Who = 'owner' | 'anonymous';
const AUTH: Record<Who, Record<string, unknown>> = {
  owner: { sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] },
  anonymous: { sub: ANON, owner: 'anonymous', roles: ['agent'], scopes: ['storage:write'] },
};

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

async function post(who: Who, body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/v1/memory/files`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-who': who }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** PUT a small text file to the upload URL a mint answered. */
async function put(uploadUrl: string, body: string): Promise<{ status: number; body: any }> {
  const token = uploadUrl.slice(uploadUrl.lastIndexOf('/') + 1);
  const res = await fetch(`${base}/v1/upload/${token}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body });
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' } as AimeatConfig;
  const kp = await generateKeyPair('EdDSA', { extractable: true });
  initUploadTokenKeys(kp.privateKey as CryptoKey, kp.publicKey as CryptoKey);
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 60_000).toISOString() } as never);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers['x-test-who'] as Who | undefined;
    if (who) (req as unknown as { auth: unknown }).auth = { ...AUTH[who] };
    next();
  });
  const router = express.Router();
  const ctx = {
    config, storage, memoryDb: {} as never,
    resolve: (req: Express.Request) => resolveIdentity(req.auth!, NODE_ID),
    workspaceAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
  } as unknown as MemoryRouteCtx;
  registerFilesRoutes(router, ctx);
  app.use(router);
  app.use(uploadRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

describe('POST /v1/memory/files presigned mints through the shared mint', () => {
  it('FAILURE: the anonymous agent gets no URL for a key outside anonymous/', async () => {
    const res = await post('anonymous', { key: 'notes/outside.txt', mode: 'presigned', mime_type: 'text/plain' });
    // Before the fix the route minted the URL, and only the PUT refused the key.
    expect({ status: res.status, code: res.body.error?.code }).toEqual({ status: 403, code: 'FORBIDDEN' });
  });

  it('USE KEPT: the anonymous agent gets a URL for a key under anonymous/', async () => {
    const res = await post('anonymous', { key: 'anonymous/inside.txt', mode: 'presigned', mime_type: 'text/plain' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.upload_url).toMatch(/\/v1\/upload\/u_/);
  });

  it('FAILURE: comma-separated tags on a presigned upload land on the file, as on the inline write', async () => {
    const minted = await post('owner', { key: 'notes/comma.txt', mode: 'presigned', mime_type: 'text/plain', tags: 'alpha, beta' });
    expect(minted.status, JSON.stringify(minted.body)).toBe(200);
    const landed = await put(minted.body.data.upload_url, 'comma tags');
    expect(landed.status, JSON.stringify(landed.body)).toBe(200);
    // Before the fix the token carried the string as it came and the PUT kept only an array.
    expect((await storage.getStorageFileMeta(OWNER_GHII, 'notes/comma.txt'))?.tags).toEqual(['alpha', 'beta']);
  });

  it('USE KEPT: array tags on a presigned upload, and comma tags on the inline write, land on the file', async () => {
    const minted = await post('owner', { key: 'notes/array.txt', mode: 'presigned', mime_type: 'text/plain', tags: ['gamma', 'delta'] });
    expect(minted.status, JSON.stringify(minted.body)).toBe(200);
    expect((await put(minted.body.data.upload_url, 'array tags')).status).toBe(200);
    expect((await storage.getStorageFileMeta(OWNER_GHII, 'notes/array.txt'))?.tags).toEqual(['gamma', 'delta']);

    const inline = await post('owner', { key: 'notes/inline.txt', content: Buffer.from('inline').toString('base64'), mime_type: 'text/plain', tags: 'one, two' });
    expect(inline.status, JSON.stringify(inline.body)).toBe(201);
    expect(inline.body.data.tags).toEqual(['one', 'two']);
  });

  it('USE KEPT: the presigned answer keeps its shape, with the shared mint\'s lifetime', async () => {
    const res = await post('owner', { key: 'notes/shape.txt', mode: 'presigned', mime_type: 'text/plain' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      upload_method: 'PUT', content_type: 'text/plain',
      max_size_bytes: config.storageMaxFileSizeMb * 1024 * 1024, expires_in_seconds: STORAGE_UPLOAD_URL_TTL_SECONDS,
    });
    expect(res.body.data.upload_url).toMatch(/^https:\/\/node\.test\/v1\/upload\/u_/);
  });
});
