/**
 * @file test/e2e-cli-dispatch-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI dispatch's writes read back as the reader who needs them (Rule 2b). Each handler
 *   in CONNECT_CLI_TOOLS (src/cli/connect/tool-call.ts) runs as itself with the CLI's own client
 *   (AimeatClient) against the test node, which is what `/local/call/<tool>` on a fleet daemon and the
 *   connector MCP run; e2e-connect-serve-loopback proves the daemon carries the calls.
 *
 *   WHAT IS READ BACK, by the owner on the route a person reads with:
 *   - aimeat_group_add_member / _remove_member: GET /v1/groups/:id lists the member, then not;
 *   - aimeat_consent_grant: GET /v1/consent holds its data_pattern and recipient;
 *   - aimeat_board_create: GET /v1/boards gives the visibility asked, not the node's default;
 *   - aimeat_storage_upload with no data_base64: the minted URL is used, and aimeat_storage_download
 *     returns the bytes;
 *   - aimeat_capabilities_create: GET /v1/capabilities/:id gives the summary;
 *   - aimeat_organism_invite_email naming a workspace: the invited person accepts the link and reads it.
 *
 *   THE REFUSALS: another owner's agent changes nothing in the owner's group and reads nothing of the
 *   agent's private capability.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=cli-dispatch-reads
 * @version-history
 *   2026-12-14 — Initial, moved out of e2e-connect-serve-loopback.ts, which is past the 800-line limit (Rule 2b,
 *     stub scan round 2 B7, B8, B9, B10, B14, B24).
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const STAMP = Date.now().toString(36);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const short = (v: unknown) => String(JSON.stringify(v) ?? v).slice(0, 300);

let A: RegisteredOwner;
let B: RegisteredOwner;
let agentToken = '';
let agentGaii = '';
let otherAgent = '';
let groupId = '';

/** Run one CLI handler as itself, with the CLI's own client, as `token`. Answers the node's envelope. */
async function cli(tool: string, token: string, input: Record<string, unknown>): Promise<any> {
    const t = CONNECT_CLI_TOOLS.find((x) => x.name === tool);
    assert(!!t, `${tool} is not in the CLI dispatch table`);
    return t!.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input as never);
}
const ownerGhii = () => `${A.name}@${NODE_ID}`;
const memberIds = async (): Promise<string[]> => {
    const g = await json(`/v1/groups/${groupId}`, { headers: auth(A.token) });
    assert(g.status === 200, `the owner's group read: ${g.status} ${short(g.body.error)}`);
    return ((g.body.data.group?.members ?? []) as Array<{ identifier: string }>).map(m => m.identifier);
};

console.log('\n=== The CLI dispatch: each write read back ===\n');

await test('setup: two owners, each with an agent holding \'*\' and consent:groups; A\'s group with the agent in it', async () => {
    await registerOwner(BASE, `cdop${STAMP}`);   // the node's operator, so A and B are plain owners
    A = await registerOwner(BASE, `cda${STAMP}`);
    B = await registerOwner(BASE, `cdb${STAMP}`);
    const words = ['*', 'memory:read-as-owner', 'consent:groups'];
    const ag = await makeAgent(BASE, A, words, `cdbot${STAMP}`);
    agentToken = ag.token; agentGaii = ag.gaii;
    otherAgent = (await makeAgent(BASE, B, words, `cdother${STAMP}`)).token;
    const grp = await json('/v1/groups', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ name: `CLI group ${STAMP}`, description: 'dispatch reads', members: [{ identifier: agentGaii, identifier_type: 'gaii' }] }),
    });
    groupId = (grp.body.data?.group?.id ?? grp.body.data?.id) as string;
    assert(grp.status === 201 && typeof groupId === 'string', `group create: ${grp.status} ${short(grp.body)}`);
});

await test('group members: added and removed through the dispatch, read back by the owner each time; another owner\'s agent changes nothing', async () => {
    const added = await cli('aimeat_group_add_member', agentToken, { group_id: groupId, identifier: ownerGhii(), identifier_type: 'ghii' });
    assert(added.ok === true, `add: ${short(added)}`);
    assert((await memberIds()).includes(ownerGhii()), 'the owner reads the member listed');
    const theirs = await json(`/v1/groups/${groupId}/members`, {
        method: 'POST', headers: auth(otherAgent), body: JSON.stringify({ identifier: `${B.name}@${NODE_ID}`, identifier_type: 'ghii' }),
    });
    assert(theirs.status === 404, `another owner's agent added a member: ${theirs.status} ${short(theirs.body)}`);
    assert(!(await memberIds()).includes(`${B.name}@${NODE_ID}`), 'the refused add changed nothing');
    const removed = await cli('aimeat_group_remove_member', agentToken, { group_id: groupId, identifier: ownerGhii() });
    assert(removed.ok === true, `remove: ${short(removed)}`);
    assert(!(await memberIds()).includes(ownerGhii()), 'the owner reads the member gone');
});

await test('consent: granted through the dispatch, the owner reads its data_pattern, recipient and purpose', async () => {
    const granted = await cli('aimeat_consent_grant', agentToken, { target_gaii: ownerGhii(), scope: 'private', data_pattern: `cli.${STAMP}.*`, purpose: 'dispatch probe' });
    const consentId = (granted.data?.consent?.id ?? granted.data?.id) as string;
    assert(granted.ok === true && typeof consentId === 'string', `grant: ${short(granted)}`);
    const list = await json('/v1/consent?status=active', { headers: auth(A.token) });
    const stored = ((list.body.data?.consents ?? []) as any[]).find(c => c.id === consentId);
    assert(stored?.data_pattern === `cli.${STAMP}.*` && stored.recipient === ownerGhii() && stored.purpose === 'dispatch probe', `the owner reads it: ${short(stored ?? list.body)}`);
    const revoked = await cli('aimeat_consent_revoke', agentToken, { consent_id: consentId });
    assert(revoked.ok === true, `revoke: ${short(revoked)}`);
});

