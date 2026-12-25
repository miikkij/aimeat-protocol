/**
 * @file test/unit/connections-waiting-posts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A post that waits on a connected account: the account's owner is told, reads it whole and
 *   sends or refuses it, once, for the post that was read; what waited for the provider's daily allowance
 *   goes out by itself. The rights, the permission and the limits are those of the moment it is sent
 *   (security review, decisions of portions 53 and 54; Jouni, 2026-12-25).
 *
 *   Real SQLite storage, the real gate, recipes and notices; only the network and the name lookup are
 *   stand-ins.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/connections-waiting-posts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionNode, installUpstream, jsonAnswer, KEY, NODE, type ConnectionNode, type Upstream } from '../helpers/connection-fixture.js';
import type { DelegationRecord, PublishAttempt } from '../../src/models/connection-schemas.js';
import { openPublish } from '../../src/services/connections/publish-gate.js';
import { dailyLimitOf, finishPublish, runOwnPublish } from '../../src/services/connections/publish-run.js';
import { listWaitingPosts, readWaitingPost, waitingPostFile, type WaitingPostView } from '../../src/services/connections/waiting-posts.js';
import { answerWaitingPost } from '../../src/services/connections/waiting-send.js';
import { runPublishWaitingJob } from '../../src/services/connections/waiting-job.js';
import { agentSessionCaller, callerFromAuth } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { WAITING_SOURCES } from '../../src/services/home/waiting.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
/** An agent of the channel owner that manages connections, and one that only publishes. */
const CHIEF = `chief#${ALICE}`;
const HELPER = `helper#${ALICE}`;
const APP = 'alice/campaign.html';

let node: ConnectionNode;
let up: Upstream;
let posted = 0;

beforeEach(async () => {
  node = connectionNode({ encryptionKey: KEY.toString('hex') });
  posted = 0;
  up = installUpstream((c) => {
    // YouTube's upload: a session address, then the bytes.
    if (c.url.hostname === 'www.googleapis.com' && c.method === 'POST') return new Response('', { status: 200, headers: { location: 'https://www.googleapis.com/upload/session/1' } });
    posted++;
    return c.method === 'PUT' ? jsonAnswer({ id: `video-${posted}` }) : jsonAnswer({ data: { id: `190000000000000000${posted}`, text: 'x' } }, 201);
  });
  const at = new Date(Date.now() - 86_400_000).toISOString();
  for (const name of ['alice', 'bob']) {
    await node.storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await node.storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  }
  for (const [name, scopes] of [['chief', ['connections:use', 'connections:write']], ['helper', ['connections:use']]] as const) {
    await node.storage.createAgent({
      name, owner: 'alice', gaii: `${name}#${ALICE}`, publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0,
      capabilities: [], defaultScopes: [...scopes], createdAt: at, lastSeen: at, registeredBy: 'alice',
    } as never);
  }
  // bob uses the campaign app, so his posts through it go to alice's channel.
  await node.storage.createAppGrant({
    grantId: 'g-bob', app: APP, appName: 'campaign.html', appOrigin: 'https://campaign.example', owner: 'bob', gaii: BOB,
    scopes: ['connections:use'], refreshTokenHash: null, createdAt: at, lastUsedAt: null, revoked: false,
  } as never);
});
afterEach(() => { up.restore(); });

const deps = () => ({ storage: node.storage, config: node.config });
const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: ['*'] }, NODE, node.storage);
const agent = (gaii: string, scopes: string[]) => agentSessionCaller(gaii, 'alice', scopes, NODE, node.storage);
const alice = () => person('alice');

/** alice's shared channel at X with one permission for the campaign app. */
async function channel(over: Partial<DelegationRecord> = {}, provider = 'x') {
  const conn = await node.connect({ provider, principal: ALICE, mode: 'shared', accountLabel: '@alice-shop' });
  const delegation = await node.delegate(conn.id, { appId: APP, moderation: 'hold', ...over });
  return { conn, delegation };
}

