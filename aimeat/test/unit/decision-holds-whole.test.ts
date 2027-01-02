/**
 * @file test/unit/decision-holds-whole.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A moderator's decision against a whole holds for every record the whole is kept in
 *   (security review portion 85; services/moderation/targets-of-record.ts):
 *     - H-3: the owner does not take a decided skill, knowledge package or data package entry back from
 *       the bin, on moderation.binding_decisions;
 *     - C-1: the librarian's public search gives nothing of them, on moderation.hide_closed_content;
 *     - C-6: a public record of a decided organism reads as absent to a stranger and stays out of search;
 *     - C-5: a decided app template proposal, and what a closed account sells, are not in the directory.
 *
 *   USE KEPT, beside each: the owner restores what they deleted themselves, a decision that was withdrawn
 *   holds nothing, the owner and the members of the organism read on, and an open seller's package is found.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decision-holds-whole.test.ts
 * @version-history
 *   2027-01-02 — The directory's caller has the classification reader every real caller has; the templates source asks it.
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, H-3, C-1, C-5 and C-6).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryRouter } from '../../src/routes/memory.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { createPackageOffersSource } from '../../src/services/discovery/internal/sources/package-offers-source.js';
import { createTemplatesSource } from '../../src/services/discovery/internal/sources/templates-source.js';
import { librarianSearch } from '../../src/services/discovery/librarian.js';
import type { DiscoveryContext, DiscoverySource } from '../../src/services/discovery/types.js';
import { refreshWithheld, startWithheldSync, stopWithheldSync } from '../../src/services/moderation/withheld.js';
import { NS_PACKAGE_SALES } from '../../src/services/packages/sale/package-sale-catalogue.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import type { FlagRecord, MemoryRecord, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { catalogueKeyRoot } from '../../src/utils/package-catalogue-key.js';
import { decide } from '../helpers/decided.js';
import { gaiiOf, ghiiOf, NODE_ID, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const ALICE = ghiiOf('alice');
let node: ProvenanceUnitNode;
let alice = '';
let bob = '';

beforeEach(async () => {
    node = await provenanceUnitNode((config, storage) => [memoryRouter(config, storage)], { bindingDecisions: true, hideClosedContent: true });
    alice = await node.owner('alice');
    bob = await node.owner('bob');
    await startWithheldSync(node.storage, node.config);
});
afterEach(async () => {
    stopWithheldSync();
    setWithheldState([], [], [], false);
    await node.close();
});

const remember = (ownerGaii: string, key: string, value: unknown, visibility: MemoryRecord['visibility'] = 'public', tags: string[] = []): Promise<unknown> => {
    const at = new Date().toISOString();
    return node.storage.setMemory({ key, ownerGaii, value, visibility, tags,ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};
const restore = (token: string, key: string) => node.call(`/v1/memory/${encodeURIComponent(key)}/restore`, { method: 'POST', token, body: { owner_scope: true } });
const read = (token: string | undefined, holder: string, key: string) =>
    node.call(`/v1/memory/${encodeURIComponent(holder)}/${encodeURIComponent(key)}`, token ? { token } : {});
const libraryFinds = async (query: string): Promise<string[]> => {
    const auth = { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] };
    const { hits } = await librarianSearch(node.storage, node.config, {
        ownerName: 'bob', fanOutOwner: true, readsAll: true, viewerGaii: ghiiOf('bob'), query, scope: 'public',
        reader: readerFor({ storage: node.storage, config: node.config }, auth as never),
    });
    return hits.map(h => h.key).sort();
};

/** The wholes, each with one of its records and the target a decision names. */
const WHOLES: Array<{ what: string; holder: string; key: string; type: FlagRecord['targetType']; id: string }> = [
    { what: 'a skill', holder: ALICE, key: 'skills.brewing.manifest', type: 'skill', id: `${ALICE}::brewing` },
    { what: 'a file of a skill', holder: ALICE, key: 'skills.brewing.files.SKILL.md', type: 'skill', id: `${ALICE}::brewing` },
    { what: 'a knowledge package, named with its holder', holder: ALICE, key: 'packages/tea-notes/manifest', type: 'knowledge', id: `${ALICE}::tea-notes` },
    { what: 'an entry of a knowledge package, named by its id alone', holder: ALICE, key: 'packages/tea-notes/entry-0', type: 'knowledge', id: 'tea-notes' },
    { what: "a data package's catalogue record", holder: ALICE, key: `${catalogueKeyRoot('pkg:alice/tea-prices')}/manifest`, type: 'data_package', id: `${ALICE}::tea-prices` },
    { what: 'the record itself', holder: ALICE, key: 'notes.tea', type: 'memory', id: `${ALICE}::notes.tea` },
];
const value = { name: 'Harbour tea', description: 'How the harbour drinks its tea.' };

