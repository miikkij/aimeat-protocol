/**
 * @file test/unit/operator-memory-kyc-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's memory page and customer due diligence. An operator, in person or by an agent, sees
 *   how many customer cards the organisms of other people keep, and neither the records nor their keys, and is
 *   not told that a suspicion report exists: not in the list, its total or its breakdown, not in a search, not in the bin, not by key,
 *   and not in the content review of a report (services/kyc/staff-view.ts).
 *
 *   USE KEPT: the cards of an organism where the operator does the due diligence stay visible, a suspicion report
 *   there to its compliance officer in person, and every other record as before, one whose key only looks alike
 *   included.
 * @usage cd aimeat && pnpm exec vitest run test/unit/operator-memory-kyc-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminMemoryRouter } from '../../src/routes/admin/memory.js';
import { memoryForStaff } from '../../src/services/handover/staff-read.js';
import { writeSettings } from '../../src/services/kyc/store.js';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/types/organisms-federation.js';
import { issueJWT } from '../../src/auth/jwt.js';
import { NODE_ID, ghiiOf, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const SYSTEM = `system@${NODE_ID}`;
const at = '2026-12-01T10:00:00.000Z';
const OTHER = 'org-other', OWN = 'org-own';
const WORD = 'quastel';

let node: ProvenanceUnitNode;
let carol = '', carolsAgent = '';

const put = (key: string, value: unknown = { name: `Zeno ${WORD}` }, ownerGaii = SYSTEM) =>
    node.storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);

/** An organism of `creator` with two customer cards (one of them with two versions), a report and its settings. */
async function obliged(org: string, creator: string, officer: string): Promise<void> {
    await node.storage.createOrganism({
        id: org, name: org, description: 'x', type: 'project', interests: [], creatorGhii: creator, createdBy: creator, owners: [creator],
        admins: [creator], members: [creator], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at,
    } as unknown as OrganismRecord);
    await node.storage.createMembership({ id: `m-${org}`, organismId: org, ghii: creator, role: 'creator', status: 'active', joinedAt: at } as OrganismMembershipRecord);
    await writeSettings(node.storage, NODE_ID, org, c => ({ ...c, officers: [ghiiOf(officer)] }));
    for (const id of ['c1', 'c2']) {
        await put(`kyc.org.${org}.c.${id}.head`);
        await put(`kyc.org.${org}.c.${id}.v.000001`);
    }
    await put(`kyc.org.${org}.c.c1.v.000002`);
    await put(`kyc.org.${org}.r.s1`);
}

