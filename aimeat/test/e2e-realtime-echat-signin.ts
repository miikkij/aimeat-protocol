/**
 * @file test/e2e-realtime-echat-signin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The encrypted chat (echat) for an account of the node, with anonymous chat
 *   (echat.anonymous) off, as it ships:
 *   - a socket without a credential is refused 401 SIGN_IN_REQUIRED, and GET /v1/echat names the mode
 *     "signed-in" in its aimeat-echat-mode meta tag;
 *   - two different accounts join one room by its name with a realtime ticket from POST /v1/ws/ticket,
 *     and a chat line passes from one to the other; the room is an echat room that names no account;
 *   - a ticket that was never minted, and one minted for another socket, are refused 401 and never
 *     taken for an anonymous visitor;
 *   - with echat.anonymous on the page says "anonymous" and a socket without a credential joins; off
 *     again, it is refused again.
 *   The anonymous path, its per-address limit and the room limits are in e2e-realtime-rooms (Phase 5).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-realtime-echat-signin
 * @version-history
 *   2026-12-11 -- Initial (wish-salattu-chat-toimii-kirjautuneelle-anonyymi-pysyy-kiinni).
 */
import { WebSocket } from 'ws';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { registerOwner } from './helpers/owner-login.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const WS_BASE = BASE.replace(/^http/, 'ws');
const STAMP = Date.now().toString(36);
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

interface Frame { type: string; [field: string]: unknown }

/** One socket in a room: frames wait in a list until a test asks for one by type. */
class Sock {
    private pending: Frame[] = [];
    private waiters: Array<{ match: (m: Frame) => boolean; resolve: (m: Frame) => void }> = [];
    private constructor(private ws: WebSocket) {
        ws.on('message', data => {
            let msg: Frame;
            try { msg = JSON.parse(data.toString('utf-8')) as Frame; } catch { return; }
            const idx = this.waiters.findIndex(w => w.match(msg));
            if (idx >= 0) { this.waiters.splice(idx, 1)[0].resolve(msg); return; }
            this.pending.push(msg);
        });
    }
    static open(query: string): Promise<Sock> {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(`${WS_BASE}/v1/realtime/ws?${query}`);
            const timer = setTimeout(() => { ws.terminate(); reject(new Error('socket open timed out')); }, 8000);
            const sock = new Sock(ws);
            ws.once('open', () => { clearTimeout(timer); sockets.push(sock); resolve(sock); });
            ws.once('error', err => { clearTimeout(timer); reject(err); });
        });
    }
    waitFor(type: string, extra?: (m: Frame) => boolean, timeoutMs = 4000): Promise<Frame> {
        const match = (m: Frame) => m.type === type && (!extra || extra(m));
        const idx = this.pending.findIndex(match);
        if (idx >= 0) return Promise.resolve(this.pending.splice(idx, 1)[0]);
        return new Promise((resolve, reject) => {
            const entry = { match, resolve: (m: Frame) => { clearTimeout(timer); resolve(m); } };
            const timer = setTimeout(() => {
                this.waiters = this.waiters.filter(w => w !== entry);
                reject(new Error(`no "${type}" within ${timeoutMs}ms (saw: ${this.pending.map(m => m.type).join(', ') || 'nothing'})`));
            }, timeoutMs);
            this.waiters.push(entry);
        });
    }
    send(obj: unknown): void { this.ws.send(JSON.stringify(obj)); }
    close(): void { try { this.ws.close(); } catch { /* already closed */ } }
}
const sockets: Sock[] = [];

/** The status of an upgrade and the code in X-AIMEAT-Error, read with an HTTP client: a refusal is a plain HTTP answer. */
function upgradeAnswer(query: string): Promise<{ status: number; code: string }> {
    return new Promise((resolve, reject) => {
        const req = httpRequest(`${BASE}/v1/realtime/ws?${query}`, {
            headers: {
                Connection: 'Upgrade', Upgrade: 'websocket',
                'Sec-WebSocket-Key': randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13',
            },
        });
        const timer = setTimeout(() => { req.destroy(); reject(new Error('upgrade timed out')); }, 8000);
        req.on('response', res => { clearTimeout(timer); res.resume(); resolve({ status: res.statusCode ?? 0, code: String(res.headers['x-aimeat-error'] ?? '') }); });
        req.on('upgrade', (res, socket) => { clearTimeout(timer); socket.destroy(); resolve({ status: res.statusCode ?? 101, code: '' }); });
        req.on('error', err => { clearTimeout(timer); reject(err); });
        req.end();
    });
}

console.log('\n=== Encrypted chat for a signed-in account ===\n');

// The first owner on the node is its operator; the second is an ordinary account.
const operator = await registerOwner(BASE, `ecop${STAMP}`);
const alice = await registerOwner(BASE, `ecal${STAMP}`);
const room = `ec-${STAMP}`;

