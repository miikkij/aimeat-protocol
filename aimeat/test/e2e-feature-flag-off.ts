/**
 * @file e2e-feature-flag-off.ts
 * @description E2E for a router behind a feature flag on a node where the operator switched the
 *   feature off (src/server-bootstrap/flagged-mount.ts).
 *
 *   Until 2026-11-21 such a router was mounted only when its flag was on, so with the flag off the
 *   caller got 404 NOT_FOUND, the same answer as a route that does not exist. Now the router's
 *   paths answer 503 FEATURE_DISABLED with the setting's name in `error.details.setting`.
 *
 *   The suite boots a node of its own in process (port 0, a database of its own through
 *   test/helpers/own-node-db.ts) with the prompt calibrator, cortex extensions and personal nodes
 *   switched off, and checks against the suite's own node that a switched-on feature is unchanged.
 *   Seen red first: before flagged-mount.ts the first case got 404 on every path.
 *   The last case turns extensions, cortex and packages off on a running node over PUT /v1/admin/config:
 *   the next request on REST and over MCP is refused with the setting's name, the extension the node ships
 *   and an installed library still answer, and turning a feature on again waits for the next start.
 * @version-history
 *   2026-12-27 — The shipped extension's answer while extensions are off is held to its own refusal code.
 *   2026-12-26 — A feature turned off on a running node (security review portion U8, F-869a10c7e8, F-1effbe60ec).
 *     With the extended features off, files in memory still answer.
 *   2026-12-15 — Rule 2b: after the second owner's refused delete the first owner's session still reads.
 *   v1.1.0 — 2026-11-21 — The shared harness (test/helpers/harness.ts), and a second owner's refused
 *     account delete on the switched-off node: the stubs leave the other routers' refusals as they were.
 *   v1.0.0 — 2026-11-21 — Initial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=feature-flag-off

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { ownNodeDb } from './helpers/own-node-db.js';

const short = (b: any) => (b === undefined ? '' : String(JSON.stringify(b)).slice(0, 300));
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** A request to `base`, the suite's own node or the in-process one, through the shared harness. */
const call = (base: string, path: string, opts: RequestInit = {}) => json(`${base}${path}`, opts);

console.log('\n=== AIMEAT Feature Flag Off E2E ===\n');

const stamp = Date.now();
const SWITCHED = {
    AIMEAT_CALIBRATOR_ENABLED: 'false',
    AIMEAT_CORTEX_ENABLED: 'false',
    AIMEAT_PERSONAL_NODES_ENABLED: 'false',
};

await test('On the suite\'s own node, with the calibrator on, its route answers as before (no 503)', async () => {
    const token = (await registerOwner(BASE, `ffon${stamp}`)).token;
    const r = await call(BASE, '/v1/calibrator', { headers: auth(token) });
    assert(r.status === 200, `calibrator on: expected 200, got ${r.status} ${short(r.body)}`);
    const gone = await call(BASE, `/v1/owners/ffon${stamp}`, { method: 'DELETE', headers: auth(token) });
    assert(gone.status === 200, `cleanup: ${gone.status} ${short(gone.body)}`);
});