/** A publish through the app, as POST /v1/connections/publish runs it. */
async function ask(publisher: string, caption: string, storageKey = '', action = 'publish-post'): Promise<PublishAttempt> {
  const file = storageKey ? (await node.storage.getStorageFile(publisher, storageKey))! : null;
  const opened = await openPublish(node.storage, { publisher, appId: APP, action, storageKey, caption, params: {}, file }, { sharedDailyLimit: dailyLimitOf(node.ctx) });
  if (!opened.ok) throw new Error(opened.code);
  const out = await finishPublish(node.ctx, opened, { caption, file: file ? { bytes: file.data, mimeType: file.mimeType, name: storageKey } : null });
  if (!out.ok) throw new Error(out.code);
  return out.attempt;
}

const saveFile = (ownerGaii: string, key: string, words: string, mimeType = 'image/png') => node.storage.createStorageFile({
  ownerGaii, key, data: Buffer.from(words), size: words.length, mimeType, visibility: 'private', tags: [], createdAt: new Date().toISOString(),
} as never);

async function waiting(): Promise<WaitingPostView[]> {
  const out = await listWaitingPosts(deps(), alice());
  if (!out.ok) throw new Error(out.code);
  return out.data.posts;
}
const answer = (post: Pick<WaitingPostView, 'id' | 'fingerprint'>, decision: 'approve' | 'refuse' = 'approve', caller = alice()) =>
  answerWaitingPost(deps(), caller, post.id, { decision, fingerprint: post.fingerprint });
const status = async (id: string) => (await node.storage.getPublishAttempt(id))!.status;
const notices = async (ghii: string) => (await node.storage.listMemory(ghii, { prefix: NOTIF_PREFIX }))
  .map(r => (typeof r.value === 'string' ? JSON.parse(r.value) : r.value) as { type: string; link?: string; body: string });
const noticeTypes = async (ghii: string) => (await notices(ghii)).map(n => n.type).filter(t => t.startsWith('connection_post')).sort();
const bodies = () => up.calls.filter(c => c.url.pathname === '/2/tweets').map(c => (JSON.parse(c.body) as { text: string }).text);

describe('a post held for the owner of the account', () => {
  it('is told to the owner, listed whole, and sent when the owner says yes', async () => {
    const { conn } = await channel({ fixed: { community: 'shop' } });
    await saveFile(BOB, 'pictures/sale.png', 'the picture');
    const { id } = await ask(BOB, 'Winter sale starts today', 'pictures/sale.png');
    expect(await status(id)).toBe('held');
    expect(up.calls).toHaveLength(0);

    expect(await noticeTypes(ALICE)).toEqual(['connection_post_waiting']);
    expect(await noticeTypes(BOB)).toEqual([]);
    const [told] = (await notices(ALICE)).filter(n => n.type === 'connection_post_waiting');
    expect(told.link).toBe('/v1/profile?tab=access&section=ac-accounts');
    expect(told.body).not.toContain('Winter sale');

    const [post, ...rest] = await waiting();
    expect(rest).toHaveLength(0);
    expect(post).toMatchObject({
      id, waits_for: 'owner', provider: 'x', account: '@alice-shop', connection_id: conn.id, app: APP,
      asked_by: { principal: BOB, kind: 'person', name: 'bob' }, text: 'Winter sale starts today', params: { community: 'shop' },
      file: { name: 'sale.png', mime_type: 'image/png', size: 11 }, can_be_sent: true, problem: null, approved: null,
    });
    const file = await waitingPostFile(deps(), alice(), id);
    expect(file.ok && file.bytes.toString()).toBe('the picture');
  });

  it('goes out once when it is approved twice at the same moment, and its maker hears of it', async () => {
    await channel();
    const { id } = await ask(BOB, 'one post');
    const [post] = await waiting();
    const both = await Promise.all([answer(post), answer(post, 'approve', agent(CHIEF, ['connections:write']))]);
    expect(both.filter(r => r.ok)).toHaveLength(1);
    expect(both.find(r => !r.ok)).toMatchObject({ status: 409, code: 'ALREADY_ANSWERED' });
    expect(bodies()).toEqual(['one post']);
    expect(await status(id)).toBe('done');
    // The text was kept for the wait only.
    expect((await node.storage.getPublishAttempt(id))!.post).toBeUndefined();
    expect(await waiting()).toEqual([]);
    expect(await noticeTypes(BOB)).toEqual(['connection_post_sent']);
    expect(await answer(post)).toMatchObject({ ok: false, status: 409, code: 'ALREADY_ANSWERED' });
    expect(bodies()).toHaveLength(1);
  });

  it('is not sent when the owner refuses it, and the same post asked again stays refused', async () => {
    await channel();
    const { id } = await ask(BOB, 'no thanks');
    const [post] = await waiting();
    expect(await answer(post, 'refuse')).toEqual({ ok: true, result: 'refused', attempt_id: id });
    expect(await status(id)).toBe('refused');
    expect(await noticeTypes(BOB)).toEqual(['connection_post_refused']);
    expect((await ask(BOB, 'no thanks')).status).toBe('refused');
    expect(await waiting()).toEqual([]);
    await runPublishWaitingJob(node.config, node.storage);
    expect(up.calls).toHaveLength(0);
  });

  it('is shown again, and not sent, when what would be sent changed after it was read', async () => {
    const { conn, delegation } = await channel();
    await saveFile(BOB, 'a.png', 'first picture');
    const { id } = await ask(BOB, 'with a picture', 'a.png');
    const [read] = await waiting();

    await saveFile(BOB, 'a.png', 'another picture');
    const changed = await answer(read);
    expect(changed).toMatchObject({ ok: false, status: 409, code: 'POST_CHANGED' });
    const now = (changed as unknown as { details: { post: WaitingPostView } }).details.post;
    expect(now.fingerprint).not.toBe(read.fingerprint);
    expect(now.file!.size).toBe('another picture'.length);
    expect(await status(id)).toBe('held');

    // The parameters the owner fixed are part of what is sent, so a change of theirs is one too.
    await node.storage.upsertDelegation({ ...delegation, connectionId: conn.id, fixed: { community: 'other' } });
    expect(await answer(now)).toMatchObject({ ok: false, code: 'POST_CHANGED' });
    expect(up.calls).toHaveLength(0);
    expect(await status(id)).toBe('held');
  });
});

