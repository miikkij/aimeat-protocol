/**
 * @file test/unit/app-domains-storage.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppDomainRepository behaves the same on both storage providers: a name inserted once
 *   (a second insert of the same name refused, for any app), the lookups by name, app and owner, the
 *   whole list in pages, the version-conditional update (the second writer loses), and the three
 *   deletes: one name, one app (answering the rows it removed), and the owner's erasure.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure). Every name carries a run tag, and the owner delete at the
 *   end removes what the run wrote.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-domains-storage.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AppDomainRow } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.app-domains-storage-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';
const RUN = randomUUID().slice(0, 8);
const NODE = 'ad-node';
const ALICE = `alice-${RUN}@${NODE}`;
const BOB = `bob-${RUN}@${NODE}`;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  else console.warn('[app-domains-storage] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    for (const who of [ALICE, BOB]) await storage.deleteAppDomainsByOwner(who).catch(() => 0);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

let seq = 0;
function row(owner: string, appId: string, over: Partial<AppDomainRow> = {}): AppDomainRow {
  const n = ++seq;
  const domain = `d${n}-${RUN}.example.com`;
  return {
    domain, ownerGhii: owner, appId, state: 'waiting_dns', record: { spec: 'aimeat.app-domain/v1', domain, n },
    createdAt: `2026-12-0${(n % 9) + 1}T00:00:00.000Z`, updatedAt: '2026-12-01T00:00:00.000Z', version: 1, ...over,
  };
}

describe.each([['sqlite'], ['postgres-kysely']])('AppDomainRepository on %s', (name) => {
  const s = () => provs.find(p => p.name === name)?.storage;
  const app1 = `alice-${RUN}/cal-${name}.html`;
  const app2 = `alice-${RUN}/shop-${name}.html`;

  it('inserts a name once, whatever app asks', async () => {
    const st = s(); if (!st) return;
    const r = row(ALICE, app1);
    expect(await st.insertAppDomain(r)).toBe(true);
    expect(await st.insertAppDomain({ ...row(BOB, `bob-${RUN}/x.html`), domain: r.domain })).toBe(false);
    const got = await st.getAppDomain(r.domain);
    expect(got?.ownerGhii).toBe(ALICE);
    expect(got?.record).toEqual(r.record);
    expect(await st.getAppDomain(`none-${RUN}.example.com`)).toBeNull();
  });

  it('lists by app, by owner and in pages', async () => {
    const st = s(); if (!st) return;
    await st.insertAppDomain(row(ALICE, app1));
    await st.insertAppDomain(row(ALICE, app2));
    await st.insertAppDomain(row(BOB, `bob-${RUN}/b-${name}.html`));
    expect((await st.listAppDomainsOfApp(app1)).map(r => r.appId)).toEqual([app1, app1]);
    expect((await st.listAppDomainsOfOwner(ALICE)).length).toBe(3);
    const all = await st.listAppDomains({ limit: 5000 });
    const mine = all.filter(r => r.domain.endsWith(`-${RUN}.example.com`) && (r.ownerGhii === ALICE || r.ownerGhii === BOB));
    expect(mine.length).toBeGreaterThanOrEqual(4);
    const sorted = [...all].map(r => r.domain).sort();
    expect(all.map(r => r.domain)).toEqual(sorted);
    expect((await st.listAppDomains({ limit: 1 })).length).toBe(1);
  });

  it('updates on the version read, and the second writer loses', async () => {
    const st = s(); if (!st) return;
    const r = row(ALICE, app1);
    await st.insertAppDomain(r);
    const cur = (await st.getAppDomain(r.domain))!;
    expect(await st.updateAppDomain({ ...cur, state: 'live', record: { ...cur.record, live: true } }, cur.version)).toBe(true);
    expect(await st.updateAppDomain({ ...cur, state: 'failing' }, cur.version)).toBe(false);
    const after = (await st.getAppDomain(r.domain))!;
    expect(after.state).toBe('live');
    expect(after.version).toBe(cur.version + 1);
    expect(after.record.live).toBe(true);
  });

  it('deletes one name, one app (answering the rows) and one owner', async () => {
    const st = s(); if (!st) return;
    const one = row(ALICE, app2);
    await st.insertAppDomain(one);
    expect(await st.deleteAppDomain(one.domain)).toBe(true);
    expect(await st.deleteAppDomain(one.domain)).toBe(false);
    const gone = await st.deleteAppDomainsByApp(app1);
    expect(gone.length).toBeGreaterThanOrEqual(1);
    expect(gone.every(r => r.appId === app1)).toBe(true);
    expect(await st.listAppDomainsOfApp(app1)).toEqual([]);
    const n = await st.deleteAppDomainsByOwner(BOB);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(await st.listAppDomainsOfOwner(BOB)).toEqual([]);
  });
});
