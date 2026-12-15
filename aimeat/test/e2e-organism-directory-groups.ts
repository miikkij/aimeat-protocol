/**
 * @file test/e2e-organism-directory-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for an organism's groups that follow the groups of an identity provider's
 *   directory, over live HTTP. A directory pushes groups with its SCIM token (/v1/scim/v2/:id/Groups);
 *   the organism the connection is bound to follows them in one of three modes. Asserted: the push
 *   keeps only members the connection manages; the fence (another connection's token neither reads
 *   nor writes these groups); mode manual (an admin links one, its members follow a later push, a hand
 *   members save on it is 400, a plain member's link is 403); mode suggest (the unlinked group is
 *   suggested, a new one tells the creator once, dismiss and restore, taking it links it); mode auto
 *   (a pushed group becomes a linked group, a hand-made group is untouched, unlinking is refused); a
 *   directory delete leaves the linked group empty and says so; a member reads the groups without the
 *   directory part; an organism with no bound connection refuses suggest; the per-connection group
 *   limit answers a SCIM error; and a workspace workflow's question put to a linked group asks its
 *   directory members, while one put to the emptied group waits with reason group-empty.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=organism-directory-groups
 * @version-history
 *   v1.2.0 -- 2026-12-15 -- The organism's owner is told that the operator bound the connection to it, and
 *     removes the binding with detach_connection; the next person the directory adds is no member
 *     (F-dd4309bf83, the developer's decision of 2026-12-15).
 *   v1.1.0 -- 2026-12-14 -- aimeat_organism_groups_settings over MCP on the bound organism: the creator's
 *     agent sets suggest and the creator reads it, a plain member's agent is ACCESS_DENIED and the mode stays.
 *   v1.0.0 -- 2026-12-05 -- Initial, with the feature.
 */
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { requireCleanSsoState } from './helpers/sso-state.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);

const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 2000);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const sorted = (a: string[]): string => short([...a].sort());