describe('who answers', () => {
  it('an agent with connections:write does what the person can, but not for its own post', async () => {
    await channel();
    const chief = agent(CHIEF, ['connections:use', 'connections:write']);
    const own = await ask(CHIEF, 'made by chief');
    const helpers = await ask(HELPER, 'made by helper');
    const seen = await listWaitingPosts(deps(), chief);
    if (!seen.ok) throw new Error(seen.code);
    expect(seen.data.posts.map(p => p.id).sort()).toEqual([own.id, helpers.id].sort());
    const of = (id: string) => seen.data.posts.find(p => p.id === id)!;

    for (const decision of ['approve', 'refuse'] as const) {
      expect(await answer(of(own.id), decision, chief)).toMatchObject({ ok: false, status: 403, code: 'OWN_POST' });
    }
    expect(await status(own.id)).toBe('held');
    expect(await answer(of(helpers.id), 'approve', chief)).toMatchObject({ ok: true, result: 'sent' });
    expect(bodies()).toEqual(['made by helper']);
    // The agent that made it is told as an agent is: in its messages.
    const told = await node.storage.listAgentV2Messages('alice', { to: HELPER } as never);
    expect(told.filter(m => m.to === HELPER)).toHaveLength(1);
    expect(await answer(of(own.id))).toMatchObject({ ok: true, result: 'sent' });
  });

  it('an app, an agent without the permission and another person are refused, and nothing changes', async () => {
    await channel();
    const { id } = await ask(BOB, 'whose answer');
    const [post] = await waiting();
    const app = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['app'], scopes: ['connections:write'] }, NODE, node.storage);
    for (const caller of [app, agent(HELPER, ['connections:use'])]) {
      expect(await listWaitingPosts(deps(), caller)).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
      expect(await answer(post, 'approve', caller)).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
    }
    // The maker is somebody else's account: there is nothing of his to answer.
    expect(await answer(post, 'approve', person('bob'))).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await readWaitingPost(deps(), person('bob'), id)).toMatchObject({ ok: false, status: 404 });
    expect(await status(id)).toBe('held');
    expect(up.calls).toHaveLength(0);
  });
});

