/**
 * @file test/unit/gallery-listing-readers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads a gallery listing that is not in the gallery, over the real router and SQLite: a
 *   pending, rejected or suspended listing answers its publisher, the publisher's agent and an operator,
 *   and is a missing one for everybody else, with its reviews and discussions. The words of the operator's
 *   review reach the publisher and an operator only. A listing in the gallery reads as before for all.
 *   The edit of a listing takes the field types the create takes.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/gallery-listing-readers.test.ts
 * @version-history
 *   2026-12-26 — The accepted edit is read as the text that waits for an operator (security review portion
 *     63, decision U4-5).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-914a3432f6). Red on the code before: every
 *     listing answered 200 to everybody, with the operator's words.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, TemplateListingRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { templatesRouter } from '../../src/routes/templates.js';
import { createPackagesTabService } from '../../src/services/db/packages-tab-db-service.js';

const NODE = 'aimeat-unit-galread-001';
const config = { ...loadConfig().config, nodeId: NODE, templateReviewsEnabled: true, templateDiscussionsEnabled: true } as AimeatConfig;
const AS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] },
  alicesAgent: { sub: `claude#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['app:write', 'social:write'] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] },
  carol: { sub: 'carol', owner: 'carol', roles: ['owner', 'operator'], scopes: [] },
  // Another node's alice: its owner is the whole home identity (auth/jwt.ts verifyJWT).
  visitor: { sub: 'alice@other-node', owner: 'alice@other-node', roles: ['federated'], scopes: ['social:write'], federated: true },
};
const HIDDEN = ['pending_review', 'rejected', 'suspended'] as const;
const WORDS = 'The pictures show another product.';

let storage: Storage;
let server: Server;
let base = '';

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const at = '2026-12-05T10:00:00.000Z';
  for (const [name, roles] of [['alice', ['owner']], ['bob', ['owner']], ['carol', ['owner', 'operator']]] as const) {
    await storage.createOwner({ name, publicKey: `pk-${name}`, roles, createdAt: at } as never);
  }
  for (const status of ['listed', ...HIDDEN] as const) {
    await storage.createTemplateListing({
      id: status, packageGroupId: `${status}::alice`, packageName: status, packageAuthor: 'alice', publishedBy: 'alice', publishedByGhii: `alice@${NODE}`,
      title: `The ${status} one`, description: 'd', screenshots: [], category: 'c', tags: [], featured: false, installCount: 0, rating: 0, reviewCount: 0,
      status, createdAt: at, updatedAt: at, rejectionReason: WORDS, reviewComment: WORDS, reviewedBy: `carol@${NODE}`, reviewedAt: at,
    } as TemplateListingRecord);
    await storage.addReview({ id: `r-${status}`, listingId: status, authorGhii: `bob@${NODE}`, authorName: 'bob', rating: 5, comment: 'Good', createdAt: at });
    await storage.addDiscussion({ id: `d-${status}`, listingId: status, authorGhii: `bob@${NODE}`, authorName: 'bob', message: 'Hello', createdAt: at });
  }
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const as = req.headers['x-as']; if (typeof as === 'string') req.auth = AS[as] as never; next(); });
  app.use(templatesRouter(config, storage));
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise(resolve => server.close(resolve)); });

interface Data { listing?: TemplateListingRecord; reviews?: unknown[]; discussions?: unknown[]; total?: number; templates?: TemplateListingRecord[] }
async function ask(as: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; code?: string; data?: Data; text: string }> {
  const res = await fetch(`${base}/v1/templates${path}`, {
    method, headers: { 'content-type': 'application/json', ...(as ? { 'x-as': as } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const parsed = JSON.parse(text) as { data?: Data; error?: { code: string } };
  return { status: res.status, code: parsed.error?.code, data: parsed.data, text };
}

describe('a listing that is not in the gallery', () => {
  it.each(HIDDEN)('%s is a missing one for everybody but its publisher and an operator', async (status) => {
    for (const as of [null, 'bob', 'visitor']) {
      const one = await ask(as, 'GET', `/${status}`);
      expect({ as, status: one.status, code: one.code }).toEqual({ as, status: 404, code: 'NOT_FOUND' });
      expect(one.text).not.toContain(WORDS);
      // The two lists answer as they answer for an id that does not exist.
      expect((await ask(as, 'GET', `/${status}/reviews`)).data, String(as)).toEqual({ reviews: [], total: 0 });
      expect((await ask(as, 'GET', `/${status}/discussions`)).data, String(as)).toEqual({ discussions: [], total: 0 });
    }
    for (const as of ['bob', 'visitor']) {
      expect((await ask(as, 'POST', `/${status}/review`, { rating: 1, comment: 'x' })).code, as).toBe('NOT_FOUND');
      expect((await ask(as, 'POST', `/${status}/discussion`, { message: 'x' })).code, as).toBe('NOT_FOUND');
    }
    expect((await storage.getReviewsByListing(status, 10, 0)).total).toBe(1);
    expect((await storage.getDiscussionsByListing(status, 10, 0)).total).toBe(1);
  });

  it.each(HIDDEN)('%s answers its publisher, their agent and an operator, with the operator\'s words', async (status) => {
    for (const as of ['alice', 'alicesAgent', 'carol']) {
      const one = await ask(as, 'GET', `/${status}`);
      expect(one.status, as).toBe(200);
      expect(one.data?.listing, as).toMatchObject({ status, reviewComment: WORDS, rejectionReason: WORDS, reviewedBy: `carol@${NODE}` });
      expect(one.data?.reviews, as).toHaveLength(1);
      expect((await ask(as, 'GET', `/${status}/reviews`)).data?.total, as).toBe(1);
      expect((await ask(as, 'GET', `/${status}/discussions`)).data?.total, as).toBe(1);
    }
    expect((await ask('alicesAgent', 'POST', `/${status}/discussion`, { message: 'I changed the pictures.' })).status).toBe(201);
  });
});

describe('a listing in the gallery', () => {
  it('reads as before for everybody, without the words of the operator\'s review', async () => {
    for (const as of [null, 'bob', 'visitor']) {
      const one = await ask(as, 'GET', '/listed');
      expect(one.status, String(as)).toBe(200);
      expect(one.data?.listing, String(as)).toMatchObject({ id: 'listed', title: 'The listed one', publishedBy: 'alice', status: 'listed' });
      expect(one.data?.reviews, String(as)).toHaveLength(1);
      const list = await ask(as, 'GET', '');
      expect(list.data?.templates?.map(t => t.id), String(as)).toEqual(['listed']);
      for (const text of [one.text, list.text]) { expect(text).not.toContain(WORDS); expect(text).not.toContain('carol'); }
    }
    expect((await ask('bob', 'POST', '/listed/discussion', { message: 'Which version?' })).status).toBe(201);
    for (const as of ['alice', 'carol']) {
      expect((await ask(as, 'GET', '')).data?.templates?.[0], as).toMatchObject({ reviewComment: WORDS });
    }
    // The Packages page reads the same gallery in one composite (GET /v1/packages/tab).
    const tab = (owner: string) => createPackagesTabService(storage).overview(owner);
    expect(JSON.stringify((await tab('bob')).templates)).not.toContain(WORDS);
    expect(JSON.stringify((await tab('alice')).templates)).toContain(WORDS);
  });
});

describe('the edit of a listing', () => {
  it('takes the field types the create takes, and changes nothing on a wrong one', async () => {
    const before = await storage.getTemplateListing('listed');
    for (const body of [{ title: '' }, { title: { a: 1 } }, { description: 5 }, { tags: 'one' }, { tags: [1] }, { screenshots: 'x' }, { category: [] }]) {
      const r = await ask('alice', 'PATCH', '/listed', body);
      expect({ body, status: r.status, code: r.code }).toEqual({ body, status: 400, code: 'INVALID_INPUT' });
    }
    expect(await storage.getTemplateListing('listed')).toEqual(before);
    const ok = await ask('alicesAgent', 'PATCH', '/listed', { title: 'New title', tags: ['a', 'b'], screenshots: ['data:image/png;base64,AAAA'], category: '' });
    expect(ok.status).toBe(200);
    // A listing in the gallery keeps its approved text: the new one waits for an operator (decision U4-5).
    expect(await storage.getTemplateListing('listed')).toMatchObject({
      title: 'The listed one', description: 'd', status: 'listed',
      proposedEdit: { changes: { title: 'New title', tags: ['a', 'b'], screenshots: ['data:image/png;base64,AAAA'], category: '' } },
    });
  });
});