interface Who { name: string; token: string }
const post = (who: Who, path: string, body: unknown = {}) => json(path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const get = (who: Who, path: string) => json(path, { headers: bearer(who.token) });

const CONN = `dg${STAMP}`;
const OTHER = `dh${STAMP}`;

/** A SCIM request with a connection's bearer, scim+json both ways. */
async function scim(token: string, method: string, path: string, body?: unknown, conn = CONN): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}/v1/scim/v2/${conn}${path}`, {
        method,
        headers: { 'Content-Type': 'application/scim+json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
}
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const pushGroup = (token: string, displayName: string, members: string[], conn = CONN) =>
    scim(token, 'POST', '/Groups', { schemas: [GROUP_SCHEMA], displayName, members: members.map(value => ({ value })) }, conn);
/** A PATCH in Entra's own dialect: capitalised op verbs. */
const patchMembers = (token: string, id: string, op: 'Add' | 'Remove', values: string[]) =>
    scim(token, 'PATCH', `/Groups/${id}`, { schemas: [PATCH_SCHEMA], Operations: [{ op, path: 'members', value: values.map(value => ({ value })) }] });

let op: Who = { name: '', token: '' };     // the operator: makes the connections
let A: Who = { name: '', token: '' };      // creates the organisms: their creator
let P: Who = { name: '', token: '' };      // a plain member of the bound organism
let org = '';                               // bound to CONN
let orgNone = '';                           // bound to no connection
let ws = '';
let connToken = '';
let otherToken = '';
const users: string[] = [];                 // u1, u2, u3: managed by CONN, members of org
let foreignUser = '';                        // managed by OTHER
let finance = '';                            // the directory group ids
let sales = '';
let board = '';

const groupsOf = (who: Who, o = org) => get(who, `/v1/organisms/${o}/groups`);
const saveGroup = (who: Who, id: string, body: unknown, o = org) =>
    json(`/v1/organisms/${o}/groups/${id}`, { method: 'PUT', headers: bearer(who.token), body: JSON.stringify(body) });
const notices = async (who: Who) => ((await get(who, '/v1/notifications')).body?.data?.notifications ?? []) as any[];

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, tries = 40): Promise<T> {
    for (let i = 0; i < tries; i++) { const v = await read(); if (ok(v)) return v; await sleep(250); }
    throw new Error(what);
}

console.log('\n=== Groups of an organism that follow an identity provider\'s directory ===\n');

await test('setup: SSO on, an operator, an organism bound to a connection, one bound to none, three provisioned people', async () => {
    const operator = await setupOperator(BASE, ADMIN_PW, `dgop${STAMP}`);
    op = { name: operator.name, token: operator.token };
    await requireCleanSsoState(BASE, op.token);
    const on = await json('/v1/admin/config', { method: 'PUT', headers: bearer(op.token), body: JSON.stringify({ changes: [{ path: 'sso.enabled', value: true }] }) });
    assert(on.status === 200, `sso on ${on.status}`);
    const a = await registerOwner(BASE, `dga${STAMP}`);
    const p = await registerOwner(BASE, `dgp${STAMP}`);
    A = { name: a.name, token: a.token }; P = { name: p.name, token: p.token };
    const o = await post(A, '/v1/organisms', { name: `Contoso ${STAMP}`, type: 'team', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism ${o.status}: ${short(o.body)}`);
    org = o.body.data.organism.id;
    const n = await post(A, '/v1/organisms', { name: `Plain ${STAMP}`, type: 'team', join_policy: 'invite_only', visibility: 'private' });
    assert(n.status === 201, `organism ${n.status}: ${short(n.body)}`);
    orgNone = n.body.data.organism.id;
    for (const o2 of [org, orgNone]) assert((await post(A, `/v1/organisms/${o2}/members`, { ghii: P.name })).status === 201, 'add P');
    for (const [id, name] of [[CONN, 'Contoso Oy'], [OTHER, 'Other Oy']] as const) {
        const mk = await post(op, '/v1/admin/sso/connections', { id, name, domains: ['contoso.example'], login_visibility: 'hidden', ...(id === CONN ? { organism_id: org } : {}) });
        assert(mk.status === 201, `connection ${id}: ${mk.status} ${short(mk.body)}`);
        const tok = await post(op, `/v1/admin/sso/connections/${id}/scim-token`);
        assert(tok.status === 201, `scim token ${id}: ${tok.status}`);
        if (id === CONN) connToken = tok.body.data.scim_token; else otherToken = tok.body.data.scim_token;
    }
    for (const who of ['ulla', 'ville', 'saara']) {
        const r = await scim(connToken, 'POST', '/Users', {
            schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: `${who}.${STAMP}@contoso.example`,
            displayName: who, active: true, emails: [{ value: `${who}.${STAMP}@contoso.example`, primary: true }],
        });
        assert(r.status === 201, `user ${who}: ${r.status} ${short(r.body)}`);
        users.push(r.body.id);
    }
    const f = await scim(otherToken, 'POST', '/Users', {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: `vieras.${STAMP}@contoso.example`, displayName: 'vieras', active: true,
    }, OTHER);
    assert(f.status === 201, `the other connection's user: ${f.status} ${short(f.body)}`);
    foreignUser = f.body.id;
    const w = await post(A, `/v1/organisms/${org}/workspaces`, {
        name: 'Maksut',
        manifest: { objectTypes: [{ name: 'lasku', schemaRef: 'schema:laskut@1', namespace: 'laskut', backing: 'memory', writeRole: 'member', mode: 'records' }] },
        schemas: { laskut: { type: 'object', properties: {
            id: { type: 'string' }, picks: { type: 'array', items: { type: 'string' } }, pick: { type: 'string' }, other: { type: 'string' },
            by: { type: 'string' }, byIsHuman: { type: 'boolean' }, owner: { type: 'string' }, answeredAt: { type: 'string' },
        } } },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    for (const u of users) {
        const grant = await post(A, `/v1/organisms/${org}/workspace-access/grant`, { ws, grantee: u, role: 'contributor' });
        assert(grant.status === 200, `grant ${u}: ${grant.status} ${short(grant.body)}`);
    }
});

