/**
 * @file test/e2e-organism-meta-copies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which copy of an organism's record counts, end to end. A record in an organism's key
 *   space is held by the identity that wrote it, so an admin can store a copy of the team record, the
 *   onboarding record, the README or the workspace registry. These tests hold that the reader takes
 *   the copy that counts, that a role change does not lose what the person set, and that a member
 *   who may not read a workspace learns nothing of it from its side routes.
 *   The cast: Z leads (its name sorts last, so on SQLite its copies come after the admin's), A0 is an
 *   admin (its name sorts first), C is a member who may not read the workspace, D is a member with a
 *   contributor grant.
 *   Findings: secaudit2026nov23 round "Tiimin tietuekopiot" items 5 to 9; unit review 2026-12-10
 *   F-d00271e76b, F-52703ee65b, F-b0c9c9fdcd, F-c0e2f94177, F-dffed8c1b9, F-354ee6fded.
 * @structure t01..t15 in order (t05b and t05c after t05); each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=organism-meta-copies
 * @version-history
 *   v1.2.0 — 2026-12-26 — t05b and t05c: the lead's agent writes the team record itself, by POST and
 *     PATCH; a write that turns the approval gate off waits for a lead, every other one lands
 *     (security review portion 80).
 *   v1.1.0 — 2026-12-13 — t15 (F-3d481db4d2): a demoted admin's own copy of the organism manifest
 *     does not open the organism-level read; the admin before the demotion and the lead still read it.
 *   v1.0.0 — 2026-12-11 — Initial (wish-tietoturvakierros-tietuekopiot-poistetun-p-sy-ja-ty-tilan-me).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
console.log('\n=== Organism record copies E2E ===\n');

let lead!: RegisteredOwner, admin!: RegisteredOwner, carol!: RegisteredOwner, dave!: RegisteredOwner;
let teamId = '', orgId = '', wsId = '';
const memoryWrite = (who: RegisteredOwner, key: string, value: unknown) =>
    json('/v1/memory', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ key, value, visibility: 'private' }) });
const ownCopy = (who: RegisteredOwner, key: string) => json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(who.token) });
const teamStatus = async (who: RegisteredOwner, id = teamId) =>
    (await json(`/v1/teams/status?organism_id=${id}`, { headers: auth(who.token) })).body.data?.teams?.[0];
/** Invite `who` into `org` with `role`, and accept as them. */
async function bringIn(org: string, by: RegisteredOwner, who: RegisteredOwner, role: 'admin' | 'member'): Promise<void> {
    const inv = await json(`/v1/organisms/${org}/members`, { method: 'POST', headers: auth(by.token), body: JSON.stringify({ ghii: who.name, role }) });
    assert(inv.status === 201, `invite ${who.name}: ${inv.status} ${JSON.stringify(inv.body.error ?? '')}`);
    const acc = await json(`/v1/organisms/${org}/invitations/accept`, { method: 'POST', headers: auth(who.token), body: '{}' });
    assert(acc.status === 200, `accept ${who.name}: ${acc.status} ${JSON.stringify(acc.body.error ?? '')}`);
}

await test('t01 setup: a team led by Z with A0 as its admin', async () => {
    lead = await registerOwner(BASE, `zmcl${stamp}`);
    admin = await registerOwner(BASE, `a0mca${stamp}`);
    carol = await registerOwner(BASE, `mmcc${stamp}`);
    dave = await registerOwner(BASE, `mmcd${stamp}`);
    const made = await json('/v1/teams/setup', { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ dry_run: false, teams: [{ name: `Tiimi ${stamp}`, language: 'fi' }] }) });
    assert(made.status === 201, `team ${made.status} ${JSON.stringify(made.body.error ?? '')}`);
    teamId = made.body.data.teams[0].organism_id;
    await bringIn(teamId, lead, admin, 'admin');
    const st = await teamStatus(lead);
    assert(st?.approval_gate === true, `a new team has the gate on: ${JSON.stringify(st?.approval_gate)}`);
});

