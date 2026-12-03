/**
 * @file test/e2e-realtime-visitor-rooms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A realtime room its creator opened to visitors who are not signed in
 *   (open_to_visitors on POST /v1/realtime/rooms, allowed by the operator's realtime.visitor_rooms).
 *   The node runs with anonymous mode off, as production does, so a connection without a credential
 *   has exactly one way in, and every other answer is the 401 it was before:
 *   - the setting is off by default: an open room is refused 403 VISITOR_ROOMS_DISABLED and none is made;
 *   - with the setting on, any signed-in owner opens a room, a visitor joins it by WebSocket with no
 *     credential, the room's peers see the visitor marked as one, and messages pass both ways;
 *   - a room made without the field, a room id that does not exist and a credential that fails are
 *     refused as before; a failing credential is never taken for a visitor;
 *   - a visitor's document update is relayed and not kept, so nothing a visitor sent is filed under
 *     the creator; the creator's own update is kept, and the visitor may ask for it;
 *   - the room's max_peers holds, the joins of one address are counted
 *     (realtime.visitor_joins_per_minute), turning the setting off stops the next visitor and keeps
 *     the one already in, and a node set to signed-in content access admits no visitor.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-realtime-visitor-rooms
 * @version-history
 *   2026-12-04 -- Initial (wish-reaaliaikahuoneen-luoja-saa-avata-huoneen-kirjautumattomille).
 */
import { WebSocket } from 'ws';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { registerOwner } from './helpers/owner-login.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const WS_BASE = BASE.replace(/^http/, 'ws');
const STAMP = Date.now().toString(36);
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

interface Frame { type: string; [field: string]: unknown }
interface PeerEntry { peerId: string; nick: string; visitor?: boolean }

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
    static open(query: string, headers: Record<string, string> = {}): Promise<Sock> {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(`${WS_BASE}/v1/realtime/ws?${query}`, { headers });
            const timer = setTimeout(() => { ws.terminate(); reject(new Error('socket open timed out')); }, 8000);
            const sock = new Sock(ws);   // listening before the first frame, which follows the open at once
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
    async expectNone(type: string, windowMs = 700): Promise<void> {
        await sleep(windowMs);
        const found = this.pending.find(m => m.type === type);
        if (found) throw new Error(`unexpected "${type}": ${JSON.stringify(found).slice(0, 160)}`);
    }
    send(obj: unknown): void { this.ws.send(JSON.stringify(obj)); }
    get open(): boolean { return this.ws.readyState === 1; }
    close(): void { try { this.ws.close(); } catch { /* already closed */ } }
}
const sockets: Sock[] = [];

/** The status of an upgrade and the code in X-AIMEAT-Error, read with an HTTP client: a refusal is a plain HTTP answer. */
function upgradeAnswer(query: string, headers: Record<string, string> = {}): Promise<{ status: number; code: string }> {
    return new Promise((resolve, reject) => {
        const req = httpRequest(`${BASE}/v1/realtime/ws?${query}`, {
            headers: {
                Connection: 'Upgrade', Upgrade: 'websocket',
                'Sec-WebSocket-Key': randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13',
                ...headers,
            },
        });
        const timer = setTimeout(() => { req.destroy(); reject(new Error('upgrade timed out')); }, 8000);
        req.on('response', res => { clearTimeout(timer); res.resume(); resolve({ status: res.statusCode ?? 0, code: String(res.headers['x-aimeat-error'] ?? '') }); });
        req.on('upgrade', (res, socket) => { clearTimeout(timer); socket.destroy(); resolve({ status: res.statusCode ?? 101, code: '' }); });
        req.on('error', err => { clearTimeout(timer); reject(err); });
        req.end();
    });
}

console.log('\n=== Realtime rooms opened to visitors who are not signed in ===\n');

// The first owner on the node is its operator; the second is an ordinary account.
const operator = await registerOwner(BASE, `rtvop${STAMP}`);
const alice = await registerOwner(BASE, `rtval${STAMP}`);

