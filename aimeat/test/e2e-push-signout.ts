/**
 * @file test/e2e-push-signout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A browser stops being a push device of an account when the person signs out in it
 *   (security review, item 32.1). The sign-out request names the browser's push address; a sign-out
 *   that cannot name it ends the devices that sign-in registered; signing out everywhere, on the other
 *   devices or on one of them ends the devices of the sign-ins it ends, and so does a changed password. The person's other devices, an
 *   app's own device, a device an agent registered and another account's devices stay.
 * @structure Phase 0 setup · Phase 1 one sign-out · Phase 2 what a sign-out leaves alone ·
 *   Phase 3 apps and agents · Phase 4 several sign-ins at once
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=push-signout
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 32.1).
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { appTokenByGrant } from './helpers/app-grant.js';

const PASSWORD = 'PushSign0ut#Pw';
const run = Date.now();
const alice = `pushalice${run}`;
const bob = `pushbob${run}`;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
/** A push address of a browser. It is on the test node itself, which the address check lets through. */
const address = (name: string) => `${BASE}/push-test-device/${name}-${run}`;

interface SignIn { token: string; sessionId: string; cookie: string }

async function register(username: string): Promise<void> {
    const r = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username, display_name: username, password: PASSWORD }) });
    assert(r.status === 201, `register ${username}: ${r.status} ${JSON.stringify(r.body)}`);
}

