/**
 * @file test/e2e-realtime-room-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may do what to a realtime room, and what an open event stream goes on hearing
 *   (security review portion 32). The node runs with anonymous mode off, as production does.
 *   - the fields of a new room have a type and a length, and a refused one makes no room; the room
 *     list answers whatever was tried (F-8d91edb635, F-b82fcabb52);
 *   - closing a room asks social:write, as opening it does (F-05b08e446a), and a person in person
 *     closes a room their own agent opened (decision of the review, question 3);
 *   - the peers of a room and their presence go to those its socket lets in (F-712aa16731);
 *   - a room closes with the account that opened it, deactivated or erased (F-00685cecac);
 *   - an upgrade whose address cannot be read is answered 400, and the node stands;
 *   - a stream that follows an app hears its draft while the right to build it is held, its versions
 *     while the app may be opened, and an agent's stream the rows it may read (F-45dc2d827c).
 *   What a flooding, a stalled or a long-named peer meets is in test/unit/realtime-room-rules.test.ts.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-realtime-room-rules
 * @version-history
 *   2026-12-25 -- An agent of the account closes a room its person opened, and another account's agent does not (item E4).
 *   2026-12-22 -- Initial (security review portion 32).
 */
import { WebSocket } from 'ws';
import { connect } from 'node:net';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36);
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** A stream asks its rights again before a frame once its last answer is older than five seconds. */
const RECHECK_MS = 6000;

async function until(pred: () => boolean, what: string, ms = 6000): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (pred()) return; await sleep(50); }
    throw new Error(`no ${what} within ${ms} ms`);
}

console.log('\n=== The rules of a realtime room and of an open stream ===\n');

// The first owner on the node is its operator.
const operator = await registerOwner(BASE, `rrop${STAMP}`);
const alice = await registerOwner(BASE, `rral${STAMP}`);
const bob = await registerOwner(BASE, `rrbo${STAMP}`);
const helper = await makeAgent(BASE, alice, ['social:read', 'social:write', 'memory:read'], `rrag${STAMP}`);

const createRoom = (token: string, body: Record<string, unknown> = {}) => json('/v1/realtime/rooms', {
    method: 'POST', headers: bearer(token), body: JSON.stringify({ app_type: 'rules', name: `room-${STAMP}`, ...body }),
});
const closeRoom = (token: string, id: string) => json(`/v1/realtime/rooms/${id}`, { method: 'DELETE', headers: bearer(token) });
const room = (id: string, token?: string) => json(`/v1/realtime/rooms/${id}`, token ? { headers: bearer(token) } : {});
const rooms = async (): Promise<Array<{ id: string; name: string; tags: string[] }>> => {
    const r = await json('/v1/realtime/rooms?app_type=rules');
    assert(r.status === 200, `the room list: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.rooms;
};
const scopes = (agent: McpAgent, words: string[]) => json(`/v1/agents/${agent.name}/scopes`, {
    method: 'PATCH', headers: bearer(alice.token), body: JSON.stringify({ scopes: words }),
});

async function made(token: string, body: Record<string, unknown> = {}): Promise<string> {
    const r = await createRoom(token, body);
    assert(r.status === 201, `create: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.id as string;
}

interface Peer { frames: Array<{ type: string; [k: string]: unknown }>; closed: () => boolean; send(o: unknown): void; close(): void }
async function join(id: string, token: string, nick: string): Promise<Peer> {
    const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/v1/realtime/ws?room=${id}&nick=${nick}`, { headers: bearer(token) });
    const frames: Peer['frames'] = [];
    let closed = false;
    ws.on('message', d => frames.push(JSON.parse(String(d))));
    ws.on('close', () => { closed = true; });
    ws.on('error', () => { closed = true; });
    await until(() => frames.some(f => f.type === 'joined'), `join of ${nick}`);
    return { frames, closed: () => closed, send: o => ws.send(JSON.stringify(o)), close: () => ws.close() };
}

// ── Making a room ───────────────────────────────────────────────────────────

await test('A room with every field is made, listed and found by its tag', async () => {
    const id = await made(alice.token, { max_peers: 8, tags: ['lobby', 'chess'], is_public: true });
    const read = await room(id, alice.token);
    assert(read.body.data.max_peers === 8 && read.body.data.tags.join() === 'lobby,chess', `read back: ${JSON.stringify(read.body.data)}`);
    const tagged = await json('/v1/realtime/rooms?tag=chess');
    assert(tagged.status === 200 && tagged.body.data.rooms.length === 1 && tagged.body.data.rooms[0].id === id, `by tag: ${tagged.status} ${JSON.stringify(tagged.body?.data)}`);
    // What works today goes on working: a number written as text, a null for "not given", more places than the node gives.
    const text = await made(alice.token, { max_peers: '3', tags: null, is_public: null });
    assert((await room(text, alice.token)).body.data.max_peers === 3, 'max_peers "3" was not read as 3');
    const many = await made(alice.token, { max_peers: 9999 });
    assert((await room(many, alice.token)).body.data.max_peers === 20, 'max_peers 9999 was not lowered to the node\'s own limit');
    for (const r of [id, text, many]) assert((await closeRoom(alice.token, r)).status === 200, 'the creator closes it');
});

await test('FAILURE: a field of the wrong type or length is refused 400, no room is made, and the list answers', async () => {
    const wrong: Array<Record<string, unknown>> = [
        { max_peers: 'many' }, { max_peers: 0 }, { max_peers: -1 }, { max_peers: 2.5 }, { max_peers: {} },
        { tags: { chess: true } }, { tags: 'chess' }, { tags: [1] }, { tags: Array.from({ length: 33 }, (_, i) => `t${i}`) }, { tags: ['t'.repeat(101)] },
        { is_public: 'no' }, { name: 'n'.repeat(201) }, { app_type: 'a'.repeat(201) }, { name: { a: 1 } },
    ];
    for (const body of wrong) {
        const r = await createRoom(alice.token, body);
        assert(r.status === 400 && r.body?.error?.code === 'INVALID_INPUT', `${JSON.stringify(body).slice(0, 60)}: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    }
    assert((await rooms()).length === 0, `rooms after the refusals: ${JSON.stringify(await rooms())}`);
    const tagged = await json('/v1/realtime/rooms?tag=chess');
    assert(tagged.status === 200 && tagged.body.data.rooms.length === 0, `the list by tag: ${tagged.status}`);
});