await test('the organism\'s owner is told once that the operator bound the connection to it; the operator and a plain member are not', async () => {
    const told = (await notices(A)).filter(n => n.type === 'sso_connection_bound_organism');
    assert(told.length === 1, `the owner's notices: ${short(told)}`);
    assert(told[0].i18n?.vars?.connection === 'Contoso Oy' && String(told[0].i18n?.vars?.by).startsWith(op.name) && String(told[0].link).includes(org), `the notice names the connection, who bound it and the place: ${short(told[0])}`);
    assert(!(await notices(op)).some(n => n.type === 'sso_connection_bound_organism'), 'the operator was told');
    assert(!(await notices(P)).some(n => n.type === 'sso_connection_bound_organism'), 'a plain member was told');
});

await test('a directory pushes two groups: only the members the connection manages are kept, a twin is 409, a filter finds one', async () => {
    const [u1, u2, u3] = users as [string, string, string];
    const f = await pushGroup(connToken, 'Finance', [u1, u2, foreignUser, 'nobody-here']);
    assert(f.status === 201, `Finance ${f.status}: ${short(f.body)}`);
    finance = f.body.id;
    assert(sorted(f.body.members.map((m: any) => m.value)) === sorted([u1, u2]), `Finance members: ${short(f.body.members)}`);
    const s = await pushGroup(connToken, 'Sales', [u3]);
    assert(s.status === 201, `Sales ${s.status}: ${short(s.body)}`);
    sales = s.body.id;
    const twin = await pushGroup(connToken, 'Finance', []);
    assert(twin.status === 409 && twin.body.scimType === 'uniqueness', `a twin: ${twin.status} ${short(twin.body)}`);
    const found = await scim(connToken, 'GET', `/Groups?filter=${encodeURIComponent('displayName eq "Sales"')}`);
    assert(found.status === 200 && found.body.totalResults === 1 && found.body.Resources[0].id === sales, `filter: ${short(found.body)}`);
    const types = await scim(connToken, 'GET', '/ResourceTypes');
    assert(JSON.stringify(types.body).includes('/Groups'), `ResourceTypes advertises Groups: ${short(types.body)}`);
});

await test('the fence: another connection\'s token neither reads nor writes these groups', async () => {
    const onPath = await scim(otherToken, 'GET', '/Groups');
    assert(onPath.status === 403, `the other token on this path: ${onPath.status}`);
    const own = await scim(otherToken, 'GET', '/Groups', undefined, OTHER);
    assert(own.status === 200 && !JSON.stringify(own.body).includes(finance), `the other connection lists this group: ${short(own.body)}`);
    const one = await scim(otherToken, 'GET', `/Groups/${finance}`, undefined, OTHER);
    assert(one.status === 404, `the other connection read the group: ${one.status}`);
    const write = await scim(otherToken, 'PUT', `/Groups/${finance}`, { schemas: [GROUP_SCHEMA], displayName: 'Taken' }, OTHER);
    assert(write.status === 404, `the other connection replaced the group: ${write.status} ${short(write.body)}`);
    const del = await scim(otherToken, 'DELETE', `/Groups/${finance}`, undefined, OTHER);
    assert(del.status === 404, `the other connection deleted the group: ${del.status}`);
    const still = await scim(connToken, 'GET', `/Groups/${finance}`);
    assert(still.status === 200 && still.body.displayName === 'Finance', `the group after the other connection's attempts: ${short(still.body)}`);
});

await test('the creator reads the directory part, a plain member reads the groups without it', async () => {
    const admin = await groupsOf(A);
    assert(admin.status === 200, `admin read ${admin.status}`);
    const d = admin.body.data.directory;
    assert(d?.connected === true && d.connection_name === 'Contoso Oy' && d.mode === 'manual', `directory: ${short(d)}`);
    const fin = d.groups.find((g: any) => g.id === finance);
    assert(fin?.name === 'Finance' && fin.members_now === 2 && d.groups.find((g: any) => g.id === sales)?.members_now === 1, `directory groups: ${short(d.groups)}`);
    assert(Array.isArray(d.suggestions) && d.suggestions.length === 0, `manual mode suggests nothing: ${short(d.suggestions)}`);
    const member = await groupsOf(P);
    assert(member.status === 200 && member.body.data.directory === undefined && !JSON.stringify(member.body).includes('Finance'), `the member read: ${short(member.body)}`);
});

