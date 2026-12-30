/**
 * @file test/unit/install-report.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The version check's report and counts (services/node/install-report*.ts, install-tally.ts,
 *   update-view.ts): who is asked, what is sent at each level, that nothing in it names anybody, that a
 *   day is counted once and given back when it did not arrive, and what the counts and the
 *   recommendation say.
 * @version-history
 *   v1.1.0 — 2026-12-30 — A build's own version text stays here, a report refused with 429 still gets the
 *     version, only a known release is counted by name, one writer counts a burst, and the daily round
 *     has a delay of its own (security review portion 97).
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { releaseAdviceProblem } from '../../src/config/update-check.js';
import { startUpdateCheckRounds, UPDATE_CHECK_ROUND_MS } from '../../src/server-bootstrap/update-check-round.js';
import { basicReport, parseReport, recommendationFor, sizeClass, type InstallReport } from '../../src/services/node/install-report.js';
import { claimDailyReport, lastReport } from '../../src/services/node/install-report-daily.js';
import { countReport, countsReports, installTally } from '../../src/services/node/install-tally.js';
import { publishedRelease } from '../../src/services/node/published-release.js';
import { asksRegistry, tellsWhom } from '../../src/services/node/update-check.js';
import { answerReport, checkAndReport, nodeUpdateView } from '../../src/services/node/update-view.js';
import type { Storage } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { setOutboundRequestSigner } from '../../src/utils/url-validator.js';
import { getSoftwareVersion } from '../../src/utils/version.js';

/** The version text this node's package.json has; null: the real one. */
const own = vi.hoisted(() => ({ version: null as string | null }));
vi.mock('../../src/utils/version.js', async (original) => {
    const real = await original<typeof import('../../src/utils/version.js')>();
    return { ...real, getSoftwareVersion: () => own.version ?? real.getSoftwareVersion() };
});

const DAY = 24 * 60 * 60 * 1000;
const asked: Array<{ method: string; url: string; body: any }> = [];
let status = 200;
/** The status of the answer to a report; null: the same as every other answer. */
let postStatus: number | null = null;
/** What the package registry at `<server>/registry-*` holds. */
const registry = { latest: '5.0.0', versions: ['5.0.0'] };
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
            // No kept connection: one that this server closes between two tests would fail the next request.
            res.writeHead(req.method === 'POST' ? postStatus ?? status : status, { 'content-type': 'application/json', connection: 'close' });
            res.end(JSON.stringify(!req.url!.startsWith('/registry-') ? { ok: true, data: answer }
                : req.url!.endsWith('/aimeat/latest') ? { version: registry.latest }
                : req.url!.endsWith('/aimeat') ? { time: Object.fromEntries(registry.versions.map(v => [v, '2026-12-28T00:00:00.000Z'])) } : {}));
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
    postStatus = null;
    own.version = null;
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

describe('a build with a version text of its own', () => {
    it('reports the three numbers and that there is a pre-release part, and a build part not at all', () => {
        for (const [text, said] of [['5.0.0', '5.0.0'], ['5.0.0-acmebank.2', '5.0.0-pre'], ['5.0.0+acmebank.2', '5.0.0'], ['5.0.0+acme-bank', '5.0.0'], ['5.0.0-acmebank+7', '5.0.0-pre'], ['acmebank', '0.0.0']]) {
            own.version = text;
            const sent = basicReport(config(), 'source');
            expect(sent.version, text).toBe(said);
            expect(parseReport(sent)?.version, text).toBe(said);
        }
    });
    it('says the earlier version in the same form, and names no update between two builds of one version', async () => {
        const monday = Date.parse('2026-12-28T09:00:00Z');
        own.version = '5.0.0-acmebank.2';
        await claimDailyReport(storage, config(), 'source', monday);
        own.version = '5.0.0-acmebank.3';
        expect((await claimDailyReport(storage, config(), 'source', monday + DAY))?.report).not.toHaveProperty('updated_from');
        own.version = '5.0.1';
        const next = await claimDailyReport(storage, config(), 'source', monday + 2 * DAY);
        expect(next?.report).toMatchObject({ version: '5.0.1', updated_from: '5.0.0-pre' });
        expect(JSON.stringify(next?.report)).not.toContain('acmebank');
    });
    it('gets the notice of a newer version, and is counted as a pre-release', async () => {
        own.version = '5.0.0+acmebank.2';
        answer = { published: { version: '5.0.1' }, running: { version: '5.0.1' } };
        expect(await checkAndReport(storage, config())).toMatchObject({ latest: '5.0.1', updateAvailable: true, current: '5.0.0+acmebank.2' });
        own.version = '5.0.0-acmebank.2';
        await countReport(storage, config(), { ...parseReport(basicReport(config(), 'source'))!, first: ['day'] });
        expect((await installTally(storage, config(), undefined, undefined, Date.now() + DAY)).setup.version).toEqual({ '5.0.0 (pre-release)': 1 });
    });
});

describe('a report refused because the address has sent too many', () => {
    it('the same check gets the version without it, and the report goes at the next round, as the first', async () => {
        postStatus = 429;
        answer = { published: { version: '999.0.0' }, running: { version: '998.0.0' } };
        const s = await checkAndReport(storage, config());
        expect(asked.slice(0, 2).map(a => `${a.method} ${a.url}`)).toEqual(['POST /v1/releases/check', 'GET /v1/releases/latest']);
        expect(asked[1].body).toBeNull();
        expect(s).toMatchObject({ latest: '999.0.0', updateAvailable: true, sourceRunning: '998.0.0', error: null });
        expect(await lastReport(storage, config())).toBeNull();
        postStatus = null;
        asked.length = 0;
        await checkAndReport(storage, config());
        expect(asked[0]).toMatchObject({ method: 'POST', body: { first: ['day', 'week', 'month', 'ever'] } });
    });
});

