/**
 * @file test/e2e-mcp-cortex-operator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's agent manages another person's cortex over MCP as over REST (security
 *   review portion 16, coherence C3). On a node this suite boots, so its first owner is the operator.
 *
 *   Designed use: an operator account's agent holding operator:admin deactivates, activates and
 *   removes a cortex another person installed, through POST /v1/cortex/:name/deactivate, /activate and
 *   DELETE /v1/cortex/:name and through aimeat_cortex_deactivate, _activate and _delete alike; the
 *   person who installed it keeps managing their own.
 *   Failure modes held: the operator's agent without operator:admin, and an ordinary owner's agent
 *   holding operator:admin, are refused another person's cortex over MCP, and its state stays.
 *   Before 2026-12-16 the three MCP tools refused the operator's agent ("Cortex extension not found")
 *   while REST let it act.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-cortex-operator
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.1.0 — 2026-12-19 — A library for the node's own libraries (spec.shelf: node) installs over MCP
 *     only for the operator's agent holding operator:admin; the two other agents are refused and
 *     nothing is installed.
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 16, C3).
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);
const CX = `cxop${stamp}`;

console.log('\n=== The operator\'s agent and another person\'s cortex, over MCP and REST ===\n');

// The block of e2e-guess-limits: a lane runs one suite at a time (test/helpers/free-port.ts).
const PORT = suitePort(30600, BASE);
const node = await bootNode({ port: PORT, nodeId: 'aimeat-cxop-001-e2e' });
const N = node.baseUrl;

async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: Body }> {
    const res = await fetch(`${N}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}
const short = (v: unknown): string => String(JSON.stringify(v)).slice(0, 300);

const manifest = `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${CX}
  namespace: community
  description: operator cortex E2E
spec:
  version: "1.0.0"
  components:
    - type: lib
      name: greeter
      filename: greeter.js
      exports: [hello]
      api_surface: hello()
`;

let op: RegisteredOwner;
let erin: RegisteredOwner;
let dave: RegisteredOwner;
let erinS: McpSession;
let opAdmin: McpSession;
let opAdminToken = '';
let opPlain: McpSession;
let daveAdmin: McpSession;

/** The cortex's status as the person who installed it reads it (GET /v1/cortex/:name). */
async function statusOf(): Promise<number | string> {
    const r = await call('GET', `/v1/cortex/${CX}`, erin.token);
    return r.status === 200 ? String(r.body.data?.status) : r.status;
}

await test('0. setup: the operator, a person who installs a cortex, another owner, and their agents', async () => {
    op = await registerOwner(N, `cxop${stamp}`);
    erin = await registerOwner(N, `erin${stamp}`);
    dave = await registerOwner(N, `dave${stamp}`);
    assert(op.roles.includes('operator'), `the first owner is the operator: ${short(op.roles)}`);
    assert(!erin.roles.includes('operator') && !dave.roles.includes('operator'), 'the others are not');
    erinS = await openSession(N, (await makeAgent(N, erin, ['cortex:write'])).token, 'cx-erin');
    const admin = await makeAgent(N, op, ['cortex:write', 'operator:admin']);
    opAdminToken = admin.token;
    opAdmin = await openSession(N, admin.token, 'cx-op-admin');
    opPlain = await openSession(N, (await makeAgent(N, op, ['cortex:write'])).token, 'cx-op-plain');
    daveAdmin = await openSession(N, (await makeAgent(N, dave, ['cortex:write', 'operator:admin'])).token, 'cx-dave-admin');
    const inst = await callTool(erinS, 'aimeat_cortex_install', { manifest, libs: { 'greeter.js': 'window.__cxop = 1;' } });
    assert(!inst.isError, `install: ${inst.text.slice(0, 300)}`);
    const on = await callTool(erinS, 'aimeat_cortex_activate', { name: CX });
    assert(!on.isError, `the person activates their own cortex: ${on.text.slice(0, 300)}`);
    assert(await statusOf() === 'active', `active after the person's activate: ${await statusOf()}`);
});

await test('1. the control: the operator\'s agent deactivates it over REST', async () => {
    const r = await call('POST', `/v1/cortex/${CX}/deactivate`, opAdminToken);
    assert(r.status === 200, `REST deactivate: ${r.status} ${short(r.body)}`);
    assert(await statusOf() !== 'active', `inactive after the REST deactivate: ${await statusOf()}`);
});

