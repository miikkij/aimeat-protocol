/**
 * @file test/unit/connections-waiting-maker-removed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The posts that a removed agent or outside app left waiting on a connected account: they are
 *   closed at the removal, so none of them goes out as the next agent or app of the same name. An outside
 *   app's waiting post is in its owner's account export, and the erasure of the account clears it.
 *
 *   Real SQLite storage, the real gate, removal, export and erasure; only the network and the name lookup
 *   are stand-ins.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/connections-waiting-maker-removed.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — The kept text of a post on a disconnected channel: in the export, gone at erasure.
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55, change-prover). The two removals and the export
 *     failed on the code before the fix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionNode, installUpstream, jsonAnswer, KEY, NODE, type ConnectionNode, type Upstream } from '../helpers/connection-fixture.js';
import { openOwnPublish, openPublish } from '../../src/services/connections/publish-gate.js';
import { dailyLimitOf, finishPublish } from '../../src/services/connections/publish-run.js';
import { runPublishWaitingJob } from '../../src/services/connections/waiting-job.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { revokeOwnerEcosystemApp } from '../../src/services/ecosystem/owner-apps.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const HELPER = `helper#${ALICE}`;
const outsideApp = (ghii: string) => `eco:drum-news#${ghii}`;
const earlier = new Date(Date.now() - 86_400_000).toISOString();
let node: ConnectionNode;
let up: Upstream;
let sent = 0;

beforeEach(async () => {
  node = connectionNode({ encryptionKey: KEY.toString('hex') });
  up = installUpstream((c) => {
    if (c.url.hostname === 'www.googleapis.com' && c.method === 'POST') return new Response('', { status: 200, headers: { location: 'https://www.googleapis.com/upload/session/1' } });
    sent++;
    return c.method === 'PUT' ? jsonAnswer({ id: `video-${sent}` }) : jsonAnswer({ data: { id: `19${sent}`, text: 'x' } }, 201);
  });
  for (const name of ['alice', 'bob']) {
    await node.storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: earlier });
    await node.storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: earlier, updatedAt: earlier });
  }
});
afterEach(() => { up.restore(); });

const approveApp = (owner: string, publicKey: string, at = new Date().toISOString()) => node.storage.createEcosystemApp({
  geai: outsideApp(`${owner}@${NODE}`), app: 'drum-news', owner, ownerGhii: `${owner}@${NODE}`, displayName: 'Drum News', publicKey,
  scopes: ['connections:use'], dataAreas: [], status: 'active', createdAt: at, updatedAt: at, lastSeen: at,
} as never);

async function ask(publisher: string, caption: string, action: string, storageKey = '') {
  const file = storageKey ? (await node.storage.getStorageFile(publisher, storageKey))! : null;
  const opened = await openPublish(node.storage, { publisher, appId: 'drum-news', action, storageKey, caption, params: {}, file }, { sharedDailyLimit: dailyLimitOf(node.ctx) });
  if (!opened.ok) throw new Error(opened.code);
  const out = await finishPublish(node.ctx, opened, { caption, file: file ? { bytes: file.data, mimeType: file.mimeType, name: storageKey } : null });
  if (!out.ok) throw new Error(out.code);
  return out.attempt;
}

/** alice's channel, whose daily allowance bob has spent, and a post of `publisher` that waits for room. */
async function queuedPost(publisher: string): Promise<{ id: string; makeRoom: () => Promise<unknown> }> {
  const other = await node.connect({ provider: 'youtube', principal: BOB });
  const at = new Date().toISOString();
  for (let i = 0; i < 6; i++) {
    await node.storage.openPublishAttempt({ id: `spent-${i}`, idempotencyKey: `spent-${i}`, publisher: BOB, connectionId: other.id, delegationId: '', storageKey: `v${i}`, status: 'done', createdAt: at } as never);
  }
  const conn = await node.connect({ provider: 'youtube', principal: ALICE, mode: 'shared' });
  await node.delegate(conn.id, { appId: 'drum-news', action: 'publish-video', moderation: 'auto' });
  await node.storage.createStorageFile({ ownerGaii: publisher, key: 'clip.mp4', data: Buffer.from('film'), size: 4, mimeType: 'video/mp4', visibility: 'private', tags: [], createdAt: at } as never);
  const { id, status } = await ask(publisher, 'of the removed one', 'publish-video', 'clip.mp4');
  expect(status).toBe('queued');
  return { id, makeRoom: () => node.storage.deleteConnection(other.id) };
}

async function neverGoesOut(id: string, makeRoom: () => Promise<unknown>): Promise<void> {
  const row = (await node.storage.getPublishAttempt(id))!;
  expect(row.status).toBe('failed');
  expect(row.post).toBeUndefined();
  await makeRoom();
  await runPublishWaitingJob(node.config, node.storage);
  expect(up.calls.filter(c => c.method === 'PUT')).toHaveLength(0);
}

