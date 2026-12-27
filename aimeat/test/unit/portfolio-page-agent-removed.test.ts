/**
 * @file test/unit/portfolio-page-agent-removed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The welcome page when the agent it is stored under is removed (services/portfolio/one-page.ts):
 *   the account takes the present page over and it stays as open, as limited or as switched off as it was,
 *   and no earlier page of the account comes back, neither at a publish nor at a removal.
 * @usage pnpm exec vitest run test/unit/portfolio-page-agent-removed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U9).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portfolioRouter } from '../../src/routes/portfolio.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { PORTFOLIO_CONFIG_KEY, PORTFOLIO_HTML_KEY } from '../../src/services/portfolio-record/config.js';
import { portfolioReadHold } from '../../src/services/portfolio/read-hold.js';
import { markExistingPortfolioPagesOnce } from '../../src/services/portfolio/read-hold-keep.js';
import { gaiiOf, ghiiOf, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const html = (word: string) => `<!doctype html><html><head><title>${word}</title></head><body><h1>${word}</h1><p>This is my page.</p></body></html>`;
const FULL = ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'publish:public'];
const NO_MEMORY = ['memory:write', 'storage:read', 'storage:write', 'publish:public'];
let node: ProvenanceUnitNode;

beforeAll(async () => {
    node = await provenanceUnitNode((config, storage) => [portfolioRouter(config, storage), storageFilesRouter(config, storage)], { publishGate: 'off' });
    await markExistingPortfolioPagesOnce(node.storage, node.config);
}, 60_000);
afterAll(async () => { await node.close(); });

const tick = () => new Promise((r) => { setTimeout(r, 5); });
const publish = async (token: string, word: string, more: Record<string, unknown> = { enable: true }) => {
    expect((await node.call('/v1/portfolio/upload', { method: 'PUT', token, body: { html: html(word), ...more } })).status).toBe(200);
    await tick();
};
const settings = async (token: string, body: Record<string, unknown>) =>
    expect((await node.call('/v1/portfolio/config', { method: 'PUT', token, body })).status).toBe(200);
/** The page as `token`'s holder, or a visitor with no account, gets it: the status, or the page's words. */
const seen = async (owner: string, token?: string) => {
    const r = await node.call(`/v1/portfolio/data/${owner}`, { token });
    return r.status === 200 ? /<h1>(.*?)<\/h1>/.exec(r.body.data.portfolio_html ?? '')?.[1] ?? 'no page' : r.status;
};
const remove = async (name: string, owner: string) =>
    expect(await removeAgent({ storage: node.storage, config: node.config, closeMcpSessions: () => 0 }, { owner, principal: owner, ownerInPerson: true }, name)).toMatchObject({ ok: true });
const fileOf = (gaii: string) => node.storage.getStorageFileMeta(gaii, PORTFOLIO_HTML_KEY);
/** A page file of an identity from before a publish removed the earlier ones. */
const earlier = (gaii: string, word: string) => {
    const data = Buffer.from(html(word));
    return node.storage.createStorageFile({ key: PORTFOLIO_HTML_KEY, ownerGaii: gaii, visibility: 'owner', mimeType: 'text/html', size: data.length, data, createdAt: '2026-12-01T00:00:00.000Z' });
};

