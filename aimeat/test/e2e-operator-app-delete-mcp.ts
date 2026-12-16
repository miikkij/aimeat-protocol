/**
 * @file test/e2e-operator-app-delete-mcp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node operator's agent deletes another account's app over MCP and through the CLI
 *   handler: aimeat_app_delete with `owner`, which runs services/app/lifecycle.ts operatorDeleteApp,
 *   the function DELETE /v1/admin/apps/:owner/:filename runs (e2e-apps-moderation.ts holds the REST
 *   route).
 *
 *   WHY THIS SUITE EXISTS. The operator delete was a REST route with no MCP tool, so the operator's AI
 *   could not remove a demo copy on another account from chat (2026-12-16, wish
 *   wish-an-operator-deletes-another-account-s-app-from-chat).
 *
 *   WHAT IT RUNS. Each step reads back as the app's owner: a NON-operator's agent naming another owner
 *   is refused and the app stays; the operator's agent with a version is refused and the app stays;
 *   the operator's agent deletes the app over the node MCP and its owner no longer reads it; the CLI
 *   handler run as itself deletes a second app the same way; a missing app answers NOT_FOUND.
 *   Run on the source before this change (2026-12-16), the operator's call deleted nothing: the tool
 *   took no `owner` and answered that the app was not in the operator's own uploads.
 *
 *   WHAT IT LEAVES BEHIND. Nothing: both apps are deleted by the suite.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-operator-app-delete-mcp
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial.
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const STAMP = Date.now().toString(36);
const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });
const show = (v: unknown): string => String(JSON.stringify(v)).slice(0, 300);

let op: RegisteredOwner;
let alice: RegisteredOwner;
let bob: RegisteredOwner;
let opAgent: McpSession;
let bobAgent: McpSession;
const FIRST = `demo-copy-${STAMP}.html`;
const SECOND = `demo-copy-b-${STAMP}.html`;

async function publish(o: RegisteredOwner, filename: string): Promise<void> {
    const html = '<!doctype html><html><head><meta charset="utf-8"><title>Copy</title></head><body>c</body></html>';
    const r = await json('/v1/apps', {
        method: 'POST', headers: auth(o.token),
        body: JSON.stringify({ filename, content: Buffer.from(html).toString('base64'), mime_type: 'text/html', name: 'Copy', description: 'E2E' }),
    });
    assert(r.status === 201, `publish ${filename}: ${r.status} ${show(r.body?.error)}`);
}

/** Whether the owner still reads the app as one of their own. */
async function ownerHas(o: RegisteredOwner, filename: string): Promise<boolean> {
    const r = await json('/v1/apps?own=true&limit=200', { headers: auth(o.token) });
    assert(r.status === 200, `own list: ${r.status}`);
    const apps = (r.body.data?.apps ?? r.body.data ?? []) as any[];
    return apps.some(a => a.filename === filename);
}

await test('Setup: the operator, the app owner alice, another owner bob, and two of alice\'s apps', async () => {
    op = await registerOwner(BASE, `opdelop${STAMP}`);
    alice = await registerOwner(BASE, `opdelalice${STAMP}`);
    bob = await registerOwner(BASE, `opdelbob${STAMP}`);
    assert(op.roles.includes('operator') && !bob.roles.includes('operator'), `roles: ${show([op.roles, bob.roles])}`);
    // The operator's own agent with operator:admin, which the operator ticks for it (services/operator/principal.ts).
    opAgent = await openSession(BASE, (await makeAgent(BASE, op, ['app:manage', 'operator:admin'])).token, 'op-agent');
    bobAgent = await openSession(BASE, (await makeAgent(BASE, bob, ['app:manage'])).token, 'bob-agent');
    await publish(alice, FIRST);
    await publish(alice, SECOND);
    assert(await ownerHas(alice, FIRST) && await ownerHas(alice, SECOND), 'alice reads both apps');
});

await test("A NON-operator's agent naming another owner is refused, and the app stays", async () => {
    const r = await callTool(bobAgent, 'aimeat_app_delete', { filename: FIRST, owner: alice.name });
    assert(r.isError && /^FORBIDDEN/.test(r.text), `refusal: ${r.text.slice(0, 300)}`);
    // Naming one's own account is the operator's field too, on MCP as on the CLI (change-prover 2026-12-16).
    await publish(bob, `bob-own-${STAMP}.html`);
    const self = await callTool(bobAgent, 'aimeat_app_delete', { filename: `bob-own-${STAMP}.html`, owner: bob.name });
    assert(self.isError && /^FORBIDDEN/.test(self.text), `own name in owner: ${self.text.slice(0, 300)}`);
    assert(await ownerHas(bob, `bob-own-${STAMP}.html`), "bob's own app went through the operator field");
    const rest = await json(`/v1/admin/apps/${alice.name}/${FIRST}`, { method: 'DELETE', headers: auth(bob.token) });
    assert(rest.status === 403, `REST answers 403 to a non-operator: ${rest.status}`);
    assert(await ownerHas(alice, FIRST), 'the app went');
});

await test("The operator's agent naming a version is refused, and the app stays", async () => {
    const r = await callTool(opAgent, 'aimeat_app_delete', { filename: FIRST, owner: alice.name, version: 1 });
    assert(r.isError && /^INVALID_INPUT/.test(r.text), `refusal: ${r.text.slice(0, 300)}`);
    assert(await ownerHas(alice, FIRST), 'the app went');
});

await test("The operator's agent deletes alice's app over the node MCP, and alice no longer reads it", async () => {
    const r = await callTool(opAgent, 'aimeat_app_delete', { filename: FIRST, owner: alice.name });
    assert(!r.isError && r.data.owner === alice.name && r.data.version_deleted === 'all', `delete: ${r.text.slice(0, 300)}`);
    assert(!(await ownerHas(alice, FIRST)), 'alice still reads the deleted app');
    const file = await json(`/v1/apps/${alice.name}/${FIRST}`, { headers: auth(alice.token) });
    assert(file.status === 404, `the app's file still answers: ${file.status}`);
    assert(await ownerHas(alice, SECOND), "alice's other app went too");
});

await test('The CLI handler, run as itself, deletes the second app the same way', async () => {
    const cli = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_app_delete');
    assert(!!cli, 'aimeat_app_delete is in the CLI dispatch table');
    const agent = await makeAgent(BASE, op, ['app:manage', 'operator:admin']);
    const out = await cli!.handler({ client: new AimeatClient(BASE, agent.token), config: {} as never, agentPath: 'e2e' },
        { filename: SECOND, owner: alice.name }) as any;
    assert(out?.data?.deleted === true, `the CLI handler's answer: ${show(out)}`);
    assert(!(await ownerHas(alice, SECOND)), 'alice still reads the second app');
});

await test('A missing app answers NOT_FOUND', async () => {
    const r = await callTool(opAgent, 'aimeat_app_delete', { filename: FIRST, owner: alice.name });
    assert(r.isError && /^NOT_FOUND/.test(r.text), `missing: ${r.text.slice(0, 300)}`);
    assert(!(await ownerHas(alice, FIRST)), 'a refused delete brought the app back');
});

finish();
