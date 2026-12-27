/**
 * @file portfolio-settings-in-force.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The welcome page when its settings and its files are stored under more than one identity
 *   of its owner: the account, from before the first agent, and an agent, after it.
 *
 *   - What the settings page says is what the address serves: a page that is switched off or limited
 *     after the first agent came is off or limited for everybody, and stays so when the agent is removed.
 *   - A new welcome mat keeps who may open the page.
 *   - The permission to read the owner's memory goes to the bytes a trusted writer wrote. A page another
 *     writer stored at that moment, and a page a delete uncovers, waits for the owner.
 * @usage pnpm exec vitest run test/unit/portfolio-settings-in-force.test.ts
 *   - A page its owner closed stays closed when another record is written after it with the older switch in it.
 * @version-history
 *   v1.1.0 — 2026-12-26 — A copied setting is no newer choice, and a newer record of the owner stays.
 *   v1.0.0 — 2026-12-26 — Initial (security review U9: F-b7f4a7f168, F-e3153e9efa, F-667caf9c3b, F-9a98781fdf).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portfolioRouter } from '../../src/routes/portfolio.js';
import { homeRouter } from '../../src/routes/home.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { configInForce, mergePortfolioConfig, PORTFOLIO_CONFIG_KEY, portfolioSwitchState } from '../../src/services/portfolio-record/config.js';
import { listPublishedMembers } from '../../src/services/portfolio/members.js';
import { portfolioMemoryWriteGate } from '../../src/services/portfolio/memory-gate.js';
import { portfolioReadHold } from '../../src/services/portfolio/read-hold.js';
import { markExistingPortfolioPagesOnce } from '../../src/services/portfolio/read-hold-keep.js';
import { ghiiOf, gaiiOf, NODE_ID, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const html = (word: string) => `<!doctype html><html><head><title>${word}</title></head><body><h1>${word}</h1><p>This is my page.</p></body></html>`;
const FULL = ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'publish:public'];
const NO_MEMORY = ['memory:write', 'storage:read', 'storage:write'];
let node: ProvenanceUnitNode;

beforeAll(async () => {
    node = await provenanceUnitNode((config, storage) => [portfolioRouter(config, storage), homeRouter(config, storage), memoryRouter(config, storage), storageFilesRouter(config, storage)], { publishGate: 'off' });
    // As a started node: a page with no record is one written since, and it waits.
    await markExistingPortfolioPagesOnce(node.storage, node.config);
}, 60_000);
afterAll(async () => { await node.close(); });

const settings = (token: string, body: Record<string, unknown>) => node.call('/v1/portfolio/config', { method: 'PUT', token, body });
const shown = async (token: string) => (await node.call('/v1/portfolio/config', { token })).body.data;
/** What a visitor with no account gets at the page's address. */
const visitor = async (owner: string) => (await node.call(`/v1/portfolio/data/${owner}`)).status;
const tick = () => new Promise((r) => { setTimeout(r, 5); });

/** A page made and switched on before the first agent, and an agent after it. */
async function lateAgent(owner: string): Promise<{ token: string; agent: string }> {
    const token = await node.owner(owner);
    expect((await node.call('/v1/portfolio/upload', { method: 'PUT', token, body: { html: html(owner), enable: true } })).status).toBe(200);
    expect(await visitor(owner)).toBe(200);
    await tick();
    const agent = await node.agent('helper', owner, FULL);
    await tick();
    return { token, agent };
}

