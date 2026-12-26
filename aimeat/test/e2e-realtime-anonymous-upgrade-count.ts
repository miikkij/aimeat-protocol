/**
 * @file test/e2e-realtime-anonymous-upgrade-count.ts
 * @description A realtime upgrade with no credential on a node in anonymous mode is counted per network
 *   address (index-start.ts, REALTIME_UPGRADES_PER_MINUTE; security review portion 74, F-6deb2f4833):
 *   - the use kept: a socket with no credential opens a room while anonymous mode is on;
 *   - past the count, the next upgrade with no credential from the same address is refused 429
 *     RATE_LIMITED, and the room still holds the sockets that came in before;
 *   - a signed-in account is counted on its own account, so the operator's socket still opens.
 *   The node of this suite starts in anonymous mode (the runner's default), on its own server, so the full
 *   address count reaches no other suite.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-realtime-anonymous-upgrade-count
 * @version-history
 *   2026-12-26 — Initial (security review portion 74, F-6deb2f4833).
 */
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { Duplex } from 'node:stream';
import { registerOwner } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

/** The count index-start.ts gives one holder a minute. */
const PER_MINUTE = 300;

/** A realtime upgrade: its status, and the socket when it opened and `keep` is set. */
function upgrade(query: string, opts: { keep?: boolean; token?: string } = {}): Promise<{ status: number; socket?: Duplex; code?: string }> {
    return new Promise((resolve, reject) => {
        const req = httpRequest(`${BASE}/v1/realtime/ws?${query}`, {
            headers: {
                Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13',
                ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
            },
        });
        const timer = setTimeout(() => { req.destroy(); reject(new Error('upgrade timed out')); }, 8000);
        req.on('response', res => {
            clearTimeout(timer);
            let body = '';
            res.on('data', c => { body += String(c); });
            res.on('end', () => {
                let code: string | undefined;
                try { code = (JSON.parse(body) as { error?: { code?: string } }).error?.code; } catch { /* a bare status line */ }
                resolve({ status: res.statusCode ?? 0, code });
            });
        });
        req.on('upgrade', (res, socket) => {
            clearTimeout(timer);
            if (opts.keep) resolve({ status: res.statusCode ?? 101, socket });
            else { socket.destroy(); resolve({ status: res.statusCode ?? 101 }); }
        });
        req.on('error', err => { clearTimeout(timer); reject(err); });
        req.end();
    });
}

let operator = { name: '', token: '' };
let roomId = '';
const held: Duplex[] = [];

console.log('\n=== AIMEAT Realtime Anonymous Upgrade Count E2E ===\n');

await test('setup: the operator opens a room, and a socket with no credential joins it', async () => {
    const o = await registerOwner(BASE, `rtanon${Date.now().toString(36)}`);
    operator = { name: o.name, token: o.token };
    const room = await json('/v1/realtime/rooms', {
        method: 'POST', headers: { Authorization: `Bearer ${operator.token}` }, body: JSON.stringify({ app_type: 'whiteboard', name: 'anon-count', max_peers: 50 }),
    });
    assert(room.status === 201, `room: ${room.status} ${JSON.stringify(room.body)}`);
    roomId = room.body.data.id;
    // The use kept: anonymous mode lets a socket with no credential in. It stays, so the room stays.
    const first = await upgrade(`room=${roomId}&nick=carol`, { keep: true });
    assert(first.status === 101 && !!first.socket, `the first socket with no credential opens: ${first.status}`);
    held.push(first.socket!);
});

await test('within the count, sockets with no credential keep opening', async () => {
    let opened = 1;
    for (let i = 1; i < PER_MINUTE; i++) {
        const r = await upgrade(`room=${roomId}&nick=dave`);
        assert(r.status === 101, `upgrade ${i + 1} of ${PER_MINUTE}: ${r.status} ${r.code ?? ''}`);
        opened++;
    }
    assert(opened === PER_MINUTE, `opened ${opened}`);
});

await test('FAILURE: past the count, an upgrade with no credential from the same address is refused 429', async () => {
    const r = await upgrade(`room=${roomId}&nick=mallory`);
    assert(r.status === 429 && r.code === 'RATE_LIMITED', `expected 429 RATE_LIMITED, got ${r.status} ${r.code ?? ''}`);
    // Read back as the room's maker: the room is there, and the socket that came first is still in it.
    const room = await json(`/v1/realtime/rooms/${roomId}`, { headers: { Authorization: `Bearer ${operator.token}` } });
    assert(room.status === 200, `the room is still there: ${room.status}`);
    const peers = JSON.stringify(room.body.data);
    assert(peers.includes('carol'), `the first socket is still in the room: ${peers.slice(0, 300)}`);
    assert(!peers.includes('mallory'), 'the refused socket is not in the room');
});

await test('a signed-in account is counted on its own account: the operator\'s socket still opens', async () => {
    const r = await upgrade(`room=${roomId}&nick=operator`, { token: operator.token });
    assert(r.status === 101, `the operator's socket: ${r.status} ${r.code ?? ''}`);
});

await test('FAILURE: an account that is not the operator cannot switch anonymous mode, which decides who is counted here', async () => {
    const bob = await registerOwner(BASE, `rtbob${Date.now().toString(36)}`);
    const before = await json('/v1/admin/config?section=node', { headers: { Authorization: `Bearer ${operator.token}` } });
    const refused = await json('/v1/admin/config', {
        method: 'PUT', headers: { Authorization: `Bearer ${bob.token}` },
        body: JSON.stringify({ changes: [{ path: 'node.anonymous_mode', value: false }] }),
    });
    assert(refused.status === 403, `a non-operator changed node.anonymous_mode: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    const after = await json('/v1/admin/config?section=node', { headers: { Authorization: `Bearer ${operator.token}` } });
    assert(sameJson(after.body?.data, before.body?.data), 'the refused change altered the node settings');
});

for (const s of held) s.destroy();
finish();
