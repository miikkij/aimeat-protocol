/**
 * @file test/unit/erased-template-listing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A gallery listing, a review and a discussion of an erased account stay for the others,
 *   without the person's name, and the next holder of the released name does not become their publisher
 *   (security review portion 60, F-3169997f0c). The routes compare the listing's `publishedBy` with the
 *   caller's account name (routes/templates.ts, PATCH and DELETE). On SQLite and, when DATABASE_URL is
 *   set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erased-template-listing.test.ts
 * @version-history
 *   2026-12-26 — The two edits are read as the text that waits for an operator: a listing in the gallery
 *     keeps its approved text until then (security review portion 63, decision U4-5).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type People } from './erasure-test-kit.js';
import { templatesRouter } from '../../src/routes/templates.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import type { AimeatConfig } from '../../src/config.js';
import { nameErasedInGallery } from '../../src/storage/providers/sqlite/repos/gallery-names.js';
import type { Storage, TemplateListingRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('erased-template-listing');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;

function listing(owner: string, ownerGhii: string, over: Partial<TemplateListingRecord> = {}): TemplateListingRecord {
  const at = now();
  return {
    id: randomUUID(), packageGroupId: `${owner}/tables-${randomUUID().slice(0, 8)}`, packageName: 'tables', packageAuthor: owner,
    publishedBy: owner, publishedByGhii: ownerGhii, title: 'Tables', description: 'Tables for a team', screenshots: [], category: 'tools',
    tags: [], featured: false, installCount: 0, rating: 0, reviewCount: 0, status: 'listed', createdAt: at, updatedAt: at,
    proposedAt: at, proposedBy: owner, ...over,
  };
}

/** Alice's listing with a review and a discussion of bob's and her own; bob's listing, which alice reviewed as operator. */
async function seed(s: Storage, p: People) {
  const hers = await s.createTemplateListing(listing(p.alice, p.aliceGhii));
  const his = await s.createTemplateListing(listing(p.bob, p.bobGhii, { reviewedBy: p.aliceGhii, reviewedAt: now() }));
  for (const l of [hers, his]) for (const [name, ghii] of [[p.alice, p.aliceGhii], [p.bob, p.bobGhii]]) {
    await s.addReview({ id: randomUUID(), listingId: l.id, authorGhii: ghii, authorName: name, rating: 4, comment: `by ${name.slice(0, 3)}`, createdAt: now() });
    await s.addDiscussion({ id: randomUUID(), listingId: l.id, authorGhii: ghii, authorName: name, message: 'How do I start?', createdAt: now() });
  }
  return { hers: hers.id, his: his.id };
}

/** One request to the templates routes as the signed-in owner `name`. */
async function call(s: Storage, name: string, method: string, path: string, body?: unknown): Promise<{ status: number; code?: string }> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { sub: name, owner: name, roles: ['owner'], scopes: [] }; next(); });
  app.use(templatesRouter(config, s));
  const server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, code: ((await res.json()) as { error?: { code?: string } }).error?.code };
  } finally { await new Promise(r => server.close(r)); }
}

