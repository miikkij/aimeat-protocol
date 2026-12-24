/**
 * @file test/e2e-ai-tools-inventory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The inventory of AI tools the people of a node use (services/ai-tools-inventory/), on
 *   a real node, on the run's backend:
 *     1. a client registration nobody finished shows in the operator's inventory as `unfinished`, on
 *        REST and over MCP (aimeat_admin_agents with view "inventory"), with the limits of what the
 *        node can see; a member, a member's agent and the operator's agent without operator:admin
 *        cannot read it, import into it or invite from it;
 *     2. with the list of approved programs off (the default) nobody is refused. With it on, another
 *        program is refused at the registration and at the sign-in with a message that says who to
 *        ask, and the inventory reads it `refused`; an approved program registers and signs in. A
 *        connected program that is not on the list is refused its renewal before the renewal is
 *        spent, and renews again once the operator approves it. The operator's agent
 *        adds and removes a program and switches the list on and off;
 *     3. the operator's own list as CSV joins the inventory at the size of a network log; a
 *        malformed list and an oversized one are refused whole;
 *     4. the team onboarding's answers show as sums by tool name and name nobody: a count from five
 *        answers, "fewer than five" below it, one answer per person and team; a team keeps who named
 *        what only after its lead asked for names and until the lead stops asking, and the operator's
 *        inventory never does;
 *     5. the operator invites an account to connect a program: one notification that opens the page
 *        where a person connects an AI.
 *   The operator puts both settings back at the end.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ai-tools-inventory
 * @version-history
 *   2026-12-24 — Security review, item 50.5a: 2b asserted 403 PERSON_REQUIRED when the operator's agent
 *     added a program or switched the list off; an agent that holds operator:admin now does both.
 *   2026-12-15 — Rule 2b: 5b reads the notification of the person the operator's AI invited over MCP.
 *   v1.0.1 — 2026-12-06 — 4c and 4d read the tools a lead sees from `ai_onboarding.tools`, the list the
 *     pages commit gave them beside `who`; the suite still read them inside `who`.
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const short = (v: unknown) => JSON.stringify(v).slice(0, 300);
const stamp = Date.now().toString(36).slice(-5);

/** The programs of this run, by the name each states and the id the inventory gives it. */
const UNFINISHED = { name: `Zed Probe ${stamp}`, id: `zed-probe-${stamp}` };
const OTHER = { name: `Other Tool ${stamp}`, id: `other-tool-${stamp}` };
const ROGUE = { name: `Rogue Tool ${stamp}`, id: `rogue-tool-${stamp}` };
const WORK = { name: `Work Chat ${stamp}`, id: `work-chat-${stamp}` };
const REDIRECT = 'http://127.0.0.1/callback';

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
const members: RegisteredOwner[] = [];
let opAgent!: McpAgent, opPlain!: McpAgent, aliceAgent!: McpAgent;
let otherClient = '', workClient = '', workRefresh = '';
let teamId = '';

const setConfig = (token: string, path: string, value: unknown) =>
    json('/v1/admin/config', { method: 'PUT', headers: auth(token), body: JSON.stringify({ changes: [{ path, value }] }) });
