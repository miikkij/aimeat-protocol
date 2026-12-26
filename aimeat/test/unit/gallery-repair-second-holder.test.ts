/**
 * @file test/unit/gallery-repair-second-holder.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The repair of names that earlier erasures left in the template gallery (migration 0193 and
 *   nameErasedInGallery) changes only what names the erased account. A person who holds the released name
 *   now keeps their own listing and their own approval.
 * @usage cd aimeat && pnpm exec vitest run test/unit/gallery-repair-second-holder.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 60).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { templatesRouter } from '../../src/routes/templates.js';
import { importParsedPackage } from '../../src/services/packages/compose/package-import.js';
import { nameErasedInGallery } from '../../src/storage/providers/sqlite/repos/gallery-names.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('gallery-repair-second-holder');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
const migration = (file: string): string =>
  readFileSync(new URL(`../../src/storage/providers/postgres-kysely/migrations/${file}`, import.meta.url), 'utf8');

type Lite = { db: Parameters<typeof nameErasedInGallery>[0] };
type Pg = { pool: { query(q: string): Promise<unknown> } };

/** The two repairs in the order a node runs them: the package author (0138), then the gallery (0190). */
async function upgrade(s: Storage, which: string): Promise<void> {
  if (which === 'sqlite') {
    const { db } = s as unknown as Lite;
    db.exec("UPDATE packages SET author = authorGhii WHERE authorGhii LIKE 'erased:%' AND author NOT LIKE 'erased:%'");
    nameErasedInGallery(db);
    return;
  }
  const { pool } = s as unknown as Pg;
  await pool.query(migration('0138_package_author_after_erasure.sql'));
  await pool.query(migration('0193_gallery_erased_names.sql'));
}

async function call(s: Storage, name: string, roles: string[], method: string, path: string, body?: unknown): Promise<{ status: number; body: { data?: { listing?: { id: string } }; error?: { code?: string } } }> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { sub: name, owner: name, roles, scopes: [] }; next(); });
  app.use(templatesRouter(config, s));
  const server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() as never };
  } finally { await new Promise(r => server.close(r)); }
}

/** A package of the earlier holder of `alice`, as an erasure before 2026-11-27 left it. */
const leftPackage = (s: Storage, name: string, alice: string, pseudonym: string, author: string) => s.createPackage({
  id: randomUUID(), packageGroupId: `${name}::${alice}`, name, author, authorGhii: pseudonym, version: 'v2026-10-01-1200', changelog: '',
  description: '', category: 'other', tags: [], visibility: 'public', status: 'published', components: [], manifest: '',
  createdAt: '2026-10-01T12:00:00.000Z', updatedAt: '2026-10-01T12:00:00.000Z',
});

describe.each(names)('the gallery repair and the person who holds the released name now: %s', which => {
  it('keeps the listing they published of their own package', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const name = `tables${randomUUID().slice(0, 8)}`;
    const pseudonym = `erased:${'cd34'.repeat(6)}`;
    await leftPackage(s, name, p.alice, pseudonym, p.alice);
    // The account that holds the name now imports a package of that name and lists it.
    const made = await importParsedPackage({ storage: s, config }, { owner: p.alice }, {
      via: 'pull', parsed: {
        name, author: p.alice, version: 'v1', description: '', category: 'other', tags: [],
        components: [{ id: 'part0', type: 'csm', label: 'part0', content: 'a', contentHash: '', dependencies: [] }],
      },
    });
    expect(made.ok, JSON.stringify(made).slice(0, 300)).toBe(true);
    const listed = await call(s, p.alice, ['owner'], 'POST', '/v1/templates', { packageGroupId: `${name}::${p.alice}`, title: 'Mine', description: 'My tables' });
    expect(listed.status, JSON.stringify(listed.body)).toBe(201);
    const id = listed.body.data!.listing!.id;

    await upgrade(s, which);

    expect((await s.getLatestPublished(`${name}::${p.alice}`))?.author).toBe(p.alice);
    const edit = await call(s, p.alice, ['owner'], 'PATCH', `/v1/templates/${id}`, { title: 'Mine, better' });
    const after = (await s.getTemplateListing(id))!;
    await s.deleteTemplateListing(id);
    expect({ status: edit.status, packageAuthor: after.packageAuthor, publishedBy: after.publishedBy, publishedByGhii: after.publishedByGhii })
      .toEqual({ status: 200, packageAuthor: p.alice, publishedBy: p.alice, publishedByGhii: p.aliceGhii });
  });

  it('keeps the approval they gave as an operator of the earlier holder\'s listing', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await s.updateOwner(p.alice, { roles: ['owner', 'operator'] });
    const name = `charts${randomUUID().slice(0, 8)}`;
    const pseudonym = `erased:${'ef56'.repeat(6)}`;
    await leftPackage(s, name, p.alice, pseudonym, pseudonym);
    const old = '2026-10-01T12:00:00.000Z';
    const { id } = await s.createTemplateListing({
      id: randomUUID(), packageGroupId: `${name}::${p.alice}`, packageName: name, packageAuthor: p.alice, publishedBy: p.alice, publishedByGhii: p.aliceGhii,
      title: 'Charts', description: 'x', screenshots: [], category: '', tags: [], featured: false, installCount: 0, rating: 0, reviewCount: 0,
      status: 'pending_review', proposedAt: old, proposedBy: p.alice, createdAt: old, updatedAt: old,
    });
    const approved = await call(s, p.alice, ['owner', 'operator'], 'POST', `/v1/templates/${id}/approve`, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);

    await upgrade(s, which);

    const after = (await s.getTemplateListing(id))!;
    await s.deleteTemplateListing(id);
    expect(after.publishedBy).toBe(pseudonym);
    expect(after.reviewedBy).toBe(p.aliceGhii);
  });
});