describe.each(names)('the gallery after its publisher\'s account is erased: %s', which => {
  it('no listing, review or discussion keeps the erased person\'s name, and the others\' names stay', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const { hers, his } = await seed(s, p);
    await eraseOwner(s, NODE, p.alice, config);

    const mine = (await s.getTemplateListing(hers))!;
    const other = (await s.getTemplateListing(his))!;
    const people_ = async (id: string) => [
      ...(await s.getReviewsByListing(id)).reviews, ...(await s.getDiscussionsByListing(id)).discussions,
    ].flatMap(r => [r.authorName, r.authorGhii]);
    const found = {
      packageAuthor: mine.packageAuthor, publishedBy: mine.publishedBy, publishedByGhii: mine.publishedByGhii, proposedBy: mine.proposedBy,
      reviewedBy: other.reviewedBy, onHers: await people_(hers), onHis: await people_(his),
    };
    const named = Object.entries(found).filter(([, v]) => [v].flat().some(x => x === p.alice || x === p.aliceGhii)).map(([k]) => k);
    expect(named).toEqual([]);
    // The listing itself stays, and everything of bob's is as he left it.
    expect(mine).toMatchObject({ title: 'Tables', status: 'listed', reviewCount: 2 });
    expect(other).toMatchObject({ packageAuthor: p.bob, publishedBy: p.bob, publishedByGhii: p.bobGhii, proposedBy: p.bob });
    for (const id of [hers, his]) expect((await people_(id)).filter(x => x === p.bob || x === p.bobGhii)).toHaveLength(4);
    await s.deleteTemplateListing(hers);
    await s.deleteTemplateListing(his);
  });

  it('the next holder of the name neither edits nor deletes the erased person\'s listing', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const { hers, his } = await seed(s, p);
    await eraseOwner(s, NODE, p.alice, config);
    const at = now();
    await s.createOwner({ name: p.alice, displayName: 'Another', publicKey: 'pk2', roles: ['owner'], createdAt: at });

    const edit = await call(s, p.alice, 'PATCH', `/v1/templates/${hers}`, { title: 'Taken over' });
    expect((await s.getTemplateListing(hers))?.title).toBe('Tables');
    expect(edit).toEqual({ status: 403, code: 'FORBIDDEN' });
    expect(await call(s, p.alice, 'DELETE', `/v1/templates/${hers}`)).toEqual({ status: 403, code: 'FORBIDDEN' });
    expect((await s.getTemplateListing(hers))?.id).toBe(hers);
    await s.deleteTemplateListing(hers);
    await s.deleteTemplateListing(his);
  });

  it('an account erased before this version: its names go at the next start, and nobody else\'s', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const { hers, his } = await seed(s, p);
    const pseudonym = `erased:${'ab12'.repeat(6)}`;
    const groupId = (await s.getTemplateListing(hers))!.packageGroupId;
    // What the erasure of the time left: the package and the identities have the pseudonym, the names do not.
    const both = async (pg: string, lite: string, args: unknown[]): Promise<void> => {
      if (which === 'sqlite') (s as unknown as { db: { prepare(q: string): { run(...a: unknown[]): void } } }).db.prepare(lite).run(...args);
      else await (s as unknown as { pool: { query(q: string, a: unknown[]): Promise<unknown> } }).pool.query(pg, args);
    };
    await s.createPackage({
      id: randomUUID(), packageGroupId: groupId, name: 'tables', author: pseudonym, authorGhii: pseudonym, version: 'v2026-12-01-1200', changelog: '', description: '',
      category: 'other', tags: [], visibility: 'public', status: 'published', components: [], manifest: '', createdAt: now(), updatedAt: now(),
    });
    for (const [pg, lite] of [['TemplateReview', 'template_reviews'], ['TemplateDiscussion', 'template_discussions']]) {
      await both(`UPDATE "${pg}" SET "authorGhii" = $1 WHERE "authorGhii" = $2`, `UPDATE ${lite} SET authorGhii = ? WHERE authorGhii = ?`, [pseudonym, p.aliceGhii]);
    }
    const bobsBefore = await s.getTemplateListing(his);
    for (let again = 0; again < 2; again++) {
      if (which === 'sqlite') nameErasedInGallery((s as unknown as { db: Parameters<typeof nameErasedInGallery>[0] }).db);
      else await (s as unknown as { pool: { query(q: string): Promise<unknown> } }).pool.query(readFileSync(new URL('../../src/storage/providers/postgres-kysely/migrations/0193_gallery_erased_names.sql', import.meta.url), 'utf8'));
      expect(await s.getTemplateListing(hers)).toMatchObject({ packageAuthor: pseudonym, publishedBy: pseudonym, publishedByGhii: pseudonym, proposedBy: pseudonym, title: 'Tables' });
      expect(await s.getTemplateListing(his)).toEqual(bobsBefore);
      for (const id of [hers, his]) {
        const said = [...(await s.getReviewsByListing(id)).reviews, ...(await s.getDiscussionsByListing(id)).discussions];
        expect(said.map(r => r.authorName).sort()).toEqual([p.bob, p.bob, pseudonym, pseudonym].sort());
      }
    }
    await s.deleteTemplateListing(hers);
    await s.deleteTemplateListing(his);
  });

  it('a publisher edits and deletes their own listing, also after somebody else\'s account is erased', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const { hers, his } = await seed(s, p);
    expect((await call(s, p.alice, 'PATCH', `/v1/templates/${hers}`, { title: 'Better tables' })).status).toBe(200);
    // The listing is in the gallery, so the publisher's new text waits for an operator (decision U4-5).
    expect((await s.getTemplateListing(hers))?.proposedEdit?.changes).toEqual({ title: 'Better tables' });
    await eraseOwner(s, NODE, p.alice, config);
    expect((await call(s, p.bob, 'PATCH', `/v1/templates/${his}`, { title: 'My tables' })).status).toBe(200);
    expect((await s.getTemplateListing(his))?.proposedEdit?.changes).toEqual({ title: 'My tables' });
    expect((await call(s, p.bob, 'DELETE', `/v1/templates/${his}`)).status).toBe(200);
    expect(await s.getTemplateListing(his)).toBeNull();
    await s.deleteTemplateListing(hers);
  });
});