await test('manual: an admin links a group, its members follow a later push, a hand save is 400, a plain member is 403', async () => {
    const [u1, u2, u3] = users as [string, string, string];
    const byMember = await saveGroup(P, 'talous', { name: 'Talous', directory_group: finance });
    assert(byMember.status === 403 && byMember.body.error.code === 'ACCESS_DENIED', `a plain member linked a group: ${byMember.status} ${short(byMember.body)}`);
    const link = await saveGroup(A, 'talous', { name: 'Talous', directory_group: finance });
    assert(link.status === 201 && link.body.data.group.from_directory === true && sorted(link.body.data.group.members) === sorted([u1, u2]), `link: ${link.status} ${short(link.body)}`);
    const both = await saveGroup(A, 'kaksi', { name: 'Both', directory_group: finance, members: [] });
    assert(both.status === 400, `members and directory_group together: ${both.status}`);
    const twice = await saveGroup(A, 'toinen', { name: 'Second', directory_group: finance });
    assert(twice.status === 409 && twice.body.error.code === 'ALREADY_LINKED', `a second link to one directory group: ${twice.status} ${short(twice.body)}`);
    const hand = await saveGroup(A, 'talous', { name: 'Talous', members: [P.name] });
    assert(hand.status === 400 && hand.body.error.code === 'MEMBERS_FROM_DIRECTORY', `a hand save on a linked group: ${hand.status} ${short(hand.body)}`);
    const add = await patchMembers(connToken, finance, 'Add', [u3]);
    assert(add.status === 200, `PATCH add ${add.status}: ${short(add.body)}`);
    const remove = await patchMembers(connToken, finance, 'Remove', [u1]);
    assert(remove.status === 200, `PATCH remove ${remove.status}: ${short(remove.body)}`);
    const after = (await groupsOf(P)).body.data.groups.find((g: any) => g.id === 'talous');
    assert(after && sorted(after.members) === sorted([u2, u3]) && after.from_directory === true && after.directory === undefined, `the linked group after the push, as a member reads it: ${short(after)}`);
    const rename = await saveGroup(A, 'talous', { name: 'Talouden esihenkilöt' });
    assert(rename.status === 200 && rename.body.data.group.directory?.group === finance && rename.body.data.group.name === 'Talouden esihenkilöt', `a rename keeps the link: ${rename.status} ${short(rename.body)}`);
});

await test('an organism with no bound connection: connected false, suggest and a link are refused', async () => {
    const read = await groupsOf(A, orgNone);
    assert(read.status === 200 && read.body.data.directory?.connected === false, `no directory: ${short(read.body.data.directory)}`);
    const mode = await json(`/v1/organisms/${orgNone}/groups`, { method: 'PATCH', headers: bearer(A.token), body: JSON.stringify({ directory_mode: 'suggest' }) });
    assert(mode.status === 400 && mode.body.error.code === 'NO_DIRECTORY' && /operator/.test(mode.body.error.message), `suggest without a directory: ${mode.status} ${short(mode.body)}`);
    const link = await saveGroup(A, 'talous', { name: 'Talous', directory_group: finance }, orgNone);
    assert(link.status === 400 && link.body.error.code === 'NO_DIRECTORY', `a link without a directory: ${link.status} ${short(link.body)}`);
    const manual = await json(`/v1/organisms/${orgNone}/groups`, { method: 'PATCH', headers: bearer(A.token), body: JSON.stringify({ directory_mode: 'manual' }) });
    assert(manual.status === 200, `manual stays allowed: ${manual.status} ${short(manual.body)}`);
});