// ── Closing a room ──────────────────────────────────────────────────────────

await test('FAILURE: an agent whose owner took social:write away cannot close the room it opened; given back, it can', async () => {
    const id = await made(helper.token);
    assert((await scopes(helper, ['social:read', 'memory:read'])).status === 200, 'narrow the agent');
    const refused = await closeRoom(helper.token, id);
    assert(refused.status === 403 && refused.body?.error?.code === 'SCOPE_DENIED', `close without the word: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    assert((await room(id, alice.token)).status === 200, 'the room is gone after the refusal');
    assert((await scopes(helper, ['social:read', 'social:write', 'memory:read'])).status === 200, 'give it back');
    assert((await closeRoom(helper.token, id)).status === 200, 'close with the word');
    assert((await room(id, alice.token)).status === 404, 'the room still stands');
});

await test('A person closes a room their own agent opened; another account cannot', async () => {
    const player = await makeAgent(BASE, alice, ['social:read', 'social:write'], `rrpl${STAMP}`);
    const id = await made(player.token);
    const stranger = await closeRoom(bob.token, id);
    assert(stranger.status === 403 && stranger.body?.error?.code === 'FORBIDDEN', `another account: ${stranger.status} ${JSON.stringify(stranger.body?.error)}`);
    assert((await room(id, alice.token)).status === 200, 'the room is gone after the refusal');
    const own = await closeRoom(alice.token, id);
    assert(own.status === 200, `the person: ${own.status} ${JSON.stringify(own.body?.error)}`);
    assert((await room(id, alice.token)).status === 404, 'the room still stands');
});

// Assertion changed on the developer's decision of 2026-12-25 (item E4): the agent was refused 403 FORBIDDEN.
await test('An agent closes the room its person opened, and the room another agent of that person opened', async () => {
    const sibling = await makeAgent(BASE, alice, ['social:read', 'social:write'], `rrsi${STAMP}`);
    for (const maker of [alice.token, sibling.token]) {
        const id = await made(maker);
        const r = await closeRoom(helper.token, id);
        assert(r.status === 200, `the agent: ${r.status} ${JSON.stringify(r.body?.error)}`);
        assert((await room(id, alice.token)).status === 404, 'the room still stands');
    }
});

await test('FAILURE: an agent without social:write, and another person\'s agent, do not close the room', async () => {
    const id = await made(alice.token);
    const reader = await makeAgent(BASE, alice, ['social:read'], `rrre${STAMP}`);
    const narrow = await closeRoom(reader.token, id);
    assert(narrow.status === 403 && narrow.body?.error?.code === 'SCOPE_DENIED', `without the word: ${narrow.status} ${JSON.stringify(narrow.body?.error)}`);
    const other = await makeAgent(BASE, bob, ['social:read', 'social:write'], `rrbo${STAMP}`);
    const foreign = await closeRoom(other.token, id);
    assert(foreign.status === 403 && foreign.body?.error?.code === 'FORBIDDEN', `bob's agent: ${foreign.status} ${JSON.stringify(foreign.body?.error)}`);
    assert((await room(id, alice.token)).status === 200, 'the room is gone after the refusals');
});

// ── Who sees the peers ──────────────────────────────────────────────────────

await test('The peers and their presence go to a signed-in caller; a visitor reads the room and the number of its peers', async () => {
    const id = await made(alice.token);
    const peer = await join(id, alice.token, 'Alice');
    peer.send({ type: 'presence', state: { cursor: 7 } });
    await sleep(300);
    const signedIn = (await room(id, bob.token)).body.data;
    assert(signedIn.peers.length === 1 && signedIn.peers[0].nick === 'Alice' && signedIn.peers[0].state.cursor === 7 && !('peers_need_sign_in' in signedIn), `signed in: ${JSON.stringify(signedIn)}`);
    const visitor = await room(id);
    assert(visitor.status === 200 && visitor.body.data.peer_count === 1, `a visitor: ${visitor.status} ${JSON.stringify(visitor.body?.data)}`);
    assert(visitor.body.data.peers.length === 0 && visitor.body.data.peers_need_sign_in === true, `a visitor read the peers: ${JSON.stringify(visitor.body.data.peers)}`);
    peer.close();
});

await test('A room opened to visitors shows its peers to a visitor', async () => {
    const on = await json('/v1/admin/config', { method: 'PUT', headers: bearer(operator.token), body: JSON.stringify({ changes: [{ path: 'realtime.visitor_rooms', value: true }] }) });
    assert(on.status === 200, `setting: ${on.status}`);
    const id = await made(alice.token, { open_to_visitors: true });
    const peer = await join(id, alice.token, 'Host');
    const visitor = (await room(id)).body.data;
    assert(visitor.peers.length === 1 && visitor.peers[0].nick === 'Host', `a visitor: ${JSON.stringify(visitor)}`);
    peer.close();
});

// ── The account behind a room ───────────────────────────────────────────────

const roomsOf = async (who: RegisteredOwner): Promise<string[]> => {
    const r = await json('/v1/admin/realtime', { headers: bearer(operator.token) });
    assert(r.status === 200, `admin realtime: ${r.status}`);
    return (r.body.data.rooms as Array<{ id: string; created_by: string }>).filter(x => x.created_by === who.ghii).map(x => x.id);
};

await test('A deactivated account\'s room closes, and its peers hear it', async () => {
    const carol = await registerOwner(BASE, `rrca${STAMP}`);
    const id = await made(carol.token);
    const guest = await join(id, bob.token, 'Bob');
    assert((await roomsOf(carol)).join() === id, 'the room is there');
    const off = await json(`/v1/admin/owners/${carol.name}/disable`, { method: 'POST', headers: bearer(operator.token), body: '{}' });
    assert(off.status === 200, `disable: ${off.status} ${JSON.stringify(off.body?.error)}`);
    await until(() => guest.closed(), 'end of the guest\'s socket');
    assert(guest.frames.some(f => f.type === 'error' && f.code === 'ROOM_CLOSED'), `the guest heard: ${JSON.stringify(guest.frames.map(f => f.type))}`);
    assert((await roomsOf(carol)).length === 0, 'the room still stands');
});

await test('An erased account\'s room closes, and another account\'s stays', async () => {
    const dave = await registerOwner(BASE, `rrda${STAMP}`);
    const id = await made(dave.token);
    const kept = await made(bob.token);
    const gone = await join(id, bob.token, 'Bob');
    const del = await json(`/v1/owners/${dave.name}`, { method: 'DELETE', headers: bearer(dave.token) });
    assert(del.status === 200, `erase: ${del.status} ${JSON.stringify(del.body?.error)}`);
    await until(() => gone.closed(), 'end of the socket in the erased account\'s room');
    assert((await room(id, bob.token)).status === 404, 'the erased account\'s room still stands');
    assert((await room(kept, bob.token)).status === 200, 'another account\'s room was closed');
    assert((await closeRoom(bob.token, kept)).status === 200, 'its creator closes it');
});

// ── The upgrade itself ──────────────────────────────────────────────────────

function rawUpgrade(path: string, host: string): Promise<string> {
    const at = new URL(BASE);
    return new Promise((resolve) => {
        const socket = connect(Number(at.port), at.hostname);
        let text = '';
        socket.on('data', d => { text += String(d); });
        socket.on('error', () => resolve(text));
        socket.on('close', () => resolve(text));
        socket.setTimeout(8000, () => { socket.destroy(); });
        socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    });
}

await test('An upgrade is answered whatever its Host says, 400 when its path is no address, and the node stands', async () => {
    const badHost = await rawUpgrade('/v1/realtime/ws?room=none', '[::');
    assert(badHost.startsWith('HTTP/1.1 401'), `a Host that is no host: ${badHost.slice(0, 80) || 'no answer'}`);
    const badPath = await rawUpgrade('//[', 'localhost');
    assert(badPath.startsWith('HTTP/1.1 400'), `a path that is no address: ${badPath.slice(0, 80) || 'no answer'}`);
    const id = await made(bob.token, { is_public: true });
    assert((await rooms()).some(r => r.id === id), 'the node makes a room after them, and lists it');
    assert((await closeRoom(bob.token, id)).status === 200, 'its creator closes it');
});

// ── What an open stream goes on hearing ─────────────────────────────────────

interface Stream { text(): string; close(): void }
async function openStream(token: string | null, app?: string): Promise<Stream> {
    const t = await json(token ? '/v1/events/ticket' : '/v1/events/visitor-ticket', { method: 'POST', headers: token ? bearer(token) : {}, body: JSON.stringify(app ? { app } : {}) });
    assert(t.body?.data?.ticket, `ticket: ${t.status} ${JSON.stringify(t.body?.error)}`);
    const ctrl = new AbortController();
    const res = await fetch(`${BASE}/v1/events?ticket=${t.body.data.ticket}`, { signal: ctrl.signal });
    assert(res.status === 200, `stream: ${res.status}`);
    let buf = '';
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    void (async () => {
        try { for (;;) { const r = await reader.read(); if (r.done) break; buf += dec.decode(r.value, { stream: true }); } } catch { /* closed by the test */ }
    })();
    await until(() => buf.includes('event: hello'), 'opening of the stream');
    return { text: () => buf, close: () => ctrl.abort() };
}
const count = (s: Stream, what: string): number => s.text().split(what).length - 1;
const VERSION = '"kind":"version"';
const DRAFT = '"kind":"draft"';

const FILE = `rules${STAMP}.html`;
const APP = `${alice.name}/${FILE}`;
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
let edition = 0;
const page = () => `<!doctype html><html><head><title>Rules</title></head><body><h1>Rules ${++edition}</h1></body></html>`;
const publish = async (): Promise<void> => {
    const r = await json('/v1/apps', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ filename: FILE, mime_type: 'text/html', content: b64(page()), name: 'Rules', description: 'An app a stream follows.', roadmap: `Edition ${edition} of the page.` }) });
    assert(r.status === 201, `publish: ${r.status} ${JSON.stringify(r.body?.error)}`);
};
const saveDraft = async (): Promise<void> => {
    const r = await json(`/v1/apps/${APP}/draft`, { method: 'PUT', headers: bearer(alice.token), body: JSON.stringify({ content: b64(page()) }) });
    assert(r.status === 200, `draft: ${r.status} ${JSON.stringify(r.body?.error)}`);
};
const right = (method: string) => json(`/v1/apps/${APP}/dev-grants/${bob.name}`, { method, headers: bearer(alice.token), ...(method === 'PUT' ? { body: JSON.stringify({ level: 'drafter' }) } : {}) });

