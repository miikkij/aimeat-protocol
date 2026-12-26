/**
 * @file test/unit/connections-callback-provider.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A sign-in round takes only the answer of the provider it was started with. A provider
 *   that runs on many servers has a callback address for each server, and an answer that names its
 *   issuer (RFC 9207) is held to it, both before the code is redeemed. A provider that names no issuer
 *   and a server registered before the addresses existed go on working (security review portion 54,
 *   F-c6cedd0004).
 * @usage cd aimeat && pnpm exec vitest run test/unit/connections-callback-provider.test.ts
 * @version-history
 *   2026-12-25 — The person signing in has an account; no case changed.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BASE_URL, KEY, NODE, connectionNode, installUpstream, jsonAnswer, type ConnectionNode, type Upstream } from '../helpers/connection-fixture.js';
import { completeAuthorization, startAuthorization } from '../../src/services/connections/oauth.js';
import { registerAtInstance } from '../../src/services/connections/internal/instance.js';
import { bindingHash } from '../../src/services/oauth/round-secrets.js';
import { standingAccount } from '../helpers/standing-account.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const ALICE = `alice@${NODE}`;
const PLAIN = `${BASE_URL}/v1/connections/callback`;
let node: ConnectionNode;
let up: Upstream;

beforeEach(async () => {
  node = connectionNode();
  await standingAccount(node.storage, 'alice');
  up = installUpstream((c) => {
    if (c.url.pathname === '/api/v1/apps') return jsonAnswer({ client_id: `app-at-${c.url.host}`, client_secret: 's' });
    if (c.url.pathname === '/oauth/token') return jsonAnswer({ access_token: 'at', scope: 'read write' });
    if (c.url.pathname === '/api/v1/accounts/verify_credentials') return jsonAnswer({ id: '1', acct: 'alice' });
    if (c.url.href === 'https://api.x.com/2/oauth2/token') return jsonAnswer({ access_token: 'at', refresh_token: 'rt', expires_in: 7200 });
    if (c.url.pathname === '/2/users/me') return jsonAnswer({ data: { id: 'x1', username: 'alice' } });
    throw new Error(`nothing answers ${c.method} ${c.url.href}`);
  });
});
afterEach(() => { up.restore(); });

async function start(provider: string, instance?: string): Promise<{ state: string; redirect: URL }> {
  const out = await startAuthorization(node.ctx, {
    principal: ALICE, provider, instance, mode: 'personal', returnUrl: '/', bindBrowser: () => bindingHash('browser'), bindCookie: 'plain',
  });
  if (!out.ok) throw new Error(`${out.code}: ${out.reason}`);
  const authorize = [...new URL(out.authorizeUrl).searchParams.entries()];
  const q = Object.fromEntries(authorize);
  return { state: q.state!, redirect: new URL(q.redirect_uri!) };
}

/** The browser arrives at `address` with an answer for `state`, as the callback route reads it. */
function arrive(state: string, address: URL, iss = ''): ReturnType<typeof completeAuthorization> {
  const tag = address.pathname.slice('/v1/connections/callback'.length).replace(/^\//, '');
  return completeAuthorization(node.ctx, { state, code: 'the-code', binding: 'browser', callbackTag: tag, iss } as Parameters<typeof completeAuthorization>[1]);
}

/** The servers the code was sent to. */
const redeemedAt = () => up.calls.filter(c => /\/token$/.test(c.url.pathname)).map(c => c.url.host);

describe('an answer of another server', () => {
  it('does not finish a round, and its code is not sent to the server the round names', async () => {
    const good = await start('mastodon', 'good.example');
    const other = await start('mastodon', 'other.example');
    // The person came to good.example through a round of other.example; good.example sends the browser
    // back to the address the node registered there.
    const out = await arrive(other.state, good.redirect);
    expect(redeemedAt()).toEqual([]);
    expect(out).toMatchObject({ ok: false, code: 'WRONG_PROVIDER' });
    expect(await node.storage.listConnections({ principal: ALICE })).toEqual([]);
  });

  it('does not finish a round when it comes from a provider at a fixed address', async () => {
    const other = await start('mastodon', 'other.example');
    const x = await start('x');
    expect(await arrive(other.state, x.redirect)).toMatchObject({ ok: false, code: 'WRONG_PROVIDER' });
    expect(redeemedAt()).toEqual([]);
  });

  it('is refused by the issuer it names', async () => {
    const x = await start('x');
    expect(await arrive(x.state, x.redirect, 'https://www.linkedin.com')).toMatchObject({ ok: false, code: 'WRONG_PROVIDER' });
    expect(redeemedAt()).toEqual([]);

    await registerAtInstance(node.storage, KEY, 'mastodon', 'https://early.example', { name: 'AIMEAT', redirectUri: PLAIN, scopes: ['read'], website: BASE_URL });
    const early = await start('mastodon', 'early.example');
    expect(await arrive(early.state, early.redirect, 'https://good.example')).toMatchObject({ ok: false, code: 'WRONG_PROVIDER' });
    expect(redeemedAt()).toEqual([]);
  });
});

describe('a round goes on working', () => {
  it('for a server, at the address the node registered there', async () => {
    const good = await start('mastodon', 'good.example');
    const registered = new URLSearchParams(up.calls.find(c => c.url.pathname === '/api/v1/apps')!.body).get('redirect_uris');
    expect(registered).toBe(good.redirect.href);
    expect(await arrive(good.state, good.redirect, 'https://good.example/')).toMatchObject({ ok: true });
    expect(redeemedAt()).toEqual(['good.example']);
    // The address the code was asked for is the address it is redeemed with.
    const redeemed = new URLSearchParams(up.calls.find(c => c.url.pathname === '/oauth/token')!.body);
    expect(redeemed.get('redirect_uri')).toBe(good.redirect.href);
  });

  it('for a provider that names no issuer', async () => {
    const x = await start('x');
    expect(x.redirect.href).toBe(PLAIN);
    expect(await arrive(x.state, x.redirect)).toMatchObject({ ok: true });
  });

  it('for a server where the node was registered at the plain address', async () => {
    await registerAtInstance(node.storage, KEY, 'mastodon', 'https://early.example', { name: 'AIMEAT', redirectUri: PLAIN, scopes: ['read'], website: BASE_URL });
    const early = await start('mastodon', 'early.example');
    expect(early.redirect.href).toBe(PLAIN);
    expect(await arrive(early.state, early.redirect)).toMatchObject({ ok: true });
  });

  it('for a node whose operator set another callback path', async () => {
    node = connectionNode({ connectRedirectUri: 'https://node.example/oauth/back' });
    await standingAccount(node.storage, 'alice');
    const good = await start('mastodon', 'good.example');
    expect(good.redirect.href).toBe('https://node.example/oauth/back');
    expect(await completeAuthorization(node.ctx, { state: good.state, code: 'c', binding: 'browser' })).toMatchObject({ ok: true });
  });
});
