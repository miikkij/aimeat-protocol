/**
 * @file test/e2e-refusals-admin-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refusal tests for operator routes under /v1/admin that no suite asserted a refusal
 *   from, part 2: a dispute's audit log and ruling, the bundled extensions' scripts, actions,
 *   reinstall and scaffold, an app's search-engine block and approval, the Consul export and import,
 *   a trust advisory, the home-feed backfill, the usage archive prune, a peering request's delete and
 *   an organism's ownership read. For each route an owner who is not the operator gets 403
 *   ACCESS_DENIED, the operator's same call passes the gate in the same test, and after a refused
 *   write a read shows the stored state as it was. Why: check:denial-coverage listed these routes as
 *   authenticated routes with no asserted refusal.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-admin-2
 * @version-history
 *   2026-12-15 — Rule 2b: the operator's approval reads back as a changed app row.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);
/** The code requireOperator answers to a principal whose account is not an operator account. */
const DENIED = 'ACCESS_DENIED';
const TOLL = 10;

interface Who { name: string; ghii: string; token: string }
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 300);
const enc = encodeURIComponent;
/** One request as `who`. */
const call = (who: Who | McpAgent, method: string, path: string, body?: unknown) => json(path, {
    method,
    headers: { Authorization: `Bearer ${who.token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

let op: Who = { name: '', ghii: '', token: '' };      // the node operator
let bob: Who = { name: '', ghii: '', token: '' };     // an owner who is not the operator
let carol: Who = { name: '', ghii: '', token: '' };   // a second owner, the provider in the dispute
let scaffoldDir = '';

console.log('\n=== Refusals: operator routes under /v1/admin (2) ===\n');

await test('setup: an operator and two owners who are not one', async () => {
    const o = await setupOperator(BASE, ADMIN_PW, `rf2op${STAMP}`);
    op = { name: o.name, ghii: o.ghii, token: o.token };
    const b = await registerOwner(BASE, `rf2bob${STAMP}`);
    const c = await registerOwner(BASE, `rf2carol${STAMP}`);
    assert(!b.roles.includes('operator') && !c.roles.includes('operator'), `an owner came out an operator: ${short([b.roles, c.roles])}`);
    bob = { name: b.name, ghii: b.ghii, token: b.token };
    carol = { name: c.name, ghii: c.ghii, token: c.token };
});

let disputeId = '';

// Its own block, so the setup's work routes are not read as routes the refusal block below refuses.
await test('setup: a delivered work item whose dispute bob\'s agent opened and escalated', async () => {
    const requester = await makeAgent(BASE, bob, ['*'], `rf2req${STAMP}`);
    const provider = await makeAgent(BASE, carol, ['*'], `rf2prov${STAMP}`);
    const act = await call(provider, 'POST', '/v1/actions', {
        id: `rf2-action-${STAMP}`, display_name: 'Refusal dispute action', description: 'For the refusal suite',
        input_schema: { type: 'object', properties: { text: { type: 'string' } } },
        output_schema: { type: 'object', properties: { result: { type: 'string' } } },
        pricing: { toll_morsels: TOLL },
    });
    assert(act.status === 201, `action: ${act.status} ${short(act.body)}`);
    const sub = await call(requester, 'POST', '/v1/work', { action_id: `rf2-action-${STAMP}`, provider_gaii: provider.gaii, input: { text: 'x' } });
    assert(sub.body?.ok, `work submit: ${sub.status} ${short(sub.body)}`);
    const tc = sub.body.data.tracking_code as string;
    for (const [step, body] of [['accept', undefined], ['deliver', { output: { result: 'y' } }]] as const) {
        const r = await call(provider, 'POST', `/v1/work/${tc}/${step}`, body);
        assert(r.body?.ok, `work ${step}: ${r.status} ${short(r.body)}`);
    }
    const open = await call(requester, 'POST', `/v1/work/${tc}/dispute`, { reason: 'The output is wrong' });
    assert(open.status === 201, `dispute: ${open.status} ${short(open.body)}`);
    const esc = await call(requester, 'POST', `/v1/work/${tc}/escalate`);
    assert(esc.status === 200, `escalate: ${esc.status} ${short(esc.body)}`);
    disputeId = open.body.data.dispute_id as string;
});

await test('a dispute: its audit log and the ruling are refused to a non-operator, and the dispute stays open', async () => {
    const id = disputeId;
    assert(!!id, 'no dispute from the setup');
    // Bob is a party to the dispute (his agent opened it), and still not the one who rules it.
    const log = await call(bob, 'GET', `/v1/admin/disputes/${id}/audit-log`);
    assert(log.status === 403 && log.body?.error?.code === DENIED, `audit log as bob: ${log.status} ${short(log.body)}`);
    const opLog = await call(op, 'GET', `/v1/admin/disputes/${id}/audit-log`);
    assert(opLog.status === 200 && (opLog.body.data.entries as any[]).length > 0, `audit log as operator: ${opLog.status} ${short(opLog.body)}`);

    const ruling = { ruling: 'split', distribution: { to_requester: TOLL }, reason: 'Refusal suite' };
    const rule = await call(bob, 'POST', `/v1/admin/disputes/${id}/rule`, ruling);
    assert(rule.status === 403 && rule.body?.error?.code === DENIED, `ruling as bob: ${rule.status} ${short(rule.body)}`);
    const one = await call(op, 'GET', `/v1/admin/disputes/${id}`);
    assert(one.status === 200 && one.body.data.dispute.status === 'escalated', `the dispute after a refused ruling: ${short(one.body.data?.dispute)}`);
    const opRule = await call(op, 'POST', `/v1/admin/disputes/${id}/rule`, { ruling: 'split', distribution: { to_requester: 5, to_provider: 5 } });
    assert(opRule.status === 200 && opRule.body.data.status === 'resolved', `ruling as operator: ${opRule.status} ${short(opRule.body)}`);
});

await test('extensions on disk: a script read and write, a new action, a reinstall and a scaffold are refused to a non-operator', async () => {
    const name = `rf2scaf${STAMP}`;
    const bobName = `rf2bobscaf${STAMP}`;
    try {
        const made = await call(op, 'POST', '/v1/admin/extensions/scaffold', { name, description: 'Throwaway scaffold for the refusal suite' });
        assert(made.status === 201, `scaffold as operator: ${made.status} ${short(made.body)}`);
        scaffoldDir = made.body.data.directory as string;
        const scaf = await call(bob, 'POST', '/v1/admin/extensions/scaffold', { name: bobName });
        assert(scaf.status === 403 && scaf.body?.error?.code === DENIED, `scaffold as bob: ${scaf.status} ${short(scaf.body)}`);
        assert(!existsSync(join(dirname(scaffoldDir), bobName)), 'a refused scaffold wrote a directory');

        const read = await call(bob, 'GET', `/v1/admin/extensions/available/${name}/scripts/list`);
        assert(read.status === 403 && read.body?.error?.code === DENIED, `script read as bob: ${read.status} ${short(read.body)}`);
        const opRead = await call(op, 'GET', `/v1/admin/extensions/available/${name}/scripts/list`);
        assert(opRead.status === 200 && typeof opRead.body.data.scriptContent === 'string', `script read as operator: ${opRead.status} ${short(opRead.body)}`);
        const source = opRead.body.data.scriptContent as string;

        const write = await call(bob, 'PUT', `/v1/admin/extensions/available/${name}/scripts/list`, { scriptContent: '// replaced by bob\n' });
        assert(write.status === 403 && write.body?.error?.code === DENIED, `script write as bob: ${write.status} ${short(write.body)}`);
        assert(readFileSync(join(scaffoldDir, 'actions', 'list.js'), 'utf-8') === source, 'the script changed after a refused write');
        const opWrite = await call(op, 'PUT', `/v1/admin/extensions/available/${name}/scripts/list`, { scriptContent: source });
        assert(opWrite.status === 200 && opWrite.body.data.saved === true, `script write as operator: ${opWrite.status} ${short(opWrite.body)}`);

        const action = await call(bob, 'POST', `/v1/admin/extensions/available/${name}/actions`, { id: 'ping' });
        assert(action.status === 403 && action.body?.error?.code === DENIED, `new action as bob: ${action.status} ${short(action.body)}`);
        assert(!existsSync(join(scaffoldDir, 'actions', 'ping.js')), 'a refused action wrote its script');
        const opAction = await call(op, 'POST', `/v1/admin/extensions/available/${name}/actions`, { id: 'ping' });
        assert(opAction.status === 200 && opAction.body.data.created === true, `new action as operator: ${opAction.status} ${short(opAction.body)}`);

        const reinstall = await call(bob, 'POST', `/v1/admin/extensions/available/${name}/reinstall`);
        assert(reinstall.status === 403 && reinstall.body?.error?.code === DENIED, `reinstall as bob: ${reinstall.status} ${short(reinstall.body)}`);
        const installed = await call(op, 'GET', `/v1/extensions/${name}`);
        assert(installed.status === 404, `the extension was installed after a refused reinstall: ${installed.status}`);
        const opReinstall = await call(op, 'POST', `/v1/admin/extensions/available/${name}/reinstall`);
        assert(opReinstall.status === 200 && opReinstall.body.data.reinstalled === false, `reinstall as operator: ${opReinstall.status} ${short(opReinstall.body)}`);
    } finally {
        if (scaffoldDir) rmSync(scaffoldDir, { recursive: true, force: true });
        if (scaffoldDir) rmSync(join(dirname(scaffoldDir), bobName), { recursive: true, force: true });
    }
});

await test('an app\'s search-engine block and approval are refused to its owner, who is not the operator', async () => {
    const file = `rf2-app-${STAMP}.html`;
    const pub = await call(bob, 'POST', '/v1/apps', {
        filename: file,
        content: Buffer.from('<!doctype html><title>Refusal app</title><body>Hello</body>', 'utf8').toString('base64'),
        description: 'Refusal app, published so the operator has something to moderate.',
        manifest: { name: 'Refusal app' },
    });
    assert(pub.status === 201, `publish: ${pub.status} ${short(pub.body)}`);
    const row = async () => {
        const l = await call(op, 'GET', '/v1/admin/apps');
        assert(l.status === 200, `apps as operator: ${l.status} ${short(l.body)}`);
        return (l.body.data.apps as any[]).find(a => a.filename === file);
    };

    const block = await call(bob, 'POST', `/v1/admin/apps/${enc(bob.name)}/${enc(file)}/seo-block`, { blocked: true, reason: 'self' });
    assert(block.status === 403 && block.body?.error?.code === DENIED, `block as bob: ${block.status} ${short(block.body)}`);
    assert((await row())?.operator_seo_blocked === false, 'the app was blocked after a refused block');
    const opBlock = await call(op, 'POST', `/v1/admin/apps/${enc(bob.name)}/${enc(file)}/seo-block`, { blocked: true, reason: 'Refusal suite' });
    assert(opBlock.status === 200 && (await row())?.operator_seo_blocked === true, `block as operator: ${opBlock.status} ${short(opBlock.body)}`);
    const lift = await call(op, 'POST', `/v1/admin/apps/${enc(bob.name)}/${enc(file)}/seo-block`, { blocked: false });
    assert(lift.status === 200, `lift as operator: ${lift.status}`);

    const mode = async (value: string) => {
        const r = await call(op, 'PUT', '/v1/admin/config', { changes: [{ path: 'apps.seo_mode', value }] });
        assert(r.status === 200, `apps.seo_mode ${value}: ${r.status} ${short(r.body)}`);
    };
    await mode('review');
    try {
        const before = JSON.stringify(await row());
        const approve = await call(bob, 'POST', `/v1/admin/apps/${enc(bob.name)}/${enc(file)}/seo-approve`, { approved: true });
        assert(approve.status === 403 && approve.body?.error?.code === DENIED, `approve as bob: ${approve.status} ${short(approve.body)}`);
        assert(JSON.stringify(await row()) === before, 'the app changed after a refused approval');
        const opApprove = await call(op, 'POST', `/v1/admin/apps/${enc(bob.name)}/${enc(file)}/seo-approve`, { approved: true });
        assert(opApprove.status === 200, `approve as operator: ${opApprove.status} ${short(opApprove.body)}`);
        assert(JSON.stringify(await row()) !== before, 'the operator\'s approval does not read back on the app row');
    } finally {
        await mode('owner');
    }
});

await test('the Consul export and import are refused to a non-operator', async () => {
    const exp = await call(bob, 'POST', '/v1/admin/consul/export');
    assert(exp.status === 403 && exp.body?.error?.code === DENIED, `export as bob: ${exp.status} ${short(exp.body)}`);
    const imp = await call(bob, 'POST', '/v1/admin/consul/import');
    assert(imp.status === 403 && imp.body?.error?.code === DENIED, `import as bob: ${imp.status} ${short(imp.body)}`);
    // The test node runs without Consul, so the operator's call passes the gate and stops at
    // CONSUL_DISABLED before it reads or writes anything.
    const opExp = await call(op, 'POST', '/v1/admin/consul/export');
    assert(opExp.status === 400 && opExp.body?.error?.code === 'CONSUL_DISABLED', `export as operator: ${opExp.status} ${short(opExp.body)}`);
    const opImp = await call(op, 'POST', '/v1/admin/consul/import');
    assert(opImp.status === 400 && opImp.body?.error?.code === 'CONSUL_DISABLED', `import as operator: ${opImp.status} ${short(opImp.body)}`);
});

await test('a trust advisory is refused to a non-operator, and none is stored', async () => {
    const count = async () => {
        const l = await call(op, 'GET', '/v1/admin/federation/trust-advisories');
        assert(l.status === 200, `advisories: ${l.status} ${short(l.body)}`);
        return l.body.data.total as number;
    };
    const before = await count();
    const advisory = { target_node: `rf2-node-${STAMP}`, advisory_type: 'warning', reason: 'Refusal suite' };
    const r = await call(bob, 'POST', '/v1/admin/federation/trust-advisory', advisory);
    assert(r.status === 403 && r.body?.error?.code === DENIED, `advisory as bob: ${r.status} ${short(r.body)}`);
    assert(await count() === before, 'an advisory was stored after a refused call');
    const o = await call(op, 'POST', '/v1/admin/federation/trust-advisory', advisory);
    assert(o.status === 201, `advisory as operator: ${o.status} ${short(o.body)}`);
    assert(await count() === before + 1, 'the operator\'s advisory is not listed');
});

await test('the home-feed backfill and the usage archive prune are refused to a non-operator', async () => {
    const events = async () => {
        const e = await call(bob, 'GET', '/v1/account/events?limit=200');
        assert(e.status === 200, `bob's events: ${e.status} ${short(e.body)}`);
        return (e.body.data.events as any[]).length;
    };
    const before = await events();
    const fill = await call(bob, 'POST', '/v1/admin/maintenance/backfill-home-feed', { owner: bob.name });
    assert(fill.status === 403 && fill.body?.error?.code === DENIED, `backfill as bob: ${fill.status} ${short(fill.body)}`);
    assert(await events() === before, 'bob\'s feed changed after a refused backfill');
    const opFill = await call(op, 'POST', '/v1/admin/maintenance/backfill-home-feed', { owner: bob.name });
    assert(opFill.status === 200 && opFill.body.data.owners === 1, `backfill as operator: ${opFill.status} ${short(opFill.body)}`);

    const prune = await call(bob, 'POST', '/v1/admin/usage/archive/prune', { before: '2999-01-01', confirm: true });
    assert(prune.status === 403 && prune.body?.error?.code === DENIED, `prune as bob: ${prune.status} ${short(prune.body)}`);
    // The operator prunes before a date no archived row on a test node can predate.
    const opPrune = await call(op, 'POST', '/v1/admin/usage/archive/prune', { before: '2000-01-01', confirm: true });
    assert(opPrune.status === 200, `prune as operator: ${opPrune.status} ${short(opPrune.body)}`);
});

