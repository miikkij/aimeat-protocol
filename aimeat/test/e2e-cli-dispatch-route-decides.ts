/**
 * @file e2e-cli-dispatch-route-decides.ts
 * @description The CLI dispatch handlers (behind /local/call, `aimeat connect call` and the connector MCP),
 *   each run as itself with the CLI's own client against the test node, leave the decision to the route
 *   and are read back: aimeat_storage_delete removes a file whose key is `upload/<name>` (the key went
 *   to the chunked-upload cancel route, coherence C2), and aimeat_company_update keeps a change another
 *   write stored between its read and its write (it sent every field it read back, F-068261b507).
 *   Security review portion 75.
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-cli-dispatch-route-decides
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 75).
 */
import { assert, BASE, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { makeAgent } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const show = (v: unknown) => JSON.stringify(v).slice(0, 300);
const stamp = Date.now().toString(36);

async function setupOwner(label: string) {
    const name = `cd${label}${stamp}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'CD', password: 'CdTest1234' }) });
    assert(reg.status === 201, `ghii ${reg.status} ${show(reg.body)}`);
    const tok = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: name, password: 'CdTest1234' }) });
    assert(tok.status === 200, `login ${tok.status} ${show(tok.body)}`);
    return { name, token: tok.body.data.token as string };
}

/** One CLI dispatch handler, run with the given client (the CLI's own, or one that wraps it). */
function cli(name: string, client: unknown, input: Record<string, unknown>): Promise<any> {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
    assert(!!tool, `${name} is in the CLI dispatch table`);
    return Promise.resolve(tool!.handler({ client, config: {} as never, agentPath: 'e2e' } as never, input as never));
}

console.log('\n=== AIMEAT CLI dispatch: the route decides ===\n');

let alice: Awaited<ReturnType<typeof setupOwner>>;
let bob: Awaited<ReturnType<typeof setupOwner>>;
let aliceAgent: { token: string };
let bobAgent: { token: string };

await test('setup: alice and bob, each with an agent that keeps files and companies', async () => {
    alice = await setupOwner('alice');
    bob = await setupOwner('bob');
    const scopes = ['storage:write', 'storage:read', 'company:write', 'company:read'];
    aliceAgent = await makeAgent(BASE, alice, scopes);
    bobAgent = await makeAgent(BASE, bob, scopes);
    assert(aliceAgent.token.length > 20 && bobAgent.token.length > 20 && aliceAgent.token !== bobAgent.token, 'two agents with their own tokens');
});

const upload = async (token: string, key: string) => {
    const up = await json('/v1/storage', { method: 'POST', headers: auth(token),
        body: JSON.stringify({ key, data: Buffer.from(`the file ${key}`).toString('base64'), mime_type: 'text/plain' }) });
    assert(up.status === 201, `upload ${key}: ${up.status} ${show(up.body)}`);
};
const readStatus = async (token: string, key: string) =>
    (await json(`/v1/storage/${encodeURIComponent(key)}?mode=handle`, { headers: auth(token) })).status;

await test('aimeat_storage_delete removes `upload/<name>`; another owner\'s agent deletes nothing and the file stays', async () => {
    const key = `upload/contract-${stamp}.txt`;
    await upload(aliceAgent.token, key);
    assert(await readStatus(aliceAgent.token, key) === 200, 'the file is there before the delete');

    // bob's agent names the same key: its own namespace has no such file, and alice's file stays.
    const refused = await cli('aimeat_storage_delete', new AimeatClient(BASE, bobAgent.token), { key });
    assert(refused.ok === false, `bob's agent deleted something: ${show(refused)}`);
    assert(await readStatus(aliceAgent.token, key) === 200, 'the refused delete removed alice\'s file');

    const removed = await cli('aimeat_storage_delete', new AimeatClient(BASE, aliceAgent.token), { key });
    assert(removed.ok === true && removed.data?.deleted === true && removed.data?.key === key, `delete: ${show(removed)}`);
    assert(await readStatus(aliceAgent.token, key) === 404, 'the file is still there after the delete');
});

await test('aimeat_storage_delete keeps working for a key of one segment and one of three', async () => {
    for (const key of [`notes-${stamp}.txt`, `docs/2026/report-${stamp}.txt`]) {
        await upload(aliceAgent.token, key);
        const removed = await cli('aimeat_storage_delete', new AimeatClient(BASE, aliceAgent.token), { key });
        assert(removed.ok === true && removed.data?.key === key, `delete ${key}: ${show(removed)}`);
        assert(await readStatus(aliceAgent.token, key) === 404, `${key} is still there after the delete`);
    }
});

await test('aimeat_company_update keeps an IBAN another write stored between its read and its write', async () => {
    const own = new AimeatClient(BASE, aliceAgent.token);
    const made = await cli('aimeat_company_create', own, { name: `Alice ${stamp} Oy`, business_id: '1234567-8', city: 'Helsinki', iban: 'FI2112345600000785' });
    assert(made.ok === true && typeof made.data?.company?.id === 'string', `create: ${show(made)}`);
    const id = made.data.company.id as string;

    // The client the handler gets: after its read of the company, alice changes the IBAN on the page.
    const statusesBetween: number[] = [];
    const between = {
        get: async (path: string) => {
            const r = await own.get(path);
            if (path === `/v1/companies/${encodeURIComponent(id)}` && statusesBetween.length === 0) {
                const put = await json(`/v1/companies/${encodeURIComponent(id)}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ iban: 'DE89370400440532013000' }) });
                statusesBetween.push(put.status);
            }
            return r;
        },
        post: (path: string, body?: unknown) => own.post(path, body),
        put: (path: string, body?: unknown) => own.put(path, body),
        patch: (path: string, body?: unknown) => own.patch(path, body),
        delete: (path: string) => own.delete(path),
    };
    const updated = await cli('aimeat_company_update', between, { company_id: id, city: 'Espoo' });
    assert(updated.ok === true && show(updated.data?.updated_fields) === '["city"]', `update: ${show(updated)}`);
    assert(show(statusesBetween) === '[200]', `the handler read the company and the change between was stored: ${show(statusesBetween)}`);

    const back = await json(`/v1/companies/${encodeURIComponent(id)}`, { headers: auth(aliceAgent.token) });
    const company = back.body.data?.company ?? {};
    assert(back.status === 200 && company.iban === 'DE89370400440532013000', `the IBAN changed in between was reverted: ${show(company)}`);
    assert(company.city === 'Espoo' && company.businessId === '1234567-8' && company.name === `Alice ${stamp} Oy`,
        `the update must write its own field and keep the others: ${show(company)}`);

    // bob's agent names alice's company: the route answers it as a company that is not there, and nothing changes.
    const foreign = await json(`/v1/companies/${encodeURIComponent(id)}`, { method: 'PUT', headers: auth(bobAgent.token), body: JSON.stringify({ city: 'Turku' }) });
    expectHiddenFromOther(foreign, 'alice\'s company to bob\'s agent');
    const after = await json(`/v1/companies/${encodeURIComponent(id)}`, { headers: auth(aliceAgent.token) });
    assert(after.body.data?.company?.city === 'Espoo', `bob's refused update changed alice's company: ${show(after.body.data?.company)}`);
});

finish();
