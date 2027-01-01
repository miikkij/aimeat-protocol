/**
 * @file test/e2e-cli-handlers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description CLI dispatch handlers that answered differently from their node MCP tool to the same
 *   input and principal (the CLI surface lane, 2026-12-15). Each handler runs as itself against the
 *   test node (CONNECT_CLI_TOOLS, as `aimeat connect call` and /local/call run it), the result is read
 *   back by the reader who needs it, and a second principal is refused where the tool refuses one.
 *     1. aimeat_schedule_create: an agent_task without agent_name runs as the calling agent, or as
 *        target_agent; another owner's agent cannot target this owner's agent.
 *     2. aimeat_operator_ai_config: a budget alone is a proposal and the budget stays; an empty call
 *        answers the current settings; an agent without memory:write-reserved is refused both.
 *     3. aimeat_extension_config_set: config and shared_vault_secrets together are refused INVALID_INPUT
 *        and the extension is unchanged; another owner gets NOT_FOUND.
 *     4. aimeat_storage_download: owner and inline: true answer the text of a small text file and a
 *        handle with a note for a binary file; another owner's agent is refused.
 *     5. aimeat_privacy_proof: read without an id and an action outside the four are refused INVALID_INPUT.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=cli-handlers
 * @version-history
 *   2027-01-02 — 10: organism_update clears a description and a readme that are sent empty.
 *   2026-12-22 — 2: a budget that is no number from 0 to 1000 is refused and the budget stays (F-205c85a6da).
 *   2026-12-15 — 9: a mode change an agent proposes and confirms through operator_agent_configure is shown to the
 *     owner as a notice, as PATCH /v1/agents/:name/mode shows it (change-prover finding on the configure route).
 *   2026-12-15 — 8: a value the catalog schema refuses (granularity weekly, per_page 150) is refused
 *     INVALID_INPUT by the CLI dispatch, as on the node MCP (the developer's decision of 2026-12-15).
 *   2026-12-15 — 7: workspace_transfer exports in the owner's name over the CLI, so its ZIP imports (the
 *     developer's decision of 2026-12-15); the import refused it before.
 *   2026-12-15 — 6: memory_read_public answers the public record and refuses the members one (the developer's
 *     decision of 2026-12-15: the CLI works like the node MCP tool).
 *   2026-12-15 — 2: POST /v1/ai/config refuses the agent with memory:read alone with 403, as its handler does.
 *   2026-12-15 — Initial, with the fixes of the five handlers.
 */
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const STAMP = Date.now().toString(36).slice(-6);
const auth = (token: string, opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { 'Content-Type': 'application/json', ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${token}` } });
const short = (v: unknown): string => String(JSON.stringify(v)).slice(0, 400);

/** Run the CLI dispatch handler of `tool` as `token`, speaking as agent `agent` of `owner`. */
async function cli(tool: string, token: string, input: Record<string, unknown>, who: { agent?: string; owner?: string } = {}): Promise<any> {
    const def = CONNECT_CLI_TOOLS.find(t => t.name === tool);
    assert(def, `${tool} is not in the CLI dispatch table`);
    const agent = who.agent ?? 'e2e';
    return def.handler({ client: new AimeatClient(BASE, token), config: { node_url: BASE, agent, owner: who.owner ?? '' }, agentPath: encodeURIComponent(agent) }, input);
}

console.log('\n=== CLI handlers E2E ===\n');

// The first owner on the runner's emptied database is the operator.
const op = await registerOwner(BASE, `clhop${STAMP}`);
const other = await registerOwner(BASE, `clhot${STAMP}`);

await test('1. schedule_create: an agent_task without agent_name runs as the calling agent or as target_agent; another owner cannot target it', async () => {
    const scopes = ['task:write', 'workflow:read', 'workflow:write'];
    const maker = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhm${STAMP}`, scopes });
    const sibling = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhs${STAMP}`, scopes: ['memory:read'] });
    const base = { kind: 'agent_task', cron: '0 7 * * *', task_title: 'Morning round', task_description: 'Read the notes', enabled: false };
    const agentOf = async (id: string) => {
        const read = await json(`/v1/schedules/${encodeURIComponent(id)}`, auth(op.token));
        assert(read.status === 200, `the owner reads the schedule: ${read.status} ${short(read.body.error)}`);
        return read.body.data.schedule.agentName as string;
    };
    // POST /v1/schedules answers the record as `schedule`.
    const own = await cli('aimeat_schedule_create', maker.token, { ...base, display_name: `own ${STAMP}` }, { agent: maker.name, owner: op.name });
    const ownId = own.data?.schedule?.id as string;
    assert(own.ok === true && typeof ownId === 'string', `no agent_name: ${short(own)}`);
    assert(await agentOf(ownId) === maker.name, 'the schedule does not run as the calling agent');
    const sib = await cli('aimeat_schedule_create', maker.token, { ...base, display_name: `sib ${STAMP}`, target_agent: sibling.name }, { agent: maker.name, owner: op.name });
    const sibId = sib.data?.schedule?.id as string;
    assert(sib.ok === true && typeof sibId === 'string', `target_agent: ${short(sib)}`);
    assert(await agentOf(sibId) === sibling.name, 'the schedule does not run as target_agent');
    // The target resolves under the caller's own owner: another owner's agent names nobody here.
    const stranger = await connectAgentByDevice(BASE, { owner: other.name, ownerToken: other.token, name: `clhx${STAMP}`, scopes });
    const raid = await cli('aimeat_schedule_create', stranger.token, { ...base, display_name: `raid ${STAMP}`, target_agent: maker.name }, { agent: stranger.name, owner: other.name });
    assert(raid.ok === false && raid.error?.code === 'AGENT_NOT_FOUND', `another owner's agent: ${short(raid)}`);
    const mine = await json('/v1/schedules', auth(op.token));
    assert(!JSON.stringify(mine.body.data).includes(`raid ${STAMP}`), 'the refused schedule is on the owner\'s list');
    for (const id of [ownId, sibId]) await json(`/v1/schedules/${encodeURIComponent(id)}`, auth(op.token, { method: 'DELETE' }));
});

