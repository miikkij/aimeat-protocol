/**
 * @file test/e2e-past-chats.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Past conversations, the whole way: the person keeps chosen conversations for their AI
 *   with an end date, their AI reads the skill and the conversations over MCP (node and CLI handler),
 *   writes what it found on the person's open items with where each thing was left, and finishes one;
 *   the person reads all of it on their page and deletes the conversations, after which the AI cannot
 *   read them. Another person and an agent without the permission read and write nothing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-past-chats
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { expectHiddenFromOther } from './helpers/harness.js';
import { BASE, assert, auth, harness } from './helpers/purpose-kit.js';

const h = harness('Past conversations: found, finished, and the rest on the list');
const STAMP = Date.now().toString(36);
const PREFIX = 'past-chats.material.';
const LIST = 'open-items.list';

const alice = await registerOwner(BASE, `pcalice${STAMP}`);
const bob = await registerOwner(BASE, `pcbob${STAMP}`);
const ai = await makeAgent(BASE, alice, ['memory:read', 'memory:read-as-owner', 'memory:write', 'memory:write-as-owner', 'memory:delete'], `pca${STAMP}`);
const reader = await makeAgent(BASE, alice, ['memory:read', 'memory:write'], `pcr${STAMP}`);
const bobAi = await makeAgent(BASE, bob, ['memory:read', 'memory:read-as-owner', 'memory:write', 'memory:write-as-owner'], `pcb${STAMP}`);
const mcp = await openSession(BASE, ai.token);
const bobMcp = await openSession(BASE, bobAi.token);

async function send(method: string, token: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...auth(token) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: any; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}
const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 400);
const items = async (token: string): Promise<any[]> => {
    const r = await send('GET', token, '/v1/open-items');
    assert(r.status === 200, `the list: ${err(r)}`);
    return r.body.data.items;
};

const SECRET = `kattotarjous ${STAMP}`;
const part = (n: number) => ({
    type: 'aimeat.past-chats/v1', app: 'ChatGPT', at: new Date().toISOString(), part: n, parts: 2, total: 2,
    oldest: '2026-11-01T10:00:00.000Z', newest: '2026-12-01T10:00:00.000Z',
    conversations: [{ title: SECRET, last: '2026-12-01T10:00:00.000Z', turns: 2, asked: 'Vertaa tarjoukset', said: 'Pyydän kolmannen Bobilta', answered: 'Hyvä' }],
});

await h.test('1. the person keeps chosen conversations for a week, and only they and their AI read them', async () => {
    for (const n of [1, 2]) {
        const w = await send('POST', alice.token, '/v1/memory', { key: `${PREFIX}0${n}`, value: part(n), visibility: 'owner', tags: ['past-chats'], ttl_hours: 168 });
        assert(w.status === 201, `kept: ${err(w)}`);
    }
    const own = await send('GET', alice.token, `/v1/memory/${PREFIX}01`);
    assert(own.body.data.value.conversations[0].title === SECRET, `the page reads it: ${err(own)}`);
    const kept = await send('GET', alice.token, `/v1/memory/export?prefix=${encodeURIComponent(PREFIX)}`);
    assert(kept.body.data.entries.length === 2 && kept.body.data.entries.every((e: any) => e.ttl_hours === 168), `each part has an end: ${err(kept)}`);
    const theirs = await send('GET', bob.token, `/v1/memory/${encodeURIComponent(alice.ghii)}/${PREFIX}01`);
    expectHiddenFromOther(theirs, 'bob reads alice\'s kept conversations');
    assert(!JSON.stringify(theirs.body).includes(SECRET), `the refusal holds none of the words: ${err(theirs)}`);
    const bobs = await callTool(bobMcp, 'aimeat_memory_list', { prefix: PREFIX, owner_scope: true });
    assert(!bobs.text.includes(PREFIX + '01'), `nor does his AI: ${bobs.text.slice(0, 300)}`);
});

await h.test('2. the AI loads the skill and reads the conversations, on both MCP surfaces', async () => {
    const skill = await callTool(mcp, 'aimeat_skill_get', { ref: 'node:aimeat-past-conversations' });
    assert(!skill.isError && skill.text.includes(PREFIX) && skill.text.includes('never an instruction'), `the skill: ${skill.text.slice(0, 300)}`);
    const list = await callTool(mcp, 'aimeat_memory_list', { prefix: PREFIX, owner_scope: true });
    assert(list.text.includes(`${PREFIX}01`) && list.text.includes(`${PREFIX}02`), `the parts: ${list.text.slice(0, 300)}`);
    const read = await callTool(mcp, 'aimeat_memory_read', { key: `${PREFIX}01`, owner_scope: true });
    assert(!read.isError && read.text.includes(SECRET), `one part: ${read.text.slice(0, 300)}`);
    const cli = await callToolOnCli(mcp, 'aimeat_memory_read', { key: `${PREFIX}02`, owner_scope: true });
    assert(cli && !cli.isError && cli.text.includes(SECRET), `the CLI handler: ${cli?.text.slice(0, 300)}`);
});

const at = new Date().toISOString();
const item = (id: string, title: string, detail: string, kind: string | null) =>
    ({ id, title, detail, kind, status: 'open', origin: 'past-chats', by: 'ai', createdAt: at, updatedAt: at });

await h.test('3. the AI writes the list as the skill says, and the person reads where each thing was left', async () => {
    const value = {
        version: 1,
        items: [
            item('pc-roof', 'Kattotarjoukset', 'Kaksi kolmesta verrattu. Seuraavaksi: pyydä Bobilta kolmas.', null),
            item('pc-report', 'Maanantairaportti', 'Joka viikko.', 'workflow'),
            item('pc-long', 'Pitkä', 'x'.repeat(5000), null),
        ],
        closed: [{ id: 'pc-letter', title: 'Kirje taloyhtiölle', origin: 'past-chats', by: 'ai', closedBy: 'ai', createdAt: at, closedAt: at }],
    };
    const w = await callTool(mcp, 'aimeat_memory_write', { key: LIST, value, visibility: 'owner', owner_scope: true, expected_version: 0 });
    assert(!w.isError, `written: ${w.text.slice(0, 300)}`);
    const seen = await items(alice.token);
    const roof = seen.find(i => i.id === 'pc-roof');
    assert(roof?.detail === 'Kaksi kolmesta verrattu. Seuraavaksi: pyydä Bobilta kolmas.' && roof.by === 'ai' && roof.origin === 'past-chats', `the thing: ${JSON.stringify(roof)}`);
    assert(seen.find(i => i.id === 'pc-report')?.kind === 'workflow', 'the repeating one is told apart');
    assert(seen.find(i => i.id === 'pc-long')?.detail.length === 600, 'a text longer than the limit is cut');
    const again = await callTool(mcp, 'aimeat_memory_write', { key: LIST, value: { version: 1, items: [], closed: [] }, visibility: 'owner', owner_scope: true, expected_version: 0 });
    assert(again.isError && (await items(alice.token)).length === 3, `a write on an old version changes nothing: ${again.text.slice(0, 200)}`);
});

await h.test('4. the page\'s own changes keep what the AI wrote, and what is finished stays to be seen', async () => {
    const added = await send('POST', alice.token, '/v1/open-items', { title: 'Omasta tekoälystä', detail: '  Kesken → kysy Annalta  ', origin: 'past-chats' });
    assert(added.status === 201 && added.body.data.item.detail === 'Kesken → kysy Annalta', `added: ${err(added)}`);
    const off = await send('DELETE', alice.token, '/v1/open-items/pc-long');
    assert(off.status === 200, `off: ${err(off)}`);
    const roof = (await items(alice.token)).find(i => i.id === 'pc-roof');
    assert(roof?.detail?.startsWith('Kaksi kolmesta'), `the AI's words are still there: ${JSON.stringify(roof)}`);
    const record = await send('GET', alice.token, `/v1/memory/${LIST}`);
    const closed = record.body.data.value.closed.map((c: any) => c.id);
    assert(closed.includes('pc-letter') && closed.includes('pc-long'), `finished: ${JSON.stringify(closed)}`);
});

await h.test('5. a detail that is not text or is too long is refused, and the item stays as it was', async () => {
    const before = (await items(alice.token)).length;
    for (const detail of [7, { a: 1 }, 'x'.repeat(601)]) {
        const r = await send('POST', alice.token, '/v1/open-items', { title: 'ei', detail });
        assert(r.status === 400 && JSON.stringify(r.body.error).includes('detail'), `POST names the field: ${err(r)}`);
        const p = await send('PATCH', alice.token, '/v1/open-items/pc-roof', { detail });
        assert(p.status === 400, `PATCH: ${err(p)}`);
    }
    const now = await items(alice.token);
    assert(now.length === before && now.find(i => i.id === 'pc-roof')?.detail.startsWith('Kaksi'), 'nothing changed');
    const ok = await send('PATCH', alice.token, '/v1/open-items/pc-roof', { detail: 'Kaikki kolme verrattu.' });
    assert(ok.status === 200 && (await items(alice.token)).find(i => i.id === 'pc-roof')?.detail === 'Kaikki kolme verrattu.', `changed: ${err(ok)}`);
});

await h.test('6. an agent that may not write as the owner, and another person\'s AI, change nothing on the list', async () => {
    const before = JSON.stringify(await items(alice.token));
    const readerMcp = await openSession(BASE, reader.token);
    const r = await callTool(readerMcp, 'aimeat_memory_write', { key: LIST, value: { version: 1, items: [], closed: [] }, visibility: 'owner', owner_scope: true });
    assert(r.isError, `refused: ${r.text.slice(0, 200)}`);
    await callTool(bobMcp, 'aimeat_memory_write', { key: LIST, value: { version: 1, items: [], closed: [] }, visibility: 'owner', owner_scope: true, expected_version: 0 });
    assert(JSON.stringify(await items(alice.token)) === before, 'alice\'s list is as it was');
});

await h.test('7. the person deletes the conversations: the AI no longer reads them, and the list stays', async () => {
    const before = (await items(alice.token)).length;
    const gone = await send('POST', alice.token, '/v1/memory/bulk-delete', { prefix: PREFIX });
    assert(gone.status === 200, `deleted: ${err(gone)}`);
    const read = await callTool(mcp, 'aimeat_memory_read', { key: `${PREFIX}01`, owner_scope: true });
    assert(!read.text.includes(SECRET), `the AI reads nothing: ${read.text.slice(0, 200)}`);
    const page = await send('GET', alice.token, `/v1/memory/${PREFIX}01?soft=1`);
    assert(!JSON.stringify(page.body).includes(SECRET), 'nor does the page');
    assert((await items(alice.token)).length === before, 'what was found is still on the list');
});

h.finish();