await publish();
let builder!: Stream;
let owner!: Stream;
let visitor!: Stream;

await test('A stream that follows an app hears its versions, and a builder\'s hears its draft', async () => {
    assert((await right('PUT')).status === 200, 'give the right');
    builder = await openStream(bob.token, APP);
    owner = await openStream(alice.token, APP);
    visitor = await openStream(null, APP);
    await saveDraft();
    await until(() => count(builder, DRAFT) === 1 && count(owner, DRAFT) === 1, 'draft on the builders\' streams');
    await publish();
    await until(() => [builder, owner, visitor].every(s => count(s, VERSION) === 1), 'version on the three streams');
    assert(count(visitor, DRAFT) === 0, 'a visitor heard the draft');
});

await test('FAILURE: after the right is taken back, the open stream hears no draft, and still hears a version', async () => {
    assert((await right('DELETE')).status === 200, 'take the right back');
    await sleep(RECHECK_MS);
    await saveDraft();
    await until(() => count(owner, DRAFT) === 2, 'second draft on the owner\'s stream');
    await sleep(1500);
    assert(count(builder, DRAFT) === 1, 'the draft was told after the right was taken back');
    await publish();
    await until(() => count(builder, VERSION) === 2 && count(owner, VERSION) === 2 && count(visitor, VERSION) === 2, 'second version');
});