await test('2. operator_ai_config: a budget alone is proposed and the budget stays; an empty call reads the settings; an agent without the word is refused', async () => {
    const budgetOf = async () => (await json('/v1/memory/openrouter.settings', auth(op.token))).body.data?.value?.daily_budget_usd ?? null;
    const set = await json('/v1/ai/settings', auth(op.token, { method: 'POST', body: JSON.stringify({ daily_budget_usd: 3 }) }));
    assert(set.status === 200, `the owner sets the budget: ${set.status} ${short(set.body.error)}`);
    const ai = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhai${STAMP}`, scopes: ['memory:read', 'memory:write', 'memory:write-reserved', 'memory:write-as-owner'] });
    const proposal = await cli('aimeat_operator_ai_config', ai.token, { daily_budget_usd: 1 });
    assert(proposal.ok === true && proposal.data?.mode === 'proposal' && typeof proposal.data?.confirm_token === 'string', `a budget alone: ${short(proposal)}`);
    assert(await budgetOf() === 3, 'a proposal changed the budget');
    const view = await cli('aimeat_operator_ai_config', ai.token, {});
    assert(view.ok === true && view.data?.current?.daily_budget_usd === 3, `an empty call: ${short(view)}`);
    const applied = await cli('aimeat_operator_ai_config', ai.token, { daily_budget_usd: 1, confirm_token: proposal.data.confirm_token });
    assert(applied.ok === true && applied.data?.mode === 'applied' && await budgetOf() === 1, `the confirm: ${short(applied)}`);
    // A budget that is no number from 0 to 1000 is refused here too, as POST /v1/ai/settings refuses it.
    for (const usd of ['five', -1, 1001]) {
        const r = await cli('aimeat_operator_ai_config', ai.token, { daily_budget_usd: usd });
        assert(r.ok === false && JSON.stringify(r.error).includes('daily_budget_usd'), `a budget of ${short(usd)}: ${short(r)}`);
    }
    assert(await budgetOf() === 1, 'a refused budget was saved');
    const lesser = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhal${STAMP}`, scopes: ['memory:read'] });
    for (const input of [{}, { daily_budget_usd: 7 }]) {
        const r = await cli('aimeat_operator_ai_config', lesser.token, input);
        assert(r.ok === false && r.error?.code === 'SCOPE_DENIED', `an agent with memory:read alone, ${short(input)}: ${short(r)}`);
    }
    // The route the handler now calls refuses the same agent with the same status.
    const rest = await json('/v1/ai/config', auth(lesser.token, { method: 'POST', body: JSON.stringify({ daily_budget_usd: 7 }) }));
    assert(rest.status === 403 && rest.body.error?.code === 'SCOPE_DENIED', `POST /v1/ai/config as the agent with memory:read alone: ${rest.status} ${short(rest.body.error)}`);
    assert(await budgetOf() === 1, 'a refused call changed the budget');
});