await test('suggest: the unlinked group is suggested, a new one tells the creator once, dismiss, restore, take', async () => {
    const byMember = await json(`/v1/organisms/${org}/groups`, { method: 'PATCH', headers: bearer(P.token), body: JSON.stringify({ directory_mode: 'suggest' }) });
    assert(byMember.status === 403 && byMember.body.error.code === 'ACCESS_DENIED', `a plain member changed the mode: ${byMember.status} ${short(byMember.body)}`);
    const anon = await json(`/v1/organisms/${org}/groups`, { method: 'PATCH', body: JSON.stringify({ directory_mode: 'suggest' }) });
    assert(anon.status === 401, `no session changed the mode: ${anon.status}`);
    const set = await json(`/v1/organisms/${org}/groups`, { method: 'PATCH', headers: bearer(A.token), body: JSON.stringify({ directory_mode: 'suggest' }) });
    assert(set.status === 200 && set.body.data.directory.mode === 'suggest', `suggest: ${set.status} ${short(set.body)}`);
    assert(short(set.body.data.directory.suggestions.map((s: any) => s.id)) === short([sales]), `the suggestions: ${short(set.body.data.directory.suggestions)}`);
    const b = await pushGroup(connToken, 'Board', [users[0]!]);
    assert(b.status === 201, `Board ${b.status}`);
    board = b.body.id;
    const told = await until(() => notices(A), list => list.some(n => n.i18n?.key === 'organism_directory_group_suggested'), 'the creator was not told');
    const mine = told.filter(n => n.i18n?.key === 'organism_directory_group_suggested');
    assert(mine.length === 1 && mine[0].i18n.vars.group === 'Board', `the notice: ${short(mine)}`);
    assert(!(await notices(P)).some(n => n.i18n?.key === 'organism_directory_group_suggested'), 'a plain member was told');
    assert((await scim(connToken, 'PUT', `/Groups/${board}`, { schemas: [GROUP_SCHEMA], displayName: 'Board', members: [{ value: users[1] }] })).status === 200, 'Board replaced');
    await sleep(300);
    assert((await notices(A)).filter(n => n.i18n?.key === 'organism_directory_group_suggested').length === 1, 'a change to the group told the creator again');
    const dismiss = await json(`/v1/organisms/${org}/groups`, { method: 'PATCH', headers: bearer(A.token), body: JSON.stringify({ dismiss_suggestion: sales }) });
    assert(dismiss.status === 200 && !dismiss.body.data.directory.suggestions.some((s: any) => s.id === sales)
        && dismiss.body.data.directory.groups.find((g: any) => g.id === sales)?.dismissed === true, `dismiss: ${short(dismiss.body)}`);
    const restore = await json(`/v1/organisms/${org}/groups`, { method: 'PATCH', headers: bearer(A.token), body: JSON.stringify({ restore_suggestion: sales }) });
    assert(restore.status === 200 && restore.body.data.directory.suggestions.some((s: any) => s.id === sales), `restore: ${short(restore.body)}`);
    const take = await saveGroup(A, 'hallitus', { name: 'Board', directory_group: board });
    assert(take.status === 201 && short(take.body.data.group.members) === short([users[1]]), `take: ${take.status} ${short(take.body)}`);
    const after = (await groupsOf(A)).body.data.directory;
    assert(!after.suggestions.some((s: any) => s.id === board) && after.groups.find((g: any) => g.id === board)?.linked_to === 'hallitus', `after taking: ${short(after)}`);
});

