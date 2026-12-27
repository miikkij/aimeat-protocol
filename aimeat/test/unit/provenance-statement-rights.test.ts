/**
 * @file test/unit/provenance-statement-rights.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may state how content was made, through the real memory and provenance routes on a
 *   real SQLite store (security review portion 38, F-716234f5ea, F-fd7518e417, F-b4d869dc8a,
 *   F-01b277922b).
 *
 *   A DECLARATION. An app carries its owner's own identity, so it was taken for the person: an app
 *   granted memory:write alone could state that a person wrote what a model wrote. It asks
 *   provenance:write, as an agent's declaration does; the person's own does not.
 *   AN ATTACH BY ID. A record that names a human review, put on other content, takes the AI label off it,
 *   so that asks the word too. What stays free: the record of the caller's own AI call, on the answer as
 *   it came or edited, and a record about exactly the bytes written.
 *   AN ATTACH TO A KEY changes a memory record, so it asks what an ordinary write of the key asks, and
 *   the statement must be about what the key holds.
 *   READING. An account's private records are its content: an app or an agent reads them with
 *   memory:read or provenance:write, and an agent its own statements always.
 *
 *   Every refusal is followed by a read that shows nothing changed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/provenance-statement-rights.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { memoryRouter } from '../../src/routes/memory.js';
import { aiProvenanceRouter } from '../../src/routes/ai-provenance.js';
import { contentHashOf } from '../../src/services/ai-provenance/provenance.js';
import { provenanceUnitNode, ghiiOf, gaiiOf, type ProvenanceUnitNode, type Answer } from '../helpers/provenance-unit-node.js';

const ALICE = ghiiOf('alice');
const WRITER = gaiiOf('writer', 'alice');
/** The same statement as a write carries it and as POST /v1/provenance takes it. */
const HUMAN = { level: 'original', human_involvement: 'full-human' };
const HUMAN_RECORD = { level: 'original', humanInvolvement: 'full-human' };

let node: ProvenanceUnitNode;
let person = '';
let bob = '';
let app = '';
let appWithWord = '';
let agent = '';
let agentWithWord = '';

const write = (token: string, key: string, value: unknown, extra: Record<string, unknown> = {}): Promise<Answer> =>
    node.call('/v1/memory', { method: 'POST', token, body: { key, value, ...extra } });
const valueOf = async (principal: string, key: string): Promise<unknown> => (await node.storage.getMemory(principal, key))?.value;

beforeAll(async () => {
    node = await provenanceUnitNode((config, storage) => [aiProvenanceRouter(config, storage), memoryRouter(config, storage)]);
    person = await node.owner('alice');
    bob = await node.owner('bob');
    app = await node.app('alice', 'notes.html', ['memory:write']);
    appWithWord = await node.app('alice', 'press.html', ['memory:write', 'provenance:write']);
    agent = await node.agent('writer', 'alice', ['memory:write']);
    agentWithWord = await node.agent('editor', 'alice', ['memory:write', 'provenance:write']);
}, 60_000);
afterAll(async () => { await node.close(); });

describe('a write that states how its content was made', () => {
    it('is refused from an app without provenance:write, and nothing is stored', async () => {
        const r = await write(app, 'notes.claim', 'A model wrote this.', { ai_provenance: HUMAN });
        expect(r.status).toBe(403);
        expect(r.body.error.code).toBe('SCOPE_DENIED');
        expect(r.body.error.message).toContain('provenance:write');
        expect(r.body.error.message).toContain('aimeat-scopes');
        expect(await node.storage.getMemory(ALICE, 'notes.claim')).toBeFalsy();
    });

    it('is kept from an app that holds the word, and from the person without any word', async () => {
        expect((await write(appWithWord, 'press.piece', 'Bob wrote this one.', { ai_provenance: HUMAN })).status).toBe(201);
        expect((await node.recordOnKey(ALICE, 'press.piece'))?.record).toMatchObject({ level: 'original', humanInvolvement: 'full-human', attestation: { stampedBy: 'principal', observed: false } });
        expect((await write(person, 'diary.today', 'I wrote this.', { ai_provenance: HUMAN })).status).toBe(201);
        expect((await node.recordOnKey(ALICE, 'diary.today'))?.record.level).toBe('original');
    });

    it('an app that says nothing writes as before, and nobody states anything for it', async () => {
        expect((await write(app, 'notes.plain', 'Milk, bread.')).status).toBe(201);
        expect(await valueOf(ALICE, 'notes.plain')).toBe('Milk, bread.');
        expect(await node.recordOnKey(ALICE, 'notes.plain')).toBeNull();
    });
});

