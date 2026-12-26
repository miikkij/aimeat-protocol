/**
 * @file test/e2e-ext-time-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension action's time limit (`limits.timeout_ms`), end to end over HTTP:
 *     - an action inside one long engine call, which the engine itself never interrupts, is answered
 *       with EXTENSION_TIMEOUT, and the node answers other requests while it runs;
 *     - the same extension's other action runs right after it;
 *     - an action that waits for the node longer than its limit is not ended by it;
 *     - another owner cannot raise the limit (their PUT makes their own extension), and the limit
 *       stays what the installer set.
 *   FIRST FAIL: with the sandbox in the node's own thread the long action holds the event loop, so
 *   no other request is answered and the suite does not end.
 * @version-history
 *   2026-12-26 — A PUT to a name another account holds makes the caller's own `<account>/<name>`; it was 403.
 *   2026-12-22 — Initial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ext-time-limit
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BASE, test, assert, expectRefusal, json, finish } from './helpers/harness.js';
import { ownerSignIn } from './helpers/owner-login.js';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

console.log('\n=== Extension time limit E2E ===\n');

// A far side that answers after the action's limit has passed.
const far = http.createServer((_req, res) => { setTimeout(() => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('late'); }, 700); });

async function signedInOwner(label: string, username = `exlim${label}${Date.now()}`): Promise<{ Authorization: string }> {
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username, display_name: 'Ext Limit', password: 'ExtLimit12345' }) });
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    return { Authorization: `Bearer ${(await ownerSignIn(BASE, username, 'ExtLimit12345')).body.data.token as string}` };
}

async function run() {
    await new Promise<void>(r => { far.listen(0, '127.0.0.1', r); });
    const farUrl = `http://127.0.0.1:${(far.address() as AddressInfo).port}/`;
    // The first account on a fresh node becomes its operator, so neither party of the refusal below is it.
    await signedInOwner('seed');
    const installer = `exlima${Date.now()}`;
    const headers = await signedInOwner('a', installer);
    const other = await signedInOwner('b');
    const name = `time-limit-${Date.now()}`;
    const call = (action: string, input: Record<string, unknown> = {}) =>
        json(`/v1/ext/${name}/${action}`, { method: 'POST', headers, body: JSON.stringify(input) });

    const extension = (timeoutMs: number) => JSON.stringify({
        manifest: JSON.stringify({
            metadata: { name, version: '1.0.0', description: 'time limit e2e', author: 'e2e' },
            capabilities: ['network'],
            actions: ['long', 'ping', 'wait'].map(id => ({ id, method: 'POST', path: `/${id}`, script: id })),
            limits: { timeout_ms: timeoutMs, max_api_calls: 5 },
        }),
        scripts: {
            long: "export default async function(){ return { at: 'a'.repeat(4000000).indexOf('a'.repeat(2000000) + 'b') }; }",
            ping: 'export default async function(ctx, input){ return { pong: input.n }; }',
            // Two reads of 700 ms each: the run takes longer than the limit and almost all of it is waiting.
            wait: 'export default async function(ctx, input){ await ctx.fetch(input.url); const r = await ctx.fetch(input.url); return { text: r.text }; }',
        },
    });

    await test('an extension with a one second limit installs and is active', async () => {
        const installed = await json('/v1/extensions', { method: 'POST', headers, body: extension(1000) });
        assert(installed.status === 201, `install ${installed.status}: ${JSON.stringify(installed.body?.error)}`);
        const on = await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers, body: '{}' });
        assert(on.status === 200, `activate ${on.status}: ${JSON.stringify(on.body?.error)}`);
    });

    await test('an action inside one long engine call ends at its limit, and the node answers others meanwhile', async () => {
        let running = true, answered = 0;
        const long = call('long').finally(() => { running = false; });
        await sleep(200);
        while (running) {
            const other = await json('/v1/build');
            assert(other.status === 200, `another request answered ${other.status}`);
            if (running) answered++;
            await sleep(50);
        }
        const ended = await long;
        assert(ended.status === 500, `the long action answered ${ended.status}`);
        assert(ended.body?.error?.code === 'EXTENSION_TIMEOUT', `the long action answered ${JSON.stringify(ended.body?.error)}`);
        assert(answered >= 3, `the node answered ${answered} other requests while the action ran`);
    });

    await test('the same extension runs right after it', async () => {
        const ping = await call('ping', { n: 7 });
        assert(ping.status === 200, `ping ${ping.status}: ${JSON.stringify(ping.body?.error)}`);
        assert(JSON.stringify(ping.body).includes('"pong":7'), `ping answered ${JSON.stringify(ping.body)}`);
    });

    await test('an action that waits for the node past its limit is not ended by it', async () => {
        const wait = await call('wait', { url: farUrl });
        assert(wait.status === 200, `wait ${wait.status}: ${JSON.stringify(wait.body?.error)}`);
        assert(JSON.stringify(wait.body).includes('"text":"late"'), `wait answered ${JSON.stringify(wait.body)}`);
    });

    await test('another owner cannot raise the limit, and it stays what the installer set', async () => {
        const take = await json(`/v1/extensions/${name}`, { method: 'PUT', headers: other, body: extension(5000) });
        // The other owner gets an extension of their own under their account's name.
        assert(take.status === 201 && String(take.body.data.extension.full_name).endsWith(`/${name}`), `the other owner's PUT: ${take.status}`);
        const exact = await json(`/v1/extensions/${encodeURIComponent(`${installer}/${name}`)}`, { method: 'PUT', headers: other, body: extension(5000) });
        expectRefusal(exact, 403);
        const kept = await json(`/v1/extensions/${name}`, { headers });
        assert(kept.body.data.extension.limits.timeoutMs === 1000, `the limit reads ${JSON.stringify(kept.body.data.extension.limits)}`);
    });

    await json(`/v1/extensions/${name}`, { method: 'DELETE', headers });
    far.close();
    finish();
}

void run();
