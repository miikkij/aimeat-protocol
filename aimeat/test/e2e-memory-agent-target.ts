/**
 * @file test/e2e-memory-agent-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An owner and their agent each keep a record under the same key, and the owner changes the
 *   agent's: PUT, DELETE and restore of /v1/memory/:key take `?agent=` and act on that agent's record
 *   alone (security review portion 30). Without it the owner's record answered for the agent's, so an
 *   edit made in an agent's view of the Memory page changed or deleted the owner's record.
 *
 *   Designed use: save, visibility, tags, delete, restore and the bulk acts of an agent's view change the
 *   agent's record, read back as the agent and as the owner; without `agent` every call does what it did.
 *   Failure modes: another owner, a visitor from another node with the owner's name, an app without the
 *   scope, an app with it, and a sibling agent are refused with 403, and both records read as before;
 *   a key the agent does not hold is 404 and touches no other record.
 * @structure setup · the acts · without `agent` · what is not there · the refusals
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-memory-agent-target
 * @version-history
 *   2026-12-29 — 3b: the Deleted page's list (`owner_scope=true`), what each row holds, and a restore from it.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30).
 */
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import * as ed from '@noble/ed25519';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { homeSignIn } from './helpers/home-sign-in.js';
import { sameJson } from './helpers/same-json.js';
import { NODE_ID, BASE, appGrantToken, assert, auth, harness, json } from './helpers/purpose-kit.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const h = harness('An owner acts on one named agent\'s memory record');
const stamp = Date.now().toString(36);

type Answer = { status: number; body: any };
const call = (method: string, path: string, token: string, body?: unknown): Promise<Answer> =>
    json(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const err = (r: Answer) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 260);
const at = (key: string, agent?: string) => `/v1/memory/${encodeURIComponent(key)}${agent === undefined ? '' : `?agent=${encodeURIComponent(agent)}`}`;
const restoreAt = (key: string, agent?: string) => at(key, agent).replace(/(\?|$)/, '/restore$1');
const deletedAt = (key: string, agent?: string) => at(key, agent).replace('/v1/memory/', '/v1/memory/deleted/');

const operator = await registerOwner(BASE, `matop${stamp}`);
const alice = await registerOwner(BASE, `matalice${stamp}`);
const bob = await registerOwner(BASE, `matbob${stamp}`);
const WORDS = ['memory:read', 'memory:write', 'memory:delete'];
const bot = await makeAgent(BASE, alice, WORDS, `matbot${stamp.slice(-5)}`);
const sibling = await makeAgent(BASE, alice, WORDS, `matsib${stamp.slice(-5)}`);

