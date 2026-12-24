/**
 * @file test/e2e-node-backup-doors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may do what with the server's backups (routes/admin/backups.ts, mcp/node-backup.ts):
 *   a visitor and a member are refused on every route, an operator's agent holding operator:admin lists
 *   and makes a backup over MCP and is refused everything that takes one away or puts one back, and an
 *   agent without the word gets no tool. What a backup holds and that it restores is
 *   test/e2e-node-backup.ts, on nodes of its own.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=node-backup-doors
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';

console.log('\n=== AIMEAT backups: who may do what E2E ===\n');

const stamp = Date.now().toString(36);
const operator = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw', `bkop${stamp}`);
const member = await registerOwner(BASE, `bkmember${stamp}`);
const keeper = await makeAgent(BASE, operator, ['memory:read', 'operator:admin'], 'keeper');
const helper = await makeAgent(BASE, operator, ['memory:read'], 'helper');
const as = (token?: string) => ({ headers: token ? { Authorization: `Bearer ${token}` } : {} });
const none = 'aimeat-none-20260101-000000-000.aimeat-backup';

/** The seven routes, each as one caller. */
async function everyRoute(token: string | undefined, hold: (r: { status: number; body: any }, route: string) => void): Promise<void> {
    hold(await json('/v1/admin/backups', { ...as(token) }), 'list');
    hold(await json('/v1/admin/backups', { method: 'POST', body: '{}', ...as(token) }), 'make');
    await takingRoutes(token, hold);
}
async function takingRoutes(token: string | undefined, hold: (r: { status: number; body: any }, route: string) => void): Promise<void> {
    hold(await json(`/v1/admin/backups/${none}/download`, { method: 'POST', body: '{"password":"long enough"}', ...as(token) }), 'download');
    hold(await json('/v1/admin/backups/uploads', { method: 'POST', body: '{}', ...as(token) }), 'upload');
    hold(await json(`/v1/admin/backups/uploads/${none}?offset=0`, { method: 'PUT', body: '{}', ...as(token) }), 'upload part');
    hold(await json(`/v1/admin/backups/uploads/${none}/finish`, { method: 'POST', body: '{}', ...as(token) }), 'upload end');
    hold(await json(`/v1/admin/backups/${none}/restore`, { method: 'POST', body: '{"confirm":"x"}', ...as(token) }), 'restore');
    hold(await json(`/v1/admin/backups/${none}`, { method: 'DELETE', ...as(token) }), 'remove');
}

await test('FAILURE: a visitor and a member are refused on every route', async () => {
    await everyRoute(undefined, r => expectRefusal(r, 401));
    await everyRoute(member.token, r => expectRefusal(r, 403));
});

await test('FAILURE: an operator\'s agent without operator:admin is refused, and is given no tool', async () => {
    await everyRoute(helper.token, r => expectRefusal(r, 403));
    const before = await json('/v1/admin/backups', as(operator.token));
    const r = await callTool(await openSession(BASE, helper.token), 'aimeat_admin_backup', { action: 'make' });
    assert(r.isError, `the tool answered: ${r.text.slice(0, 200)}`);
    const after = await json('/v1/admin/backups', as(operator.token));
    assert(after.status === 200 && !after.body.data.running && after.body.data.backups.length === before.body.data.backups.length, `the refused call made a backup: ${JSON.stringify(after.body.data)}`);
});

await test('The operator\'s agent makes a backup over MCP, finds it in the list, and is refused the rest', async () => {
    const session = await openSession(BASE, keeper.token);
    const made = await callTool(session, 'aimeat_admin_backup', { action: 'make' });
    assert(!made.isError && typeof made.data?.id === 'string', `make: ${made.text.slice(0, 300)}`);
    const { id } = made.data;
    let seen: any = null;
    for (let i = 0; i < 300 && !seen; i++) {
        const listed = await callTool(session, 'aimeat_admin_backup', { action: 'list' });
        assert(!listed.isError && !listed.data.last_problem, `list: ${listed.text.slice(0, 300)}`);
        seen = listed.data.running ? null : listed.data.backups.find((b: any) => b.id === id);
        if (!seen) await new Promise(r => setTimeout(r, 200));
    }
    assert(seen?.kind === 'made' && seen.size > 0, `the backup is not in the list: ${JSON.stringify(seen)}`);
    const page = await json('/v1/admin/backups', as(operator.token));
    assert(page.status === 200 && page.body.data.backups.some((b: any) => b.id === id && b.size === seen.size), 'the Maintenance page lists the same backup');
    await takingRoutes(keeper.token, r => expectRefusal(r, 403, 'PERSON_REQUIRED'));
    const gone = await json(`/v1/admin/backups/${id}`, { method: 'DELETE', ...as(operator.token) });
    assert(gone.status === 200 && gone.body.data.removed === id, `remove: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
    expectRefusal(await json(`/v1/admin/backups/${id}/restore`, { method: 'POST', body: '{"confirm":"x"}', ...as(operator.token) }), 404, 'NOT_FOUND');
});

finish();
