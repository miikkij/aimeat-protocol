/**
 * @file test/unit/notice-replies-and-linked-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three stores where one write or one page missed a part (security review portion 59): a new
 *   end time of a board notice reaches its replies (F-8134503f71, F-8c20e2bf9f), the data export has every
 *   classification label also when two kinds share a key (F-4dfe377b3f), and a file two records link at
 *   the same moment is open in both workspaces, while one its owner makes private meanwhile stays private
 *   (coherence C6). SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/notice-replies-and-linked-files.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, holdFirst, now, people, settledOrWaiting, twoProviders, type TestStorage } from './erasure-test-kit.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { bindFileToWorkspace } from '../../src/services/record/record-files.js';
import { cascadeSections } from '../../src/services/owner-export/internal/erased-store-cascade.js';
import type { ContentLabelRow } from '../../src/storage/types/content-labels.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('notice-replies-and-linked-files');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const inHours =(h: number) => new Date(Date.now() + h * 3600_000).toISOString();

describe.each(names)('a notice and its replies (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  async function notice(s: TestStorage) {
    const p = await people(s);
    const boardId = `board-${randomUUID()}`;
    await s.createBoard({ id: boardId, name: 'Choir', visibility: 'public', ownerGaii: p.aliceGhii, allowedGaiis: [], createdAt: now() });
    const post = (id: string, author: string, replyTo?: string) => ({
      id: `${id}-${boardId}`, boardId, authorGaii: author, title: id, body: 'text', tags: [], reactions: {}, createdAt: now(), ttlExpiresAt: inHours(1),
      ...(replyTo ? { replyTo } : {}),
    });
    const top = await s.createPost(post('notice', p.aliceGhii));
    const other = await s.createPost(post('other', p.aliceGhii));
    const reply = await s.createReply(post('reply', p.bobGhii, top.id) as never);
    const under = await s.createReply(post('under', p.aliceGhii, reply!.id) as never);
    const beside = await s.createReply(post('beside', p.bobGhii, other.id) as never);
    return { p, boardId, post, top: top.id, other: other.id, reply: reply!.id, under: under!.id, beside: beside!.id };
  }
  const endOf = async (s: TestStorage, boardId: string, id: string) => (await s.getPost(boardId, id))?.ttlExpiresAt;

  it('given more time, keeps the replies as long as the notice, and no other notice changes', async () => {
    const s = storageOf(which);
    const n = await notice(s);
    const before = await endOf(s, n.boardId, n.beside);
    const later = inHours(48);
    expect(await s.updatePostExpiry(n.boardId, n.top, later)).toBe(true);
    for (const id of [n.top, n.reply, n.under]) expect(await endOf(s, n.boardId, id), id).toBe(later);
    expect([await endOf(s, n.boardId, n.beside), await endOf(s, n.boardId, n.other)]).toEqual([before, before]);
    // The sweep at the old end time leaves the thread and takes the other notice with its reply.
    await s.pruneExpiredBoardPosts(inHours(2));
    expect((await s.listReplies(n.boardId, n.top)).map(r => r.id)).toEqual([n.reply]);
    expect(await s.getPost(n.boardId, n.beside)).toBeNull();
  }, 60_000);

  it('given less time, ends with its replies; a notice that is gone answers no', async () => {
    const s = storageOf(which);
    const n = await notice(s);
    await s.updatePostExpiry(n.boardId, n.top, inHours(0.5));
    expect(await s.pruneExpiredBoardPosts(inHours(0.75))).toBeGreaterThanOrEqual(3);
    for (const id of [n.top, n.reply, n.under]) expect(await s.getPost(n.boardId, id), id).toBeNull();
    expect(await s.updatePostExpiry(n.boardId, n.top, inHours(5))).toBe(false);
  }, 60_000);

  it('a reply written while the notice gets more time ends with the notice', async () => {
    const s = storageOf(which);
    const n = await notice(s);
    const later = inHours(48);
    // The reply carries the end time its writer read; the notice gets more time before it is stored.
    const held = holdFirst(s, 'createReply', 'before');
    const replying = s.createReply(n.post('late', n.p.bobGhii, n.top) as never);
    await held.began;
    await s.updatePostExpiry(n.boardId, n.top, later);
    held.release();
    const late = await replying;
    held.restore();
    expect(late?.ttlExpiresAt).toBe(later);
    expect(await endOf(s, n.boardId, late!.id)).toBe(later);
  }, 60_000);
});

describe.each(names)('the labels of a data export (%s)', which => {
  it('are all there when a file and a record share the key at the end of a page', async () => {
    const s = storageOf(which);
    const scope = `alice${randomUUID().slice(0, 8)}@${NODE}`;
    const put = (kind: 'file' | 'memory', key: string) => s.putContentLabel({
      id: randomUUID(), kind, scope, key, ownerGaii: scope, label: 'internal', source: 'person', locked: false, suggestion: null, justification: null,
      humanSaid: null, history: [], setBy: scope, updatedAt: now(),
    } as never);
    // 499 keys, then one key that both kinds have: the first page of 500 ends between its two rows.
    for (let i = 0; i < 499; i++) await put('file', `a-${String(i).padStart(4, '0')}`);
    await put('file', 'b-shared');
    await put('memory', 'b-shared');
    await put('memory', 'c-last');
    try {
      let rows: ContentLabelRow[] = [];
      const sections = cascadeSections({ storage: s, config }, { ghii: scope, name: scope.split('@')[0], agents: [] }, {} as never, { all: [], postsByBoard: new Map() } as never);
      for await (const [name, value] of sections) if (name === 'content_labels') { rows = value as ContentLabelRow[]; break; }
      expect(rows).toHaveLength(502);
      expect(rows.filter(r => r.key === 'b-shared').map(r => r.kind).sort()).toEqual(['file', 'memory']);
      expect(rows.at(-1)?.key).toBe('c-last');
    } finally { await s.deleteContentLabelsByScope(scope); }
  }, 60_000);
});

describe.each(names)('a file that records link (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  async function picture(s: TestStorage) {
    const p = await people(s);
    await s.createStorageFile({ key: 'poster.png', ownerGaii: p.aliceGhii, visibility: 'private', mimeType: 'image/png', size: 3, data: Buffer.from('png'), tags: [], createdAt: now() });
    const writer = { principal: p.aliceGhii, ownerName: p.alice, ownerGhii: p.aliceGhii };
    return { p, bind: (ref: string) => bindFileToWorkspace(s, writer, p.aliceGhii, 'poster.png', ref), read: () => s.getStorageFileMeta(p.aliceGhii, 'poster.png') };
  }

  it('from two workspaces at the same moment is open in both', async () => {
    const s = storageOf(which);
    const f = await picture(s);
    const held = holdFirst(s, 'updateFileVisibility', 'before', a => a[0] === f.p.aliceGhii);
    const first = f.bind('org-1/ws-1');
    await held.began;
    await f.bind('org-1/ws-2');
    held.release();
    await first;
    held.restore();
    const file = await f.read();
    expect(file?.visibility).toBe('workspace');
    expect((file?.workspaceRef ?? '').split(' ').sort()).toEqual(['org-1/ws-1', 'org-1/ws-2']);
  }, 60_000);

  it('that its owner makes private while a publish binds it stays private', async () => {
    const s = storageOf(which);
    const f = await picture(s);
    await f.bind('org-1/ws-1');
    const held = holdFirst(s, 'updateFileVisibility', 'before', a => a[0] === f.p.aliceGhii && a[2] === 'workspace');
    const binding = f.bind('org-1/ws-2');
    await held.began;
    await s.updateFileVisibility(f.p.aliceGhii, 'poster.png', 'private');
    held.release();
    await settledOrWaiting(binding);
    await binding;
    held.restore();
    expect((await f.read())?.visibility).toBe('private');
    // The next publish that links it binds it, as before.
    await f.bind('org-1/ws-3');
    expect(await f.read()).toMatchObject({ visibility: 'workspace', workspaceRef: 'org-1/ws-3' });
  }, 60_000);

  it('gets another tag while it is bound, and both are kept', async () => {
    const s = storageOf(which);
    const f = await picture(s);
    const held = holdFirst(s, 'updateFileVisibility', 'before', a => a[0] === f.p.aliceGhii);
    const binding = f.bind('org-1/ws-1');
    await held.began;
    await s.updateFileTagsByKey(f.p.aliceGhii, 'poster.png', ['choir']);
    held.release();
    await binding;
    held.restore();
    expect(await f.read()).toMatchObject({ visibility: 'workspace', workspaceRef: 'org-1/ws-1', tags: ['choir'] });
  }, 60_000);
});