await test('3. extension_config_set: config and shared_vault_secrets together are refused and nothing changes; another owner gets NOT_FOUND', async () => {
    const ext = `clhext${STAMP}`;
    const manifest = `extension: "1.0"\nmetadata:\n  name: "${ext}"\n  version: "1.0.0"\n  description: "A config probe."\n  author: "test"\nrequired_apis:\n  - memory\nactions:\n  - id: ping\n    description: "Answer."\n    method: POST\n    path: "/v1/ext/${ext}/ping"\n    auth: required\n    script: "actions/ping.js"\n`;
    const install = await json('/v1/extensions', auth(op.token, { method: 'POST', body: JSON.stringify({ manifest, scripts: { 'actions/ping.js': 'export default async function () { return { ok: true }; }' } }) }));
    assert(install.status === 201, `install: ${install.status} ${short(install.body.error)}`);
    const detail = async () => {
        const d = await json(`/v1/extensions/${ext}`, auth(op.token));
        const x = d.body.data?.extension ?? d.body.data;
        return JSON.stringify({ shared: x?.shared_vault_secrets, config: x?.config });
    };
    const before = await detail();
    const both = await cli('aimeat_extension_config_set', op.token, { name: ext, config: { greeting: 'hi' }, shared_vault_secrets: [] });
    assert(both.ok === false && both.error?.code === 'INVALID_INPUT', `both fields: ${short(both)}`);
    assert(await detail() === before, `the refused call changed the extension: ${before} → ${await detail()}`);
    const theirs = await cli('aimeat_extension_config_set', other.token, { name: ext, shared_vault_secrets: [] });
    assert(theirs.ok === false && theirs.error?.code === 'NOT_FOUND', `another owner: ${short(theirs)}`);
    await json(`/v1/extensions/${ext}`, auth(op.token, { method: 'DELETE' }));
});

await test('4. storage_download: owner and inline answer the text; a binary file is a handle with a note; another owner\'s agent is refused', async () => {
    const textKey = `clh-note-${STAMP}.txt`;
    const binKey = `clh-pic-${STAMP}.png`;
    const words = `the owner's note ${STAMP}`;
    for (const [key, data, mime] of [[textKey, Buffer.from(words).toString('base64'), 'text/plain'], [binKey, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]).toString('base64'), 'image/png']] as const) {
        const up = await json('/v1/storage', auth(op.token, { method: 'POST', body: JSON.stringify({ key, data, mime_type: mime, visibility: 'owner' }) }));
        assert(up.status === 201, `upload ${key}: ${up.status} ${short(up.body.error)}`);
    }
    const reader = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhr${STAMP}`, scopes: ['storage:read'] });
    const text = await cli('aimeat_storage_download', reader.token, { key: textKey, owner: op.ghii, inline: true });
    assert(text.ok === true && text.data?.mode === 'inline' && text.data?.content_text === words, `inline text: ${short(text)}`);
    const ref = await cli('aimeat_storage_download', reader.token, { key: `${op.ghii}/${textKey}`, inline: true });
    assert(ref.ok === true && ref.data?.content_text === words, `inline by reference: ${short(ref)}`);
    const bin = await cli('aimeat_storage_download', reader.token, { key: binKey, owner: op.ghii, inline: true });
    assert(bin.ok === true && bin.data?.mode === 'handle' && typeof bin.data?.download_url === 'string' && /inline refused/.test(bin.data?.note ?? ''), `a binary file: ${short(bin)}`);
    const handle = await cli('aimeat_storage_download', reader.token, { key: textKey, owner: op.ghii });
    assert(handle.ok === true && handle.data?.mode === 'handle' && handle.data?.content_text === undefined, `without inline: ${short(handle)}`);
    const stranger = await connectAgentByDevice(BASE, { owner: other.name, ownerToken: other.token, name: `clhy${STAMP}`, scopes: ['storage:read'] });
    const raid = await cli('aimeat_storage_download', stranger.token, { key: textKey, owner: op.ghii, inline: true });
    assert(raid.ok === false && raid.data?.content_text === undefined && !JSON.stringify(raid).includes(words), `another owner's agent: ${short(raid)}`);
    for (const key of [textKey, binKey]) await json(`/v1/storage/${key}`, auth(op.token, { method: 'DELETE' }));
});