await test('a peering request\'s delete is refused to a non-operator', async () => {
    const list = async () => {
        const l = await call(op, 'GET', '/v1/admin/peering/requests');
        assert(l.status === 200, `peering requests: ${l.status} ${short(l.body)}`);
        return JSON.stringify(l.body.data);
    };
    const before = await list();
    const id = `rf2-peer-${STAMP}`;
    const r = await call(bob, 'DELETE', `/v1/admin/peering/requests/${id}`);
    assert(r.status === 403 && r.body?.error?.code === DENIED, `delete as bob: ${r.status} ${short(r.body)}`);
    assert(await list() === before, 'the peering requests changed after a refused delete');
    // A peering request comes only from another node's signed introduction, which a single test node
    // cannot send itself; the operator's call on an unknown id passes the gate and answers NOT_FOUND.
    const o = await call(op, 'DELETE', `/v1/admin/peering/requests/${id}`);
    assert(o.status === 404 && o.body?.error?.code === 'NOT_FOUND', `delete as operator: ${o.status} ${short(o.body)}`);
});

await test('an organism\'s ownership read is refused to its own creator, who is not the operator', async () => {
    const made = await call(bob, 'POST', '/v1/organisms', { name: `Refusal org ${STAMP}`, type: 'team', join_policy: 'invite_only', visibility: 'private' });
    assert(made.status === 201, `organism: ${made.status} ${short(made.body)}`);
    const org = made.body.data.organism.id as string;
    const r = await call(bob, 'GET', `/v1/admin/organisms/${org}/ownership`);
    assert(r.status === 403 && r.body?.error?.code === DENIED, `ownership as bob: ${r.status} ${short(r.body)}`);
    const o = await call(op, 'GET', `/v1/admin/organisms/${org}/ownership`);
    assert(o.status === 200, `ownership as operator: ${o.status} ${short(o.body)}`);
});

finish();
