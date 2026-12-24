/**
 * @file test/e2e-ai-permission.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission to use AI on an organism's material: a manager writes down what the one
 *   whose material it is has allowed, and the node follows it when an AI reads. One member's AI is
 *   Claude Code and another's is Copilot; the permission names Claude, so one reads and the other is told
 *   why it does not, while both people read everything. Over REST, the node MCP and the CLI handler; the
 *   refusals are followed by a read. The rules in detail are test/unit/ai-permission.test.ts.
 * @structure p01..p10 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ai-permission
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
const WORDS = ['organism:write', 'organism:read', 'organism:invite', 'memory:read', 'memory:write'];
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';
const GIVER = 'Ann, Harbour Ltd';
const FACT = `The quay is 412 metres long ${stamp}`;
const PRICE = `The contract price is 90 000 ${stamp}`;
const MANIFEST = { manifestVersion: '1', name: 'Material', kind: 'project',
    objectTypes: [{ name: 'item', namespace: 'shared.items', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:item@1' }] };

console.log('\n=== The permission to use AI on an organism\'s material ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, carol!: RegisteredOwner, dave!: RegisteredOwner;
let claude!: McpSession, copilot!: McpSession, claudeAgent!: McpAgent, copilotAgent!: McpAgent;
let team = '', plans = '', contracts = '';

const path = () => `/v1/organisms/${team}/ai-permission`;
const read = (who: { token: string }) => json(path(), { headers: auth(who.token) });
const view = async (who: { token: string }) => (await read(who)).body.data;
const post = (who: { token: string }, body: unknown) => json(path(), { method: 'POST', headers: auth(who.token), body: JSON.stringify(body) });
const code = (r: { status: number; body: any }) => `${r.status} ${r.body.error?.code}`;
const records = async (who: { token: string }, ws: string) => {
    const r = await json(`/v1/organisms/${team}/workspace/records?ws=${ws}&space=item`, { headers: auth(who.token) });
    assert(r.status === 200, `records: ${code(r)}`);
    return { text: JSON.stringify(r.body.data.records), notice: r.body.data.ai_permission ?? r.body.meta?.ai_permission };
};
const ask = (ai: McpSession, ws: string, id: string) => callTool(ai, 'aimeat_workspace_read', { organism_id: team, ws, ids: [id] });
const cli = async (input: Record<string, unknown>) => {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_ai_permission')!;
    return await tool.handler({ client: new AimeatClient(BASE, copilotAgent.token), config: {} as never, agentPath: 'e2e' }, input as never) as any;
};
const notesOf = async (who: RegisteredOwner, type: string) => {
    const r = await json('/v1/notifications?limit=100', { headers: auth(who.token) });
    return ((r.body.data.notifications ?? r.body.data.items ?? []) as any[]).filter(n => (n.type ?? n.value?.type) === type);
};
const workspace = async (name: string, id: string, text: string) => {
    const w = await json(`/v1/organisms/${team}/workspaces`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name, manifest: MANIFEST }) });
    assert(w.status === 201, `workspace ${name}: ${code(w)}`);
    const ws = w.body.data.ws as string;
    const p = await json(`/v1/organisms/${team}/workspace/records/publish`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws, namespace: 'shared.items', records: [{ id, value: { name: text } }] }) });
    assert(p.status === 200 && p.body.data.published === 1, `publish in ${name}: ${code(p)}`);
    const g = await json(`/v1/organisms/${team}/workspace-access/grant`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws, grantee: carol.name, role: 'viewer' }) });
    assert(g.status === 200, `Carol may read ${name}: ${code(g)}`);
    return ws;
};

await test('p01 POSITIVE CONTROL: with nothing written down both members\' AIs read the team\'s material', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `pop${stamp}`);
    alice = await registerOwner(BASE, `pal${stamp}`, { body: { locale: 'en' } });
    carol = await registerOwner(BASE, `pca${stamp}`, { body: { locale: 'en' } });
    dave = await registerOwner(BASE, `pda${stamp}`);
    claudeAgent = await makeAgent(BASE, alice, WORDS);
    copilotAgent = await makeAgent(BASE, carol, WORDS);
    claude = await openSession(BASE, claudeAgent.token, 'claude', 'claude-code/2.1');
    copilot = await openSession(BASE, copilotAgent.token, 'copilot', 'copilot/1.0');
    const made = await callTool(claude, 'aimeat_team_setup', { dry_run: false, teams: [{ name: 'Harbour project', language: 'en', members: [carol.name] }] });
    assert(!made.isError && made.data.teams[0].problems.length === 0, `setup: ${made.text.slice(0, 300)}`);
    team = made.data.teams[0].organism_id;
    assert((await json(`/v1/organisms/${team}/invitations/accept`, { method: 'POST', headers: auth(carol.token) })).status === 200, 'carol accepts');
    plans = await workspace('Plans', 'quay', FACT);
    contracts = await workspace('Contracts', 'price', PRICE);
    for (const ai of [claude, copilot]) {
        const r = await ask(ai, plans, 'quay');
        assert(!r.isError && r.text.includes(FACT), `${ai.label} reads: ${r.text.slice(0, 300)}`);
    }
    const v = await view(carol);
    assert(v.rule === null && v.you_manage === false && v.programs === undefined, `nothing written down: ${JSON.stringify(v).slice(0, 300)}`);
});

await test('p02 Alice\'s AI writes the customer\'s permission down through MCP; both people read what it says', async () => {
    const r = await callTool(claude, 'aimeat_ai_permission', { action: 'set', organism_id: team, allow: 'named', programs: ['Claude'], given_by: GIVER, until: '2099-06-30', note: 'Contract, section 7' });
    assert(!r.isError, `set: ${r.text.slice(0, 300)}`);
    for (const who of [alice, carol]) {
        const { rule } = await view(who);
        assert(rule?.allow === 'named' && rule.programs.join() === 'claude' && rule.given_by === GIVER && rule.until === '2099-06-30' && rule.by === alice.name, `${who.name} reads: ${JSON.stringify(rule)}`);
    }
    assert((await notesOf(alice, 'ai_permission_named')).length === 1, 'the manager hears what their AI wrote down');
});

await test('p03 the named program reads, the other gets nothing and is told why and whom to ask', async () => {
    const yes = await ask(claude, plans, 'quay');
    assert(!yes.isError && yes.text.includes(FACT), `Claude reads: ${yes.text.slice(0, 300)}`);
    const no = await ask(copilot, plans, 'quay');
    assert(!no.text.includes(FACT), 'Copilot got the material through MCP');
    const said = JSON.stringify(no);
    assert(no.isError && said.includes(GIVER) && said.includes(alice.name) && !said.includes('No manifest'), `what Copilot is told: ${said.slice(0, 600)}`);
    const rest = await records(copilotAgent, plans);
    assert(!rest.text.includes(FACT) && JSON.stringify(rest.notice ?? '').includes(GIVER), `Copilot over REST: ${JSON.stringify(rest).slice(0, 500)}`);
    for (const who of [alice, carol]) assert((await records(who, plans)).text.includes(FACT), `${who.name} reads on their own screen`);
});

await test('p04 a workspace\'s own rule holds there: no AI reads the contracts, and the plans stay as they were', async () => {
    assert((await post(alice, { action: 'set', ws: contracts, allow: 'none' })).status === 200, 'set for the workspace');
    const no = await ask(claude, contracts, 'price');
    assert(!no.text.includes(PRICE), 'Claude got the contract');
    assert((await ask(claude, plans, 'quay')).text.includes(FACT), 'Claude still reads the plans');
    assert((await records(carol, contracts)).text.includes(PRICE), 'Carol reads the contract herself');
    const v = await view(claudeAgent);
    assert(v.your_ai.program === 'claude' && v.your_ai.organism === true && v.your_ai.workspaces[contracts] === false && v.your_ai.workspaces[plans] === true, `what the AI may read: ${JSON.stringify(v.your_ai)}`);
});

await test('p05 Carol\'s AI asks through the CLI handler what it may read, and may not change it', async () => {
    const r = await cli({ action: 'read', organism_id: team });
    const said = JSON.stringify(r);
    assert(said.includes('"organism":false') && said.includes(GIVER), `cli read: ${said.slice(0, 400)}`);
    const before = JSON.stringify((await view(alice)).rule);
    const refused = await cli({ action: 'set', organism_id: team, allow: 'approved', given_by: 'me' }).then(x => JSON.stringify(x), e => String(e?.message ?? e));
    assert(refused.includes('MANAGERS_ONLY'), `cli set: ${refused.slice(0, 300)}`);
    assert(JSON.stringify((await view(alice)).rule) === before, 'the refused set changed the rule');
});

await test('p06 a prompt for an AI that is not connected names the programs, and is not made when no AI may have the material', async () => {
    const url = `/v1/teams/${team}/prompt`;
    const p = await json(url, { headers: auth(carol.token) });
    assert(p.status === 200 && String(p.body.data.prompt).includes('only to these AI programs: claude'), `prompt while only Claude may: ${p.status} ${JSON.stringify(p.body).slice(0, 300)}`);
    assert((await post(alice, { action: 'set', allow: 'local', given_by: GIVER })).status === 200, 'only the server\'s own AI');
    const none = await json(url, { headers: auth(carol.token) });
    assert(code(none) === '409 AI_NOT_ALLOWED', `prompt while no outside AI may: ${none.status}`);
    assert(!(await ask(claude, plans, 'quay')).text.includes(FACT), 'Claude is outside this server and does not read now');
    assert((await post(alice, { action: 'set', allow: 'named', programs: ['claude'], given_by: GIVER })).status === 200, 'the named rule again');
});

await test('p07 a person\'s yes to an AI\'s draft is in the results, and the use is told by program with no person', async () => {
    const draft = await callTool(claude, 'aimeat_workspace_write', { organism_id: team, ws: plans, space: 'item', id: 'summary', value: { name: 'A summary' } });
    assert(!draft.isError, `draft: ${draft.text.slice(0, 300)}`);
    const yes = await json(`/v1/organisms/${team}/publish`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws: plans, namespace: 'shared.items', id: 'summary' }) });
    assert(yes.status === 200, `Alice publishes: ${code(yes)}`);
    let v: any;
    for (let i = 0; i < 20; i++) {
        v = await view(alice);
        if (v.results.length && v.use.some((u: any) => u.refused > 0) && v.use.some((u: any) => u.read > 0)) break;
        await new Promise(r => setTimeout(r, 500));
    }
    assert(v.results.length === 1 && v.results[0].ai.includes('claude') && v.results[0].ws === plans, `results: ${JSON.stringify(v.results)}`);
    assert(v.use.some((u: any) => u.ai.includes('claude') && u.read > 0) && v.use.some((u: any) => u.ai.includes('copilot') && u.refused > 0), `use: ${JSON.stringify(v.use)}`);
    assert(!JSON.stringify(v.use).includes(carol.name), 'the use names a person');
    assert(v.programs.some((p: any) => p.id === 'copilot' && p.people === 1), `programs: ${JSON.stringify(v.programs)}`);
    const seen = await view(carol);
    assert(seen.use === undefined && seen.results === undefined, 'a member who does not manage reads the log');
});

await test('p08 refusals: an outsider, a member, a wrong rule, an agent without the word, no token', async () => {
    const before = JSON.stringify((await view(alice)).rule);
    assert((await read(dave)).status === 404, 'an outsider reads');
    assert((await post(dave, { action: 'clear' })).status === 404, 'an outsider clears');
    assert(code(await post(carol, { action: 'clear' })) === '403 MANAGERS_ONLY', 'a member clears');
    assert((await post(alice, { action: 'set', allow: 'named', programs: [], given_by: GIVER })).status === 400, 'named without programs');
    assert((await post(alice, { action: 'set', allow: 'approved' })).status === 400, 'nobody gave it');
    assert((await post(alice, { action: 'set', allow: 'approved', given_by: GIVER, until: '2020-01-01' })).status === 400, 'a day that has passed');
    assert((await post(alice, { action: 'set', ws: 'ws-none', allow: 'none' })).status === 404, 'a workspace that is not there');
    const reader = await makeAgent(BASE, alice, ['organism:read']);
    assert((await read(reader)).status === 200, 'an agent that may read reads');
    assert((await post(reader, { action: 'clear' })).status === 403, 'an agent without organism:write clears');
    const readerAi = await openSession(BASE, reader.token, 'claude-code');
    const refused = await callTool(readerAi, 'aimeat_ai_permission', { action: 'clear', organism_id: team });
    assert(refused.isError, 'the same agent clears through MCP');
    const kept = await view(alice);
    assert(kept.rule?.allow === 'named', 'the refused clear took the rule away');
    assert((await json(path())).status === 401, 'no token');
    assert(JSON.stringify((await view(alice)).rule) === before, 'a refusal changed the rule');
});

await test('p09 the operator reads how many teams wrote one down, and nothing of what it says', async () => {
    const r = await json('/v1/admin/teams', { headers: auth(operator.token) });
    assert(r.status === 200 && r.body.data.ai_permissions >= 1 && !JSON.stringify(r.body.data).includes(GIVER), `the operator reads: ${JSON.stringify(r.body.data?.ai_permissions)}`);
});

await test('p10 taken away: every member\'s AI reads again, in the workspace too', async () => {
    assert((await post(alice, { action: 'clear', ws: contracts })).status === 200, 'clear the workspace');
    assert(!(await ask(copilot, contracts, 'price')).text.includes(PRICE), 'the team\'s rule holds in the workspace again');
    assert((await post(alice, { action: 'clear' })).status === 200, 'clear the team');
    assert((await ask(copilot, contracts, 'price')).text.includes(PRICE), 'Copilot reads the contract');
    assert((await ask(copilot, plans, 'quay')).text.includes(FACT), 'Copilot reads the plans');
    const v = await view(alice);
    assert(v.rule === null && v.history.length >= 6 && v.history[0].rule === null, `history: ${JSON.stringify(v.history).slice(0, 300)}`);
});

finish();
