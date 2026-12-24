/**
 * @file test/e2e-realtime-participants.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the maker of a realtime room decides about its participants (security review, items
 *   32.3 and 32.4). The node runs with anonymous mode off, as production does.
 *   - show_accounts: a room made with it shows each participant's account beside the chosen name, says
 *     so to everyone who joins and in the room's own answers, and shows a visitor as having no account;
 *     a room made without it answers with exactly the fields it had.
 *   - removing a participant: the socket closes with a reason, the others are told, the account does not
 *     come back while the room lives, and a visitor is refused for a while. The person who made the room
 *     does it, and so do their agent and an app in their name with the permission that makes a room;
 *     another account, a participant and an agent without the permission do not.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-realtime-participants
 * @version-history
 *   2026-12-24 -- Initial (security review, items 32.3 and 32.4).
 */
import { WebSocket } from 'ws';
import { appTokenByGrant } from './helpers/app-grant.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36);
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function until(pred: () => boolean, what: string, ms = 6000): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (pred()) return; await sleep(50); }
    throw new Error(`no ${what} within ${ms} ms`);
}

console.log('\n=== The participants of a realtime room ===\n');

// The first owner on the node is its operator.
const operator = await registerOwner(BASE, `rpop${STAMP}`);
const alice = await registerOwner(BASE, `rpal${STAMP}`);
const bob = await registerOwner(BASE, `rpbo${STAMP}`);
const carol = await registerOwner(BASE, `rpca${STAMP}`);
const nodeId = (await json('/v1/info')).body?.node ?? '';
const accountOf = (o: { name: string }) => `${o.name}@${nodeId}`;

const createRoom = (token: string, body: Record<string, unknown> = {}) => json('/v1/realtime/rooms', {
    method: 'POST', headers: bearer(token), body: JSON.stringify({ app_type: 'participants', name: `room-${STAMP}`, ...body }),
});
const read = async (id: string, token?: string) => (await json(`/v1/realtime/rooms/${id}`, token ? { headers: bearer(token) } : {})).body?.data;
const listed = async (id: string) => ((await json('/v1/realtime/rooms?app_type=participants')).body.data.rooms as any[]).find(r => r.id === id);
const remove = (token: string, id: string, peerId: string) =>
    json(`/v1/realtime/rooms/${id}/peers/${peerId}`, { method: 'DELETE', headers: bearer(token) });

async function made(token: string, body: Record<string, unknown> = {}): Promise<string> {
    const r = await createRoom(token, body);
    assert(r.status === 201, `create: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.id as string;
}

interface Peer {
    id: string; joined: any; frames: any[];
    close: { code: number; reason: string } | null;
    of(type: string): any[]; send(o: unknown): void; leave(): void;
}
const sockets: WebSocket[] = [];
/** Open a socket and wait until it is in the room or closed. Without a token it joins as a visitor. */
async function open(id: string, token: string | null, nick: string, userAgent = 'suite'): Promise<Peer> {
    const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/v1/realtime/ws?room=${id}&nick=${nick}`,
        { headers: { 'User-Agent': userAgent, ...(token ? bearer(token) : {}) } });
    sockets.push(ws);
    const peer: Peer = {
        id: '', joined: null, frames: [], close: null,
        of: type => peer.frames.filter(f => f.type === type), send: o => ws.send(JSON.stringify(o)), leave: () => ws.close(),
    };
    ws.on('message', d => peer.frames.push(JSON.parse(String(d))));
    ws.on('close', (code, reason) => { peer.close = { code, reason: String(reason) }; });
    ws.on('error', () => { peer.close ??= { code: 0, reason: 'error' }; });
    await until(() => peer.of('joined').length > 0 || peer.close !== null, `answer to ${nick}`);
    peer.joined = peer.of('joined')[0] ?? null;
    peer.id = peer.joined?.peerId ?? '';
    return peer;
}
async function join(id: string, token: string | null, nick: string, userAgent?: string): Promise<Peer> {
    const peer = await open(id, token, nick, userAgent);
    assert(peer.joined, `${nick} did not join: ${JSON.stringify(peer.close)} ${JSON.stringify(peer.frames)}`);
    return peer;
}

const visitorRooms = await json('/v1/admin/config', {
    method: 'PUT', headers: bearer(operator.token), body: JSON.stringify({ changes: [{ path: 'realtime.visitor_rooms', value: true }] }),
});