describe('the bin, while a decision against the whole stands', () => {
    it.each(WHOLES)('does not give the owner back $what', async ({ holder, key, type, id }) => {
        await remember(holder, key, value);
        expect(await node.storage.deleteMemory(holder, key, holder)).toBe(true);
        const flagId = await decide(node.storage, type, id);
        const out = await restore(alice, key);
        expect(out.status, JSON.stringify(out.body)).toBe(403);
        expect(out.body.error.code).toBe('DECIDED_BY_MODERATOR');
        expect(out.body.error.message).toContain(flagId);
        expect(await node.storage.getMemory(holder, key)).toBeNull();
        // Withdrawn, it holds nothing.
        await node.storage.updateFlag(flagId, { status: 'dismissed' });
        expect((await restore(alice, key)).status).toBe(200);
        expect((await node.storage.getMemory(holder, key))?.value).toEqual(value);
    });

    it('gives the owner back what they deleted themselves, beside a decision against another whole', async () => {
        await decide(node.storage, 'skill', `${ALICE}::roasting`);
        await decide(node.storage, 'knowledge', `${ALICE}::coffee-notes`);
        await decide(node.storage, 'data_package', `${ALICE}::coffee-prices`);
        for (const { holder, key } of WHOLES) {
            await remember(holder, key, value);
            await node.storage.deleteMemory(holder, key, holder);
            expect((await restore(alice, key)).status, key).toBe(200);
        }
    });

    it('gives it back with binding decisions off', async () => {
        node.config.bindingDecisions = false;
        for (const { holder, key, type, id } of WHOLES.slice(0, 5)) {
            await decide(node.storage, type, id);
            await remember(holder, key, value);
            await node.storage.deleteMemory(holder, key, holder);
            expect((await restore(alice, key)).status, key).toBe(200);
        }
    });
});

describe("the librarian's public search", () => {
    it.each(WHOLES)('gives nothing of $what a moderator decided against', async ({ holder, key, type, id }) => {
        await remember(holder, key, value);
        await remember(holder, 'notes.harbour-open', value);
        expect(await libraryFinds('harbour tea')).toEqual([key, 'notes.harbour-open'].sort());
        await decide(node.storage, type, id);
        await refreshWithheld();
        expect(await libraryFinds('harbour tea')).toEqual(['notes.harbour-open']);
    });
});

