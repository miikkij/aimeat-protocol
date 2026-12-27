/**
 * @file test/unit/app-shared-host-other-code.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose code reaches an app's sign-in on the shared app host, where the page that holds an app
 *   without an address of its own (src/static/app-frame.js) takes the sign-in window's code and keeps the
 *   app's storage, the library's stored session with its access token included:
 *   - no app's code runs there with that host's own origin, on any route (GET /v1/apps/:owner/:filename
 *     answers on the app host too);
 *   - a draft, which somebody else may have written, does not read what the published app stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-shared-host-other-code.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — The published app keeps its session while the page is open and not in the browser's
 *     storage (the library asks the page again on every load), so the storage check is on the app's data.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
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
import { hostRequest } from '../helpers/host-request.js';

const NODE = 'shared-host-node';
const APPS = 'apps.node.shared.test';
const OPENS = { accept: 'text/html', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' };

describe('code that runs with the shared app host\'s own origin', () => {
    let storage: Storage;
    let server: http.Server;
    let base = '';

    beforeAll(async () => {
        setThisNodeId(NODE);
        const keys = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as unknown as { privateKey: CryptoKey; publicKey: CryptoKey };
        initDraftTokenKeys(keys.privateKey as never, keys.publicKey as never);
        storage = new SqliteStorage(':memory:') as unknown as Storage;
        const config = {
            ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.shared.test', appHost: APPS, appOriginEnabled: true, contentAccess: 'open',
        } as AimeatConfig;
        const at = new Date().toISOString();
        await storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
        const html = Buffer.from('<!doctype html><script>BOBS_CODE = localStorage</script>');
        await storage.saveAppDraft({ ownerGaii: `bob@${NODE}`, ownerName: 'bob', filename: 'own.html', manifest: {}, mimeType: 'text/html', size: html.length, data: html, createdAt: at, updatedAt: at } as never);
        const app = express();
        app.use(subdomainMiddleware(config));
        app.use(subdomainServeRouter(config, storage));
        const routes = express.Router();
        registerReadRoutes(routes, config, storage, (async () => ({ owner: '', ownerGhii: '' })) as never, (() => null) as never);
        app.use(routes);
        server = http.createServer(app);
        await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => { setThisNodeId(null); await new Promise(r => server.close(r)); });

    it('a draft link of any app does not run its code there outside the sandbox', async () => {
        const token = encodeURIComponent(await generateDraftToken({ sub: `bob@${NODE}`, filename: 'own.html' } as never));
        const r = await hostRequest(base, `/v1/apps/bob/own.html?preview=${token}`, APPS, { headers: OPENS });
        const csp = r.header('content-security-policy') ?? '';
        const runs = r.status === 200 && r.body.includes('BOBS_CODE') && /text\/html/.test(r.header('content-type') ?? '');
        expect(runs && !csp.startsWith('sandbox '), `${r.status} ${csp.slice(0, 80)}`).toBe(false);
    });
});

describe('a draft on the shared app host', () => {
    const g = globalThis as any;
    const kept = ['location', 'document', 'localStorage', 'window', 'fetch'].map(k => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
    const store = new Map<string, string>();
    const listeners: Array<(e: any) => void> = [];
    const hidden: Array<() => void> = [];
    let frame: any;

    const put = (name: string, value: unknown) => Object.defineProperty(g, name, { value, configurable: true, writable: true });
    const el = (): any => ({ contentWindow: {}, setAttribute() {}, replaceWith(next: any) { frame = next; } });
    /** Load the page the node sends for alice/quiet.html at `search`. */
    async function open(search: string): Promise<void> {
        vi.resetModules();
        listeners.length = 0;
        hidden.length = 0;
        put('location', { origin: `https://${APPS}`, pathname: '/alice/quiet.html', search, hash: '' });
        put('document', { title: '', body: { dataset: { aimeatApp: 'alice/quiet.html', aimeatNode: 'https://node.shared.test', aimeatHolder: 'mark1' }, appendChild(c: any) { frame = c; } }, createElement: el, getElementById: () => null });
        put('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
        put('window', {
            localStorage: g.localStorage, sessionStorage: { getItem: () => null, setItem() {} },
            addEventListener: (t: string, fn: any) => { if (t === 'message') listeners.push(fn); if (t === 'pagehide') hidden.push(fn); }, removeEventListener() {},
        });
        // @ts-expect-error a browser module the node serves as it is, with no declaration file
        await import('../../src/static/app-frame.js');
    }
    const boot = () => JSON.parse(frame.name.slice('aimeat-frame:'.length));

    beforeEach(() => { store.clear(); });
    afterEach(() => { for (const [k, d] of kept) { if (d) Object.defineProperty(g, k, d); else delete g[k]; } });

    it('does not get the access token the published app\'s sign-in left', async () => {
        await open('');
        // What aimeat-auth keeps of a session (sdk-libs/auth/session.js persistSession), through the frame's storage.
        const session = JSON.stringify({ owner: 'alice', jwt: 'LIVE-SIDE-TOKEN', _appOrigin: true });
        listeners.forEach(fn => fn({ source: frame.contentWindow, origin: 'null', data: { type: 'aimeat_frame_store', area: 'ls', action: 'set', key: 'aimeat_session', value: session, secret: boot().secret } }));
        listeners.forEach(fn => fn({ source: frame.contentWindow, origin: 'null', data: { type: 'aimeat_frame_store', area: 'ls', action: 'set', key: 'cart', value: 'LIVE-SIDE-CART', secret: boot().secret } }));
        // A reload inside the frame: the page is still open, so the published app has its session.
        listeners.forEach(fn => fn({ source: frame.contentWindow, origin: 'null', data: { type: 'aimeat_frame_boot', path: '/alice/quiet.html' } }));
        expect(boot().ls.aimeat_session, 'USE: the published app keeps its session while the page is open').toBe(session);
        // The same page put on the draft's address by the frame.
        listeners.forEach(fn => fn({ source: frame.contentWindow, origin: 'null', data: { type: 'aimeat_frame_boot', path: '/alice/quiet.html?preview=tok' } }));
        expect(JSON.stringify(boot())).not.toContain('LIVE-SIDE');
        hidden.forEach(fn => fn());
        await open('');
        expect(boot().ls.cart, 'USE: the published app keeps its data').toBe('LIVE-SIDE-CART');
        expect(JSON.stringify([...store]), 'no access token stays in that origin\'s storage').not.toContain('LIVE-SIDE-TOKEN');
        await open('?preview=tok');
        expect(JSON.stringify(boot().ls)).not.toContain('LIVE-SIDE');
    });
});