await test('auto: every directory group gets a linked group, a hand-made group is untouched, unlinking is refused', async () => {
    const hand = await saveGroup(A, 'sales', { name: 'Sales by hand', members: [P.name] });
    assert(hand.status === 201, `the hand group: ${hand.status} ${short(hand.body)}`);
    const auto = await json(`/v1/organisms/${org}/groups`, { method: 'PATCH', headers: bearer(A.token), body: JSON.stringify({ directory_mode: 'auto' }) });
    assert(auto.status === 200 && auto.body.data.linked === 1, `auto: ${auto.status} ${short(auto.body)}`);
    const groups = (await groupsOf(A)).body.data.groups as any[];
    const linkedSales = groups.find(g => g.directory?.group === sales);
    assert(linkedSales?.id === 'sales-2' && short(linkedSales.members) === short([users[2]]), `the linked Sales: ${short(linkedSales)}`);
    const handNow = groups.find(g => g.id === 'sales');
    assert(handNow && !handNow.directory && short(handNow.members) === short([P.name]) && handNow.name === 'Sales by hand', `the hand group changed: ${short(handNow)}`);
    const s = await pushGroup(connToken, 'Support', [users[0]!, users[1]!]);
    assert(s.status === 201, `Support ${s.status}`);
    const support = await until(async () => ((await groupsOf(A)).body.data.groups as any[]).find(g => g.directory?.group === s.body.id), g => !!g, 'the pushed group did not become a group');
    assert(support.id === 'support' && sorted(support.members) === sorted([users[0]!, users[1]!]), `Support: ${short(support)}`);
    const unlink = await saveGroup(A, 'support', { name: 'Support', directory_group: null });
    assert(unlink.status === 400 && unlink.body.error.code === 'AUTO_MODE', `unlink in auto: ${unlink.status} ${short(unlink.body)}`);
    assert((await json(`/v1/organisms/${org}/groups`, { method: 'PATCH', headers: bearer(A.token), body: JSON.stringify({ directory_mode: 'manual' }) })).status === 200, 'back to manual');
    const unlinked = await saveGroup(A, 'support', { name: 'Support', directory_group: null });
    assert(unlinked.status === 200 && !unlinked.body.data.group.directory && sorted(unlinked.body.data.group.members) === sorted([users[0]!, users[1]!]),
        `unlinking keeps the members by hand: ${unlinked.status} ${short(unlinked.body)}`);
});

await test('over MCP the creator\'s agent sets the mode and the creator reads it; a plain member\'s agent changes nothing', async () => {
    const modeNow = async () => (await groupsOf(A)).body.data.directory?.mode;
    const memberAgent = await makeAgent(BASE, P, ['organism:read', 'organism:write']);
    const ms = await openSession(BASE, memberAgent.token, 'e2e-directory-groups-member');
    const refused = await callTool(ms, 'aimeat_organism_groups_settings', { organism_id: org, directory_mode: 'suggest' });
    assert(refused.isError === true && refused.text.startsWith('ACCESS_DENIED: '), `a plain member's agent changed the mode: ${refused.text.slice(0, 200)}`);
    assert(await modeNow() === 'manual', 'the refused change left the mode manual');
    const agent = await makeAgent(BASE, A, ['organism:read', 'organism:write']);
    const s = await openSession(BASE, agent.token, 'e2e-directory-groups-creator');
    const set = await callTool(s, 'aimeat_organism_groups_settings', { organism_id: org, directory_mode: 'suggest' });
    assert(set.isError === false && set.data.directory?.mode === 'suggest', `the creator's agent sets suggest: ${set.text.slice(0, 300)}`);
    assert(await modeNow() === 'suggest', 'the creator reads the mode the agent set');
    const back = await callTool(s, 'aimeat_organism_groups_settings', { organism_id: org, directory_mode: 'manual' });
    assert(back.isError === false && await modeNow() === 'manual', `back to manual: ${back.text.slice(0, 200)}`);
});

await test('a directory delete leaves the linked group in place, empty, and says so', async () => {
    const del = await scim(connToken, 'DELETE', `/Groups/${finance}`);
    assert(del.status === 204, `delete ${del.status}: ${short(del.body)}`);
    const admin = ((await groupsOf(A)).body.data.groups as any[]).find(g => g.id === 'talous');
    assert(admin && admin.members.length === 0 && admin.directory_gone === true && admin.directory?.gone === true, `the admin's read: ${short(admin)}`);
    const member = ((await groupsOf(P)).body.data.groups as any[]).find(g => g.id === 'talous');
    assert(member && member.directory_gone === true && member.directory === undefined, `the member's read: ${short(member)}`);
    const again = await scim(connToken, 'DELETE', `/Groups/${finance}`);
    assert(again.status === 404, `a second delete: ${again.status}`);
});

