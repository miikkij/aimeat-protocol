/**
 * @file test/unit/content-risk-outside-holder.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Content from outside that is published into a workspace is marked and held on the record of
 *   whoever holds it (security review portion 41): an incoming webhook's message, a public form's submission
 *   and a visitor's turn in a conversation. The publish keeps a record under the member who held it, and an
 *   agent's under its person, so the account of the webhook or the form is not always the holder. Through
 *   the webhook service and the real form routes on a real SQLite storage, in a workspace whose rule is
 *   `on_intake: hold`.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-outside-holder.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createOrganismHelpers } from '../../src/routes/organisms/shared.js';
import { registerOrganismIntakeRoutes } from '../../src/routes/organisms/intake.js';
import { registerOrganismIntakeThreadRoutes } from '../../src/routes/organisms/intake-thread.js';
import { newThreadToken, threadIdOf } from '../../src/services/intake/thread.js';
import { receive } from '../../src/services/receivers/receive.js';
import { getRiskMarks } from '../../src/services/content-record/risk-store.js';
import { INJECTION, NODE, ORG, ROOT, WS, ghii } from '../helpers/content-risk-world.js';
import { makeMembers, refOf, type Members } from '../helpers/content-risk-members.js';

const [ALICE, BOB, CAROL] = [ghii('alice'), ghii('bob'), ghii('carol')];
const AGENT = `claude#${ALICE}`;
const T = '2026-12-01T00:00:00.000Z';
let m: Members;

beforeEach(async () => {
  m = await makeMembers();
  await m.w.workspaceRisk({ on_intake: 'hold', on_shared_write: 'hold' });
});
afterEach(async () => { await m.close(); });

const point = async (owner: string, key: string) => (await getRiskMarks(m.w.deps, { kind: 'memory', owner, key }))?.point;

describe('an incoming webhook into a record space', () => {
  const LEAD = `${ROOT}.shared.notes.lead.latest`;
  const send = (markdown: string) => receive(m.w.deps as never, {
    ownerGhii: ALICE, owner: 'alice', name: 'form', principal: `receiver:alice/form@${NODE}`,
    receiver: {
      uid: 'u-form', name: 'form', displayName: 'Form', target: { kind: 'records', organismId: ORG, ws: WS, space: 'shared.notes' }, schema: null, verbs: ['write'],
      limits: { perMinute: 60, perDay: 100, maxBytes: 100_000 }, visibility: 'private', state: 'active', keyHash: null, keyId: null, createdAt: T, createdBy: ALICE, expiresAt: '2099-01-01T00:00:00.000Z',
    },
  } as never, {
    method: 'POST', sub: 'lead', body: { id: 'lead', title: 'Lead', markdown }, contentType: 'application/json', bytes: 100, idempotencyKey: null, ifMatch: null, dryRun: false,
  });

  it('a message that replaces a record another member holds is held there, and the workspace decides it', async () => {
    await m.w.publish('carol', 'lead', { id: 'lead', title: 'Lead', markdown: 'The numbers.' });
    expect((await send(INJECTION)).status).toBe(201);
    await m.settled();
    expect(await m.w.storage.getMemory(ALICE, LEAD)).toBeNull();
    expect(await point(CAROL, LEAD)).toBe('intake');
    expect(await m.held(CAROL, 'bob', LEAD)).toBe(true);
    expect((await m.list('held')).map((i) => i.ref)).toEqual([refOf(CAROL, LEAD)]);
  });

  it('the same message sent again over an agent\'s record is held where the record is', async () => {
    const agent = `claude#${CAROL}`;
    await m.w.put(agent, LEAD, { id: 'lead', title: 'Lead', markdown: INJECTION });
    expect(await send(INJECTION)).toMatchObject({ status: 201, data: { published: false } });
    await m.settled();
    expect(await m.held(agent, 'bob', LEAD)).toBe(true);
  });

  it('use kept: a new record is held under the webhook\'s owner, and clean words are held from nobody', async () => {
    expect((await send(INJECTION)).status).toBe(201);
    await m.settled();
    expect(await m.held(ALICE, 'bob', LEAD)).toBe(true);
    expect((await send('The numbers.')).status).toBe(201);
    await m.settled();
    expect(await m.held(ALICE, 'bob', LEAD)).toBe(false);
    expect(await m.list('held')).toEqual([]);
  });
});

describe('a public form', () => {
  const THREAD = { replyNamespace: 'chat.replies', signalNamespace: 'chat.signals', maxTurns: 20, maxChars: 2000, ttlDays: 30, maxAgentTurnsPerDay: 300 };
  const form = (formId: string, extra: Record<string, unknown>) => ({
    formId, orgId: ORG, ws: WS, ownerGhii: ALICE, allowedFields: ['name'], requiredFields: [], defaults: {}, mode: 'publish', honeypotField: null, enabled: true,
    discoverable: true, maxPerDay: null, title: formId, fields: [{ key: 'name' }], successMessage: '', redirectUrl: null, createdAt: T, updatedAt: T, namespace: 'shared.leads', ...extra,
  });
  const space = (name: string, namespace: string) => ({ name, namespace, mode: 'records', backing: 'memory', writeRole: 'member' });
  let server: Server;
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/intake/${ORG}/${WS}/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: r.status, data: ((await r.json()) as { data?: Record<string, unknown> }).data ?? {} };
  };
  const holderOf = async (key: string): Promise<string[]> => (await m.w.storage.getMemoryByKeysAnyOwner([key])).map((r) => r.ownerGaii);

  beforeEach(async () => {
    await m.w.put(ALICE, `${ROOT}.meta.manifest`, { manifestVersion: '1', name: 'Notes', kind: 'project', objectTypes: [
      space('leads', 'shared.leads'), space('thread', 'chat.threads'), space('reply', 'chat.replies'), space('signal', 'chat.signals'),
    ] });
    const router = express.Router();
    const H = createOrganismHelpers(m.w.config, m.w.storage);
    registerOrganismIntakeRoutes(router, m.w.config, m.w.storage, H);
    registerOrganismIntakeThreadRoutes(router, m.w.config, m.w.storage, H);
    server = express().use(express.json()).use(router).listen(0);
  });
  afterEach(() => { server.close(); });

  it('a submission to a form that an agent stored is held under the person who holds the record', async () => {
    await m.w.storage.createAgent({
      name: 'claude', gaii: AGENT, owner: 'alice', publicKey: 'pk-claude', defaultScopes: ['memory:write', 'organism:write'],
      trustScore: 50, morselBalance: 0, capabilities: [], createdAt: T, lastSeen: T,
    } as never);
    await m.w.put(AGENT, `${ROOT}.meta.intake.contact`, form('contact', { ownerGhii: AGENT }));
    const r = await post('contact', { name: INJECTION });
    expect(r).toMatchObject({ status: 200, data: { ok: true, mode: 'publish' } });
    const key = `${ROOT}.shared.leads.${r.data.id as string}.latest`;
    await m.settled();
    expect(await holderOf(key)).toEqual([ALICE]);
    expect(await m.held(ALICE, 'bob', key)).toBe(true);
    expect((await m.list('held')).map((i) => i.ref)).toEqual([refOf(ALICE, key)]);
  });

  it('use kept: a person\'s form, as a published record and as a draft, and clean words', async () => {
    await m.w.put(ALICE, `${ROOT}.meta.intake.contact`, form('contact', {}));
    await m.w.put(ALICE, `${ROOT}.meta.intake.reviewed`, form('reviewed', { mode: 'draft' }));
    for (const [id, copy] of [['contact', 'latest'], ['reviewed', 'draft']] as const) {
      for (const [name, held] of [[INJECTION, true], ['Visitor', false]] as const) {
        const r = await post(id, { name });
        expect(r.status).toBe(200);
        await m.settled();
        expect([id, name, await m.held(ALICE, 'bob', `${ROOT}.shared.leads.${r.data.id as string}.${copy}`)]).toEqual([id, name, held]);
      }
    }
  });

  describe('a conversation', () => {
    const token = newThreadToken();
    const KEY = `${ROOT}.chat.threads.${threadIdOf(token)!}.latest`;
    const started = (holder: string) => m.w.put(holder, KEY, {
      id: threadIdOf(token), form_id: 'chat', started_at: T, updated_at: T, turns: [{ text: 'Hello.', at: T }], signalled_turn: 1,
    });
    beforeEach(() => m.w.put(ALICE, `${ROOT}.meta.intake.chat`, form('chat', { namespace: 'chat.threads', allowedFields: [], fields: [], thread: THREAD })));

    it('a turn in a conversation that another account holds is held there', async () => {
      await started(BOB);
      expect(await post('chat/thread', { token, text: INJECTION })).toMatchObject({ status: 200, data: { ok: true, turn: 2 } });
      await m.settled();
      expect(await holderOf(KEY)).toEqual([BOB]);
      expect(await point(BOB, KEY)).toBe('intake');
      expect(await m.held(BOB, 'carol', KEY)).toBe(true);
    });

    it('use kept: a turn in a conversation of the form\'s owner is held, and a clean one is not', async () => {
      await started(ALICE);
      expect((await post('chat/thread', { token, text: 'When are you open?' })).status).toBe(200);
      await m.settled();
      expect(await m.held(ALICE, 'carol', KEY)).toBe(false);
      const first = await post('chat/thread', { text: INJECTION });
      expect(first.status).toBe(200);
      await m.settled();
      expect(await m.held(ALICE, 'carol', `${ROOT}.chat.threads.${threadIdOf(first.data.thread_token)!}.latest`)).toBe(true);
    });
  });
});