const setConfig = (path: string, value: unknown) => json('/v1/admin/config', {
    method: 'PUT', headers: bearer(operator.token), body: JSON.stringify({ changes: [{ path, value }] }),
});
const ticketFor = async (token: string, socket = 'realtime'): Promise<string> => {
    const r = await json('/v1/ws/ticket', { method: 'POST', headers: bearer(token), body: JSON.stringify({ socket }) });
    assert(r.status === 200 && typeof r.body.data?.ticket === 'string', `ticket: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.ticket as string;
};
/** The mode GET /v1/echat writes into the page. */
const pageMode = async (): Promise<string> => {
    const res = await fetch(`${BASE}/v1/echat`);
    const mode = /<meta name="aimeat-echat-mode" content="([a-z-]+)">/.exec(await res.text())?.[1] ?? '';
    assert(res.status === 200 && mode !== '', `the page names its mode: ${res.status} "${mode}"`);
    return mode;
};

await test('Anonymous chat ships off: no credential is 401 SIGN_IN_REQUIRED, and the page says a sign-in is required', async () => {
    const r = await upgradeAnswer(`echat=1&room=${room}`);
    assert(r.status === 401 && r.code === 'SIGN_IN_REQUIRED', `expected 401 SIGN_IN_REQUIRED, got ${r.status} ${r.code}`);
    assert(await pageMode() === 'signed-in', 'the page mode');
});

await test('Two accounts join one room by its name with their tickets, and a line passes between them', async () => {
    const op = await Sock.open(`echat=1&room=${room}&ticket=${encodeURIComponent(await ticketFor(operator.token))}`);
    const joined = await op.waitFor('joined');
    const meta = await op.waitFor('room-meta');
    assert(meta.room === room, `the room keeps its name: ${String(meta.room)}`);
    const al = await Sock.open(`echat=1&room=${room}&ticket=${encodeURIComponent(await ticketFor(alice.token))}`);
    const alJoined = await al.waitFor('joined');
    assert(alJoined.roomId === joined.roomId, `the same name is the same room: ${String(alJoined.roomId)} / ${String(joined.roomId)}`);
    al.send({ type: 'chat', payload: 'ciphertext-from-alice' });
    const got = await op.waitFor('chat');
    assert(got.payload === 'ciphertext-from-alice', `the line on the other socket: ${JSON.stringify(got)}`);
    const detail = await json(`/v1/realtime/rooms/${String(joined.roomId)}`);
    assert(detail.body.data.app_type === 'echat', `app_type: ${detail.body.data.app_type}`);
    assert(detail.body.data.created_by === 'echat-anonymous', `an echat room names no account: ${detail.body.data.created_by}`);
    op.close();
    al.close();
});

await test('A ticket never minted, and one for another socket, are refused 401 and not taken for a visitor', async () => {
    const forged = await upgradeAnswer(`echat=1&room=${room}&ticket=${'a'.repeat(43)}`);
    assert(forged.status === 401 && forged.code !== 'SIGN_IN_REQUIRED', `a forged ticket: ${forged.status} ${forged.code}`);
    const tunnel = await ticketFor(alice.token, 'personal-tunnel');
    const wrong = await upgradeAnswer(`echat=1&room=${room}&ticket=${encodeURIComponent(tunnel)}`);
    assert(wrong.status === 401 && wrong.code === 'TICKET_WRONG_SOCKET', `a personal-tunnel ticket: ${wrong.status} ${wrong.code}`);
});

await test('Only the operator opens anonymous chat: an ordinary account is refused 403', async () => {
    const r = await json('/v1/admin/config', {
        method: 'PUT', headers: bearer(alice.token), body: JSON.stringify({ changes: [{ path: 'echat.anonymous', value: true }] }),
    });
    expectRefusal(r, 403);
    assert(await pageMode() === 'signed-in', 'the page mode stays');
});

await test('With anonymous chat on, the page says so and a socket without a credential joins; off again, it is refused', async () => {
    assert((await setConfig('echat.anonymous', true)).status === 200, 'the operator turns it on');
    try {
        assert(await pageMode() === 'anonymous', 'the page mode');
        const anon = await Sock.open(`echat=1&room=${room}`);
        await anon.waitFor('joined');
        anon.close();
    } finally {
        assert((await setConfig('echat.anonymous', false)).status === 200, 'the operator turns it off');
    }
    assert(await pageMode() === 'signed-in', 'the page mode after');
    const r = await upgradeAnswer(`echat=1&room=${room}`);
    assert(r.status === 401 && r.code === 'SIGN_IN_REQUIRED', `after: ${r.status} ${r.code}`);
});

for (const s of sockets) s.close();
finish();
