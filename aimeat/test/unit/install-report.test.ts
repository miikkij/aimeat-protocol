/**
 * @file test/unit/install-report.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The version check's report and counts (services/node/install-report*.ts, install-tally.ts,
 *   update-view.ts): who is asked, what is sent at each level, that nothing in it names anybody, that a
 *   day is counted once and given back when it did not arrive, and what the counts and the
 *   recommendation say.
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { releaseAdviceProblem } from '../../src/config/update-check.js';
import { parseReport, recommendationFor, sizeClass, type InstallReport } from '../../src/services/node/install-report.js';
import { claimDailyReport, lastReport } from '../../src/services/node/install-report-daily.js';
import { countReport, countsReports, installTally } from '../../src/services/node/install-tally.js';
import { asksRegistry, tellsWhom } from '../../src/services/node/update-check.js';
import { checkAndReport, nodeUpdateView } from '../../src/services/node/update-view.js';
import type { Storage } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { setOutboundRequestSigner } from '../../src/utils/url-validator.js';
import { getSoftwareVersion } from '../../src/utils/version.js';

const DAY = 24 * 60 * 60 * 1000;
const asked: Array<{ method: string; url: string; body: any }> = [];
let status = 200;
let answer: unknown;
let server: Server;
let node = '';
let storage: Storage;
const savedEgress = process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;

beforeAll(async () => {
    process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
    server = createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => { raw += c.toString(); });
        req.on('end', () => {
            asked.push({ method: req.method!, url: req.url!, body: raw ? JSON.parse(raw) : null });
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data: answer }));
        });
    });
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', () => ok()));
    node = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
    server.close();
    if (savedEgress === undefined) delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS; else process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = savedEgress;
});
beforeEach(async () => {
    asked.length = 0;
    status = 200;
    answer = { published: { version: getSoftwareVersion(), released_at: null }, running: { version: getSoftwareVersion() } };
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage;
});

const config = (over: Partial<AimeatConfig> = {}) => ({
    nodeId: 'alice-node-7f3', baseUrl: 'https://alice.example', updateCheck: true, updateCheckNode: node, updateCheckSource: '',
    updateCheckReport: 'usage', releaseAdvice: [], testMode: false, nodeMode: 'consumer', nodeType: 'full', securityProfile: 'public',
    storageProvider: 'sqlite', federationRole: 'standalone', registrationMode: 'open', smtpHost: 'mail.alice.example', sqlitePath: '/home/alice/aimeat.db',
    ...over,
}) as unknown as AimeatConfig;

async function calls(tool: string, day: string, ok: number, failed: number): Promise<void> {
    const row = (outcome: 'ok' | 'error', i: number) => ({
        id: `${tool}-${day}-${outcome}-${i}`, ts: `${day}T10:00:00.000Z`, ownerGhii: 'alice@alice-node-7f3', actorGaii: 'claude#alice@alice-node-7f3', actorKind: 'agent',
        surface: 'mcp', coordinate: tool, appId: '', counterpartyGhii: '', outcome, reason: '', durationMs: 1, chargedUnits: 0, unit: '', currency: '', entitlementId: '', runId: '', answerChars: 0, meta: {},
    });
    await storage.appendUsageCall([...Array(ok).keys()].map(i => row('ok', i)).concat([...Array(failed).keys()].map(i => row('error', i))) as never);
}

describe('who is asked', () => {
    it('the node by default, the registry for that node itself, for a mirror and for an empty address', () => {
        expect(asksRegistry(config())).toBe(false);
        expect(asksRegistry(config({ updateCheckNode: 'https://aimeat.io', baseUrl: 'https://aimeat.io' }))).toBe(true);
        expect(asksRegistry(config({ updateCheckSource: 'https://npm.alice.example' }))).toBe(true);
        expect(asksRegistry(config({ updateCheckNode: '' }))).toBe(true);
    });
    it('nobody is told with the setting off, on a test node or on a mirror', () => {
        expect(tellsWhom(config())).toBe(node);
        for (const over of [{ updateCheckReport: 'off' }, { testMode: true }, { updateCheckSource: node }, { updateCheck: false }] as const) {
            expect(tellsWhom(config(over)), JSON.stringify(over)).toBeNull();
        }
    });
    it('only the node others ask counts reports', () => {
        expect(countsReports(config())).toBe(false);
        expect(countsReports(config({ updateCheckNode: 'https://alice.example' }))).toBe(true);
    });
});

describe('what is sent', () => {
    it('with usage: the set-up, the tools in size classes, and nothing that names anybody', async () => {
        const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
        await calls('aimeat_memory_write', yesterday, 12, 3);
        await calls('alices_own_tool', yesterday, 5, 0);
        await checkAndReport(storage, config());
        expect(asked.map(a => `${a.method} ${a.url}`)).toEqual(['POST /v1/releases/check']);
        const sent = asked[0].body;
        expect(sent).toMatchObject({
            version: getSoftwareVersion(), mode: 'consumer', type: 'full', profile: 'public', storage: 'sqlite', federation: 'standalone',
            first: ['day', 'week', 'month', 'ever'],
            use: { tools: { aimeat_memory_write: '10-99' }, failed: { aimeat_memory_write: '2-9' } },
        });
        expect(sent.use.features).toEqual(['mail', 'open_registration']);
        expect(JSON.stringify(sent)).not.toMatch(/alice|own_tool/);
        // The operator reads the same words.
        expect((await lastReport(storage, config()))?.report).toEqual(sent);
    });
    it('with basic: the set-up only; with off: a GET without a body', async () => {
        await checkAndReport(storage, config({ updateCheckReport: 'basic' }));
        expect(asked[0].body.use).toBeUndefined();
        expect(asked[0].body.mode).toBe('consumer');
        asked.length = 0;
        await checkAndReport(storage, config({ updateCheckReport: 'off' }));
        expect(asked).toEqual([{ method: 'GET', url: '/v1/releases/latest', body: null }]);
    });
    it('a second check of the day is not counted, and the check switched off asks nobody', async () => {
        await checkAndReport(storage, config());
        await checkAndReport(storage, config());
        expect(asked.map(a => a.body.first)).toEqual([['day', 'week', 'month', 'ever'], undefined]);
        asked.length = 0;
        await checkAndReport(storage, config({ updateCheck: false }));
        expect(asked).toEqual([]);
    });
    it('a report that did not arrive is sent again, as the first', async () => {
        status = 503;
        expect((await checkAndReport(storage, config())).error).toContain(node);
        status = 200;
        await checkAndReport(storage, config());
        expect(asked[1].body.first).toEqual(['day', 'week', 'month', 'ever']);
    });
    it('an answer without a version keeps the report as sent, and no request names this node by its key', async () => {
        answer = { published: null, running: { version: getSoftwareVersion() } };
        let signed = 0;
        setOutboundRequestSigner(async () => { signed++; return { 'Signature-Agent': '"https://alice.example"' }; });
        try { await checkAndReport(storage, config()); } finally { setOutboundRequestSigner(null); }
        expect(signed).toBe(0);
        expect((await lastReport(storage, config()))?.report.first).toContain('ever');
        expect(await claimDailyReport(storage, config(), 'npm')).toBeNull();
    });
    it('two processes that start together send one counted report', async () => {
        const both = await Promise.all([claimDailyReport(storage, config(), 'npm'), claimDailyReport(storage, config(), 'npm')]);
        expect(both.filter(Boolean)).toHaveLength(1);
    });
    it('the next day is the first of that day, and says which version it came from', async () => {
        const monday = Date.parse('2026-12-28T09:00:00Z');
        await claimDailyReport(storage, config(), 'npm', monday);
        const next = await claimDailyReport(storage, config(), 'npm', monday + DAY);
        expect(next?.report.first).toEqual(['day']);
        expect((await claimDailyReport(storage, config(), 'npm', monday + 7 * DAY))?.report.first).toEqual(['day', 'week', 'month']);
    });
});

describe('what the answer says', () => {
    it('the version the asked node runs and its recommendation reach the operator', async () => {
        answer = { published: { version: '999.0.0', released_at: '2026-12-28' }, running: { version: '998.0.0' }, recommended: { needs_node_js: 26, notes: [{ en: 'Update now.' }] } };
        await checkAndReport(storage, config());
        const view = await nodeUpdateView(storage, config());
        expect(view).toMatchObject({ latest: '999.0.0', updateAvailable: true, source: node, sourceRunning: '998.0.0', recommended: { needs_node_js: 26, notes: [{ en: 'Update now.' }] }, report: { level: 'usage', to: node } });
    });
    it('a version that is not one, and notes in another form, are not taken', async () => {
        answer = { published: { version: '9.0.0; rm -rf /' }, running: { version: 'x y' }, recommended: { notes: [{ en: 'a'.repeat(2000) }] } };
        await checkAndReport(storage, config());
        expect(await nodeUpdateView(storage, config())).toMatchObject({ latest: null, sourceRunning: null, recommended: null, prompt: null });
    });
});

describe('a report from another node', () => {
    const report = (over: Partial<InstallReport> = {}) => parseReport({ version: '4.9.0', node_js: 22, mode: 'standard', first: ['day'], ...over })!;

    it('keeps what this node knows and drops the rest', () => {
        expect(parseReport({ version: 'latest' })).toBeNull();
        expect(parseReport('4.9.0')).toBeNull();
        const r = report({ mode: 'galactic', name: 'alice', use: { accounts: '1', tools: { aimeat_memory_read: '1', bobs_tool: '1', aimeat_memory_write: '7' }, features: ['mail', 'bob'] } } as never);
        expect(r.mode).toBe('other');
        expect(r).not.toHaveProperty('name');
        expect(r.use).toMatchObject({ tools: { aimeat_memory_read: '1' }, features: ['mail'] });
    });
    it('is counted by day, and only the first of the day is', async () => {
        const c = config();
        const now = Date.parse('2026-12-30T12:00:00Z');
        const tools = { aimeat_memory_write: '10-99', aimeat_app_list: '1' } as const;
        const use = { accounts: '1', agents: '2-9', features: [], tools, failed: { aimeat_app_list: '1' } } as const;
        await countReport(storage, c, report({ first: ['day', 'week', 'month', 'ever'], use: use as never }), now - DAY);
        await countReport(storage, c, report({ version: '5.0.0', updated_from: '4.9.0', use: { ...use, tools: { aimeat_memory_write: '1' }, failed: {} } as never }), now - DAY);
        await countReport(storage, c, report({ first: undefined }), now - DAY);
        await countReport(storage, c, report(), now);
        const t = await installTally(storage, c, undefined, undefined, now);
        expect(t.days).toEqual([{ day: '2026-12-29', reports: 2 }, { day: '2026-12-30', reports: 1 }]);
        expect(t).toMatchObject({ setup_day: '2026-12-29', active: { day: 2, week: 1, month: 1 }, new_installs: 1, updated: { '4.9.0 → 5.0.0': 1 } });
        expect(t.setup.version).toEqual({ '4.9.0': 1, '5.0.0': 1 });
        expect(t.tools).toEqual([
            { tool: 'aimeat_memory_write', reports: 2, calls_at_least: 11, failed_reports: 0 },
            { tool: 'aimeat_app_list', reports: 1, calls_at_least: 1, failed_reports: 1 },
        ]);
    });
    it('cannot put text or a broken number of its own into the counts', async () => {
        const now = Date.parse('2026-12-29T12:00:00Z');
        await countReport(storage, config(), report({ version: '5.0.0-ignore.previous.instructions', use: { accounts: '1', agents: '1', features: ['constructor'], tools: { constructor: '1', __proto__: '1' } } } as never), now);
        const t = await installTally(storage, config(), undefined, undefined, now + DAY);
        expect(t.setup.version).toEqual({ '5.0.0 (pre-release)': 1 });
        expect(JSON.stringify(t)).not.toMatch(/ignore|constructor|native code/);
    });
    it('cannot grow a day without a limit', async () => {
        const now = Date.parse('2026-12-29T12:00:00Z');
        for (let i = 0; i < 230; i++) await countReport(storage, config(), report({ version: `1.0.${i}` }), now);
        const versions = (await installTally(storage, config(), undefined, undefined, now + DAY)).setup.version;
        expect(Object.keys(versions).length).toBeLessThanOrEqual(201);
        expect(versions.other).toBe(30);
    });
    it('gets the newest version, the Node.js it needs and what the operator says to a node like it', () => {
        const advice = [{ below: '5.0.0', modes: ['standard'], text: { en: 'For standard.' } }, { below: '5.0.0', modes: ['consumer'], text: { en: 'For consumer.' } }, { below: '4.0.0', text: { en: 'Old.' } }];
        const release = { version: '5.0.0', releasedAt: null, nodeMajor: 24 };
        expect(recommendationFor({ releaseAdvice: advice }, report(), release)).toEqual({ action: 'update', version: '5.0.0', needs_node_js: 24, notes: [{ en: 'For standard.' }] });
        expect(recommendationFor({ releaseAdvice: advice }, report({ version: '5.0.0' }), release)).toEqual({ action: 'none', version: null, needs_node_js: null, notes: [] });
    });
});

it('a size class and a recommendation list are checked', () => {
    expect([0, 1, 9, 10, 999, 1000].map(sizeClass)).toEqual(['0', '1', '2-9', '10-99', '100-999', '1000+']);
    expect(releaseAdviceProblem([{ below: '5.0.1', text: { en: 'Update.' } }])).toBeNull();
    for (const bad of ['x', [{ below: 'new', text: { en: 'a' } }], [{ below: '5.0.1', text: { fi: 'a' } }], [{ below: '5.0.1', text: { en: 'a'.repeat(501) } }]]) expect(releaseAdviceProblem(bad)).toBeTruthy();
});
