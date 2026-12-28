/**
 * @file test/e2e-team-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app one person made becomes the team's, and then every team's of a unit: a member takes
 *   it into use, another member and their AI find it, the unit's lead takes it into use for all the
 *   teams, and the App Catalog, the organism's app list, the build overview and the operator's sums show
 *   it. Over REST, the node MCP and the CLI handler; the refusals are followed by a read. The rules in
 *   detail are test/unit/team-tools.test.ts.
 * @structure w01..w09 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=team-tools
 * @version-history
 *   2026-12-28 — w06c: an unlisted app of one team is not suggested to the other teams.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
const TEAM_WORDS = ['organism:write', 'organism:read', 'organism:invite', 'memory:read', 'memory:write'];
const HOURS = `hours${stamp}.html`;
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';

console.log('\n=== Team tools E2E (one person\'s app becomes everybody\'s) ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner, dave!: RegisteredOwner;
let aliceAi!: McpSession, bobAi!: McpSession, carolAgent!: { token: string };
let project = '', shop = '', unit = '';

const read = (org: string, who: { token: string }) => json(`/v1/teams/${org}/tools`, { headers: auth(who.token) });
const view = async (org: string, who: { token: string }) => (await read(org, who)).body.data;
const post = (org: string, who: { token: string }, body: unknown) => json(`/v1/teams/${org}/tools`, { method: 'POST', headers: auth(who.token), body: JSON.stringify(body) });
const code = (r: { status: number; body: any }) => `${r.status} ${r.body.error?.code}`;
const app = () => `${dave.name}/${HOURS}`;
const cli = async (input: Record<string, unknown>) => {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_team_tools')!;
    return await tool.handler({ client: new AimeatClient(BASE, carolAgent.token), config: {} as never, agentPath: 'e2e' }, input as never) as any;
};
const team = async (ai: McpSession, name: string, members: string[]) => {
    const r = await callTool(ai, 'aimeat_team_setup', { dry_run: false, teams: [{ name, language: 'en', members }] });
    assert(!r.isError && r.data.teams[0].problems.length === 0, `setup ${name}: ${r.text.slice(0, 200)}`);
    return r.data.teams[0].organism_id as string;
};
const publish = async (owner: RegisteredOwner, filename: string, name: string, description: string) => {
    const content = Buffer.from(`<!DOCTYPE html><html><head><title>${name}</title></head><body><h1>${name}</h1></body></html>`).toString('base64');
    const r = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename, name, description, content, tags: [] }) });
    assert(r.status === 201, `publish ${filename}: ${code(r)}`);
};
const notesOf = async (who: RegisteredOwner, type: string) => {
    const r = await json('/v1/notifications?limit=100', { headers: auth(who.token) });
    return ((r.body.data.notifications ?? r.body.data.items ?? []) as any[]).filter(n => (n.type ?? n.value?.type) === type);
};
const similar = async (who: RegisteredOwner, needs: string) =>
    (await json(`/v1/appdev/overview?sections=skills&needs=${encodeURIComponent(needs)}`, { headers: auth(who.token) })).body.data.similar_apps.items as any[];

await test('w01 two teams, a unit over them, and an app Dave made for himself', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `wop${stamp}`);
    alice = await registerOwner(BASE, `wal${stamp}`, { body: { locale: 'en' } });
    bob = await registerOwner(BASE, `wbo${stamp}`, { body: { locale: 'en' } });
    carol = await registerOwner(BASE, `wca${stamp}`);
    dave = await registerOwner(BASE, `wda${stamp}`);
    aliceAi = await openSession(BASE, (await makeAgent(BASE, alice, TEAM_WORDS)).token, 'alice-ai');
    bobAi = await openSession(BASE, (await makeAgent(BASE, bob, TEAM_WORDS)).token, 'bob-ai');
    carolAgent = await makeAgent(BASE, carol, ['organism:read', 'organism:write']);
    project = await team(aliceAi, 'Harbour project', [carol.name]);
    shop = await team(aliceAi, 'Web shop', []);
    unit = await team(bobAi, 'Projects unit', []);
    assert((await json(`/v1/organisms/${project}/invitations/accept`, { method: 'POST', headers: auth(carol.token) })).status === 200, 'carol accepts');
    for (const id of [project, shop]) {
        const asked = await json(`/v1/teams/${id}/unit`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ unit }) });
        assert(asked.status === 200, `ask: ${code(asked)}`);
        const yes = await json(`/v1/teams/${unit}/unit/teams/${id}`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ accept: true }) });
        assert(yes.status === 200, `accept: ${code(yes)}`);
    }
    await publish(dave, HOURS, `Hour log ${stamp}`, `Logs the working hours of a harbour project ${stamp}`);
});

await test('w02 before anybody builds again: the overview names the app, and nobody uses it yet', async () => {
    const found = await similar(alice, `log the working hours of our harbour project ${stamp}`);
    const hit = found.find(a => a.app === app());
    assert(hit && hit.made_by === dave.name && hit.state === 'none' && hit.teams === 0, `similar apps: ${JSON.stringify(found)}`);
});

await test('w03 Carol\'s AI takes it into use through the CLI handler; Alice reads it, and Dave hears of it once', async () => {
    const r = await cli({ action: 'add', organism_id: project, app: app(), note: 'Our weekly hours' });
    assert(JSON.stringify(r).includes(app()), `cli add: ${JSON.stringify(r).slice(0, 300)}`);
    const v = await view(project, alice);
    const row = v.tools.find((t: any) => t.app === app());
    assert(row && row.state === 'team' && row.teams === 1 && row.used.by === carol.name && row.used.note === 'Our weekly hours' && row.url, `Alice reads: ${JSON.stringify(v.tools)}`);
    await post(project, alice, { action: 'add', app: app() });
    const told = await notesOf(dave, 'team_tool_used');
    assert(told.length === 1 && !JSON.stringify(told).includes('Harbour project'), `Dave's notices: ${JSON.stringify(told).slice(0, 400)}`);
});

await test('w04 every member\'s AI sees it when it reads the team, and in the team\'s prompt', async () => {
    const r = await callTool(aliceAi, 'aimeat_team_status', { organism_id: project });
    const tools = r.data.teams[0].tools as any[];
    assert(tools?.some(t => t.app === app() && t.used_for === 'Our weekly hours'), `the team's status: ${JSON.stringify(tools)}`);
    const prompt = String((await json(`/v1/teams/${project}/prompt`, { headers: auth(carol.token) })).body.data.prompt);
    assert(prompt.includes(`Hour log ${stamp}`), 'the prompt names the app');
});

await test('w05 the unit\'s lead takes it into use for all the teams through MCP; the other team has it', async () => {
    const r = await callTool(bobAi, 'aimeat_team_tools', { action: 'everyone', organism_id: unit, app: app() });
    assert(!r.isError && r.data.on === true && r.data.teams === 2, `everyone: ${r.text.slice(0, 300)}`);
    const row = (await view(shop, alice)).tools.find((t: any) => t.app === app());
    assert(row && row.state === 'everyone' && row.from_unit === 'Projects unit' && row.can_remove === false, `the other team: ${JSON.stringify(row)}`);
    assert((await notesOf(alice, 'team_tool_everyone')).length === 2, 'Alice is told for each of her two teams');
});

await test('w06 the App Catalog and the operator\'s sums say how widely it is used, without a team\'s name', async () => {
    const list = await json(`/v1/apps?q=${stamp}&limit=50`, { headers: auth(carol.token) });
    const rows = (list.body.data.apps ?? list.body.data.items) as any[];
    const row = rows.find(a => a.filename === HOURS);
    assert(row?.team_use?.state === 'everyone' && row.team_use.teams === 3, `the catalog row: ${JSON.stringify(row?.team_use)}`);
    const anon = await json(`/v1/apps?q=${stamp}&limit=50`);
    assert(((anon.body.data.apps ?? anon.body.data.items) as any[]).every(a => a.team_use === undefined), 'a visitor who is not signed in gets no team_use');
    const admin = await json('/v1/admin/teams', { headers: auth(operator.token) });
    assert(admin.status === 200 && admin.body.data.apps.used >= 1 && admin.body.data.apps.by_many >= 1, `the operator reads: ${JSON.stringify(admin.body.data?.apps)}`);
});

await test('w06b an AI looks for one of the maker\'s apps by a word, over MCP and the CLI handler', async () => {
    await publish(carol, `crane${stamp}.html`, `Crane booking ${stamp}`, 'Who has the crane');
    await publish(carol, `other${stamp}.html`, `Lunch list ${stamp}`, 'Who eats what');
    const names = (d: any) => d.candidates.map((c: any) => c.name);
    const carolAi = await openSession(BASE, carolAgent.token, 'carol-ai');
    const r = await callTool(carolAi, 'aimeat_team_tools', { organism_id: project, q: 'crane' });
    assert(!r.isError && JSON.stringify(names(r.data)) === JSON.stringify([`Crane booking ${stamp}`]) && r.data.more_candidates === false, `MCP: ${r.text.slice(0, 300)}`);
    const viaCli = (await cli({ organism_id: project, q: 'crane' })).data;
    assert(sameJson(names(viaCli), names(r.data)), `CLI: ${JSON.stringify(viaCli).slice(0, 300)}`);
    assert(names(await view(project, carol)).includes(`Lunch list ${stamp}`), 'without a word the page gets them all');
});

await test('w06c an unlisted app of one team is not suggested to the other teams, and its address still opens it to them', async () => {
    const plan = `plan${stamp}.html`;
    const list = (listing: string) => json(`/v1/apps/${plan}`, { method: 'PATCH', headers: auth(carol.token), body: JSON.stringify({ listing }) });
    await publish(carol, plan, `Quay plan ${stamp}`, 'The plan of the quay');
    assert((await post(project, carol, { action: 'add', app: `${carol.name}/${plan}` })).status === 200, 'the project takes it into use');
    const suggested = async () => {
        const page = (await view(shop, alice)).candidates.map((c: any) => c.app);
        const ai = await callTool(aliceAi, 'aimeat_team_tools', { organism_id: shop, q: 'quay plan' });
        assert(!ai.isError, `Alice's AI reads: ${ai.text.slice(0, 200)}`);
        return [page.includes(`${carol.name}/${plan}`), ai.data.candidates.length > 0].join();
    };
    assert(await suggested() === 'true,true', 'a listed app is suggested');
    assert((await list('unlisted')).status === 200, 'Carol takes it off the lists');
    assert(await suggested() === 'false,false', 'an unlisted app is suggested to another team');
    assert((await view(project, alice)).tools.some((t: any) => t.app === `${carol.name}/${plan}`), 'the team that uses it has it');
    const byAddress = await post(shop, alice, { action: 'add', app: `${carol.name}/${plan}` });
    assert(byAddress.status === 200 && (await view(shop, alice)).tools.some((t: any) => t.app === `${carol.name}/${plan}`), `by its address: ${code(byAddress)}`);
    for (const [org, who] of [[shop, alice], [project, carol]] as const) assert((await post(org, who, { action: 'remove', app: `${carol.name}/${plan}` })).status === 200, 'out of use');
});

await test('w07 refusals: an outsider, a member for everyone, an app that is not open, an agent without the word, no token', async () => {
    const before = JSON.stringify([(await view(project, alice)).tools, (await view(unit, bob)).tools]);
    assert((await read(project, dave)).status === 404, 'an outsider reads');
    assert((await post(project, dave, { action: 'add', app: app() })).status === 404, 'an outsider adds');
    assert(code(await post(project, carol, { action: 'everyone', app: app() })) === '403 LEADS_ONLY', 'a member decides for everyone');
    assert(code(await post(project, alice, { action: 'everyone', app: app() })) === '409 NO_TEAMS', 'a team without teams decides for everyone');
    assert(code(await post(project, alice, { action: 'add', app: `${dave.name}/no-such.html` })) === '404 APP_NOT_FOUND', 'an app that is not there');
    const reader = await makeAgent(BASE, alice, ['organism:read']);
    assert((await read(project, reader)).status === 200, 'an agent that may read reads');
    assert((await post(project, reader, { action: 'remove', app: app() })).status === 403, 'an agent without organism:write removes');
    const readerAi = await openSession(BASE, reader.token, 'reader-ai');
    const refused = await callTool(readerAi, 'aimeat_team_tools', { action: 'remove', organism_id: project, app: app() });
    assert(refused.isError, 'the same agent removes through MCP');
    const kept = await view(project, alice);
    assert(kept.tools.some((t: any) => t.app === app()), 'the refused remove took the app out');
    assert((await post(project, alice, { action: 'add', app: app(), by: 'someone' })).status === 400, 'a field that is not in the contract');
    assert((await json(`/v1/teams/${project}/tools`)).status === 401, 'no token');
    assert(JSON.stringify([(await view(project, alice)).tools, (await view(unit, bob)).tools]) === before, 'a refusal changed something');
});

await test('w08 out of use: the unit ends it, the member takes it out, and the app is still Dave\'s', async () => {
    assert((await post(unit, bob, { action: 'everyone', app: app(), on: false })).body.data.on === false, 'the unit ends it');
    assert((await view(shop, alice)).tools.length === 0, 'the other team has it no more');
    const out = await post(project, carol, { action: 'remove', app: app() });
    assert(out.status === 200 && out.body.data.removed === true, `Carol takes it out: ${code(out)}`);
    assert((await view(project, alice)).tools.length === 0, 'the team\'s list is empty');
    assert((await json(`/v1/apps/${dave.name}/${HOURS}/versions`, { headers: auth(dave.token) })).status === 200, 'the app is there');
});

await test('w09 a deleted app leaves the team\'s list, and a new app of the same name is not in it', async () => {
    assert((await post(project, alice, { action: 'add', app: app() })).status === 200, 'in use again');
    assert((await json(`/v1/apps/${HOURS}`, { method: 'DELETE', headers: auth(dave.token) })).status === 200, 'Dave deletes it');
    await publish(dave, HOURS, `Another ${stamp}`, 'Something else');
    const v = await view(project, alice);
    assert(v.tools.length === 0 && v.not_open_to_you === 0, `after the delete: ${JSON.stringify(v.tools)}`);
});

finish();
