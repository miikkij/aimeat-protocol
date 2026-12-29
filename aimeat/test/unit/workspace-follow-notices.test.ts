/**
 * @file test/unit/workspace-follow-notices.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notice of a followed workspace document (services/workspace-follow/notices.ts), where a
 *   test has to move the clock or plant a stored follow: an unread notice is replaced after ten minutes, the
 *   record a follow names as its last notice goes only when it is one, a document named after a property every
 *   object has tells nobody, and a document published again and again is one piece of work.
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-follow-notices.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (following a workspace document on the server).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { emitMemoryWritten } from '../../src/services/event-bus.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { isOpenQuestion } from '../../src/services/notifications/retention.js';
import { FOLLOW_NOTICE_TYPE } from '../../src/services/notifications/withheld.js';
import { organismNamespace } from '../../src/services/place/own-namespace.js';
import { serviceNamespaceOf } from '../../src/utils/service-namespace.js';
import { flushFollowNotices, GATHER_MS, installFollowNotices, MIN_GAP_MS } from '../../src/services/workspace-follow/notices.js';
import { addFollow, changeFollows, followKeyOf, followsOf, type Follow } from '../../src/services/workspace-follow/store.js';

requirePostgresWhenAsked('workspace-follow-notices');

const SQLITE_PATH = `./test/.workspace-follow-notices-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';

interface Place { storage: Storage; config: AimeatConfig; name: string; alice: string; bob: string; org: string; ws: string; key: string }
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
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

async function put(s: Storage, ownerGaii: string, key: string, value: unknown): Promise<void> {
    const at = new Date().toISOString();
    await s.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
}

const aFollow = (docId: string): Follow => ({ space: 'notes', namespace: 'shared.notes', id: docId, document: true, followed_at: new Date().toISOString() });

/** A node of its own, where alice follows the page `guide` of her workspace and bob is a member. */
async function aPlace(p: { name: string; storage: Storage }): Promise<Place> {
    const s = p.storage;
    const tag = randomUUID().slice(0, 8);
    const config = { ...loadConfig().config, nodeId: `follow-notices-${tag}` } as AimeatConfig;
    const [alice, bob] = [`alice${tag}@${config.nodeId}`, `bob${tag}@${config.nodeId}`];
    const now = new Date().toISOString();
    for (const ghii of [alice, bob]) {
        const name = ghii.split('@')[0]!;
        await s.createOwner({ name, publicKey: '', createdAt: now, roles: ['owner'], displayName: name } as never);
        await s.createGHII({ ghii, username: name, nodeId: config.nodeId, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
    }
    const [org, ws] = [`org-${tag}`, `ws-${tag}`];
    const names = [alice, bob].map((g) => g.split('@')[0]!);
    await s.createOrganism({
        id: org, name: 'Notes', description: '', type: 'project', interests: [], creatorGhii: names[0]!, admins: [], members: names, agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'approval_required',
        maxMembers: 50, visibility: 'private', moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: now, updatedAt: now,
    } as unknown as OrganismRecord);
    for (const [i, ghii] of names.entries()) await s.createMembership({ id: randomUUID(), organismId: org, ghii, role: i ? 'member' : 'creator', status: 'active', joinedAt: now } as never);
    const root = `organism.${org}.w.${ws}`;
    await put(s, organismNamespace(org), `${root}.meta.manifest`, { name: 'Notes', objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document' }] });
    await put(s, bob, `${root}.shared.notes.guide.latest`, { title: 'Guide' });
    const key = followKeyOf(org, ws);
    expect(await addFollow(s, alice, key, aFollow('guide'))).toBe('stored');
    installFollowNotices({ storage: s, config });
    return { storage: s, config, name: p.name, alice, bob, org, ws, key };
}

const written = (at: Place, rest = 'shared.notes.guide'): void => emitMemoryWritten(at.bob, `organism.${at.org}.w.${at.ws}.${rest}.latest`, 'updated', at.bob);
const notices = async (at: Place) => (await at.storage.listMemory(at.alice, { prefix: NOTIF_PREFIX })).filter((r) => (r.value as { type?: string }).type === FOLLOW_NOTICE_TYPE);

/** The stored follow of `guide` with another last notice. */
const lastNotice = (at: Place, last: { key: string; at: string }) => changeFollows(at.storage, at.alice, at.key, (items) =>
    ({ ...items, 'shared.notes.guide': { ...items['shared.notes.guide']!, last_notice: last } }));

describe('the notice of a followed document', () => {
    it('stands for the changes of ten minutes while it is unread, and is replaced after them', async () => {
        for (const p of provs) {
            const at = await aPlace(p);
            written(at);
            await flushFollowNotices(at.config.nodeId);
            const [first] = await notices(at);
            expect(first, p.name).toBeTruthy();
            written(at);
            await flushFollowNotices(at.config.nodeId);
            expect((await notices(at)).map((r) => r.key), p.name).toEqual([first!.key]);

            await lastNotice(at, { key: first!.key, at: new Date(Date.now() - MIN_GAP_MS - 1000).toISOString() });
            written(at);
            await flushFollowNotices(at.config.nodeId);
            const now = await notices(at);
            expect(now, p.name).toHaveLength(1);
            expect(now[0]!.key, p.name).not.toBe(first!.key);
            expect((await followsOf(at.storage, at.alice, at.key))['shared.notes.guide']!.last_notice!.key, p.name).toBe(now[0]!.key);
        }
    }, 60_000);

    it('removes no other record, whatever the follow names as its last notice', async () => {
        for (const p of provs) {
            const at = await aPlace(p);
            const other = `${NOTIF_PREFIX}2026-01-01T00:00:00.000Z.other`;
            await put(at.storage, at.alice, 'ai.policy.models', { kept: true });
            await put(at.storage, at.alice, other, { id: 'other', type: 'report', title: 'Another', read: false });
            for (const key of ['ai.policy.models', other]) {
                await lastNotice(at, { key, at: '2026-01-01T00:00:00.000Z' });
                written(at);
                await flushFollowNotices(at.config.nodeId);
                expect(await at.storage.getMemory(at.alice, key), `${p.name} ${key}`).not.toBeNull();
            }
            expect((await notices(at)).length, p.name).toBeGreaterThan(0);
        }
    }, 60_000);

    it('is not written for a document nobody follows, whose name every object answers to', async () => {
        for (const p of provs) {
            const at = await aPlace(p);
            for (const rest of ['constructor', 'toString', '__proto__', 'shared.notes.constructor']) {
                await put(at.storage, at.bob, `organism.${at.org}.w.${at.ws}.${rest}.latest`, { title: 'Not followed' });
                written(at, rest);
            }
            await flushFollowNotices(at.config.nodeId);
            expect(await notices(at), p.name).toEqual([]);
            written(at);
            await flushFollowNotices(at.config.nodeId);
            expect(await notices(at), p.name).toHaveLength(1);
        }
    }, 60_000);

    it('is one piece of work for a document written again and again while notices are being written', async () => {
        for (const p of provs) {
            const at = await aPlace(p);
            // The reads of THIS node: the nodes of the tests before it listen in the same process and use the same
            // storage. Each read is slower than GATHER_MS, so those nodes run too, as they do on a slow machine.
            let reads = 0;
            const counted = new Proxy(at.storage, { get(target, name) {
                const v = Reflect.get(target, name) as unknown;
                if (typeof v !== 'function') return v;
                if (name !== 'getMemoryByKeysAnyOwner') return v.bind(target) as unknown;
                return async (keys: string[]) => {
                    if (keys.includes(at.key)) reads++;
                    await new Promise((r) => setTimeout(r, GATHER_MS + 100));
                    return target.getMemoryByKeysAnyOwner(keys);
                };
            } });
            installFollowNotices({ storage: counted, config: at.config });
            written(at);
            const run = flushFollowNotices(at.config.nodeId);
            for (let n = 0; n < 20; n++) { written(at); void flushFollowNotices(at.config.nodeId); }
            await run;
            expect(reads, p.name).toBe(2);
            expect(await notices(at), p.name).toHaveLength(1);
        }
    }, 60_000);

    it('is no open question, so it goes at the limit of kept notices as others do', async () => {
        for (const p of provs) {
            const at = await aPlace(p);
            written(at);
            await flushFollowNotices(at.config.nodeId);
            const value = (await notices(at))[0]!.value as { actions?: Array<{ kind?: string }> };
            expect(value.actions?.[0]?.kind, p.name).toBe('api');
            expect(isOpenQuestion(value), p.name).toBe(false);
            expect(isOpenQuestion({ ...value, type: 'approval' } as never), p.name).toBe(true);
        }
    }, 60_000);

    it('is not written for a record of the same name in the person\'s own memory', async () => {
        for (const p of provs) {
            const at = await aPlace(p);
            await put(at.storage, at.bob, at.key, { items: { 'shared.notes.guide': aFollow('guide') } });
            emitMemoryWritten(at.alice, `organism.${at.org}.w.${at.ws}.shared.notes.guide.latest`, 'updated', at.alice);
            await flushFollowNotices(at.config.nodeId);
            expect(await at.storage.listMemory(at.bob, { prefix: NOTIF_PREFIX }), p.name).toEqual([]);
            expect(await at.storage.getMemory(serviceNamespaceOf(at.bob), at.key), p.name).toBeNull();
        }
    }, 60_000);
});