await test('On a node with three features off, their routes answer 503 FEATURE_DISABLED with the setting', async () => {
    const saved: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(SWITCHED)) { saved[k] = process.env[k]; process.env[k] = v; }
    process.env.AIMEAT_DEV_MODE = 'true';
    process.env.AIMEAT_TEST_MODE = 'true';

    const { loadConfig } = await import('../src/config.js');
    const { createServer } = await import('../src/server.js');
    const { config } = loadConfig({});
    Object.assign(config, (await ownNodeDb('flags-off', { memory: true })).config);
    assert(!config.calibratorEnabled && !config.cortexEnabled && !config.personalNodesEnabled,
        'the second node should have the three features off');

    const { app } = await createServer(config);
    const server: Server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
    const offBase = `http://localhost:${(server.address() as AddressInfo).port}`;

    try {
        const token = (await registerOwner(offBase, `ffoff${stamp}`)).token;
        const cases: Array<[string, string, string]> = [
            ['GET', '/v1/calibrator', 'AIMEAT_CALIBRATOR_ENABLED'],
            ['POST', '/v1/calibrator', 'AIMEAT_CALIBRATOR_ENABLED'],
            ['GET', '/v1/cortex', 'AIMEAT_CORTEX_ENABLED'],
            ['GET', '/v1/personal/status', 'AIMEAT_PERSONAL_NODES_ENABLED'],
        ];
        for (const [method, path, setting] of cases) {
            const r = await call(offBase, path, { method, headers: auth(token), ...(method === 'POST' ? { body: '{}' } : {}) });
            assert(r.status === 503, `${method} ${path}: expected 503, got ${r.status} ${short(r.body)}`);
            assert(r.body.error?.code === 'FEATURE_DISABLED', `${method} ${path}: code ${r.body.error?.code}`);
            assert(r.body.error?.details?.setting === setting, `${method} ${path}: setting ${short(r.body.error?.details)}`);
        }

        // A path no router serves is still 404: the 503 covers only the switched-off router's paths.
        const nothing = await call(offBase, '/v1/calibratorx', { headers: auth(token) });
        assert(nothing.status === 404, `a path next to the prefix: expected 404, got ${nothing.status}`);

        // A feature left on answers as it does on any node.
        const on = await call(offBase, '/v1/extensions', { headers: auth(token) });
        assert(on.status === 200, `extensions on: expected 200, got ${on.status} ${short(on.body)}`);

        // With the extended features off, the storage routes close and files in memory do not: a person can
        // always read and delete their own.
        config.extendedFeaturesEnabled = false;
        for (const path of ['/v1/boards', '/v1/storage']) {
            const r = await call(offBase, path, { headers: auth(token) });
            assert(r.status === 503 && r.body.error?.details?.setting === 'AIMEAT_EXTENDED_FEATURES', `${path} with the extended features off: ${r.status} ${short(r.body)}`);
        }
        const file = `notes/ffoff-${stamp}.txt`;
        const kept = await call(offBase, '/v1/memory/files', {
            method: 'POST', headers: { ...auth(token), 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: file, content: Buffer.from('mine').toString('base64'), mime_type: 'text/plain', visibility: 'owner' }),
        });
        assert(kept.body?.ok === true, `a file in memory is saved: ${kept.status} ${short(kept.body)}`);
        const files = await call(offBase, '/v1/memory/files', { headers: auth(token) });
        assert(files.status === 200 && files.body.data.files.some((f: { key: string }) => f.key === file), `the files are listed: ${files.status} ${short(files.body)}`);
        const removed = await call(offBase, `/v1/memory/files/${encodeURIComponent(file)}`, { method: 'DELETE', headers: auth(token) });
        assert(removed.status === 200, `the person deletes their file: ${removed.status} ${short(removed.body)}`);
        config.extendedFeaturesEnabled = true;

        // The stubs come after every other router, so the refusals of the routers around them stay:
        // a second owner on the same node still cannot delete the first owner's account.
        const second = await registerOwner(offBase, `ffoffb${stamp}`);
        const other = await call(offBase, `/v1/owners/ffoff${stamp}`, { method: 'DELETE', headers: auth(second.token) });
        expectRefusal(other, 403, 'ACCESS_DENIED');
        // Rule 2b: the first owner's account is still there, and its session still reads.
        const still = await call(offBase, '/v1/extensions', { headers: auth(token) });
        assert(still.status === 200, `the refused delete removed the first owner: ${still.status} ${short(still.body)}`);
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
        for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
});

