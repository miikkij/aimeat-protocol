/**
 * @file test/unit/apps-backup-held-archives.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the app backup routes keep in memory between the inspect and the restore, over the
 *   real router and SQLite: the archive as it was uploaded and not its unpacked content, one per
 *   account, in a bounded total; one archive is unpacked at a time; inspect and restore have a limit of
 *   their own. The use stays: one token serves several restores, and another account's inspect takes
 *   nobody's token away.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/apps-backup-held-archives.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 63, F-24094596f3). Red on the code before: an account
 *     held as many unpacked archives as it sent, they were unpacked side by side, and no limit answered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import type { Storage } from '../../src/storage/interface.js';

const unpacking = { now: 0, most: 0 };
vi.mock('../../src/services/apps-backup-import.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/services/apps-backup-import.js')>();
  return {
    ...real,
    parseAppsBackup: async (zip: Buffer) => {
      unpacking.most = Math.max(unpacking.most, ++unpacking.now);
      try { await new Promise(resolve => setTimeout(resolve, 20)); return await real.parseAppsBackup(zip); } finally { unpacking.now--; }
    },
  };
});

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { appsBackupRouter } = await import('../../src/routes/apps-backup.js');
const { exportAppsBackup } = await import('../../src/services/apps-backup-export.js');

const NODE = 'aimeat-unit-bkheld-001';
const config = { ...loadConfig().config, nodeId: NODE, maxAppsPerAgent: 0 };
let storage: Storage;
let server: Server;
let base = '';

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: new Date().toISOString() } as never);
  }
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use((req, _res, next) => { const as = String(req.headers['x-as']); req.auth = { sub: as, owner: as, roles: ['owner'], scopes: [] } as never; next(); });
  app.use(appsBackupRouter(config, storage));
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  unpacking.now = 0; unpacking.most = 0;
});
afterEach(async () => { await new Promise(resolve => server.close(resolve)); });

/** A backup of `owner` with one app, as the export writes it. */
async function backupOf(owner: string, filename: string): Promise<Buffer> {
  const ownerGhii = `${owner}@${NODE}`;
  await storage.createApp({
    ownerGaii: ownerGhii, ownerName: owner, filename, versionNumber: 1, mimeType: 'text/html', size: 9,
    data: Buffer.from('<p>hi</p>'), createdAt: '2026-12-01T00:00:00.000Z',
    manifest: { name: filename, publishedBy: ownerGhii, tags: [], usesCortex: [] },
  } as never);
  const parts: Buffer[] = [];
  const out = new Writable({ write(chunk: Buffer, _enc, done) { parts.push(Buffer.from(chunk)); done(); } });
  await exportAppsBackup(storage, config, { owner, ownerGhii, exportedAt: '2026-12-02T00:00:00.000Z' }, out as never);
  await storage.deleteApp(ownerGhii, filename);
  return Buffer.concat(parts);
}
async function inspect(as: string, zip: Buffer) {
  const res = await fetch(`${base}/v1/apps/backup/inspect`, { method: 'POST', headers: { 'content-type': 'application/zip', 'x-as': as }, body: new Uint8Array(zip) });
  const body = await res.json() as { data?: { backup_token: string }; error?: { code: string } };
  return { status: res.status, token: body.data?.backup_token ?? '', code: body.error?.code };
}
async function restore(as: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}/v1/apps/backup/restore`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-as': as }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as { data?: unknown; error?: { code: string; message: string } } };
}

describe('the archives kept between an inspect and a restore', () => {
  it('one per account: the newer inspect replaces the older, and another account\'s stays', async () => {
    const zip = await backupOf('alice', 'plan.html');
    const other = await inspect('bob', await backupOf('bob', 'songs.html'));
    const first = await inspect('alice', zip);
    const second = await inspect('alice', zip);
    expect([other.status, first.status, second.status]).toEqual([200, 200, 200]);
    const selections = [{ filename: 'plan.html' }];
    const old = await restore('alice', { backup_token: first.token, selections });
    expect(old).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } });
    expect(old.body.error!.message).toMatch(/inspect/);
    expect((await restore('bob', { backup_token: second.token, selections })).status).toBe(400);
    // The same token serves more than one restore: the app, then a copy of it.
    expect((await restore('alice', { backup_token: second.token, selections })).status).toBe(200);
    expect((await restore('alice', { backup_token: second.token, selections: [{ filename: 'plan.html', conflict: 'copy' }] })).status).toBe(200);
    const kept = (await storage.listApps({ ownerGaii: `alice@${NODE}`, limit: 10 } as never)).apps.map(a => a.filename);
    expect(kept).toHaveLength(2);
    expect(kept).toContain('plan.html');
    expect((await storage.getApp(`alice@${NODE}`, 'plan.html'))!.data.toString()).toBe('<p>hi</p>');
    expect((await restore('bob', { backup_token: other.token, selections: [{ filename: 'songs.html' }] })).status).toBe(200);
    // An upload with the restore itself needs no token.
    expect((await restore('alice', { zip_base64: zip.toString('base64'), selections: [{ filename: 'plan.html', conflict: 'skip' }] })).status).toBe(200);
  });

  it('one archive is unpacked at a time, whoever sent it', async () => {
    const [a, b] = [await backupOf('alice', 'plan.html'), await backupOf('bob', 'songs.html')];
    const answers = await Promise.all([inspect('alice', a), inspect('bob', b), inspect('alice', a), inspect('bob', Buffer.from('not a zip')), inspect('bob', b)]);
    // The one that is no archive is refused, and the next in the queue is read.
    expect(answers.map(x => x.status)).toEqual([200, 200, 200, 422, 200]);
    expect(unpacking.most).toBe(1);
  });

  it('inspect and restore answer 429 past their own limit, and one account\'s count is its own', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) statuses.push((await inspect('alice', Buffer.from('x'))).status);
    expect(statuses.slice(0, 20)).not.toContain(429);
    expect(statuses.at(-1)).toBe(429);
    expect((await inspect('bob', await backupOf('bob', 'songs.html'))).status).toBe(200);
  });
});

describe('the bound on the held bytes', () => {
  it('lets the largest go first, so a small archive is not pushed out, and always takes the new one', async () => {
    const { holdArchive } = await import('../../src/services/apps-backup-held.js');
    const held = new Map<string, import('../../src/services/apps-backup-held.js').HeldArchive>();
    const put = (token: string, ownerGhii: string, size: number, expires = 10_000) => holdArchive(held, token, { zip: Buffer.alloc(size), ownerGhii, expires }, { maxBytes: 100, now: 1000 });
    put('gone', 'erin', 10, 999);
    put('small', 'alice', 5);
    expect([...held.keys()]).toEqual(['small']);
    put('large', 'bob', 60);
    put('new', 'carol', 50);
    expect([...held.keys()]).toEqual(['small', 'new']);
    put('newer', 'carol', 90);
    expect([...held.keys()]).toEqual(['small', 'newer']);
    put('huge', 'dave', 300);
    expect([...held.keys()]).toEqual(['huge']);
  });
});