await test('2. the operator\'s agent activates and deactivates it over MCP, as over REST', async () => {
    const on = await callTool(opAdmin, 'aimeat_cortex_activate', { name: CX });
    assert(!on.isError, `MCP activate: ${on.text.slice(0, 300)}`);
    assert(await statusOf() === 'active', `active after the MCP activate: ${await statusOf()}`);
    const off = await callTool(opAdmin, 'aimeat_cortex_deactivate', { name: CX });
    assert(!off.isError, `MCP deactivate: ${off.text.slice(0, 300)}`);
    assert(await statusOf() !== 'active', `inactive after the MCP deactivate: ${await statusOf()}`);
});

await test('3. without operator:admin, and for an ordinary owner\'s agent holding it, the cortex is not theirs, and it stays', async () => {
    const before = await statusOf();
    for (const [who, s] of [['the operator\'s agent without operator:admin', opPlain], ['another owner\'s agent holding operator:admin', daveAdmin]] as const) {
        const r = await callTool(s, 'aimeat_cortex_activate', { name: CX });
        assert(r.isError && r.text.includes(onSurface({ mcp: 'not found', cli: 'FORBIDDEN: ' })), `${who}: ${r.text.slice(0, 300)}`);
        const d = await callTool(s, 'aimeat_cortex_delete', { name: CX });
        assert(d.isError, `${who} deleted it: ${d.text.slice(0, 300)}`);
    }
    assert(await statusOf() === before, `the state stayed: ${before} -> ${await statusOf()}`);
});

await test('4. the operator\'s agent removes it over MCP, and it is gone for the person too', async () => {
    const del = await callTool(opAdmin, 'aimeat_cortex_delete', { name: CX });
    assert(!del.isError, `MCP delete: ${del.text.slice(0, 300)}`);
    assert(await statusOf() === 404, `gone after the delete: ${await statusOf()}`);
});

// A third-party library for the node's own libraries (services/cortex/library.ts): the same
// operator answer decides who may ask for it over MCP.
const LIBNAME = `cxlib-v1-${stamp}`;
const libraryManifest = (namespace: string) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${LIBNAME}
  namespace: ${namespace}
  description: A demo library, for the node's own libraries.
spec:
  version: "1.0.0"
  license: MIT
  copyright: Example Authors
  shelf: node
  components:
    - type: lib
      name: main
      filename: demo.js
      exports: [demo]
      api_surface: demo()
    - type: lib
      name: sheet
      filename: demo.css
      asset: true
`;
const libraryFiles = { 'demo.js': 'window.demo = function () { return 1; };', 'demo.css': '.demo { color: teal; }' };
const libraryRow = async (): Promise<Body | undefined> => {
    const list = await call('GET', '/v1/cortex', op.token);
    assert(list.status === 200, `the operator reads the cortex list: ${list.status}`);
    return (list.body.data.extensions as Body[]).find(e => e.name === LIBNAME);
};

await test('5. only the operator\'s agent holding operator:admin puts a library among the node\'s own, over MCP', async () => {
    for (const [who, s, namespace] of [
        ['the operator\'s agent without operator:admin', opPlain, op.name],
        ['another owner\'s agent holding operator:admin', daveAdmin, dave.name],
    ] as const) {
        const r = await callTool(s, 'aimeat_cortex_install', { manifest: libraryManifest(namespace), libs: libraryFiles });
        assert(r.isError && r.text.includes('shelf'), `${who} is refused with the field named: ${r.text.slice(0, 300)}`);
        assert(!(await libraryRow()), `${who}: nothing was installed`);
    }
    const inst = await callTool(opAdmin, 'aimeat_cortex_install', { manifest: libraryManifest(op.name), libs: libraryFiles });
    assert(!inst.isError, `the operator's agent installs it: ${inst.text.slice(0, 300)}`);
    const on = await callTool(opAdmin, 'aimeat_cortex_activate', { name: LIBNAME });
    assert(!on.isError, `and switches it on: ${on.text.slice(0, 300)}`);
    const row = await libraryRow();
    assert(row?.node_library === true && row.library.licence_status === 'declared', `the list marks it as a library of the node: ${short(row)}`);
    const sheet = await fetch(`${N}/v1/cortex/${LIBNAME}/libs/demo.css`);
    assert(sheet.status === 200 && (sheet.headers.get('content-type') ?? '').startsWith('text/css') && (await sheet.text()) === libraryFiles['demo.css'],
        `its stylesheet is served as a stylesheet: ${sheet.status} ${sheet.headers.get('content-type')}`);
    const del = await callTool(opAdmin, 'aimeat_cortex_delete', { name: LIBNAME });
    assert(!del.isError, `cleanup: ${del.text.slice(0, 300)}`);
    assert(!(await libraryRow()), 'it is gone from the list');
});

await new Promise<void>((r) => node.server.close(() => r()));
finish();