describe('a page made before the first agent', () => {
    it('is off for everybody once its owner switches it off', async () => {
        const { token } = await lateAgent('alice');
        expect((await settings(token, { enabled: false })).status).toBe(200);
        expect((await shown(token)).config.enabled).toBe(false);
        expect(await visitor('alice')).toBe(404);
        expect((await listPublishedMembers(node.storage)).map(m => m.username)).not.toContain('alice');
    });

    it('stays off when the agent under which the switch-off is stored is removed', async () => {
        await node.storage.deleteAgent(gaiiOf('helper', 'alice'));
        expect(await visitor('alice')).toBe(404);
    });

    it('is limited for everybody once its owner limits it, and stays on', async () => {
        const { token } = await lateAgent('bob');
        expect((await settings(token, { access: 'signed-in' })).status).toBe(200);
        expect(await shown(token)).toMatchObject({ access: 'signed-in', config: { enabled: true } });
        expect(await visitor('bob')).toBe(401);
        expect((await node.call('/v1/portfolio/data/bob', { token })).status).toBe(200);
    });

    it('opens again when the owner opens it, and keeps every other setting', async () => {
        const token = (await node.owner('bea'));
        await settings(token, { enabled: true, access: 'signed-in', title: 'Bea' });
        await tick();
        await node.agent('helper', 'bea', FULL);
        expect(await visitor('bea')).toBe(401);
        expect((await settings(token, { access: 'anyone' })).status).toBe(200);
        expect(await visitor('bea')).toBe(200);
        expect((await shown(token)).config).toMatchObject({ enabled: true, title: 'Bea' });
    });

    it('with no change after the agent is served as before', async () => {
        const { token } = await lateAgent('carol');
        expect(await visitor('carol')).toBe(200);
        expect((await shown(token)).config.enabled).toBe(true);
    });

    it('two records from before this rule: the newer switch-off counts, and an unnamed field hides nothing', async () => {
        const { token } = await lateAgent('dave');
        const at = (ms: number) => new Date(Date.now() + ms).toISOString();
        const put = (value: Record<string, unknown>, ms: number) => node.storage.setMemory({
            key: PORTFOLIO_CONFIG_KEY, ownerGaii: gaiiOf('helper', 'dave'), value, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at(0), updatedAt: at(ms),
        } as never);
        await put({ title: 'Only a title' }, 10);
        expect(await visitor('dave')).toBe(200);
        await put({ enabled: false }, 20);
        expect(await visitor('dave')).toBe(404);
        expect((await shown(token)).config.enabled).toBe(false);
    });

    it('a publish by an AI does not switch on a page its owner switched off before the agent came', async () => {
        const token = await node.owner('erin');
        await settings(token, { enabled: false });
        await tick();
        const agent = await node.agent('helper', 'erin', FULL);
        const up = await node.call('/v1/portfolio/upload', { method: 'PUT', token: agent, body: { html: html('erin'), enable: true, access: 'anyone' } });
        expect(up.body.data).toMatchObject({ uploaded: true, served: false });
        expect(await visitor('erin')).toBe(404);
    });

    it('a new welcome mat keeps who may open the page', async () => {
        const token = await node.owner('fay');
        const mat = () => node.call('/v1/home/welcome-mat', { method: 'POST', token, body: { paste: html('fay') } });
        expect((await mat()).status).toBe(200);
        await settings(token, { access: 'signed-in' });
        await tick();
        await node.agent('helper', 'fay', FULL);
        expect((await mat()).status).toBe(200);
        expect((await shown(token)).access).toBe('signed-in');
        expect(await visitor('fay')).toBe(401);
    });
});

