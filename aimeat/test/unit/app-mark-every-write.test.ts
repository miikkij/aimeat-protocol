/**
 * @file test/unit/app-mark-every-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write that an app grant authorizes names the app (`writtenByApp`, Core ID-04): a stored
 *   file, a board post and its reply, a workspace comment, a workspace record, a workspace row and a bulk
 *   memory write, on both storage providers. The same write by the person carries no mark and clears the
 *   one before it, a held change keeps its writer's mark, a move of the bytes keeps it, and a reader
 *   outside the author's account is not told which app a person used. Also what the mark does not open:
 *   an app that changed a part of a shared document gives no AI the rest without memory:read.
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/app-mark-every-write.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx scripts/test-unit-postgres.ts test/unit/app-mark-every-write.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial. Red before the mark was written: every case that names APP.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, WorkspaceRowRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { requestContext, noteAppGrant, type RequestAppGrant } from '../../src/utils/request-context.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { createBoardPost, createBoardReply } from '../../src/services/boards/post.js';
import { writtenByAppFor } from '../../src/services/boards-read/posts-page.js';
import { addComment } from '../../src/services/organism/operations/comments.js';
import { writeWorkspaceRecord } from '../../src/services/workspace/write.js';
import { writeMemoryBatch } from '../../src/services/memory/batch-write.js';
import { createMemoryDbService } from '../../src/services/db/index.js';
import { holdFileUpdate } from '../../src/services/publish-requests/public-update.js';
import { applyPublicUpdate } from '../../src/services/publish-decisions/internal/apply-public-update.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { recordWordError, type AiReadViewer } from '../../src/services/ai/read-viewer.js';

requirePostgresWhenAsked('app-mark-every-write');
const NODE = `aimeat-mark-${randomUUID().slice(0, 8)}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test', classificationMode: 'off' } as AimeatConfig;
const ALICE = `alice@${NODE}`;
const APP = `app_${randomUUID()}`;
const names = process.env.DATABASE_URL ? ['sqlite', 'postgres-kysely'] : ['sqlite'];
const rigs = new Map<string, Storage>();

/** Run `work` in a request that carries the grant of alice's app, or the person's own session. */
const asApp = <T>(work: () => Promise<T>): Promise<T> => {
  const appGrant: RequestAppGrant = { owner: 'alice', scopes: ['*'], app: 'alice/garden.html' };
  return requestContext.run({ requestId: randomUUID(), appGrant } as never, work);
};
const asPerson = <T>(work: () => Promise<T>): Promise<T> => requestContext.run({ requestId: randomUUID() } as never, work);

beforeAll(async () => {
  rigs.set('sqlite', await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }));
  if (process.env.DATABASE_URL) rigs.set('postgres-kysely', await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL }));
  const at = new Date().toISOString();
  for (const s of rigs.values()) {
    await s.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await s.createGHII({
      username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false,
      morselBalance: 100, loginCount: 0, createdAt: at, updatedAt: at,
    } as never);
    await s.ensureAppIdentity({ ownerGhii: ALICE, ownerName: 'alice', filename: 'garden.html', appId: APP, createdAt: at });
  }
}, 120_000);
afterAll(async () => { for (const s of rigs.values()) await (s as unknown as { close(): void | Promise<void> }).close(); });

