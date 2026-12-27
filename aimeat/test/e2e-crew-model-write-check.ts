/**
 * @file test/e2e-crew-model-write-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for a crew's model choice written as a memory record (`crews.llm.<agent>`): every
 *   memory write path applies the check PUT /v1/agents/:name/crew/llm applies
 *   (services/crews-record/llm-guard.ts; security review portion 31, D5).
 *   - failure: an address that is not public https, a key variable that is not a provider key and a
 *     credential in the record are refused on POST, PUT, PATCH, both bulk writes and MCP, with the crew
 *     route's own code, and a read after each shows the record is as it was;
 *   - use: the owner and an agent with the permission write a choice the crew route accepts, with no
 *     approval step, and the crew route answers it;
 *   - use: the other shapes under the prefix (a profile, the node, the runtime's catalogue) are written as
 *     before.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=crew-model-write-check
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 31, D5).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';

/** A literal public address, so nothing here depends on a name lookup. */
const GOOD = { kind: 'model', label: 'Good', provider: { type: 'openai', model: 'm-1', base_url: 'https://8.8.8.8/v1', api_key_env: 'OPENROUTER_API_KEY' } };
const BAD_ADDRESS = { ...GOOD, provider: { ...GOOD.provider, base_url: 'http://8.8.8.8/v1' } };
const BAD_KEY = { ...GOOD, provider: { ...GOOD.provider, api_key_env: 'DATABASE_URL' } };
const BAD_DEEP = { ...GOOD, provider: { ...GOOD.provider, models: [{ api_base: 'http://8.8.8.8' }] } };
const WITH_SECRET = { ...GOOD, provider: { ...GOOD.provider, api_key: 'sk-a-real-looking-secret' } };

