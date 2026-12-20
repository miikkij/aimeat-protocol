/**
 * @file test/e2e-app-version-retention.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for how long an app's published versions are kept (services/app/version-retention.ts,
 *   wish-sovellusten-versiohistorian-s-ilytys):
 *   - the operator sets apps.version_keep on the Config route, and a publish then removes the versions
 *     past it; the versions list, read as anybody, holds the first version and the newest ones;
 *   - a rollback to a removed version is refused with VERSION_NOT_FOUND, and one to a kept version works;
 *   - 0 keeps every version again;
 *   - refusals: a negative value, and another owner who does not run the node; each followed by a read
 *     that shows the setting unchanged.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-version-retention
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';

const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');

(async () => {
    console.log('\n── App version retention: the newest versions are kept, the operator decides how many ──');
    const alice = await registerOwner(BASE, `retaina${Date.now()}`);
    const bob = await registerOwner(BASE, `retainb${Date.now()}`);
    const auth = { Authorization: `Bearer ${alice.token}` };
    const f = `retain${Date.now()}.html`;
    const app = `/v1/apps/${encodeURIComponent(alice.name)}/${encodeURIComponent(f)}`;
    const publish = (n: number) => json('/v1/apps', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(`<!DOCTYPE html><html lang="en"><body><h1>Version ${n}</h1></body></html>`), name: 'Retain', description: 'An app with many versions.', roadmap: `Version ${n}.` }),
    });
    const setKeep = (value: unknown, token = alice.token) => json('/v1/admin/config', {
        method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ changes: [{ path: 'apps.version_keep', value }] }),
    });
    const keepNow = async () => {
        const r = await json('/v1/admin/config', { headers: auth });
        return r.body?.data?.schema?.['apps.version_keep']?.value;
    };
    const versions = async () => {
        const r = await json(`${app}/versions`);
        assert(r.status === 200, `versions list: ${r.status} ${JSON.stringify(r.body?.error)}`);
        return (r.body.data.versions as Array<{ version_number: number }>).map(v => v.version_number).sort((a, b) => a - b);
    };

    await test('the default keeps 50: five versions all stay', async () => {
        assert(await keepNow() === 50, `the default is 50: ${await keepNow()}`);
        for (let n = 1; n <= 5; n++) {
            const p = await publish(n);
            assert(p.status === 201 && p.body.data.version_number === n, `v${n}: ${p.status} ${JSON.stringify(p.body?.error ?? p.body?.data?.version_number)}`);
        }
        const v = await versions();
        assert(JSON.stringify(v) === JSON.stringify([1, 2, 3, 4, 5]), `all five kept: ${JSON.stringify(v)}`);
    });

    await test('a negative value is refused, and another owner may not change the setting; it stays 50', async () => {
        expectRefusal(await setKeep(-1), 400);
        const asBob = await setKeep(2, bob.token);
        assert(asBob.status === 403 || asBob.status === 401, `another owner is refused: ${asBob.status} ${JSON.stringify(asBob.body?.error)}`);
        assert(await keepNow() === 50, `the setting is unchanged: ${await keepNow()}`);
    });

    await test('the operator keeps 2: the next publish removes the versions past it and keeps the first', async () => {
        const set = await setKeep(2);
        assert(set.status === 200, `the operator sets 2: ${set.status} ${JSON.stringify(set.body?.error)}`);
        assert(await keepNow() === 2, `read back: ${await keepNow()}`);
        const p = await publish(6);
        assert(p.status === 201 && p.body.data.version_number === 6, `v6: ${p.status} ${JSON.stringify(p.body?.error)}`);
        const v = await versions();
        assert(JSON.stringify(v) === JSON.stringify([1, 5, 6]), `the first and the newest two stay: ${JSON.stringify(v)}`);
        const live = await fetch(`${BASE}${app}`);
        const text = await live.text();
        assert(live.status === 200 && text.includes('Version 6'), `the live app is version 6: ${live.status}`);
    });

    await test('a rollback to a removed version says it is not kept; one to a kept version works', async () => {
        expectRefusal(await json(`${app}/rollback`, { method: 'POST', headers: auth, body: JSON.stringify({ version: 3, note: 'gone' }) }), 404, 'VERSION_NOT_FOUND');
        const back = await json(`${app}/rollback`, { method: 'POST', headers: auth, body: JSON.stringify({ version: 1, note: 'the first one' }) });
        assert(back.status === 201 || back.status === 200, `rollback to version 1: ${back.status} ${JSON.stringify(back.body?.error)}`);
        const v = await versions();
        assert(JSON.stringify(v) === JSON.stringify([1, 6, 7]), `the rollback is version 7, and the first stays: ${JSON.stringify(v)}`);
    });

    await test('0 keeps every version again', async () => {
        const set = await setKeep(0);
        assert(set.status === 200, `the operator sets 0: ${set.status}`);
        for (let n = 8; n <= 10; n++) {
            const p = await publish(n);
            assert(p.status === 201, `v${n}: ${p.status} ${JSON.stringify(p.body?.error)}`);
        }
        const v = await versions();
        assert(JSON.stringify(v) === JSON.stringify([1, 6, 7, 8, 9, 10]), `nothing more removed: ${JSON.stringify(v)}`);
        const reset = await setKeep(50);
        assert(reset.status === 200, `back to the default: ${reset.status}`);
    });

    finish();
})();
