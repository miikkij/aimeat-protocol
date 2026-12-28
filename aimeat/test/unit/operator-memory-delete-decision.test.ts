/**
 * @file test/unit/operator-memory-delete-decision.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's delete of somebody's memory record is one act on both addresses that make it,
 *   `DELETE /v1/admin/memory/:owner/:key` and `DELETE /v1/memory/:key?owner=` (security review portion 85,
 *   H-4). On moderation.binding_decisions each needs a reason, keeps the act as a decision its owner can
 *   appeal, tells the owner, and the owner does not take the record back from the bin.
 *
 *   USE KEPT: with binding decisions off both work without a reason, and a person's and an agent's delete of
 *   their own record asks for none.
 * @usage cd aimeat && pnpm exec vitest run test/unit/operator-memory-delete-decision.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, H-4).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryRouter } from '../../src/routes/memory.js';
import { adminMemoryRouter } from '../../src/routes/admin/memory.js';
import { standingDecision } from '../../src/services/moderation/standing.js';
import { gaiiOf, ghiiOf, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';
import { issueJWT } from '../../src/auth/jwt.js';
import { NODE_ID } from '../helpers/provenance-unit-node.js';

const BOB = ghiiOf('bob');
const KEY = 'notes.tea';
let node: ProvenanceUnitNode;
let bob = '', carol = '', carolsAgent = '';

beforeEach(async () => {
    node = await provenanceUnitNode((config, storage) => [memoryRouter(config, storage), adminMemoryRouter(config, storage)], { bindingDecisions: true });
    bob = await node.owner('bob');
    await node.owner('carol');
    await node.storage.updateOwner('carol', { roles: ['owner', 'operator'] });
    const at = new Date().toISOString();
    await node.storage.createSession({ sessionId: 'sess-op', gaii: 'carol', owner: 'carol', issuedAt: at, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    carol = await issueJWT({ sub: 'carol', owner: 'carol', node: NODE_ID, roles: ['owner', 'operator'] }, 3600, 'sess-op');
    carolsAgent = await node.agent('claude', 'carol', ['memory:read', 'memory:write', 'memory:delete', 'operator:admin']);
});
afterEach(async () => { await node.close(); });

const remember = (ownerGaii: string, key = KEY): Promise<unknown> => {
    const at = new Date().toISOString();
    return node.storage.setMemory({ key, ownerGaii, value: { text: 'tea' }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};
const ADDRESSES = [
    ['DELETE /v1/memory/:key?owner=', (reason?: string) => `/v1/memory/${KEY}?owner=${encodeURIComponent(BOB)}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}`],
    ['DELETE /v1/admin/memory/:owner/:key', (reason?: string) => `/v1/admin/memory/${encodeURIComponent(BOB)}/${KEY}${reason ? `?reason=${encodeURIComponent(reason)}` : ''}`],
] as const;
const remove = (path: string, token: string, body?: unknown) => node.call(path, { method: 'DELETE', token, ...(body ? { body } : {}) });
const standing = () => standingDecision(node.storage, node.config, 'memory', `${BOB}::${KEY}`);
const toldBob = async () => (await node.storage.listAllMemory({ ownerPrefix: BOB, limit: 200 })).items.filter(r => JSON.stringify(r.value).includes('breaks the rules')).length;
const trail = async () => (await node.storage.listAccountEvents({ ownerGhii: BOB, limit: 50 })).filter(e => e.kind === 'memory_accessed_by_operator' && e.data?.action === 'delete').length;

describe.each(ADDRESSES)("an operator's %s", (_name, path) => {
    it('without a reason removes nothing, for the operator and for their agent', async () => {
        await remember(BOB);
        for (const token of [carol, carolsAgent]) {
            const out = await remove(path(), token);
            expect(out.status, JSON.stringify(out.body)).toBe(400);
            expect(out.body.error.code).toBe('REASON_REQUIRED');
        }
        expect(await node.storage.getMemory(BOB, KEY)).not.toBeNull();
        expect(await standing()).toBeNull();
    });

    it('with a reason is a decision the owner is told of and does not undo', async () => {
        await remember(BOB);
        const out = await remove(path(), carolsAgent, { reason: 'it breaks the rules' });
        expect(out.status, JSON.stringify(out.body)).toBe(200);
        expect(out.body.data.restorable_until).toBeTruthy();
        expect(await standing()).toMatchObject({ status: 'actioned', reviewedAs: 'node', reviewNote: 'it breaks the rules' });
        expect(await toldBob()).toBeGreaterThan(0);
        const back = await node.call(`/v1/memory/${KEY}/restore`, { method: 'POST', token: bob, body: {} });
        expect(back.status).toBe(403);
        expect(back.body.error.code).toBe('DECIDED_BY_MODERATOR');
        expect(await node.storage.getMemory(BOB, KEY)).toBeNull();
    });

    it('takes the reason from the address too', async () => {
        await remember(BOB);
        expect((await remove(path('it breaks the rules'), carol)).status).toBe(200);
        expect(await standing()).toMatchObject({ reviewNote: 'it breaks the rules' });
    });

    it('with binding decisions off works without a reason, and the owner takes the record back', async () => {
        node.config.bindingDecisions = false;
        await remember(BOB);
        expect((await remove(path(), carol)).status).toBe(200);
        expect(await node.storage.getFlagsByTarget('memory', `${BOB}::${KEY}`)).toEqual([]);
        // The operator's reach is still written where the owner sees it.
        expect(await trail()).toBe(1);
        expect((await node.call(`/v1/memory/${KEY}/restore`, { method: 'POST', token: bob, body: {} })).status).toBe(200);
        expect((await node.storage.getMemory(BOB, KEY))?.value).toEqual({ text: 'tea' });
    });
});

describe('a delete of one\'s own record', () => {
    it('asks for no reason, for a person, an operator and an agent, and is no decision', async () => {
        for (const [holder, token] of [[BOB, bob], [ghiiOf('carol'), carol], [gaiiOf('claude', 'carol'), carolsAgent]] as const) {
            await remember(holder);
            const out = await remove(`/v1/memory/${KEY}`, token);
            expect(out.status, JSON.stringify(out.body)).toBe(200);
            expect(await node.storage.getFlagsByTarget('memory', `${holder}::${KEY}`)).toEqual([]);
        }
        await remember(ghiiOf('carol'));
        expect((await remove(`/v1/memory/${KEY}?owner=${encodeURIComponent(ghiiOf('carol'))}`, carol)).status).toBe(200);
    });

    it('a person who is no operator removes nothing of another with ?owner=', async () => {
        await remember(BOB);
        const dave = await node.owner('dave');
        expect((await remove(ADDRESSES[0][1]('it breaks the rules'), dave)).status).toBe(404);
        expect(await node.storage.getMemory(BOB, KEY)).not.toBeNull();
        expect(await standing()).toBeNull();
    });
});
