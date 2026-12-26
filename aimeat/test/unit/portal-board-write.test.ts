/**
 * @file test/unit/portal-board-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/portal/try-memory, the welcome board's post, with the real routes on a real SQLite
 *   store (security review portion 64, F-6a14dc1661): it is a memory write like any other, so the publish
 *   gate, the signed-in-only level and the archived mark decide it, and it never opens or replaces a stored
 *   record that is not a board. The owner's board and the board of a visitor without an account go on
 *   working, also on a node whose publish gate is on.
 * @usage cd aimeat && pnpm exec vitest run test/unit/portal-board-write.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { portalApiRouter } from '../../src/routes/portal-api.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { ANONYMOUS_SCOPES } from '../../src/auth/anonymous-scopes.js';
import { provenanceUnitNode, ghiiOf, gaiiOf, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const ALICE = ghiiOf('alice');
const HELPER = gaiiOf('helper', 'alice');
const VISITOR = gaiiOf('shared', 'anonymous');
let node: ProvenanceUnitNode;
let person = '';
let app = '';
let agent = '';
let visitor = '';

beforeAll(async () => {
  node = await provenanceUnitNode((config, storage) => [portalApiRouter(config, storage), memoryRouter(config, storage)], { publishGate: 'off', anonymousMode: true });
  person = await node.owner('alice');
  await node.owner('anonymous');
  app = await node.app('alice', 'notes.html', ['memory:write', 'memory:read']);
  agent = await node.agent('helper', 'alice', ['memory:write', 'memory:read']);
  visitor = await node.agent('shared', 'anonymous', [...ANONYMOUS_SCOPES]);
}, 60_000);
beforeEach(() => { node.config.publishGate = 'off'; node.config.contentAccess = 'open'; });
afterAll(async () => { await node.close(); });

const post = (token: string, text: string, boardKey?: string) =>
  node.call('/v1/portal/try-memory', { method: 'POST', token, body: { text, ...(boardKey ? { boardKey } : {}) } });
const texts = async (gaii: string, key: string) =>
  (((await node.storage.getMemory(gaii, key))?.value as { messages?: { msg: string }[] } | undefined)?.messages ?? []).map(m => m.msg);
/** What a reader with no account gets. */
const strangerReads = (gaii: string, key: string) => node.call(`/v1/memory/${encodeURIComponent(gaii)}/${encodeURIComponent(key)}`);
const put = (ownerGaii: string, key: string, value: unknown, visibility: string, more: Record<string, unknown> = {}) => node.storage.setMemory({
  key, ownerGaii, value, visibility, tags: ['mine'], ttlHours: null, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...more,
} as never);

