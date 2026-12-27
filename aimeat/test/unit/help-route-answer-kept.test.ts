/**
 * @file test/unit/help-route-answer-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Ask someone who knows: a helper's answer stays on its route while another write of the same
 *   route is under way (security review portion 59, F-7ec191378d and F-a9ee8e54c3). The hourly sweep, the
 *   helper's AI with a draft, the asker's cancel and the helper's own pass each hold a copy of the route
 *   from before the answer. The timeout, the draft and the cancel of a route nobody answered work as
 *   before. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/help-route-answer-kept.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, holdFirst, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import type { HelpQuestionRecord, HelpRouteRecord } from '../../src/storage/types/help.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { runHelpSweep } from '../../src/services/help/sweep.js';
import { closeQuestion } from '../../src/services/help/close.js';
import { respondToQuestion } from '../../src/services/help/respond.js';
import { holdAsDraft, recordAnswer } from '../../src/services/help-record/thread-reply.js';

requirePostgresWhenAsked('help-route-answer-kept');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, helpEnabled: true, helpRerouteHours: 24 } as AimeatConfig;
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });

/** alice asked, and the question waits with bob. */
async function asked(s: TestStorage): Promise<{ p: People; q: HelpQuestionRecord; route: HelpRouteRecord; deps: { storage: TestStorage; config: AimeatConfig } }> {
  const p = await people(s);
  const at = new Date(Date.now() - 30 * 3600_000).toISOString();
  const q: HelpQuestionRecord = {
    id: `hq_${randomUUID()}`, ownerGhii: p.aliceGhii, askedBy: p.aliceGhii, subject: 'Choir notes', question: 'How?', tried: '', topics: ['Music'], attachments: [],
    audience: 'people', state: 'open', answeredBy: null, answeredByAi: false, answer: '', thanks: '', rewardMorsels: 0, saved: false, savedConfirmedAt: null,
    stale: false, deadline: new Date(Date.now() + 5 * 86_400_000).toISOString(), remindedAt: null, version: 1, createdAt: at, updatedAt: at, closedAt: null,
  };
  const route: HelpRouteRecord = {
    id: `hr_${randomUUID()}`, questionId: q.id, helperGhii: p.bobGhii, conversationId: `conv-${randomUUID()}`, routedAt: at, outcome: 'pending', outcomeAt: null,
    referredTo: null, draft: null, answer: '', answeredByAi: false, keepAllowed: false,
  };
  await s.createHelpQuestion(q);
  await s.addHelpRoute(route);
  return { p, q, route, deps: { storage: s, config } };
}
const person = (ghii: string): CallerContext => ({
  principal: ghii, owner: ghii.split('@')[0], ownerGhii: ghii, kind: 'person', isPerson: true, inPerson: true, visitor: false, scopes: ['*'],
  has: () => true, operator: async () => false, auth: { sub: ghii, owner: ghii.split('@')[0], roles: ['owner'], scopes: ['*'] },
}) as unknown as CallerContext;
const routeOf = async (s: TestStorage, q: HelpQuestionRecord) => (await s.listHelpRoutes(q.id))[0];