const groupQuestion = (group: string, answerId: string) => ({
    title: { en_US: 'Check a payment' }, description: { en_US: 'One question to a group' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
        id: 'tarkista', description: { en_US: 'Check' }, required_to_function: 'none', by: { group },
        action: {
            kind: 'human-input', work: 'approve',
            question: { prompt: 'Is the payment right?', options: [{ id: 'yes', label: 'Right' }, { id: 'no', label: 'Wrong' }] },
            answer_to_key: `organism.${org}.w.${ws}.laskut.${answerId}-{run}`,
        },
    }],
});
const runOf = async (id: string, rid: string): Promise<any> => (await get(A, `/v1/workflows/${id}/runs/${rid}?organism=${org}&ws=${ws}`)).body.data;
async function startRun(id: string, def: unknown): Promise<string> {
    const q = `organism=${org}&ws=${ws}`;
    const save = await json(`/v1/workflows/${id}?${q}`, { method: 'PUT', headers: bearer(A.token), body: JSON.stringify(def) });
    assert(save.status === 200, `save ${id}: ${save.status} ${short(save.body)}`);
    const pub = await post(A, `/v1/workflows/${id}/publish?${q}`);
    assert(pub.status === 200, `publish ${id}: ${pub.status} ${short(pub.body)}`);
    const run = await post(A, `/v1/workflows/${id}/run?${q}`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `run ${id}: ${run.status} ${short(run.body)}`);
    return run.body.data.runId;
}

await test('a workflow question put to a linked group asks its directory members; one put to the emptied group waits', async () => {
    const rid = await startRun('myynti', groupQuestion('sales-2', 'm'));
    const asked = await until(() => runOf('myynti', rid), r => r?.steps?.tarkista?.state === 'waiting-human', 'the question was not asked');
    assert(short(asked.steps.tarkista.human.to) === short([users[2]]) && asked.steps.tarkista.human.group === 'sales-2', `who was asked: ${short(asked.steps.tarkista.human)}`);
    await post(A, `/v1/workflows/myynti/runs/${rid}/cancel?organism=${org}&ws=${ws}`);
    const rid2 = await startRun('talous', groupQuestion('talous', 't'));
    const held = await until(() => runOf('talous', rid2), r => r?.steps?.tarkista?.state === 'waiting-doer', 'the step did not wait for a doer');
    assert(held.steps.tarkista.waitingDoer.reason === 'group-empty' && held.steps.tarkista.waitingDoer.group === 'talous', `the reason: ${short(held.steps.tarkista.waitingDoer)}`);
    await post(A, `/v1/workflows/talous/runs/${rid2}/cancel?organism=${org}&ws=${ws}`);
});

await test('an erased account leaves the hand-kept groups and the directory groups', async () => {
    const gone = users[0]!;
    const key = encodeURIComponent(`organism.${org}.meta.groups`);
    const before = await get(A, `/v1/memory/${key}`);
    assert(before.status === 200 && JSON.stringify(before.body).includes(`"${gone}"`), `the stored groups before: ${before.status} ${short(before.body)}`);
    assert(JSON.stringify((await scim(connToken, 'GET', '/Groups')).body).includes(`"${gone}"`), 'the directory groups before');
    const del = await json(`/v1/owners/${gone}`, { method: 'DELETE', headers: bearer(op.token) });
    assert(del.status === 200, `erase ${del.status}: ${short(del.body)}`);
    const after = await get(A, `/v1/memory/${key}`);
    assert(after.status === 200 && !JSON.stringify(after.body).includes(`"${gone}"`), `the stored groups still name the erased account: ${short(after.body)}`);
    const dir = await scim(connToken, 'GET', '/Groups');
    assert(dir.status === 200 && !JSON.stringify(dir.body).includes(`"${gone}"`), `a directory group still names the erased account: ${short(dir.body)}`);
});