describe('the board works as before', () => {
  it('for the owner: two posts, the newest twenty are kept for 72 hours, and anyone reads them', async () => {
    expect((await post(person, 'first')).body.data).toEqual({ posted: true, count: 1 });
    expect((await post(person, 'second')).body.data).toEqual({ posted: true, count: 2 });
    for (let i = 3; i <= 22; i++) await post(person, `m${i}`);
    const rec = await node.storage.getMemory(ALICE, 'board.public');
    expect(rec).toMatchObject({ visibility: 'public', ttlHours: 72, tags: ['board'] });
    const kept = await texts(ALICE, 'board.public');
    expect([kept.length, kept[0], kept.at(-1)]).toEqual([20, 'm3', 'm22']);
    expect((await strangerReads(ALICE, 'board.public')).body.data.value.messages).toHaveLength(20);
  });

  it('for a visitor without an account, also while the publish gate is on', async () => {
    node.config.publishGate = 'agents-and-apps';
    expect((await post(visitor, 'hello', 'board.welcome')).status).toBe(200);
    expect((await post(visitor, 'hello again', 'board.welcome')).body.data).toEqual({ posted: true, count: 2 });
    expect((await strangerReads(VISITOR, 'board.welcome')).body.data.value.messages.map((m: { msg: string }) => m.msg)).toEqual(['hello', 'hello again']);
  });

  it('for an agent and an app on a node without the gate', async () => {
    expect((await post(agent, 'from the agent', 'board.ours')).status).toBe(200);
    expect((await strangerReads(HELPER, 'board.ours')).status).toBe(200);
    expect((await post(app, 'from the app', 'board.fromapp')).status).toBe(200);
    expect((await strangerReads(ALICE, 'board.fromapp')).status).toBe(200);
  });

  it('for posts that arrive together: each one stays', async () => {
    await Promise.all(['a', 'b', 'c', 'd', 'e'].map(t => post(person, t, 'board.together')));
    expect((await texts(ALICE, 'board.together')).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('the memory write rules hold', () => {
  it('an agent the owner is asked about gets a request, and nobody else reads the text meanwhile', async () => {
    node.config.publishGate = 'agents';
    const r = await post(agent, 'not yet public', 'board.asked');
    expect(r.status).toBe(202);
    expect(r.body.data).toMatchObject({ posted: false, publish_request: { kind: 'memory' } });
    expect((await node.storage.getMemory(HELPER, 'board.asked'))?.visibility).toBe('private');
    expect((await strangerReads(HELPER, 'board.asked')).status).not.toBe(200);
  });

  it('a new post to a board that is public already waits for the same answer', async () => {
    await post(agent, 'one', 'board.waits');
    node.config.publishGate = 'agents';
    const r = await post(agent, 'two', 'board.waits');
    expect(r.status).toBe(202);
    expect(r.body.data).toMatchObject({ posted: false, count: 1 });
    expect(await texts(HELPER, 'board.waits')).toEqual(['one']);
  });

  it('a private record of that name stays private and whole', async () => {
    const mine = { messages: [{ msg: 'secret', t: 'x' }], plan: 'mine' };
    await put(ALICE, 'board.plans', mine, 'private');
    for (const token of [app, person]) {
      const r = await post(token, 'open it', 'board.plans');
      expect([r.status, r.body.error?.code]).toEqual([409, 'NOT_A_PUBLIC_BOARD']);
    }
    expect(await node.storage.getMemory(ALICE, 'board.plans')).toMatchObject({ value: mine, visibility: 'private', ttlHours: null, tags: ['mine'], version: 1 });
  });

  it('a public record that holds no messages is not replaced', async () => {
    await put(ALICE, 'board.rules', { text: 'Be kind.' }, 'public');
    expect((await post(person, 'x', 'board.rules')).body.error?.code).toBe('NOT_A_PUBLIC_BOARD');
    expect(await node.storage.getMemory(ALICE, 'board.rules')).toMatchObject({ value: { text: 'Be kind.' }, ttlHours: null });
  });

  it('on a node that shows its content to its accounts only, the board opens to them, post after post', async () => {
    node.config.contentAccess = 'signed-in';
    expect((await post(person, 'one', 'board.closed')).status).toBe(200);
    expect((await post(person, 'two', 'board.closed')).status).toBe(200);
    expect((await node.storage.getMemory(ALICE, 'board.closed'))?.visibility).toBe('members');
    expect(await texts(ALICE, 'board.closed')).toEqual(['one', 'two']);
  });

  it('an archived board takes no post', async () => {
    await post(person, 'last', 'board.done');
    await node.storage.archiveMemoryByKey('board.done', { archivedRoot: 'board.done', archivedBy: ALICE, archivedAt: new Date().toISOString() });
    const r = await post(person, 'one more', 'board.done');
    expect([r.status, r.body.error?.code]).toEqual([409, 'ARCHIVED']);
    expect(await texts(ALICE, 'board.done')).toEqual(['last']);
  });

  it('a visitor without an account still writes no other key', async () => {
    const r = await node.call('/v1/memory', { method: 'POST', token: visitor, body: { key: 'board.welcome', value: { messages: [] }, visibility: 'public' } });
    expect(r.status).toBe(403);
  });
});