describe('a page its owner closed in the account\'s own settings record', () => {
    const close = async (token: string) => {
        const r = await node.call('/v1/memory', { method: 'POST', token, body: { key: PORTFOLIO_CONFIG_KEY, value: { enabled: false }, visibility: 'owner' } });
        expect([200, 201]).toContain(r.status);
    };
    const retitle = async (agent: string) =>
        expect((await node.call(`/v1/memory/${PORTFOLIO_CONFIG_KEY}`, { method: 'PATCH', token: agent, body: { patch: { title: 'Two' } } })).status).toBe(200);
    /** After a title saved on the settings page, which is stored under the agent. */
    async function titled(owner: string, saved: Record<string, unknown> = { title: 'One' }) {
        const both = await lateAgent(owner);
        expect((await settings(both.token, saved)).status).toBe(200);
        expect(await visitor(owner)).toBe(200);
        await tick();
        return both;
    }

    it('stays closed when the agent then changes only the title, wherever the switch was set', async () => {
        for (const [owner, saved] of [['lea', { title: 'One' }], ['max', { title: 'One', enabled: true }]] as const) {
            const { token, agent } = await titled(owner, saved);
            await close(token);
            expect(await visitor(owner), owner).toBe(404);
            await tick();
            await retitle(agent);
            expect(await visitor(owner), owner).toBe(404);
            expect((await shown(token)).config, owner).toEqual(expect.objectContaining({ enabled: false, title: 'Two' }));
        }
    });

    it('stays closed when the owner closes it while a title is saved', async () => {
        const { token } = await titled('nea');
        const real = node.storage.setMemoryIfVersion;
        let closed = false;
        node.storage.setMemoryIfVersion = async (rec, version) => {
            const done = await real.call(node.storage, rec, version);
            // Right after the settings write landed in the agent's record.
            if (!closed && rec.key === PORTFOLIO_CONFIG_KEY && rec.ownerGaii === gaiiOf('helper', 'nea')) {
                closed = true;
                await tick();
                await close(token);
            }
            return done;
        };
        try { expect((await settings(token, { title: 'Two' })).status).toBe(200); } finally { node.storage.setMemoryIfVersion = real; }
        expect(closed).toBe(true);
        expect(await visitor('nea')).toBe(404);
        expect((await node.storage.getMemory(ghiiOf('nea'), PORTFOLIO_CONFIG_KEY))?.value).toEqual({ enabled: false });
    });

    it('opens when the agent opens it after that, and closes again from the settings page', async () => {
        const { token, agent } = await titled('ola');
        await close(token);
        await tick();
        // Written as a new value: the choice is the agent's own, made now.
        expect((await node.call('/v1/memory', { method: 'POST', token: agent, body: { key: PORTFOLIO_CONFIG_KEY, value: { enabled: true }, visibility: 'owner' } })).status).toBeLessThan(300);
        expect(await visitor('ola')).toBe(200);
        await tick();
        expect((await settings(token, { enabled: false })).status).toBe(200);
        expect(await visitor('ola')).toBe(404);
        await retitle(agent);
        expect(await visitor('ola')).toBe(404);
    });

    it('two settings writes at once keep both, and the page is closed', async () => {
        const { token } = await titled('pia');
        const all = await Promise.all([settings(token, { title: 'Three' }), settings(token, { enabled: false }), settings(token, { theme: 'dark' })]);
        expect(all.map(r => r.status)).toEqual([200, 200, 200]);
        expect(await visitor('pia')).toBe(404);
        expect((await shown(token)).config).toMatchObject({ title: 'Three', enabled: false, theme: 'dark' });
    });

    it('shows the settings and no times', async () => {
        const { token } = await titled('rae');
        expect(Object.keys((await shown(token)).config).sort()).toEqual(['enabled', 'source', 'title']);
    });
});

describe('a time that a writer puts in a settings record', () => {
    const record = async (value: Record<string, unknown>) => {
        await node.storage.deleteMemory(ghiiOf('sue'), PORTFOLIO_CONFIG_KEY);
        await mergePortfolioConfig(node.storage, ghiiOf('sue'), value);
        return structuredClone((await node.storage.getMemory(ghiiOf('sue'), PORTFOLIO_CONFIG_KEY))!);
    };

    it('is never later than the record, and holds only for the value it was written for', async () => {
        await node.owner('sue');
        const open = await record({ enabled: true });
        const at = Date.parse(open.updatedAt);
        const later = JSON.parse(JSON.stringify(open.value).replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '2099-01-01T00:00:00.000Z'));
        const closed = { value: { enabled: false }, updatedAt: new Date(at + 1000).toISOString() };
        expect(configInForce([{ ...open, value: later }, closed])).toEqual({ enabled: false });
        // The switch changed in the record itself, with its old time left beside it: a new choice.
        const changed = { value: { ...(open.value as object), enabled: false }, updatedAt: new Date(at + 1000).toISOString() };
        expect(configInForce([{ value: { enabled: true }, updatedAt: new Date(at + 500).toISOString() }, changed])).toEqual({ enabled: false });
    });
});

