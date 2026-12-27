/**
 * @file test/unit/provenance-record-details.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a provenance record keeps and who gets which part of it, through the real routes and
 *   the MCP read helpers on a real SQLite store (security review portion 38):
 *   - the owner's reason for an exception to a generation rule is theirs, not the public's (F-7b683f3b0e);
 *   - a record is found by its hash in an order the declarer does not choose, a later time than now is
 *     refused, and a cut page says so (F-74c14f4119);
 *   - an app's own ai-disclosure value reaches the log cut to a length (F-72af1e7451);
 *   - an exception for an ecosystem app covers what the app brings in too (coherence C7);
 *   - one invalid entry does not empty the owner's rules (lead on gen-rules.ts);
 *   - on a node that serves the short record to others, the account's own agent gets its record whole
 *     over MCP as over REST (coherence C6).
 * @usage cd aimeat && pnpm exec vitest run test/unit/provenance-record-details.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { aiProvenanceRouter } from '../../src/routes/ai-provenance.js';
import { contentHashOf } from '../../src/services/ai-provenance/provenance.js';
import { readProvenance, readProvenanceMany } from '../../src/services/ai/provenance-result.js';
import { traceAuthorDisclosure } from '../../src/services/ai/internal/disclosure-author.js';
import { arrivalGenRuleMarks, bindGenRulesConfig, GEN_RULES_KEY } from '../../src/services/ai-provenance/arrival-rules.js';
import { readOwnerGenRules } from '../../src/services/ai-record/gen-rules.js';
import { logger } from '../../src/utils/logger.js';
import { provenanceUnitNode, ghiiOf, gaiiOf, NODE_ID, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const ALICE = ghiiOf('alice');
const RULE = 'people-artistic';
let node: ProvenanceUnitNode;
let person = '';
let mallory = '';

const carry = (ownerGaii: string, key: string, id: string, visibility: string): Promise<unknown> => {
    const at = new Date().toISOString();
    return node.storage.setMemory({ key, ownerGaii, value: { key }, visibility, tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at, aiProvenanceId: id } as MemoryRecord);
};

beforeAll(async () => {
    node = await provenanceUnitNode((config, storage) => [aiProvenanceRouter(config, storage)]);
    person = await node.owner('alice');
    mallory = await node.owner('mallory');
}, 60_000);
afterAll(async () => { await node.close(); });

describe('the reason an owner gave for an exception to a generation rule', () => {
    it('is in the owner\'s own view and not in the public one, by id, by hash and as a page', async () => {
        const reason = 'Photos for the family album of Carol';
        const row = await node.record('alice', { content: 'a picture', mediaKind: 'image', genRules: [{ id: RULE, version: 1, state: 'bypassed', reason }] });
        await carry(ALICE, 'album.one', row.id, 'public');
        const hash = `/v1/provenance/by-hash/${row.contentHash!.replace('sha256:', '')}`;

        const publicRow = (await node.call(`/v1/provenance/${row.id}`)).body.data.provenance;
        expect(publicRow.rules).toEqual([{ id: RULE, version: 1, state: 'bypassed' }]);
        expect((await node.call(hash)).body.data.records[0].provenance.rules).toEqual([{ id: RULE, version: 1, state: 'bypassed' }]);
        for (const token of [undefined, mallory]) {
            expect(JSON.stringify((await node.call(`/v1/provenance/${row.id}`, { token })).body)).not.toContain('Carol');
            expect(String((await node.call(`/v1/provenance/${row.id}`, { token, headers: { Accept: 'text/html' } })).body)).not.toContain('Carol');
        }
        expect((await node.call(`/v1/provenance/${row.id}`, { token: person })).body.data.provenance.rules).toEqual([{ id: RULE, version: 1, state: 'bypassed', reason }]);
    });
});

describe('the records about one text', () => {
    it('show what the node observed first, whatever time a declarer states, and say how many there are', async () => {
        const text = 'Alice asked a model for this.';
        const real = await node.record('alice', { content: text });
        await carry(ALICE, 'post.real', real.id, 'public');
        const hash = contentHashOf(text);
        const declare = (generatedAt?: string) => node.call('/v1/provenance', {
            method: 'POST', token: mallory, body: { level: 'original', humanInvolvement: 'full-human', contentHash: hash, ...(generatedAt ? { generatedAt } : {}) },
        });

        const late = await declare('9999-01-01T00:00:00Z');
        expect(late.status).toBe(400);
        expect(late.body.error.code).toBe('INVALID_BODY');
        // An earlier time is a statement a declarer may make, and a clock a little fast is no lie.
        expect((await declare('2026-01-01T00:00:00Z')).status).toBe(201);
        expect((await declare(new Date(Date.now() + 30_000).toISOString())).status).toBe(201);
        for (let i = 0; i < 25; i++) {
            const row = await node.record('mallory', { stampedBy: 'principal', level: 'original', humanInvolvement: 'full-human', content: undefined, contentHash: hash, generatedAt: '9999-01-01T00:00:00Z' });
            await carry(ghiiOf('mallory'), `claim.${i}`, row.id, 'public');
        }
        const found = (await node.call(`/v1/provenance/by-hash/${hash.replace('sha256:', '')}`)).body.data;
        expect(found.records[0].id).toBe(real.id);
        // The observed one and the newest three of the other account (HASH_RECORDS_PER_ACCOUNT); the total counts all.
        expect(found).toMatchObject({ count: 4, total: 26, truncated: true });
    });

    it('of a small page is the whole answer', async () => {
        const row = await node.record('alice', { content: 'Once said.' });
        await carry(ALICE, 'post.once', row.id, 'public');
        expect((await node.call(`/v1/provenance/by-hash/${row.contentHash!.replace('sha256:', '')}`)).body.data).toMatchObject({ count: 1, total: 1, truncated: false });
    });
});

describe('an app\'s own ai-disclosure value', () => {
    it('is logged with its first hundred characters, once', () => {
        const info = vi.spyOn(logger, 'info').mockImplementation((() => logger) as never);
        try {
            const url = 'https://node.test/v1/provenance/long-value';
            traceAuthorDisclosure(url, 'autonomous', { meta: 'x'.repeat(200_000), documentElement: null });
            traceAuthorDisclosure(url, 'autonomous', { meta: `${'x'.repeat(100)}another tail`, documentElement: null });
            expect(info).toHaveBeenCalledTimes(1);
            expect((info.mock.calls[0] as unknown as [string, { author: string }])[1].author).toBe('x'.repeat(100));
        } finally { info.mockRestore(); }
    });
});

describe('the owner\'s generation rules', () => {
    const rules = (value: unknown) => node.storage.setMemory({
        key: GEN_RULES_KEY, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as MemoryRecord);
    const arrival = (principal: string) => arrivalGenRuleMarks(node.storage, { ownerGhii: ALICE, principal, mediaKind: 'image' });

    it('an exception for an ecosystem app covers a picture the app brings in, and no other app\'s', async () => {
        bindGenRulesConfig({ aiGenRules: '' } as never);
        await rules({ rules: { [RULE]: true }, exceptions: [{ rule: RULE, app: 'eco:drum-news', reason: 'press photos' }] });
        expect((await arrival(`eco:drum-news#alice@${NODE_ID}`))?.[0]).toMatchObject({ id: RULE, state: 'bypassed' });
        expect((await arrival(`eco:other-news#alice@${NODE_ID}`))?.[0]).toMatchObject({ id: RULE, state: 'unknown' });
        expect((await arrival(gaiiOf('writer', 'alice')))?.[0]).toMatchObject({ id: RULE, state: 'unknown' });
    });

    it('one entry that does not parse leaves the others in force', () => {
        const kept = readOwnerGenRules({
            rules: { [RULE]: true, 'no-such-rule': true },
            exceptions: [{ rule: RULE, agent: 'bot', reason: 'photos' }, { rule: RULE }, 'nonsense'],
        });
        expect(kept.rules).toEqual({ [RULE]: true });
        expect(kept.exceptions).toMatchObject([{ rule: RULE, agent: 'bot', reason: 'photos' }]);
        expect(readOwnerGenRules('nonsense')).toMatchObject({ rules: {}, exceptions: [] });
    });
});

describe('a node that serves the short record to others', () => {
    it('gives an account\'s own agent its record whole over MCP, and another account\'s record cut', async () => {
        const short = { ...node.config, aiProvenanceDetail: 'minimal' as const };
        const own = await node.record('alice', { content: 'own', generator: { model: 'stub/model' } });
        const other = await node.record('mallory', { content: 'other', generator: { model: 'stub/model' } });
        await carry(ghiiOf('mallory'), 'post.other', other.id, 'public');
        const opts = { fullFor: ALICE };
        const one = async (id: string) => JSON.stringify(await readProvenance(node.storage, short, id, opts));
        expect(await one(own.id)).toContain('stub/model');
        expect(await one(other.id)).not.toContain('stub/model');
        const many = await readProvenanceMany(node.storage, short, [own.id, other.id], opts);
        expect(JSON.stringify(many(own.id))).toContain('stub/model');
        expect(JSON.stringify(many(other.id))).not.toContain('stub/model');
    });
});
