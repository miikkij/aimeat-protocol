/**
 * @file test/e2e-sandbox-demos.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sandbox demos (scripts/sandbox-demos/, `pnpm sandbox --demo`) run against the E2E
 *   node and leave what they promise a person, so a demo cannot go stale when the routes it calls
 *   change.
 *
 *   WHAT IS PROVEN. Three owners are made the way the sandbox makes them (the first is the operator),
 *   and every demo on the registry's list runs once. Then: the organism and the workspace exist; the
 *   five-step invoice approval is published and its runs stand where the demo says (one done with the
 *   payment step not taken by choice, one that stopped short, one waiting for the supervisor's answer);
 *   the reminder's AI step waits for its doer and the supervisor has a consent request; the draft is a
 *   draft; the hand-made group exists; SSO started off and the directory demo's own switch turned it
 *   on; the connection is bound to the organism and its three directory groups are read by an admin
 *   and not by a plain member. Then every demo runs a second time, and nothing was added: the same
 *   organisms for the operator, the same workflows and runs, the same members, groups and directory
 *   groups.
 *
 *   The posting proposal is an AI step on the second owner's account. The sandbox answers it from its
 *   model stand-in; here the second owner's AI settings point at the loopback provider stub
 *   (test/helpers/fake-ai-provider.ts), as e2e-workflows.ts does.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=sandbox-demos
 * @version-history
 *   2026-12-16 -- Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.0.0 -- 2026-12-05 -- Initial, with `pnpm sandbox --demo`.
 */
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { requireCleanSsoState } from './helpers/sso-state.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { SANDBOX_DEMOS, demosNamed } from '../scripts/sandbox-demos/registry.js';
import type { DemoOwner, DemoResult } from '../scripts/sandbox-demos/client.js';
import { APPROVAL, DRAFT, GROUP_ID, GROUP_NAME, ORG_NAME, REMINDER, WS_NAME } from '../scripts/sandbox-demos/team-workflows.js';
import { CONNECTION, GROUPS } from '../scripts/sandbox-demos/directory-groups.js';

import { BASE, assert, expectRefusal, finish, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);

const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 2000);

async function get(who: DemoOwner, path: string): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${who.token}` } });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function send(who: DemoOwner, method: string, path: string, body: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${who.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
}

let owners: DemoOwner[] = [];
let lead: DemoOwner, kp: DemoOwner, eh: DemoOwner;
let provider: FakeAiProvider | null = null;
const results: Record<string, DemoResult> = {};
const logs: Record<string, string[]> = {};

async function runAll(round: string): Promise<void> {
    for (const demo of SANDBOX_DEMOS) {
        const lines: string[] = [];
        results[demo.name] = await demo.run({ baseUrl: BASE, owners, log: line => lines.push(line) });
        logs[`${round}:${demo.name}`] = lines;
    }
}

/** Everything the second run must leave as the first one did. */
async function snapshot(org: string, ws: string): Promise<Record<string, unknown>> {
    const q = `organism=${org}&ws=${ws}`;
    const orgs = (await get(lead, `/v1/organisms?member=${lead.name}`)).body.data.organisms.map((o: any) => `${o.name}/${o.id}`).sort();
    const wfs = (await get(lead, `/v1/workflows?${q}`)).body.data.workflows.map((w: any) => `${w.id}:${w.installed?.version ?? '-'}:${w.draft?.version ?? '-'}`).sort();
    const runs: Record<string, string[]> = {};
    for (const id of [APPROVAL, REMINDER]) runs[id] = (await get(lead, `/v1/workflows/${id}/runs?${q}`)).body.data.runs.map((r: any) => r.runId).sort();
    const members = (await get(lead, `/v1/organisms/${org}/members`)).body.data.members.map((m: any) => m.ghii).sort();
    const spaces = (await get(lead, `/v1/organisms/${org}/workspaces`)).body.data.workspaces.map((w: any) => w.id).sort();
    const groups = (await get(lead, `/v1/organisms/${org}/groups`)).body.data;
    const agents = [...(await get(lead, '/v1/agents')).body.data.agents, ...(await get(kp, '/v1/agents')).body.data.agents].map((a: any) => a.gaii).sort();
    const connections = (await get(lead, '/v1/admin/sso/connections')).body.data.connections.map((c: any) => `${c.id}:${c.organism_id}`).sort();
    return {
        orgs, wfs, runs, members, spaces, agents, connections,
        groups: groups.groups.map((g: any) => `${g.id}:${[...g.members].sort().join(',')}`).sort(),
        directory: groups.directory.groups.map((g: any) => `${g.id}:${g.name}:${g.members_now}`).sort(),
    };
}

console.log('\n=== The sandbox demos, run against this node twice ===\n');

await test('setup: three owners as the sandbox makes them (the first is the operator), SSO off, the second owner\'s AI on a stub', async () => {
    const op = await setupOperator(BASE, ADMIN_PW, `sdop${STAMP}`);
    const second = await registerOwner(BASE, `sdkp${STAMP}`);
    const member = await registerOwner(BASE, `sdeh${STAMP}`);
    owners = [op, second, member].map(o => ({ name: o.name, token: o.token }));
    [lead, kp, eh] = owners as [DemoOwner, DemoOwner, DemoOwner];
    await requireCleanSsoState(BASE, lead.token);
    const sso = await get(lead, '/v1/admin/sso/connections');
    assert(sso.status === 200 && sso.body.data.node.enabled === false, `SSO at the start: ${sso.status} ${short(sso.body?.data?.node)}`);
    provider = await startFakeAiProvider(0);
    provider.setDefault('chat', chatJson('4000 Ostot'));
    const ai = await send(kp, 'POST', '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: 'stub/demo-model', daily_budget_usd: 5 } });
    assert(ai.body?.ok === true, `the second owner's AI settings: ${ai.status} ${short(ai.body?.error)}`);
});