await test('5. privacy_proof: read without an id and an unknown action are refused INVALID_INPUT; list and read still reach the route', async () => {
    const noId = await cli('aimeat_privacy_proof', op.token, { action: 'read' });
    assert(noId.ok === false && noId.error?.code === 'INVALID_INPUT', `read without an id: ${short(noId)}`);
    const bogus = await cli('aimeat_privacy_proof', op.token, { action: `bogus-${STAMP}` });
    assert(bogus.ok === false && bogus.error?.code === 'INVALID_INPUT', `an unknown action: ${short(bogus)}`);
    const list = await cli('aimeat_privacy_proof', op.token, { action: 'list' });
    assert(list.ok === true && Array.isArray(list.data?.proofs), `list: ${short(list)}`);
    const missing = await cli('aimeat_privacy_proof', other.token, { action: 'read', id: `nope-${STAMP}` });
    assert(missing.ok === false && missing.error?.code === 'NOT_FOUND', `read of an unknown id: ${short(missing)}`);
});

await test('6. memory_read_public: another owner\'s agent reads the public record and is refused the members one, as on the node MCP tool', async () => {
    const pub = `clh.pub.${STAMP}`, mem = `clh.members.${STAMP}`;
    for (const [key, visibility] of [[pub, 'public'], [mem, 'members']] as const) {
        const w = await json('/v1/memory', auth(op.token, { method: 'POST', body: JSON.stringify({ key, value: { note: key }, visibility }) }));
        assert(w.status === 201, `write ${key}: ${w.status} ${short(w.body.error)}`);
    }
    const reader = await connectAgentByDevice(BASE, { owner: other.name, ownerToken: other.token, name: `clhpr${STAMP}`, scopes: ['memory:read'] });
    const open = await cli('aimeat_memory_read_public', reader.token, { gaii: op.ghii, key: pub });
    assert(open.ok === true && open.data?.value?.note === pub, `the public record: ${short(open)}`);
    const members = await cli('aimeat_memory_read_public', reader.token, { gaii: op.ghii, key: mem });
    assert(members.ok === false && members.error?.code === 'ACCESS_DENIED' && !JSON.stringify(members).includes(`"note":"${mem}"`), `the members record: ${short(members)}`);
    for (const key of [pub, mem]) await json(`/v1/memory/${encodeURIComponent(key)}`, auth(op.token, { method: 'DELETE' }));
});

