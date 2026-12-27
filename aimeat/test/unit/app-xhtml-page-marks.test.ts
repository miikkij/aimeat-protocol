/**
 * @file test/unit/app-xhtml-page-marks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app its maker published as `application/xhtml+xml` is a page like any other: its own
 *   address (routes/subdomains.ts) serves it with the visible AI label, the badge and the copy protection,
 *   as the main address (routes/apps/read.ts) does, and as `text/html`, because the marks are HTML. A
 *   `text/html` app beside it is the control. A raw download keeps its bytes and its type, and a file that
 *   is no page gets no marks on either address.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-xhtml-page-marks.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { webcrypto } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { subdomainMiddleware } from '../../src/middleware/subdomain.js';
import { subdomainServeRouter } from '../../src/routes/subdomains.js';
import { registerReadRoutes } from '../../src/routes/apps/read.js';
import { initDraftTokenKeys, generateDraftToken } from '../../src/services/app/draft-token.js';
import { ensureAppSubdomain } from '../../src/services/subdomain/names.js';
import { mintProvenance } from '../../src/services/ai-provenance/provenance.js';
import { appContentType, appPageContentType, isHtmlApp } from '../../src/utils/app-content-type.js';
import { hostRequest } from '../helpers/host-request.js';

const NODE = 'xhtml-app-node';
const APEX = 'node.xhtml.test';
const APPS = `apps.${APEX}`;
const ALICE = `alice@${NODE}`;
const XHTML = 'application/xhtml+xml';
const LABEL = 'id="aimeat-ai-label"';
const APP_REF = 'aimeat-app-ref';

let storage: Storage;
let server: http.Server;
let base = '';
const host: Record<string, string> = {};

const page = (name: string): Buffer => Buffer.from(`<!doctype html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${name}</title></head><body><p>page ${name}</p></body></html>`);

async function publish(filename: string, mimeType: string, data = page(filename)): Promise<void> {
    const record = await mintProvenance(storage, {
        stampedBy: 'node', ownerGhii: ALICE, principal: ALICE, level: 'ai-generated', humanInvolvement: 'none', content: data,
        nodeId: NODE, baseUrl: `https://${APEX}`,
    } as never);
    await storage.createApp({
        ownerGaii: ALICE, ownerName: 'alice', filename, versionNumber: 1,
        manifest: { name: filename.split('.')[0], description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [], protection: { watermark: true } } as never,
        mimeType, size: data.length, data, createdAt: new Date().toISOString(), aiProvenanceId: record.id,
    } as never);
}

beforeAll(async () => {
    setThisNodeId(NODE);
    const keys = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as unknown as { privateKey: CryptoKey; publicKey: CryptoKey };
    initDraftTokenKeys(keys.privateKey as never, keys.publicKey as never);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const config = {
        ...loadConfig().config, nodeId: NODE, baseUrl: `https://${APEX}`, appHost: APPS, appOriginEnabled: true, encryptionKey: 'ab'.repeat(32), contentAccess: 'open', aiLabelPublic: 'strict',
    } as AimeatConfig;
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ ghii: ALICE, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    await publish('plain.html', 'text/html');
    await publish('strict.html', XHTML);
    await publish('notes.html', 'text/plain', Buffer.from('only words'));
    const draft = page('draft');
    await storage.saveAppDraft({ ownerGaii: ALICE, ownerName: 'alice', filename: 'strict.html', manifest: {}, mimeType: XHTML, size: draft.length, data: draft, createdAt: at, updatedAt: at } as never);
    for (const f of ['plain.html', 'strict.html', 'notes.html']) host[f] = `${(await ensureAppSubdomain(storage, config, 'alice', f))!}.${APPS}`;

    const app = express();
    app.use(subdomainMiddleware(config));
    app.use(subdomainServeRouter(config, storage));
    // The main address of a node with no app host of its own, where the page opens on the node's address.
    const main = express.Router();
    registerReadRoutes(main, { ...config, appOriginEnabled: false, appHost: '' } as AimeatConfig, storage, (async () => ({ owner: '', ownerGhii: '' })) as never, (() => null) as never);
    app.use(main);
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { setThisNodeId(null); await new Promise(r => server.close(r)); });

const own = (f: string, path = '/') => hostRequest(base, path, host[f]!, { headers: { accept: 'text/html' } });
const main = (f: string, query: string) => hostRequest(base, `/v1/apps/alice/${f}${query}`, APEX, { headers: { accept: 'text/html' } });

describe('an app published as XHTML', () => {
    it.each(['plain.html', 'strict.html'])('%s carries the AI label and the node\'s marks on its own address, as text/html', async f => {
        const r = await own(f);
        expect(r.status).toBe(200);
        expect(r.body).toContain(`page ${f}`);
        expect(r.body).toContain(LABEL);
        expect(r.body).toContain(APP_REF);
        expect(r.body).toContain('aimeat-wm');
        expect(r.header('content-type')).toBe('text/html; charset=utf-8');
    });

    it.each(['plain.html', 'strict.html'])('%s carries them on the main address, as text/html', async f => {
        const r = await main(f, '?mode=inline');
        expect(r.status).toBe(200);
        expect(r.body).toContain(LABEL);
        expect(r.header('content-type')).toBe('text/html; charset=utf-8');
    });

    it('its draft opens on the draft address with the badge, as text/html', async () => {
        const token = encodeURIComponent(await generateDraftToken({ sub: ALICE, filename: 'strict.html' } as never));
        const label = host['strict.html']!.split('.')[0]!;
        const r = await hostRequest(base, `/?preview=${token}`, `${label}--draft.${APPS}`, { headers: { accept: 'text/html' } });
        expect(r.status).toBe(200);
        expect(r.body).toContain('page draft');
        expect(r.body.length).toBeGreaterThan(page('draft').length);
        expect(r.header('content-type')).toBe('text/html; charset=utf-8');
    });

    it('usage kept: a raw download is the author\'s bytes under the author\'s type', async () => {
        const r = await main('strict.html', '?download=1');
        expect(r.status).toBe(200);
        expect(r.body).toBe(page('strict.html').toString('utf8'));
        expect(r.header('content-type')).toBe(`${XHTML}; charset=utf-8`);
    });

    it('usage kept: a file that is no page is served as it is on its own address', async () => {
        const r = await own('notes.html');
        expect(r.body).toBe('only words');
        expect(r.header('content-type')).toBe('text/plain; charset=utf-8');
    });
});

describe('isHtmlApp and appPageContentType', () => {
    it('one answer for every spelling a maker may give', () => {
        expect(['text/html', 'TEXT/HTML; charset=utf-8', XHTML, 'Application/XHTML+XML'].map(isHtmlApp)).toEqual([true, true, true, true]);
        expect(['text/plain', 'image/png', 'application/json', '', null, undefined].map(isHtmlApp)).toEqual([false, false, false, false, false, false]);
    });
    it('XHTML goes out as text/html and keeps a stated charset; every other type is unchanged', () => {
        expect(appPageContentType(XHTML)).toBe('text/html; charset=utf-8');
        expect(appPageContentType(`${XHTML}; charset=iso-8859-1`)).toBe('text/html; charset=iso-8859-1');
        for (const t of ['text/html', 'text/html; charset=iso-8859-1', 'image/png', 'text/plain', '']) expect(appPageContentType(t)).toBe(appContentType(t));
    });
});