await test('board: made through the dispatch, the owner reads the visibility asked (the node\'s default is public)', async () => {
    const board = await cli('aimeat_board_create', agentToken, { name: `CLI board ${STAMP}`, visibility: 'shared' });
    const boardId = (board.data?.board?.id ?? board.data?.id) as string;
    assert(board.ok === true && typeof boardId === 'string', `board_create: ${short(board)}`);
    const boards = await json('/v1/boards', { headers: auth(A.token) });
    const row = ((boards.body.data?.boards ?? []) as any[]).find(b => b.id === boardId);
    assert(row?.visibility === 'shared' && row.name === `CLI board ${STAMP}`, `the owner reads the board: ${short(row ?? boards.body)}`);
});

await test('storage: with no data_base64 the dispatch mints an upload URL; the URL is used and the bytes download', async () => {
    const key = `cli-presigned-${STAMP}.txt`;
    const minted = await cli('aimeat_storage_upload', agentToken, { key, mime_type: 'text/plain', visibility: 'private' });
    const uploadUrl = minted.data?.upload_url as string | undefined;
    assert(minted.ok === true && typeof uploadUrl === 'string', `presigned mint: ${short(minted)}`);
    const put = await fetch(uploadUrl!, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: `presigned bytes ${STAMP}` });
    assert(put.ok, `PUT to the minted URL: ${put.status} ${(await put.text()).slice(0, 200)}`);
    const back = await cli('aimeat_storage_download', agentToken, { key, inline: true });
    assert(JSON.stringify(back).includes(`presigned bytes ${STAMP}`), `the bytes did not come back: ${short(back)}`);
});

await test('capability: saved through the dispatch under the agent; the owner reads the summary; another owner\'s agent reads nothing', async () => {
    const made = await cli('aimeat_capabilities_create', agentToken, { name: `CLI capability ${STAMP}`, summary: 'dispatch probe', visibility: 'private', tags: ['cli'] });
    const cap = (made.data?.capability ?? made.data) as { id?: string; ownerGhii?: string } | undefined;
    assert(made.ok === true && typeof cap?.id === 'string' && cap.ownerGhii === agentGaii, `stored under the agent's GAII: ${short(made)}`);
    const read = await json(`/v1/capabilities/${encodeURIComponent(cap!.id!)}`, { headers: auth(A.token) });
    assert(read.status === 200 && read.body.data?.summary === 'dispatch probe' && read.body.data?.visibility === 'private', `the owner reads it: ${read.status} ${short(read.body.data ?? read.body.error)}`);
    expectHiddenFromOther(await json(`/v1/capabilities/${encodeURIComponent(cap!.id!)}`, { headers: auth(otherAgent) }), 'another owner\'s agent reading a private capability');
});

await test('an email invitation naming a workspace, made through the dispatch, is accepted and the new member reads the workspace', async () => {
    const org = await cli('aimeat_organism_create', agentToken, { name: `CLI invite org ${STAMP}`, description: 'invitation probe', join_policy: 'open' });
    const orgId = (org.data?.organism?.id ?? org.data?.id) as string;
    assert(org.ok === true && typeof orgId === 'string', `organism_create: ${short(org)}`);
    const wsMade = await cli('aimeat_workspace_create', agentToken, {
        organism_id: orgId, name: 'Invite notes',
        manifest: { manifestVersion: '1.0', name: 'Invite notes', kind: 'project', status: 'active',
            objectTypes: [{ name: 'notes', schemaRef: 'schema:notes@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'document' }] },
    });
    const wsId = wsMade.data?.ws as string;
    assert(wsMade.ok === true && typeof wsId === 'string', `workspace_create: ${short(wsMade)}`);
    const invited = await cli('aimeat_organism_invite_email', agentToken, { organism_id: orgId, email: `joiner.${STAMP}@example.fi`, org_role: 'member', workspaces: [{ ws: wsId, role: 'contributor' }] });
    assert(invited.ok === true && typeof invited.data?.accept_url === 'string', `invite_email: ${short(invited)}`);
    const token = new URL(invited.data.accept_url as string).searchParams.get('token') ?? '';
    const joiner = `cdjoin${STAMP}`;
    const accepted = await json(`/v1/invitations/${token}/accept`, { method: 'POST', body: JSON.stringify({ username: joiner, password: 'Cli-Join-9x-pass' }) });
    assert(accepted.status === 200 && accepted.body.data?.status === 'joined' && (accepted.body.data.workspaces ?? []).includes(wsId), `accept: ${accepted.status} ${short(accepted.body)}`);
    const read = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { headers: auth(accepted.body.data.token) });
    assert(read.status === 200, `the new member reads the workspace: ${read.status} ${short(read.body)}`);
    const roster = await cli('aimeat_organism_members', agentToken, { organism_id: orgId, status: 'active' });
    assert(JSON.stringify(roster.data?.members ?? []).includes(joiner), `the agent reads the new member: ${short(roster.data)}`);
});

finish();
