/**
 * @file test/unit/package-list-content-free.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A list of packages, or of one package's versions, carries no component content, on
 *   real storage, SQLite always and PostgreSQL when DATABASE_URL is set, and through the routes:
 *   the storage read leaves the content out before the rows reach the process; the answers keep what a
 *   list shows (each part's id, kind, name and hash, the catalogue fields, the places an install set
 *   makes); reading one package still gives its whole content.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/package-list-content-free.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 63). Red on the code before: both lists carried
 *     every component's content.
 */
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { PackageRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { packagesRouter } from '../../src/routes/packages.js';
import { packageCatalogueRouter } from '../../src/routes/packages/catalogue.js';
import { createPackagesTabService } from '../../src/services/db/packages-tab-db-service.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

const PG_URL = process.env.DATABASE_URL ?? '';
requirePostgresWhenAsked('package-list-content-free');

const config = { ...loadConfig().config, nodeId: 'node-test', baseUrl: 'http://localhost:40459', port: 40459 } as unknown as AimeatConfig;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [{ name: 'sqlite', storage: await createStorage({ provider: 'memory' }) }];
if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });

const servers: Server[] = [];
const bases = new Map<string, string>();
beforeAll(async () => {
  for (const p of provs) {
    const app = express();
    app.use(express.json());
    app.use(packageCatalogueRouter(config, p.storage));
    app.use(packagesRouter(config, p.storage));
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    servers.push(server);
    bases.set(p.name, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  }
});
afterAll(async () => {
  for (const s of servers) await new Promise(resolve => s.close(resolve));
  for (const { storage } of provs) await (storage as unknown as { close?: () => unknown }).close?.();
});

const MARK = 'the-whole-content-of-the-page';
const PAGE = `<!DOCTYPE html><title>Shifts</title>${MARK.repeat(2000)}`;
const CATALOG = { name: { en: 'Shifts' }, summary: { en: 'Plans the shifts.' }, audience: ['person'] };
const DATAMAP = { spec: 'aimeat.datamap/2', stores: [{ key: 'shifts.*' }] };
const BUNDLE = JSON.stringify({
  spec: 'aimeat.install-bundle/1', name: 'Starter', packages: [{ group_id: 'lattice::alice' }],
  organisms: [{ key: 'team', name: 'Team', workspaces: [{ key: 'plans', name: 'Plans', manifest: { objectTypes: [{ name: 'Shift', namespace: 'shift' }] } }] }], agents: [],
});

function version(author: string, name: string, v: string, extra: Partial<PackageRecord> = {}): PackageRecord {
  const at = '2026-12-05T10:00:00.000Z';
  return {
    id: randomUUID(), packageGroupId: `${name}::${author}`, name, author, authorGhii: `${author}@node-test`, version: v,
    changelog: `what ${v} changed`, description: `${name} ${v}`, category: 'utility', tags: ['shifts', 'planning'],
    visibility: 'public', status: 'published', manifest: JSON.stringify({ catalog: CATALOG }),
    components: [
      { id: 'shifts.html', type: 'app', label: 'Shifts', content: PAGE, contentHash: 'h1', dependencies: ['csm-shifts'], meta: { app: { name: 'Shifts', icon: '▦', datamap: DATAMAP } } },
      { id: 'csm-shifts', type: 'csm', label: 'Plan "A" ä', content: JSON.stringify({ text: MARK }), contentHash: 'h2', dependencies: [] },
    ],
    createdAt: at, updatedAt: at, ...extra,
  };
}
const bundlePart = { id: 'bundle', type: 'memory' as const, label: 'Set', content: BUNDLE, contentHash: 'h3', dependencies: [] };
const author = (name: string) => `${name}${randomUUID().slice(0, 8)}`;

for (const prov of provs) {
  describe(`package lists carry no component content (${prov.name})`, () => {
    const get = async (path: string) => {
      const res = await fetch(`${bases.get(prov.name)}${path}`);
      const text = await res.text();
      return { status: res.status, text, data: (JSON.parse(text) as { data: Record<string, unknown> }).data };
    };

    it('the storage read leaves the content out and keeps every other field as the full read gives it', async () => {
      const alice = author('alice');
      const stored = version(alice, 'shifts', 'v2026-12-05-1000', {
        upstream: { node: 'node-b', url: 'https://b.example', groupId: 'shifts::bob', version: 'v1', publishedAt: '2026-12-01T00:00:00.000Z', publicKey: 'k', verifiedAt: null } as never,
      });
      await prov.storage.createPackage(stored);
      await prov.storage.createPackage(version(alice, 'shifts', 'v2026-12-04-1000', { components: [] }));
      const contentFree = (p: PackageRecord): PackageRecord => ({ ...p, components: p.components.map(c => ({ ...c, content: '' })) });
      for (const filter of [{ author: alice, limit: 10 }, { author: alice, latestPerGroup: true, limit: 10 }, { author: alice, limit: 1, offset: 1 }]) {
        const full = await prov.storage.listPackages(filter);
        const short = await prov.storage.listPackages({ ...filter, withoutContent: true });
        expect(full.packages.length).toBeGreaterThan(0);
        expect(short.total).toBe(full.total);
        const byVersion = (a: PackageRecord, b: PackageRecord) => a.version.localeCompare(b.version);
        expect(short.packages.sort(byVersion)).toEqual(full.packages.map(contentFree).sort(byVersion));
      }
      const full = await prov.storage.listVersions(stored.packageGroupId, 10, 0);
      const short = await prov.storage.listVersions(stored.packageGroupId, 10, 0, { withoutContent: true });
      expect(short).toEqual({ versions: full.versions.map(contentFree), total: 2 });
      expect(full.versions[0]!.components[0]!.content).toBe(PAGE);
      expect((await prov.storage.listPackages({ author: `${alice}x`, withoutContent: true })).packages).toEqual([]);
    });

    it('an install bundle stays readable from the content-free read, and an oversized text is left out or cut', async () => {
      const alice = author('alice');
      await prov.storage.createPackage(version(alice, 'starter', 'v1', { components: [bundlePart, { ...bundlePart, id: 'note', content: JSON.stringify({ entries: [] }) }] }));
      const large = 'x'.repeat(600_000);
      await prov.storage.createPackage(version(alice, 'large', 'v1', {
        description: large, changelog: large, manifest: large,
        components: [
          { ...bundlePart, content: JSON.stringify({ spec: 'aimeat.install-bundle/1', note: large }) },
          { id: 'big.html', type: 'app', label: 'Big', content: PAGE, contentHash: 'h', dependencies: [], meta: { app: { name: 'Big', datamap: { large } } } },
        ],
      }));
      const { packages } = await prov.storage.listPackages({ author: alice, limit: 10, withoutContent: true });
      const byName = new Map(packages.map(p => [p.name, p]));
      expect(byName.get('starter')!.components.map(c => c.content)).toEqual([BUNDLE, '']);
      const row = byName.get('large')!;
      expect(JSON.stringify(row).length).toBeLessThan(30_000);
      expect(row.manifest).toBe('');
      expect(row.description.startsWith('xxx')).toBe(true);
      expect(JSON.parse(row.components[0]!.content)).toMatchObject({ spec: 'aimeat.install-bundle/1' });
      expect(row.components[1]).toMatchObject({ id: 'big.html', type: 'app', meta: { app: { name: 'Big' } } });
    });

    it('GET /v1/packages and the versions list show the parts without content, and one package keeps all of it', async () => {
      const alice = author('alice');
      const stored = version(alice, 'shifts', 'v2026-12-05-1000');
      await prov.storage.createPackage(stored);
      await prov.storage.createPackage(version(alice, 'starter', 'v2026-12-05-1000', { components: [bundlePart] }));
      const group = encodeURIComponent(stored.packageGroupId);
      const list = await get(`/v1/packages?author=${alice}&limit=200`);
      const versions = await get(`/v1/packages/${group}/versions`);
      for (const answer of [list, versions]) {
        expect(answer.status).toBe(200);
        expect(answer.text).not.toContain(MARK);
        expect(answer.text).not.toContain('"content"');
      }
      const rows = list.data.packages as Array<PackageRecord & { places?: Array<{ name: string }> }>;
      const row = rows.find(p => p.name === 'shifts')!;
      expect(row).toMatchObject({ packageGroupId: stored.packageGroupId, version: stored.version, description: stored.description, changelog: stored.changelog, manifest: stored.manifest, tags: stored.tags });
      expect(row.components).toEqual([
        { id: 'shifts.html', type: 'app', label: 'Shifts', contentHash: 'h1', dependencies: ['csm-shifts'], meta: { app: { name: 'Shifts', icon: '▦', datamap: DATAMAP } } },
        { id: 'csm-shifts', type: 'csm', label: 'Plan "A" ä', contentHash: 'h2', dependencies: [] },
      ]);
      expect(rows.find(p => p.name === 'starter')!.places).toMatchObject([{ name: 'Team' }]);
      expect((versions.data.versions as PackageRecord[])[0]).toMatchObject({ version: stored.version, status: 'published' });
      const one = await get(`/v1/packages/${group}`);
      expect((one.data as unknown as PackageRecord).components[0]!.content).toBe(PAGE);
    });

    it('the Packages page and the public catalogue show the same as before, without the content', async () => {
      const alice = author('alice');
      await prov.storage.createPackage(version(alice, 'shifts', 'v1'));
      await prov.storage.createPackage(version(alice, 'starter', 'v1', { components: [bundlePart] }));
      const tab = JSON.stringify(await createPackagesTabService(prov.storage).overview(alice));
      expect(tab).toContain('"shifts.html"');
      expect(tab).not.toContain(MARK);
      const catalogue = await get('/v1/packages/catalogue');
      expect(catalogue.text).not.toContain(MARK);
      const entries = catalogue.data.packages as Array<{ group_id: string; parts: Array<{ app?: unknown }>; includes?: string[]; catalog: unknown }>;
      expect(entries.find(e => e.group_id === `shifts::${alice}`)).toMatchObject({ catalog: { name: CATALOG.name }, parts: [{ app: { name: 'Shifts', icon: '▦', datamap: DATAMAP } }, {}] });
      expect(entries.find(e => e.group_id === `starter::${alice}`)).toMatchObject({ includes: ['lattice::alice'] });
    });
  });
}
