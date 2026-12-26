/**
 * @file e2e-mcp-warn-only-scopes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E: a node run with AIMEAT_MCP_ENFORCE_SCOPES=false (the documented warn-only
 *   rollout) keeps the guard of every permission word no wildcard carries on the node MCP surface.
 *   Warn-only registered every tool and answered every call, and the handlers of the owner's vault
 *   (aimeat_secret_*), the access overview (aimeat_access_list) and the owner's mailbox
 *   (aimeat_dm_*_as_owner) relied on that gate alone, so an agent the owner gave a narrow grant
 *   changed the owner's secrets and read the owner's mail while the REST twins refused it
 *   (secaudit2026oct22, mcp/index.ts:warn-only-drops-sole-gate-on-outside-wildcard-tools).
 *
 *   The suite starts its own node with the flag set to false, on the run's backend.
 *
 *   REFUSED: an agent on memory:read alone gets SCOPE_DENIED from aimeat_secret_list,
 *   aimeat_secret_set, aimeat_access_list and aimeat_dm_inbox_as_owner, and the owner's secret is
 *   unchanged. KEPT: an agent the owner ticked secrets:manage and account:security for lists the vault
 *   and the access overview; warn-only still answers a tool whose word a wildcard carries, which is
 *   what the mode is for.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=mcp-warn-only-scopes
 * @version-history
 *   2026-12-26 — The last test asks about the owner's own organism: an unknown one now answers 404 first.
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22, warn-only-drops-sole-gate-on-outside-wildcard-tools).
 *   2026-12-13 — The row tools on a warn-only node: organism:write without memory:purge removes no row and
 *     lists or restores no revision, read words alone append nothing; with the words, each works (F-ee43612485).
 *   2026-11-15 — Audit M115: a memory:read agent is refused aimeat_extension_install and nothing is installed.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';
import { assert, finishWhenIdle, jsonAt, test } from './helpers/harness.js';

const PORT = process.env.E2E_MCP_WARN_ONLY_PORT ?? '28991';
const BASE = `http://localhost:${PORT}`;
const TAG = Date.now().toString(36).slice(-6);

const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

const json = jsonAt(BASE);

const db: OwnNodeDb = await ownNodeDb('mcp-warn-only-scopes');
async function startServer(): Promise<ChildProcess> {
    const env = {
        ...process.env, ...db.env,
        AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE,
        AIMEAT_MCP_ENFORCE_SCOPES: 'false',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_GHII: '1000',
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the warn-only node' });
}
async function stopServer(child: ChildProcess): Promise<void> {
    if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
        await once(child, 'exit');
        clearTimeout(timer);
    }
    const began = Date.now();
    while (Date.now() - began < 30_000) {
        try { await fetch(`${BASE}/v1/spec`); } catch { return; }
        await sleep(150);
    }
}

console.log('\n=== MCP warn-only mode keeps the words no wildcard carries ===\n');

const server = await startServer();
try {
    const owner = await registerOwner(BASE, `warn${TAG}`);
    const SECRET = `WARN_ONLY_${TAG.toUpperCase()}`;
    const put = await json(`/v1/secrets/${SECRET}`, { method: 'PUT', headers: bearer(owner.token), body: JSON.stringify({ value: 'the-owners-value' }) });
    const narrow = await makeAgent(BASE, owner, ['memory:read']);
    const vault = await makeAgent(BASE, owner, ['memory:read', 'memory:write', 'secrets:manage', 'account:security']);

    await test('setup: the owner stores a secret, and the narrow agent is refused the vault on REST', async () => {
        assert(put.status === 200, `PUT secret: ${put.status} ${JSON.stringify(put.body?.error)}`);
        const rest = await json(`/v1/secrets/${SECRET}`, { method: 'PUT', headers: bearer(narrow.token), body: JSON.stringify({ value: 'replaced' }) });
        assert(rest.status === 403, `REST twin: ${rest.status}`);
    });

    await test('REFUSED: an agent on memory:read alone gets SCOPE_DENIED from the vault, access and owner-mailbox tools', async () => {
        const s = await openSession(BASE, narrow.token, 'warn-narrow');
        const calls: Array<[string, Record<string, unknown>]> = [
            ['aimeat_secret_list', {}],
            ['aimeat_secret_set', { name: SECRET, value: 'replaced-by-agent' }],
            ['aimeat_access_list', {}],
            ['aimeat_dm_inbox_as_owner', {}],
        ];
        for (const [tool, args] of calls) {
            const r = await callTool(s, tool, args);
            assert(r.isError && onSurface({ mcp: /SCOPE_DENIED/, cli: /^(SCOPE_DENIED: |ACCESS_DENIED: Requires role )/ }).test(r.text), `${tool} answered on a warn-only node: ${r.text.slice(0, 200)}`);
        }
        const v = await callTool(await openSession(BASE, vault.token, 'warn-vault-check'), 'aimeat_secret_list', {});
        assert(!v.isError && JSON.stringify(v.data).includes(SECRET), `the secret is still there: ${v.text.slice(0, 200)}`);
    });

    await test('REFUSED: an agent on memory:read alone cannot install extension code, and nothing is installed', async () => {
        // The registration filter answers on a warn-only node, so the check in the
        // aimeat_extension_install handler (mcp/extensions.ts, canManageExtensionAs) is the only gate.
        const name = `warnext-${TAG}`;
        const manifest = `metadata:\n  name: ${name}\n  version: 1.0.0\n  description: warn-only install refusal\n  author: e2e-test\nactions:\n  - id: echo\n    method: POST\n    path: /echo\n    script: echo\n    input:\n      type: object\n    output:\n      type: object\nlimits:\n  memory_mb: 16\n  timeout_ms: 5000\n  max_api_calls: 5\n`;
        const s = await openSession(BASE, narrow.token, 'warn-narrow-ext');
        const r = await callTool(s, 'aimeat_extension_install', { manifest, scripts: { echo: 'export default async function() { return { ok: true }; }' } });
        assert(r.isError && onSurface({ mcp: /ext:write/, cli: /^INSUFFICIENT_ROLE: / }).test(r.text), `aimeat_extension_install answered on a warn-only node: ${r.text.slice(0, 200)}`);
        const got = await json(`/v1/extensions/${name}`, { headers: bearer(owner.token) });
        assert(got.status === 404 && got.body?.error?.code === 'NOT_FOUND', `the refused extension exists: ${got.status} ${JSON.stringify(got.body).slice(0, 200)}`);
    });

    await test('KEPT: an agent holding the exact words uses the vault and the access overview', async () => {
        const s = await openSession(BASE, vault.token, 'warn-vault');
        const list = await callTool(s, 'aimeat_secret_list', {});
        assert(!list.isError && JSON.stringify(list.data).includes(SECRET), `secret_list: ${list.text.slice(0, 200)}`);
        const access = await callTool(s, 'aimeat_access_list', {});
        assert(!access.isError, `access_list: ${access.text.slice(0, 200)}`);
    });

    await test('F-ee43612485: the row tools hold memory:purge and the append word on a warn-only node, as their REST twins do', async () => {
        const o = await json('/v1/organisms', { method: 'POST', headers: bearer(owner.token), body: JSON.stringify({ name: `Warn rows ${TAG}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
        assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
        const org = o.body.data.organism.id as string;
        const w = await json(`/v1/organisms/${org}/workspaces`, { method: 'POST', headers: bearer(owner.token), body: JSON.stringify({ name: 'Log', manifest: { objectTypes: [
            { name: 'log', schemaRef: 'schema:log@1', namespace: 'ops.log', backing: 'rows', writeRole: 'member', mode: 'records' },
        ] } }) });
        assert(w.status === 201, `workspace: ${w.status} ${JSON.stringify(w.body?.error)}`);
        const ws = w.body.data.ws as string;
        const rowsUrl = `/v1/organisms/${org}/workspace/rows/log?ws=${ws}`;
        const seed = await json(rowsUrl, { method: 'POST', headers: bearer(owner.token), body: JSON.stringify({ row_id: 'r-1', body: { msg: 'kept' } }) });
        assert(seed.status === 200, `seed: ${seed.status} ${JSON.stringify(seed.body?.error)}`);
        const count = async () => (await json(`/v1/organisms/${org}/workspace/rows/log/stats?ws=${ws}`, { headers: bearer(owner.token) })).body?.data?.stats?.rows;
        const writer = await makeAgent(BASE, owner, ['organism:read', 'organism:write', 'memory:read']);
        const purger = await makeAgent(BASE, owner, ['organism:read', 'organism:write', 'memory:read', 'memory:purge']);
        const at = { organism_id: org, ws, space: 'log' };

        // REFUSED: organism:write without memory:purge removes nothing, as on REST (DELETE asks both words).
        const sw = await openSession(BASE, writer.token, 'warn-rows-writer');
        const del = await callTool(sw, 'aimeat_workspace_rows_delete', { ...at, row_id: 'r-1' });
        assert(del.isError && /SCOPE_DENIED/.test(del.text) && /memory:purge/.test(del.text), `delete without memory:purge: ${del.text.slice(0, 200)}`);
        const before = await callTool(sw, 'aimeat_workspace_rows_delete', { ...at, before: new Date(Date.now() + 60_000).toISOString() });
        assert(before.isError && /SCOPE_DENIED/.test(before.text), `delete by age without memory:purge: ${before.text.slice(0, 200)}`);
        for (const [tool, args] of [['aimeat_workspace_rows_revisions', {}], ['aimeat_workspace_rows_restore', { revision_id: 'x' }]] as const) {
            const r = await callTool(sw, tool, { ...at, row_id: 'r-1', ...args });
            assert(r.isError && /SCOPE_DENIED/.test(r.text) && /memory:purge/.test(r.text), `${tool} without memory:purge: ${r.text.slice(0, 200)}`);
        }
        assert(await count() === 1, 'the row is still there');
        // REFUSED: read words only append nothing (REST asks organism:write or organism:rows).
        const sn = await openSession(BASE, narrow.token, 'warn-rows-narrow');
        const app = await callTool(sn, 'aimeat_workspace_rows_append', { ...at, row_id: 'r-2', body: { msg: 'by a reader' } });
        assert(app.isError && /SCOPE_DENIED/.test(app.text), `append with read words only: ${app.text.slice(0, 200)}`);
        assert(await count() === 1, 'nothing was appended');

        // KEPT: organism:write appends, and memory:purge beside it removes.
        const ok = await callTool(sw, 'aimeat_workspace_rows_append', { ...at, row_id: 'r-3', body: { msg: 'by the writer' } });
        assert(!ok.isError && ok.data?.written === 1, `append with organism:write: ${ok.text.slice(0, 200)}`);
        const sp = await openSession(BASE, purger.token, 'warn-rows-purger');
        const gone = await callTool(sp, 'aimeat_workspace_rows_delete', { ...at, row_id: 'r-3' });
        assert(!gone.isError, `delete with both words: ${gone.text.slice(0, 200)}`);
        const revs = await callTool(sp, 'aimeat_workspace_rows_revisions', { ...at, row_id: 'r-1' });
        assert(!revs.isError, `revisions with both words: ${revs.text.slice(0, 200)}`);
        assert(await count() === 1, 'one row left');
    });

    await test('KEPT: warn-only still answers a tool whose word a wildcard carries', async () => {
        // aimeat_workspace_members declares organism:invite, which the narrow agent lacks and '*'
        // carries; its handler asks no word, so on a warn-only node the call reaches it and is
        // answered by the workspace rule, not by SCOPE_DENIED.
        // The organism is the owner's own: one the caller has no relation to answers 404 before the
        // route asks its word (middleware/organism-known.ts).
        const made = await json('/v1/organisms', { method: 'POST', headers: bearer(owner.token), body: JSON.stringify({ name: `Warn members ${TAG}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
        assert(made.status === 201, `organism: ${made.status} ${JSON.stringify(made.body?.error)}`);
        const org = made.body.data.organism.id as string;
        const kept = await json(`/v1/organisms/${org}`, { headers: bearer(owner.token) });
        assert(kept.status === 200 && JSON.stringify(kept.body.data).includes(`Warn members ${TAG}`), `the organism read back: ${kept.status}`);
        const s = await openSession(BASE, narrow.token, 'warn-narrow-members');
        const r = await callTool(s, 'aimeat_workspace_members', { organism_id: org, ws: 'ws-none' });
        // Warn-only is a setting of the node MCP's own check; a route holds its word on every node.
        assert(/SCOPE_DENIED/.test(r.text) === onSurface({ mcp: false, cli: true }), `warn-only and a wildcard word: ${r.text.slice(0, 300)}`);
    });
} finally {
    await stopServer(server);
}

finishWhenIdle();
