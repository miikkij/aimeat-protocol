/**
 * @file test/unit/subdomain-own-origin.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which origin an app runs on and what it finds there (routes/subdomains.ts,
 *   routes/subdomain-origin-docs.ts, services/subdomain/, services/held-app-labels.ts), over HTTP with
 *   real Host headers and an in-memory SQLite storage (security review portion 30).
 *   - F-9fb880f1e2, F-b26db42550: a legal page and a draft clear a former holder's browser storage.
 *   - F-5f8a57e5fb: an app whose every label is taken, and one whose address the operator switched off,
 *     still open and share no origin with another app.
 *   - F-3543b5f2eb: a punycode label that reads as a node name is not assigned.
 *   - Coherence C2 and the transfer lead: no app starts on the node's own domain by a choice the
 *     operator made for something else.
 *   - F-c2f9235fd1, the part left to routes/: an own domain never serves another app of its old label.
 * @usage cd aimeat && pnpm exec vitest run test/unit/subdomain-own-origin.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { webcrypto } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { subdomainMiddleware } from '../../src/middleware/subdomain.js';
import { subdomainServeRouter } from '../../src/routes/subdomains.js';
import { ORIGIN_OWNER_COOKIE } from '../../src/routes/origin-owner-cookie.js';
import { initDraftTokenKeys, generateDraftToken } from '../../src/services/draft-token.js';
import { autoLabelCandidates, apexServesSite } from '../../src/services/subdomain/site-origin.js';
import { ensureAppSubdomain } from '../../src/services/subdomain/names.js';
import { looksLikeNodeName } from '../../src/services/subdomain/node-labels.js';
import { createSubdomainSite, updateSubdomainSite } from '../../src/services/subdomain/sites.js';
import { moveAppLabels, sweepHeldAppLabels } from '../../src/services/held-app-labels.js';
import { deleteOwnedApp } from '../../src/services/app/lifecycle.js';
import { resolveAppOriginTarget } from '../../src/services/app/origin-target.js';
import { setServedDomainsForTest } from '../../src/services/app-domains/registry.js';
import { hostRequest } from '../helpers/host-request.js';

const NODE = 'own-origin-node';
const APEX = 'node.origin.test';
const APPS = `apps.${APEX}`;
const OP = `oscar@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

async function publish(owner: string, filename: string, extra: Record<string, unknown> = {}): Promise<void> {
    const data = Buffer.from(`<!doctype html><html><head><title>t</title></head><body>app of ${owner}: ${filename}</body></html>`);
    await storage.createApp({
        ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber: 1,
        manifest: { name: filename.replace('.html', ''), description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [], ...extra } as never,
        mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
    } as never);
}
const label = async (owner: string, filename: string): Promise<string> => {
    const l = await ensureAppSubdomain(storage, config, owner, filename);
    if (!l) throw new Error(`no label for ${owner}/${filename}`);
    return l;
};
const get = (host: string, path = '/', cookie?: string) => hostRequest(base, path, host, { headers: { accept: 'text/html', ...(cookie ? { cookie } : {}) } });
const drop = async (owner: string, filename: string) => {
    const gone = await deleteOwnedApp(storage, { ownerName: owner, ownerGhii: `${owner}@${NODE}`, callerGaii: `${owner}@${NODE}`, filename, config });
    expect('refusal' in gone).toBe(false);
};

beforeAll(async () => {
    setThisNodeId(NODE);
    const keys = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as unknown as { privateKey: CryptoKey; publicKey: CryptoKey };
    initDraftTokenKeys(keys.privateKey as never, keys.publicKey as never);
    const app = express();
    // The routers are made for each test's storage; the server stays.
    app.use((req, res, next) => handler(req, res, next));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
let handler: express.Router;

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = {
        ...loadConfig().config, nodeId: NODE, baseUrl: `https://${APEX}`, appHost: APPS, appOriginEnabled: true,
        portfolioHost: `portfolio.${APEX}`, coHost: `co.${APEX}`, contentAccess: 'open', appHeldLabelDays: 90,
    } as AimeatConfig;
    const at = new Date(Date.now() - 86_400_000).toISOString();
    for (const name of ['alice', 'bob', 'oscar']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
        await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    }
    setServedDomainsForTest([]);
    handler = express.Router();
    handler.use(subdomainMiddleware(config));
    handler.use(subdomainServeRouter(config, storage));
    handler.use((_req: express.Request, res: express.Response) => { res.status(404).type('text').send('nothing'); });
});
afterAll(async () => { setServedDomainsForTest([]); setThisNodeId(null); await new Promise(r => server.close(r)); });

describe('the browser storage a former holder of the label left', () => {
    const legal = { legal: { terms: { format: 'html', content: '<h1>Terms</h1><script>read()</script>', updatedAt: '2026-12-01' } } };
    const setCookie = (r: { header(n: string): string | null }) => new RegExp(`${ORIGIN_OWNER_COOKIE}=([^;]+)`).exec(r.header('set-cookie') ?? '')?.[1];

    it('a legal page clears it once and sets the holder, as the app\'s page does (F-9fb880f1e2)', async () => {
        await publish('bob', 'notes.html', legal);
        const host = `${await label('bob', 'notes.html')}.${APPS}`;
        const first = await get(host, '/terms', `${ORIGIN_OWNER_COOKIE}=alice-was-here`);
        expect(first.status).toBe(200);
        expect(first.body).toContain('Terms');
        expect(first.header('clear-site-data')).toBe('"storage"');
        const mine = setCookie(first);
        expect(mine).toBeTruthy();
        // USE: the holder's own visitors keep what they have, on the page and on the app alike.
        expect((await get(host, '/terms', `${ORIGIN_OWNER_COOKIE}=${mine}`)).header('clear-site-data')).toBeNull();
        expect((await get(host, '/', `${ORIGIN_OWNER_COOKIE}=${mine}`)).header('clear-site-data')).toBeNull();
        expect((await get(host, '/terms')).header('clear-site-data'), 'a first visit clears nothing').toBeNull();
    });

    it('a draft clears it once (F-b26db42550)', async () => {
        await publish('bob', 'notes.html');
        const host = `${await label('bob', 'notes.html')}--draft.${APPS}`;
        const html = Buffer.from('<!doctype html><p>a draft');
        await storage.saveAppDraft({ ownerGaii: `bob@${NODE}`, ownerName: 'bob', filename: 'notes.html', manifest: {}, mimeType: 'text/html', size: html.length, data: html, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as never);
        const path = `/?preview=${encodeURIComponent(await generateDraftToken({ sub: `bob@${NODE}`, filename: 'notes.html' } as never))}`;
        const first = await get(host, path, `${ORIGIN_OWNER_COOKIE}=alice-was-here`);
        expect(first.status).toBe(200);
        expect(first.body).toContain('a draft');
        expect(first.header('clear-site-data')).toBe('"storage"');
        expect((await get(host, path, `${ORIGIN_OWNER_COOKIE}=${setCookie(first)}`)).header('clear-site-data')).toBeNull();
    });
});

describe('an app with no free label, or none at all (F-5f8a57e5fb)', () => {
    it('an app whose every candidate is held by another account opens on an origin of its own', async () => {
        const at = new Date().toISOString();
        for (const l of new Set(autoLabelCandidates('alice', 'calendar.html'))) {
            await storage.createSubdomainSite({ subdomain: l, kind: 'app', target: `bob/${l}.html`, enabled: true, createdBy: `bob@${NODE}`, createdAt: at, updatedAt: at, origin: 'publisher' });
        }
        await publish('alice', 'calendar.html');
        const res = await get(APPS, '/alice/calendar.html');
        expect(res.status, 'the shared host served the app').toBe(302);
        const own = new URL(res.header('location')!);
        expect(own.hostname).toMatch(new RegExp(`^alice-calendar-[0-9a-f]{8}\\.${APPS.replaceAll('.', '\\.')}$`));
        const page = await get(own.hostname);
        expect(page.status).toBe(200);
        expect(page.body).toContain('app of alice: calendar.html');
        expect((await get(APPS, '/alice/calendar.html')).header('location'), 'the address stays').toBe(own.href);
    });

    it('an app whose address the operator switched off opens on the shared host with an opaque origin and a stand-in storage', async () => {
        await publish('alice', 'quiet.html');
        await storage.updateSubdomainSite(await label('alice', 'quiet.html'), { enabled: false });
        const res = await get(APPS, '/alice/quiet.html');
        expect(res.status).toBe(200);
        expect(res.body, 'USE: the app still opens').toContain('app of alice: quiet.html');
        const csp = res.header('content-security-policy') ?? '';
        expect(csp).toMatch(/^sandbox [^;]*allow-scripts/);
        expect(csp).not.toContain('allow-same-origin');
        const support = res.body.indexOf('window.__AIMEAT_NO_FRAME_PAGE__=true;');
        expect(support, 'the storage stand-in runs before the app').toBeGreaterThan(-1);
        expect(support).toBeLessThan(res.body.indexOf('app of alice'));
        expect(await storage.listSubdomainSites(), 'switched off stays switched off').toHaveLength(1);
    });
});

describe('a label that reads as a node name (F-3543b5f2eb)', () => {
    it('is not assigned to a publisher\'s app, which opens under another label; an ordinary word is', async () => {
        for (const word of ['lоgin', 'раyments', 'аdmin', 'αimeat', 'wаllеt']) {
            const puny = domainToASCII(word);
            expect(puny, word).toMatch(/^xn--/);
            const got = await label('alice', `${puny}.html`);
            expect(got, `${word} (${puny})`).toBe(`alice-${puny}`);
        }
        for (const word of ['jääkalenteri', 'kahvila-ö', 'календарь', '日本', 'señal']) {
            const puny = domainToASCII(word);
            expect(await label('alice', `${puny}.html`), word).toBe(puny);
        }
    });
    it('an operator may still map one, and a plain label is never a lookalike', async () => {
        await publish('alice', 'shop.html');
        const puny = domainToASCII('lоgin');
        const made = await createSubdomainSite(storage, config, { subdomain: puny, target: 'alice/shop.html' }, OP);
        expect(made.ok).toBe(true);
        for (const plain of ['login2', 'l0gin', 'my-notes', 'xn--']) expect(looksLikeNodeName(plain, config)).toBe(false);
    });
});

describe('what runs on the node\'s own domain', () => {
    const apex = async (l: string) => { const r = await get(`${l}.${APEX}`); return r.status === 302 || r.status === 301 ? `${r.status} ${r.header('location')}` : r.status === 200 ? 'serves an app' : String(r.status); };

    it('an operator\'s redirect to an app does not become that app\'s address on the node\'s domain (coherence C2)', async () => {
        await publish('alice', 'team-calendar.html');
        const own = await label('alice', 'team-calendar.html');
        const made = await createSubdomainSite(storage, config, { subdomain: 'calendar', kind: 'redirect', target: `https://${own}.${APPS}/` }, OP);
        expect(made.ok).toBe(true);
        expect(await apex('calendar')).toBe(`301 https://${own}.${APPS}/`);
        await drop('alice', 'team-calendar.html');
        await publish('alice', 'team-calendar.html');
        const now = await label('alice', 'team-calendar.html');
        expect(await apex('calendar'), 'the address still leads to the app, on the app\'s own host').toBe(`302 https://calendar.${APPS}/`);
        const row = (await storage.getSubdomainSite('calendar'))!;
        expect(apexServesSite(row, 'calendar', config)).toBe(false);
        expect(now, 'the app keeps its own address, where its visitors\' storage is').toBe(own);
        expect((await get(`calendar.${APPS}`)).body).toContain('app of alice');
    });

    it('a transfer does not put the new owner\'s app on the node\'s domain; the operator can let it (lead)', async () => {
        await publish('alice', 'shop.html');
        expect((await createSubdomainSite(storage, config, { subdomain: 'store', target: 'alice/shop.html' }, OP)).ok).toBe(true);
        expect(await apex('store'), 'the operator chose this app of alice').toBe('serves an app');
        await publish('bob', 'shop.html');
        expect(await moveAppLabels(storage, 'alice/shop.html', 'bob/shop.html')).toBe(1);
        expect(await apex('store')).toBe(`302 https://store.${APPS}/`);
        expect((await get(`store.${APPS}`)).body, 'USE: the address keeps serving the app').toContain('app of bob');
        expect((await updateSubdomainSite(storage, config, 'store', { origin: 'operator' })).ok).toBe(true);
        expect(await apex('store')).toBe('serves an app');
    });

    it('USE: an operator\'s own mapping of an app stays through the sweep and a republish', async () => {
        await publish('alice', 'shop.html');
        await createSubdomainSite(storage, config, { subdomain: 'store', target: 'alice/shop.html' }, OP);
        await sweepHeldAppLabels(storage, config);
        await drop('alice', 'shop.html');
        await publish('alice', 'shop.html');
        expect(await apex('store')).toBe('serves an app');
    });
});

describe('an app\'s own domain whose label serves another app now (F-c2f9235fd1)', () => {
    const DOMAIN = 'calendar.example.com';
    const DOCS = ['/', '/llms.txt', '/robots.txt', '/manifest.webmanifest', '/terms'];

    it('answers not found on every document, signs nobody in to the other app, and serves its own app', async () => {
        const terms = { legal: { terms: { format: 'html', content: '<h1>Terms</h1>', updatedAt: '2026-12-01' } } };
        await publish('alice', 'calendar.html', terms);
        await publish('bob', 'casino.html', terms);
        const l = await label('alice', 'calendar.html');
        // The copy the process holds names the label the domain was added with.
        const served = { domain: DOMAIN, owner: 'alice', filename: 'calendar.html', label: l, primary: true, others: 'site' as const };
        setServedDomainsForTest([served]);
        for (const path of DOCS) expect((await get(DOMAIN, path)).status, `USE: ${path} of alice's app`).toBe(200);
        expect(await resolveAppOriginTarget(config, storage, `https://${DOMAIN}`)).toMatchObject({ ok: true, target: 'alice/calendar.html' });

        await storage.updateSubdomainSite(l, { target: 'bob/casino.html' });
        for (const path of DOCS) {
            const r = await get(DOMAIN, path);
            expect(`${path} ${r.status}`).toBe(`${path} 404`);
            expect(r.body).not.toContain('casino');
        }
        expect(await resolveAppOriginTarget(config, storage, `https://${DOMAIN}`)).toMatchObject({ ok: false });
        expect((await get(`${l}.${APPS}`)).body, 'the label itself serves what the operator chose').toContain('app of bob');
    });

    it('the operator\'s change is read at once: the domain is no longer served by the old label', async () => {
        await publish('alice', 'calendar.html');
        await publish('bob', 'casino.html');
        const l = await label('alice', 'calendar.html');
        setServedDomainsForTest([{ domain: DOMAIN, owner: 'alice', filename: 'calendar.html', label: l, primary: true, others: 'site' }]);
        expect((await updateSubdomainSite(storage, config, l, { target: 'bob/casino.html' })).ok).toBe(true);
        // No domain row in this storage, so the copy read again is empty: the change was followed.
        expect((await get(DOMAIN)).body).toBe('nothing');
    });

    it('a draft link on an own domain opens the draft origin of the app host, not itself again', async () => {
        await publish('alice', 'calendar.html');
        const l = await label('alice', 'calendar.html');
        setServedDomainsForTest([{ domain: DOMAIN, owner: 'alice', filename: 'calendar.html', label: l, primary: true, others: 'site' }]);
        const r = await get(DOMAIN, '/?preview=abc');
        expect(`${r.status} ${r.header('location')}`).toBe(`302 https://${l}--draft.${APPS}/?preview=abc`);
    });
});
