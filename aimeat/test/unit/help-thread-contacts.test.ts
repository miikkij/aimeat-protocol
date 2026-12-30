/**
 * @file test/unit/help-thread-contacts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Ask someone who knows, and the two accounts a question connects.
 *   - The question's own thread is open to both of them, and nothing else is: a message the asker writes
 *     outside it is a contact request, as without a question.
 *   - A deactivated or read-only account asks nobody and is asked nothing, and its waiting question goes
 *     on when the account is active again.
 *   SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/help-thread-contacts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { askQuestion, takeFromBoard } from '../../src/services/help/questions.js';
import { closeQuestion } from '../../src/services/help/close.js';
import { respondToQuestion } from '../../src/services/help/respond.js';
import { runHelpSweep } from '../../src/services/help/sweep.js';
import { sendDirectMessage } from '../../src/services/message/send.js';

requirePostgresWhenAsked('help-thread-contacts');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const base = { ...loadConfig().config, nodeId: NODE, helpEnabled: true, helpBoardEnabled: true, helpRerouteHours: 24, helpAskPerDay: 0 } as AimeatConfig;
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });

const person = (ghii: string): CallerContext => ({
  principal: ghii, owner: ghii.split('@')[0], ownerGhii: ghii, kind: 'person', isPerson: true, inPerson: true, visitor: false, scopes: ['*'],
  has: () => true, operator: async () => false, auth: { sub: ghii, owner: ghii.split('@')[0], roles: ['owner'], scopes: ['*'] },
}) as unknown as CallerContext;

async function helper(s: TestStorage, ghii: string): Promise<void> {
  await s.putHelpParticipant({
    ownerGhii: ghii, helper: true, topics: ['Music'], audience: 'node', asker: null, capPerWeek: 20, status: 'available', statusUntil: null,
    aiMode: 'draft', autoTopics: [], aiMaySend: false, agentsMayAsk: false, createdAt: now(), updatedAt: now(),
  } as never);
}

interface World { s: TestStorage; p: People; carol: string; deps: { storage: TestStorage; config: AimeatConfig } }
/** alice asks; bob and carol receive questions about music. */
async function world(which: string, over: Partial<AimeatConfig> = {}): Promise<World> {
  const s = storageOf(which);
  for (const h of await s.listHelpers({ limit: 1000 })) await s.putHelpParticipant({ ...h, helper: false });
  const p = await people(s);
  const other = await people(s);
  await helper(s, p.bobGhii);
  return { s, p, carol: other.bobGhii, deps: { storage: s, config: { ...base, ...over } } };
}
const ask = async (w: World, extra: Record<string, unknown> = {}) => {
  const r = await askQuestion(w.deps, person(w.p.aliceGhii), { subject: 'Choir notes', question: 'Where are they kept?', topics: ['Music'], ...extra });
  if (!r.ok) throw new Error(`${r.status} ${r.code} ${r.message}`);
  return r.data;
};
const send = (w: World, from: string, to: string, body: string, conversationId?: string) =>
  sendDirectMessage({ storage: w.s, config: w.deps.config, peers: new Map() }, {
    senderGhii: from, recipientGhii: to, body, conversationId, sendLimit: 'exempt', senderInPerson: true, senderScopes: ['*'],
  });
const setAccount = (w: World, name: string, over: Record<string, unknown>) => w.s.updateOwner(name, over as never);
const threadOf = async (w: World, id: string, at = 0) => (await w.s.listHelpRoutes(id)).sort((a, b) => a.routedAt.localeCompare(b.routedAt))[at];