describe('the daily round', () => {
    afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
    it('asks at start at once, and each day after a delay of its own, at most half an hour', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'clearInterval', 'clearTimeout'] });
        vi.spyOn(Math, 'random').mockReturnValue(0.99);
        const reads = vi.spyOn(storage, 'getMemory').mockImplementation(async () => { throw new Error('counted, not read'); });
        // A round reads the day's record first, so a read is a round; no request leaves with the stand-in down.
        status = 503;
        const timer = startUpdateCheckRounds(storage, config());
        expect(reads).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(UPDATE_CHECK_ROUND_MS);
        expect(reads).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(30 * 60 * 1000);
        expect(reads).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(UPDATE_CHECK_ROUND_MS);
        expect(reads).toHaveBeenCalledTimes(3);
        clearInterval(timer);
    });
});

describe('the counts of the node others ask', () => {
    const central = (name: string) => config({ updateCheckNode: '', updateCheckSource: `${node}/registry-${name}` });
    const say = (c: AimeatConfig, over: Record<string, unknown>) => answerReport(storage, c, { version: '5.0.0', node_js: 24, mode: 'standard', first: ['day'], ...over });
    const counted = async (c: AimeatConfig, n: number) => {
        await vi.waitFor(async () => expect((await installTally(storage, c)).days[0]?.reports).toBe(n), { timeout: 30_000, interval: 20 });
        return installTally(storage, c, undefined, undefined, Date.now() + DAY);
    };

    it('name a release this server knows, and invented versions take no place from it', async () => {
        const c = central('known');
        Object.assign(registry, { latest: '5.0.2', versions: ['4.9.0', '5.0.0', '5.0.1', '5.0.2'] });
        for (let i = 0; i < 230; i++) await say(c, { version: `5.${i + 1}.7`, updated_from: `5.${i + 1}.6` });
        await say(c, {});
        await say(c, { version: '5.0.2', updated_from: '5.0.1' });
        await say(c, { version: '5.0.1-pre' });
        const t = await counted(c, 233);
        expect(t.setup.version).toEqual({ other: 230, '5.0.0': 1, '5.0.2': 1, '5.0.1 (pre-release)': 1 });
        expect(t.updated).toEqual({ 'other → other': 230, '5.0.1 → 5.0.2': 1 });
        // The list of releases is read once, however many reports there are.
        expect(asked.filter(a => a.url === '/registry-known/aimeat').length).toBeLessThanOrEqual(2);
        expect(asked.length).toBeLessThan(10);
    });
    it('name a new release once this server has learned of it', async () => {
        const c = central('new');
        Object.assign(registry, { latest: '5.0.0', versions: ['5.0.0'] });
        await say(c, { version: '5.1.0' });
        expect((await counted(c, 1)).setup.version).toEqual({ other: 1 });
        Object.assign(registry, { latest: '5.1.1', versions: ['5.0.0', '5.1.0', '5.1.1'] });
        await publishedRelease(c.updateCheckSource, { refresh: true });
        await say(c, { version: '5.1.0', updated_from: '5.0.0' });
        await say(c, { version: '5.1.1' });
        const t = await counted(c, 3);
        expect(t.setup.version).toEqual({ other: 1, '5.1.0': 1, '5.1.1': 1 });
        expect(t.updated).toEqual({ '5.0.0 → 5.1.0': 1 });
    });
    it('name the version this server runs when the registry cannot be read', async () => {
        status = 503;
        const c = central('down');
        own.version = '5.3.0';
        await say(c, { version: '5.3.0' });
        expect((await counted(c, 1)).setup.version).toEqual({ '5.3.0': 1 });
    });
    it('hold every report of a burst, in a few writes', async () => {
        const c = central('burst');
        Object.assign(registry, { latest: '5.0.0', versions: ['5.0.0'] });
        const writes = [vi.spyOn(storage, 'setMemoryIfVersion'), vi.spyOn(storage, 'createMemoryIfAbsent')];
        const use = { accounts: '1', agents: '1', features: [], tools: { aimeat_memory_write: '2-9' }, failed: {} };
        await Promise.all([...Array(100).keys()].map(() => say(c, { use })));
        const t = await counted(c, 100);
        expect(t.setup.version).toEqual({ '5.0.0': 100 });
        expect(t.tools).toEqual([{ tool: 'aimeat_memory_write', reports: 100, calls_at_least: 200, failed_reports: 0 }]);
        expect(writes[0].mock.calls.length + writes[1].mock.calls.length).toBeLessThanOrEqual(5);
        // The writer starts again for a report that comes later.
        await say(c, {});
        await counted(c, 101);
        vi.restoreAllMocks();
    });
    it('take no report that is not the first of the day', async () => {
        const c = central('burst');
        await say(c, { version: '5.0.0-pre', first: undefined });
        await say(c, {});
        expect((await counted(c, 1)).setup.version).toEqual({ '5.0.0': 1 });
    });
});

it('a size class and a recommendation list are checked', () => {
    expect([0, 1, 9, 10, 999, 1000].map(sizeClass)).toEqual(['0', '1', '2-9', '10-99', '100-999', '1000+']);
    expect(releaseAdviceProblem([{ below: '5.0.1', text: { en: 'Update.' } }])).toBeNull();
    for (const bad of ['x', [{ below: 'new', text: { en: 'a' } }], [{ below: '5.0.1', text: { fi: 'a' } }], [{ below: '5.0.1', text: { en: 'a'.repeat(501) } }]]) expect(releaseAdviceProblem(bad)).toBeTruthy();
});