await test('the registry: every demo is reachable by name and by "all", and an unknown name is null', async () => {
    assert(SANDBOX_DEMOS.map(d => d.name).join(',') === 'team-workflows,directory-groups', `the list: ${SANDBOX_DEMOS.map(d => d.name)}`);
    assert(demosNamed('all')?.length === SANDBOX_DEMOS.length && demosNamed('directory-groups')?.[0]?.name === 'directory-groups', 'by name');
    assert(demosNamed('nothing-like-it') === null, 'an unknown name');
});

await test('the first run of every demo finishes', async () => {
    await runAll('first');
    assert(results['team-workflows']?.ids.organism && results['directory-groups']?.ids.organism === results['team-workflows'].ids.organism,
        `the two demos' organism: ${short(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.ids])))}`);
    for (const r of Object.values(results)) assert(r.open.length > 0 && r.open.every(l => l.url.startsWith(BASE) && l.signIn), `the addresses: ${short(r.open)}`);
});

const team = () => results['team-workflows']!.ids;
const q = () => `organism=${team().organism}&ws=${team().ws}`;

await test('the organism and its workspace exist under the operator', async () => {
    const orgs = (await get(lead, `/v1/organisms?member=${lead.name}`)).body.data.organisms;
    const org = orgs.find((o: any) => o.id === team().organism);
    assert(org?.name === ORG_NAME && org.createdBy === lead.name, `the organism: ${short(org)}`);
    const spaces = (await get(lead, `/v1/organisms/${team().organism}/workspaces`)).body.data.workspaces;
    assert(spaces.some((w: any) => w.id === team().ws && w.name === WS_NAME), `the workspace: ${short(spaces)}`);
    const members = (await get(lead, `/v1/organisms/${team().organism}/members`)).body.data.members.map((m: any) => m.ghii);
    assert(members.includes(kp.name) && members.includes(eh.name), `the members: ${short(members)}`);
});

await test('the five-step approval is published, and its runs stand where the demo says', async () => {
    const wf = await get(lead, `/v1/workflows/${APPROVAL}?${q()}`);
    assert(wf.status === 200 && wf.body.data.installed?.version >= 1 && wf.body.data.def.steps.length === 5, `the approval: ${wf.status} ${short(wf.body.data?.installed)}`);
    const run = async (id: string) => (await get(lead, `/v1/workflows/${APPROVAL}/runs/${id}?${q()}`)).body.data;
    const done = await run(team().done!);
    assert(done.status === 'done' && done.steps.maksuun.state === 'not-taken' && done.steps.korjaa.state === 'green', `the done run: ${done.status} ${short(done.steps)}`);
    const partial = await run(team().partial!);
    assert(partial.status === 'partial' && partial.steps.maksuun.state === 'output-red' && partial.steps.korjaa.state === 'not-taken', `the run that stopped short: ${partial.status} ${short(partial.steps)}`);
    const waiting = await run(team().waiting!);
    assert(waiting.steps.hyvaksynta.state === 'waiting-human' && waiting.steps.hyvaksynta.human.to.includes(eh.name), `the run waiting for the supervisor: ${short(waiting.steps.hyvaksynta)}`);
    assert([done, partial, waiting].every(r => r.steps.tilioi.state === 'green'), 'the posting proposal ran on the second owner\'s account');
    const asked = (await get(eh, '/v1/workflows/pending-inputs')).body.data.inputs;
    assert(asked.some((i: any) => i.runId === team().waiting), `the supervisor's questions: ${short(asked)}`);
});