await test('A feature turned off on a running node is off from the next request, on REST and MCP, and on again waits for the restart', async () => {
    process.env.AIMEAT_DEV_MODE = 'true';
    process.env.AIMEAT_TEST_MODE = 'true';
    const { loadConfig } = await import('../src/config.js');
    const { createServer } = await import('../src/server.js');
    const { config } = loadConfig({});
    Object.assign(config, (await ownNodeDb('flags-live')).config,
        { adminPassword: `pw-${stamp}`, extensionsEnabled: true, cortexEnabled: true, packagesEnabled: true });
    const { app } = await createServer(config);
    const server: Server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
    const node = `http://localhost:${(server.address() as AddressInfo).port}`;
    config.baseUrl = node;
    try {
        const op = await setupOperator(node, `pw-${stamp}`, `fflive${stamp}`);
        const agent = await makeAgent(node, op, ['ext:read', 'ext:write', 'ext:invoke', 'packages:write', 'memory:read']);
        const mcp = await openSession(node, agent.token);
        const name = `clock${stamp}`;
        const manifest = ['extension: "1.0"', 'metadata:', `  name: "${name}"`, '  version: "1.0.0"', '  description: "A clock"', '  author: "alice"', 'required_apis:', '  - memory',
            'actions:', '  - id: hello', '    method: POST', `    path: "/v1/ext/${name}/hello"`, '    script: "actions/hello.js"',
            'limits:', '  memory_mb: 16', '  timeout_ms: 2000', '  max_api_calls: 10', 'federation:', '  advertise: false'].join('\n');
        const made = await callTool(mcp, 'aimeat_extension_install', {
            manifest, scripts: { 'actions/hello.js': 'export default async function() { return { hello: true }; }' }, activate: true,
        });
        assert(!made.isError, `the install: ${made.text.slice(0, 300)}`);

        const rest = (path: string, body: unknown = {}) => call(node, path, { method: 'POST', headers: { ...auth(op.token), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const overMcp = () => callTool(mcp, 'aimeat_extension_invoke', { extension_name: name, action_id: 'hello', input: {} });
        const save = async (path: string, value: boolean) => {
            const r = await call(node, '/v1/admin/config', { method: 'PUT', headers: { ...auth(op.token), 'Content-Type': 'application/json' }, body: JSON.stringify({ changes: [{ path, value }] }) });
            assert(r.status === 200, `saving ${path}: ${r.status} ${short(r.body)}`);
            return r.body.data.applied[0];
        };
        // The use before: both paths run the action, and the libraries and packages answer.
        const ran = await rest(`/v1/ext/${name}/hello`);
        assert(ran.status === 200, `the call before: ${ran.status} ${short(ran.body)}`);
        assert(!(await overMcp()).isError, 'the MCP call before');
        const lib = '/v1/cortex/aimeat-charts/libs/aimeat-charts.js';
        const libStatus = async () => (await fetch(`${node}${lib}`)).status;
        assert(await libStatus() === 200, 'the bundled library before');

        for (const path of ['extensions.enabled', 'cortex.enabled', 'packages.enabled']) {
            const applied = await save(path, false);
            assert(applied.applies === undefined, `${path} off is in use at once: ${JSON.stringify(applied)}`);
        }
        for (const [path, setting] of [[`/v1/ext/${name}/hello`, 'AIMEAT_EXTENSIONS_ENABLED'], ['/v1/cortex', 'AIMEAT_CORTEX_ENABLED'], ['/v1/packages', 'AIMEAT_PACKAGES_ENABLED']] as const) {
            const r = await rest(path);
            assert(r.status === 503 && r.body.error?.code === 'FEATURE_DISABLED', `POST ${path} off: ${r.status} ${short(r.body)}`);
            assert(r.body.error.details?.setting === setting, `POST ${path}: setting ${short(r.body.error.details)}`);
        }
        const refused = await overMcp();
        assert(refused.isError && refused.text.includes('AIMEAT_EXTENSIONS_ENABLED'), `the MCP call off: ${refused.text.slice(0, 300)}`);
        const update = await callTool(mcp, 'aimeat_package_check_updates', {});
        assert(update.isError && update.text.includes('AIMEAT_PACKAGES_ENABLED'), `the package check off: ${update.text.slice(0, 300)}`);

        // Kept: the node's own extension answers (its own refusal of an address nobody allowed), and an
        // installed library is still served.
        const own = await rest('/v1/ext/living-hooks/send', { url: 'https://not-allowed.example/x' });
        // The action ran: an extension's own refusal is in the `data` of a 200.
        expectRefusal({ status: own.status, body: own.body.data }, 200, 'ALLOWLIST_REFUSED');
        assert(await libStatus() === 200, 'the installed library is still served');

        const on = await save('extensions.enabled', true);
        assert(on.applies === 'restart', `on waits for the restart: ${JSON.stringify(on)}`);
        const entry = (await call(node, '/v1/admin/config?section=extensions', { headers: auth(op.token) })).body.data.schema['extensions.enabled'];
        assert(entry.value === false && entry.restartPending === true && entry.appliesAt === 'restart-to-enable', `the Config page: ${JSON.stringify(entry)}`);
        assert((await rest(`/v1/ext/${name}/hello`)).status === 503, 'still off until the node starts again');
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});

// The in-process node keeps timers running; finish() exits, which keeps a green run from hanging.
finish();