const setConfig = (path: string, value: unknown, token = operator.token) => json('/v1/admin/config', {
    method: 'PUT', headers: bearer(token), body: JSON.stringify({ changes: [{ path, value }] }),
});
const createRoom = (body: Record<string, unknown>, token = alice.token) => json('/v1/realtime/rooms', {
    method: 'POST', headers: bearer(token), body: JSON.stringify({ app_type: 'show', name: `rtv-${STAMP}`, ...body }),
});
const adminRoom = async (id: string) => {
    const r = await json('/v1/admin/realtime', { headers: bearer(operator.token) });
    assert(r.status === 200, `admin realtime: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return (r.body.data.rooms as Array<Record<string, unknown>>).find(x => x.id === id);
};

let openRoom = '';
let closedRoom = '';
let host: Sock;
let visitor: Sock;
let visitorPeer = '';

await test('The setting ships off', async () => {
    const r = await json('/v1/admin/config', { headers: bearer(operator.token) });
    assert(r.status === 200, `config: ${r.status}`);
    const row = r.body.data?.schema?.['realtime.visitor_rooms'] ?? r.body.schema?.['realtime.visitor_rooms'];
    assert(row && row.value === false, `realtime.visitor_rooms: ${JSON.stringify(row)}`);
    // The public room list says so to a client that has no sign-in, before it asks for an open room.
    const list = await json('/v1/realtime/rooms');
    assert(list.status === 200 && list.body.data.visitor_rooms === false, `the room list: ${list.status} ${JSON.stringify(list.body?.data)}`);
});

await test('FAILURE: with the setting off, a room opened to visitors is refused and no room is made', async () => {
    const r = await createRoom({ open_to_visitors: true });
    expectRefusal(r, 403, 'VISITOR_ROOMS_DISABLED');
    const admin = await json('/v1/admin/realtime', { headers: bearer(operator.token) });
    assert((admin.body.data.rooms as unknown[]).length === 0, `rooms after the refusal: ${JSON.stringify(admin.body.data.rooms)}`);
});

await test('FAILURE: an account that is not the operator cannot turn the setting on', async () => {
    expectRefusal(await setConfig('realtime.visitor_rooms', true, alice.token), 403);
});

await test('The operator turns the setting on, with no restart', async () => {
    const r = await setConfig('realtime.visitor_rooms', true);
    assert(r.status === 200, `config: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const list = await json('/v1/realtime/rooms');
    assert(list.status === 200 && list.body.data.visitor_rooms === true, `the room list after the switch: ${list.status} ${JSON.stringify(list.body?.data)}`);
});

await test('FAILURE: open_to_visitors takes true or false and nothing else', async () => {
    expectRefusal(await createRoom({ open_to_visitors: 'yes' }), 400, 'INVALID_INPUT');
});

await test('An ordinary account opens one room to visitors and makes one without the field', async () => {
    const a = await createRoom({ open_to_visitors: true, is_public: false, max_peers: 3 });
    assert(a.status === 201 && a.body.data.open_to_visitors === true, `open room: ${a.status} ${JSON.stringify(a.body)}`);
    openRoom = a.body.data.id as string;
    const b = await createRoom({ is_public: false });
    assert(b.status === 201 && b.body.data.open_to_visitors === false, `closed room: ${b.status} ${JSON.stringify(b.body)}`);
    closedRoom = b.body.data.id as string;
    // The creator stays in both rooms: a room closes when its last peer leaves.
    host = await Sock.open(`room=${openRoom}&nick=host`, bearer(alice.token));
    await host.waitFor('joined');
    const keeper = await Sock.open(`room=${closedRoom}&nick=host`, bearer(alice.token));
    await keeper.waitFor('joined');
    const read = await json(`/v1/realtime/rooms/${openRoom}`, { headers: bearer(alice.token) });
    assert(read.status === 200 && read.body.data.open_to_visitors === true, `GET room: ${read.status} ${JSON.stringify(read.body?.data)}`);
});

await test('A visitor with no credential joins the open room, and the room sees it marked as a visitor', async () => {
    visitor = await Sock.open(`room=${openRoom}&nick=phone`);
    const joined = await visitor.waitFor('joined');
    visitorPeer = joined.peerId as string;
    const peers = joined.peers as PeerEntry[];
    assert(peers.length === 1 && peers[0].nick === 'host' && peers[0].visitor === undefined, `the visitor's peer list: ${JSON.stringify(peers)}`);
    const seen = await host.waitFor('peer-joined', m => m.peerId === visitorPeer);
    assert(seen.visitor === true && seen.nick === 'phone', `the host's peer-joined: ${JSON.stringify(seen)}`);
    const read = await json(`/v1/realtime/rooms/${openRoom}`, { headers: bearer(alice.token) });
    const entry = (read.body.data.peers as Array<Record<string, unknown>>).find(p => p.peer_id === visitorPeer);
    assert(entry?.visitor === true, `the room's peer list over REST: ${JSON.stringify(read.body.data.peers)}`);
});

await test('Messages pass both ways between the visitor and the host', async () => {
    visitor.send({ type: 'broadcast', payload: { tap: 1 } });
    const got = await host.waitFor('broadcast', m => m.from === visitorPeer);
    assert((got.payload as { tap: number }).tap === 1, `the host's frame: ${JSON.stringify(got)}`);
    host.send({ type: 'signal', to: visitorPeer, payload: { ask: 'vote' } });
    const back = await visitor.waitFor('signal');
    assert((back.payload as { ask: string }).ask === 'vote', `the visitor's frame: ${JSON.stringify(back)}`);
});

await test('FAILURE: no credential is refused on a room made without the field, as before', async () => {
    const r = await upgradeAnswer(`room=${closedRoom}&nick=phone`);
    assert(r.status === 401 && r.code === 'AUTH_REQUIRED', `expected 401 AUTH_REQUIRED, got ${r.status} ${r.code}`);
});