// ── 32.3 The account beside the chosen name ─────────────────────────────────

await test('setup: the node lets a room be opened to visitors, and names itself', async () => {
    assert(visitorRooms.status === 200, `config: ${visitorRooms.status} ${JSON.stringify(visitorRooms.body?.error)}`);
    assert(nodeId !== '', 'the node id');
});

await test('A room made without the option answers with the fields it had, and shows no account', async () => {
    const id = await made(alice.token);
    const a = await join(id, alice.token, 'Ann');
    const b = await join(id, bob.token, 'Ben');
    await until(() => a.of('peer-joined').length === 1, 'Ben at Ann');
    a.send({ type: 'chat', payload: 'hi' });
    await until(() => b.of('chat').length === 1, 'the chat message');
    const answers = [a.joined, b.joined, ...a.frames, ...b.frames, await read(id, bob.token), await listed(id)];
    const text = JSON.stringify(answers);
    for (const field of ['"account"', 'showAccounts', 'show_accounts']) assert(!text.includes(field), `${field} is in ${text}`);
    assert(Object.keys(b.joined).sort().join() === 'peerId,peers,roomId,type', `joined has ${Object.keys(b.joined).join()}`);
    a.leave(); b.leave();
});

await test('A room made to show accounts says so and names the account beside each chosen name', async () => {
    const created = await createRoom(alice.token, { show_accounts: true, open_to_visitors: true });
    assert(created.status === 201 && created.body.data.show_accounts === true, `create: ${created.status} ${JSON.stringify(created.body?.data)}`);
    const id = created.body.data.id as string;
    assert((await listed(id)).show_accounts === true && (await read(id)).show_accounts === true, 'the list and the room say so before anyone joins');

    const a = await join(id, alice.token, 'Host');
    assert(a.joined.showAccounts === true && a.joined.account === accountOf(alice), `alice is told: ${JSON.stringify(a.joined)}`);
    // Bob calls himself Host too; his account tells them apart.
    const b = await join(id, bob.token, 'Host');
    assert(b.joined.peers[0].account === accountOf(alice), `bob sees alice's account: ${JSON.stringify(b.joined.peers)}`);
    await until(() => a.of('peer-joined').length === 1, 'bob at alice');
    assert(a.of('peer-joined')[0].account === accountOf(bob), `alice sees bob's account: ${JSON.stringify(a.of('peer-joined')[0])}`);

    const v = await join(id, null, 'Guest');
    assert(v.joined.showAccounts === true && v.joined.account === null, `the visitor is told, and has none: ${JSON.stringify(v.joined)}`);
    await until(() => a.of('peer-joined').length === 2, 'the visitor at alice');
    const shown = a.of('peer-joined')[1];
    assert(shown.account === null && shown.visitor === true, `the visitor is shown as having no account: ${JSON.stringify(shown)}`);

    b.send({ type: 'set-name', name: 'Boss' });
    b.send({ type: 'chat', payload: 'hello' });
    await until(() => a.of('chat').length === 1, 'the chat message');
    assert(a.of('chat')[0].account === accountOf(bob) && a.of('chat')[0].sender === 'Boss', `the message names the account: ${JSON.stringify(a.of('chat')[0])}`);
    const renamed = a.of('participant').find(f => f.action === 'rename');
    assert(renamed?.account === accountOf(bob), `the new name too: ${JSON.stringify(renamed)}`);

    const peers = (await read(id, carol.token)).peers as any[];
    assert(peers.find(p => p.peer_id === b.id)?.account === accountOf(bob) && peers.find(p => p.peer_id === v.id)?.account === null,
        `the room's own answer: ${JSON.stringify(peers)}`);
    for (const p of [a, b, v]) p.leave();
});

await test("An agent and an app in a person's name are shown with that person's account", async () => {
    const id = await made(alice.token, { show_accounts: true });
    const agent = await makeAgent(BASE, bob, ['social:read', 'social:write'], `rpag${STAMP}`);
    const app = await appTokenByGrant(BASE, { owner: carol.name, ownerToken: carol.token, filename: 'room.html', scope: 'social:read' });
    const one = await join(id, agent.token, 'Bot');
    const two = await join(id, app, 'Player');
    assert(one.joined.account === accountOf(bob), `the agent: ${JSON.stringify(one.joined)}`);
    assert(two.joined.account === accountOf(carol), `the app: ${JSON.stringify(two.joined)}`);
    one.leave(); two.leave();
});

