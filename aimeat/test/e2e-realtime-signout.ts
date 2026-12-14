/**
 * @file test/e2e-realtime-signout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A realtime room socket opened with a session closes with 4401 once that session is
 *   signed out, and the same owner's other session stays in the room (coherence C-4 of the C1 review,
 *   auth/socket-credential-watch.ts). Before the fix a signed-out socket stayed open until its client
 *   left. Another owner cannot close the room the remaining session keeps open (403, room stands).
 *   Kept apart from e2e-realtime-rooms.ts, which is past the suite length limit.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-realtime-signout
 * @version-history
 *   2026-12-14 — Initial: moved from e2e-realtime-rooms.ts, where it was written the same day.
 */
import { WebSocket } from 'ws';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, ownerToken } from './helpers/owner-login.js';

const WS_BASE = BASE.replace(/^http/, 'ws').replace(/\/+$/, '');

/** One open room socket: waits for a frame type, reports its close code. */
class Sock {
    private frames: Array<{ type?: string }> = [];
    private constructor(private ws: WebSocket) {
        ws.on('message', (data) => {
            try { this.frames.push(JSON.parse(data.toString('utf-8'))); } catch { /* not a JSON frame: not one this suite waits for */ }
        });
    }

    static open(query: string): Promise<Sock> {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(`${WS_BASE}/v1/realtime/ws?${query}`);
            const timer = setTimeout(() => { ws.terminate(); reject(new Error('socket open timed out')); }, 8000);
            ws.once('open', () => { clearTimeout(timer); resolve(new Sock(ws)); });
            ws.once('error', (err) => { clearTimeout(timer); reject(err); });
        });
    }

    async waitFor(type: string, timeoutMs = 4000): Promise<void> {
        const until = Date.now() + timeoutMs;
        while (!this.frames.some(f => f.type === type)) {
            if (Date.now() > until) throw new Error(`no "${type}" within ${timeoutMs}ms`);
            await new Promise(r => setTimeout(r, 50));
        }
    }

    get isClosed(): boolean { return this.ws.readyState > 1; }

    closeCode(timeoutMs: number): Promise<number> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('socket stayed open')), timeoutMs);
            this.ws.once('close', (code: number) => { clearTimeout(timer); resolve(code); });
        });
    }

    close(): void { this.ws.close(); }
}

let owner = { name: '', token: '' };
let other = { name: '', token: '' };
const auth = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

async function ticket(token: string): Promise<string> {
    const r = await json('/v1/ws/ticket', { method: 'POST', headers: auth(token), body: JSON.stringify({ socket: 'realtime' }) });
    assert(r.status === 200 || r.status === 201, `ticket: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return encodeURIComponent(r.body.data.ticket as string);
}

await test('setup: two owners (the first on a fresh node is its operator)', async () => {
    const name = `rtso${Date.now().toString(36)}`;
    owner = { name, token: (await registerOwner(BASE, name)).token };
    other = { name: `${name}b`, token: (await registerOwner(BASE, `${name}b`)).token };
});

await test('a socket whose session is signed out closes with 4401; the owner\'s other session stays in the room', async () => {
    const created = await json('/v1/realtime/rooms', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ app_type: 'whiteboard', name: 'rt-signout' }) });
    assert(created.status === 200 || created.status === 201, `room: ${created.status} ${JSON.stringify(created.body?.error)}`);
    const roomId = created.body.data.id as string;
    const second = await ownerToken(BASE, owner.name);
    const stays = await Sock.open(`room=${roomId}&ticket=${await ticket(owner.token)}&nick=stays`);
    await stays.waitFor('joined');
    const leaves = await Sock.open(`room=${roomId}&ticket=${await ticket(second)}&nick=leaves`);
    await leaves.waitFor('joined');
    const closing = leaves.closeCode(40_000);
    const out = await json('/v1/auth/revoke', { method: 'POST', headers: auth(second) });
    assert(out.status === 200, `sign out: ${out.status} ${JSON.stringify(out.body?.error)}`);
    // The open socket asks again every 30 s (auth/socket-credential-watch.ts).
    const code = await closing;
    assert(code === 4401, `the signed-out socket's close code: ${code}`);
    assert(!stays.isClosed, 'the socket of the session that still holds stays open');
    const room = await json(`/v1/realtime/rooms/${roomId}`);
    assert(room.status === 200, `the room stands with its remaining peer: ${room.status}`);
    // Another owner's session cannot close the room the signed-in session keeps open.
    const cross = await json(`/v1/realtime/rooms/${roomId}`, { method: 'DELETE', headers: auth(other.token) });
    expectRefusal(cross, 403, 'FORBIDDEN');
    assert(!stays.isClosed, 'the refused close left the remaining socket open');
    const still = await json(`/v1/realtime/rooms/${roomId}`);
    assert(still.status === 200, `the refusal must not have closed the room: ${still.status}`);
    stays.close();
});

finish();