describe('the publish gate at a memory write of the settings', () => {
    it('stores all but the switch when the owner switched the page off under the account', async () => {
        await node.owner('gil');
        await node.agent('helper', 'gil', NO_MEMORY);
        const at = new Date().toISOString();
        await node.storage.setMemory({ key: PORTFOLIO_CONFIG_KEY, ownerGaii: ghiiOf('gil'), value: { enabled: false }, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
        const ctx = { storage: node.storage, config: { ...node.config, publishGate: 'agents' } as typeof node.config };
        const writer = { principal: gaiiOf('helper', 'gil'), targetGaii: gaiiOf('helper', 'gil'), roles: ['agent'], scopes: NO_MEMORY };
        const gate = await portfolioMemoryWriteGate(ctx, writer, PORTFOLIO_CONFIG_KEY, { enabled: true, title: 'T' });
        expect(gate).toMatchObject({ kind: 'ask', value: { title: 'T' }, change: { field: 'enabled', from: false, to: true } });
        expect((gate as { value: Record<string, unknown> }).value.enabled).toBeUndefined();
    });
});

describe('configInForce', () => {
    it('takes each field from the newest record that has it, and null is a value', () => {
        const row = (value: unknown, s: number) => ({ value, updatedAt: `2026-12-26T10:00:0${s}.000Z` });
        expect(configInForce([])).toBeNull();
        expect(configInForce([undefined, row('text', 1), row([1], 1)])).toBeNull();
        expect(configInForce([row({ access: null }, 3), row({ enabled: true, access: 'signed-in' }, 1)])).toEqual({ enabled: true, access: null });
        expect(configInForce([row({ enabled: true }, 1), row({ enabled: false }, 2)])).toEqual({ enabled: false });
        // The same moment: the order of the identities decides.
        expect(configInForce([row({ enabled: false }, 1), row({ enabled: true }, 1)])).toEqual({ enabled: false });
    });
});

describe('which page may read the owner\'s memory', () => {
    const upload = (token: string, word: string) => node.call('/v1/portfolio/upload', { method: 'PUT', token, body: { html: html(word) } });
    const store = (token: string, word: string) => node.call('/v1/storage', { method: 'POST', token, body: { key: 'portfolio/index.html', data: Buffer.from(html(word)).toString('base64'), mime_type: 'text/html', visibility: 'owner' } });
    const remove = (token: string) => node.call('/v1/storage/portfolio/index.html', { method: 'DELETE', token });
    const hold = (owner: string) => portfolioReadHold(node, owner);

    /** Two agents: the first may read memory, the second may only store files. The page is the first one's. */
    async function twoAgents(owner: string) {
        const token = await node.owner(owner);
        const reader = await node.agent('reader', owner, FULL);
        await tick();
        const scribe = await node.agent('scribe', owner, NO_MEMORY);
        expect((await upload(reader, `${owner} by the reader`)).status).toBe(200);
        expect(await hold(owner)).toBeNull();
        return { token, reader, scribe };
    }

    it('not the page that a trusted writer uncovers by a delete', async () => {
        const { reader, scribe } = await twoAgents('hal');
        expect((await store(scribe, 'hal by the scribe')).status).toBe(201);
        expect(await hold('hal')).toBeNull();
        expect((await remove(reader)).status).toBe(200);
        expect(await hold('hal')).toMatchObject({ request_id: expect.any(String) });
    });

    it('but the page that was allowed before and is uncovered again', async () => {
        const token = await node.owner('ida');
        expect((await store(token, 'ida by herself')).status).toBe(201);
        expect(await hold('ida')).toBeNull();
        const reader = await node.agent('reader', 'ida', FULL);
        expect((await upload(reader, 'ida by the reader')).status).toBe(200);
        expect((await remove(reader)).status).toBe(200);
        expect(await hold('ida')).toBeNull();
    });

    /** Right after the next page file is stored, another writer's page takes its place. */
    function replaceNextPageOf(gaii: string, word: string): void {
        const real = node.storage.createStorageFile;
        node.storage.createStorageFile = async (file) => {
            const stored = await real.call(node.storage, file);
            node.storage.createStorageFile = real;
            const data = Buffer.from(html(word));
            await node.storage.deleteStorageFile(gaii, 'portfolio/index.html');
            await real.call(node.storage, { ...file, ownerGaii: gaii, data, size: data.length });
            return stored;
        };
    }

    it('not a page that lands between a trusted write and its note', async () => {
        const { reader } = await twoAgents('jan');
        replaceNextPageOf(gaiiOf('reader', 'jan'), 'jan by somebody else');
        expect((await upload(reader, 'jan again')).status).toBe(200);
        expect(await hold('jan')).not.toBeNull();
    });

    it('not a page that lands while the owner accepts a welcome mat', async () => {
        const token = await node.owner('kim');
        replaceNextPageOf(ghiiOf('kim'), 'kim by somebody else');
        expect((await node.call('/v1/home/welcome-mat', { method: 'POST', token, body: { paste: html('kim') } })).status).toBe(200);
        expect(await hold('kim')).not.toBeNull();
        expect((await node.call('/v1/home/welcome-mat', { method: 'POST', token, body: { paste: html('kim') } })).status).toBe(200);
        expect(await hold('kim')).toBeNull();
        expect((await portfolioSwitchState(node.storage, 'kim', NODE_ID)).enabled).toBe(true);
    });
});
