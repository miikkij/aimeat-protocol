/**
 * @file test/e2e-anonymous-build-request.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shared anonymous token and the build request: it neither reads nor sends the
 *   place's one build request, and does not read the account trail; a signed-in owner reads both.
 *
 *   The token POST /v1/auth/anonymous mints reads as kind 'agent', so a refusal that tested
 *   `caller.kind === 'anonymous'` let it read and file the build request and read the account trail.
 *   The sites ask the caller's `anonymous` field now (services/caller-context.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-anonymous-build-request
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial: the step moved from e2e-anonymous.ts, which stays under its line
 *     baseline (secaudit2026nov26).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';

const TAG = Date.now().toString(36).slice(-6);

console.log('\nThe shared anonymous token and the build request (anonymous mode on)');

const owner = await registerOwner(BASE, `anonbr${TAG}`);
let anonToken = '';

await test('setup: the node mints the shared anonymous token', async () => {
    const r = await json('/v1/auth/anonymous', { method: 'POST' });
    assert(r.status === 200 && typeof r.body?.data?.token === 'string', `anonymous token: ${r.status} ${JSON.stringify(r.body?.error)}`);
    anonToken = r.body.data.token;
});

const anonAuth = (opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${anonToken}` } });
const ownerAuth = (opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${owner.token}` } });
const shown = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data).slice(0, 200)}`;

// secaudit2026nov26: the minted token reads as kind 'agent', so a refusal that tested
// `caller.kind === 'anonymous'` let it read and file the place's one build request and read the
// account trail. The sites ask the caller's `anonymous` field now (services/caller-context.ts).
await test('Build request and trail: the minted token is 403 FORBIDDEN on read, send and trail; the owner reads the request and the trail', async () => {
    const read = await json('/v1/build-with-you/request', anonAuth());
    expectRefusal(read, 403, 'FORBIDDEN');
    const send = await json('/v1/build-with-you/request', anonAuth({ method: 'POST', body: JSON.stringify({ what: 'anon guard', forWhom: 'x', use: 'x', readyWhen: 'x' }) }));
    expectRefusal(send, 403, 'FORBIDDEN');
    const trail = await json('/v1/build-with-you/trail', anonAuth());
    expectRefusal(trail, 403, 'FORBIDDEN');
    const own = await json('/v1/build-with-you/request', ownerAuth());
    assert(own.status === 200, `owner GET request: ${shown(own)}`);
    const ownTrail = await json('/v1/build-with-you/trail', ownerAuth());
    assert(ownTrail.status === 200, `owner GET trail: ${shown(ownTrail)}`);
});

finish();
