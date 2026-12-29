/**
 * @file test/e2e-extension-email-grant-update.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension update that removes the operator's grant to email any address
 *   (emailPolicy "unrestricted") says so on every path that writes code: PUT /v1/extensions/:name,
 *   the MCP tool aimeat_extension_install and the presigned ZIP (PUT /v1/upload/:token).
 *
 *   WHY. The grant belongs to the code it was given to, so an update removes it. PUT and the MCP tool
 *   asked the operators only when the new manifest named emailPolicy, the ZIP route never asked, and
 *   an operator who updated was told nothing: a scheduled mail run then sent nothing, and no answer
 *   had said why (appdev pitfall ext/extension-update-drops-email-policy).
 *
 *   Each path: the update is stored without the grant, the operators' question is filed, and an
 *   operator's approval of it gives the grant to the new code. An operator's own update answers a
 *   warning and files nothing. An extension that never held the grant answers as before.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=extension-email-grant-update
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round).
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { buildTestZip } from './helpers/package-zip.js';

const stamp = Date.now().toString(36);
const SCRIPT = 'export default async function(ctx, input) { return { ok: true }; }';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** The manifest at `version`; `config` is its whole config block. */
const manifestOf = (name: string, version: string, config: Record<string, unknown> = { greeting: { default: 'hi' } }) => ({
  metadata: { name, version, description: 'email grant update e2e', author: 'e2e' },
  actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'ping.js' }],
  config,
  limits: { timeout_ms: 5000, max_api_calls: 1 },
});
/** Code that differs per version, so every update is new code. */
const scriptOf = (version: string) => `${SCRIPT}\n// ${version}`;

/** What one update answered, the same fields on the three paths. */
interface Answer { status: number; action?: string; warnings?: string[]; approval_request?: any; approval_warnings?: unknown; raw: any }
type Update = (name: string, version: string, config?: Record<string, unknown>) => Promise<Answer>;

const putAs = (token: string): Update => async (name, version, config) => {
  const r = await json(`/v1/extensions/${name}`, {
    method: 'PUT', headers: auth(token),
    body: JSON.stringify({ manifest: JSON.stringify(manifestOf(name, version, config)), scripts: { 'ping.js': scriptOf(version) } }),
  });
  return { ...(r.body.data ?? {}), status: r.status, raw: r.body };
};
const mcpAs = (session: McpSession): Update => async (name, version, config) => {
  const r = await callTool(session, 'aimeat_extension_install', {
    manifest: JSON.stringify(manifestOf(name, version, config)), scripts: { 'ping.js': scriptOf(version) }, update: true,
  });
  return { ...(r.isError ? {} : r.data), status: r.isError ? 400 : 200, raw: r.text };
};
/** PUT the ZIP to the address `mint` answers. */
const zipTo = (mint: () => Promise<string>): Update => async (name, version, config) => {
  const zip = await buildTestZip(manifestOf(name, version, config), [{ name: 'scripts/ping.js', content: scriptOf(version) }]);
  const res = await fetch(await mint(), { method: 'PUT', headers: { 'Content-Type': 'application/zip' }, body: new Uint8Array(zip) });
  const body = await res.json() as any;
  return { ...body, status: res.status, raw: body };
};
const zipAs = (token: string): Update => zipTo(async () => {
  const mint = await json('/v1/extensions', { method: 'POST', headers: auth(token), body: JSON.stringify({ mode: 'presigned', update: true }) });
  assert(mint.status === 200 && typeof mint.body.data?.upload_url === 'string', `mint ${mint.status}: ${JSON.stringify(mint.body?.error)}`);
  return mint.body.data.upload_url as string;
});
/** The upload mode of the MCP tool, the one the failure of 2026-12-07 came through. */
const mcpZipAs = (session: McpSession): Update => zipTo(async () => {
  const mint = await callTool(session, 'aimeat_extension_install', { update: true });
  assert(!mint.isError && typeof mint.data.upload_url === 'string', `mint over MCP: ${mint.text}`);
  return mint.data.upload_url as string;
});

let operator: RegisteredOwner;
let bob: RegisteredOwner;