await test('FAILURE: a room id that does not exist answers the same 401, so the answer names no room', async () => {
    const r = await upgradeAnswer('room=00000000-0000-4000-8000-000000000000&nick=phone');
    assert(r.status === 401 && r.code === 'AUTH_REQUIRED', `expected 401 AUTH_REQUIRED, got ${r.status} ${r.code}`);
});

await test('FAILURE: a credential that fails is refused on the open room and is not taken for a visitor', async () => {
    const r = await upgradeAnswer(`room=${openRoom}&nick=phone`, bearer('not-a-token'));
    assert(r.status === 401 && r.code === 'INVALID_TOKEN', `expected 401 INVALID_TOKEN, got ${r.status} ${r.code}`);
});

await test('A visitor\'s document update is relayed and not kept; the creator\'s is kept and the visitor may ask for it', async () => {
    visitor.send({ type: 'yjs-sync', docId: 'from-visitor', update: 'AAEC' });
    const relayed = await host.waitFor('yjs-sync', m => m.docId === 'from-visitor');
    assert(relayed.from === visitorPeer, `relayed: ${JSON.stringify(relayed)}`);
    let room = await adminRoom(openRoom);
    assert((room?.yjs_docs as unknown[]).length === 0, `kept after the visitor's update: ${JSON.stringify(room?.yjs_docs)}`);
    host.send({ type: 'yjs-sync', docId: 'from-host', update: 'AQID' });
    await visitor.waitFor('yjs-sync', m => m.docId === 'from-host');
    room = await adminRoom(openRoom);
    const kept = (room?.yjs_docs as Array<{ doc_id: string }>).map(d => d.doc_id);
    assert(kept.length === 1 && kept[0] === 'from-host', `kept after the creator's update: ${JSON.stringify(kept)}`);
    visitor.send({ type: 'yjs-sync', docId: 'from-host', requestState: true });
    const state = await visitor.waitFor('yjs-sync', m => m.from === '__server__');
    assert(state.update === 'AQID', `the kept state: ${JSON.stringify(state)}`);
});

await test('The room\'s max_peers holds for visitors', async () => {
    const second = await Sock.open(`room=${openRoom}&nick=phone2`);
    await second.waitFor('joined');
    const third = await Sock.open(`room=${openRoom}&nick=phone3`);
    const full = await third.waitFor('error');
    assert(full.code === 'ROOM_FULL', `the fourth peer of a room of three: ${JSON.stringify(full)}`);
    third.close();
    second.close();
    await host.waitFor('peer-left');
});

await test('FAILURE: past the per-address count a visitor is refused 429, and 0 lifts the count', async () => {
    assert((await setConfig('realtime.visitor_joins_per_minute', 1)).status === 200, 'the count is set to 1');
    const r = await upgradeAnswer(`room=${openRoom}&nick=phone`);
    assert(r.status === 429 && r.code === 'RATE_LIMITED', `expected 429 RATE_LIMITED, got ${r.status} ${r.code}`);
    assert((await setConfig('realtime.visitor_joins_per_minute', 0)).status === 200, 'the count is lifted');
    const again = await upgradeAnswer(`room=${openRoom}&nick=phone`);
    assert(again.status === 101, `expected 101 with no limit, got ${again.status} ${again.code}`);
    await host.waitFor('peer-left');
});

await test('FAILURE: a node set to signed-in content access admits no visitor and opens no room to them', async () => {
    assert((await setConfig('visibility.content_access', 'signed-in')).status === 200, 'content access is set to signed-in');
    try {
        const r = await upgradeAnswer(`room=${openRoom}&nick=phone`);
        assert(r.status === 401 && r.code === 'AUTH_REQUIRED', `expected 401 AUTH_REQUIRED, got ${r.status} ${r.code}`);
        expectRefusal(await createRoom({ open_to_visitors: true }), 403, 'VISITOR_ROOMS_DISABLED');
    } finally {
        assert((await setConfig('visibility.content_access', 'open')).status === 200, 'content access is open again');
    }
});

await test('The operator turns the setting off: the next visitor is refused, and the visitor already in stays', async () => {
    assert((await setConfig('realtime.visitor_rooms', false)).status === 200, 'the setting is off');
    const r = await upgradeAnswer(`room=${openRoom}&nick=late`);
    assert(r.status === 401 && r.code === 'AUTH_REQUIRED', `expected 401 AUTH_REQUIRED, got ${r.status} ${r.code}`);
    assert(visitor.open, 'the visitor already in the room was disconnected');
    visitor.send({ type: 'broadcast', payload: { tap: 2 } });
    const got = await host.waitFor('broadcast', m => m.from === visitorPeer);
    assert((got.payload as { tap: number }).tap === 2, `the host's frame after the switch: ${JSON.stringify(got)}`);
    // A signed-in account still joins the room, whatever the setting says.
    const signedIn = await upgradeAnswer(`room=${openRoom}&nick=member`, bearer(operator.token));
    assert(signedIn.status === 101, `a signed-in account: ${signedIn.status} ${signedIn.code}`);
});

for (const s of sockets) s.close();
finish();
