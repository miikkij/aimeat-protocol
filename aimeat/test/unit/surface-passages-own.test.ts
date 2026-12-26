/**
 * @file test/unit/surface-passages-own.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two pages of the node may name a free-form block alike, and each has its own words: what is
 *   written for the members' home never reaches the front page, and the front page's words stay. A passage
 *   that a page already has keeps its record. The front page read with no session leaves out a hidden
 *   block with its words, and the operator still gets it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/surface-passages-own.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 */
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { siteLayoutRouter } from '../../src/routes/site-layout.js';
import { freeformKey, SurfaceLayoutService, type LayoutSubmission } from '../../src/services/surface-layout/service.js';
import type { SurfaceId } from '../../src/services/surface-layout/types.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';

const SITE = '__site__';
let storage: Storage;
let config: AimeatConfig;
let svc: SurfaceLayoutService;

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: 'test-node', baseUrl: 'http://localhost:40050' };
    svc = new SurfaceLayoutService(config, storage);
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: '2026-12-01T00:00:00.000Z' });
    await storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: '2026-12-01T00:00:00.000Z' });
});

const first: Record<string, string> = { portal: 'portal.gallery', home: 'home.nameplate' };
const page = (surface: 'portal' | 'home', body: string, over: Record<string, unknown> = {}): LayoutSubmission => ({
    v: 1, blocks: [{ id: first[surface], key: first[surface] }, { id: 'common.freeform', key: 'freeform.helpdesk', body, ...over }],
});
const write = (surface: 'portal' | 'home', body: string) => svc.write(surface, page(surface, body), 'alice', 'admin');
const wordsOf = async (surface: SurfaceId) => (await svc.readFreeform((await svc.resolve(surface)).layout))['freeform.helpdesk'];

describe('a passage of one page', () => {
    it('is its own, whichever page is written first', async () => {
        await write('portal', 'Call us, everybody.');
        await write('home', 'The internal number is 1234.');
        expect(await wordsOf('portal')).toBe('Call us, everybody.');
        expect(await wordsOf('home')).toBe('The internal number is 1234.');
        await write('portal', 'Call us at noon.');
        expect(await wordsOf('home')).toBe('The internal number is 1234.');
        const ref = (await svc.resolve('home')).layout.freeform!['freeform.helpdesk']!.ref;
        expect((await storage.getMemory(SITE, freeformKey(ref)))?.visibility).toBe('owner');
    });

    it('keeps its record and its history from one write to the next', async () => {
        const refs: string[] = [];
        for (const body of ['one', 'two', 'three']) refs.push((await write('home', body)).layout.freeform!['freeform.helpdesk']!.ref);
        await write('portal', 'other words');
        refs.push((await write('home', 'four')).layout.freeform!['freeform.helpdesk']!.ref);
        expect(new Set(refs).size).toBe(1);
        expect((await storage.getMemory(SITE, freeformKey(refs[0]!)))?.version).toBe(4);
    });

    it('is separated at the next write when two pages held one record from before', async () => {
        await write('portal', 'Call us, everybody.');
        const portal = (await svc.resolve('portal')).layout;
        const shared = portal.freeform!;
        await svc.write('home', { ...page('home', ''), blocks: [{ id: 'home.nameplate', key: 'home.nameplate' }, { id: 'common.freeform', key: 'freeform.helpdesk' }], freeform: shared }, 'alice', 'admin');
        expect(await wordsOf('home')).toBe('Call us, everybody.');
        await write('home', 'The internal number is 1234.');
        expect(await wordsOf('portal')).toBe('Call us, everybody.');
        expect(await wordsOf('home')).toBe('The internal number is 1234.');
    });

    it('is its own when two pages are saved for the first time at the same moment', async () => {
        await Promise.all([write('portal', 'Everybody.'), write('home', 'The internal number is 1234.')]);
        expect([await wordsOf('portal'), await wordsOf('home')]).toEqual(['Everybody.', 'The internal number is 1234.']);
        // One write of the words, so the history starts with them.
        for (const surface of ['portal', 'home'] as const) {
            const ref = (await svc.resolve(surface)).layout.freeform!['freeform.helpdesk']!.ref;
            expect(await storage.getMemory(SITE, freeformKey(ref))).toMatchObject({ version: 1, visibility: surface === 'portal' ? 'public' : 'owner' });
        }
    });

    it('is its own in one paste of two pages', async () => {
        const made = [svc.prepare('portal', page('portal', 'Everybody.'), 'alice', 'import'), svc.prepare('home', page('home', 'Members.'), 'alice', 'import')];
        for (const p of made) await svc.commit(p, 'alice');
        expect([await wordsOf('portal'), await wordsOf('home')]).toEqual(['Everybody.', 'Members.']);
    });
});

