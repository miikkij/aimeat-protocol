/**
 * @file test/e2e-workflows-team-mcp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace workflow and an organism's groups over the node MCP, each followed to the
 *   reader who needs it (Rule 2b):
 *   - a manager's agent publishes over aimeat_workflow_publish, and the member the step names reads the
 *     waiting step on GET /v1/workflows/consents;
 *   - that member's agent declines over aimeat_workflow_consent_set, and the member, the manager's page
 *     and the agent read it declined;
 *   - an admin's agent saves a group over aimeat_organism_group_save, a member reads it on GET
 *     /v1/organisms/:id/groups, and a deleted group is gone.
 *
 *   THE REFUSALS: a member's agent is refused the publish (MANAGER_REQUIRED) and nothing is installed;
 *   a member's agent is refused a group save (ACCESS_DENIED), a non-member is refused in a group
 *   (NOT_MEMBER), and no group is stored by either.
 *
 *   The publishing agent holds the step's own permissions (ai:use, memory:read, memory:read-as-owner):
 *   a step does what its own endpoint does, so publishing it costs the same permission.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workflows-team-mcp
 * @version-history
 *   2026-12-25 — The outsider meets the private organism as a missing one, 404 (consumer accounts phase 1, row 7).
 *   2026-12-14 — Initial, moved out of e2e-workflows-team.ts, which crossed the 800-line limit (Rule 2b, stub
 *     scan round 2 B3, B18, B26).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 1500);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };   // creates the organism and the workspace: a manager
let B: Who = { name: '', token: '' };   // a member with the contributor role
let C: Who = { name: '', token: '' };   // outside the organism
let orgId = '';
let ws = '';
let managerMcp: McpSession;
let memberMcp: McpSession;

const q = (): string => `organism=${orgId}&ws=${ws}`;
const get = (who: Who, path: string) => json(path, { headers: bearer(who.token) });
const post = (who: Who, path: string, body: unknown = {}) => json(path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const consentOf = async (who: Who, workflow: string) =>
    ((await get(who, '/v1/workflows/consents')).body.data.consents as any[]).find(c => c.workflow === workflow && c.step === 'tarkista');
const groupsAs = async (who: Who) => (await get(who, `/v1/organisms/${orgId}/groups`)).body.data.groups as any[];

/** One ai step, done by the member B. */
const checkDef = () => ({
    title: { en_US: 'Posting check' }, description: { en_US: 'A model checks a posting' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', maxCostUsd: 0.5,
    steps: [{
        id: 'tarkista', by: { owner: B.name }, description: { en_US: 'Check the posting' }, required_to_function: 'none', timeout_min: 5,
        action: { kind: 'ai', prompt: 'Is account 4000 right for an electricity invoice? Answer yes or no.', result_to_key: `organism.${orgId}.w.${ws}.laskut.mc-{run}` },
    }],
});

console.log('\n=== A workspace workflow and the organism\'s groups over the node MCP ===\n');

await test('setup: a manager, a contributor member and an outsider; an organism with one workspace; each person\'s agent', async () => {
    const a = await registerOwner(BASE, `twma${STAMP}`);
    const b = await registerOwner(BASE, `twmb${STAMP}`);
    const c = await registerOwner(BASE, `twmc${STAMP}`);
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token }; C = { name: c.name, token: c.token };
    const org = await post(A, '/v1/organisms', { name: `twm-${STAMP}`, description: 'team workflows over MCP', type: 'team', visibility: 'private' });
    assert(org.status === 201, `organism ${org.status}: ${short(org.body)}`);
    orgId = org.body.data.organism.id;
    const w = await post(A, `/v1/organisms/${orgId}/workspaces`, {
        name: 'Ostolaskut',
        manifest: { objectTypes: [{ name: 'lasku', schemaRef: 'schema:laskut@1', namespace: 'laskut', backing: 'memory', writeRole: 'member', mode: 'records' }] },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    const add = await post(A, `/v1/organisms/${orgId}/members`, { ghii: B.name });
    assert(add.status === 201, `add member ${add.status}: ${short(add.body)}`);
    const grant = await post(A, `/v1/organisms/${orgId}/workspace-access/grant`, { ws, grantee: B.name, role: 'contributor' });
    assert(grant.status === 200, `grant ${grant.status}: ${short(grant.body)}`);
    const saved = await json(`/v1/workflows/mcp-julkaisu?${q()}`, { method: 'PUT', headers: bearer(A.token), body: JSON.stringify(checkDef()) });
    assert(saved.status === 200, `save the draft ${saved.status}: ${short(saved.body)}`);
    const words = ['workflow:read', 'workflow:write', 'ai:use', 'memory:read', 'memory:read-as-owner', 'organism:read', 'organism:write'];
    managerMcp = await openSession(BASE, (await makeAgent(BASE, A, words)).token, 'twm-manager');
    memberMcp = await openSession(BASE, (await makeAgent(BASE, B, words)).token, 'twm-member');
});

await test('a member\'s agent is refused the publish, and nothing is installed', async () => {
    const where = { organism_id: orgId, ws };
    const pub = await callTool(memberMcp, 'aimeat_workflow_publish', { id: 'mcp-julkaisu', ...where });
    assert(pub.isError && pub.offered && pub.text.startsWith('MANAGER_REQUIRED: '), `the member's agent published: ${pub.text.slice(0, 200)}`);
    const read = await get(A, `/v1/workflows/mcp-julkaisu?${q()}`);
    assert(read.status === 200 && read.body.data.installed === null, `something was installed: ${short(read.body.data?.installed)}`);
    assert(!(await consentOf(B, 'mcp-julkaisu')), 'and the member was asked nothing');
});

await test('a manager\'s agent publishes over MCP and the doer reads the waiting step; the doer\'s agent declines it over MCP and the doer reads it declined', async () => {
    const where = { organism_id: orgId, ws };
    const pub = await callTool(managerMcp, 'aimeat_workflow_publish', { id: 'mcp-julkaisu', ...where });
    assert(!pub.isError && pub.data.version === 1 && pub.data.organism === orgId && pub.data.ws === ws, `the manager's agent's publish: ${pub.text.slice(0, 300)}`);
    assert(pub.data.consents?.[0]?.step === 'tarkista' && pub.data.consents[0].owner === B.name && pub.data.consents[0].state === 'waiting',
        `the publish asks the doer: ${short(pub.data.consents)}`);
    const installed = await get(A, `/v1/workflows/mcp-julkaisu?${q()}`);
    assert(installed.status === 200 && installed.body.data.installed?.version === 1, `the installed copy: ${short(installed.body.data?.installed)}`);
    const row = await consentOf(B, 'mcp-julkaisu');
    assert(row?.state === 'waiting' && row.kind === 'ai', `the doer's own list after the MCP publish: ${short(row)}`);

    const no = await callTool(memberMcp, 'aimeat_workflow_consent_set', { id: 'mcp-julkaisu', step_id: 'tarkista', decision: 'decline', ...where });
    assert(!no.isError && no.data.state === 'declined', `the doer's agent's decline: ${no.text.slice(0, 200)}`);
    assert((await consentOf(B, 'mcp-julkaisu'))?.state === 'declined', 'the doer reads the step declined');
    const doers = (await get(A, `/v1/workflows/mcp-julkaisu?${q()}`)).body.data.doers;
    assert(doers.find((d: any) => d.step === 'tarkista')?.consent === 'declined', `the manager's page reads it declined: ${short(doers)}`);
    const overMcp = await callTool(memberMcp, 'aimeat_workflow_consents', {});
    assert(overMcp.data.consents.some((c: any) => c.workflow === 'mcp-julkaisu' && c.state === 'declined'), `the doer's agent reads it declined: ${short(overMcp.data)}`);
});

await test('an admin\'s agent saves a group and a member reads it; a member\'s agent and a non-member are refused, and nothing is stored; a deleted group is gone', async () => {
    const save = await callTool(managerMcp, 'aimeat_organism_group_save', { organism_id: orgId, group_id: 'hyvaksyjat', name: 'Approvers', members: [B.name] });
    assert(!save.isError && save.data.created === true, `the agent's save: ${save.text.slice(0, 200)}`);
    const stored = (await groupsAs(B)).find(g => g.id === 'hyvaksyjat');
    assert(stored?.name === 'Approvers' && short(stored.members) === short([B.name]) && stored.updatedBy === A.name, `the member reads the group the agent saved: ${short(stored)}`);

    const refused = await callTool(memberMcp, 'aimeat_organism_group_save', { organism_id: orgId, group_id: 'oma', name: 'Mine', members: [B.name] });
    assert(refused.isError && refused.text.startsWith('ACCESS_DENIED: '), `a member's agent saved a group: ${refused.text.slice(0, 200)}`);
    const outsider = await callTool(managerMcp, 'aimeat_organism_group_save', { organism_id: orgId, group_id: 'huono', name: 'Bad', members: [C.name] });
    assert(outsider.isError && outsider.text.startsWith('NOT_MEMBER: '), `a non-member through the agent: ${outsider.text.slice(0, 200)}`);
    const ids = (await groupsAs(A)).map(g => g.id);
    assert(!ids.includes('oma') && !ids.includes('huono'), `a refused save stored a group: ${short(ids)}`);
    const outsiderRead = await get(C, `/v1/organisms/${orgId}/groups`);
    assert(outsiderRead.status === 404, `the outsider read the groups: ${outsiderRead.status}`);

    const del = await callTool(managerMcp, 'aimeat_organism_group_delete', { organism_id: orgId, group_id: 'hyvaksyjat' });
    assert(!del.isError && del.data.deleted === 'hyvaksyjat', `the agent's delete: ${del.text.slice(0, 200)}`);
    assert(!(await groupsAs(B)).some(g => g.id === 'hyvaksyjat'), 'the deleted group is gone for the member');
});

await json(`/v1/organisms/${orgId}`, { method: 'DELETE', headers: bearer(A.token) }).catch(() => undefined);
finish();