await test('t02 an admin\'s copy of the team record decides nothing (item 5)', async () => {
    const now = new Date().toISOString();
    const forged = await memoryWrite(admin, `organism.${teamId}.meta.team`, {
        type: 'aimeat.team/v1', names: { fi: `Väärennös ${stamp}` }, language: 'fi', kind: 'team',
        workspaces: { shared: 'ws-x', decisions: 'ws-y', waiting: 'ws-z' }, leadsPending: [], approvalGate: false,
        createdBy: admin.name, createdAt: now, updatedAt: now,
    });
    assert(forged.status === 201, `the admin may write the meta namespace: ${forged.status} ${JSON.stringify(forged.body.error ?? '')}`);
    const st = await teamStatus(lead);
    assert(st?.approval_gate === true, `the gate is the owner's: ${JSON.stringify(st?.approval_gate)}`);
    assert(!JSON.stringify(st).includes('Väärennös'), 'the forged name is not the team\'s');
});

await test('t02b in an organism that is not a team, an admin\'s team record makes nobody an owner', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ name: `Projekti ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
    const plain = (o.body.data.organism?.id ?? o.body.data.id) as string;
    await bringIn(plain, lead, admin, 'admin');
    const inv = await json(`/v1/organisms/${plain}/invitations`, { method: 'POST', headers: auth(admin.token), body: JSON.stringify({ invitee: dave.name, role: 'member' }) });
    assert(inv.status === 201, `the admin invites: ${inv.status} ${JSON.stringify(inv.body.error ?? '')}`);
    const membershipId = inv.body.data?.membership?.id ?? inv.body.data?.id ?? inv.body.data?.invitation?.id;
    assert(typeof membershipId === 'string', `membership id: ${JSON.stringify(inv.body.data)}`);
    const now = new Date().toISOString();
    const forged = await memoryWrite(admin, `organism.${plain}.meta.team`, {
        type: 'aimeat.team/v1', names: { fi: 'x' }, language: 'fi', kind: 'team', workspaces: { shared: 'a', decisions: 'b', waiting: 'c' },
        leadsPending: [{ invitation: `name:${membershipId}`, who: dave.name }], createdBy: admin.name, createdAt: now, updatedAt: now,
    });
    assert(forged.status === 201, `forged ${forged.status}`);
    const acc = await json(`/v1/organisms/${plain}/invitations/accept`, { method: 'POST', headers: auth(dave.token), body: '{}' });
    assert(acc.status === 200, `accept ${acc.status}`);
    const org = await json(`/v1/organisms/${plain}`, { headers: auth(lead.token) });
    const owners: string[] = org.body.data?.owners ?? org.body.data?.organism?.owners ?? [];
    assert(!owners.includes(dave.name), `the admin's record made an owner: ${JSON.stringify(owners)}`);
});

await test('t03 an admin\'s copy of the onboarding record proves nobody\'s onboarding (item 6)', async () => {
    const forged = await memoryWrite(admin, `organism.${teamId}.meta.ai-literacy`, { entries: [{ account: lead.name, at: new Date().toISOString(), skill: null, skill_version: null }] });
    assert(forged.status === 201, `write ${forged.status}`);
    const st = await teamStatus(lead);
    assert(st?.ai_onboarding?.you === null && st.ai_onboarding.done === 0, `onboarding from the forged copy: ${JSON.stringify(st?.ai_onboarding)}`);
});

