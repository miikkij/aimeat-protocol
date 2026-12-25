/**
 * @file test/unit/connections-switch-renewal-removal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three things that decide whether a stored credential is used. The operator's switch is
 *   asked where every use meets, and leaves the connection as it is. A renewal stores its result only
 *   over the credential it read, so an account connected again meanwhile keeps the new one. And a
 *   disconnect speaks to the provider with the application the account was made with, and takes the
 *   channel's delegations away (security review portion 54, C3, F-6e22c276ac, F-339d36f487, F-a490ac582c).
 * @usage cd aimeat && pnpm exec vitest run test/unit/connections-switch-renewal-removal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEY, NODE, connectionNode, installUpstream, jsonAnswer, type ConnectionNode, type Upstream } from '../helpers/connection-fixture.js';
import { openCredential, sealCredential } from '../../src/services/connections/credential.js';
import { ensureFreshCredential, revokeConnection } from '../../src/services/connections/refresh.js';
import { runOwnPublish } from '../../src/services/connections/publish-run.js';
import { readResource } from '../../src/services/connections/read.js';
import { writeResource } from '../../src/services/connections/write.js';
import { runConnectionsPublishJob } from '../../src/services/connections/scheduled-publish-job.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const ALICE = `alice@${NODE}`;
let node: ConnectionNode;
let up: Upstream;
beforeEach(() => { node = connectionNode(); up = installUpstream(); });
afterEach(() => { up.restore(); });

describe('the operator\'s switch', () => {
  /** The same node and store after the operator switched outbound connections off. */
  const off = () => ({ ...node.ctx, config: { ...node.config, connectionsEnabled: false } as typeof node.config });

  it('stops every use of a stored credential, and the connection stays as it is', async () => {
    const x = await node.connect({ provider: 'x' });
    const mail = await node.connect({ provider: 'google-mail', scopes: ['https://www.googleapis.com/auth/gmail.readonly'] });
    const cal = await node.connect({ provider: 'google-calendar-write', scopes: ['https://www.googleapis.com/auth/calendar.events.owned'] });
    up.answer = () => jsonAnswer({ data: { id: '1', text: 'x' } });

    expect(await ensureFreshCredential(off(), x.id)).toMatchObject({ ok: false, code: 'CONNECTIONS_DISABLED' });
    expect(await runOwnPublish(off(), { publisher: ALICE, connectionId: x.id, storageKey: '', caption: 'hello', params: {} }))
      .toMatchObject({ ok: false, code: 'CONNECTIONS_DISABLED' });
    expect(await readResource(off(), mail.id, 'messages', {})).toMatchObject({ ok: false, code: 'CONNECTIONS_DISABLED' });
    expect(await writeResource(off(), cal.id, 'event', { title: 't', start: '2026-12-30' })).toMatchObject({ ok: false, status: 503, code: 'CONNECTIONS_DISABLED' });
    expect(up.calls).toHaveLength(0);
    for (const c of [x, mail, cal]) expect((await node.storage.getConnection(c.id))!.status).toBe('active');

    // Switched on again, the same connection publishes the same post.
    expect(await runOwnPublish(node.ctx, { publisher: ALICE, connectionId: x.id, storageKey: '', caption: 'hello', params: {} }))
      .toMatchObject({ ok: true, replay: false, attempt: { status: 'done' } });
  });

  it('stops a scheduled post, which is recorded as a failed run', async () => {
    const x = await node.connect({ provider: 'x' });
    const job = { id: 'job-1', ownerScope: ALICE, input: { connection_id: x.id, caption: 'later' } };
    const config = { ...node.config, connectionsEnabled: false, encryptionKey: KEY.toString('hex') } as typeof node.config;
    await expect(runConnectionsPublishJob(node.storage, config, job as never)).rejects.toThrow(/switched off/);
    expect(up.calls).toHaveLength(0);
  });

  it('does not stand in the way of a disconnect', async () => {
    const x = await node.connect({ provider: 'x' });
    up.answer = () => new Response(null, { status: 200 });
    expect(await revokeConnection(off(), x.id)).toEqual({ ok: true, toldProvider: true });
    expect(await node.storage.getConnection(x.id)).toBeFalsy();
  });
});