const install = async (token: string, name: string) => {
  const r = await json('/v1/extensions', {
    method: 'POST', headers: auth(token),
    body: JSON.stringify({ manifest: JSON.stringify(manifestOf(name, '1.0.0')), scripts: { 'ping.js': scriptOf('1.0.0') } }),
  });
  assert(r.status === 201, `install ${name} ${r.status}: ${JSON.stringify(r.body?.error)}`);
};
const policyOf = async (name: string): Promise<unknown> => {
  const r = await json(`/v1/extensions/${name}`, { headers: auth(operator.token) });
  assert(r.status === 200, `read ${name} ${r.status}: ${JSON.stringify(r.body?.error)}`);
  return r.body.data.extension.config?.emailPolicy;
};
/** The operator in person gives the grant. */
const grant = async (name: string) => {
  const r = await json(`/v1/extensions/${name}/config`, {
    method: 'PATCH', headers: auth(operator.token), body: JSON.stringify({ config: { emailPolicy: 'unrestricted' } }),
  });
  assert(r.status === 200 && await policyOf(name) === 'unrestricted', `grant ${name} ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
};
/** The question lies in bob's account; an operator names the account it answers for. */
const decide = (id: string, token: string) =>
  json(`/v1/publish-requests/${id}/decision`, { method: 'POST', headers: auth(token), body: JSON.stringify({ decision: 'approve', account: bob.name }) });
const requestOf = async (id: string, token: string) => {
  const r = await json(`/v1/publish-requests/${id}`, { headers: auth(token) });
  assert(r.status === 200, `request ${id} ${r.status}: ${JSON.stringify(r.body?.error)}`);
  return r.body.data.request;
};
const noWordAboutTheGrant = (a: Answer) => {
  assert(a.approval_request === undefined && a.approval_warnings === undefined, `a question nobody needed: ${JSON.stringify(a.raw)}`);
  assert(!(a.warnings ?? []).some(w => w.includes('emailPolicy')), `a warning about a grant: ${JSON.stringify(a.warnings)}`);
};

console.log('\n=== An update that removes the email grant says so on every path ===\n');

let bobAgent: McpAgent;
let bobMcp: McpSession;
let operatorMcp: McpSession;
await test('setup: the operator, and bob with an agent holding ext:write', async () => {
  // The first account of a fresh test node is its operator.
  operator = await registerOwner(BASE, `mailop${stamp}`);
  bob = await registerOwner(BASE, `mailbob${stamp}`);
  assert(operator.roles.includes('operator') && !bob.roles.includes('operator'), `roles ${JSON.stringify([operator.roles, bob.roles])}`);
  bobAgent = await makeAgent(BASE, bob, ['ext:write', 'messages:read']);
  bobMcp = await openSession(BASE, bobAgent.token);
  operatorMcp = await openSession(BASE, (await makeAgent(BASE, operator, ['ext:write', 'operator:admin'])).token);
});

const paths: Array<{ path: string; asBob: () => Update; asOperator: () => Update }> = [
  { path: 'PUT', asBob: () => putAs(bob.token), asOperator: () => putAs(operator.token) },
  { path: 'MCP', asBob: () => mcpAs(bobMcp), asOperator: () => mcpAs(operatorMcp) },
  { path: 'ZIP', asBob: () => zipAs(bob.token), asOperator: () => zipAs(operator.token) },
];

for (const p of paths) {
  const mine = `mail-${p.path.toLowerCase()}-${stamp}`;

  await test(`${p.path}: an extension that never held the grant updates with no question and no warning`, async () => {
    await install(bob.token, mine);
    const a = await p.asBob()(mine, '1.0.1');
    assert(a.status === 200 && a.action === 'updated', `update ${a.status}: ${JSON.stringify(a.raw)}`);
    noWordAboutTheGrant(a);
    assert(a.warnings === undefined, `warnings on a clean update: ${JSON.stringify(a.warnings)}`);
  });

  await test(`${p.path}: a silent manifest over a held grant stores the code without it and asks the operators`, async () => {
    await grant(mine);
    const a = await p.asBob()(mine, '1.0.2');
    assert(a.status === 200 && a.action === 'updated', `update ${a.status}: ${JSON.stringify(a.raw)}`);
    assert(a.approval_request?.status === 'awaiting_operator' && typeof a.approval_request.request_id === 'string',
      `the operators were not asked: ${JSON.stringify(a.raw)}`);
    assert(await policyOf(mine) === undefined, 'the new code holds the grant before an operator confirmed it');

    const request = await requestOf(a.approval_request.request_id, bob.token);
    assert(request.kind === 'extension-email-policy' && request.target.version === '1.0.2', `the question: ${JSON.stringify(request)}`);
    const n = await json('/v1/notifications', { headers: auth(operator.token) });
    assert((n.body?.data?.notifications ?? []).some((x: any) => x.i18n?.key === 'approval_email_policy_code' && x.i18n?.vars?.extension === mine),
      'the operator reads no notice that the code changed');

    const own = await decide(a.approval_request.request_id, bob.token);
    assert(own.status === 403 && await policyOf(mine) === undefined, `bob answered the operators' question: ${own.status}`);
    const yes = await decide(a.approval_request.request_id, operator.token);
    assert(yes.status === 200, `approve ${yes.status}: ${JSON.stringify(yes.body?.error)}`);
    assert(await policyOf(mine) === 'unrestricted', 'the approval did not give the grant to the new code');
  });

  await test(`${p.path}: a manifest that sets a narrower emailPolicy itself files no question for the wider one`, async () => {
    const a = await p.asBob()(mine, '1.0.3', { emailPolicy: { default: 'restricted' } });
    assert(a.status === 200, `update ${a.status}: ${JSON.stringify(a.raw)}`);
    assert(a.approval_request === undefined && a.approval_warnings === undefined, `asked for what the manifest declines: ${JSON.stringify(a.raw)}`);
    assert(await policyOf(mine) === undefined, 'the grant is still there');
  });

  await test(`${p.path}: a manifest that names the grant without holding it asks the operators`, async () => {
    const a = await p.asBob()(mine, '1.0.4', { emailPolicy: { default: 'unrestricted' } });
    assert(a.status === 200 && a.approval_request?.status === 'awaiting_operator', `not asked: ${JSON.stringify(a.raw)}`);
    assert(await policyOf(mine) === undefined, 'a manifest granted itself unrestricted email');
  });

  await test(`${p.path}: an operator's own update that removes the grant answers a warning and files nothing`, async () => {
    const theirs = `op-${mine}`;
    await install(operator.token, theirs);
    const clean = await p.asOperator()(theirs, '1.0.1');
    assert(clean.status === 200, `update ${clean.status}: ${JSON.stringify(clean.raw)}`);
    noWordAboutTheGrant(clean);

    await grant(theirs);
    const a = await p.asOperator()(theirs, '1.0.2');
    assert(a.status === 200 && a.action === 'updated', `update ${a.status}: ${JSON.stringify(a.raw)}`);
    assert((a.warnings ?? []).some(w => typeof w === 'string' && w.includes('emailPolicy') && w.includes('aimeat_extension_config_set')),
      `no warning that the grant is gone: ${JSON.stringify(a.raw)}`);
    assert(a.approval_request === undefined && a.approval_warnings === undefined, `an operator was asked: ${JSON.stringify(a.raw)}`);
    assert(await policyOf(theirs) === undefined, 'the operator\'s new code kept the grant its manifest does not name');
  });
}