describe('the agent the page is stored under is removed', () => {
    it('the page stays open under the account, the same file with its time and its record', async () => {
        const token = await node.owner('alice');
        await publish(await node.agent('helper', 'alice', FULL), 'alice now');
        await settings(token, { title: 'Alice' });
        const before = await fileOf(gaiiOf('helper', 'alice'));
        expect(before?.aiProvenanceId).toEqual(expect.any(String));
        await remove('helper', 'alice');
        expect(await seen('alice')).toBe('alice now');
        expect(await fileOf(ghiiOf('alice'))).toMatchObject({ createdAt: before!.createdAt, aiProvenanceId: before!.aiProvenanceId, visibility: 'owner' });
        expect((await node.call('/v1/portfolio/config', { token })).body.data).toMatchObject({ config: { enabled: true, title: 'Alice' }, html: { stored_at: before!.createdAt } });
    });

    it('a limited page stays limited, and a switched-off page stays off', async () => {
        const bob = await node.owner('bob');
        await publish(await node.agent('helper', 'bob', FULL), 'bob now');
        await settings(bob, { access: 'signed-in' });
        await remove('helper', 'bob');
        expect(await seen('bob')).toBe(401);
        expect(await seen('bob', bob)).toBe('bob now');

        const carol = await node.owner('carol');
        await publish(await node.agent('helper', 'carol', FULL), 'carol now');
        await settings(carol, { enabled: false });
        await remove('helper', 'carol');
        expect(await seen('carol')).toBe(404);
        await settings(carol, { enabled: true });
        expect(await seen('carol')).toBe('carol now');
    });

    it('an earlier page of the account or of another agent does not come back', async () => {
        await node.owner('dave');
        const first = await node.agent('first', 'dave', FULL);
        await tick();
        await node.agent('second', 'dave', FULL);
        await publish(first, 'dave now');
        await earlier(ghiiOf('dave'), 'dave before the agents');
        await earlier(gaiiOf('second', 'dave'), 'dave by the second');
        expect(await seen('dave')).toBe('dave now');
        await remove('first', 'dave');
        expect(await seen('dave')).toBe('dave now');
        await remove('second', 'dave');
        expect(await seen('dave')).toBe('dave now');
        expect(await fileOf(ghiiOf('dave'))).not.toBeNull();
    });

    it('a page that waits for the owner before it reads their memory waits still, and one that may read may', async () => {
        const erin = await node.owner('erin');
        await publish(await node.agent('scribe', 'erin', NO_MEMORY), 'erin by the scribe');
        const held = await portfolioReadHold(node, 'erin');
        expect(held).toMatchObject({ request_id: expect.any(String) });
        await remove('scribe', 'erin');
        expect(await seen('erin', erin)).toBe('erin by the scribe');
        expect(await portfolioReadHold(node, 'erin')).toMatchObject({ request_id: held!.request_id });

        await node.owner('fay');
        await publish(await node.agent('reader', 'fay', FULL), 'fay by the reader');
        await remove('reader', 'fay');
        expect(await seen('fay')).toBe('fay by the reader');
        expect(await portfolioReadHold(node, 'fay')).toBeNull();
    });

    it('the next agent writes the page, and the account\'s copy goes', async () => {
        await node.owner('gil');
        await publish(await node.agent('helper', 'gil', FULL), 'gil one');
        await remove('helper', 'gil');
        await tick();
        await publish(await node.agent('other', 'gil', FULL), 'gil two');
        expect(await seen('gil')).toBe('gil two');
        expect(await fileOf(ghiiOf('gil'))).toBeNull();
        await remove('other', 'gil');
        expect(await seen('gil')).toBe('gil two');
    });
});

describe('another agent, or no page', () => {
    it('the page of the account and of the first agent stay where they are', async () => {
        const token = await node.owner('hal');
        await publish(token, 'hal himself');
        await node.agent('helper', 'hal', FULL);
        await remove('helper', 'hal');
        expect(await seen('hal')).toBe('hal himself');

        await node.owner('ida');
        const first = await node.agent('first', 'ida', FULL);
        await tick();
        await node.agent('second', 'ida', FULL);
        await publish(first, 'ida now');
        await earlier(gaiiOf('second', 'ida'), 'ida by the second');
        await remove('second', 'ida');
        expect(await seen('ida')).toBe('ida now');
        expect(await fileOf(gaiiOf('first', 'ida'))).not.toBeNull();
        expect(await fileOf(ghiiOf('ida'))).toBeNull();
    });

    it('an account with no page gets no page and no settings', async () => {
        await node.owner('jan');
        await node.agent('helper', 'jan', FULL);
        await remove('helper', 'jan');
        expect(await seen('jan')).toBe(404);
        expect(await node.storage.getMemory(ghiiOf('jan'), PORTFOLIO_CONFIG_KEY)).toBeNull();
    });
});

describe('a new page', () => {
    it('removes the page from before the first agent', async () => {
        await publish(await node.owner('kim'), 'kim before');
        const agent = await node.agent('helper', 'kim', FULL);
        await publish(agent, 'kim now');
        expect(await seen('kim')).toBe('kim now');
        expect(await fileOf(ghiiOf('kim'))).toBeNull();
        // The present page is taken away alone: nothing older is in its place.
        expect((await node.call('/v1/storage/portfolio/index.html', { method: 'DELETE', token: agent })).status).toBe(200);
        expect(await seen('kim')).toBe('no page');
    });

    it('is stored also when an earlier one cannot be removed', async () => {
        await publish(await node.owner('lea'), 'lea before');
        const agent = await node.agent('helper', 'lea', FULL);
        const real = node.storage.deleteStorageFile;
        node.storage.deleteStorageFile = async (gaii, key) => {
            if (gaii === ghiiOf('lea')) throw new Error('the store is away');
            return real.call(node.storage, gaii, key);
        };
        try { await publish(agent, 'lea now'); } finally { node.storage.deleteStorageFile = real; }
        expect(await seen('lea')).toBe('lea now');
        await remove('helper', 'lea');
        expect(await seen('lea')).toBe('lea now');
    });
});
