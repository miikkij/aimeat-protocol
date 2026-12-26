/**
 * @file test/unit/gallery-listing-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the erasure of an account does to the gallery: a listing, a review and a discussion
 *   entry stay, and none of them names the erased person, so the next holder of the name is not the
 *   listing's publisher (routes/templates.ts compares publishedBy with the caller's account name). The
 *   rows of another person keep their names. On SQLite, and on PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/gallery-listing-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-febe68583a).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, TemplateListingRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('gallery-listing-erasure');

const NODE = 'aimeat-unit-gallery-001';
const provs: Array<{ name: string; storage: Storage }> = [];
const made: Array<{ storage: Storage; id: string }> = [];

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) });
    if (process.env.DATABASE_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL }) });
}, 60_000);

afterAll(async () => {
    for (const { storage, id } of made) await storage.deleteTemplateListing(id);
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

async function account(storage: Storage, name: string): Promise<string> {
    const at = new Date().toISOString();
    const ghii = `${name}@${NODE}`;
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({
        username: name, nodeId: NODE, ghii, displayName: name, verificationLevel: 0,
        ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
    } as never);
    return ghii;
}

async function listing(storage: Storage, publisher: string, reviewer: string): Promise<string> {
    const at = new Date().toISOString();
    const record: TemplateListingRecord = {
        id: randomUUID(), packageGroupId: `pack-${randomUUID()}::${publisher}`, packageName: 'Pack', packageAuthor: publisher,
        publishedBy: publisher, publishedByGhii: `${publisher}@${NODE}`, title: 'A pack', description: 'What it does', screenshots: [],
        category: 'test', tags: ['t'], featured: false, installCount: 3, rating: 0, reviewCount: 0, status: 'listed', createdAt: at, updatedAt: at,
        // POST /v1/templates stores the bare name here, POST /v1/packages/:groupId/propose the GHII.
        proposedAt: at, proposedBy: publisher, reviewedBy: `${reviewer}@${NODE}`, reviewedAt: at,
    };
    const { id } = await storage.createTemplateListing(record);
    made.push({ storage, id });
    return id;
}

describe('the gallery after an account erasure', () => {
    it('a listing, a review and a discussion entry stay and do not name the erased person', async () => {
        for (const { name: provider, storage } of provs) {
            const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
            const alice = `alice${stamp}`;
            const bob = `bob${stamp}`;
            await account(storage, alice);
            await account(storage, bob);
            const hers = await listing(storage, alice, bob);
            const his = await listing(storage, bob, alice);
            const at = new Date().toISOString();
            for (const [author, listingId] of [[alice, his], [bob, his], [bob, hers]] as const) {
                await storage.addReview({ id: randomUUID(), listingId, authorGhii: `${author}@${NODE}`, authorName: author, rating: 4, comment: 'Works', createdAt: at });
                await storage.addDiscussion({ id: randomUUID(), listingId, authorGhii: `${author}@${NODE}`, authorName: author, message: 'How do I start?', createdAt: at });
            }

            await storage.deleteOwner(alice);

            const kept = await storage.getTemplateListing(hers);
            expect(kept, `${provider}: the listing stays`).toMatchObject({ title: 'A pack', status: 'listed', installCount: 3, reviewedBy: `${bob}@${NODE}` });
            const whole = JSON.stringify([
                { ...kept, packageGroupId: '' }, await storage.getTemplateListing(his),
                await storage.getReviewsByListing(his, 50, 0), await storage.getDiscussionsByListing(his, 50, 0),
            ]);
            expect(whole, `${provider}: a gallery row still names the erased person`).not.toContain(alice);
            for (const field of ['publishedBy', 'publishedByGhii', 'packageAuthor', 'proposedBy'] as const) {
                expect(kept?.[field], `${provider}: ${field}`).toMatch(/^erased:[0-9a-f]{24}(\.\d+)?$/);
            }

            // The other person's own rows are as they were.
            expect(await storage.getTemplateListing(his), provider).toMatchObject({ publishedBy: bob, publishedByGhii: `${bob}@${NODE}`, packageAuthor: bob, proposedBy: bob });
            const reviews = (await storage.getReviewsByListing(his, 50, 0)).reviews;
            expect(reviews.length, provider).toBe(2);
            expect(reviews.map(r => r.authorName), provider).toContain(bob);
        }
    }, 120_000);
});
