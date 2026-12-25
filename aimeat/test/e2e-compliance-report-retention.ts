/**
 * @file test/e2e-compliance-report-retention.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a stored compliance report is kept, and an erased person in one, over REST and
 *   MCP:
 *     - the list says when each report is deleted and how long reports are kept, five years by default;
 *     - the operator changes the time, over REST or through an agent with the operator permission; a time
 *       outside the range and another account are refused and nothing changes; 0 is no end;
 *     - the nightly job deletes no report before its time (that it deletes one past its time is in
 *       test/unit/compliance-stored-reports.test.ts, where the clock can be set);
 *     - an erased account's name is in no stored report, and the report keeps its date and its content.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-compliance-report-retention
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, item 52.3).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const stamp = Date.now();
const DAY = 86_400_000;

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, token: string, body?: unknown) => json<Body>(path, {
    method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const REPORTS = '/v1/admin/compliance/reports';
const SETTING = 'compliance.report_retention_days';
const JOB = 'core:compliance-report-prune';

let op!: RegisteredOwner, alice!: RegisteredOwner;
let opMcp!: McpSession;
let id = '';

async function list(): Promise<Body> {
    const r = await call('GET', REPORTS, op.token);
    assert(r.status === 200, `list: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data;
}
const setDays = (token: string, value: unknown) => call('PUT', '/v1/admin/config', token, { changes: [{ path: SETTING, value }] });
async function report(): Promise<Body> {
    const r = await call('GET', `${REPORTS}?id=${id}`, op.token);
    assert(r.status === 200, `read: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.report;
}

console.log('\n=== How long a stored compliance report is kept (security review, item 52.3) ===\n');

await test('Setup: the operator with an agent, and alice with an app that uses AI', async () => {
    op = await registerOwner(BASE, `crrop${stamp}`);
    alice = await registerOwner(BASE, `crralice${stamp}`);
    const agent = await makeAgent(BASE, op, ['compliance:read', 'compliance:write', 'operator:admin'], `crra${stamp % 100000}`);
    opMcp = await openSession(BASE, agent.token, 'report retention');

    const html = '<!doctype html><html><head><meta charset="utf-8"><title>Skills</title></head><body>t</body></html>';
    const app = await call('POST', '/v1/apps', alice.token, {
        filename: 'skills.html', content: Buffer.from(html).toString('base64'), mime_type: 'text/html', name: 'Skills', description: 'E2E',
    });
    assert(app.status === 201, `publish: ${app.status} ${JSON.stringify(app.body?.error)}`);
    const map = await call('PUT', `/v1/datamap/apps/${alice.name}/skills.html`, alice.token, {
        spec: 'aimeat.datamap/2', what: 'A register of people with their skills rated 1-5.', usedFor: 'Finding who could do a job.',
        form: 'one-person', arrangement: 'Private records of the person keeping it.', machinery: ['ai-generation'], leaves: [], elsewhere: [],
        held: [{
            what: 'skills.people', holds: 'names and skill entries', kind: 'register', usedFor: 'search-and-filter',
            where: 'owner-memory-private', owner: 'person', readers: 'owner-only', writers: ['person-in-the-ui'],
            shape: 'collection-under-one-key', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'yes', why: 'kept by the person',
        }],
    });
    assert(map.status === 200, `data map: ${map.status} ${JSON.stringify(map.body?.error)}`);
});

await test('A saved report is kept five years from its own date, and REST and MCP say the same day', async () => {
    const saved = await call('POST', '/v1/admin/compliance/snapshot', op.token, { since_days: 7 });
    assert(saved.status === 201, `save: ${saved.status} ${JSON.stringify(saved.body?.error)}`);
    id = saved.body.data.id;
    const rest = await list();
    const row = rest.reports.find((r: Body) => r.id === id);
    assert(row, `the report is listed: ${JSON.stringify(rest.reports)}`);
    assert(rest.retention.days === 1826 && rest.retention.setting === SETTING, `the default is five years: ${JSON.stringify(rest.retention)}`);
    assert(Date.parse(row.deleted_after) - Date.parse(row.generated_at) === 1826 * DAY, `counted from its own date: ${JSON.stringify(row)}`);
    assert(rest.retention.due === 0 && rest.retention.next?.deleted_after === rest.reports.at(-1).deleted_after, `nothing is due: ${JSON.stringify(rest.retention)}`);
    const mcp = await callTool(opMcp, 'aimeat_compliance_snapshot', { action: 'list' });
    assert(!mcp.isError, `MCP list: ${mcp.text}`);
    assert(mcp.data.retention.days === 1826 && mcp.data.reports.find((r: Body) => r.id === id)?.deleted_after === row.deleted_after, `the tool gives the same answer: ${mcp.text}`);
});

await test('A time outside the range is refused and the one in force stays', async () => {
    for (const value of [12, 36_501, -1, 40.5, 'five years']) {
        expectRefusal(await setDays(op.token, value), 400, 'INVALID_INPUT');
        const now = (await list()).retention.days;
        assert(now === 1826, `${JSON.stringify(value)} changed nothing: ${now}`);
    }
});

await test('Another account can neither change the time nor read the list', async () => {
    const r = await setDays(alice.token, 31);
    assert(r.status === 403, `alice sets the time: ${r.status}`);
    assert((await list()).retention.days === 1826, 'the time is what it was');
    const read = await call('GET', REPORTS, alice.token);
    assert(read.status === 403, `alice reads the list: ${read.status}`);
});

await test('The operator changes the time, the day of each report follows at once, and the job deletes none before it', async () => {
    const r = await setDays(op.token, 31);
    assert(r.status === 200, `set: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const before = await list();
    const row = before.reports.find((x: Body) => x.id === id);
    assert(before.retention.days === 31 && Date.parse(row.deleted_after) - Date.parse(row.generated_at) === 31 * DAY, `the day follows the setting: ${JSON.stringify(before)}`);
    const jobs = await call('GET', '/v1/admin/scheduler/jobs', op.token);
    assert(jobs.body.data.jobs.some((j: Body) => j.id === JOB), 'the nightly job is there');
    const run = await call('POST', `/v1/admin/scheduler/jobs/${JOB}/trigger`, op.token);
    assert(run.status === 200 && run.body.data.triggered === true, `trigger: ${run.status} ${JSON.stringify(run.body?.error)}`);
    const after = await list();
    assert(after.total === before.total && after.reports.some((x: Body) => x.id === id), `a report inside its time stays: ${JSON.stringify(after)}`);
    assert((await report()).scope?.period?.from, 'and its content');
});

await test('The operator\'s agent sets no end, and no report has a day', async () => {
    const r = await callTool(opMcp, 'aimeat_admin_config_set', { changes: [{ path: SETTING, value: 0 }] });
    assert(!r.isError, `set over MCP: ${r.text}`);
    const now = await list();
    assert(now.retention.days === 0 && now.retention.next === null && now.reports.every((x: Body) => x.deleted_after === null), `no end: ${JSON.stringify(now)}`);
    const back = await setDays(op.token, 1826);
    assert(back.status === 200 && (await list()).retention.days === 1826, `back to five years: ${back.status}`);
});

await test('An erased account\'s name is in no stored report, over REST and MCP; the date and the content stay', async () => {
    const before = await report();
    const dated = (await list()).reports.find((r: Body) => r.id === id).generated_at;
    assert(JSON.stringify(before).includes(alice.name), 'the report names alice while the account stands');
    const del = await call('DELETE', `/v1/owners/${alice.name}`, alice.token);
    assert(del.status === 200, `erase: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const after = await report();
    assert(!JSON.stringify(after).includes(alice.name), 'REST: the name is out of the stored report');
    assert(/erased:/.test(JSON.stringify(after)), 'the pseudonym of the erasure is in its place');
    assert(after.gaps.length === before.gaps.length && after.scope.period.from === before.scope.period.from, 'the findings and the period are what they were');
    const mcp = await callTool(opMcp, 'aimeat_compliance_snapshot', { action: 'read', id });
    assert(!mcp.isError && mcp.data.id === id, `MCP read: ${mcp.text.slice(0, 200)}`);
    assert(!mcp.text.includes(alice.name), 'MCP: the name is out of the stored report');
    assert((await list()).reports.find((r: Body) => r.id === id).generated_at === dated, 'the report keeps its date, so its time does not start again');
});

finish();
