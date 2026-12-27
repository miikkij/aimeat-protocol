/**
 * @file test/unit/help-erased-helper.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Ask someone who knows, after the account of a helper is erased (security review portion 59,
 *   F-64c5dcb262 and F-241e9b60f7): the questions other people asked keep the answer and no longer name the
 *   helper, a question that waited only for that helper goes on to the next one, and the next person who
 *   registers the released name gets nothing of it. The erasure is the real one (eraseOwner). SQLite
 *   always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/help-erased-helper.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, eraseDuring, holdFirst, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import type { HelpQuestionRecord, HelpRouteRecord } from '../../src/storage/types/help.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { runHelpSweep } from '../../src/services/help/sweep.js';
import { closeQuestion } from '../../src/services/help/close.js';
import { recordAnswer } from '../../src/services/help-record/thread-reply.js';
import { sendQuestion } from '../../src/services/help/internal/delivery.js';

requirePostgresWhenAsked('help-erased-helper');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, helpEnabled: true, helpRerouteHours: 24 } as AimeatConfig;
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });

const HOUR = 3600_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

const question = (owner: string, over: Partial<HelpQuestionRecord> = {}): HelpQuestionRecord => ({
  id: `hq_${randomUUID()}`, ownerGhii: owner, askedBy: owner, subject: 'Choir notes', question: 'How?', tried: '', topics: ['Music'], attachments: [],
  audience: 'people', state: 'open', answeredBy: null, answeredByAi: false, answer: '', thanks: '', rewardMorsels: 0, saved: false, savedConfirmedAt: null,
  stale: false, deadline: new Date(Date.now() + 120 * HOUR).toISOString(), remindedAt: null, version: 1, createdAt: ago(HOUR), updatedAt: ago(HOUR), closedAt: null, ...over,
});
const route = (q: HelpQuestionRecord, helper: string, over: Partial<HelpRouteRecord> = {}): HelpRouteRecord => ({
  id: `hr_${randomUUID()}`, questionId: q.id, helperGhii: helper, conversationId: `conv-${randomUUID()}`, routedAt: ago(HOUR), outcome: 'pending', outcomeAt: null,
  referredTo: null, draft: null, answer: '', answeredByAi: false, keepAllowed: false, ...over,
});
const answered = (helper: string) => ({ state: 'answered' as const, answeredBy: helper, answer: 'Ask the conductor.' });

/** bob asked, alice is the helper whose account goes, and carol is another member. */
async function three(s: TestStorage): Promise<People & { carolGhii: string }> {
  const p = await people(s);
  const carol = `carol${randomUUID().slice(0, 8)}`, carolGhii = `${carol}@${NODE}`;
  await s.createOwner({ name: carol, displayName: carol, publicKey: 'pk', roles: ['owner'], createdAt: now() });
  await s.createGHII({ ghii: carolGhii, username: carol, nodeId: NODE, ownerName: carol, displayName: carol, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
  return { ...p, carolGhii };
}
const erase = (s: TestStorage, p: People) => eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
/** The next person who registers the released name. */
async function registerAgain(s: TestStorage, p: People): Promise<void> {
  await s.createOwner({ name: p.alice, displayName: 'Next', publicKey: 'pk2', roles: ['owner'], createdAt: now() });
  await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Next', verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
}
const person = (ghii: string): CallerContext => ({
  principal: ghii, owner: ghii.split('@')[0], ownerGhii: ghii, kind: 'person', isPerson: true, inPerson: true, visitor: false, scopes: ['*'],
  has: () => true, operator: async () => false, auth: { sub: ghii, owner: ghii.split('@')[0], roles: ['owner'], scopes: ['*'] },
}) as unknown as CallerContext;
const noticesOf = async (s: TestStorage, ghii: string) =>
  (await s.listMemory(ghii, { prefix: 'notif.' })).map(n => (n.value as { type?: string }).type);

describe.each(names)('a helper whose account was erased (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('leaves the kept answer on another person\'s question, with no name, and the next holder of the name is not its helper', async () => {
    const s = storageOf(which);
    const p = await three(s);
    const q = question(p.bobGhii, { ...answered(p.aliceGhii), state: 'solved', saved: true, savedConfirmedAt: ago(HOUR), closedAt: ago(HOUR) });
    await s.createHelpQuestion(q);
    await s.addHelpRoute(route(q, p.aliceGhii, { outcome: 'answered', answer: 'Ask the conductor.', keepAllowed: true }));
    await erase(s, p);
    await registerAgain(s, p);
    expect(await s.getHelpQuestion(q.id)).toMatchObject({ answeredBy: null, answer: 'Ask the conductor.', saved: true, state: 'solved' });
    expect(await s.listHelpRoutesForHelper(p.aliceGhii)).toEqual([]);
  }, 60_000);

  it('leaves no name on the route of the helper who referred a question to them', async () => {
    const s = storageOf(which);
    const p = await three(s);
    const q = question(p.bobGhii);
    await s.createHelpQuestion(q);
    await s.addHelpRoute(route(q, p.carolGhii, { outcome: 'referred', outcomeAt: ago(HOUR), referredTo: p.aliceGhii }));
    await erase(s, p);
    expect(await s.listHelpRoutes(q.id)).toMatchObject([{ helperGhii: p.carolGhii, outcome: 'referred', referredTo: null }]);
  }, 60_000);

  it('the asker marks an answered question solved, and another helper\'s answer keeps its name', async () => {
    const s = storageOf(which);
    const p = await three(s);
    const mine = question(p.bobGhii, answered(p.aliceGhii)), other = question(p.bobGhii, answered(p.carolGhii));
    for (const [q, helper] of [[mine, p.aliceGhii], [other, p.carolGhii]] as const) {
      await s.createHelpQuestion(q);
      await s.addHelpRoute(route(q, helper, { outcome: 'answered', answer: 'Ask the conductor.' }));
    }
    await erase(s, p);
    const closed = await closeQuestion({ storage: s, config }, person(p.bobGhii), mine.id, { action: 'solved' });
    expect(closed.ok ? closed.data.state : `${closed.status} ${closed.code}`).toBe('solved');
    expect(await s.getHelpQuestion(mine.id)).toMatchObject({ answeredBy: null, answer: 'Ask the conductor.' });
    expect(await s.getHelpQuestion(other.id)).toMatchObject({ state: 'answered', answeredBy: p.carolGhii, version: 1 });
  }, 60_000);

  it('a question that waited only for them goes on to the next helper, or its asker is told that nobody is left', async () => {
    const s = storageOf(which);
    const p = await three(s);
    const topic = `Topic${randomUUID().slice(0, 8)}`;
    const goesOn = question(p.bobGhii, { topics: [topic] }), nobody = question(p.bobGhii, { topics: [`Alone${randomUUID().slice(0, 8)}`] });
    for (const q of [goesOn, nobody]) {
      await s.createHelpQuestion(q);
      await s.addHelpRoute(route(q, p.aliceGhii, { draft: { answer: 'A draft.', by: p.star, at: ago(HOUR) } }));
    }
    await s.putHelpParticipant({
      ownerGhii: p.carolGhii, helper: true, asker: null, topics: [topic], audience: 'node', capPerWeek: 5, status: 'available', statusUntil: null,
      aiMode: 'draft', autoTopics: [], aiMaySend: true, agentsMayAsk: false, createdAt: ago(HOUR), updatedAt: ago(HOUR),
    });
    await erase(s, p);
    expect(JSON.stringify(await s.listHelpRoutes(goesOn.id))).not.toContain(p.alice);
    await runHelpSweep({ storage: s, config }, new Date(Date.now() + 26 * HOUR));
    expect((await s.listHelpRoutes(goesOn.id)).filter(r => r.outcome === 'pending').map(r => r.helperGhii)).toEqual([p.carolGhii]);
    expect(await noticesOf(s, p.bobGhii)).toContain('help_nobody');
    expect((await s.getHelpQuestion(nobody.id))?.state).toBe('open');
  }, 60_000);

  it('the asker can cancel a question that waited for them', async () => {
    const s = storageOf(which);
    const p = await three(s);
    const q = question(p.bobGhii);
    await s.createHelpQuestion(q);
    await s.addHelpRoute(route(q, p.aliceGhii));
    await erase(s, p);
    expect(await closeQuestion({ storage: s, config }, person(p.bobGhii), q.id, { action: 'cancel' })).toMatchObject({ ok: true, data: { state: 'cancelled' } });
  }, 60_000);

  it('a kept answer that nobody can confirm any more is marked out of date at its review time', async () => {
    const s = storageOf(which);
    const p = await three(s);
    const old = ago(400 * 24 * HOUR);
    const q = question(p.bobGhii, { ...answered(p.aliceGhii), state: 'solved', saved: true, savedConfirmedAt: old, closedAt: old, createdAt: old });
    await s.createHelpQuestion(q);
    await erase(s, p);
    await runHelpSweep({ storage: s, config });
    expect(await s.getHelpQuestion(q.id)).toMatchObject({ stale: true, saved: true, answer: 'Ask the conductor.', answeredBy: null });
  }, 60_000);

  it('an answer on its way at the erasure does not write the name back', async () => {
    const s = storageOf(which);
    const p = await three(s);
    const q = question(p.bobGhii);
    const r = route(q, p.aliceGhii);
    await s.createHelpQuestion(q);
    await s.addHelpRoute(r);
    const held = holdFirst(s, 'updateHelpQuestion', 'before', a => (a[0] as HelpQuestionRecord).id === q.id);
    await eraseDuring(s, p, held, recordAnswer({ storage: s, config }, q, r, 'Ask the conductor.', false, true));
    held.restore();
    expect(JSON.stringify([await s.getHelpQuestion(q.id), await s.listHelpRoutes(q.id)])).not.toContain(p.alice);
  }, 60_000);

  it('the asker names them as the one who solved it while the account goes: the name does not come back', async () => {
    const s = storageOf(which);
    const p = await three(s);
    const q = question(p.bobGhii, answered(p.carolGhii));
    await s.createHelpQuestion(q);
    await s.addHelpRoute(route(q, p.carolGhii, { outcome: 'answered', answer: 'Ask the conductor.' }));
    await s.addHelpRoute(route(q, p.aliceGhii, { outcome: 'answered', answer: 'Look in the library.' }));
    const held = holdFirst(s, 'updateHelpQuestion', 'before', a => (a[0] as HelpQuestionRecord).id === q.id);
    const solving = closeQuestion({ storage: s, config }, person(p.bobGhii), q.id, { action: 'solved', helper: p.alice });
    await eraseDuring(s, p, held, solving);
    held.restore();
    expect(await solving).toMatchObject({ ok: false, status: 409, code: 'CHANGED' });
    expect(await s.getHelpQuestion(q.id)).toMatchObject({ state: 'answered', answeredBy: p.carolGhii });
  }, 60_000);

  it('a question sent to them at the moment the account goes is not left waiting under the released name', async () => {
    const s = storageOf(which);
    const p = await three(s);
    const q = question(p.bobGhii);
    await s.createHelpQuestion(q);
    const held = holdFirst(s, 'addHelpRoute', 'before', a => (a[0] as HelpRouteRecord).questionId === q.id);
    const sending = sendQuestion({ storage: s, config }, q, p.aliceGhii, ['Music']);
    await eraseDuring(s, p, held, sending);
    held.restore();
    expect(await sending).toMatchObject({ ok: false, status: 409 });
    await registerAgain(s, p);
    expect(await s.listHelpRoutesForHelper(p.aliceGhii)).toEqual([]);
  }, 60_000);
});