describe('the waiting post of a maker that was removed', () => {
  it('of an outside app is not sent as the next app of the name', async () => {
    await approveApp('alice', 'old-app-key', earlier);
    const { id, makeRoom } = await queuedPost(outsideApp(ALICE));
    expect(await revokeOwnerEcosystemApp({ storage: node.storage, config: node.config }, 'alice', 'drum-news')).toMatchObject({ ok: true });
    await approveApp('alice', 'another-app-key');
    await neverGoesOut(id, makeRoom);
  });

  it('of an agent is not sent as the next agent of the name', async () => {
    const make = (publicKey: string, createdAt: string) => node.storage.createAgent({
      name: 'helper', owner: 'alice', gaii: HELPER, publicKey, trustScore: 50, morselBalance: 0,
      capabilities: [], defaultScopes: ['connections:use'], createdAt, lastSeen: createdAt, registeredBy: 'alice',
    } as never);
    await make('old-key', earlier);
    const { id, makeRoom } = await queuedPost(HELPER);
    const removed = await removeAgent({ storage: node.storage, config: node.config, closeMcpSessions: () => 0 },
      { owner: 'alice', principal: 'alice', ownerInPerson: true }, 'helper');
    expect(removed).toMatchObject({ ok: true });
    await make('another-key', new Date().toISOString());
    await neverGoesOut(id, makeRoom);
  });
});

/** What the account export of `name` holds as its publish history. */
async function exportedHistory(name: string): Promise<Array<{ publisher: string; caption: string | null }>> {
  const owner = (await node.storage.getOwner(name))!;
  const deps = { storage: node.storage, config: node.config };
  const reader = readerFor(deps, { sub: name, owner: name, roles: ['owner'], scopes: [] });
  let text = '';
  for await (const piece of sectionsAsJsonObject(ownerExportSections(deps, { name, owner, reader, memories: true, provenance: false }))) text += piece;
  return (JSON.parse(text) as { publish_history: Array<{ publisher: string; caption: string | null }> }).publish_history;
}

describe('the text of a post on a channel its owner disconnected', () => {
  const postOnGoneChannel = async () => {
    const conn = await node.connect({ provider: 'x', principal: BOB });
    const caption = 'TEXT-ON-MY-CHANNEL';
    const opened = await openOwnPublish(node.storage, { publisher: BOB, connectionId: conn.id, storageKey: '', caption, params: {}, file: null }, { sharedDailyLimit: dailyLimitOf(node.ctx) });
    if (!opened.ok) throw new Error(opened.code);
    const out = await finishPublish(node.ctx, opened, { caption, file: null });
    if (!out.ok) throw new Error(out.code);
    const { id } = out.attempt;
    await node.storage.deleteConnection(conn.id);
    expect((await node.storage.getPublishAttempt(id))!.caption).toBe('TEXT-ON-MY-CHANNEL');
    return id;
  };

  it('is in the account export of the person, once, and in nobody else\'s', async () => {
    await postOnGoneChannel();
    expect((await exportedHistory('bob')).map(a => a.caption)).toEqual(['TEXT-ON-MY-CHANNEL']);
    expect(await exportedHistory('alice')).toEqual([]);
  });

  it('is gone after the account is erased', async () => {
    const id = await postOnGoneChannel();
    await eraseOwner(node.storage, NODE, 'bob', node.config);
    const row = (await node.storage.getPublishAttempt(id))!;
    expect(row.caption).toBeNull();
    expect(row.publisher).not.toContain('bob');
  });
});

describe('the waiting post of an outside app on another person\'s account', () => {
  const waitingPost = async () => {
    await approveApp('bob', 'k');
    const conn = await node.connect({ provider: 'x', principal: ALICE, mode: 'shared' });
    await node.delegate(conn.id, { appId: 'drum-news', moderation: 'hold' });
    const attempt = await ask(outsideApp(BOB), 'TEXT-OF-THE-OUTSIDE-APP', 'publish-post');
    expect(attempt.status).toBe('held');
    return attempt;
  };

  it('is in the account export of the person whose app it is', async () => {
    await waitingPost();
    const history = await exportedHistory('bob');
    expect(JSON.stringify(history)).toContain('TEXT-OF-THE-OUTSIDE-APP');
    expect(history.map(a => a.publisher)).toEqual([outsideApp(BOB)]);
  });

  it('keeps no text and no name after the account is erased', async () => {
    const { id } = await waitingPost();
    await eraseOwner(node.storage, NODE, 'bob', node.config);
    const row = (await node.storage.getPublishAttempt(id))!;
    expect(row.post).toBeUndefined();
    expect(row.publisher).not.toContain('bob');
  });
});