beforeEach(async () => {
    node = await provenanceUnitNode((config, storage) => [adminMemoryRouter(config, storage)]);
    for (const name of ['alice', 'carol']) await node.owner(name);
    await node.storage.updateOwner('carol', { roles: ['owner', 'operator'] });
    await node.storage.createSession({ sessionId: 'sess-op', gaii: 'carol', owner: 'carol', issuedAt: at, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    carol = await issueJWT({ sub: 'carol', owner: 'carol', node: NODE_ID, roles: ['owner', 'operator'] }, 3600, 'sess-op');
    carolsAgent = await node.agent('claude', 'carol', ['memory:read', 'operator:admin']);
    await obliged(OTHER, 'alice', 'alice');
    await put('notes.customer', { text: `met ${WORD}` }, ghiiOf('alice'));
});
afterEach(async () => { await node.close(); });

const get = async (path: string, token: string) => node.call(`/v1/admin/memory${path}`, { token });
const keysOf = (body: any): string[] => body.data.items.map((i: { key: string }) => i.key).sort();
const callers = (): Array<[string, string]> => [['the operator', carol], ["the operator's agent", carolsAgent]];

describe("another person's customer due diligence on the operator's memory page", () => {
    it('is a number in the list, whose total and breakdown leave it out', async () => {
        for (const [who, token] of callers()) {
            const all = await get('?limit=200&counts=1', token);
            expect(all.status, who).toBe(200);
            expect(JSON.stringify(all.body), who).not.toContain('kyc.org.');
            expect(JSON.stringify(all.body), who).not.toContain('suspicion');
            expect(keysOf(all.body), who).toContain('notes.customer');
            expect(all.body.data.kyc_records, who).toEqual({ customer_cards: 2 });
            const audiences = ['private', 'owner', 'group', 'workspace', 'members', 'public'].reduce((n, v) => n + all.body.data.counts[v], 0);
            expect(audiences, who).toBe(all.body.data.total);
        }
    });

    it('does not show through the total of a narrow prefix, and the number stays the same for any filter', async () => {
        for (const [who, token] of callers()) {
            for (const prefix of ['kyc.org.', `kyc.org.${OTHER}.`, `kyc.org.${OTHER}.r.`, `kyc.org.${OTHER}.r.zz`]) {
                const out = await get(`?prefix=${encodeURIComponent(prefix)}`, token);
                expect(out.body.data.total, `${who} ${prefix}`).toBe(0);
                expect(out.body.data.kyc_records, `${who} ${prefix}`).toEqual({ customer_cards: 2 });
            }
        }
    });

    it('is not in a search, and does not take the place of a hit', async () => {
        for (const [who, token] of callers()) {
            const out = await get(`/search?q=${WORD}&limit=1`, token);
            expect(keysOf(out.body), who).toEqual(['notes.customer']);
            expect(JSON.stringify(out.body), who).not.toContain('kyc.org.');
            expect(out.body.data.kyc_records, who).toEqual({ customer_cards: 2 });
        }
    });

    it('is not in the bin', async () => {
        await node.storage.deleteMemory(SYSTEM, `kyc.org.${OTHER}.c.c2.v.000001`, SYSTEM);
        await node.storage.deleteMemory(ghiiOf('alice'), 'notes.customer', ghiiOf('alice'));
        for (const [who, token] of callers()) {
            const out = await get('?bin=1', token);
            expect(keysOf(out.body), who).toEqual(['notes.customer']);
            expect(out.body.data.total, who).toBe(1);
        }
    });

    it('is refused by key with one answer, whether the record exists or not', async () => {
        for (const [who, token] of callers()) {
            const answers = [];
            for (const key of [`kyc.org.${OTHER}.c.c1.head`, `kyc.org.${OTHER}.r.s1`, `kyc.org.${OTHER}.r.none`, `kyc.org.${OTHER}.settings`]) {
                const out = await get(`/${encodeURIComponent(SYSTEM)}/${encodeURIComponent(key)}`, token);
                expect(out.status, `${who} ${key}`).toBe(403);
                answers.push(JSON.stringify(out.body.error));
            }
            expect(new Set(answers).size, who).toBe(1);
        }
    });

    it('is not shown in the content review of a report', async () => {
        const rec = await node.storage.getMemory(SYSTEM, `kyc.org.${OTHER}.c.c1.head`);
        const shown = await memoryForStaff(node, { sub: 'carol', owner: 'carol', roles: ['owner', 'operator'], scopes: [] }, rec!);
        expect(shown).toBeNull();
    });
});

describe('the use that stays', () => {
    it("shows the cards of the operator's own organism to them and their agent, and its report to its officer in person", async () => {
        await obliged(OWN, 'carol', 'carol');
        const cards = ['c.c1.head', 'c.c1.v.000001', 'c.c1.v.000002', 'c.c2.head', 'c.c2.v.000001'].map(k => `kyc.org.${OWN}.${k}`);
        const inPerson = await get(`?prefix=${encodeURIComponent('kyc.org.')}`, carol);
        expect(keysOf(inPerson.body)).toEqual([...cards, `kyc.org.${OWN}.r.s1`, `kyc.org.${OWN}.settings`]);
        const agent = await get(`?prefix=${encodeURIComponent('kyc.org.')}`, carolsAgent);
        expect(keysOf(agent.body)).toEqual([...cards, `kyc.org.${OWN}.settings`]);
        // The number is the other organisms' alone.
        for (const out of [inPerson, agent]) expect(out.body.data.kyc_records).toEqual({ customer_cards: 2 });

        const path = (key: string) => `/${encodeURIComponent(SYSTEM)}/${encodeURIComponent(key)}`;
        expect((await get(path(cards[0]!), carol)).body.data.value).toEqual({ name: `Zeno ${WORD}` });
        expect((await get(path(cards[0]!), carolsAgent)).status).toBe(200);
        expect((await get(path(`kyc.org.${OWN}.r.s1`), carol)).status).toBe(200);
        expect((await get(path(`kyc.org.${OWN}.r.s1`), carolsAgent)).status).toBe(403);
        expect((await get(path(`kyc.org.${OWN}.c.none.head`), carol)).status).toBe(404);
    });

    it('an operator who is not the officer of their own organism is not told of its report', async () => {
        await obliged(OWN, 'carol', 'alice');
        const out = await get(`?prefix=${encodeURIComponent(`kyc.org.${OWN}.`)}`, carol);
        expect(keysOf(out.body)).toHaveLength(6);
        expect(JSON.stringify(out.body)).not.toContain('.r.s1');
        expect(out.body.data.kyc_records).toEqual({ customer_cards: 2 });
        expect((await get(`/${encodeURIComponent(SYSTEM)}/${encodeURIComponent(`kyc.org.${OWN}.r.s1`)}`, carol)).status).toBe(403);
    });

    it('shows every other record, also a person\'s own key that begins alike and the system\'s other records', async () => {
        await put('kyc.org.mine.c.x.head', { text: 'my own notes' }, ghiiOf('alice'));
        await put('compliance.note', { text: 'a node record' });
        const out = await get('?limit=200', carol);
        expect(keysOf(out.body)).toEqual(expect.arrayContaining(['kyc.org.mine.c.x.head', 'compliance.note', 'notes.customer']));
        const own = await get(`/${encodeURIComponent(ghiiOf('alice'))}/${encodeURIComponent('kyc.org.mine.c.x.head')}`, carol);
        expect(own.body.data.value).toEqual({ text: 'my own notes' });
    });
});