(async () => {
    console.log('\n── A crew\'s model choice through the memory write paths ──');
    const alice = await registerOwner(BASE, `crewllma${Date.now()}`);
    const A = { Authorization: `Bearer ${alice.token}` };
    const worker = await makeAgent(BASE, alice, ['memory:read'], 'worker');
    const writer = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'memory:write-as-owner', 'memory:write-reserved'], 'writer');
    const KEY = `crews.llm.${worker.name}`;
    const stored = async () => (await json(`/v1/memory/${KEY}`, { headers: A })).body?.data?.value;
    const same = async (what: string) => {
        const now = await stored();
        assert(now?.provider?.base_url === GOOD.provider.base_url && now?.provider?.api_key_env === GOOD.provider.api_key_env && now?.provider?.api_key === undefined,
            `${what}: the record is as it was, got ${JSON.stringify(now)}`);
    };

    await test('setup: the crew route accepts the good choice and refuses the bad ones', async () => {
        const put = (choice: unknown) => json(`/v1/agents/${worker.name}/crew/llm`, { method: 'PUT', headers: A, body: JSON.stringify({ choice }) });
        const ok = await put(GOOD);
        assert(ok.status === 200, `the crew route: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
        expectRefusal(await put(BAD_ADDRESS), 400, 'UNSAFE_CHOICE');
        expectRefusal(await put(BAD_KEY), 400, 'UNSAFE_CHOICE');
        expectRefusal(await put(WITH_SECRET), 400, 'SECRET_IN_CHOICE');
        await same('after the refusals');
    });

    await test('POST /v1/memory refuses what the crew route refuses', async () => {
        // FAILED FIRST, on 2026-12-23: the record was stored with the http address.
        const post = (value: unknown) => json('/v1/memory', { method: 'POST', headers: A, body: JSON.stringify({ key: KEY, value, visibility: 'owner' }) });
        expectRefusal(await post(BAD_ADDRESS), 400, 'UNSAFE_CHOICE');
        expectRefusal(await post(BAD_KEY), 400, 'UNSAFE_CHOICE');
        expectRefusal(await post(BAD_DEEP), 400, 'UNSAFE_CHOICE');
        expectRefusal(await post(WITH_SECRET), 400, 'SECRET_IN_CHOICE');
        await same('POST');
    });

    await test('PUT and PATCH refuse it too', async () => {
        const version = (await json(`/v1/memory/${KEY}`, { headers: A })).body?.data?.version;
        assert(typeof version === 'number', `the version to write on: ${version}`);
        const put = await json(`/v1/memory/${KEY}`, { method: 'PUT', headers: A, body: JSON.stringify({ value: BAD_ADDRESS, visibility: 'owner', version }) });
        expectRefusal(put, 400, 'UNSAFE_CHOICE');
        const patch = await json(`/v1/memory/${KEY}`, { method: 'PATCH', headers: A, body: JSON.stringify({ patch: { provider: { base_url: 'http://8.8.8.8/v1' } } }) });
        expectRefusal(patch, 400, 'UNSAFE_CHOICE');
        await same('PUT and PATCH');
    });

    await test('the bulk writes refuse that entry and store the others', async () => {
        const other = `notes.bulk.${Date.now()}`;
        const batch = await json('/v1/memory/bulk', {
            method: 'POST', headers: A,
            body: JSON.stringify({ entries: [{ key: KEY, value: BAD_ADDRESS, visibility: 'owner' }, { key: other, value: 'kept' }] }),
        });
        assert(batch.status === 200, `batch: ${batch.status} ${JSON.stringify(batch.body).slice(0, 300)}`);
        assert(JSON.stringify(batch.body).includes('UNSAFE_CHOICE'), `the entry is refused by name: ${JSON.stringify(batch.body).slice(0, 400)}`);
        await same('batch');
        assert((await json(`/v1/memory/${other}`, { headers: A })).body?.data?.value === 'kept', 'the other entry is stored');
        const imported = await json('/v1/memory/import', {
            method: 'POST', headers: A,
            body: JSON.stringify({ mode: 'overwrite', entries: [{ key: KEY, value: BAD_KEY, visibility: 'owner' }, { key: `${other}.b`, value: 'kept too' }] }),
        });
        assert(JSON.stringify(imported.body).includes('UNSAFE_CHOICE'), `the import refuses the entry by name: ${imported.status} ${JSON.stringify(imported.body).slice(0, 400)}`);
        await same('import');
        assert((await json(`/v1/memory/${other}.b`, { headers: A })).body?.data?.value === 'kept too', 'the other imported entry is stored');
    });

    await test('use: a good choice is copied from another person\'s public record and comes back from the bin', async () => {
        const bob = await registerOwner(BASE, `crewllmb${Date.now()}`);
        const B = { Authorization: `Bearer ${bob.token}` };
        // No request can store a refused choice any more, so the refusal of an older record by these two is
        // in test/unit/crew-model-write-refusal.test.ts, which seeds the storage itself.
        const good = await json('/v1/memory', { method: 'POST', headers: B, body: JSON.stringify({ key: KEY, value: { ...GOOD, provider: { ...GOOD.provider, base_url: 'https://1.1.1.1/v1' } }, visibility: 'public' }) });
        assert(good.status === 201, `bob's public record: ${good.status} ${JSON.stringify(good.body?.error)}`);
        const copied = await json('/v1/memory/copy', { method: 'POST', headers: A, body: JSON.stringify({ source_gaii: bob.ghii, key: KEY, visibility: 'owner' }) });
        assert(copied.status === 200, `a good choice is copied: ${copied.status} ${JSON.stringify(copied.body?.error)}`);
        assert((await stored())?.provider?.base_url === 'https://1.1.1.1/v1', 'the copy is read back');
        const removed = await json(`/v1/memory/${KEY}`, { method: 'DELETE', headers: A });
        assert(removed.status === 200, `deleted: ${removed.status}`);
        const restored = await json(`/v1/memory/${KEY}/restore`, { method: 'POST', headers: A, body: '{}' });
        assert(restored.status === 200, `a good choice comes back from the bin: ${restored.status} ${JSON.stringify(restored.body?.error)}`);
        assert((await stored())?.provider?.base_url === 'https://1.1.1.1/v1', 'the restored choice is read back');
        const back = await json('/v1/memory', { method: 'POST', headers: A, body: JSON.stringify({ key: KEY, value: GOOD, visibility: 'owner' }) });
        assert(back.status === 200, `the good choice again: ${back.status}`);
        await same('after the copy and the restore');
    });

    await test('an agent with the permission: refused the same over MCP, and a good choice is stored with no approval step', async () => {
        const session = await openSession(BASE, writer.token);
        const bad = await callTool(session, 'aimeat_memory_write', { key: KEY, value: BAD_ADDRESS, visibility: 'owner', owner_scope: true });
        assert(bad.isError && bad.text.includes('UNSAFE_CHOICE') && bad.text.includes('https'), `refused by name: ${bad.text}`);
        await same('MCP');
        const next = { ...GOOD, label: 'From the agent', provider: { ...GOOD.provider, base_url: 'https://1.1.1.1/v1' } };
        const ok = await callTool(session, 'aimeat_memory_write', { key: KEY, value: next, visibility: 'owner', owner_scope: true });
        assert(!ok.isError && !ok.text.includes('approval_request') && !ok.text.includes('publish_request'), `stored at once: ${ok.text}`);
        const now = await stored();
        assert(now?.provider?.base_url === 'https://1.1.1.1/v1', `read back: ${JSON.stringify(now)}`);
        const crew = await json(`/v1/agents/${worker.name}/crew/llm`, { headers: A });
        assert(crew.status === 200 && JSON.stringify(crew.body.data).includes('https://1.1.1.1/v1'), `the crew route answers it: ${JSON.stringify(crew.body)}`);
        const back = await json('/v1/memory', { method: 'POST', headers: A, body: JSON.stringify({ key: KEY, value: GOOD, visibility: 'owner' }) });
        assert(back.status === 200, `the owner writes a good choice: ${back.status} ${JSON.stringify(back.body?.error)}`);
        await same('the owner\'s own write');
    });

    await test('use: a profile, the node and the runtime\'s catalogue are written as before', async () => {
        const post = (key: string, value: unknown, token = A) => json('/v1/memory', { method: 'POST', headers: token, body: JSON.stringify({ key, value, visibility: 'owner' }) });
        for (const [key, value, status] of [
            ['crews.llm.default', { kind: 'profile', profile: 'coding' }, 201],
            ['crews.llm.default', { kind: 'node', role: 'fast' }, 200],
            // The catalogue names what the machine itself reaches, a local model server included.
            ['crews.llm.catalog', { profiles: ['coding'], models: [{ label: 'Local', provider: { type: 'ollama', base_url: 'http://localhost:11434' } }] }, 201],
        ] as const) {
            const w = await post(key, value);
            assert(w.status === status, `${key}: ${w.status} ${JSON.stringify(w.body?.error)}`);
            const got = (await json(`/v1/memory/${key}`, { headers: A })).body?.data?.value;
            assert(sameJson(got, value), `${key} read back: ${JSON.stringify(got)}`);
        }
        const own = await post('crews.llm.catalog', { profiles: [], models: [{ provider: { base_url: 'http://localhost:11434' } }] }, { Authorization: `Bearer ${writer.token}` });
        assert(own.status === 201, `the agent's own catalogue: ${own.status} ${JSON.stringify(own.body?.error)}`);
    });

    finish();
})();