describe('a public record of an organism a moderator decided against', () => {
    const KEY = 'organism.org-harbour.shared.tea';
    const DAVES = gaiiOf('claude', 'dave');
    let dave = '';
    beforeEach(async () => {
        dave = await node.owner('dave');
        const at = new Date().toISOString();
        await node.storage.createOrganism({
            id: 'org-harbour', name: 'Harbour', description: 'x', type: 'community', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
            admins: [], members: ['alice', 'dave'], agentGaiis: [], boardId: 'b1', joinPolicy: 'open', maxMembers: 10, visibility: 'public',
            moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.org-harbour', createdAt: at, updatedAt: at,
        } as OrganismRecord);
        for (const [name, role] of [['alice', 'creator'], ['dave', 'member']] as const) {
            await node.storage.createMembership({ id: `m-${name}`, organismId: 'org-harbour', ghii: name, role, status: 'active', joinedAt: at } as OrganismMembershipRecord);
        }
        await remember(DAVES, KEY, value);
        expect((await read(bob, DAVES, KEY)).status).toBe(200);
        await decide(node.storage, 'organism', 'org-harbour');
        await refreshWithheld();
    });

    it('is absent for a stranger, signed in or not, and in the public search', async () => {
        expect((await read(bob, DAVES, KEY)).status).toBe(404);
        expect((await read(undefined, DAVES, KEY)).status).toBe(404);
        expect(await libraryFinds('harbour tea')).toEqual([]);
    });

    it('is read by the one who wrote it and by the other members', async () => {
        for (const token of [dave, alice]) {
            const out = await read(token, DAVES, KEY);
            expect(out.status, JSON.stringify(out.body)).toBe(200);
            expect(out.body.data.value).toEqual(value);
        }
    });
});

describe('the directory', () => {
    const finds = async (source: DiscoverySource, scope: 'public' | 'own' = 'public', owner = 'bob'): Promise<string[]> => {
        const ctx = {
            caller: { ownerName: owner, sub: ghiiOf(owner), gaii: ghiiOf(owner), isOwnerSession: true, isApp: false, isEcosystem: false, scopes: ['*'] },
            scope, filters: {}, nodeId: NODE_ID,
            reader: readerFor(node, { sub: owner, owner, roles: ['owner'], scopes: ['*'] } as Parameters<typeof readerFor>[1]),
        } as unknown as DiscoveryContext;
        return (await source.enumerate(ctx)).map(h => source.toEntry(h, ctx).id).sort();
    };

    it('leaves out a public app template proposal that was decided against, and that of a closed account', async () => {
        const source = createTemplatesSource(node.storage, node.config);
        const bobs = ghiiOf('bob');
        for (const [holder, id] of [[ALICE, 'tea-board'], [ALICE, 'tide-board'], [bobs, 'ferry-board']] as const) {
            await remember(holder, `template.catalog.${id}.manifest`, { id, title: id }, 'public', ['template']);
        }
        expect(await finds(source)).toEqual(['ferry-board', 'tea-board', 'tide-board']);
        await decide(node.storage, 'memory', `${ALICE}::template.catalog.tea-board.manifest`);
        await refreshWithheld();
        expect(await finds(source)).toEqual(['ferry-board', 'tide-board']);
        expect(await finds(source, 'own', 'alice')).toEqual(['tea-board', 'tide-board']);
        await node.storage.updateOwner('alice', { disabledAt: new Date().toISOString() });
        await refreshWithheld();
        expect(await finds(source)).toEqual(['ferry-board']);
    });

    it('leaves out what a closed account of this node sells, and keeps what others sell', async () => {
        const source = createPackageOffersSource(node.storage, node.config);
        // Another node's author of the same name is another person.
        const sold = [[NODE_ID, 'tea-kit::alice'], [NODE_ID, 'ferry-kit::bob'], ['node-elsewhere', 'coffee-kit::alice']];
        await remember(NS_PACKAGE_SALES, 'catalogue', {
            entries: Object.fromEntries(sold.map(([repository, group_id]) => [`${repository}|${group_id}`, {
                repository, group_id, title: group_id, price: { amount: 5_000_000, currency: 'EUR' }, renewal: null, state: 'on_sale',
                seller_of_record: 'carol', updatedAt: new Date().toISOString(),
            }])),
        }, 'private');
        const all = [`${NODE_ID}/ferry-kit::bob`, `${NODE_ID}/tea-kit::alice`, 'node-elsewhere/coffee-kit::alice'].sort();
        expect(await finds(source)).toEqual(all);
        await node.storage.updateOwner('alice', { disabledAt: new Date().toISOString() });
        await refreshWithheld();
        expect(await finds(source)).toEqual(all.filter(id => !id.includes('tea-kit')));
    });
});