await test('the reminder waits for its doer, and the supervisor has a consent request', async () => {
    const run = (await get(lead, `/v1/workflows/${REMINDER}/runs/${team().waitingDoer}?${q()}`)).body.data;
    assert(run.steps.kokoa.state === 'waiting-doer' && run.steps.kokoa.waitingDoer?.owner === eh.name, `the reminder's run: ${short(run.steps.kokoa)}`);
    const consents = (await get(eh, '/v1/workflows/consents')).body.data.consents;
    assert(consents.some((c: any) => c.organism === team().organism && c.workflow === REMINDER && c.step === 'kokoa' && c.state === 'waiting'), `the supervisor's consents: ${short(consents)}`);
});

await test('the draft is a draft, and the hand-made group exists', async () => {
    const d = await get(kp, `/v1/workflows/${DRAFT}?${q()}`);
    assert(d.status === 200 && d.body.data.installed === null && d.body.data.draft?.by === kp.name, `the draft: ${d.status} ${short(d.body.data)}`);
    const groups = (await get(lead, `/v1/organisms/${team().organism}/groups`)).body.data.groups;
    const g = groups.find((x: any) => x.id === GROUP_ID);
    assert(g?.name === GROUP_NAME && [...g.members].sort().join(',') === [kp.name, eh.name].sort().join(','), `the hand-made group: ${short(groups)}`);
});

await test('the directory demo turned SSO on itself and said so; the connection is bound to the organism', async () => {
    assert(logs['first:directory-groups']!.some(l => /turned sso\.enabled on/.test(l)), `its log: ${short(logs['first:directory-groups'])}`);
    const sso = (await get(lead, '/v1/admin/sso/connections')).body.data;
    assert(sso.node.enabled === true, `SSO after the demo: ${short(sso.node)}`);
    const c = sso.connections.find((x: any) => x.id === CONNECTION.id);
    assert(c?.organism_id === team().organism && c.scim_token_configured === true, `the connection: ${short(c)}`);
});

await test('the three directory groups are read by an admin and not by a plain member', async () => {
    const admin = (await get(lead, `/v1/organisms/${team().organism}/groups`)).body.data.directory;
    assert(admin?.connected === true && admin.connection_name === CONNECTION.name, `the directory part: ${short(admin)}`);
    const want = GROUPS.map(([name, people]) => `${name}:${people.length}`).sort().join(',');
    const have = admin.groups.map((g: any) => `${g.name}:${g.members_now}`).sort().join(',');
    assert(have === want, `the directory groups: ${have} (wanted ${want})`);
    const member = await get(eh, `/v1/organisms/${team().organism}/groups`);
    assert(member.status === 200 && member.body.data.directory === undefined && !JSON.stringify(member.body).includes('"Hallitus"'), `a plain member's read: ${short(member.body)}`);
});

await test('an owner outside the demo organism reads none of it, and no SSO connection', async () => {
    const outsider = await registerOwner(BASE, `sdout${STAMP}`);
    const who: DemoOwner = { name: outsider.name, token: outsider.token };
    const groups = await get(who, `/v1/organisms/${team().organism}/groups`);
    expectRefusal(groups, 403, 'ACCESS_DENIED');
    const sso = await get(who, '/v1/admin/sso/connections');
    expectRefusal(sso, 403);
});

let before: Record<string, unknown> = {};
await test('a second run of every demo adds nothing', async () => {
    before = await snapshot(team().organism!, team().ws!);
    const firstIds = JSON.stringify(team());
    await runAll('second');
    assert(JSON.stringify(team()) === firstIds, `the ids the second run returned: ${short(team())} against ${firstIds}`);
    const after = await snapshot(team().organism!, team().ws!);
    for (const k of Object.keys(before)) assert(sameJson(after[k], before[k]), `${k} changed: ${short(before[k])} -> ${short(after[k])}`);
    assert(!logs['second:directory-groups']!.some(l => /turned sso\.enabled on/.test(l)) && logs['second:directory-groups']!.some(l => /sso\.enabled is on already/.test(l)), `the second log: ${short(logs['second:directory-groups'])}`);
    assert(!logs['second:team-workflows']!.some(l => /^(made|added|gave|sent|saved|started)/.test(l)), `the second run made something: ${short(logs['second:team-workflows'])}`);
});

await test('clean-up: the connection removed, SSO off, the stub closed', async () => {
    const del = await send(lead, 'DELETE', `/v1/admin/sso/connections/${CONNECTION.id}`, {});
    assert(del.status === 200, `delete the connection: ${del.status} ${short(del.body)}`);
    const off = await send(lead, 'PUT', '/v1/admin/config', { changes: [{ path: 'sso.enabled', value: false }] });
    assert(off.status === 200, `SSO off: ${off.status}`);
    await provider?.close();
});

finish();