describe('the rights of the moment it is sent', () => {
  it.each([
    ['the maker\'s account is deleted', async () => { await eraseOwner(node.storage, NODE, 'bob', node.config); }, 'MAKER_GONE', 'failed'],
    ['the permission is turned off', async (d: DelegationRecord) => { await node.storage.setDelegationEnabled(d.id, false); }, 'DELEGATION_DISABLED', 'held'],
    ['the maker no longer uses the app', async () => { await node.storage.updateAppGrant('g-bob', { revoked: true }); }, 'MAKER_NOT_ALLOWED', 'held'],
    ['the account needs a new sign-in', async (d: DelegationRecord) => { await node.storage.setConnectionStatus(d.connectionId, 'needs_reauth'); }, 'CONNECTION_UNAVAILABLE', 'held'],
  ] as const)('nothing goes out when %s', async (_name, change, code, after) => {
    const { delegation } = await channel();
    const { id } = await ask(BOB, 'too late');
    const [post] = await waiting();
    await change(delegation);
    const out = await answer(post);
    expect(out).toMatchObject({ ok: false, status: 409, code });
    await runPublishWaitingJob(node.config, node.storage);
    const row = (await node.storage.getPublishAttempt(id))!;
    expect(row.status).toBe(after);
    if (after === 'failed') expect(row.post).toBeUndefined();
    expect(up.calls).toHaveLength(0);
  });

  it('nothing goes out after the account is disconnected', async () => {
    const { conn } = await channel();
    await ask(BOB, 'no account');
    const [post] = await waiting();
    await node.storage.deleteConnection(conn.id);
    expect((await answer(post)).ok).toBe(false);
    await runPublishWaitingJob(node.config, node.storage);
    expect(await waiting()).toEqual([]);
    expect(up.calls).toHaveLength(0);
  });

  it('a disabled permission that is turned on again lets the same post go', async () => {
    const { delegation } = await channel();
    await ask(BOB, 'patience');
    await node.storage.setDelegationEnabled(delegation.id, false);
    const [stopped] = await waiting();
    expect(stopped).toMatchObject({ can_be_sent: false, problem: { code: 'DELEGATION_DISABLED' } });
    await node.storage.setDelegationEnabled(delegation.id, true);
    expect(await answer(stopped)).toMatchObject({ ok: true, result: 'sent' });
    expect(bodies()).toEqual(['patience']);
  });

  it('the limit per person holds for what the owner approves', async () => {
    const { delegation } = await channel({ perUserLimit: { count: 2, windowHours: 24 } });
    await ask(BOB, 'one');
    await ask(BOB, 'two');
    await node.storage.upsertDelegation({ ...delegation, perUserLimit: { count: 1, windowHours: 24 } });
    const [first, second] = await waiting();
    expect(await answer(first)).toMatchObject({ ok: true, result: 'sent' });
    expect(await answer(second)).toMatchObject({ ok: false, status: 409, code: 'USER_LIMIT_REACHED' });
    expect(bodies()).toHaveLength(1);
    expect(await status(second.id)).toBe('held');
  });

  it('a refusal works while connections are switched off, and a yes says why it cannot be done', async () => {
    await channel();
    const { id } = await ask(BOB, 'switched off');
    const [post] = await waiting();
    (node.config as { connectionsEnabled: boolean }).connectionsEnabled = false;
    expect(await answer(post)).toMatchObject({ ok: false, status: 503, code: 'CONNECTIONS_DISABLED' });
    expect(await status(id)).toBe('held');
    expect(await answer(post, 'refuse')).toMatchObject({ ok: true, result: 'refused' });
    expect(up.calls).toHaveLength(0);
  });
});