describe('a record attached by its id', () => {
    it('is the own AI call of an app or an agent: it goes on the answer as it came and on an edited one, with no extra word', async () => {
        const call = await node.record('alice', { content: 'The model answered this.' });
        expect((await write(app, 'notes.answer', 'The model answered this.', { ai_provenance_id: call.id })).status).toBe(201);
        expect((await node.recordOnKey(ALICE, 'notes.answer'))?.id).toBe(call.id);
        expect((await write(app, 'notes.edited', 'The model answered this, and I changed it.', { ai_provenance_id: call.id })).status).toBe(201);
        expect((await node.recordOnKey(ALICE, 'notes.edited'))?.id).toBe(call.id);

        const own = await node.record('alice', { principal: WRITER, content: 'The agent asked a model.' });
        expect((await write(agent, 'draft.one', 'The agent asked a model, then cut it.', { ai_provenance_id: own.id })).status).toBe(201);
        expect((await node.recordOnKey(WRITER, 'draft.one'))?.id).toBe(own.id);
    });

    it('a record that names a human review does not go on other content without the word, and the answer says so', async () => {
        const reviewed = await node.record('alice', { stampedBy: 'principal', level: 'original', humanInvolvement: 'full-human', method: 'human', content: 'Alice wrote this herself.' });
        for (const [token, principal] of [[app, ALICE], [agent, WRITER]] as const) {
            const r = await write(token, 'claims.other', 'A model wrote this one.', { ai_provenance_id: reviewed.id });
            expect(r.status).toBe(201);
            expect(r.body.data.ai_provenance).toMatchObject({ recorded: false, declared: { ai_provenance_id: reviewed.id } });
            expect(await valueOf(principal, 'claims.other')).toBe('A model wrote this one.');
            expect((await node.recordOnKey(principal, 'claims.other'))?.id).not.toBe(reviewed.id);
        }
        // An agent's write then has the node's own stamp, as any write of an agent that says nothing.
        expect((await node.recordOnKey(WRITER, 'claims.other'))?.record).toMatchObject({ level: 'ai-generated', humanInvolvement: 'none' });
    });

    it('the same record goes on the very bytes it is about, and anywhere for a caller with the word or the person', async () => {
        const reviewed = await node.record('alice', { stampedBy: 'principal', level: 'original', humanInvolvement: 'full-human', method: 'human', content: 'Alice wrote this too.' });
        expect((await write(app, 'copy.same', 'Alice wrote this too.', { ai_provenance_id: reviewed.id })).status).toBe(201);
        expect((await node.recordOnKey(ALICE, 'copy.same'))?.id).toBe(reviewed.id);
        expect((await write(appWithWord, 'copy.app', 'With a small fix.', { ai_provenance_id: reviewed.id })).status).toBe(201);
        expect((await node.recordOnKey(ALICE, 'copy.app'))?.id).toBe(reviewed.id);
        expect((await write(person, 'copy.person', 'With her own fix.', { ai_provenance_id: reviewed.id })).status).toBe(201);
        expect((await node.recordOnKey(ALICE, 'copy.person'))?.id).toBe(reviewed.id);
    });

    it('a record of another account is never attached', async () => {
        const foreign = await node.record('bob', { content: 'Same words.' });
        const r = await write(person, 'copy.foreign', 'Same words.', { ai_provenance_id: foreign.id });
        expect(r.status).toBe(201);
        expect(r.body.data.ai_provenance.recorded).toBe(false);
        expect(await node.recordOnKey(ALICE, 'copy.foreign')).toBeNull();
    });
});