interface Copy { value: unknown; version: number; visibility: string; tags: string[] }
/** The record as its holder reads it; null when it holds none. The owner's read finds its own copy first. */
async function copyOf(token: string, key: string): Promise<Copy | null> {
    const r = await call('GET', `${at(key)}?soft=1`, token);
    assert(r.status === 200, `read ${key} ${err(r)}`);
    const d = r.body.data;
    return d.exists ? { value: d.value, version: d.version, visibility: d.visibility, tags: d.tags ?? [] } : null;
}
const both = async (key: string) => ({ owner: await copyOf(alice.token, key), agent: await copyOf(bot.token, key) });
const same = (a: unknown, b: unknown, msg: string) => assert(sameJson(a, b), `${msg}: ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);

/** The same key at the owner and at the agent, with equal versions, so a version check cannot tell them apart. */
async function twoCopies(name: string): Promise<{ key: string; owner: Copy; agent: Copy }> {
    const key = `mat.${name}.${stamp}`;
    for (const [token, value] of [[alice.token, 'the owner wrote this'], [bot.token, 'the agent wrote this']] as const) {
        const w = await call('POST', '/v1/memory', token, { key, value, visibility: 'owner', tags: ['first'] });
        assert(w.status === 201, `write ${err(w)}`);
    }
    const { owner, agent } = await both(key);
    assert(owner?.version === agent?.version && owner?.value !== agent?.value, `the fixture: ${JSON.stringify({ owner, agent })}`);
    return { key, owner: owner!, agent: agent! };
}

// ── The acts of an agent's view ──────────────────────────────────────────────────────────────────
await h.test('1. a save changes the agent\'s record and leaves the owner\'s', async () => {
    const { key, owner, agent } = await twoCopies('save');
    const r = await call('PUT', at(key, bot.gaii), alice.token, { value: 'the owner edited the agent\'s', version: agent.version });
    assert(r.status === 200, `save ${err(r)}`);
    const now = await both(key);
    same(now.owner, owner, 'the owner\'s record');
    same(now.agent, { ...agent, value: 'the owner edited the agent\'s', version: agent.version + 1 }, 'the agent\'s record');
});

await h.test('2. a visibility change and a tag change do the same', async () => {
    const { key, owner, agent } = await twoCopies('meta');
    const vis = await call('PUT', at(key, bot.gaii), alice.token, { visibility: 'private', version: agent.version });
    assert(vis.status === 200, `visibility ${err(vis)}`);
    const tags = await call('PUT', at(key, bot.gaii), alice.token, { tags: ['second'], version: agent.version + 1 });
    assert(tags.status === 200, `tags ${err(tags)}`);
    const now = await both(key);
    same(now.owner, owner, 'the owner\'s record');
    same(now.agent, { ...agent, visibility: 'private', tags: ['second'], version: agent.version + 2 }, 'the agent\'s record');
});

await h.test('3. a delete takes the agent\'s record into the agent\'s bin, and a restore puts it back there', async () => {
    const { key, owner, agent } = await twoCopies('bin');
    const del = await call('DELETE', at(key, bot.gaii), alice.token);
    assert(del.status === 200, `delete ${err(del)}`);
    const gone = await both(key);
    same(gone.owner, owner, 'the owner\'s record after the delete');
    same(gone.agent, null, 'the agent\'s record after the delete');
    // The answer's way back is the one that works, and the bin that holds it can be listed.
    const back = (del.body.next_actions ?? del.body.actions ?? []).map((a: { url: string }) => a.url).filter((u: string) => u.includes('/restore'));
    if (back.length) same(back, [restoreAt(key, bot.gaii)], 'the way back the delete names');
    const bin = await call('GET', `/v1/memory/deleted?agent=${encodeURIComponent(bot.gaii)}`, alice.token);
    const entry = (bin.body.data?.items ?? []).find((i: { key: string }) => i.key === key);
    assert(entry && entry.deleted_by === `${alice.name}@${NODE_ID}`, `the bin names who deleted it: ${JSON.stringify(entry)}`);
    // The owner's own delete of the same key, so a restore without the agent would take the owner's.
    const own = await call('DELETE', at(key), alice.token);
    assert(own.status === 200, `the owner's own delete ${err(own)}`);
    const res = await call('POST', restoreAt(key, bot.gaii), alice.token, {});
    assert(res.status === 200, `restore ${err(res)}`);
    same(await copyOf(bot.token, key), agent, 'the agent\'s record after the restore');
    const ownBin = await call('GET', '/v1/memory/deleted', alice.token);
    assert((ownBin.body.data?.items ?? []).some((i: { key: string }) => i.key === key), 'the owner\'s record stays in the bin');
});

interface Binned { key: string; owner_gaii: string; deleted_by: string; restorable_until: string }
const deletedPage = async (query: string, token = alice.token): Promise<{ status: number; items: Binned[]; total: number; grace: number; r: Answer }> => {
    const r = await call('GET', `/v1/memory/deleted?owner_scope=true${query}`, token);
    return { status: r.status, items: r.body.data?.items ?? [], total: r.body.data?.total, grace: r.body.data?.grace_days, r };
};