describe('a post that waits for the provider\'s daily allowance', () => {
  /** Spend what YouTube lets the node's app send in a day, on another account of the node. */
  async function spend(): Promise<() => Promise<void>> {
    const other = await node.connect({ provider: 'youtube', principal: BOB });
    const at = new Date().toISOString();
    for (let i = 0; i < 6; i++) {
      await node.storage.openPublishAttempt({ id: `spent-${i}`, idempotencyKey: `spent-${i}`, publisher: BOB, connectionId: other.id, delegationId: '', storageKey: `v${i}`, status: 'done', createdAt: at } as never);
    }
    return async () => { await node.storage.deleteConnection(other.id); };
  }

  it('is sent by itself when there is room again, and only once', async () => {
    const free = await spend();
    const conn = await node.connect({ provider: 'youtube', principal: ALICE });
    await saveFile(ALICE, 'clip.mp4', 'the film', 'video/mp4');
    const file = (await node.storage.getStorageFile(ALICE, 'clip.mp4'))!;
    const asked = await runOwnPublish(node.ctx, { publisher: ALICE, connectionId: conn.id, storageKey: 'clip.mp4', caption: 'My film', params: { title: 'My film' } });
    expect(asked).toMatchObject({ ok: true, attempt: { status: 'queued' } });
    expect(file.size).toBe(8);
    await runPublishWaitingJob(node.config, node.storage);
    const id = (asked as { attempt: PublishAttempt }).attempt.id;
    expect(await status(id)).toBe('queued');
    expect(posted).toBe(0);

    await free();
    await Promise.all([runPublishWaitingJob(node.config, node.storage), runPublishWaitingJob(node.config, node.storage)]);
    expect(await status(id)).toBe('done');
    expect(up.calls.filter(c => c.method === 'PUT')).toHaveLength(1);
    await runPublishWaitingJob(node.config, node.storage);
    expect(up.calls.filter(c => c.method === 'PUT')).toHaveLength(1);
  });

  it('keeps the owner\'s yes to the post that was read, and asks again when it changed', async () => {
    const free = await spend();
    await channel({ action: 'publish-video' }, 'youtube');
    await saveFile(BOB, 'one.mp4', 'film one', 'video/mp4');
    await saveFile(BOB, 'two.mp4', 'film two', 'video/mp4');
    const one = await ask(BOB, 'One', 'one.mp4', 'publish-video');
    const two = await ask(BOB, 'Two', 'two.mp4', 'publish-video');
    for (const post of await waiting()) expect(await answer(post)).toMatchObject({ ok: true, result: 'queued' });
    const after = await waiting();
    expect(after.map(p => p.id).sort()).toEqual([one.id, two.id].sort());
    for (const post of after) expect(post).toMatchObject({ waits_for: 'allowance', approved: { by: ALICE } });

    await saveFile(BOB, 'two.mp4', 'something else', 'video/mp4');
    await free();
    await runPublishWaitingJob(node.config, node.storage);
    expect(await status(one.id)).toBe('done');
    expect(await status(two.id)).toBe('held');
    expect(await noticeTypes(ALICE)).toContain('connection_post_waiting');
    expect(await waiting()).toEqual([expect.objectContaining({ id: two.id, waits_for: 'owner', approved: null })]);
    expect(up.calls.filter(c => c.method === 'PUT')).toHaveLength(1);
  });
});

describe('what stays as it was', () => {
  it('a permission without approval sends at once and nothing waits', async () => {
    await channel({ moderation: 'auto' });
    const { id } = await ask(BOB, 'straight out');
    expect(await status(id)).toBe('done');
    expect(bodies()).toEqual(['straight out']);
    expect(await waiting()).toEqual([]);
    expect(await noticeTypes(ALICE)).toEqual([]);
  });

  it('the waiting posts are one row per account among what waits for the person', async () => {
    await channel();
    await ask(BOB, 'one');
    await ask(BOB, 'two');
    const rows = await WAITING_SOURCES.find(s => s.kind === 'publish_request')!.read(deps(), alice());
    expect(rows).toEqual([expect.objectContaining({
      kind: 'publish_request', group: 'decide', subject: '@alice-shop', count: 2, href: '/v1/profile?tab=access&section=ac-accounts',
      act_with: 'aimeat_connection_waiting',
    })]);
  });

  it('a long list comes in pages, and every post is on one of them', async () => {
    await channel();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await ask(BOB, `post ${i}`)).id);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listWaitingPosts(deps(), alice(), { limit: 3, ...(cursor ? { cursor } : {}) });
      if (!page.ok) throw new Error(page.code);
      expect(page.data.total).toBe(7);
      expect(page.data.posts.length).toBeLessThanOrEqual(3);
      seen.push(...page.data.posts.map(p => p.id));
      cursor = page.data.next_cursor ?? undefined;
    } while (cursor);
    expect(seen.sort()).toEqual(ids.sort());
  });
});