await test('ZIP through the MCP upload mode: the question names the agent, the approval gives the grant back, and the agent is told', async () => {
  const name = `mail-agent-${stamp}`;
  await install(bob.token, name);
  await grant(name);
  const a = await mcpZipAs(bobMcp)(name, '1.0.1');
  assert(a.status === 200 && a.approval_request?.status === 'awaiting_operator', `not asked: ${JSON.stringify(a.raw)}`);
  const id = a.approval_request.request_id as string;
  const by = (await requestOf(id, bob.token)).requested_by;
  assert(by.kind === 'agent' && by.principal === bobAgent.gaii, `asked by ${JSON.stringify(by)}`);
  assert(await policyOf(name) === undefined, 'the new code holds the grant before an operator confirmed it');

  const yes = await decide(id, operator.token);
  assert(yes.status === 200 && await policyOf(name) === 'unrestricted', `approve ${yes.status}: ${JSON.stringify(yes.body?.error)}`);
  const inbox = await json(`/v1/agents/v2/messages?context_id=${encodeURIComponent(id)}`, { headers: auth(bobAgent.token) });
  assert(inbox.status === 200 && (inbox.body.data.messages as any[]).some(m => m.parts?.[1]?.data?.outcome === 'allowed'),
    `the agent was not told: ${inbox.status} ${JSON.stringify(inbox.body?.data ?? inbox.body?.error)}`);
});

finish();