await h.test('3b. the Deleted page lists the owner\'s and the agents\' deleted records, and each comes back to its holder', async () => {
    const { key, owner, agent } = await twoCopies('page');
    const other = await twoCopies('page-other');
    const ghii = `${alice.name}@${NODE_ID}`;
    assert((await call('DELETE', at(key), alice.token)).status === 200, 'the owner deletes their own');
    assert((await call('DELETE', at(key), bot.token)).status === 200, 'the agent deletes its own');
    assert((await call('DELETE', at(other.key), alice.token)).status === 200, 'the owner deletes another');
    const all = await deletedPage(`&q=${encodeURIComponent(`MAT.PAGE.${stamp}`)}`);
    same(all.items.map(i => [i.key, i.owner_gaii, i.deleted_by]).sort(), [[key, ghii, ghii], [key, bot.gaii, bot.gaii]].sort(), 'both copies, each with its holder');
    assert(all.total === 2 && all.grace > 0 && all.items.every(i => Date.parse(i.restorable_until) > Date.now()), `the window ${err(all.r)}`);
    const first = await deletedPage(`&q=mat.page&limit=1`), second = await deletedPage(`&q=mat.page&limit=2&offset=1`);
    same([first.items.length, first.total, second.items.length], [1, 3, 2], 'a page at a time');
    same(first.items[0].key, other.key, 'the newest delete first');
    same((await deletedPage(`&q=${stamp}&exclude_prefix=mat.page.,notif.`)).items.some(i => i.key === key), false, 'a left-out prefix');

    // What each row holds, read as the page does it, before anything is restored.
    const app = await appGrantToken(alice, `mat-page-${stamp}.html`, WORDS.join(' '), '<!doctype html><title>x</title>');
    for (const [holder, copy] of [[ghii, owner], [bot.gaii, agent]] as const) {
        const seen = await call('GET', deletedAt(key, holder), alice.token);
        assert(seen.status === 200, `the content of ${holder} ${err(seen)}`);
        const d = seen.body.data;
        same([d.owner_gaii, d.value, d.visibility, d.tags, d.version], [holder, copy.value, copy.visibility, copy.tags, copy.version], 'the deleted copy');
    }
    same((await call('GET', deletedAt(key), bot.token)).body.data?.value, agent.value, 'the agent reads its own');
    for (const [who, token, path, status] of [
        ['another owner', bob.token, deletedAt(key), 404], ['another owner naming the agent', bob.token, deletedAt(key, bot.gaii), 403],
        ['the agent naming the owner', bot.token, deletedAt(key, ghii), 403], ['an app', app, deletedAt(key), 403],
        ['a sibling without owner_scope', sibling.token, deletedAt(key), 404], ['a live key', alice.token, deletedAt(`${key}.never`), 404],
    ] as const) {
        const r = await call('GET', path, token);
        assert(r.status === status && !JSON.stringify(r.body).includes('wrote this'), `${who}: ${err(r)}, wanted ${status}`);
    }
    const looked = await call('GET', `/v1/memory/deleted/${encodeURIComponent(key)}?owner_scope=true`, app);
    assert(looked.status === 403, `an app reads no deleted content, with owner_scope either: ${err(looked)}`);
    // An agent's preview over MCP restores nothing; a record private to another holder reads as absent.
    const mcp = await openSession(BASE, bot.token);
    const shown = await callTool(mcp, 'aimeat_memory_restore', { key, preview: true });
    assert(!shown.isError && shown.text.includes('the agent wrote this') && shown.text.includes('"restored":false'), `preview ${shown.text.slice(0, 200)}`);
    const secret = `mat.secret.${stamp}`;
    assert((await call('POST', '/v1/memory', alice.token, { key: secret, value: 'only the owner wrote this', visibility: 'private' })).status === 201, 'a private record');
    assert((await call('DELETE', at(secret), alice.token)).status === 200, 'its delete');
    const hidden = await call('GET', `${deletedAt(secret)}?owner_scope=true`, bot.token);
    assert(hidden.status === 404 && !JSON.stringify(hidden.body).includes('wrote this'), `a private record ${err(hidden)}`);
    const hiddenTool = await callTool(mcp, 'aimeat_memory_restore', { key: secret, preview: true, owner_scope: true });
    assert(hiddenTool.isError && hiddenTool.text.includes('NOT_RESTORABLE') && !hiddenTool.text.includes('wrote this'), `the same over MCP ${hiddenTool.text.slice(0, 200)}`);
    same((await deletedPage(`&q=${encodeURIComponent(key)}`)).total, 2, 'a look restores nothing');

    // Each row restored as the page does it: with the holder the list names.
    for (const item of all.items) {
        const back = await call('POST', restoreAt(item.key, item.owner_gaii), alice.token, {});
        assert(back.status === 200, `restore ${item.owner_gaii} ${err(back)}`);
    }
    same(await both(key), { owner, agent }, 'both records after the restores');
    assert((await call('GET', deletedAt(key, bot.gaii), alice.token)).status === 404, 'a restored record is not read as a deleted one');
    same((await deletedPage(`&q=${encodeURIComponent(key)}`)).total, 0, 'nothing of that key is left to restore');

    // Nobody but the owner in person: another owner sees none of these, an agent and an app are refused.
    same((await deletedPage(`&q=mat.page`, bob.token)).total, 0, 'another owner\'s page');
    assert((await deletedPage('', bot.token)).status === 403, 'an agent is refused');
    assert((await deletedPage('', app)).status === 403, 'an app is refused');
    assert((await call('GET', '/v1/memory/deleted?owner_scope=true&limit=x', alice.token)).status === 400, 'a limit that is no number');
});

