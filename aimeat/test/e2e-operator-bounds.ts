/**
 * @file test/e2e-operator-bounds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What bounds the operator's own acts, on a running node (security review portion 45):
 *     - POST /v1/admin/restore by the operator's agent gives no operator role and no permission the
 *       agent does not hold, and writes no record into a person's own memory; an unmodified backup
 *       still restores, and the operator in person restores a file as it is;
 *     - DELETE /v1/owners/:name by an operator erases an active account in one call, and never gives
 *       the person's own confirmation about legal records;
 *     - an operator does not delete the identity profile they sign in with;
 *     - the operator's fields on the public pages are text;
 *     - of two operators who take the role from each other at once, one stays.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-operator-bounds
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (F-0787340b79, F-7b640bdae0, F-685a2a8653, F-fa24170d53, F-9e3ba591e4,
 *     F-721dffe9dc, F-f51b8df1aa, coherence C1).
 */
import { generateKeyPair } from '../src/auth/keypair.js';
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { ownerSignIn, registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const stamp = Date.now();
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const send = (path: string, method: string, token: string, body?: unknown) =>
    json(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

console.log('\n=== The bounds of the operator\'s own acts (security review portion 45) ===\n');

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let aliceBot!: McpAgent, opAgent!: McpAgent;
let nodeId = '';

const now = () => new Date().toISOString();
const ownerRow = (name: string, extra: Record<string, unknown> = {}) => ({ name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: now(), ...extra });
const agentRow = async (name: string, owner: string, defaultScopes: string[]) => ({
    name, owner, gaii: `${name}#${owner}@${nodeId}`, publicKey: (await generateKeyPair()).publicKey, identityVersion: 2,
    defaultScopes, capabilities: [], trustScore: 50, morselBalance: 0, createdAt: now(), lastSeen: now(),
});
const record = (key: string, ownerGaii: string) => ({ key, ownerGaii, value: { note: 'from the file' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });

/** An account and an agent as the node holds them now, read by the operator in person. */
const accountOf = async (name: string, reader = op): Promise<any> => {
    const r = await send('/v1/admin/owners', 'GET', reader.token);
    assert(r.status === 200, `owners: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.owners.find((o: { name: string }) => o.name === name);
};
const scopesOf = async (gaii: string): Promise<string[] | undefined> => {
    const r = await send('/v1/admin/backup', 'GET', op.token);
    assert(r.status === 200, `backup: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.agents.find((a: { gaii: string }) => a.gaii === gaii)?.defaultScopes;
};
const setConfig = async (changes: Array<{ path: string; value: unknown }>) => {
    const r = await send('/v1/admin/config', 'PUT', op.token, { changes });
    assert(r.status === 200, `config: ${r.status} ${JSON.stringify(r.body?.error)}`);
};

await test('Setup: the operator, two people, an agent of alice, and the operator\'s agent holding operator:admin', async () => {
    op = await registerOwner(BASE, `opbo${stamp}`);
    alice = await registerOwner(BASE, `opbalice${stamp}`);
    bob = await registerOwner(BASE, `opbbob${stamp}`);
    nodeId = op.ghii.split('@')[1] ?? '';
    aliceBot = await makeAgent(BASE, alice, ['memory:read', 'memory:write'], `abot${stamp % 100000}`);
    opAgent = await makeAgent(BASE, op, ['memory:read', 'memory:write', 'operator:admin'], `oagt${stamp % 100000}`);
    const w = await send('/v1/memory', 'POST', aliceBot.token, { key: 'opb.note', value: { note: 'before' }, visibility: 'private' });
    assert(w.status === 201,`write: ${w.status} ${JSON.stringify(w.body?.error)}`);
});

await test('use: the operator\'s agent restores an unmodified backup, and nothing is left out or failed', async () => {
    const b = await send('/v1/admin/backup', 'GET', opAgent.token);
    assert(b.status === 200, `backup: ${b.status} ${JSON.stringify(b.body?.error)}`);
    const r = await send('/v1/admin/restore', 'POST', opAgent.token, b.body.data);
    assert(r.status === 200 && r.body.data.restored === true, `restore: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    assert(r.body.data.left_out.length === 0 && r.body.data.imported.memories >= 1, `answer: ${JSON.stringify(r.body.data)}`);
    const read = await send('/v1/memory/opb.note', 'GET', aliceBot.token);
    assert(read.status === 200 && read.body.data.value.note === 'before', `the record: ${read.status} ${JSON.stringify(read.body?.data?.value)}`);
});

await test('The operator\'s agent restores an account without the operator role and an agent without words it does not hold', async () => {
    const name = `opbdave${stamp}`;
    const row = await agentRow('helper', name, ['memory:read', 'account:security']);
    const r = await send('/v1/admin/restore', 'POST', opAgent.token, { owners: [ownerRow(name, { roles: ['owner', 'operator'] })], agents: [row] });
    assert(r.status === 200 && r.body.data.restored === true, `restore: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    assert(sameJson(r.body.data.left_out, [
        { kind: 'owners', key: name, words: ['operator'] },
        { kind: 'agents', key: row.gaii, words: ['account:security'] },
    ]), `left_out: ${JSON.stringify(r.body.data.left_out)}`);
    assert(JSON.stringify((await accountOf(name))?.roles) === '["owner"]', `the roles: ${JSON.stringify((await accountOf(name))?.roles)}`);
    assert(JSON.stringify(await scopesOf(row.gaii)) === '["memory:read"]', `the words: ${JSON.stringify(await scopesOf(row.gaii))}`);
});

await test('The operator\'s agent writes no record into a person\'s own memory through a restore; the agent\'s record is restored', async () => {
    const r = await send('/v1/admin/restore', 'POST', opAgent.token, {
        agent_data: { [aliceBot.gaii]: { memories: [record('opb.planted', alice.ghii), record('opb.kept', aliceBot.gaii)] } },
    });
    assert(r.status === 200 && r.body.data.restored === false, `restore: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    assert(r.body.data.failed.memories === 1 && r.body.data.imported.memories === 1, `counts: ${JSON.stringify(r.body.data)}`);
    expectRefusal(await send('/v1/memory/opb.planted', 'GET', alice.token), 404, 'NOT_FOUND');
    const kept = await send('/v1/memory/opb.kept', 'GET', aliceBot.token);
    assert(kept.status === 200 && kept.body.data.value.note === 'from the file', `the agent's record: ${kept.status}`);
});

await test('A person who is no operator restores nothing, erases nobody and gives nobody the operator role', async () => {
    const file = { version: 1, memory: [record('opb.bob', bob.ghii)] };
    const restore = await send('/v1/admin/restore', 'POST', bob.token, file);
    expectRefusal(restore, 403);
    expectRefusal(await send(`/v1/owners/${alice.name}`, 'DELETE', bob.token), 403);
    expectRefusal(await send('/v1/admin/roles/grant', 'POST', bob.token, { owner: bob.name }), 403);
    expectRefusal(await send('/v1/memory/opb.bob', 'GET', bob.token), 404, 'NOT_FOUND');
    const [a, b] = [await accountOf(alice.name), await accountOf(bob.name)];
    assert(!!a && !!b && !b.roles.includes('operator'), `alice is there and bob has no role: ${JSON.stringify([a?.name, b?.roles])}`);
});

await test('use: the operator in person restores a file as it is: the role, the words, and a closed account stays closed', async () => {
    const name = `opberin${stamp}`;
    const row = await agentRow('helper', name, ['memory:read', 'account:security']);
    const r = await send('/v1/admin/restore', 'POST', op.token, {
        owners: [ownerRow(name, { roles: ['owner', 'operator'], disabledAt: '2026-02-01T00:00:00.000Z', disabledBy: op.name })], agents: [row],
    });
    assert(r.status === 200 && r.body.data.restored === true && r.body.data.left_out.length === 0, `restore: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    const back = await accountOf(name);
    assert(back?.roles.includes('operator') && back.disabled_at === '2026-02-01T00:00:00.000Z' && back.disabled_by === op.name, `the account: ${JSON.stringify(back)}`);
    assert(JSON.stringify(await scopesOf(row.gaii)) === '["memory:read","account:security"]', `the words: ${JSON.stringify(await scopesOf(row.gaii))}`);
});

await test('An operator\'s erase never gives the person\'s own confirmation, and where none is asked for it erases an active account in one call', async () => {
    const file = `opb${stamp}.html`;
    const html = '<!doctype html><html lang="en"><head><title>Kept</title></head><body><p>Kept</p></body></html>';
    const pub = await send('/v1/apps', 'POST', alice.token, { filename: file, mime_type: 'text/html', content: Buffer.from(html).toString('base64'), name: 'Kept', description: 'An app with an audit log.' });
    assert(pub.status === 201,`publish: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
    const parked = await send(`/v1/apps/${file}`, 'PATCH', alice.token, { parked: true });
    assert(parked.status === 200, `park: ${parked.status} ${JSON.stringify(parked.body?.error)}`);
    await setConfig([{ path: 'apps.legal_records', value: 'export-and-consent' }]);
    try {
        const refused = await send(`/v1/owners/${alice.name}`, 'DELETE', op.token, { legal_records_consent: { exported: true, accepts_duty: true } });
        expectRefusal(refused, 409, 'LEGAL_RECORDS_CONSENT_REQUIRED');
        const still = await send('/v1/memory/opb.note', 'GET', aliceBot.token);
        assert(still.status === 200, `her agent's record is still there: ${still.status}`);
    } finally {
        await setConfig([{ path: 'apps.legal_records', value: 'keep' }]);
    }
    const erased = await send(`/v1/owners/${alice.name}`, 'DELETE', op.token);
    assert(erased.status === 200 && erased.body.data.deleted === true && erased.body.data.agents_deleted === 1, `erase: ${erased.status} ${JSON.stringify(erased.body?.data ?? erased.body?.error)}`);
    assert(await accountOf(alice.name) === undefined, 'the account is still listed');
    expectRefusal(await ownerSignIn(BASE, alice.name), 401);
});

await test('An operator does not delete the profile they sign in with, and still signs in', async () => {
    expectRefusal(await send(`/v1/admin/ghii/${encodeURIComponent(op.ghii)}`, 'DELETE', op.token), 400, 'INVALID_INPUT');
    expectRefusal(await send(`/v1/admin/ghii/${encodeURIComponent(op.ghii)}`, 'DELETE', opAgent.token), 400, 'INVALID_INPUT');
    const again = await ownerSignIn(BASE, op.name);
    assert(again.status === 200 && typeof again.body.data.token === 'string', `sign-in: ${again.status}`);
});

await test('The operator\'s fields on the privacy page and the terms are text, and the page\'s own scripts keep their nonce', async () => {
    const paths = ['name', 'type', 'country', 'email', 'hosting_name', 'hosting_location', 'hosting_url', 'supervisory_name', 'supervisory_url', 'effective_date'];
    const values = ['Alice & <b>Bob</b><script>x()</script>', 'natural_person', 'FI', 'hello@node.example', 'Host & Co', 'Helsinki', 'https://h.example/', 'Authority', 'https://s.example/', '2026-11-01'];
    await setConfig(paths.map((p, i) => ({ path: `operator.${p}`, value: values[i] })));
    try {
        for (const path of ['/v1/privacy', '/v1/terms/fi']) {
            const res = await fetch(`${BASE}${path}`);
            const page = await res.text();
            assert(res.status === 200, `${path}: ${res.status}`);
            assert(page.includes('Alice &amp; &lt;b&gt;Bob&lt;/b&gt;&lt;script&gt;x()&lt;/script&gt;'), `${path} does not show the name as text`);
            assert(!page.includes('<b>Bob') && !page.includes('x()</script>'), `${path} holds the name as markup`);
            const scripts = page.match(/<script(?=[ >])[^>]*>/g) ?? [];
            assert(scripts.length > 0 && scripts.every(s => (s.match(/ nonce="[^"]+"/g) ?? []).length === 1), `${path} scripts: ${scripts.join(' ')}`);
        }
        const md = await (await fetch(`${BASE}/v1/privacy`, { headers: { Accept: 'text/markdown' } })).text();
        assert(md.includes('Host & Co'), 'the markdown page does not name the hosting company as written');
    } finally {
        await setConfig(paths.filter(p => p !== 'type').map(p => ({ path: `operator.${p}`, value: '' })));
    }
});

await test('GET /v1/stats and GET /v1/health answer everybody as before', async () => {
    const stats = await json('/v1/stats');
    assert(stats.status === 200 && stats.body.data.active_owners >= 2 && typeof stats.body.data.consent_permissions.active_rules === 'number', `stats: ${stats.status} ${JSON.stringify(stats.body?.error)}`);
    const own = await send('/v1/stats', 'GET', op.token);
    const listed = (await send('/v1/admin/owners', 'GET', op.token)).body.data.owners.length;
    assert(own.body.data.active_owners === listed, `the operator reads the accounts of now: ${own.body.data.active_owners} of ${listed}`);
    const health = await json('/v1/health');
    assert(health.status === 200 && health.body.data.subsystems.storage.healthy === true, `health: ${health.status}`);
});

await test('Of two operators who take the role from each other at once, one stays', async () => {
    const given = await send('/v1/admin/roles/grant', 'POST', op.token, { owner: bob.name, role: 'operator' });
    assert(given.status === 200, `grant: ${given.status} ${JSON.stringify(given.body?.error)}`);
    const both = await Promise.all([
        send('/v1/admin/roles/revoke', 'POST', op.token, { owner: bob.name, role: 'operator' }),
        send('/v1/admin/roles/revoke', 'POST', bob.token, { owner: op.name, role: 'operator' }),
    ]);
    assert(both.filter(r => r.status === 200).length === 1, `answers: ${both.map(r => `${r.status} ${r.body?.error?.code ?? ''}`).join(', ')}`);
    const stays = both[0]!.status === 200 ? op : bob;
    const goes = stays === op ? bob : op;
    assert((await accountOf(stays.name, stays))?.roles.includes('operator') === true, 'the one who stays lost the role');
    assert((await accountOf(goes.name, stays))?.roles.includes('operator') === false, 'the other still has the role');
});

finish();