/** Sign in as a browser does: an access token and the refresh cookie. */
async function signIn(username: string): Promise<SignIn> {
    const res = await fetch(`${BASE}/v1/ghii/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORD }),
    });
    const body = await res.json() as any;
    assert(res.status === 200, `login ${username}: ${res.status} ${JSON.stringify(body)}`);
    const cookie = res.headers.getSetCookie().map(c => /^(aimeat_rt=[^;]+)/.exec(c)?.[1]).find(Boolean) ?? '';
    assert(cookie !== '', 'login sets the refresh cookie');
    return { token: body.data.token, sessionId: body.data.session_id, cookie };
}

async function subscribe(token: string, endpoint: string): Promise<void> {
    const r = await json('/v1/push/subscribe', {
        method: 'POST', headers: auth(token), body: JSON.stringify({ endpoint, keys: { p256dh: `p256dh-${endpoint.slice(-40)}`, auth: 'test-auth' } }),
    });
    assert(r.status === 201, `subscribe ${endpoint}: ${r.status} ${JSON.stringify(r.body)}`);
}

async function devicesOf(token: string): Promise<string[]> {
    const r = await json('/v1/push/subscriptions', { headers: auth(token) });
    assert(r.status === 200, `list devices: ${r.status} ${JSON.stringify(r.body)}`);
    return (r.body.data.subscriptions as { endpoint: string }[]).map(s => s.endpoint);
}

const revoke = (headers: Record<string, string>, body?: unknown) =>
    json('/v1/auth/revoke', { method: 'POST', headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function main() {
    console.log('\nPhase 0: setup');
    // `keeper` stays signed in through the suite and reads alice's device list.
    let keeper: SignIn = { token: '', sessionId: '', cookie: '' };
    let bobIn: SignIn = keeper;
    const phone = address('phone');
    const bobs = address('bobs-laptop');
    await test('two people, each with a device that must survive', async () => {
        await register(alice);
        await register(bob);
        keeper = await signIn(alice);
        bobIn = await signIn(bob);
        await subscribe(keeper.token, phone);
        await subscribe(bobIn.token, bobs);
        assert((await devicesOf(keeper.token)).join() === phone, 'alice starts with her phone');
    });

    console.log('\nPhase 1: one sign-out');
    await test('a sign-out that names the browser ends that device, and the answer says so', async () => {
        const laptop = await signIn(alice);
        const here = address('laptop');
        await subscribe(laptop.token, here);
        const out = await revoke({ ...auth(laptop.token), Cookie: laptop.cookie }, { push_endpoint: here });
        assert(out.status === 200, `revoke ${out.status} ${JSON.stringify(out.body)}`);
        assert(out.body.data.revoked === true, 'the session is revoked');
        const left = await devicesOf(keeper.token);
        assert(!left.includes(here), `the signed-out browser is still a device: ${left.join()}`);
        assert(left.includes(phone), 'the phone, signed in on its own, stays');
        assert(out.body.data.push_device_ended === true, `the answer says the device ended: ${JSON.stringify(out.body.data)}`);
        const after = await json('/v1/push/subscriptions', { headers: auth(laptop.token) });
        assert(after.status === 401, `the signed-out token reads nothing, got ${after.status}`);
    });

    await test('a sign-out that names no address ends the device its sign-in registered', async () => {
        const laptop = await signIn(alice);
        const here = address('laptop-silent');
        await subscribe(laptop.token, here);
        // The cookie alone, as the sign-out bridge of an app page sends it.
        const out = await revoke({ Cookie: laptop.cookie });
        assert(out.status === 200, `revoke ${out.status}`);
        const left = await devicesOf(keeper.token);
        assert(!left.includes(here), `the device of the ended sign-in is still there: ${left.join()}`);
        assert(left.includes(phone), 'the phone stays');
    });

    await test('a browser registered under an earlier sign-in ends by its address', async () => {
        const earlier = await signIn(alice);
        const here = address('laptop-earlier');
        await subscribe(earlier.token, here);
        const later = await signIn(alice);
        const out = await revoke({ Cookie: later.cookie }, { push_endpoint: here });
        assert(out.status === 200 && out.body.data.push_device_ended === true, `revoke ${out.status} ${JSON.stringify(out.body.data)}`);
        assert(!(await devicesOf(keeper.token)).includes(here), 'the browser is still a device');
    });

    await test('signing in again and allowing notifications registers the browser again', async () => {
        const again = await signIn(alice);
        const here = address('laptop');
        await subscribe(again.token, here);
        assert((await devicesOf(keeper.token)).includes(here), 'the browser is a device again');
        const off = await json(`/v1/push/subscribe?endpoint=${encodeURIComponent(here)}`, { method: 'DELETE', headers: auth(again.token) });
        assert(off.status === 200, `turn off ${off.status}`);
    });

    console.log('\nPhase 2: what a sign-out leaves alone');
    await test("another account's device stays, though the sign-out names its address", async () => {
        const laptop = await signIn(alice);
        const out = await revoke({ ...auth(laptop.token), Cookie: laptop.cookie }, { push_endpoint: bobs });
        assert(out.status === 200, `revoke ${out.status}`);
        assert(out.body.data.push_device_ended === false, `nothing of alice's ended: ${JSON.stringify(out.body.data)}`);
        assert((await devicesOf(bobIn.token)).includes(bobs), "bob's device is gone");
    });

    await test('a browser bob took over keeps his notifications when alice signs out in it', async () => {
        const shared = address('shared');
        const a = await signIn(alice);
        await subscribe(a.token, shared);
        await subscribe(bobIn.token, shared);
        const out = await revoke({ Cookie: a.cookie }, { push_endpoint: shared });
        assert(out.status === 200, `revoke ${out.status}`);
        assert((await devicesOf(bobIn.token)).includes(shared), "bob's browser is gone");
    });

    await test('a request with no sign-in ends nothing and does not say whether the address is known', async () => {
        const out = await revoke({}, { push_endpoint: phone });
        assert(out.status === 200, `revoke ${out.status}`);
        assert(out.body.data.push_device_ended === null, `not judged: ${JSON.stringify(out.body.data)}`);
        assert((await devicesOf(keeper.token)).includes(phone), 'the phone is gone');
    });

    await test('something that is no push address never keeps the person signed in', async () => {
        for (const bad of [{ a: 1 }, 'x'.repeat(2049), null]) {
            const laptop = await signIn(alice);
            const out = await revoke({ ...auth(laptop.token), Cookie: laptop.cookie }, { push_endpoint: bad });
            assert(out.status === 200 && out.body.data.push_device_ended === null, `not judged: ${out.status} ${JSON.stringify(out.body.data)}`);
            expectRefusal(await json('/v1/push/subscriptions', { headers: auth(laptop.token) }), 401, 'INVALID_TOKEN');
        }
        assert((await devicesOf(keeper.token)).includes(phone), 'the phone is gone');
    });

    await test('a sign-out that asks nothing about a device answers as before', async () => {
        const laptop = await signIn(alice);
        const out = await revoke({ ...auth(laptop.token), Cookie: laptop.cookie });
        assert(out.status === 200 && out.body.data.revoked === true && !('push_device_ended' in out.body.data),
            `the old answer: ${JSON.stringify(out.body.data)}`);
    });

    console.log('\nPhase 3: apps and agents');
    await test("an app's sign-out ends that app's device and no other", async () => {
        const token = await appTokenByGrant(BASE, { owner: alice, ownerToken: keeper.token, filename: 'signout.html', scope: 'push:receive' });
        const own = address('app');
        await subscribe(token, own);
        const other = await revoke(auth(token), { push_endpoint: phone });
        assert(other.status === 200 && other.body.data.push_device_ended === false, `an app names the phone: ${JSON.stringify(other.body.data)}`);
        const between = await devicesOf(keeper.token);
        assert(between.includes(phone) && between.includes(own), `both stay: ${between.join()}`);
        const token2 = await appTokenByGrant(BASE, { owner: alice, ownerToken: keeper.token, filename: 'signout.html', scope: 'push:receive' });
        const out = await revoke(auth(token2), { push_endpoint: own });
        assert(out.status === 200 && out.body.data.push_device_ended === true, `the app names its own: ${JSON.stringify(out.body.data)}`);
        assert(!(await devicesOf(keeper.token)).includes(own), "the app's device is still there");
    });

    console.log('\nPhase 4: several sign-ins at once');
    await test('signing one other device out ends its notifications and no more', async () => {
        const tablet = await signIn(alice);
        const there = address('tablet');
        await subscribe(tablet.token, there);
        const out = await json(`/v1/auth/sessions/${tablet.sessionId}`, { method: 'DELETE', headers: auth(keeper.token) });
        assert(out.status === 200, `sign one out ${out.status} ${JSON.stringify(out.body)}`);
        const left = await devicesOf(keeper.token);
        assert(!left.includes(there) && left.includes(phone), `only the tablet goes: ${left.join()}`);
    });

    await test("FAILURE: another person and an app of alice's end none of her devices this way", async () => {
        const tablet = await signIn(alice);
        const there = address('tablet-kept');
        await subscribe(tablet.token, there);
        const one = `/v1/auth/sessions/${tablet.sessionId}`;
        const byBob = await json(one, { method: 'DELETE', headers: auth(bobIn.token) });
        expectRefusal(byBob, 404, 'NOT_FOUND');
        const token = await appTokenByGrant(BASE, { owner: alice, ownerToken: keeper.token, filename: 'signout.html', scope: 'push:receive' });
        for (const path of [one, '/v1/auth/sessions/others', '/v1/auth/sessions']) {
            const byApp = await json(path, { method: 'DELETE', headers: auth(token) });
            expectRefusal(byApp, 403, 'ACCESS_DENIED');
        }
        const left = await devicesOf(keeper.token);
        assert(left.includes(there) && left.includes(phone), `both stay: ${left.join()}`);
    });

    await test('signing the other devices out ends theirs and keeps this one', async () => {
        const tablet = await signIn(alice);
        const there = address('tablet-2');
        await subscribe(tablet.token, there);
        const out = await json('/v1/auth/sessions/others', { method: 'DELETE', headers: auth(keeper.token) });
        assert(out.status === 200, `others ${out.status} ${JSON.stringify(out.body)}`);
        const left = await devicesOf(keeper.token);
        assert(!left.includes(there) && left.includes(phone), `the other device goes: ${left.join()}`);
    });

    await test('a changed password ends the devices of the sign-ins it ends, and keeps this one', async () => {
        const tablet = await signIn(alice);
        const there = address('tablet-3');
        await subscribe(tablet.token, there);
        const out = await json('/v1/ghii/password/change', {
            method: 'POST', headers: auth(keeper.token), body: JSON.stringify({ current_password: PASSWORD, new_password: PASSWORD }),
        });
        assert(out.status === 200, `change the password ${out.status} ${JSON.stringify(out.body)}`);
        const left = await devicesOf(keeper.token);
        assert(!left.includes(there) && left.includes(phone), `the ended sign-in's device goes: ${left.join()}`);
        assert((await devicesOf(bobIn.token)).includes(bobs), "bob's device is gone");
    });

    await test("signing out everywhere ends the person's devices, and keeps an app's and bob's", async () => {
        const token = await appTokenByGrant(BASE, { owner: alice, ownerToken: keeper.token, filename: 'signout.html', scope: 'push:receive' });
        const own = address('app-kept');
        await subscribe(token, own);
        const out = await json('/v1/auth/sessions', { method: 'DELETE', headers: auth(keeper.token) });
        assert(out.status === 200, `everywhere ${out.status} ${JSON.stringify(out.body)}`);
        const back = await signIn(alice);
        const left = await devicesOf(back.token);
        assert(left.join() === own, `only the app's own device is left: ${left.join()}`);
        assert((await devicesOf(bobIn.token)).includes(bobs), "bob's device is gone");
    });

    finish();
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