let gateApproval = '';
await test('t04 the lead\'s agent asks to turn the gate off: it waits for a lead and the gate stays on (item 7)', async () => {
    const agent = await makeAgent(BASE, lead, ['organism:read', 'organism:write', 'memory:read', 'memory:write']);
    const ask = () => json('/v1/teams/setup', { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ dry_run: false, teams: [{ organism_id: teamId, approval_gate: false }] }) });
    const first = await ask();
    const held = first.body.data?.teams?.[0]?.changes?.approval_gate_held;
    assert(first.status === 201 && held?.status === 'pending' && held.approval_id, `held: ${first.status} ${JSON.stringify(first.body.data?.teams?.[0]?.changes ?? first.body.error)}`);
    gateApproval = held.approval_id;
    assert((await teamStatus(lead))?.approval_gate === true, 'the gate is still on');
    // The same agent writing its own copy of the team record decides nothing either.
    const now = new Date().toISOString();
    const own = await memoryWrite({ name: lead.name, token: agent.token } as RegisteredOwner, `organism.${teamId}.meta.team`, {
        type: 'aimeat.team/v1', names: { fi: 'x' }, language: 'fi', kind: 'team', workspaces: { shared: 'a', decisions: 'b', waiting: 'c' },
        leadsPending: [], approvalGate: false, createdBy: lead.name, createdAt: now, updatedAt: now,
    });
    assert(own.status === 201, `the agent's copy: ${own.status} ${JSON.stringify(own.body.error ?? '')}`);
    assert((await teamStatus(lead))?.approval_gate === true, 'the agent\'s own copy turned the gate off');
    const byAdmin = await json(`/v1/organisms/${teamId}/approvals/${gateApproval}`, { method: 'POST', headers: auth(admin.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(byAdmin.status === 403, `an admin who is not a lead approves the gate off: ${byAdmin.status}`);
    const dec =await json(`/v1/organisms/${teamId}/approvals/${gateApproval}`, { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(dec.status === 200, `approve ${dec.status} ${JSON.stringify(dec.body.error ?? '')}`);
    const again = await ask();
    assert(again.status === 201 && again.body.data.teams[0].changes.approval_gate === false, `after approval: ${JSON.stringify(again.body.data?.teams?.[0]?.changes)}`);
    assert((await teamStatus(lead))?.approval_gate === false, 'the gate is off after the lead approved');
});

await test('t05 the lead in person turns the gate on and off at once', async () => {
    for (const on of [true, false, true]) {
        const r = await json('/v1/teams/setup', { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ dry_run: false, teams: [{ organism_id: teamId, approval_gate: on }] }) });
        assert(r.status === 201 && !r.body.data.teams[0].changes.approval_gate_held, `in person ${on}: ${JSON.stringify(r.body.data?.teams?.[0]?.changes)}`);
        assert((await teamStatus(lead))?.approval_gate === on, `gate ${on}`);
    }
});

await test('t05b the lead\'s agent writes the team record with the gate off: it waits for a lead whichever way it is written', async () => {
    const key = `organism.${teamId}.meta.team`;
    const path = `/v1/memory/${encodeURIComponent(key)}`;
    const agent = await makeAgent(BASE, lead, ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:write-as-owner', 'memory:read-as-owner']);
    const stored = async () => (await ownCopy(lead, key)).body.data as { value: Record<string, unknown>; version: number };
    const before = await stored();
    const off = { ...before.value, approvalGate: false };
    const send = (method: string, at: string, body: Record<string, unknown>) => json(at, { method, headers: auth(agent.token), body: JSON.stringify(body) });
    const asks: [string, () => ReturnType<typeof send>][] = [
        ['POST', () => send('POST', '/v1/memory', { key, value: off, visibility: 'private', owner_scope: true })],
        ['PATCH', () => send('PATCH', path, { patch: { approvalGate: false }, owner_scope: true })],
        ['POST of a value that is no team record', () => send('POST', '/v1/memory', { key, value: { note: 'x' }, visibility: 'private', owner_scope: true })],
        ['PATCH with a lifetime', () => send('PATCH', path, { patch: {}, ttl_hours: 1, owner_scope: true })],
    ];
    const approvals = new Set<string>();
    for (const [how, ask] of asks) {
        const r = await ask();
        assert(r.status === 403 && r.body.error?.code === 'TEAM_APPROVAL_REQUIRED', `${how}: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
        approvals.add(String(r.body.error?.details?.approval_id));
        assert((await teamStatus(lead))?.approval_gate === true, `${how}: the gate is still on`);
    }
    assert(approvals.size === 1, `one approval for one change, however it is asked: ${[...approvals].join(', ')}`);
    // PUT finds the copies the account's agents hold (t04 left one), never the lead's own record.
    const put = await send('PUT', `${path}?owner_scope=true`, { value: off, version: before.version });
    assert(put.status === 409 && put.body.error?.code === 'VERSION_CONFLICT', `PUT: ${put.status} ${JSON.stringify(put.body.error ?? put.body.data)}`);
    assert((await stored()).version === before.version, 'a held write stored nothing');
    // The same agent keeps every other change of the record.
    const other = await send('PATCH', path, { patch: { descriptionByLang: { fi: `Kuvaus ${stamp}` } }, owner_scope: true });
    assert(other.status === 200, `a change that leaves the gate on: ${other.status} ${JSON.stringify(other.body.error ?? '')}`);
    assert((await teamStatus(lead))?.approval_gate === true, 'the gate is on after it');
    // A lead approves, and the same call then turns it off.
    const [id] = [...approvals];
    const dec = await json(`/v1/organisms/${teamId}/approvals/${id}`, { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(dec.status === 200, `approve ${dec.status} ${JSON.stringify(dec.body.error ?? '')}`);
    const again = await send('PATCH', path, { patch: { approvalGate: false }, owner_scope: true });
    assert(again.status === 200, `after the approval: ${again.status} ${JSON.stringify(again.body.error ?? '')}`);
    assert((await teamStatus(lead))?.approval_gate === false, 'the gate is off after the lead approved');
});

await test('t05c the lead in person writes the same record at once, the gate on and off', async () => {
    const path = `/v1/memory/${encodeURIComponent(`organism.${teamId}.meta.team`)}`;
    for (const on of [true, false, true]) {
        const r = await json(path, { method: 'PATCH', headers: auth(lead.token), body: JSON.stringify({ patch: { approvalGate: on } }) });
        assert(r.status === 200, `in person ${on}: ${r.status} ${JSON.stringify(r.body.error ?? '')}`);
        assert((await teamStatus(lead))?.approval_gate === on, `gate ${on}`);
    }
});

await test('t06 an owner change keeps the team: the previous owner\'s copy goes to the organism (Jouni, 2026-12-11)', async () => {
    const made = await json('/v1/teams/setup', { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ dry_run: false, teams: [{ name: `Toinen ${stamp}`, language: 'fi' }] }) });
    const second = made.body.data.teams[0].organism_id as string;
    await bringIn(second, lead, carol, 'member');
    const add = await json(`/v1/organisms/${second}/owners`, { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ ghii: carol.name }) });
    assert(add.status === 200, `add owner ${add.status} ${JSON.stringify(add.body.error ?? '')}`);
    const drop = await json(`/v1/organisms/${second}/owners/${lead.name}`, { method: 'DELETE', headers: auth(carol.token) });
    assert(drop.status === 200, `remove owner ${drop.status} ${JSON.stringify(drop.body.error ?? '')}`);
    const st = await teamStatus(carol, second);
    assert(st && st.approval_gate === true, `still a team with its gate: ${JSON.stringify(st ?? null)}`);
    assert((await ownCopy(lead, `organism.${second}.meta.team`)).status === 404, 'the previous owner no longer holds the team record');
});

await test('t07 setup: an organism by Z, A0 its admin, C and D members, a workspace C may not read', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ name: `Kopiot ${stamp}`, type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `organism ${o.status}`);
    orgId = o.body.data.organism?.id ?? o.body.data.id;
    for (const who of [admin, carol, dave]) {
        const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(who.token), body: '{}' });
        assert(j.status === 201, `join ${who.name}: ${j.status}`);
    }
    const ad = await json(`/v1/organisms/${orgId}/admins`, { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ target_ghii: admin.name }) });
    assert(ad.status === 200, `admin ${ad.status}`);
    const manifest = { manifestVersion: '1.0', name: 'Notes', kind: 'project', status: 'active', objectTypes: [{ name: 'notes', schemaRef: 'schema:notes@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'document' }] };
    const w = await json(`/v1/organisms/${orgId}/workspaces`, { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ name: `Muistiot ${stamp}`, manifest }) });
    assert(w.status === 201, `workspace ${w.status} ${JSON.stringify(w.body.error ?? '')}`);
    wsId = w.body.data.ws ?? w.body.data.workspace?.id ?? w.body.data.id;
    const doc = await memoryWrite(lead, `organism.${orgId}.w.${wsId}.shared.notes.n1`, { title: 'n1', markdown: `neula${stamp} text` });
    assert(doc.status === 201, `doc ${doc.status}`);
    const g = await json(`/v1/organisms/${orgId}/workspace-access/grant`, { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ ws: wsId, grantee: dave.name, role: 'contributor' }) });
    assert(g.status === 200, `grant ${g.status} ${JSON.stringify(g.body.error ?? '')}`);
    const asCarol = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { headers: auth(carol.token) });
    assert(asCarol.body.data?.manifest == null, 'C may not read the workspace');
});

await test('t08 the admin stores a registry copy naming them the creator, then is demoted', async () => {
    const reg = await memoryWrite(admin, `organism.${orgId}.meta.workspaces`, { workspaces: [{ id: wsId, name: `Hallitus ${stamp}`, createdBy: admin.name }] });
    assert(reg.status === 201, `registry copy ${reg.status}`);
    const dem = await json(`/v1/organisms/${orgId}/admins/${admin.name}`, { method: 'DELETE', headers: auth(lead.token) });
    assert(dem.status === 200, `demote ${dem.status}`);
});

await test('t09 the README stays through an owner change, a demotion and a removal, and the removed person gets no later edit (F-d00271e76b)', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ name: `Luovutus ${stamp}`, type: 'project', join_policy: 'open', visibility: 'public' }) });
    const org3 = (o.body.data.organism?.id ?? o.body.data.id) as string;
    const rd = await json(`/v1/organisms/${org3}`, { method: 'PUT', headers: auth(lead.token), body: JSON.stringify({ readme: `Perustajan ohje ${stamp}` }) });
    assert(rd.status === 200, `readme ${rd.status} ${JSON.stringify(rd.body.error ?? '')}`);
    for (const who of [dave, carol]) assert((await json(`/v1/organisms/${org3}/join`, { method: 'POST', headers: auth(who.token), body: '{}' })).status === 201, `join ${who.name}`);
    assert((await json(`/v1/organisms/${org3}/owners`, { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ ghii: dave.name }) })).status === 200, 'dave an owner');
    assert((await json(`/v1/organisms/${org3}/owners/${lead.name}`, { method: 'DELETE', headers: auth(dave.token) })).status === 200, 'the founder hands ownership on');
    assert((await json(`/v1/organisms/${org3}/admins/${lead.name}`, { method: 'DELETE', headers: auth(dave.token) })).status === 200, 'the founder demoted');
    const shown = await json(`/v1/organisms/${org3}`, { headers: auth(carol.token) });
    assert(JSON.stringify(shown.body.data).includes(`Perustajan ohje ${stamp}`), `the README still shows after the demotion: ${JSON.stringify(shown.body.data?.readme ?? shown.body.data?.organism?.readme ?? null)}`);
    const rm = await json(`/v1/organisms/${org3}/members/${lead.name}`, { method: 'DELETE', headers: auth(dave.token) });
    assert(rm.status === 200, `remove ${rm.status} ${JSON.stringify(rm.body.error ?? '')}`);
    const edit = await json(`/v1/organisms/${org3}`, { method: 'PUT', headers: auth(dave.token), body: JSON.stringify({ readme: `Uudet palkkiosäännöt ${stamp}` }) });
    assert(edit.status === 200, `edit ${edit.status}`);
    // What the founder's account holds, read the way they would take it with them: their own export.
    const exp = await json(`/v1/owners/${lead.name}/export`, { headers: auth(lead.token) });
    assert(exp.status === 200, `export ${exp.status}`);
    const held = (exp.body.data.memories as any[]).filter(m => m.key === `organism.${org3}.meta.readme`);
    assert(!JSON.stringify(held).includes('palkkiosäännöt'), `the removed founder holds the new README: ${JSON.stringify(held).slice(0, 200)}`);
    const now = await json(`/v1/organisms/${org3}`, { headers: auth(carol.token) });
    assert(JSON.stringify(now.body.data).includes(`Uudet palkkiosäännöt ${stamp}`), 'members read the edit');
});

await test('t10 the demoted admin\'s registry copy names no creator and no name (item 8, F-52703ee65b)', async () => {
    const all = await json(`/v1/organisms/${orgId}/workspace-access?all=1`, { headers: auth(admin.token) });
    assert(all.status === 200 && !(all.body.data.workspaces ?? []).some((w: any) => w.ws === wsId), `rosters for a former admin: ${JSON.stringify(all.body.data?.workspaces?.map((w: any) => w.ws))}`);
    const list = await json(`/v1/organisms/${orgId}/workspaces`, { headers: auth(admin.token) });
    const row = (list.body.data.workspaces ?? []).find((w: any) => w.id === wsId);
    assert(row && row.created_by === lead.name && row.access === 'none', `the list: ${JSON.stringify(row)}`);
    const hits = await json(`/v1/organisms/${orgId}/search?q=neula${stamp}`, { headers: auth(lead.token) });
    const hit = (hits.body.data?.results ?? []).find((h: any) => h.ws === wsId);
    assert(hit && hit.wsName === `Muistiot ${stamp}`, `the search names the workspace: ${JSON.stringify(hit ?? hits.body.error)}`);
});

await test('t11 a promotion and a demotion at the same moment both land (F-b0c9c9fdcd)', async () => {
    const ad = await json(`/v1/organisms/${orgId}/admins`, { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ target_ghii: admin.name }) });
    assert(ad.status === 200, `promote ${ad.status}`);
    const [down, up] = await Promise.all([
        json(`/v1/organisms/${orgId}/admins/${admin.name}`, { method: 'DELETE', headers: auth(lead.token) }),
        json(`/v1/organisms/${orgId}/admins`, { method: 'POST', headers: auth(admin.token), body: JSON.stringify({ target_ghii: carol.name }) }),
    ]);
    assert(down.status === 200, `demote ${down.status}`);
    const org = await json(`/v1/organisms/${orgId}`, { headers: auth(lead.token) });
    const admins: string[] = org.body.data?.admins ?? org.body.data?.organism?.admins ?? [];
    assert(!admins.includes(admin.name), `the demoted admin stays on the list: ${JSON.stringify(admins)}`);
    if (up.status === 200) assert(admins.includes(carol.name), `the promotion was lost: ${JSON.stringify(admins)}`);
    if (admins.includes(carol.name)) assert((await json(`/v1/organisms/${orgId}/admins/${carol.name}`, { method: 'DELETE', headers: auth(lead.token) })).status === 200, 'carol back to member');
});

await test('t12 participants and engagements answer 404 to a member who may not read the workspace (F-c0e2f94177)', async () => {
    for (const path of ['participants', 'engagements']) {
        const c = await json(`/v1/organisms/${orgId}/workspace/${path}?ws=${wsId}`, { headers: auth(carol.token) });
        assert(c.status === 404, `${path} for C: ${c.status}`);
        const l = await json(`/v1/organisms/${orgId}/workspace/${path}?ws=${wsId}`, { headers: auth(lead.token) });
        assert(l.status === 200, `${path} for the creator: ${l.status}`);
        const d = await json(`/v1/organisms/${orgId}/workspace/${path}?ws=${wsId}`, { headers: auth(dave.token) });
        assert(d.status === 200, `${path} for a contributor: ${d.status}`);
    }
});

await test('t13 the structure history names the workspace and nothing inside it for C (F-dffed8c1b9)', async () => {
    // Two snapshots, so a change line counts a new document in the workspace.
    await json(`/v1/organisms/${orgId}/structure/history`, { headers: auth(lead.token) });
    await memoryWrite(lead, `organism.${orgId}.w.${wsId}.shared.notes.n2`, { title: 'n2', markdown: 'toinen' });
    const l = await json(`/v1/organisms/${orgId}/structure/history`, { headers: auth(lead.token) });
    const full = (l.body.data.current?.value?.fingerprint?.workspaces ?? []).find((w: any) => w.id === wsId);
    assert(full && full.spaces.length > 0 && full.totalDocuments > 0, `the creator sees the spaces: ${JSON.stringify(full)}`);
    const inside = ` in ${full.name}`;
    assert(JSON.stringify(l.body.data).includes(inside), `the creator reads the change line: ${JSON.stringify(l.body.data.current?.value?._diff)}`);
    const c = await json(`/v1/organisms/${orgId}/structure/history`, { headers: auth(carol.token) });
    assert(c.status === 200, `history for C ${c.status}`);
    const all = [c.body.data.current, ...(c.body.data.history ?? [])].filter(Boolean);
    for (const v of all) {
        const w = (v.value?.fingerprint?.workspaces ?? []).find((x: any) => x.id === wsId);
        if (w) assert(w.spaces.length === 0 && w.totalDocuments === 0 && w.totalRecords === 0, `C sees inside: ${JSON.stringify(w)}`);
        const line = `${String(v.value?._diff ?? '')} ${String(v.value?._event ?? '')}`;
        assert(!line.includes(inside), `a change line counts inside: ${line}`);
    }
});

await test('t14 a member\'s suggestion in the workspace is not counted for C (F-354ee6fded)', async () => {
    const s = await json(`/v1/organisms/${orgId}/workspace/spaces?ws=${wsId}`, { method: 'POST', headers: auth(dave.token), body: JSON.stringify({ spaces: [{ name: 'later', namespace: 'shared.later', mode: 'document' }] }) });
    assert(s.status === 202, `suggestion ${s.status} ${JSON.stringify(s.body.error ?? s.body.data)}`);
    const reviewFor = async (who: RegisteredOwner) =>
        ((await json('/v1/organisms/waiting', { headers: auth(who.token) })).body.data?.items ?? []).find((i: any) => i.kind === 'review' && i.orgId === orgId && i.wsId === wsId);
    assert(await reviewFor(lead), 'the creator sees it waiting');
    assert(!(await reviewFor(carol)), 'C does not see a count of it');
});

// F-3d481db4d2: the organism-level read (GET /v1/organisms/:id/workspace with no ws) decided on the
// first stored copy of organism.<id>.meta.manifest. A0's name sorts first and its copy is written
// first, Z's copy after it is the one that counts, so at A0's demotion Z's copy stays in charge and
// A0's own stays under A0, where it opened the read to A0 as its "creator".
await test('t15 a demoted admin\'s own copy of the organism manifest does not open the organism read (F-3d481db4d2)', async () => {
    const ad = await json(`/v1/organisms/${orgId}/admins`, { method: 'POST', headers: auth(lead.token), body: JSON.stringify({ target_ghii: admin.name }) });
    assert(ad.status === 200, `promote ${ad.status}`);
    const manifest = { manifestVersion: '1.0', id: orgId, name: `Kopiot ${stamp}`, kind: 'project', status: 'active', objectTypes: [{ name: 'board', schemaRef: 'schema:board@1', namespace: 'shared.board', backing: 'memory', writeRole: 'admin', cardinality: 'many' }] };
    const a0 = await memoryWrite(admin, `organism.${orgId}.meta.manifest`, manifest);
    assert(a0.status === 201, `A0's copy ${a0.status} ${JSON.stringify(a0.body.error ?? '')}`);
    const z = await memoryWrite(lead, `organism.${orgId}.meta.manifest`, manifest);
    assert(z.status === 201, `Z's copy ${z.status} ${JSON.stringify(z.body.error ?? '')}`);
    const rec = await memoryWrite(lead, `organism.${orgId}.shared.board.b1`, { id: 'b1', title: `Hallituksen muistio ${stamp}` });
    assert(rec.status === 201, `record ${rec.status} ${JSON.stringify(rec.body.error ?? '')}`);
    const boardOf = async (who: RegisteredOwner) => {
        const r = await json(`/v1/organisms/${orgId}/workspace`, { headers: auth(who.token) });
        return { status: r.status, ids: ((r.body.data?.objects?.board ?? []) as any[]).map(x => x.id) };
    };
    // Use kept: the admin and the lead read the organism-level record.
    assert((await boardOf(admin)).ids.includes('b1'), 'the admin reads the board');
    const dem = await json(`/v1/organisms/${orgId}/admins/${admin.name}`, { method: 'DELETE', headers: auth(lead.token) });
    assert(dem.status === 200, `demote ${dem.status}`);
    assert((await ownCopy(admin, `organism.${orgId}.meta.manifest`)).status === 200, 'A0 still holds its own copy (setup)');
    const c = await boardOf(carol);
    assert(!c.ids.includes('b1'), `a plain member reads the board: ${JSON.stringify(c)}`);
    const former = await boardOf(admin);
    assert(!former.ids.includes('b1'), `the demoted admin still reads the organism through their own copy: ${JSON.stringify(former)}`);
    const l = await boardOf(lead);
    assert(l.status === 200 && l.ids.includes('b1'), `the lead reads the board: ${JSON.stringify(l)}`);
});

finish();
