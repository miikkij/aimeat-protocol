/**
 * @file test/e2e-invite-email-preview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The preview of an email invitation (dry_run) on POST /v1/organisms/:id/invitations/email
 *   and the MCP tool aimeat_organism_invite_email (services/invitation/email.ts previewEmailInvitation).
 *   The invitation emails a person outside the node, and the ninth walk (15.12.2026) found it sent at
 *   once with no way to see it first, marked openWorldHint false.
 *
 *   Designed use: the preview answers to whom, the organism role, each workspace by name with its role,
 *   the expiry, the email's language, subject and text, and writes and sends nothing (the pending
 *   list stays empty); the send without dry_run still works in one call and lands in the pending list.
 *   Refusals: the preview runs the send's checks (an invalid address 400, an address already invited
 *   409), refuses a non-admin (403) and an agent without organism:invite, and none of them stores
 *   anything. The tool is marked openWorldHint true.
 * @version-history
 *   v1.1.0 — 2026-12-15 — 3: a dry_run that is not a boolean is refused on REST and stores nothing.
 *   v1.0.0 — 2026-12-15 — Initial (ninth walk, 15.12).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-invite-email-preview
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, mcpRpc, openSession, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;

const stamp = Date.now().toString(36).slice(-6);
const authed = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let orgId = '';
let ws = '';
let inviter: McpSession;
let bystander: McpSession;
const PREVIEW_TO = `preview-${stamp}@example.test`;
const SENT_TO = `sent-${stamp}@example.test`;

const invite = (token: string, body: Body) => json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
/** The pending email invitations as alice reads them: the read-back of every step. */
async function pending(): Promise<string[]> {
  const r = await json(`/v1/organisms/${orgId}/invitations/email`, { headers: authed(alice.token) });
  assert(r.status === 200, `pending ${show(r)}`);
  return ((r.body.data.invitations ?? []) as Body[]).map(i => i.email as string);
}

console.log('\n=== AIMEAT email invitation preview E2E ===\n');

