/**
 * @file test/unit/storage-conformance-app-audience.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppListOptions.audience on both providers: a public listing shows an app opened to
 *   signed-in people only to a signed-in reader and an app opened to one organism only to a reader
 *   that organism admits, always shows the reader's own apps, counts what it shows in `total`, and a
 *   listing without `audience` (every internal scan) is unchanged (decision 2026-12-17,
 *   decision-the-app-listing-follows-the-app-s-audience). Each case runs on every configured provider
 *   and, where both run, requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-app-audience.test.ts
 * @version-history
 *   2026-12-17 — A search lists an app whose manifest has no description (CI run 50065983769).
 *   2026-12-16 — Initial (security review portion 23).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AppListAudience } from '../../src/storage/types/apps.js';

const SQLITE_PATH = `./test/.conformance-app-audience-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

async function onEach<T>(fn: (s: Storage, p: string) => Promise<T>): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  for (const { name, storage } of provs) out[name] = await fn(storage, `${RUN}${name.slice(0, 2)}`);
  return out;
}

function same<T>(results: Record<string, T>): T {
  const values = Object.values(results);
  for (const v of values.slice(1)) expect(v).toEqual(values[0]);
  return values[0]!;
}

describe('AppListOptions.audience on both providers', () => {
  it('lists an app with an audience to the readers it admits and the owner, and counts what it lists', async () => {
    const r = await onEach(async (s, p) => {
      const tag = `aud${p}`;
      const alice = { ownerGaii: `alice${p}@n`, ownerName: `alice${p}` };
      const now = new Date().toISOString();
      const app = async (filename: string, access: string | null) => {
        const body = Buffer.from(`<html><body>${filename}</body></html>`);
        await s.createApp({
          ...alice, filename: `${tag}-${filename}`, versionNumber: 1, access: access ?? undefined,
          manifest: { name: `${tag} ${filename}`, description: 'an audience probe', version: '1.0.0', author: alice.ownerName, category: 'tool', tags: [] } as never,
          mimeType: 'text/html', size: body.length, data: body, createdAt: now,
        });
      };
      await app('open.html', null);
      await app('signed.html', 'signed-in');
      await app('team.html', `organism:org-a${p}`);
      await app('other.html', `organism:org-b${p}`);
      const list = async (audience?: AppListAudience) => {
        const { apps, total } = await s.listApps({ q: tag, limit: 50, ...(audience ? { audience } : {}) });
        return { names: apps.map(a => a.filename.slice(tag.length + 1)).sort(), total };
      };
      return {
        none: await list(),
        anonymous: await list({ signedIn: false, organismIds: [] }),
        signedIn: await list({ signedIn: true, organismIds: [] }),
        member: await list({ signedIn: true, organismIds: [`org-a${p}`] }),
        owner: await list({ signedIn: false, organismIds: [], ownerGhii: alice.ownerGaii }),
        withContent: (await s.listAppsWithContent({ q: tag, limit: 50, audience: { signedIn: true, organismIds: [] } })).total,
      };
    });
    expect(same(r)).toEqual({
      none: { names: ['open.html', 'other.html', 'signed.html', 'team.html'], total: 4 },
      anonymous: { names: ['open.html'], total: 1 },
      signedIn: { names: ['open.html', 'signed.html'], total: 2 },
      member: { names: ['open.html', 'signed.html', 'team.html'], total: 3 },
      owner: { names: ['open.html', 'other.html', 'signed.html', 'team.html'], total: 4 },
      withContent: 2,
    });
  });

  it('a search lists an app whose manifest has no description, and an older app beside it does not stop the search', async () => {
    // On a shared database (CI's guard tier) another file's app without a description made the
    // PostgreSQL search throw for every caller (CI run 50065983769).
    const r = await onEach(async (s, p) => {
      const tag = `nodesc${p}`;
      const body = Buffer.from('<html><body>x</body></html>');
      const make = (filename: string, manifest: Record<string, unknown>) => s.createApp({
        ownerGaii: `bob${p}@n`, ownerName: `bob${p}`, filename, versionNumber: 1,
        manifest: { version: '1.0.0', author: `bob${p}`, category: 'tool', tags: [], ...manifest } as never,
        mimeType: 'text/html', size: body.length, data: body, createdAt: new Date().toISOString(),
      });
      // Neither its file name nor its name matches the search, so the search reads its description.
      await make(`other${p}-bare.html`, { name: `other${p} bare` });
      await make(`${tag}-found.html`, { name: `${tag} found`, description: 'the one searched for' });
      const { apps, total } = await s.listApps({ q: tag, limit: 50 });
      return { names: apps.map(a => a.filename.slice(tag.length + 1)), total };
    });
    expect(same(r)).toEqual({ names: ['found.html'], total: 1 });
  });
});