await test('a connection holds at most 500 directory groups: the next push answers a SCIM error', async () => {
    for (let i = 0; i < 500; i++) {
        const r = await pushGroup(otherToken, `Cap ${i}`, [], OTHER);
        assert(r.status === 201, `group ${i}: ${r.status} ${short(r.body)}`);
    }
    const over = await pushGroup(otherToken, 'Cap 500', [], OTHER);
    assert(over.status === 400 && over.body.scimType === 'invalidValue' && /500 groups/.test(over.body.detail), `past the limit: ${over.status} ${short(over.body)}`);
});

await test('the organism\'s owner removes the connection from the organism; a plain member cannot; the next person the directory adds is no member', async () => {
    const byMember = await json(`/v1/organisms/${org}/groups`, { method: 'PATCH', headers: bearer(P.token), body: JSON.stringify({ detach_connection: CONN }) });
    assert(byMember.status === 403 && byMember.body?.error?.code === 'ACCESS_DENIED', `a plain member: ${byMember.status} ${short(byMember.body)}`);
    const before = await groupsOf(A);
    assert(before.body.data.directory.connected === true && before.body.data.directory.connections.some((c: any) => c.id === CONN), `still bound: ${short(before.body.data.directory)}`);
    const r = await json(`/v1/organisms/${org}/groups`, { method: 'PATCH', headers: bearer(A.token), body: JSON.stringify({ detach_connection: CONN }) });
    assert(r.status === 200 && r.body.data.detached?.id === CONN && r.body.data.directory.connected === false, `the owner removes it: ${r.status} ${short(r.body)}`);
    const conn = await get(op, `/v1/admin/sso/connections/${CONN}`);
    assert(conn.status === 200 && conn.body.data.connection.organism_id === null, `the operator reads no binding: ${short(conn.body)}`);
    const next = await scim(connToken, 'POST', '/Users', {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: `dave.${STAMP}@contoso.example`,
        displayName: 'dave', active: true, emails: [{ value: `dave.${STAMP}@contoso.example`, primary: true }],
    });
    assert(next.status === 201, `the directory still provisions: ${next.status} ${short(next.body)}`);
    const members = await get(A, `/v1/organisms/${org}/members`);
    assert(members.status === 200 && !JSON.stringify(members.body).includes(`"${next.body.id}"`), `the new person joined the organism: ${short(members.body)}`);
});

await test('over MCP: the operator binds the other connection to the organism, the owner is told, and the owner\'s agent removes it', async () => {
    const bind = await json(`/v1/admin/sso/connections/${OTHER}`, { method: 'PUT', headers: bearer(op.token), body: JSON.stringify({ organism_id: org }) });
    assert(bind.status === 200 && bind.body.data.connection.organism_id === org, `bind ${bind.status}: ${short(bind.body)}`);
    const told = (await notices(A)).filter(n => n.type === 'sso_connection_bound_organism' && n.i18n?.vars?.connection === 'Other Oy');
    assert(told.length === 1, `the owner was told of the second binding: ${short(told)}`);
    const agent = await makeAgent(BASE, A, ['organism:read', 'organism:write']);
    const s = await openSession(BASE, agent.token, 'e2e-directory-groups-detach');
    const out = await callTool(s, 'aimeat_organism_groups_settings', { organism_id: org, detach_connection: OTHER });
    assert(!out.isError && out.data.detached?.id === OTHER && out.data.directory.connected === false, `the owner's agent removes it: ${out.text.slice(0, 300)}`);
    const conn = await get(op, `/v1/admin/sso/connections/${OTHER}`);
    assert(conn.body.data.connection.organism_id === null, `the operator reads no binding: ${short(conn.body.data.connection)}`);
});

await test('SSO off: state restored', async () => {
    const off = await json('/v1/admin/config', { method: 'PUT', headers: bearer(op.token), body: JSON.stringify({ changes: [{ path: 'sso.enabled', value: false }] }) });
    assert(off.status === 200, `sso off ${off.status}`);
    const closed = await scim(connToken, 'GET', '/Groups');
    assert(closed.status === 503, `the SCIM endpoint with SSO off: ${closed.status}`);
});

finish();