describe.each(names)('who wrote it, on %s', (name) => {
  const st = () => rigs.get(name)!;
  const deps = () => ({ storage: st(), config });
  const file = (key: string, text: string, more: Record<string, unknown> = {}) =>
    writeStorageFile(deps(), ALICE, { key, data: Buffer.from(text), mimeType: 'text/plain', ...more } as never);

  it('a stored file names the app, in its metadata, its content and the list, and the person\'s own upload clears it', async () => {
    expect(await asApp(() => file('mark/a.txt', 'by the app'))).toMatchObject({ ok: true, file: { writtenByApp: APP } });
    expect((await st().getStorageFileMeta(ALICE, 'mark/a.txt'))?.writtenByApp).toBe(APP);
    expect((await st().getStorageFile(ALICE, 'mark/a.txt'))?.writtenByApp).toBe(APP);
    expect((await st().listStorageFiles(ALICE)).find(f => f.key === 'mark/a.txt')?.writtenByApp).toBe(APP);
    // The same key again at the level it has, which is another statement in the storage.
    await asPerson(() => file('mark/a.txt', 'by alice'));
    expect((await st().getStorageFileMeta(ALICE, 'mark/a.txt'))?.writtenByApp).toBeUndefined();
    await asApp(() => file('mark/a.txt', 'by the app again'));
    expect((await st().getStorageFileMeta(ALICE, 'mark/a.txt'))?.writtenByApp).toBe(APP);
  });

  it('a presigned upload, whose request carries no grant of its own, names the app that asked for the address', async () => {
    await requestContext.run({ requestId: 'put' } as never, async () => {
      noteAppGrant({ owner: 'alice', scopes: ['storage:write'], app: 'alice/garden.html' });
      await file('mark/put.txt', 'bytes');
    });
    expect((await st().getStorageFileMeta(ALICE, 'mark/put.txt'))?.writtenByApp).toBe(APP);
  });

  it('an app with no id on this node gives no mark, and the write goes through', async () => {
    const out = await requestContext.run({ requestId: 'x', appGrant: { owner: 'alice', scopes: [], app: 'alice/gone.html' } } as never, () => file('mark/gone.txt', 'x'));
    expect(out.ok).toBe(true);
    expect((await st().getStorageFileMeta(ALICE, 'mark/gone.txt'))?.writtenByApp).toBeUndefined();
  });

  it('a move of the same bytes keeps the mark, and a held change brings its writer\'s', async () => {
    await asApp(() => file('mark/pub.txt', 'v1', { visibility: 'public' }));
    const now = (await st().getStorageFileMeta(ALICE, 'mark/pub.txt'))!;
    expect(await st().moveStorageFileBytes(ALICE, 'mark/pub.txt', { expect: { rowVersion: now.rowVersion }, data: Buffer.from('v1'), size: 2 })).toBe(true);
    const moved = (await st().getStorageFileMeta(ALICE, 'mark/pub.txt'))!;
    expect(moved.writtenByApp).toBe(APP);

    const approve = async (writtenByApp?: string) => {
      const current = (await st().getStorageFileMeta(ALICE, 'mark/pub.txt'))!;
      const held = await holdFileUpdate(deps(), { principal: `claude#${ALICE}`, kind: 'agent', sub: `claude#${ALICE}` } as never, current,
        { data: Buffer.from('v2'), mimeType: 'text/plain', ...(writtenByApp ? { writtenByApp } : {}) });
      expect(held.ok).toBe(true);
      const [request] = (await listPublishRequests(st(), ALICE)).filter(r => r.kind === 'public-update' && r.state === 'awaiting_owner');
      expect(await applyPublicUpdate(deps(), ALICE, request!)).toEqual({ ok: true });
      return (await st().getStorageFileMeta(ALICE, 'mark/pub.txt'))?.writtenByApp;
    };
    expect(await approve()).toBeUndefined();
  });

  it('a board post and a reply name the app to the author\'s account, and to nobody else', async () => {
    const at = new Date().toISOString();
    const boardId = `b-${randomUUID().slice(0, 8)}`;
    await st().createBoard({ id: boardId, name: 'B', description: '', visibility: 'public', ownerGaii: ALICE, allowedGaiis: [], postCost: 0, createdAt: at, updatedAt: at } as never);
    const who = { gaii: ALICE, roles: ['owner'] };
    const post = await asApp(() => createBoardPost(deps(), who, { boardId, title: 't', body: 'by the app', pipeline: 'test' }));
    if (!post.ok) throw new Error(post.message);
    const reply = await asApp(() => createBoardReply(deps(), who, { boardId, postId: post.post.id, body: 'and a reply', pipeline: 'test' }));
    if (!reply.ok) throw new Error(reply.message);
    const own = await asPerson(() => createBoardPost(deps(), who, { boardId, title: 't', body: 'by alice', pipeline: 'test' }));
    if (!own.ok) throw new Error(own.message);
    const read = async (id: string) => (await st().getPost(boardId, id))!;
    expect((await read(post.post.id)).writtenByApp).toBe(APP);
    expect((await read(reply.reply.id)).writtenByApp).toBe(APP);
    expect((await read(own.post.id)).writtenByApp).toBeUndefined();
    const stored = await read(post.post.id);
    expect(writtenByAppFor(ALICE, stored)).toEqual({ written_by_app: APP });
    expect(writtenByAppFor(`claude#${ALICE}`, stored)).toEqual({ written_by_app: APP });
    expect(writtenByAppFor(`bob@${NODE}`, stored)).toEqual({});
    expect(writtenByAppFor(undefined, stored)).toEqual({});
  });

  it('a comment, a workspace record and the rows of a bulk write name the app, and the person\'s do not', async () => {
    const org = `o-${randomUUID().slice(0, 8)}`;
    const at = { ws: 'w1', space: 'docs', instanceId: 'd1', body: 'hello' };
    const marked = async (key: string) => (await st().getMemory(ALICE, key))?.writtenByApp;
    for (const [run, mark] of [[asApp, APP], [asPerson, undefined]] as const) {
      const comment = await run(() => addComment(st(), org, ALICE, at, config));
      expect(await marked(`organism.${org}.w.w1.meta.comments.docs~d1.${comment.id}`)).toBe(mark);
      const key = `organism.${org}.w.w1.docs.d1.draft`;
      await run(() => writeWorkspaceRecord(deps(), { key, value: { title: 'T' }, owner: ALICE }));
      expect(await marked(key)).toBe(mark);
      for (const kind of ['bulk', 'import'] as const) {
        await run(() => writeMemoryBatch({ ...deps(), memoryDb: createMemoryDbService(st(), config) }, { principal: ALICE, targetGaii: ALICE },
          [{ key: `mark.${kind}.1`, value: { n: 1, by: String(mark) } }, { key: `mark.${kind}.2`, value: { n: 2, by: String(mark) } }] as never,
          { mode: 'overwrite', quota: { maxKeysPerOwner: 1000, maxValueSizeBytes: 1_048_576, totalQuotaBytes: 10_485_760 } }, kind));
        expect([await marked(`mark.${kind}.1`), await marked(`mark.${kind}.2`)], kind).toEqual([mark, mark]);
      }
    }
  });

  it('a workspace row keeps the mark of the last write', async () => {
    const row = (over: Partial<WorkspaceRowRecord>): WorkspaceRowRecord => ({
      id: randomUUID(), organismId: `o-${NODE}`, wsId: 'w1', namespace: 'log', rowId: 'r1', k1: '', k2: '', k3: '',
      occurredAt: '2027-01-02T00:00:00.000Z', createdAt: '2027-01-02T00:00:00.000Z', updatedAt: '2027-01-02T00:00:00.000Z',
      createdBy: ALICE, updatedBy: ALICE, body: { n: 1 }, bytes: 7, ...over,
    });
    const read = async () => (await st().getWorkspaceRowsByIds(`o-${NODE}`, 'w1', 'log', ['r1']))[0]?.writtenByApp;
    await st().appendWorkspaceRows([row({ writtenByApp: APP })]);
    expect(await read()).toBe(APP);
    await st().appendWorkspaceRows([row({ body: { n: 2 } })]);
    expect(await read()).toBeUndefined();
  });
});

describe('what the mark opens to an AI', () => {
  const viewer = { principal: ALICE, lacks: { actor: { principal: ALICE, roles: ['app'], scopes: ['ai:use'], app: 'alice/garden.html' }, record: 'memory:read' } } as unknown as AiReadViewer;
  const ask = (key: string, writtenByApp?: string) => recordWordError({ storage: rigs.get('sqlite')!, config }, viewer, key, { visibility: 'private', ...(writtenByApp ? { writtenByApp } : {}) });

  it('kept: the app\'s own record passes without memory:read, and another one is refused', async () => {
    expect(await ask('garden.save', APP)).toBeNull();
    expect((await ask('notes.private'))?.message).toContain('notes.private');
  });

  it('a shared document the app was the last to change is refused: it holds what others wrote', async () => {
    expect((await ask('organism.o1.w.w1.docs.d1.draft', APP))?.message).toContain('organism.o1.w.w1.docs.d1.draft');
  });
});