describe('a hidden block of the front page', () => {
    let server: Server;
    let url: string;
    let auth: Record<string, unknown> | undefined;
    beforeEach(async () => {
        auth = undefined;
        const app = express();
        app.use((req, _res, next) => { (req as unknown as { auth?: unknown }).auth = auth; next(); });
        app.use(siteLayoutRouter(config, storage, (_req, _res, next) => next()));
        server = app.listen(0, '127.0.0.1');
        await new Promise(r => { server.once('listening', r); });
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/site/layout/portal`;
        await svc.write('portal', {
            v: 1, blocks: [
                { id: 'portal.gallery', key: 'portal.gallery' },
                { id: 'common.freeform', key: 'freeform.open', body: 'Open words' },
                { id: 'common.freeform', key: 'freeform.later', body: 'Words for later', hidden: true, titles: { en: 'Coming next' } },
            ],
        }, 'alice', 'admin');
    });
    afterEach(() => { server.close(); });
    const read = async () => { const r = await fetch(url); return { status: r.status, body: await r.json() as { data: { layout: { blocks: Array<{ key: string }>; freeform: Record<string, unknown> }; freeform: Record<string, string> } } }; };

    it('is not sent to a visitor or to a member', async () => {
        for (const who of [undefined, { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] }]) {
            auth = who;
            const { status, body } = await read();
            expect(status).toBe(200);
            expect(body.data.layout.blocks.map(b => b.key)).toEqual(['portal.gallery', 'freeform.open']);
            expect(body.data.freeform).toEqual({ 'freeform.open': 'Open words' });
            expect(JSON.stringify(body)).not.toMatch(/Words for later|Coming next|freeform\.later/);
        }
    });

    it('has no public record until the block is shown, and then the same words are public', async () => {
        const layout = (await svc.resolve('portal')).layout;
        const record = (key: string) => storage.getMemory(SITE, freeformKey(layout.freeform![key]!.ref));
        expect((await record('freeform.open'))?.visibility).toBe('public');
        expect((await record('freeform.later'))?.visibility).toBe('owner');
        await svc.write('portal', { v: 1, freeform: layout.freeform, blocks: layout.blocks.map(b => ({ ...b, hidden: b.key === 'freeform.open' })) }, 'alice', 'admin');
        expect(await record('freeform.later')).toMatchObject({ visibility: 'public', value: 'Words for later' });
        expect(await record('freeform.open')).toMatchObject({ visibility: 'owner', value: 'Open words' });
        await svc.restore('portal', 1, 'alice');
        expect((await record('freeform.later'))?.visibility).toBe('owner');
        expect((await record('freeform.open'))?.visibility).toBe('public');
    });

    it('does not hide the record of a passage that a shown block names too', async () => {
        const open = (await svc.resolve('portal')).layout.freeform!['freeform.open']!;
        await svc.write('portal', {
            v: 1, freeform: { 'freeform.open': open, 'freeform.copy': open }, blocks: [
                { id: 'portal.gallery', key: 'portal.gallery' }, { id: 'common.freeform', key: 'freeform.open' },
                { id: 'common.freeform', key: 'freeform.copy', hidden: true, body: 'Open words, corrected' },
            ],
        }, 'claude#alice@test-node', 'mcp', { principal: 'claude#alice@test-node' });
        expect(await storage.getMemory(SITE, freeformKey(open.ref))).toMatchObject({ visibility: 'public', value: 'Open words, corrected' });
        const { body } = await read();
        expect(body.data.freeform).toEqual({ 'freeform.open': 'Open words, corrected' });
        // Words an AI wrote carry their record, and a visitor gets its label.
        expect((body.data as unknown as { freeform_provenance: Record<string, { record: { disclosure: { required: boolean } } }> }).freeform_provenance['freeform.open']!.record.disclosure.required).toBe(true);
    });

    it('keeps the words that are saved while an earlier version of the page is put back', async () => {
        const layout = (await svc.resolve('portal')).layout;
        const ref = layout.freeform!['freeform.open']!.ref;
        await svc.write('portal', { v: 1, freeform: layout.freeform, blocks: layout.blocks.map(b => ({ ...b, hidden: true, ...(b.key === 'portal.gallery' ? { hidden: false } : {}) })) }, 'alice', 'admin');
        const real = storage.getMemory.bind(storage);
        const other = new SurfaceLayoutService(config, storage);
        let saved = false;
        storage.getMemory = async (owner, key) => {
            const got = await real(owner, key);
            if (key === freeformKey(ref) && !saved) { saved = true; await other.writeFreeform(ref, 'New words', 'alice'); }
            return got;
        };
        await svc.restore('portal', 1, 'alice');
        expect(saved).toBe(true);
        expect(await real(SITE, freeformKey(ref))).toMatchObject({ value: 'New words', visibility: 'public' });
    });

    it('stays private when it is hidden while its words are saved', async () => {
        const layout = (await svc.resolve('portal')).layout;
        const ref = layout.freeform!['freeform.open']!.ref;
        const real = storage.setMemoryIfVersion.bind(storage);
        const other = new SurfaceLayoutService(config, storage);
        let hid = false;
        storage.setMemoryIfVersion = async (record, version) => {
            if (record.key === freeformKey(ref) && !hid) {
                hid = true;
                await other.write('portal', { v: 1, freeform: layout.freeform, blocks: layout.blocks.map(b => (b.key === 'freeform.open' ? { ...b, hidden: true } : b)) }, 'alice', 'admin');
            }
            return real(record, version);
        };
        await svc.writeFreeform(ref, 'New words', 'alice');
        expect(await storage.getMemory(SITE, freeformKey(ref))).toMatchObject({ value: 'New words', visibility: 'owner' });
    });

    it('is still there for the operator, who arranges it', async () => {
        auth = { sub: 'alice', owner: 'alice', roles: ['owner', 'operator'], scopes: [] };
        const { body } = await read();
        expect(body.data.layout.blocks.map(b => b.key)).toEqual(['portal.gallery', 'freeform.open', 'freeform.later']);
        expect(body.data.freeform['freeform.later']).toBe('Words for later');
    });
});