await h.test('4. the bulk acts of the view change the agent\'s records alone', async () => {
    const pair = [await twoCopies('bulk-a'), await twoCopies('bulk-b')];
    for (const p of pair) {
        const r = await call('PUT', at(p.key, bot.gaii), alice.token, { visibility: 'private', version: p.agent.version });
        assert(r.status === 200, `bulk visibility ${err(r)}`);
    }
    for (const p of pair) {
        const now = await both(p.key);
        same(now.owner, p.owner, 'the owner\'s record');
        same(now.agent?.visibility, 'private', 'the agent\'s visibility');
    }
    const one = await call('DELETE', at(pair[0].key, bot.gaii), alice.token);
    assert(one.status === 200, `bulk delete, one by one ${err(one)}`);
    const all = await call('POST', '/v1/memory/bulk-delete', alice.token, { keys: [pair[1].key], agent: bot.gaii });
    assert(all.status === 200 && all.body.data.deleted === 1, `bulk-delete ${err(all)}`);
    for (const p of pair) same(await both(p.key), { owner: p.owner, agent: null }, 'after the bulk delete');
});

await h.test('5. a save on an older version is refused with the agent\'s version, and nothing changes', async () => {
    const { key, owner, agent } = await twoCopies('version');
    const mine = await call('PUT', at(key), bot.token, { value: 'the agent moved on', version: agent.version });
    assert(mine.status === 200, `the agent's own save ${err(mine)}`);
    const r = await call('PUT', at(key, bot.gaii), alice.token, { value: 'typed on the old text', version: agent.version });
    assert(r.status === 409 && r.body.error?.details?.current_version === agent.version + 1, `an old version ${err(r)}`);
    same(await both(key), { owner, agent: { ...agent, value: 'the agent moved on', version: agent.version + 1 } }, 'after the refusal');
});

await h.test('6. the key rules hold with `agent` as without it', async () => {
    const wrong = `agents.${bot.gaii}.x${stamp}`;
    const r = await call('PUT', at(wrong, bot.gaii), alice.token, { value: 'x', version: 1 });
    assert(r.status === 400 && r.body.error?.code === 'AGENT_KEY_NOT_A_NAME', `an identity in an agents. key ${err(r)}`);
    const secret = await call('DELETE', at('openrouter.apikey', bot.gaii), alice.token);
    assert(secret.status === 403 && secret.body.error?.code === 'SECRET_RECORD', `a credential record ${err(secret)}`);
});

// ── Without `agent` ──────────────────────────────────────────────────────────────────────────────
await h.test('7. USE: without `agent` the owner\'s own record answers first, and an agent\'s when the owner has none', async () => {
    const { key, owner, agent } = await twoCopies('plain');
    const r = await call('PUT', at(key), alice.token, { value: 'mine', version: owner.version });
    assert(r.status === 200, `save ${err(r)}`);
    same(await both(key), { owner: { ...owner, value: 'mine', version: owner.version + 1 }, agent }, 'the owner\'s own save');
    const first = await call('DELETE', at(key), alice.token);
    const second = await call('DELETE', at(key), alice.token);
    assert(first.status === 200 && second.status === 200, `two deletes ${err(first)} ${err(second)}`);
    same(await copyOf(bot.token, key), null, 'the second delete reached the agent\'s record');
});

await h.test('8. an agent that names itself works on its own record', async () => {
    const { key, owner, agent } = await twoCopies('self');
    const r = await call('PUT', at(key, bot.gaii), bot.token, { value: 'its own', version: agent.version });
    assert(r.status === 200, `save ${err(r)}`);
    same(await both(key), { owner, agent: { ...agent, value: 'its own', version: agent.version + 1 } }, 'after its own save');
});

// ── What is not there ────────────────────────────────────────────────────────────────────────────
await h.test('9. a key the named agent does not hold is 404, and no other record of the account is touched', async () => {
    const { key, owner, agent } = await twoCopies('absent');
    const put = await call('PUT', at(key, sibling.gaii), alice.token, { value: 'x', version: owner.version });
    const del = await call('DELETE', at(key, sibling.gaii), alice.token);
    const res = await call('POST', restoreAt(key, sibling.gaii), alice.token, {});
    assert(put.status === 404 && del.status === 404 && res.status === 404, `absent: ${err(put)} ${err(del)} ${err(res)}`);
    same(await both(key), { owner, agent }, 'after the three');
});