await test('FAILURE: after the operator hides the app, the streams of others hear no version, and the owner\'s does', async () => {
    const hide = await json(`/v1/admin/apps/${alice.name}/${FILE}/moderate`, { method: 'POST', headers: bearer(operator.token), body: JSON.stringify({ hidden: true, reason: 'A test of the streams' }) });
    assert(hide.status === 200, `hide: ${hide.status} ${JSON.stringify(hide.body?.error)}`);
    await sleep(RECHECK_MS);
    const seen = [count(builder, VERSION), count(visitor, VERSION), count(owner, VERSION)];
    await publish();
    await until(() => count(owner, VERSION) > seen[2], 'next version on the owner\'s stream');
    await sleep(1500);
    assert(count(builder, VERSION) === seen[0] && count(visitor, VERSION) === seen[1], `versions told of a hidden app: ${count(builder, VERSION)}, ${count(visitor, VERSION)} (before ${seen.slice(0, 2).join(', ')})`);
});

await test('A deleted app is told to every page that has it open', async () => {
    const back = await json(`/v1/admin/apps/${alice.name}/${FILE}/moderate`, { method: 'POST', headers: bearer(operator.token), body: JSON.stringify({ hidden: false }) });
    assert(back.status === 200, `show again: ${back.status} ${JSON.stringify(back.body?.error)}`);
    assert((await json(`/v1/apps/${APP}/news`)).status === 200, 'a visitor reads the news of the app that is shown again');
    const del = await json(`/v1/apps/${FILE}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(del.status === 200, `delete: ${del.status} ${JSON.stringify(del.body?.error)}`);
    await until(() => [builder, owner, visitor].every(s => s.text().includes('"version":0')), 'version 0 on the three streams');
    for (const s of [builder, owner, visitor]) s.close();
});

await test('An agent\'s stream hears an app\'s rows while the agent holds memory:read, and not after', async () => {
    const file = `rows${FILE}`;
    const pub = await json('/v1/apps', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ filename: file, mime_type: 'text/html', content: b64(page()), name: 'Rows', description: 'An app with rows.' }) });
    assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
    const html = await (await fetch(`${BASE}/v1/apps/${alice.name}/${file}?mode=inline`)).text();
    const ref = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    const appId = ref ? (JSON.parse(ref[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(appId.startsWith('app_'), `no stable id: ${appId}`);
    const map = await json(`/v1/datamap/apps/${alice.name}/${file}`, {
        method: 'PUT', headers: bearer(alice.token),
        body: JSON.stringify({
            spec: 'aimeat.datamap/2', what: 'Notes.', usedFor: 'Working.', form: 'static', arrangement: 'The app space.', machinery: [], leaves: [], held: [], elsewhere: [],
            space: { rows: [{ name: 'notes', audience: 'builders', append: 'builders' }] },
        }),
    });
    assert(map.status === 200, `data map: ${map.status} ${JSON.stringify(map.body?.error)}`);
    const append = async (n: number): Promise<void> => {
        const r = await json(`/v1/apps/${appId}/space/rows/notes`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ rows: [{ body: { text: `note ${n}` } }] }) });
        assert(r.status === 201, `append: ${r.status} ${JSON.stringify(r.body?.error)}`);
    };
    const domain = `appspace:${appId}/notes`;
    const agent = await openStream(helper.token);
    const person = await openStream(alice.token);
    await append(1);
    await until(() => count(agent, domain) === 1 && count(person, domain) === 1, 'row change on both streams');
    assert((await scopes(helper, ['social:read', 'social:write'])).status === 200, 'take memory:read away');
    await sleep(RECHECK_MS);
    await append(2);
    await until(() => count(person, domain) === 2, 'second row change on the person\'s stream');
    await sleep(1500);
    assert(count(agent, domain) === 1, `the agent's stream heard the rows after memory:read was taken away (${count(agent, domain)})`);
    assert(!agent.text().includes('event: revoked'), 'the stream ended; it should stay open for what it still holds');
    agent.close();
    person.close();
});

finish();