await test('FAILURE: show_accounts that is no true or false is refused, and no room is made', async () => {
    const before = (await json('/v1/realtime/rooms?app_type=participants')).body.data.total;
    expectRefusal(await createRoom(alice.token, { show_accounts: 'yes' }), 400, 'INVALID_INPUT');
    assert((await json('/v1/realtime/rooms?app_type=participants')).body.data.total === before, 'a room was made');
});

// ── 32.4 Removing a participant ─────────────────────────────────────────────

await test('The maker removes a participant: every connection of the account closes, the others are told, and it stays out', async () => {
    const id = await made(alice.token);
    const a = await join(id, alice.token, 'Ann');
    const b = await join(id, bob.token, 'Ben');
    const b2 = await join(id, bob.token, 'Ben-phone');
    const c = await join(id, carol.token, 'Cat');
    const r = await remove(alice.token, id, b.id);
    assert(r.status === 200, `remove: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.removed === true && r.body.data.connections === 2 && r.body.data.reentry === 'blocked', `the answer: ${JSON.stringify(r.body.data)}`);
    await until(() => b.close !== null && b2.close !== null, 'the close of both connections');
    assert(b.close!.code === 4410 && b.close!.reason === 'removed_from_room', `the reason: ${JSON.stringify(b.close)}`);
    assert(b.of('removed').length === 1, `Ben is told: ${JSON.stringify(b.frames.map(f => f.type))}`);
    await until(() => c.of('peer-left').length === 2, 'the news at Cat');
    assert(c.of('peer-left').every(f => f.removed === true), `the others hear why: ${JSON.stringify(c.of('peer-left'))}`);

    const again = await open(id, bob.token, 'Somebody else');
    await until(() => again.close !== null, 'the refusal');
    assert(!again.joined && again.close!.code === 4410, `bob came back: ${JSON.stringify(again.close)}`);
    assert(again.of('error')[0]?.code === 'REMOVED_FROM_ROOM', `he is told: ${JSON.stringify(again.frames)}`);
    // Another account from the same network and program is another participant.
    const now = (await read(id, carol.token)).peers.map((p: any) => p.nick).sort().join();
    assert(now === 'Ann,Cat', `the room has ${now}`);
    const look = await read(id, bob.token);
    assert(look.peers.length === 0 && look.removed_from_room === true && look.peer_count === 2, `bob still reads who is there: ${JSON.stringify(look)}`);
    a.send({ type: 'broadcast', payload: 'on' });
    await until(() => c.of('broadcast').length === 1, 'the room goes on');
    a.leave(); c.leave();
});

await test('A removed account is not let in by its agent, and joins another room of the same maker', async () => {
    const id = await made(alice.token);
    const a = await join(id, alice.token, 'Ann');
    const b = await join(id, bob.token, 'Ben');
    assert((await remove(alice.token, id, b.id)).status === 200, 'remove');
    const agent = await makeAgent(BASE, bob, ['social:read'], `rpb2${STAMP}`);
    const sent = await open(id, agent.token, 'Bot');
    await until(() => sent.close !== null, 'the refusal');
    assert(!sent.joined && sent.close!.code === 4410, `the agent: ${JSON.stringify(sent.close)}`);
    const other = await made(alice.token);
    (await join(other, bob.token, 'Ben')).leave();
    a.leave();
});

await test('The room stays when its last participant is removed, and the removed account stays out', async () => {
    const id = await made(alice.token);
    const b = await join(id, bob.token, 'Ben');
    assert((await remove(alice.token, id, b.id)).status === 200, 'remove');
    await until(() => b.close !== null, 'the close');
    assert((await read(id, alice.token))?.peer_count === 0, 'the room is still there, and empty');
    const again = await open(id, bob.token, 'Ben');
    await until(() => again.close !== null, 'the refusal');
    assert(again.close!.code === 4410, `bob came back: ${JSON.stringify(again.close)}`);
    (await join(id, carol.token, 'Cat')).leave();
});

await test('A visitor is removed, and the same phone is refused for a while; another one joins', async () => {
    const id = await made(alice.token, { open_to_visitors: true });
    const a = await join(id, alice.token, 'Ann');
    const v = await join(id, null, 'Guest', 'phone-1');
    const r = await remove(alice.token, id, v.id);
    assert(r.status === 200 && r.body.data.reentry === 'limited', `remove: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    const wait = Date.parse(r.body.data.reentry_until) - Date.now();
    assert(wait > 14 * 60_000 && wait <= 15 * 60_000, `the time the answer names: ${r.body.data.reentry_until}`);
    const again = await open(id, null, 'New-name', 'phone-1');
    await until(() => again.close !== null, 'the refusal');
    assert(!again.joined && again.close!.code === 4410, `the same phone: ${JSON.stringify(again.close)}`);
    const other = await join(id, null, 'Other', 'phone-2');
    const signedIn = await join(id, bob.token, 'Ben', 'phone-1');
    for (const p of [a, other, signedIn]) p.leave();
});

await test("The maker's agent and an app in the maker's name remove a participant with the permission that makes a room", async () => {
    const helper = await makeAgent(BASE, alice, ['social:read', 'social:write'], `rphe${STAMP}`);
    const app = await appTokenByGrant(BASE, { owner: alice.name, ownerToken: alice.token, filename: 'host.html', scope: 'social:read social:write' });
    // The person's room by the agent and by the app, and the agent's room by the person.
    for (const [maker, remover] of [[alice.token, helper.token], [alice.token, app], [helper.token, alice.token]]) {
        const id = await made(maker);
        const b = await join(id, bob.token, 'Ben');
        const r = await remove(remover, id, b.id);
        assert(r.status === 200, `remove: ${r.status} ${JSON.stringify(r.body?.error)}`);
        await until(() => b.close !== null, 'the close');
        assert(b.close!.code === 4410, `closed: ${JSON.stringify(b.close)}`);
    }
});

await test("Removing one of the maker's own connections closes that one and keeps nobody out", async () => {
    const id = await made(alice.token);
    const a = await join(id, alice.token, 'Ann');
    const a2 = await join(id, alice.token, 'Ann-tablet');
    const r = await remove(alice.token, id, a2.id);
    assert(r.status === 200 && r.body.data.connections === 1 && r.body.data.reentry === 'open', `remove: ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    await until(() => a2.close !== null, 'the close');
    assert(a.close === null, 'the other connection stays');
    (await join(id, alice.token, 'Ann-tablet')).leave();
    a.leave();
});

await test('FAILURE: a participant, another account, an agent without the permission and nobody remove no one', async () => {
    const id = await made(alice.token);
    const b = await join(id, bob.token, 'Ben');
    const c = await join(id, carol.token, 'Cat');
    const byCarol = await remove(carol.token, id, b.id);
    expectRefusal(byCarol, 403, 'FORBIDDEN');
    const reader = await makeAgent(BASE, alice, ['social:read'], `rpre${STAMP}`);
    expectRefusal(await remove(reader.token, id, b.id), 403, 'SCOPE_DENIED');
    const bobsAgent = await makeAgent(BASE, bob, ['social:read', 'social:write'], `rpba${STAMP}`);
    expectRefusal(await remove(bobsAgent.token, id, c.id), 403, 'FORBIDDEN');
    const none = await json(`/v1/realtime/rooms/${id}/peers/${b.id}`, { method: 'DELETE' });
    assert(none.status === 401, `no credential: ${none.status}`);
    expectRefusal(await remove(alice.token, id, 'no-such-peer'), 404, 'NOT_FOUND');
    expectRefusal(await remove(alice.token, 'no-such-room', b.id), 404, 'NOT_FOUND');
    assert((await read(id, alice.token)).peer_count === 2 && b.close === null && c.close === null, 'both are still in');
    b.leave(); c.leave();
});

await test("The operator removes a participant of another person's room", async () => {
    const id = await made(alice.token);
    const b = await join(id, bob.token, 'Ben');
    const r = await remove(operator.token, id, b.id);
    assert(r.status === 200 && r.body.data.reentry === 'blocked', `remove: ${r.status} ${JSON.stringify(r.body?.error)}`);
    await until(() => b.close !== null, 'the close');
    const events = await json('/v1/account/events?limit=200', { headers: bearer(alice.token) });
    assert(events.status === 200, `alice's events: ${events.status}`);
    assert((events.body.data.events as any[]).some(e => e.kind === 'operator_acted' && e.data?.area === 'realtime-room' && e.data?.action === 'remove-participant'),
        'the person whose room it is reads that the operator did it');
});

for (const ws of sockets) ws.terminate();
finish();
