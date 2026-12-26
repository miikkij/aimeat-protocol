/**
 * @file test/unit/gallery-listing-edit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The edit of a gallery listing over the real router, on SQLite and, when DATABASE_URL is set,
 *   on PostgreSQL. The text an operator approved stays in the gallery until an operator approves the new
 *   one; the publisher and an operator read both. An operator's own edit shows at once, and a listing
 *   nobody approved is edited in place. The word packages:publish is enough to edit and to delete.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/gallery-listing-edit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, decisions U4-5 and U4-15). Red on the code
 *     before: a publisher's edit replaced the approved text at once, and packages:publish alone answered
 *     403 to PATCH and DELETE.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, type People } from './erasure-test-kit.js';
import type { Storage, TemplateListingRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { templatesRouter } from '../../src/routes/templates.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

requirePostgresWhenAsked('gallery-listing-edit');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'erasure-buffers';
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;

describe.each(names)('the edit of a gallery listing: %s', which => {
  let storage: Storage;
  let p: People;
  let operator = '';
  let AS: Record<string, unknown>;
  let server: Server;
  let base = '';
  let id = '';

  const listing = (over: Partial<TemplateListingRecord> = {}): TemplateListingRecord => {
    const now = new Date().toISOString();
    return {
      id: randomUUID(), packageGroupId: `tables-${randomUUID()}::${p.alice}`, packageName: 'tables', packageAuthor: p.alice, publishedBy: p.alice, publishedByGhii: p.aliceGhii,
      title: 'Tables', description: 'Tables for a team', screenshots: ['https://example.org/one.png'], category: 'tools', tags: ['team'],
      featured: false, installCount: 0, rating: 0, reviewCount: 0, status: 'listed', createdAt: now, updatedAt: now, ...over,
    };
  };

  beforeAll(async () => {
    storage = storageOf(which);
    p = await people(storage);
    operator = `carol${randomUUID().slice(0, 8)}`;
    await storage.createOwner({ name: operator, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: new Date().toISOString() } as never);
    AS = {
      alice: { sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] },
      publishing: { sub: `claude#${p.aliceGhii}`, owner: p.alice, roles: ['agent'], scopes: ['packages:publish'] },
      apps: { sub: `apps#${p.aliceGhii}`, owner: p.alice, roles: ['agent'], scopes: ['app:write', 'app:manage'] },
      reading: { sub: `reader#${p.aliceGhii}`, owner: p.alice, roles: ['agent'], scopes: ['memory:read'] },
      bob: { sub: p.bob, owner: p.bob, roles: ['owner'], scopes: [] },
      bobsAgent: { sub: `claude#${p.bobGhii}`, owner: p.bob, roles: ['agent'], scopes: ['packages:publish'] },
      operator: { sub: operator, owner: operator, roles: ['owner', 'operator'], scopes: [] },
    };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { const as = req.headers['x-as']; if (typeof as === 'string') req.auth = AS[as] as never; next(); });
    app.use(templatesRouter(config, storage));
    server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
  });
  beforeEach(async () => { id = (await storage.createTemplateListing(listing())).id; });

  interface Data { listing?: TemplateListingRecord; waiting_for_review?: boolean; templates?: TemplateListingRecord[]; deleted?: boolean }
  async function ask(as: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; code?: string; data?: Data; text: string }> {
    const res = await fetch(`${base}/v1/templates${path}`, {
      method, headers: { 'content-type': 'application/json', ...(as ? { 'x-as': as } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const parsed = JSON.parse(text) as { data?: Data; error?: { code: string } };
    return { status: res.status, code: parsed.error?.code, data: parsed.data, text };
  }
  const waiting = async () => (await ask('operator', 'GET', '/pending?limit=100')).data!.templates!.find(l => l.id === id);
  const shown = async () => (await ask('bob', 'GET', `/${id}`)).data?.listing;

  it('the approved text shows until an operator approves the new one', async () => {
    const edit = await ask('alice', 'PATCH', `/${id}`, { title: 'New tables', tags: ['team', 'new'] });
    expect(edit.status).toBe(200);
    expect(edit.data).toMatchObject({ waiting_for_review: true, listing: { title: 'Tables', status: 'listed', proposedEdit: { state: 'waiting', changes: { title: 'New tables', tags: ['team', 'new'] } } } });
    for (const as of [null, 'bob']) {
      const one = await ask(as, 'GET', `/${id}`);
      expect(one.data?.listing, String(as)).toMatchObject({ title: 'Tables', tags: ['team'] });
      expect(one.text + (await ask(as, 'GET', '?limit=100')).text, String(as)).not.toMatch(/New tables|proposedEdit/);
    }
    for (const as of ['alice', 'operator']) expect((await ask(as, 'GET', `/${id}`)).data?.listing?.proposedEdit, as).toMatchObject({ changes: { title: 'New tables' } });

    // A second edit adds to the first, and the operator reads both in one.
    expect((await ask('publishing', 'PATCH', `/${id}`, { description: 'For every team' })).data?.waiting_for_review).toBe(true);
    const seen = (await waiting())!;
    expect(seen).toMatchObject({ title: 'Tables', status: 'listed', proposedEdit: { changes: { title: 'New tables', description: 'For every team' } } });
    const done = await ask('operator', 'POST', `/${id}/approve`, { seen_at: seen.updatedAt });
    expect(done.status).toBe(200);
    expect(await shown()).toMatchObject({ title: 'New tables', description: 'For every team', tags: ['team', 'new'], category: 'tools', status: 'listed' });
    expect((await storage.getTemplateListing(id))!.proposedEdit).toBeUndefined();
    expect(await waiting()).toBeUndefined();
  });

  it('a rejected edit leaves the approved text, and its publisher reads why', async () => {
    await ask('alice', 'PATCH', `/${id}`, { title: 'The best tables' });
    expect((await ask('operator', 'POST', `/${id}/reject`, { reason: 'Say what it does.' })).status).toBe(200);
    expect(await shown()).toMatchObject({ title: 'Tables', status: 'listed' });
    expect(await waiting()).toBeUndefined();
    expect((await ask('alice', 'GET', `/${id}`)).data?.listing?.proposedEdit).toMatchObject({ state: 'rejected', reason: 'Say what it does.', changes: { title: 'The best tables' } });
    expect((await ask('operator', 'POST', `/${id}/approve`, {})).code).toBe('INVALID_STATUS');
    // The next edit starts from the approved text.
    await ask('alice', 'PATCH', `/${id}`, { description: 'Tables with totals' });
    expect((await waiting())!.proposedEdit!.changes).toEqual({ description: 'Tables with totals' });
  });

  it('an approval takes only the text its operator read', async () => {
    await ask('alice', 'PATCH', `/${id}`, { title: 'First' });
    const seen = (await waiting())!.updatedAt;
    await new Promise(r => setTimeout(r, 5));
    await ask('alice', 'PATCH', `/${id}`, { title: 'Second' });
    expect(await ask('operator', 'POST', `/${id}/approve`, { seen_at: seen })).toMatchObject({ status: 409, code: 'LISTING_CHANGED' });
    expect(await shown()).toMatchObject({ title: 'Tables' });
    // An edit that lands between the operator's read and the write waits for its own approval.
    const real = storage.updateTemplateListing.bind(storage);
    let raced = false;
    storage.updateTemplateListing = async (...args: Parameters<Storage['updateTemplateListing']>) => {
      if (!raced) { raced = true; storage.updateTemplateListing = real; await new Promise(r => setTimeout(r, 5)); await ask('alice', 'PATCH', `/${id}`, { title: 'Third' }); }
      return real(...args);
    };
    try { expect((await ask('operator', 'POST', `/${id}/approve`, {})).code).toBe('LISTING_CHANGED'); } finally { storage.updateTemplateListing = real; }
    expect(await shown()).toMatchObject({ title: 'Tables' });
    expect((await waiting())!.proposedEdit!.changes).toEqual({ title: 'Third' });
  });

  it('an edit that lands while the listing is approved does not show unread', async () => {
    const mine = await storage.createTemplateListing(listing({ status: 'pending_review' }));
    const real = storage.updateTemplateListing.bind(storage);
    let raced = false;
    storage.updateTemplateListing = async (...args: Parameters<Storage['updateTemplateListing']>) => {
      if (!raced) { raced = true; storage.updateTemplateListing = real; expect((await ask('operator', 'POST', `/${mine.id}/approve`, {})).status).toBe(200); }
      return real(...args);
    };
    let edit;
    try { edit = await ask('alice', 'PATCH', `/${mine.id}`, { title: 'Late' }); } finally { storage.updateTemplateListing = real; }
    expect(edit.data?.waiting_for_review).toBe(true);
    expect(await storage.getTemplateListing(mine.id)).toMatchObject({ title: 'Tables', status: 'listed', proposedEdit: { changes: { title: 'Late' } } });
  });

  it('putting the approved text back takes the waiting edit away', async () => {
    await ask('alice', 'PATCH', `/${id}`, { title: 'New tables' });
    const back = await ask('alice', 'PATCH', `/${id}`, { title: 'Tables' });
    expect(back.status).toBe(200);
    expect(back.data?.waiting_for_review).toBeUndefined();
    expect(back.data?.listing?.proposedEdit).toBeUndefined();
    expect(await waiting()).toBeUndefined();
  });

  it('an operator\'s own edit shows at once, and a listing nobody approved is edited in place', async () => {
    const edit = await ask('operator', 'PATCH', `/${id}`, { title: 'By the operator' });
    expect(edit.data).toMatchObject({ listing: { title: 'By the operator' } });
    expect(edit.data?.waiting_for_review).toBeUndefined();
    expect(await shown()).toMatchObject({ title: 'By the operator' });
    for (const status of ['pending_review', 'rejected'] as const) {
      const mine = await storage.createTemplateListing(listing({ status }));
      expect((await ask('alice', 'PATCH', `/${mine.id}`, { title: 'Better' })).data).toMatchObject({ listing: { title: 'Better', status } });
      expect((await storage.getTemplateListing(mine.id))!.proposedEdit).toBeUndefined();
    }
    // A suspended one was approved: what it shows when it is put back is the approved text.
    const held = await storage.createTemplateListing(listing({ status: 'suspended' }));
    expect((await ask('alice', 'PATCH', `/${held.id}`, { title: 'While away' })).data?.waiting_for_review).toBe(true);
    expect((await ask('operator', 'POST', `/${held.id}/relist`, {})).status).toBe(200);
    expect((await ask('bob', 'GET', `/${held.id}`)).data?.listing?.title).toBe('Tables');
  });

  it('packages:publish alone edits and deletes; the older words still do, and no other word', async () => {
    expect((await ask('publishing', 'PATCH', `/${id}`, { title: 'By an agent' })).status).toBe(200);
    expect((await ask('apps', 'PATCH', `/${id}`, { title: 'By another agent' })).status).toBe(200);
    for (const method of ['PATCH', 'DELETE']) {
      expect((await ask('reading', method, `/${id}`, { title: 'x' })).code, method).toBe('SCOPE_DENIED');
      expect((await ask('bobsAgent', method, `/${id}`, { title: 'x' })).code, method).toBe('FORBIDDEN');
    }
    expect((await storage.getTemplateListing(id))!.proposedEdit!.changes).toEqual({ title: 'By another agent' });
    expect((await ask('publishing', 'DELETE', `/${id}`)).data).toEqual({ deleted: true });
    expect(await storage.getTemplateListing(id)).toBeNull();
    const other = await storage.createTemplateListing(listing());
    expect((await ask('apps', 'DELETE', `/${other.id}`)).status).toBe(200);
  });

  it('an edit that waits goes with its erased publisher, and the approved text stays', async () => {
    const q = await people(storage);
    const hers = await storage.createTemplateListing(listing({ publishedBy: q.alice, publishedByGhii: q.aliceGhii, packageAuthor: q.alice }));
    await storage.updateTemplateListing(hers.id, { proposedEdit: { state: 'waiting', changes: { description: 'Write to me at home' }, proposedAt: new Date().toISOString() } });
    await eraseOwner(storage, NODE, q.alice, config);
    const left = (await storage.getTemplateListing(hers.id))!;
    expect(left).toMatchObject({ title: 'Tables', status: 'listed' });
    expect(left.proposedEdit).toBeUndefined();
    await storage.deleteTemplateListing(hers.id);
  });
});