await h.test('10. an `agent` that names nobody is refused, never read as the owner', async () => {
    const { key, owner, agent } = await twoCopies('empty');
    for (const q of ['?agent=', `?agent=${encodeURIComponent(bot.gaii)}&agent=${encodeURIComponent(sibling.gaii)}`]) {
        const put = await call('PUT', at(key) + q, alice.token, { value: 'x', version: owner.version });
        const del = await call('DELETE', at(key) + q, alice.token);
        assert(put.status === 400 && del.status === 400, `${q}: ${err(put)} ${err(del)}`);
    }
    const unknown = await call('DELETE', at(key, `nobody#${alice.name}@${NODE_ID}`), alice.token);
    assert(unknown.status === 403, `an agent that does not exist ${err(unknown)}`);
    const twice = await call('DELETE', `${at(key, bot.gaii)}&owner=${encodeURIComponent(`${alice.name}@${NODE_ID}`)}`, alice.token);
    assert(twice.status === 400, `two targets in one delete ${err(twice)}`);
    same(await both(key), { owner, agent }, 'after the refusals');
});

// ── The refusals ─────────────────────────────────────────────────────────────────────────────────
/** Each of the three acts on the agent's record, as `token`: refused 403, and both records as they were. */
async function refusedForAll(name: string, token: string): Promise<void> {
    const { key, owner, agent } = await twoCopies(name);
    const binned = await twoCopies(`${name}-bin`);
    const del0 = await call('DELETE', at(binned.key), bot.token);
    assert(del0.status === 200, `the agent bins its own ${err(del0)}`);
    const acts: Array<[string, Answer]> = [
        ['save', await call('PUT', at(key, bot.gaii), token, { value: 'not theirs', version: agent.version })],
        ['visibility', await call('PUT', at(key, bot.gaii), token, { visibility: 'public', version: agent.version })],
        ['delete', await call('DELETE', at(key, bot.gaii), token)],
        ['restore', await call('POST', restoreAt(binned.key, bot.gaii), token, {})],
        ['the deleted content', await call('GET', deletedAt(binned.key, bot.gaii), token)],
        ['the bin', await call('GET', `/v1/memory/deleted?agent=${encodeURIComponent(bot.gaii)}`, token)],
    ];
    const wrong = acts.filter(([, r]) => r.status !== 403).map(([act, r]) => `${act} ${err(r)}`);
    same(await both(key), { owner, agent }, `both records, for ${name}`);
    same(await copyOf(bot.token, binned.key), null, `the binned record, for ${name}`);
    assert(wrong.length === 0, `not refused: ${wrong.join('; ')}`);
}

await h.test('11. another owner is refused', () => refusedForAll('other-owner', bob.token));
await h.test('12. a sibling agent with memory:write and memory:delete is refused', () => refusedForAll('sibling', sibling.token));

await h.test('13. an app without the scopes is refused, and so is an app with them, as POST /v1/memory refuses it', async () => {
    const page = '<!doctype html><title>x</title>';
    await refusedForAll('app-none', await appGrantToken(alice, `mat-none-${stamp}.html`, 'catalogue:read', page));
    await refusedForAll('app-all', await appGrantToken(alice, `mat-all-${stamp}.html`, WORDS.join(' '), page));
});

await h.test('14. a visitor from another node with the owner\'s name is refused', async () => {
    const homeNodeId = `aimeat-home-mat-${stamp}`;
    const priv = ed.utils.randomSecretKey();
    const keys = { pub: Buffer.from(await ed.getPublicKeyAsync(priv)).toString('base64'), priv: Buffer.from(priv).toString('base64') };
    const home = createServer((_req, res) => { res.writeHead(404); res.end(); });
    await new Promise<void>(done => { home.listen(0, '127.0.0.1', done); });
    try {
        const homeUrl = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
        const reg = await call('POST', '/v1/federation/peers', operator.token, { node_id: homeNodeId, url: homeUrl, public_key: keys.pub });
        assert(reg.status === 201, `peer ${err(reg)}`);
        // The node grants the peer's visitors the three words, so a refusal is the rule and not a missing word.
        const act = await call('PUT', `/v1/federation/peers/${homeNodeId}`, operator.token, { status: 'active', federation_auth_scopes: WORDS });
        assert(act.status === 200, `activate ${err(act)}`);
        const login = await homeSignIn(BASE, { name: alice.name, homeNodeId, homeUrl, privateKey: keys.priv, audience: NODE_ID });
        assert(login.status === 200, `the visitor signs in ${err(login)}`);
        const token = login.body.data.token as string;
        const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
        same([claims.federated, WORDS.every(w => claims.scopes.includes(w))], [true, true], 'the visitor\'s session');
        await refusedForAll('visitor', token);
    } finally { home.close(); }
});

h.finish();