await test('7. workspace_transfer: the owner\'s agent exports over the CLI, the ZIP imports, and the organism lists one more workspace', async () => {
    const o = await json('/v1/organisms', auth(op.token, { method: 'POST', body: JSON.stringify({ name: `CLI transfer ${STAMP}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' }) }));
    assert(o.status === 201, `organism: ${o.status} ${short(o.body.error)}`);
    const orgId = o.body.data.organism.id as string;
    const w = await json(`/v1/organisms/${orgId}/workspaces`, auth(op.token, { method: 'POST', body: JSON.stringify({ name: 'Notes', manifest: { objectTypes: [
        { name: 'note', namespace: `clh${STAMP}.notes`, mode: 'document', backing: 'memory', writeRole: 'member', schemaRef: 'schema:note@1' },
    ] } }) }));
    assert(w.status === 201, `workspace: ${w.status} ${short(w.body.error)}`);
    const agent = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhw${STAMP}`, scopes: ['organism:read', 'organism:write', 'memory:read', 'memory:write'] });
    const exported = await cli('aimeat_workspace_transfer', agent.token, { organism_id: orgId, direction: 'export', ws: w.body.data.ws });
    assert(exported.ok === true && typeof exported.data?.zip_base64 === 'string', `export: ${short(exported)}`);
    const count = async () => ((await json(`/v1/organisms/${orgId}/workspaces`, auth(op.token))).body.data?.workspaces ?? []).length as number;
    const before = await count();
    const imported = await cli('aimeat_workspace_transfer', agent.token, { organism_id: orgId, direction: 'import', zip_base64: exported.data.zip_base64 });
    assert(imported.ok === true, `the import of the CLI's export: ${short(imported)}`);
    assert(await count() === before + 1, 'the organism does not list the imported workspace');
});

await test('8. a value the catalog schema refuses is refused INVALID_INPUT on the CLI, naming the field, as on the node MCP; a valid value passes the check', async () => {
    const agent = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhv${STAMP}`, scopes: ['agent:read', 'memory:read', 'message:read'] });
    const weekly = await cli('aimeat_agent_activity', agent.token, { granularity: 'weekly' }, { agent: agent.name, owner: op.name });
    assert(weekly.ok === false && weekly.error?.code === 'INVALID_INPUT' && (weekly.error?.issues ?? []).some((i: any) => i.field === 'granularity'), `granularity weekly: ${short(weekly)}`);
    const daily = await cli('aimeat_agent_activity', agent.token, { granularity: 'daily' }, { agent: agent.name, owner: op.name });
    assert(daily.ok === true, `granularity daily: ${short(daily)}`);
    const tooMany = await cli('aimeat_message_history', agent.token, { per_page: 150 }, { agent: agent.name, owner: op.name });
    assert(tooMany.ok === false && tooMany.error?.code === 'INVALID_INPUT' && (tooMany.error?.issues ?? []).some((i: any) => i.field === 'per_page'), `per_page 150: ${short(tooMany)}`);
});

await test('9. operator_agent_configure: an agent that moves a sibling into another mode, proposed and confirmed, is shown to the owner', async () => {
    const configurer = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhcf${STAMP}`, scopes: ['agent:permissions', 'agent:write'] });
    const sibling = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhsb${STAMP}`, scopes: ['memory:read'] });
    const notices = async () => ((await json('/v1/notifications', auth(op.token))).body.data?.notifications ?? [])
        .filter((n: any) => n.type === 'agent_mode_set_by_agent' && String(n.title ?? '').includes(sibling.name)).length as number;
    const before = await notices();
    const input = { agent_name: sibling.name, mode: 'workstation' };
    const proposal = await cli('aimeat_operator_agent_configure', configurer.token, input);
    assert(proposal.ok === true && proposal.data?.mode === 'proposal', `propose: ${short(proposal)}`);
    assert(await notices() === before, 'a proposal told the owner of a change that did not happen');
    const applied = await cli('aimeat_operator_agent_configure', configurer.token, { ...input, confirm_token: proposal.data.confirm_token });
    assert(applied.ok === true && applied.data?.mode === 'applied', `confirm: ${short(applied)}`);
    const agents = (await json('/v1/agents', auth(op.token))).body.data.agents as any[];
    assert(agents.find(a => a.name === sibling.name)?.mode === 'workstation', 'the owner does not read the new mode');
    assert(await notices() === before + 1, 'the owner was not told that an agent changed the mode');
});

await test('10. organism_update: an empty description and readme clear them over the CLI, a field left out stays, and another owner\'s agent changes nothing', async () => {
    const o = await json('/v1/organisms', auth(op.token, { method: 'POST', body: JSON.stringify({ name: `CLI edit ${STAMP}`, description: 'An old description', readme: '# An old readme', type: 'project', join_policy: 'invite_only', visibility: 'private' }) }));
    assert(o.status === 201, `organism: ${o.status} ${short(o.body.error)}`);
    const orgId = o.body.data.organism.id as string;
    const read = async () => {
        const r = await json(`/v1/organisms/${orgId}`, auth(op.token));
        assert(r.status === 200, `the owner reads the organism: ${r.status} ${short(r.body.error)}`);
        return { name: r.body.data.organism.name, description: r.body.data.organism.description ?? '', readme: r.body.data.readme ?? '' };
    };
    const scopes = ['organism:read', 'organism:write'];
    const agent = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clhe${STAMP}`, scopes });
    const stranger = await connectAgentByDevice(BASE, { owner: other.name, ownerToken: other.token, name: `clhf${STAMP}`, scopes });

    const first = await cli('aimeat_organism_update', agent.token, { organism_id: orgId, readme: '# A readme' });
    assert(first.ok === true, `write a readme: ${short(first)}`);
    const written = await read();
    assert(written.description === 'An old description' && written.readme === '# A readme', `the field left out stays: ${short(written)}`);

    const refused = await cli('aimeat_organism_update', stranger.token, { organism_id: orgId, description: '', readme: '' }).catch((e: unknown) => ({ ok: false, error: String(e) }));
    assert(refused.ok === false && short(await read()) === short(written), `another owner's agent: ${short(refused)} ${short(await read())}`);

    const cleared = await cli('aimeat_organism_update', agent.token, { organism_id: orgId, description: '', readme: '' });
    assert(cleared.ok === true, `clear: ${short(cleared)}`);
    const after = await read();
    assert(after.description === '' && after.readme === '' && after.name === `CLI edit ${STAMP}`, `both are empty and the name stays: ${short(after)}`);
});

finish();
