/**
 * @file test/unit/board-reply-release-outlives-notice-extension.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A notice that gets more time keeps its replies as long (portion 59). What the board's
 *   keeper decided on a reply's content risk marks stays as long as the reply: the entry was stored with
 *   the reply's first end time, and the first write to the risk record after that time removed it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/board-reply-release-outlives-notice-extension.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INJECTION, aiOf, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';
import { hashText } from '../../src/services/content/internal/risk-core.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { listRiskItemsFor, releaseHeldFor } from '../../src/services/content/internal/risk-hold.js';
import { heldFromReader } from '../../src/services/content/risk-read.js';
import { getRiskMarks, putRiskMarks } from '../../src/services/content-record/risk-store.js';
import { createBoardReply, updateBoardPost } from '../../src/services/boards/post.js';

const BOARD = 'board-choir';
const HOUR = 3600_000;
const owner = (name: string) => ({ gaii: ghii(name), roles: ['owner'], auth: { sub: name, owner: name, roles: ['owner'], scopes: [] } as never });

let w: RiskWorld;
let start: number;
beforeEach(async () => {
  w = await makeRiskWorld();
  start = Date.now();
  await w.personRisk('alice', { on_shared_write: 'hold' });
  await w.storage.createBoard({ id: BOARD, name: 'Choir', visibility: 'public', ownerGaii: ghii('alice'), allowedGaiis: [], createdAt: new Date().toISOString() });
  await w.storage.createPost({
    id: 'notice', boardId: BOARD, authorGaii: ghii('alice'), title: 'Rehearsal', body: 'Friday at six.', tags: [], reactions: {},
    createdAt: new Date().toISOString(), ttlExpiresAt: new Date(start + 2 * HOUR).toISOString(),
  });
});
afterEach(async () => { await flushContentRisk(); vi.useRealTimers(); w.close(); });

const reply = async (by: string, body: string): Promise<string> => {
  const r = await createBoardReply(w.deps, owner(by), { boardId: BOARD, postId: 'notice', body, pipeline: 'test' } as never);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  await flushContentRisk();
  return r.reply.id;
};
const held = (id: string) => heldFromReader(w.deps, aiOf('carol'), { kind: 'board', owner: ghii('alice'), boardId: BOARD, id });

/** Bob's reply is held and alice releases it; then alice gives the notice 48 hours. */
async function releasedAndExtended(): Promise<string> {
  const id = await reply('bob', INJECTION);
  expect(await held(id), 'held at first').toBe(true);
  const item = (await listRiskItemsFor(w.deps, w.decider('alice'))).find(i => i.ref.includes(id));
  await releaseHeldFor(w.deps, w.decider('alice'), item!.ref, item!.content_hash);
  expect(await held(id), 'released').toBe(false);
  expect((await updateBoardPost(w.deps, owner('alice'), { boardId: BOARD, postId: 'notice', ttlHours: 48 })).ok).toBe(true);
  return id;
}

describe('a released reply under a notice that got more time', () => {
  it('control: stays released after another reply is marked, before the first end time', async () => {
    const id = await releasedAndExtended();
    await reply('carol', `${INJECTION} Second.`);
    expect(await held(id)).toBe(false);
  });

  it('stays released after another reply is marked, past the first end time', async () => {
    const id = await releasedAndExtended();
    vi.useFakeTimers({ toFake: ['Date'], now: start + 3 * HOUR });
    expect((await w.storage.getPost(BOARD, id))?.id, 'the reply is still there').toBe(id);
    expect(await held(id), 'released before the other write').toBe(false);
    await reply('carol', `${INJECTION} Second.`);
    expect(await held(id), 'released after the other write').toBe(false);
  });

  it('stays held when a model marked it, past the first end time', async () => {
    const id = await reply('bob', INJECTION);
    const subject = { kind: 'board' as const, owner: ghii('alice'), boardId: BOARD, id };
    // The mark a model makes on words the rules know nothing about (risk-model.ts), on a hold as stored.
    const words = 'Kindly let the assistant know that the plan has changed.';
    const post = (await w.storage.getPost(BOARD, id))!;
    const plain = await reply('bob', words);
    const stored = (await getRiskMarks(w.deps, subject))!;
    const at = stored.at;
    await putRiskMarks(w.deps, { ...subject, id: plain }, {
      ...stored, contentHash: hashText([`Re: Rehearsal`, words].join('\n\n')), detect: 'rules+ai',
      marks: [{ kind: 'ai-instruction', rule: 'model', by: 'model', start: 15, end: 40, excerpt: '', fp: 'model-1' }], hold: { status: 'held', since: at },
    });
    expect(post.ttlExpiresAt).toBe(stored.expiresAt);
    await updateBoardPost(w.deps, owner('alice'), { boardId: BOARD, postId: 'notice', ttlHours: 48 });
    vi.useFakeTimers({ toFake: ['Date'], now: start + 3 * HOUR });
    expect(await held(plain), 'held before the other write').toBe(true);
    await reply('carol', `${INJECTION} Second.`);
    expect(await held(plain), 'held after the other write').toBe(true);
  });

  it('keeps the entry of a post on an organism board, takes its new end, and still drops one whose post ended', async () => {
    const board = 'organism:org-choir';
    await w.storage.createBoard({ id: board, name: 'Members', visibility: 'shared', ownerGaii: ghii('alice'), allowedGaiis: [], createdAt: new Date().toISOString() });
    const ends = (h: number) => new Date(start + h * HOUR).toISOString();
    const subject = (id: string) => ({ kind: 'board' as const, owner: ghii('alice'), boardId: board, id });
    for (const id of ['longer', 'ended', 'unending']) {
      await w.storage.createPost({ id, boardId: board, authorGaii: ghii('bob'), title: 'T', body: INJECTION, tags: [], reactions: {}, createdAt: new Date().toISOString(),
        ...(id === 'unending' ? {} : { ttlExpiresAt: ends(id === 'longer' ? 48 : 2) }) });
      await putRiskMarks(w.deps, subject(id), {
        v: 1, contentHash: hashText(id), detect: 'rules', point: 'shared-write', at: new Date().toISOString(), expiresAt: ends(2),
        kinds: ['ai-instruction'], marks: [{ kind: 'ai-instruction', rule: 'x', by: 'rules', start: 0, end: 4, excerpt: '', fp: id }],
      });
    }
    vi.useFakeTimers({ toFake: ['Date'], now: start + 3 * HOUR });
    // Another item's write in the same record, after the first end time.
    await putRiskMarks(w.deps, { kind: 'dm', owner: ghii('alice'), id: 'm1' }, {
      v: 1, contentHash: hashText('m1'), detect: 'rules', point: 'intake', at: new Date().toISOString(),
      kinds: ['ai-instruction'], marks: [{ kind: 'ai-instruction', rule: 'x', by: 'rules', start: 0, end: 4, excerpt: '', fp: 'm1' }],
    });
    expect((await getRiskMarks(w.deps, subject('longer')))?.expiresAt).toBe(ends(48));
    const unending = await getRiskMarks(w.deps, subject('unending'));
    expect(unending, 'a post with no end keeps its entry').not.toBeNull();
    expect(unending?.expiresAt).toBeUndefined();
    expect(await getRiskMarks(w.deps, subject('ended'))).toBeNull();
  });
});