await test('Setup: alice with an organism and a workspace, bob, an agent of alice that invites and one that does not', async () => {
  const a = await registerOwner(BASE, `ipalice${stamp}`); alice = { name: a.name, token: a.token };
  const b = await registerOwner(BASE, `ipbob${stamp}`); bob = { name: b.name, token: b.token };
  const o = await json('/v1/organisms', { method: 'POST', headers: authed(alice.token), body: JSON.stringify({ name: 'Preview Club', description: 'invite preview', type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
  assert(o.status === 201, `organism ${show(o)}`);
  orgId = o.body.data.organism.id;
  const w = await json(`/v1/organisms/${orgId}/workspaces`, { method: 'POST', headers: authed(alice.token), body: JSON.stringify({ name: 'Planning', manifest: {
    manifestVersion: '1.0', name: 'Planning', kind: 'project', status: 'active',
    objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'records' }],
  } }) });
  assert(w.status === 201 && typeof w.body?.data?.ws === 'string', `workspace ${show(w)}`);
  ws = w.body.data.ws;
  inviter = await openSession(BASE, (await makeAgent(BASE, alice, ['organism:read', 'organism:invite'])).token, 'invite-preview');
  bystander = await openSession(BASE, (await makeAgent(BASE, alice, ['organism:read'])).token, 'invite-bystander');
});

await test('1. REST dry_run answers what would be sent and writes nothing', async () => {
  const r = await invite(alice.token, { email: PREVIEW_TO, orgRole: 'admin', workspaces: [{ ws, role: 'contributor' }], message: 'Come plan with us', locale: 'fi', dry_run: true });
  assert(r.status === 200 && r.body.data.status === 'preview' && r.body.data.sent === false, `preview ${show(r)}`);
  const p = r.body.data.preview as Body;
  assert(p.to === PREVIEW_TO && p.org_role === 'admin' && p.organism?.id === orgId && p.organism.name === 'Preview Club', `who and where ${JSON.stringify(p).slice(0, 300)}`);
  assert(p.workspaces?.length === 1 && p.workspaces[0].name === 'Planning' && p.workspaces[0].role === 'contributor', `workspaces ${JSON.stringify(p.workspaces)}`);
  assert(p.email_locale === 'fi' && !p.language_note && typeof p.expires_at === 'string' && typeof p.email_configured === 'boolean', `language ${JSON.stringify(p).slice(0, 300)}`);
  assert(p.email.subject.includes('Preview Club') && p.email.text.includes('Planning') && p.email.text.includes('Come plan with us'), `email ${JSON.stringify(p.email).slice(0, 400)}`);
  assert(p.email.text.includes('<the accept link, made when the invitation is sent>') && !/token=/.test(p.email.text), 'the preview carries a real accept link');
  assert(r.body.data.accept_url === undefined && r.body.data.invitation === undefined, 'the preview answered a made invitation');
  assert(!(await pending()).includes(PREVIEW_TO), 'the preview stored an invitation');
});

await test('2. the agent previews over MCP the same way, and nothing is stored', async () => {
  const t = await callTool(inviter, 'aimeat_organism_invite_email', { organism_id: orgId, email: PREVIEW_TO, workspaces: [{ ws, role: 'viewer' }], dry_run: true });
  assert(!t.isError && t.data.status === 'preview' && t.data.sent === false, `MCP preview ${t.text.slice(0, 300)}`);
  const p = t.data.preview as Body;
  assert(p.to === PREVIEW_TO && p.org_role === 'member' && p.workspaces?.[0]?.name === 'Planning' && p.workspaces[0].role === 'viewer', `MCP preview ${t.text.slice(0, 400)}`);
  // No locale: the preview does not read whether the address has an account, and says so.
  assert(typeof p.language_note === 'string' && /recipient's own language/.test(p.language_note), `language note ${JSON.stringify(p.language_note)}`);
  assert(!(await pending()).includes(PREVIEW_TO), 'the MCP preview stored an invitation');
});

await test('3. the preview runs the send\'s checks: an invalid address is 400, and nothing is stored', async () => {
  expectRefusal(await invite(alice.token, { email: 'not-an-address', dry_run: true }), 400, 'INVALID_INPUT');
  // A dry_run that is not a boolean is refused, never read as left out and sent (change-prover, 15.12).
  expectRefusal(await invite(alice.token, { email: PREVIEW_TO, dry_run: 'true' }), 400, 'INVALID_INPUT');
  const t = await callTool(inviter, 'aimeat_organism_invite_email', { organism_id: orgId, email: 'not-an-address', dry_run: true });
  assert(t.isError && /valid "email"/.test(t.text), `MCP invalid ${t.text.slice(0, 200)}`);
  assert((await pending()).length === 0, 'a refused preview stored something');
});

await test('4. who may not invite may not preview: bob is refused, an agent without organism:invite is refused', async () => {
  const r = await invite(bob.token, { email: PREVIEW_TO, dry_run: true });
  assert(r.status === 403 || r.status === 404, `bob previewed ${show(r)}`);
  assert(r.body?.data?.preview === undefined, 'bob got a preview');
  const t = await callTool(bystander, 'aimeat_organism_invite_email', { organism_id: orgId, email: PREVIEW_TO, dry_run: true });
  assert(t.isError || !t.offered, `an agent without organism:invite previewed ${t.text.slice(0, 200)}`);
  assert((await pending()).length === 0, 'a refused preview stored something');
});

await test('5. without dry_run the one-call send works as before, and the pending list holds it', async () => {
  const r = await invite(alice.token, { email: SENT_TO, workspaces: [{ ws, role: 'viewer' }] });
  assert(r.status === 201 && r.body.data.invitation?.email === SENT_TO && typeof r.body.data.accept_url === 'string', `send ${show(r)}`);
  assert((await pending()).includes(SENT_TO), 'the sent invitation is not pending');
});

await test('6. a preview to an address already invited answers the send\'s 409, and adds nothing', async () => {
  expectRefusal(await invite(alice.token, { email: SENT_TO, dry_run: true }), 409, 'ALREADY_INVITED');
  const list = await pending();
  assert(list.filter(e => e === SENT_TO).length === 1 && list.length === 1, `pending after the refused preview ${JSON.stringify(list)}`);
});

await test('7. the tool is marked as reaching outside this node (openWorldHint true)', async () => {
  let tool: Body | undefined;
  let cursor: string | undefined;
  do {
    const listed = await mcpRpc(inviter, 'tools/list', cursor ? { cursor } : {});
    tool = ((listed?.result?.tools ?? []) as Body[]).find(x => x.name === 'aimeat_organism_invite_email') ?? tool;
    cursor = listed?.result?.nextCursor;
  } while (cursor && !tool);
  assert(tool?.annotations?.openWorldHint === true, `annotations ${JSON.stringify(tool?.annotations)}`);
});

await test('Cleanup: alice deletes the organism', async () => {
  const r = await json(`/v1/organisms/${orgId}`, { method: 'DELETE', headers: authed(alice.token) });
  assert(r.status === 200 || r.status === 204, `delete ${show(r)}`);
  const gone = await json(`/v1/organisms/${orgId}`, { headers: authed(alice.token) });
  assert(gone.status === 404 || gone.body?.data?.organism?.status === 'archived', `the organism is still there: ${show(gone)}`);
});

finish();