describe.each(names)('a question opens its own thread and nothing else (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('an ordinary message of the asker is a contact request, also after the question was cancelled', async () => {
    const w = await world(which);
    const { question, sent_to } = await ask(w);
    expect(sent_to.map(x => x.ghii)).toEqual([w.p.bobGhii]);
    const closed = await closeQuestion(w.deps, person(w.p.aliceGhii), question.id, { action: 'cancel' });
    expect(closed.ok).toBe(true);
    const sent = await send(w, w.p.aliceGhii, w.p.bobGhii, 'Buy my tickets.');
    expect(sent).toMatchObject({ ok: true, awaitingApproval: true });
    expect((await w.s.getContact(w.p.bobGhii, w.p.aliceGhii))?.state).toBe('pending');
  }, 60_000);

  it('both sides go on writing in the thread, and the helper who answers there opens nothing else', async () => {
    const w = await world(which);
    const { question } = await ask(w);
    const thread = (await threadOf(w, question.id)).conversationId;
    const inBob = await w.s.listConversation(w.p.bobGhii, thread, {});
    expect(inBob.messages.map(m => m.body.split('\n')[0])).toEqual(['Where are they kept?']);
    // The helper simply replies in the thread: that is the answer, and it arrives.
    expect(await send(w, w.p.bobGhii, w.p.aliceGhii, 'In the green folder.', thread)).toMatchObject({ ok: true, awaitingApproval: false });
    expect((await w.s.getHelpQuestion(question.id))?.state).toBe('answered');
    // The asker asks further, and the helper answers again.
    expect(await send(w, w.p.aliceGhii, w.p.bobGhii, 'Which shelf?', thread)).toMatchObject({ ok: true, awaitingApproval: false });
    expect(await send(w, w.p.bobGhii, w.p.aliceGhii, 'The top one.', thread)).toMatchObject({ ok: true, awaitingApproval: false });
    expect((await w.s.listConversation(w.p.aliceGhii, thread, {})).messages).toHaveLength(4);
    expect(await send(w, w.p.aliceGhii, w.p.bobGhii, 'Buy my tickets.')).toMatchObject({ ok: true, awaitingApproval: true });
  }, 60_000);

  it('the thread stays open while the node lets one message wait until it is accepted', async () => {
    const w = await world(which, { messagesOneUntilAccepted: true });
    const { question } = await ask(w);
    const thread = (await threadOf(w, question.id)).conversationId;
    for (const body of ['One more thing.', 'And another.']) {
      expect(await send(w, w.p.aliceGhii, w.p.bobGhii, body, thread)).toMatchObject({ ok: true, awaitingApproval: false });
    }
    expect(await send(w, w.p.aliceGhii, w.p.bobGhii, 'Buy my tickets.')).toMatchObject({ ok: true });
    expect(await send(w, w.p.aliceGhii, w.p.bobGhii, 'Buy them now.')).toMatchObject({ ok: false, code: 'AWAITING_ACCEPTANCE' });
  }, 60_000);

  it('a block holds in the thread, and an accepted contact stays accepted', async () => {
    const w = await world(which);
    await w.s.setContactState(w.p.bobGhii, w.p.aliceGhii, 'accepted');
    const { question } = await ask(w);
    const thread = (await threadOf(w, question.id)).conversationId;
    expect(await send(w, w.p.aliceGhii, w.p.bobGhii, 'Hello.')).toMatchObject({ ok: true, awaitingApproval: false });
    await w.s.setContactState(w.p.bobGhii, w.p.aliceGhii, 'blocked');
    expect(await send(w, w.p.aliceGhii, w.p.bobGhii, 'Still there?', thread)).toMatchObject({ ok: false, code: 'BLOCKED' });
  }, 60_000);

  it("a third account's message under the thread's id is a contact request", async () => {
    const w = await world(which);
    const { question } = await ask(w);
    const thread = (await threadOf(w, question.id)).conversationId;
    expect(await send(w, w.carol, w.p.bobGhii, 'Hello from outside.', thread)).toMatchObject({ ok: true, awaitingApproval: true });
  }, 60_000);
});

describe.each(names)('an account that does not act asks nobody and is asked nothing (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));
  const later = () => new Date(Date.now() + 30 * 3600_000);

  it.each([['deactivated', 'disabledAt'], ['read only', 'readOnlyAt']])('a helper whose account is %s is passed over, and asked again when it is active', async (_label, field) => {
    const w = await world(which);
    await helper(w.s, w.carol);
    await setAccount(w, w.p.bob, { [field]: now() });
    for (let i = 0; i < 2; i++) expect((await ask(w)).sent_to.map(x => x.ghii)).toEqual([w.carol]);
    await setAccount(w, w.p.bob, { [field]: null });
    expect((await ask(w)).sent_to.map(x => x.ghii)).toEqual([w.p.bobGhii]);
  }, 60_000);

  it('the hourly round keeps the question of a deactivated asker where it is, and goes on with it afterwards', async () => {
    const w = await world(which);
    const { question } = await ask(w);
    await helper(w.s, w.carol);
    await setAccount(w, w.p.alice, { disabledAt: now() });
    await runHelpSweep(w.deps, later());
    expect((await w.s.listHelpRoutes(question.id)).map(r => [r.helperGhii, r.outcome])).toEqual([[w.p.bobGhii, 'pending']]);
    await setAccount(w, w.p.alice, { disabledAt: null });
    await runHelpSweep(w.deps, later());
    expect((await threadOf(w, question.id, 1)).helperGhii).toBe(w.carol);
  }, 60_000);

  it('a pass, a referral and the shared list send nothing in the name of a deactivated asker', async () => {
    const w = await world(which);
    const { question } = await ask(w);
    await helper(w.s, w.carol);
    const shared = await askQuestion(w.deps, person(w.p.aliceGhii), { subject: 'Notes', question: 'Who has them?', topics: ['Music'], to_board: true });
    await setAccount(w, w.p.alice, { disabledAt: now() });
    expect(await respondToQuestion(w.deps, person(w.p.bobGhii), question.id, { action: 'refer', to: w.carol })).toMatchObject({ ok: false, status: 409, code: 'ASKER_PAUSED' });
    expect((await threadOf(w, question.id)).outcome).toBe('pending');
    expect((await respondToQuestion(w.deps, person(w.p.bobGhii), question.id, { action: 'pass' })).ok).toBe(true);
    expect(await w.s.listHelpRoutes(question.id)).toHaveLength(1);
    if (!shared.ok) throw new Error(shared.message);
    expect(shared.data.question.audience).toBe('board');
    expect(await takeFromBoard(w.deps, person(w.carol), shared.data.question.id)).toMatchObject({ ok: false, status: 409, code: 'ASKER_PAUSED' });
    await setAccount(w, w.p.alice, { disabledAt: null });
    expect((await takeFromBoard(w.deps, person(w.carol), shared.data.question.id)).ok).toBe(true);
  }, 60_000);
});