describe('a statement attached to a memory key', () => {
    const declare = (token: string, body: Record<string, unknown>): Promise<Answer> =>
        node.call('/v1/provenance', { method: 'POST', token, body: { ...HUMAN_RECORD, ...body } });

    it('asks memory:write beside provenance:write', async () => {
        const only = await node.app('alice', 'stamp.html', ['provenance:write']);
        await write(person, 'essay.one', 'The text of the essay.');
        const r = await declare(only, { attachToMemoryKey: 'essay.one', content: 'The text of the essay.' });
        expect(r.status).toBe(403);
        expect(r.body.error.code).toBe('SCOPE_DENIED');
        expect(await node.recordOnKey(ALICE, 'essay.one')).toBeNull();
        // Without a key the same caller declares as before.
        expect((await declare(only, { content: 'The text of the essay.' })).status).toBe(201);
    });

    it('is refused on a key an app does not write, and the person may do it', async () => {
        const key = 'profile.motto';
        await node.storage.setMemory({ key, ownerGaii: ALICE, value: 'Onwards.', visibility: 'private', version: 1, tags: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as never);
        const r = await declare(appWithWord, { attachToMemoryKey: key, content: 'Onwards.' });
        expect(r.status).toBe(403);
        expect(r.body.error.code).toBe('RESERVED_KEY');
        expect(await node.recordOnKey(ALICE, key)).toBeNull();
        expect((await declare(person, { attachToMemoryKey: key, content: 'Onwards.' })).status).toBe(201);
        expect((await node.recordOnKey(ALICE, key))?.record.level).toBe('original');
    });

    it('must be about what the key holds, by its text or its hash', async () => {
        await write(person, 'essay.two', 'What the key holds.');
        for (const other of [{ content: 'Some other text.' }, { contentHash: contentHashOf('Some other text.') }]) {
            const r = await declare(appWithWord, { attachToMemoryKey: 'essay.two', ...other });
            expect(r.status).toBe(400);
            expect(r.body.error.code).toBe('PROVENANCE_HASH_MISMATCH');
            expect(await node.recordOnKey(ALICE, 'essay.two')).toBeNull();
        }
        // Nothing of a refused attach stays behind in the append-only store.
        expect((await node.storage.findAiProvenanceByHash(contentHashOf('Some other text.'), { ownerGhii: ALICE })) as unknown).toMatchObject({ items: [], total: 0 });
        expect((await declare(appWithWord, { attachToMemoryKey: 'essay.two', contentHash: contentHashOf('What the key holds.') })).status).toBe(201);
        expect((await node.recordOnKey(ALICE, 'essay.two'))?.record.level).toBe('original');
        await write(agentWithWord, 'agent.facts', { b: 1, a: [2, 3] });
        expect((await declare(agentWithWord, { attachToMemoryKey: 'agent.facts', content: '{"a":[2,3],"b":1}' })).status).toBe(201);
        expect(await valueOf(gaiiOf('editor', 'alice'), 'agent.facts')).toEqual({ b: 1, a: [2, 3] });
    });
});

describe('the private records of an account', () => {
    it('are read by id and by hash with memory:read or provenance:write, by the person, and by the agent that made them', async () => {
        const row = await node.record('alice', { content: 'A private answer.' });
        const byId = (token?: string) => node.call(`/v1/provenance/${row.id}`, { token });
        const byHash = async (token?: string) => (await node.call(`/v1/provenance/by-hash/${row.contentHash!.replace('sha256:', '')}`, { token })).body.data.count as number;
        const reader = await node.app('alice', 'reader.html', ['memory:read']);

        for (const token of [undefined, app, agent, bob]) {
            expect((await byId(token)).status).toBe(404);
            expect(await byHash(token)).toBe(0);
        }
        for (const token of [person, reader, appWithWord, agentWithWord]) {
            const r = await byId(token);
            expect(r.status).toBe(200);
            expect(r.body.data.provenance.level).toBe('ai-generated');
            expect(await byHash(token)).toBe(1);
        }
        const own = await node.record('alice', { principal: WRITER, content: 'What the agent made.' });
        expect((await node.call(`/v1/provenance/${own.id}`, { token: agent })).status).toBe(200);
    });
});