const register = (name: string) => fetch(`${BASE}/v1/mcp/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }),
}).then(async r => ({ status: r.status, body: await r.json() as any }));
/** The authorize step without following its redirect: 302 to the consent page, or the refusal as JSON. */
const authorize = async (clientId: string) => {
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, state: 'inv', ...authorizeParams(mcpPkce(BASE)) });
    const r = await fetch(`${BASE}/v1/mcp/authorize?${q}`, { redirect: 'manual' });
    const text = await r.text();
    // A redirect has no JSON body; a refusal has.
    const body: any = text.startsWith('{') ? JSON.parse(text) : null;
    return { status: r.status, body };
};
const tokenCall = (body: Record<string, unknown>) => fetch(`${BASE}/v1/mcp/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then(async r => ({ status: r.status, body: await r.json() as any }));

type Row = { program: string; name: string; state: string; sources: string[]; approved: boolean; stale: boolean; agents: number; answers?: number; answers_fewer_than?: number; imported_rows?: number; refused_at?: string; invited_at?: string };
/** The operator's inventory, filtered by text. */
async function inventory(q = '', token = op.token): Promise<{ programs: Row[]; matched: number; totals: Record<string, number>; limits: string[]; approved_clients: { on: boolean; list: string[] } }> {
    const r = await json(`/v1/admin/ai-tools?limit=500${q ? `&q=${encodeURIComponent(q)}` : ''}`, { headers: auth(token) });
    assert(r.status === 200, `inventory: ${r.status} ${short(r.body)}`);
    return r.body.data;
}
const rowOf = async (id: string): Promise<Row | undefined> => (await inventory(id)).programs.find(p => p.program === id);

console.log('\n=== The inventory of AI tools: what connected, the approved programs, the answers and the import ===\n');

try {
    console.log('Setup');
    await test('An operator with two agents, a lead, five members and a team', async () => {
        op = await setupOperator(BASE, ADMIN_PW, `invop${stamp}`);
        alice = await registerOwner(BASE, `invalice${stamp}`);
        bob = await registerOwner(BASE, `invbob${stamp}`);
        members.push(bob);
        for (const n of ['carol', 'dave', 'erin', 'frank']) members.push(await registerOwner(BASE, `inv${n}${stamp}`));
        opAgent = await makeAgent(BASE, op, ['operator:admin'], `invadm${stamp}`);
        opPlain = await makeAgent(BASE, op, ['memory:read'], `invplain${stamp}`);
        aliceAgent = await makeAgent(BASE, alice, ['organism:read', 'organism:write', 'memory:read'], `invai${stamp}`);
        const made = await json('/v1/teams/setup', {
            method: 'POST', headers: auth(alice.token),
            body: JSON.stringify({ dry_run: false, teams: [{ name: `Inventory team ${stamp}`, language: 'en', members: members.map(m => m.name) }] }),
        });
        assert(made.status === 201, `team: ${made.status} ${short(made.body)}`);
        teamId = made.body.data.teams[0].organism_id;
        for (const m of members) {
            const joined = await json(`/v1/organisms/${teamId}/invitations/accept`, { method: 'POST', headers: auth(m.token), body: '{}' });
            assert(joined.status < 300, `${m.name} joins: ${joined.status} ${short(joined.body)}`);
        }
    });

    console.log('\n1. What tried to connect');
    await test('1a. A registration nobody finished shows as unfinished, with the limits of what the node sees', async () => {
        const reg = await register(UNFINISHED.name);
        assert(reg.status === 201 && typeof reg.body.client_id === 'string', `register: ${reg.status} ${short(reg.body)}`);
        const inv = await inventory(UNFINISHED.id);
        const row = inv.programs.find(p => p.program === UNFINISHED.id);
        assert(row?.program === UNFINISHED.id, `the program has a row: ${short(inv.programs)}`);
        assert(row.state === 'unfinished' && row.name === UNFINISHED.name && row.sources.join() === 'registration', `the row: ${short(row)}`);
        assert(row.approved === false && row.stale === false && row.agents === 0, `the row's marks: ${short(row)}`);
        assert(inv.approved_clients.on === false, `the list of approved programs is off by default: ${short(inv.approved_clients)}`);
        const limits = inv.limits.join(' ');
        assert(limits.includes('sees only the programs that contact it') && limits.includes('own statement') && limits.includes('does not stop'), `the limits are said: ${limits}`);
    });

    await test('1b. The same registration again makes no second row', async () => {
        const again = await register(UNFINISHED.name);
        assert(again.status === 201, `register again: ${again.status}`);
        const inv = await inventory(UNFINISHED.id);
        assert(inv.programs.filter(p => p.program === UNFINISHED.id).length === 1 && inv.matched === 1, `one row per program: ${short(inv.programs)}`);
    });

    await test('1c. The operator\'s AI reads the same row over MCP, and the agent list is unchanged', async () => {
        const ai = await openSession(BASE, opAgent.token, 'inventory-operator-ai');
        const inv = await callTool(ai, 'aimeat_admin_agents', { view: 'inventory', q: UNFINISHED.id });
        assert(!inv.isError, `inventory over MCP: ${inv.text.slice(0, 300)}`);
        assert(inv.data.programs.length === 1 && inv.data.programs[0].program === UNFINISHED.id && inv.data.programs[0].state === 'unfinished', `the row: ${short(inv.data.programs)}`);
        assert(Array.isArray(inv.data.limits) && inv.data.limits.length >= 3, 'the limits come with the answer');
        const agents = await callTool(ai, 'aimeat_admin_agents', { limit: 3 });
        assert(!agents.isError && Array.isArray(agents.data) && agents.data.length === 3 && typeof agents.data[0].gaii === 'string', `the agent list: ${agents.text.slice(0, 200)}`);
        const bad = await callTool(ai, 'aimeat_admin_agents', { view: 'inventory', state: 'nonsense' });
        assert(bad.isError, `an unknown state is refused: ${bad.text.slice(0, 200)}`);
    });

    await test('1d. A member, a member\'s agent and the operator\'s agent without operator:admin cannot read, import or invite', async () => {
        for (const [who, token] of [['member', alice.token], ['member agent', aliceAgent.token], ['operator agent without the word', opPlain.token]] as const) {
            const read = await json('/v1/admin/ai-tools', { headers: auth(token) });
            assert(read.status === 403, `${who} reads: ${read.status} ${short(read.body)}`);
            assert(!JSON.stringify(read.body).includes(UNFINISHED.id), `${who} sees no row`);
            const imp = await json('/v1/admin/ai-tools/import', { method: 'POST', headers: auth(token), body: JSON.stringify({ csv: `program\nSneaky ${stamp}\n` }) });
            assert(imp.status === 403, `${who} imports: ${imp.status}`);
            const invite = await json('/v1/admin/ai-tools/invite', { method: 'POST', headers: auth(token), body: JSON.stringify({ program: UNFINISHED.id, owners: [bob.name] }) });
            assert(invite.status === 403, `${who} invites: ${invite.status}`);
        }
        const ai = await openSession(BASE, aliceAgent.token, 'inventory-member-ai');
        const viaMcp = await callTool(ai, 'aimeat_admin_agents', { view: 'inventory' });
        assert(viaMcp.isError && !viaMcp.text.includes(UNFINISHED.id), `a member's AI over MCP: ${viaMcp.text.slice(0, 200)}`);
        assert((await rowOf(`sneaky-${stamp}`)) === undefined, 'a refused import wrote nothing');
    });

    console.log('\n2. The list of approved programs');
    await test('2a. With the list off nobody is refused: another program registers, begins a sign-in and a person signs in with a third', async () => {
        const other = await register(OTHER.name);
        assert(other.status === 201, `register: ${other.status} ${short(other.body)}`);
        otherClient = other.body.client_id;
        const begun = await authorize(otherClient);
        assert(begun.status === 302, `authorize goes on to the consent page: ${begun.status} ${short(begun.body)}`);
        // A whole sign-in with a third program: consent as alice for her agent, then the code for a token.
        const work = await register(WORK.name);
        assert(work.status === 201, `register: ${work.status}`);
        workClient = work.body.client_id;
        const pkce = mcpPkce(BASE);
        const consent = await json('/v1/mcp/authorize-consent', {
            method: 'POST', headers: { Accept: 'application/json' },
            body: JSON.stringify({ client_id: workClient, gaii: aliceAgent.gaii, owner_token: alice.token, state: 'inv', redirect_uri: REDIRECT, ...authorizeParams(pkce) }),
        });
        assert(consent.status === 200 && typeof consent.body.redirect_url === 'string', `consent: ${consent.status} ${short(consent.body)}`);
        const code = new URL(consent.body.redirect_url).searchParams.get('code') ?? '';
        const tok = await tokenCall({ grant_type: 'authorization_code', code, client_id: workClient, redirect_uri: REDIRECT, ...tokenParams(pkce) });
        assert(tok.status === 200 && typeof tok.body.refresh_token === 'string', `token: ${tok.status} ${short(tok.body)}`);
        workRefresh = tok.body.refresh_token;
        const row = await rowOf(WORK.id);
        assert(row?.state === 'connected' && row.sources.includes('sign-in'), `a program a person signed in with reads connected: ${short(row)}`);
        assert((await rowOf(OTHER.id))?.state === 'unfinished', 'the other one is unfinished');
    });

    await test('2b. The operator\'s agent adds a program and takes one off, and switches the list on, off and on again', async () => {
        const add = await setConfig(opAgent.token, 'agents.approved_client_list', [UNFINISHED.id, OTHER.id]);
        assert(add.status === 200, `the agent sets the list: ${add.status} ${short(add.body)}`);
        const added = await inventory(UNFINISHED.id);
        assert([...added.approved_clients.list].sort().join() === [UNFINISHED.id, OTHER.id].sort().join(), `both are on it: ${short(added.approved_clients)}`);
        const drop = await setConfig(opAgent.token, 'agents.approved_client_list', [UNFINISHED.id]);
        assert(drop.status === 200, `the agent takes a program off: ${drop.status} ${short(drop.body)}`);
        const on = await setConfig(opAgent.token, 'agents.approved_clients', true);
        assert(on.status === 200, `the agent switches the list on: ${on.status} ${short(on.body)}`);
        const off = await setConfig(opAgent.token, 'agents.approved_clients', false);
        assert(off.status === 200, `the agent switches it off: ${off.status} ${short(off.body)}`);
        assert((await inventory(UNFINISHED.id)).approved_clients.on === false, 'it is off');
        const again = await setConfig(opAgent.token, 'agents.approved_clients', true);
        assert(again.status === 200, `and on again: ${again.status} ${short(again.body)}`);
        const bad = await setConfig(op.token, 'agents.approved_client_list', ['Not An Id']);
        assert(bad.status === 400, `an entry that is not a program id is refused: ${bad.status} ${short(bad.body)}`);
        const inv = await inventory(UNFINISHED.id);
        assert(inv.approved_clients.on === true && inv.approved_clients.list.join() === UNFINISHED.id, `the inventory says so: ${short(inv.approved_clients)}`);
        assert(inv.programs[0]?.approved === true, 'the approved program is marked');
    });

    await test('2c. With the list on, another program is refused at the registration with who to ask, and reads refused', async () => {
        const rogue = await register(ROGUE.name);
        assert(rogue.status === 403 && rogue.body.error === 'access_denied' && rogue.body.reason === 'CLIENT_NOT_APPROVED', `refused: ${rogue.status} ${short(rogue.body)}`);
        const said = String(rogue.body.error_description);
        assert(said.includes(`"${ROGUE.name}"`) && /Ask .+ to approve it/.test(said) && said.includes(ROGUE.id), `the message names the program and who to ask: ${said}`);
        assert(!('client_id' in rogue.body), 'no client was made');
        const row = await rowOf(ROGUE.id);
        assert(row?.state === 'refused' && typeof row.refused_at === 'string' && row.approved === false, `the row: ${short(row)}`);
        const approved = await register(UNFINISHED.name);
        assert(approved.status === 201, `an approved program registers: ${approved.status} ${short(approved.body)}`);
    });

    await test('2d. A program registered before the list came on is refused at its sign-in, and an approved one goes on', async () => {
        const begun = await authorize(otherClient);
        assert(begun.status === 403 && begun.body?.error === 'access_denied' && begun.body?.reason === 'CLIENT_NOT_APPROVED', `refused: ${begun.status} ${short(begun.body)}`);
        const consent = await json('/v1/mcp/authorize-consent', {
            method: 'POST', headers: { Accept: 'application/json' },
            body: JSON.stringify({ client_id: otherClient, gaii: aliceAgent.gaii, owner_token: alice.token, redirect_uri: REDIRECT, ...authorizeParams(mcpPkce(BASE)) }),
        });
        assert(consent.status === 403 && consent.body.reason === 'CLIENT_NOT_APPROVED', `the consent submission too: ${consent.status} ${short(consent.body)}`);
        assert((await rowOf(OTHER.id))?.state === 'refused', 'the inventory reads it refused');
        const fine = await register(UNFINISHED.name);
        const goesOn = await authorize(fine.body.client_id);
        assert(goesOn.status === 302, `an approved program's sign-in goes on: ${goesOn.status} ${short(goesOn.body)}`);
    });

    await test('2e. A connected program off the list is refused its renewal unspent, and renews once the operator approves it', async () => {
        const refused = await tokenCall({ grant_type: 'refresh_token', refresh_token: workRefresh, client_id: workClient, resource: mcpPkce(BASE).resource });
        assert(refused.status === 400 && refused.body.error === 'invalid_grant' && refused.body.reason === 'CLIENT_NOT_APPROVED', `refused: ${refused.status} ${short(refused.body)}`);
        assert(String(refused.body.error_description).includes(`"${WORK.name}"`), `it names the program: ${short(refused.body)}`);
        assert((await rowOf(WORK.id))?.state === 'refused', 'the inventory reads it refused');
        const approve = await setConfig(op.token, 'agents.approved_client_list', [UNFINISHED.id, WORK.id]);
        assert(approve.status === 200, `the operator approves it: ${approve.status} ${short(approve.body)}`);
        const renewed = await tokenCall({ grant_type: 'refresh_token', refresh_token: workRefresh, client_id: workClient, resource: mcpPkce(BASE).resource });
        assert(renewed.status === 200 && typeof renewed.body.access_token === 'string', `the same renewal works now: ${renewed.status} ${short(renewed.body)}`);
    });

    await test('2f. The operator in person switches the list off, and the refused program registers', async () => {
        const off = await setConfig(op.token, 'agents.approved_clients', false);
        assert(off.status === 200, `off: ${off.status} ${short(off.body)}`);
        const rogue = await register(ROGUE.name);
        assert(rogue.status === 201, `nobody is refused again: ${rogue.status} ${short(rogue.body)}`);
        assert((await rowOf(ROGUE.id))?.state === 'unfinished', 'and its row reads unfinished');
    });

    console.log('\n3. The operator\'s own list');
    await test('3a. A network log of three thousand lines joins the inventory as the programs it names', async () => {
        const names = [`Log Tool A ${stamp}`, `Log Tool B ${stamp}`, OTHER.name];
        const lines = ['timestamp;user;application'];
        for (let i = 0; i < 3000; i++) lines.push(`2026-11-${String(1 + (i % 28)).padStart(2, '0')}T08:00:00Z;person${i % 200};"${names[i % 3]}"`);
        const r = await json('/v1/admin/ai-tools/import', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ csv: lines.join('\r\n') }) });
        assert(r.status === 201, `import: ${r.status} ${short(r.body)}`);
        assert(r.body.data.rows === 3000 && r.body.data.programs === 3 && r.body.data.added === 2 && r.body.data.updated === 1, `the counts: ${short(r.body.data)}`);
        const a = await rowOf(`log-tool-a-${stamp}`);
        assert(a?.state === 'reported' && a.imported_rows === 1000 && a.sources.join() === 'import', `a program only the list names reads reported: ${short(a)}`);
        const other = await rowOf(OTHER.id);
        assert(other?.imported_rows === 1000 && other.sources.includes('registration') && other.sources.includes('import'), `a known program keeps its row: ${short(other)}`);
        assert(!JSON.stringify(await inventory(stamp)).includes('person1'), 'no other column of the list is kept');
    });

    await test('3b. A malformed list and an oversized one are refused whole', async () => {
        const before = (await inventory()).totals.all;
        const open = await json('/v1/admin/ai-tools/import', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ csv: `program\nGood ${stamp}\n"Open quote ${stamp}\n` }) });
        expectRefusal(open, 400, 'INVALID_INPUT');
        const noName = await json('/v1/admin/ai-tools/import', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ csv: `program,last_seen\nGood ${stamp},2026-11-01\n,2026-11-02\n` }) });
        expectRefusal(noName, 400, 'INVALID_INPUT');
        const notText = await json('/v1/admin/ai-tools/import', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ csv: ['program', 'x'] }) });
        assert(notText.status === 400, `a list that is not text: ${notText.status}`);
        const big = await json('/v1/admin/ai-tools/import', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ csv: `program\n${`Big ${stamp} tool\n`.repeat(40_000)}` }) });
        expectRefusal(big, 413, 'TOO_LARGE');
        const long = await json('/v1/admin/ai-tools/import', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ csv: `program\n${'t\n'.repeat(5001)}` }) });
        expectRefusal(long, 413, 'TOO_LARGE');
        assert((await inventory()).totals.all === before, 'nothing was written');
        assert((await rowOf(`good-${stamp}`)) === undefined, 'not even the good line of a refused list');
    });

    await test('3c. The operator\'s AI imports over MCP', async () => {
        const ai = await openSession(BASE, opAgent.token, 'inventory-import-ai');
        const r = await callTool(ai, 'aimeat_admin_agents', { action: 'import', csv: `program\nChat Import ${stamp}\n` });
        assert(!r.isError && r.data.added === 1, `import over MCP: ${r.text.slice(0, 200)}`);
        const bad = await callTool(ai, 'aimeat_admin_agents', { action: 'import', csv: `program\n"open ${stamp}\n` });
        assert(bad.isError && bad.text.startsWith('INVALID_INPUT'), `a malformed list over MCP: ${bad.text.slice(0, 200)}`);
    });

    console.log('\n4. The onboarding answers');
    const SHARED = `Team Helper ${stamp}`;
    const RARE = `Rare Helper ${stamp}`;
    await test('4a. Five members answer; the operator sees a sum by tool name, "fewer than five" for a rare tool, and no person', async () => {
        const st = await json(`/v1/teams/status?organism_id=${teamId}`, { headers: auth(bob.token) });
        assert(st.body.data.teams[0].ai_onboarding.tool_names_kept === false && st.body.data.teams[0].ai_onboarding.tools_answered === false, `before: ${short(st.body.data.teams[0].ai_onboarding)}`);
        for (const [i, m] of members.entries()) {
            const r = await json(`/v1/teams/${teamId}/onboarding`, { method: 'POST', headers: auth(m.token), body: JSON.stringify({ ai_tools: i === 0 ? [SHARED, RARE] : [SHARED] }) });
            assert(r.status === 201, `${m.name} answers: ${r.status} ${short(r.body)}`);
            assert(r.body.data.ai_tools.counted === (i === 0 ? 2 : 1) && r.body.data.ai_tools.names_kept === false && r.body.data.ai_tools.already_answered === false, `the outcome: ${short(r.body.data.ai_tools)}`);
            assert(!('ai_tools' in r.body.data.entry), 'the team\'s line holds no tool name');
        }
        const shared = await rowOf(`team-helper-${stamp}`);
        assert(shared?.state === 'reported' && shared.answers === 5 && shared.sources.join() === 'survey', `the sum: ${short(shared)}`);
        const rare = await rowOf(`rare-helper-${stamp}`);
        assert(rare && rare.answers === undefined && rare.answers_fewer_than === 5, `under five answers the count is left out: ${short(rare)}`);
        const all = JSON.stringify(await inventory());
        for (const m of members) assert(!all.includes(m.name), `the inventory names nobody: ${m.name}`);
    });

    await test('4b. A second answer of the same person counts nothing, and the lead sees no tools while names are not kept', async () => {
        const again = await json(`/v1/teams/${teamId}/onboarding`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ ai_tools: [SHARED, `Third ${stamp}`] }) });
        assert(again.status === 200 && again.body.data.ai_tools.already_answered === true && again.body.data.ai_tools.counted === 0, `again: ${again.status} ${short(again.body.data)}`);
        assert((await rowOf(`team-helper-${stamp}`))?.answers === 5, 'the sum is unchanged');
        assert((await rowOf(`third-${stamp}`)) === undefined, 'and the new name is not added');
        const lead = await json(`/v1/teams/status?organism_id=${teamId}`, { headers: auth(alice.token) });
        const ob = lead.body.data.teams[0].ai_onboarding;
        assert(ob.who.length === 5 && ob.who.every((w: any) => !('ai_tools' in w)), `the lead sees who did it and no tools: ${short(ob)}`);
        const mine = await json(`/v1/teams/status?organism_id=${teamId}`, { headers: auth(bob.token) });
        assert(mine.body.data.teams[0].ai_onboarding.tools_answered === true, 'the member is told they answered');
    });

    await test('4c. Only a lead asks for names; after that the team keeps who named what, and the inventory still names nobody', async () => {
        const byMember = await json('/v1/teams/setup', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ dry_run: false, teams: [{ organism_id: teamId, ai_tool_names: true }] }) });
        const kept = await json(`/v1/teams/status?organism_id=${teamId}`, { headers: auth(alice.token) });
        assert(kept.body.data.teams[0].ai_onboarding.tool_names_kept === false, `a member's request changes nothing: ${byMember.status} ${short(byMember.body?.data ?? byMember.body)}`);
        const byLead = await json('/v1/teams/setup', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ dry_run: false, teams: [{ organism_id: teamId, ai_tool_names: true }] }) });
        assert(byLead.status < 300, `the lead asks for names: ${byLead.status} ${short(byLead.body)}`);
        const ai = await openSession(BASE, aliceAgent.token, 'inventory-onboarding-ai');
        const st = await callTool(ai, 'aimeat_team_status', { organism_id: teamId });
        assert(!st.isError && st.data.teams[0].ai_onboarding.tool_names_kept === true, `the AI can say names are kept before it asks: ${st.text.slice(0, 200)}`);
        const r = await callTool(ai, 'aimeat_team_onboarding_done', { organism_id: teamId, ai_tools: [SHARED, `Lead Only ${stamp}`] });
        assert(!r.isError && r.data.ai_tools.names_kept === true && r.data.ai_tools.counted === 2, `the lead's own answer over MCP: ${r.text.slice(0, 300)}`);
        const lead = await json(`/v1/teams/status?organism_id=${teamId}`, { headers: auth(alice.token) });
        // The tools are their own list beside `who` (services/team/status.ts): an answer is its own line.
        const tools = (lead.body.data.teams[0].ai_onboarding.tools ?? []) as { account: string; ai_tools: string[] }[];
        assert(tools.find(w => w.account === alice.name)?.ai_tools?.join() === `${SHARED},Lead Only ${stamp}`, `the team's record keeps it: ${short(tools)}`);
        assert(tools.every(w => w.account === alice.name), `answers given before the change stay without names: ${short(tools)}`);
        const member = await json(`/v1/teams/status?organism_id=${teamId}`, { headers: auth(bob.token) });
        assert(member.body.data.teams[0].ai_onboarding.who === undefined, 'a member sees no list');
        assert((await rowOf(`team-helper-${stamp}`))?.answers === 6, 'the sum counts the lead');
        assert(!JSON.stringify(await inventory()).includes(alice.name), 'the inventory still names nobody');
    });

    await test('4d. The lead stops asking for names: the names kept so far are removed, and that people answered stays', async () => {
        const off = await json('/v1/teams/setup', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ dry_run: false, teams: [{ organism_id: teamId, ai_tool_names: false }] }) });
        assert(off.status < 300, `the lead switches names off: ${off.status} ${short(off.body)}`);
        const lead = await json(`/v1/teams/status?organism_id=${teamId}`, { headers: auth(alice.token) });
        const ob = lead.body.data.teams[0].ai_onboarding;
        assert(ob.tool_names_kept === false && ob.tools_answered === true, `the setting and the lead's own answer: ${short(ob)}`);
        assert(ob.who.length === 6 && ob.who.every((w: any) => !('ai_tools' in w)) && ob.tools === undefined, `no line keeps a tool name: ${short(ob)}`);
        assert((await rowOf(`team-helper-${stamp}`))?.answers === 6, 'the sums are unchanged');
    });

    console.log('\n5. From a row to a managed agent');
    await test('5a. The operator invites an account to connect a program; the person gets one notification that opens the connect page', async () => {
        const r = await json('/v1/admin/ai-tools/invite', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ program: `rare-helper-${stamp}`, owners: [bob.name, `nobody${stamp}`] }) });
        assert(r.status === 201, `invite: ${r.status} ${short(r.body)}`);
        assert(r.body.data.invited === 1 && r.body.data.connect_url === '/v1/profile?tab=mcp', `the answer: ${short(r.body.data)}`);
        assert(r.body.data.owners.find((o: any) => o.owner === bob.name)?.result === 'invited' && r.body.data.owners.find((o: any) => o.owner === `nobody${stamp}`)?.result === 'not_found', `per account: ${short(r.body.data.owners)}`);
        const bell = await json('/v1/notifications', { headers: auth(bob.token) });
        const notes = ((bell.body.data?.notifications ?? bell.body.data?.items ?? []) as any[]).filter(n => n.type === 'ai_tool_invite');
        assert(notes.length === 1 && String(notes[0].title).includes(RARE) && String(notes[0].link).includes('tab=mcp'), `bob's notification: ${short(notes)}`);
        assert(typeof (await rowOf(`rare-helper-${stamp}`))?.invited_at === 'string', 'the row says when');
    });

    await test('5b. A program the inventory does not hold, and a call with no account, are refused; the operator\'s AI invites over MCP', async () => {
        const unknown = await json('/v1/admin/ai-tools/invite', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ program: `never-seen-${stamp}`, owners: [bob.name] }) });
        expectRefusal(unknown, 404, 'NOT_FOUND');
        const nobody = await json('/v1/admin/ai-tools/invite', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ program: `rare-helper-${stamp}`, owners: [] }) });
        assert(nobody.status === 400, `no account: ${nobody.status}`);
        const ai = await openSession(BASE, opAgent.token, 'inventory-invite-ai');
        const r = await callTool(ai, 'aimeat_admin_agents', { action: 'invite', program: `rare-helper-${stamp}`, owners: [members[1].name] });
        assert(!r.isError && r.data.invited === 1, `invite over MCP: ${r.text.slice(0, 200)}`);
        const bell = await json('/v1/notifications', { headers: auth(members[1].token) });
        const notes = ((bell.body.data?.notifications ?? bell.body.data?.items ?? []) as any[]).filter(n => n.type === 'ai_tool_invite');
        assert(notes.length === 1, `the invited person's notification: ${short(notes)}`);
        const missing = await callTool(ai, 'aimeat_admin_agents', { action: 'invite', program: `never-seen-${stamp}`, owners: [bob.name] });
        assert(missing.isError && missing.text.startsWith('NOT_FOUND'), `an unknown program over MCP: ${missing.text.slice(0, 200)}`);
    });
} finally {
    // Both settings back, so a suite after this one on the same node starts from the defaults.
    if (op) {
        await setConfig(op.token, 'agents.approved_clients', false).catch(() => undefined);
        await setConfig(op.token, 'agents.approved_client_list', []).catch(() => undefined);
    }
}

finish();
