/**
 * @file test/unit/storage-conformance-package-instances.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An installed package's set install and the copies of the packages it names
 *   (PackageInstanceRecord.setInstall and dependencyInstances, migration 0145), on both providers:
 *   written at create, read back, changed by an update, and absent on a record made without them.
 *   Each case runs on every configured provider and, where both run, requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-package-instances.test.ts
 * @version-history
 *   2026-12-05 — Initial (package-dependencies.ts v1.1.0).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, PackageInstanceRecord } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-package-instances-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  console.info(`[conformance-package-instances] providers checked: ${provs.map(p => p.name).join(', ')}`);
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

const AT = '2026-12-05T10:00:00.000Z';
const record = (p: string, extra: Partial<PackageInstanceRecord>): PackageInstanceRecord => ({
  id: randomUUID(), packageGroupId: `app::${p}`, packageVersion: 'v1', packageRecordId: randomUUID(),
  owner: `alice${p}`, ownerGhii: `alice${p}@node`, label: 'Company A', installedComponents: [], status: 'installed',
  mode: 'editable', autoUpdate: false, installedAt: AT, updatedAt: AT, ...extra,
});

describe('A package install\'s set install and the copies it uses, on both providers', () => {
  it('writes them at create, reads them back, changes them by an update, and leaves them out when absent', async () => {
    const r = await onEach(async (s, p) => {
      const made = await s.createInstance(record(p, { setInstall: `install-sets.alice${p}.kit`, dependencyInstances: { 'core::bob': 'inst-1' } }));
      const read = await s.getInstance(made.id);
      await s.updateInstance(made.id, { dependencyInstances: { 'core::bob': 'inst-2', 'other::bob': 'inst-3' } });
      const changed = await s.getInstance(made.id);
      const plain = await s.createInstance(record(p, { label: 'Alone' }));
      const plainRead = await s.getInstance(plain.id);
      const listed = (await s.listInstances({ owner: `alice${p}`, limit: 10, offset: 0 })).instances.find(i => i.id === made.id);
      return {
        read: [read?.setInstall?.split(p).join(''), read?.dependencyInstances],
        changed: [changed?.setInstall?.split(p).join(''), changed?.dependencyInstances],
        plain: ['setInstall' in (plainRead ?? {}), 'dependencyInstances' in (plainRead ?? {})],
        listed: listed?.dependencyInstances,
      };
    });
    const v = same(r);
    expect(v.read).toEqual(['install-sets.alice.kit', { 'core::bob': 'inst-1' }]);
    expect(v.changed).toEqual(['install-sets.alice.kit', { 'core::bob': 'inst-2', 'other::bob': 'inst-3' }]);
    expect(v.plain).toEqual([false, false]);
    expect(v.listed).toEqual({ 'core::bob': 'inst-2', 'other::bob': 'inst-3' });
  });

  it('keeps the id the install chose, which its skills were tagged with before the record was written', async () => {
    const r = await onEach(async (s, p) => {
      const chosen = randomUUID();
      const made = await s.createInstance(record(p, { id: chosen }));
      return { made: made.id === chosen, read: (await s.getInstance(chosen))?.id === chosen };
    });
    expect(same(r)).toEqual({ made: true, read: true });
  });
});