describe.each(names)("a helper's answer stays (%s)", which => {
  beforeEach(() => setThisNodeId(NODE));

  /** `other` is stopped before it writes the route, and bob answers meanwhile. */
  async function answersDuring(other: (x: Awaited<ReturnType<typeof asked>>) => Promise<unknown>) {
    const s = storageOf(which);
    const x = await asked(s);
    const held = holdFirst(s, 'updateHelpRoute', 'before', a => (a[0] as HelpRouteRecord).id === x.route.id);
    const running = other(x);
    await Promise.race([held.began, running.then(r => { throw new Error(`ended before it wrote the route: ${JSON.stringify(r)}`); })]);
    await recordAnswer(x.deps, (await s.getHelpQuestion(x.q.id))!, x.route, 'Ask the conductor.', false, true);
    held.release();
    const answer = await running;
    held.restore();
    return { s, x, answer };
  }

  it('when the hourly sweep reaches the route with the copy it read before, and the asker can thank the helper', async () => {
    const { s, x } = await answersDuring(y => runHelpSweep(y.deps));
    expect(await routeOf(s, x.q)).toMatchObject({ outcome: 'answered', answer: 'Ask the conductor.', keepAllowed: true });
    const closed = await closeQuestion(x.deps, person(x.p.aliceGhii), x.q.id, { action: 'solved', thanks: 'Thank you' });
    expect(closed.ok ? closed.data.state : `${closed.status} ${closed.code}`).toBe('solved');
  }, 60_000);

  it("when the helper's AI stores a draft it wrote before the answer, and nobody is told of a draft", async () => {
    const { s, x } = await answersDuring(y => holdAsDraft(y.deps, y.q, y.route, 'Maybe the library.', `helper#${y.p.bobGhii}`));
    expect(await routeOf(s, x.q)).toMatchObject({ outcome: 'answered', answer: 'Ask the conductor.', draft: null });
    const told = (await s.listMemory(x.p.bobGhii, { prefix: 'notif.' })).map(n => (n.value as { type?: string }).type);
    expect(told).not.toContain('help_draft');
  }, 60_000);

  it('when the helper passes the question at the same moment: the pass is told that it is answered', async () => {
    const { s, x, answer } = await answersDuring(y => respondToQuestion(y.deps, person(y.p.bobGhii), y.q.id, { action: 'pass' }));
    expect(answer).toMatchObject({ ok: false, status: 409, code: 'ALREADY_DONE' });
    expect(await routeOf(s, x.q)).toMatchObject({ outcome: 'answered', answer: 'Ask the conductor.' });
  }, 60_000);

  it('when the asker cancels: the route keeps the answer that came first', async () => {
    const { s, x } = await answersDuring(y => closeQuestion(y.deps, person(y.p.aliceGhii), y.q.id, { action: 'cancel' }));
    expect(await routeOf(s, x.q)).toMatchObject({ outcome: 'answered', answer: 'Ask the conductor.' });
    expect((await s.getHelpQuestion(x.q.id))?.state).toBe('cancelled');
  }, 60_000);

  it('an answer given after the sweep closed the route for lateness is kept too', async () => {
    const s = storageOf(which);
    const x = await asked(s);
    // Bob's reply is being recorded from the route as he read it; the sweep ends the route meanwhile.
    const held = holdFirst(s, 'updateHelpRoute', 'before', a => (a[0] as HelpRouteRecord).outcome === 'answered');
    const answering = recordAnswer(x.deps, x.q, x.route, 'Ask the conductor.', false, false);
    await held.began;
    await runHelpSweep(x.deps);
    expect((await routeOf(s, x.q)).outcome).toBe('timeout');
    held.release();
    await answering;
    held.restore();
    expect(await routeOf(s, x.q)).toMatchObject({ outcome: 'answered', answer: 'Ask the conductor.' });
    expect(await s.getHelpQuestion(x.q.id)).toMatchObject({ state: 'answered', answeredBy: x.p.bobGhii });
  }, 60_000);

  it('a route nobody answered times out, takes a draft and is passed, as before', async () => {
    const s = storageOf(which);
    const x = await asked(s);
    await holdAsDraft(x.deps, x.q, x.route, 'Maybe the library.', `helper#${x.p.bobGhii}`);
    expect(await routeOf(s, x.q)).toMatchObject({ outcome: 'pending', draft: { answer: 'Maybe the library.' } });
    await runHelpSweep(x.deps);
    expect((await routeOf(s, x.q)).outcome).toBe('timeout');
    const y = await asked(s);
    expect(await respondToQuestion(y.deps, person(y.p.bobGhii), y.q.id, { action: 'pass' })).toMatchObject({ ok: true, data: { outcome: 'passed' } });
    expect(await routeOf(s, y.q)).toMatchObject({ outcome: 'passed', outcomeAt: expect.stringMatching(/^2/) });
    expect(now() > y.q.createdAt).toBe(true);
  }, 60_000);
});