describe('a renewal', () => {
  const expired = () => node.connect({ provider: 'x', expiresAt: new Date(Date.now() - 1000).toISOString() });
  const tokenOf = async (id: string) => openCredential((await node.storage.getConnection(id))!.credential, KEY)?.accessToken;
  /** The person connects the account again while the provider is still answering the renewal. */
  const connectAgain = (id: string) => node.storage.updateConnectionCredential(
    id, sealCredential({ shape: 'oauth2', accessToken: 'connected-again', refreshToken: 'rt-2' }, KEY), new Date(Date.now() + 3_600_000).toISOString());

  it('leaves a credential that was stored meanwhile, and answers with that one', async () => {
    const conn = await expired();
    up.answer = async () => {
      await connectAgain(conn.id);
      return jsonAnswer({ access_token: 'renewed', refresh_token: 'rt-old', expires_in: 7200 });
    };
    expect(await ensureFreshCredential(node.ctx, conn.id)).toMatchObject({ ok: true, credential: { accessToken: 'connected-again' } });
    expect(await tokenOf(conn.id)).toBe('connected-again');
  });

  it('that was refused does not mark the account the person connected again', async () => {
    const conn = await expired();
    up.answer = async () => {
      await connectAgain(conn.id);
      return jsonAnswer({ error: 'invalid_grant' }, 400);
    };
    expect(await ensureFreshCredential(node.ctx, conn.id)).toMatchObject({ ok: true, credential: { accessToken: 'connected-again' } });
    expect((await node.storage.getConnection(conn.id))!.status).toBe('active');
  });

  it('that nothing overtook is stored, and one that was refused marks the account', async () => {
    const good = await expired();
    up.answer = () => jsonAnswer({ access_token: 'renewed', refresh_token: 'rt-new', expires_in: 7200 });
    expect(await ensureFreshCredential(node.ctx, good.id)).toMatchObject({ ok: true, credential: { accessToken: 'renewed' } });
    expect(await tokenOf(good.id)).toBe('renewed');

    const gone = await expired();
    up.answer = () => jsonAnswer({ error: 'invalid_grant' }, 400);
    expect(await ensureFreshCredential(node.ctx, gone.id)).toMatchObject({ ok: false, code: 'NEEDS_REAUTH' });
    expect((await node.storage.getConnection(gone.id))!.status).toBe('needs_reauth');
  });
});

describe('a disconnect', () => {
  it('is told to the provider with the application the account was made with', async () => {
    const clientRow = randomUUID();
    await node.storage.upsertPrincipalProviderClient({
      id: clientRow, provider: 'x', instance: null, principal: ALICE, clientId: 'alices-app',
      clientSecret: sealCredential({ shape: 'static', accessToken: 'alices-secret' }, KEY), tenant: null, registeredAt: new Date().toISOString(),
    });
    const conn = await node.connect({ provider: 'x', providerClientId: clientRow });
    up.answer = () => new Response(null, { status: 200 });
    expect(await revokeConnection(node.ctx, conn.id)).toEqual({ ok: true, toldProvider: true });
    const auth = up.calls[0]!.headers.get('authorization') ?? '';
    expect(Buffer.from(auth.replace('Basic ', ''), 'base64').toString()).toBe('alices-app:alices-secret');
  });

  it('is told with the node\'s application for an account made with that one', async () => {
    const conn = await node.connect({ provider: 'x' });
    up.answer = () => new Response(null, { status: 200 });
    await revokeConnection(node.ctx, conn.id);
    const auth = up.calls[0]!.headers.get('authorization') ?? '';
    expect(Buffer.from(auth.replace('Basic ', ''), 'base64').toString()).toBe('x-client:x-secret');
  });

  it('takes the delegations of that channel away, and of no other', async () => {
    const gone = await node.connect({ provider: 'x', mode: 'shared' });
    const stays = await node.connect({ provider: 'x', mode: 'shared' });
    await node.delegate(gone.id, { appId: 'one.html' });
    await node.delegate(stays.id, { appId: 'two.html' });
    up.answer = () => { throw new Error('offline'); };
    // The provider could not be told, and the disconnect is done all the same.
    expect(await revokeConnection(node.ctx, gone.id)).toEqual({ ok: true, toldProvider: false });
    expect(await node.storage.findDelegation('one.html', 'publish-post')).toBeFalsy();
    expect((await node.storage.findDelegation('two.html', 'publish-post'))!.connectionId).toBe(stays.id);
  });
});
