/**
 * @file test/e2e-mcp-ema.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP Enterprise-Managed Authorization on a real node, on the run's backend, against an
 *   identity provider this suite starts itself (a JWKS address and a signing key):
 *     1. off by default: the token endpoint answers the jwt-bearer grant plainly, and the metadata
 *        does not list it; an agent of the operator sets the connection's MCP half over MCP while it
 *        is off, switches the setting on and off, and after the operator in person switched it on
 *        changes the MCP half live and removes it; another owner is refused both;
 *     2. the exchange: an assertion (ID-JAG) becomes an access token and no refresh token, an MCP
 *        call and a REST read work with it, a write is refused, and the person sees the agent marked
 *        as managed by their organisation;
 *     3. every refusal of the assertion: no signature (`none`), an HMAC "signature" made with the
 *        published key, a key the issuer did not publish, another `typ`, another audience, another
 *        client, a wrong client secret, a public client, expired, issued in the future, an untrusted
 *        issuer, a key-bound assertion, an unexpected tenant, another resource, and the same
 *        assertion twice, in sequence and in two requests at once;
 *     4. the person and the group: an unknown subject, a subject of another connection, no listed
 *        group, an assertion asking past the group's set (narrowed, and refused when nothing is
 *        left), the owner narrowing the agent and failing to widen it, and the operator narrowing
 *        the group map with a token already issued;
 *     5. the cut-off: a revoked token, a deactivated account (no new token, and the old one stops),
 *        and the setting switched off (every managed token stops at once).
 *   The operator (the suite's first account) puts the two settings back at the end.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=mcp-ema
 * @version-history
 *   2026-12-24 — Security review, item 50.5a: 1c, the operator's agent switches the setting on and off;
 *     it asserted PERSON_REQUIRED.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.2.0 — 2026-12-15 — 1d: the operator's agent changes the MCP half while the grant is on, over MCP and
 *     REST, as the developer decided on 2026-12-15 (F-08df7c65bb, F-6a9f38180e); it asserted PERSON_REQUIRED.
 *   v1.1.0 — 2026-12-06 — 4e: the operator's list of approved programs holds on the jwt-bearer grant.
 *     4c: the owner's list wider than the group's set is refused (403 ORGANISATION_MANAGED), as the
 *     agent card's commit made it; the suite still expected it saved.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { buildSamlResponse, buildIdpMetadataXml, requestIdFromAuthorizeUrl } from './helpers/fake-saml-idp.js';
import { requireCleanSsoState } from './helpers/sso-state.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const TYP = 'oauth-id-jag+jwt';
const SETTING = 'mcp.enterprise_managed_auth';
const stamp = Date.now().toString(36);
const CONN = `ema${stamp}`.slice(0, 20);
const OTHER = `emo${stamp}`.slice(0, 20);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// ─── The identity provider: one published key, one key it never published ───
const published = await generateKeyPair('ES256', { extractable: true });
const unpublished = await generateKeyPair('ES256', { extractable: true });
const KID = `key-${stamp}`;
const publicJwk: JWK = { ...(await exportJWK(published.publicKey)), kid: KID, alg: 'ES256', use: 'sig' };
let jwksReads = 0;
const idp = http.createServer((req, res) => {
  if (req.url === '/jwks') {
    jwksReads++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [publicJwk] }));
    return;
  }
  res.writeHead(404).end();
});
await new Promise<void>((r) => idp.listen(0, '127.0.0.1', () => r()));
const IDP = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
const ISSUER = `${IDP}/issuer`;

let op!: RegisteredOwner;
let opAgent!: McpAgent;
let audience = '';
let resource = '';
let client = { id: '', secret: '' };
let otherClient = { id: '', secret: '' };
let publicClientId = '';
let scimToken = '';
let otherScimToken = '';
const SUB = { alice: `idp-alice-${stamp}`, bob: `idp-bob-${stamp}`, carol: `idp-carol-${stamp}` };
let aliceName = '';
let bobName = '';
let aliceSession = '';
let aliceToken = '';
let bobToken = '';
let agentName = '';

const setConfig = (token: string, path: string, value: unknown) =>
  json('/v1/admin/config', { method: 'PUT', headers: auth(token), body: JSON.stringify({ changes: [{ path, value }] }) });
const configValue = async (path: string): Promise<unknown> =>
  (await json('/v1/admin/config', { headers: auth(op.token) })).body?.data?.schema?.[path]?.value;
const metadata = async () => (await json('/.well-known/oauth-authorization-server')).body;

/** The claims of a good assertion for `sub`, each replaceable; `undefined` drops a claim. */
function claimsFor(sub: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    iss: ISSUER, sub, aud: audience, client_id: client.id, jti: randomUUID(), iat: now, exp: now + 300,
    resource, groups: ['staff'], ...over,
  };
  for (const [k, v] of Object.entries(claims)) if (v === undefined) delete claims[k];
  return claims;
}
/** An assertion signed by the identity provider's published key, or as `how` says. */
async function assertion(sub: string, over: Record<string, unknown> = {}, how: { typ?: string; key?: CryptoKey; kid?: string } = {}): Promise<string> {
  return new SignJWT(claimsFor(sub, over) as never)
    .setProtectedHeader({ alg: 'ES256', typ: how.typ ?? TYP, kid: how.kid ?? KID })
    .sign(how.key ?? (published.privateKey as CryptoKey));
}
const exchange = (jwt: string, as: { id: string; secret?: string } = client) =>
  json('/v1/mcp/token', { method: 'POST', body: JSON.stringify({ grant_type: GRANT, assertion: jwt, client_id: as.id, ...(as.secret ? { client_secret: as.secret } : {}) }) });
/** An OAuth error answer: the status and the `error` code, and no word of which check failed. */
function expectOAuth(r: { status: number; body: any }, status: number, code: string): void {
  assert(r.status === status && r.body?.error === code, `expected ${status} ${code}, got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  assert(r.body.access_token === undefined, 'a refusal carries no token');
}
/**
 * One MCP tool call with the token, in a session of its own, answered as a status: 200 the tool
 * answered, 403 the tool refused or is not offered, 401 the token opens no session. The token is for
 * the MCP endpoint, so every use of it in this suite goes through MCP.
 */
async function mcpCall(token: string, tool: string, args: Record<string, unknown>): Promise<{ status: number; text: string }> {
  let session;
  try { session = await openSession(BASE, token); } catch (err) { return { status: 401, text: String(err) }; }
  const answer = await callTool(session, tool, args);
  return { status: answer.isError ? 403 : 200, text: answer.text.slice(0, 200) };
}
/** The status of one MCP call, with what it answered when it is another. */
function expectCall(r: { status: number; text: string }, status: number, what: string): void {
  assert(r.status === status, `${what}: expected ${status}, got ${r.status} ${r.text}`);
}
const readsMemory = (token: string) => mcpCall(token, 'aimeat_memory_list', {});
const writesMemory = (token: string) => mcpCall(token, 'aimeat_memory_write', { key: `ema.note.${stamp}`, value: { text: 'x' } });

/** An agent of `owner` holding exactly `scopes`, set through the scopes route, with a token minted after. */
async function agentOf(owner: RegisteredOwner, name: string, scopes: string[]): Promise<McpAgent> {
  const made = await makeAgent(BASE, owner, scopes, name);
  const scoped = await json(`/v1/agents/${name}/scopes`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ scopes }) });
  assert(scoped.status === 200, `scopes ${name}: ${scoped.status} ${JSON.stringify(scoped.body)}`);
  const ed = await import('@noble/ed25519');
  const ts = new Date().toISOString();
  const sig = await ed.signAsync(new TextEncoder().encode(made.gaii + ts), Buffer.from(made.privateKey, 'base64'));
  const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: made.gaii, timestamp: ts, signature: Buffer.from(sig).toString('base64') }) });
  assert(tok.status === 200, `agent token: ${tok.status} ${JSON.stringify(tok.body)}`);
  return { ...made, token: tok.body.data.token };
}
async function scim(token: string, conn: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}/v1/scim/v2/${conn}${path}`, {
    method, headers: { 'Content-Type': 'application/scim+json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const provision = (token: string, conn: string, user: string, externalId: string) => scim(token, conn, 'POST', '/Users', {
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: `${user}.${stamp}@contoso.example`, externalId,
  displayName: user, active: true, emails: [{ value: `${user}.${stamp}@contoso.example`, primary: true }],
});
/** The person signs in through the connection's SAML identity provider and gets a session token. */
async function samlSession(nameId: string): Promise<string> {
  const authz = await fetch(`${BASE}/v1/ghii/login/saml/${CONN}?redirect=/`, { redirect: 'manual' });
  await authz.body?.cancel();
  const location = authz.headers.get('location')!;
  const acs = await fetch(`${BASE}/v1/ghii/login/saml/${CONN}/acs`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      SAMLResponse: buildSamlResponse({ acsUrl: `${BASE}/v1/ghii/login/saml/${CONN}/acs`, audience: `${BASE}/v1/sso/${CONN}/metadata`, inResponseTo: requestIdFromAuthorizeUrl(location), nameId }),
      RelayState: new URL(location).searchParams.get('RelayState')!,
    }).toString(),
  });
  await acs.body?.cancel();
  const cookie = (acs.headers.getSetCookie?.() ?? []).find((c) => c.startsWith('aimeat_rt='))?.split(';')[0] ?? '';
  assert(acs.status === 302 && cookie, `SAML sign-in: ${acs.status}`);
  const refresh = await json('/v1/auth/refresh', { method: 'POST', headers: { Cookie: cookie, 'X-AIMEAT-Refresh': '1' } });
  assert(refresh.status === 200, `refresh: ${refresh.status} ${JSON.stringify(refresh.body?.error)}`);
  return refresh.body.data.token as string;
}
const updateConnection = (token: string, body: Record<string, unknown>, conn = CONN) =>
  json(`/v1/admin/sso/connections/${conn}`, { method: 'PUT', headers: auth(token), body: JSON.stringify(body) });
const MCP_HALF = { mcp_issuer: ISSUER, mcp_jwks_uri: `${IDP}/jwks`, mcp_groups: [{ group: 'staff', preset: 'read-only' }, { group: 'writers', preset: 'test-app' }] };

console.log('\n=== MCP Enterprise-Managed Authorization: an identity provider\'s assertion becomes an MCP token ===\n');

try {
  console.log('Setup');
  await test('An operator, organisation sign-in on, two connections with provisioned people, three clients', async () => {
    op = await registerOwner(BASE, `emaop${stamp}`);
    assert(op.roles.includes('operator'), `the suite's first account is the operator: ${JSON.stringify(op.roles)}`);
    await requireCleanSsoState(BASE, op.token);
    assert((await setConfig(op.token, SETTING, false)).status === 200, 'the setting starts off');
    assert((await setConfig(op.token, 'sso.enabled', true)).status === 200, 'organisation sign-in on');
    for (const id of [CONN, OTHER]) {
      const made = await json('/v1/admin/sso/connections', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ id, name: id === CONN ? 'Contoso Oy' : 'Other Oy', domains: ['contoso.example'], login_visibility: 'hidden' }) });
      assert(made.status === 201, `connection ${id}: ${made.status} ${JSON.stringify(made.body?.error)}`);
      const tok = await json(`/v1/admin/sso/connections/${id}/scim-token`, { method: 'POST', headers: auth(op.token) });
      assert(tok.status === 201, `scim token ${id}: ${tok.status}`);
      if (id === CONN) scimToken = tok.body.data.scim_token; else otherScimToken = tok.body.data.scim_token;
    }
    const saml = await json(`/v1/admin/sso/connections/${CONN}/idp-metadata`, { method: 'POST', headers: auth(op.token), body: JSON.stringify({ xml: buildIdpMetadataXml() }) });
    assert(saml.status === 200, `idp metadata: ${saml.status}`);
    const a = await provision(scimToken, CONN, 'alice', SUB.alice);
    const b = await provision(scimToken, CONN, 'bob', SUB.bob);
    const c = await provision(otherScimToken, OTHER, 'carol', SUB.carol);
    assert(a.status === 201 && b.status === 201 && c.status === 201, `provisioning: ${a.status} ${b.status} ${c.status} ${JSON.stringify(a.body)}`);
    aliceName = a.body.id;
    bobName = b.body.id;
    aliceSession = await samlSession(SUB.alice);
    const register = (body: Record<string, unknown>) => json('/v1/mcp/register', { method: 'POST', body: JSON.stringify(body) });
    const one = await register({ client_name: 'Fake Desk AI', redirect_uris: ['http://localhost/callback'] });
    const two = await register({ client_name: 'Second AI', redirect_uris: ['http://localhost/callback'] });
    const pub = await register({ client_name: 'Public AI', redirect_uris: ['http://localhost/callback'], token_endpoint_auth_method: 'none' });
    assert(one.status === 201 && two.status === 201 && pub.status === 201 && !pub.body.client_secret, `clients: ${one.status} ${two.status} ${pub.status}`);
    client = { id: one.body.client_id, secret: one.body.client_secret };
    otherClient = { id: two.body.client_id, secret: two.body.client_secret };
    publicClientId = pub.body.client_id;
    audience = (await metadata()).issuer;
    assert(typeof audience === 'string' && audience.startsWith('http'), `the authorization server names its issuer: ${audience}`);
  });

  console.log('\n1. Off by default, and who may switch it on');
  await test('1a. Off: the setting is off, the metadata does not list the grant, and the token endpoint says so plainly', async () => {
    assert(await configValue(SETTING) === false, 'off by default');
    const meta = await metadata();
    assert(!meta.grant_types_supported.includes(GRANT) && meta.authorization_grant_profiles_supported === undefined, `metadata while off: ${JSON.stringify(meta.grant_types_supported)}`);
    const r = await exchange('not.read.at-all');
    expectOAuth(r, 400, 'unsupported_grant_type');
    assert(/switched off/.test(r.body.error_description), `a plain reason: ${r.body.error_description}`);
  });
  await test('1b. While it is off, the operator\'s agent sets the connection\'s MCP half over MCP, and the read names the audience and resource', async () => {
    opAgent = await agentOf(op, `emaopagent${stamp}`.slice(0, 30), ['operator:admin']);
    const session = await openSession(BASE, opAgent.token);
    const set = await callTool(session, 'aimeat_admin_sso_update', { id: CONN, ...MCP_HALF });
    assert(!set.isError, `the tool sets the MCP half: ${set.text.slice(0, 300)}`);
    const half = set.data.connection.mcp_access;
    assert(half.configured === true && half.issuer === ISSUER && half.jwks_uri === `${IDP}/jwks` && half.groups.length === 2 && half.groups_claim === 'groups', `the read shape: ${JSON.stringify(half)}`);
    assert(half.audience === audience && half.live === false, `audience ${half.audience}, live ${half.live}`);
    resource = half.resource;
    assert(typeof resource === 'string' && resource.endsWith('/v1/mcp'), `resource: ${resource}`);
    const bad = await callTool(session, 'aimeat_admin_sso_update', { id: CONN, mcp_groups: [{ group: 'staff', preset: 'everything' }] });
    assert(bad.isError && /INVALID_INPUT/.test(bad.text), `an unknown permission set is refused: ${bad.text.slice(0, 200)}`);
    const twice = await updateConnection(op.token, { mcp_issuer: ISSUER, mcp_jwks_uri: `${IDP}/jwks` }, OTHER);
    expectRefusal(twice, 409, 'NAME_TAKEN');
  });
  await test('1c. An agent of the operator switches it on and off; another owner cannot touch the setting or a connection', async () => {
    assert((await setConfig(opAgent.token, SETTING, true)).status === 200 && await configValue(SETTING) === true, 'the operator\'s agent switches it on');
    assert((await setConfig(opAgent.token, SETTING, false)).status === 200 && await configValue(SETTING) === false, 'and off');
    assert((await setConfig(aliceSession, SETTING, true)).status === 403, 'a person who is not the operator is refused the setting');
    assert((await updateConnection(aliceSession, { mcp_issuer: `${IDP}/evil` })).status === 403, 'and the connection');
    assert(await configValue(SETTING) === false, 'still off after both');
  });
  await test('1d. The operator in person switches it on; the metadata lists the grant and its profile; the operator\'s agent changes the MCP half live and may remove it', async () => {
    assert((await setConfig(op.token, SETTING, true)).status === 200, 'the operator in person switches it on');
    const meta = await metadata();
    assert(meta.grant_types_supported.includes(GRANT), 'the grant is listed');
    assert(JSON.stringify(meta.authorization_grant_profiles_supported) === JSON.stringify(['urn:ietf:params:oauth:grant-profile:id-jag']), `the profile is listed: ${JSON.stringify(meta.authorization_grant_profiles_supported)}`);
    assert(!JSON.stringify(meta).includes(ISSUER), 'the metadata names no trusted issuer');
    const session = await openSession(BASE, opAgent.token);
    // Changed on the developer's decision of 2026-12-15 (agent with the permission changes a connection live)
    const widen = await callTool(session, 'aimeat_admin_sso_update', { id: CONN, mcp_groups: [{ group: 'staff', preset: 'assistant' }] });
    assert(!widen.isError && widen.data.connection.mcp_access.live === true, `the operator's agent changes the MCP half while it is on: ${widen.text.slice(0, 300)}`);
    const widened = await json(`/v1/admin/sso/connections/${CONN}`, { headers: auth(op.token) });
    assert(sameJson(widened.body?.data?.connection?.mcp_access?.groups, [{ group: 'staff', preset: 'assistant' }]), `the operator reads the agent's group map: ${JSON.stringify(widened.body?.data?.connection?.mcp_access)}`);
    const back = await callTool(session, 'aimeat_admin_sso_update', { id: CONN, mcp_groups: MCP_HALF.mcp_groups });
    assert(!back.isError && sameJson(back.data.connection.mcp_access.groups, MCP_HALF.mcp_groups), `the map put back: ${back.text.slice(0, 300)}`);
    // Changed on the developer's decision of 2026-12-15 (agent with the permission changes a connection live)
    const second = await updateConnection(opAgent.token, { mcp_issuer: `${IDP}/second`, mcp_jwks_uri: `${IDP}/jwks` }, OTHER);
    assert(second.status === 200 && second.body.data.connection.mcp_access.issuer === `${IDP}/second`, `the agent names an issuer over REST while it is on: ${second.status} ${JSON.stringify(second.body?.error)}`);
    const removed = await updateConnection(opAgent.token, { mcp_issuer: '' }, OTHER);
    assert(removed.status === 200 && removed.body.data.connection.mcp_access.configured === false, `and removes it: ${removed.status}`);
    const otherNow = await json(`/v1/admin/sso/connections/${OTHER}`, { headers: auth(op.token) });
    assert(otherNow.body?.data?.connection?.mcp_access?.issuer === null, `the other connection names no issuer again: ${JSON.stringify(otherNow.body?.data?.connection?.mcp_access)}`);
    const off = await setConfig(opAgent.token, SETTING, false);
    assert(off.status === 200, `an AI may switch it off: ${off.status}`);
    assert((await setConfig(op.token, SETTING, true)).status === 200, 'and the operator switches it on again');
  });

  console.log('\n2. The exchange');
  await test('2a. An assertion becomes an access token with the group\'s permissions and no refresh token', async () => {
    const r = await exchange(await assertion(SUB.alice));
    assert(r.status === 200, `exchange: ${r.status} ${JSON.stringify(r.body)}`);
    assert(r.body.token_type === 'Bearer' && typeof r.body.access_token === 'string' && r.body.refresh_token === undefined, `the answer: ${Object.keys(r.body).join(',')}`);
    assert(r.headers.get('cache-control') === 'no-store', 'the answer is not cached');
    aliceToken = r.body.access_token;
    const scopes = String(r.body.scope).split(' ').sort();
    assert(JSON.stringify(scopes) === JSON.stringify(['catalogue:read', 'memory:read', 'social:read', 'storage:read']), `the read-only set: ${r.body.scope}`);
    const payload = JSON.parse(Buffer.from(aliceToken.split('.')[1], 'base64url').toString('utf8'));
    assert(JSON.stringify(payload.roles) === JSON.stringify(['agent']), `the role is agent and nothing else: ${JSON.stringify(payload.roles)}`);
    assert(payload.aud === resource && payload.owner === aliceName && String(payload.sub).endsWith(`#${aliceName}@${payload.node}`), `audience ${payload.aud}, owner ${payload.owner}, sub ${payload.sub}`);
    agentName = String(payload.sub).split('#')[0];
    assert(jwksReads === 1, `the key set was read once: ${jwksReads}`);
  });
  await test('2b. An MCP read works with the token and a write is refused; the token is for the MCP endpoint only', async () => {
    const read = await readsMemory(aliceToken);
    assert(read.status === 200, `an MCP read works: ${read.status} ${read.text}`);
    const wrote = await writesMemory(aliceToken);
    assert(wrote.status === 403, `an MCP write is refused: ${wrote.status} ${wrote.text}`);
    // The token names the MCP endpoint as its audience, so a REST route does not take it.
    expectRefusal(await json('/v1/memory?limit=1', { headers: auth(aliceToken) }), 401, 'INVALID_TOKEN');
  });
  await test('2c. The person sees the agent marked as managed by their organisation, on REST and over MCP', async () => {
    const rest = await json('/v1/agents', { headers: auth(aliceSession) });
    assert(rest.status === 200, `agents: ${rest.status}`);
    const row = (rest.body.data.agents as any[]).find((a) => a.name === agentName);
    assert(row, `the agent is in the person's list: ${agentName}`);
    assert(row.managed_by?.connection === CONN && row.managed_by.name === 'Contoso Oy' && row.managed_by.active === true, `the mark: ${JSON.stringify(row.managed_by)}`);
    assert(JSON.stringify(row.managed_by.groups) === JSON.stringify(['staff']) && row.managed_by.scopes_at_most.includes('memory:read'), `groups and the most it may hold: ${JSON.stringify(row.managed_by)}`);
    assert(row.registered_by === `sso:${CONN}`, `who asked for it: ${row.registered_by}`);
    const mine = (rest.body.data.agents as any[]).filter((a) => a.managed_by === null);
    assert(mine.every((a) => a.name !== agentName), 'no other agent carries the mark');
    const mcp = await callTool(await openSession(BASE, aliceToken), 'aimeat_agents_list', {});
    if (!mcp.isError) {
      const viaMcp = (mcp.data.agents as any[]).find((a) => a.name === agentName);
      assert(viaMcp?.managed_by?.connection === CONN, `the MCP list carries the mark: ${JSON.stringify(viaMcp?.managed_by)}`);
    }
    const again = await exchange(await assertion(SUB.alice));
    assert(again.status === 200, `a second assertion: ${again.status}`);
    const sub = JSON.parse(Buffer.from(String(again.body.access_token).split('.')[1], 'base64url').toString('utf8')).sub;
    assert(String(sub).split('#')[0] === agentName, `the same agent, not a second one: ${sub}`);
  });

  console.log('\n3. Every refusal of the assertion');
  await test('3a. No signature, an HMAC made with the published key, an unpublished key and another typ are refused alike', async () => {
    const body = Buffer.from(JSON.stringify(claimsFor(SUB.alice))).toString('base64url');
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: TYP, kid: KID })).toString('base64url')}.${body}.`;
    expectOAuth(await exchange(none), 400, 'invalid_grant');
    const hmac = await new SignJWT(claimsFor(SUB.alice) as never).setProtectedHeader({ alg: 'HS256', typ: TYP, kid: KID })
      .sign(new TextEncoder().encode(JSON.stringify(publicJwk)));
    expectOAuth(await exchange(hmac), 400, 'invalid_grant');
    const forged = await exchange(await assertion(SUB.alice, {}, { key: unpublished.privateKey as CryptoKey }));
    expectOAuth(forged, 400, 'invalid_grant');
    const idToken = await exchange(await assertion(SUB.alice, {}, { typ: 'JWT' }));
    expectOAuth(idToken, 400, 'invalid_grant');
    assert(forged.body.error_description === idToken.body.error_description, 'the answer does not say which check failed');
    assert(!/signature|typ|audience|key/i.test(forged.body.error_description), `the sentence names no check: ${forged.body.error_description}`);
  });
  await test('3b. Another audience, another client, a wrong secret and a public client are refused', async () => {
    expectOAuth(await exchange(await assertion(SUB.alice, { aud: resource })), 400, 'invalid_grant');
    expectOAuth(await exchange(await assertion(SUB.alice, { aud: [audience, 'https://elsewhere.example'] })), 400, 'invalid_grant');
    // The assertion names the second client; the first client presents it.
    expectOAuth(await exchange(await assertion(SUB.alice, { client_id: otherClient.id })), 400, 'invalid_grant');
    // The assertion names the first client; the second one presents it with its own secret.
    expectOAuth(await exchange(await assertion(SUB.alice), otherClient), 400, 'invalid_grant');
    expectOAuth(await exchange(await assertion(SUB.alice), { id: client.id, secret: 'not-the-secret' }), 401, 'invalid_client');
    expectOAuth(await exchange(await assertion(SUB.alice), { id: client.id }), 401, 'invalid_client');
    expectOAuth(await exchange(await assertion(SUB.alice, { client_id: publicClientId }), { id: publicClientId }), 401, 'invalid_client');
  });
  await test('3c. Expired, issued in the future, too long-lived, an untrusted issuer, a key-bound assertion, a tenant and another resource are refused', async () => {
    const now = Math.floor(Date.now() / 1000);
    expectOAuth(await exchange(await assertion(SUB.alice, { iat: now - 900, exp: now - 600 })), 400, 'invalid_grant');
    expectOAuth(await exchange(await assertion(SUB.alice, { iat: now + 900, exp: now + 1200 })), 400, 'invalid_grant');
    expectOAuth(await exchange(await assertion(SUB.alice, { exp: now + 86_400 })), 400, 'invalid_grant');
    expectOAuth(await exchange(await assertion(SUB.alice, { iss: `${IDP}/someone-else` })), 400, 'invalid_grant');
    expectOAuth(await exchange(await assertion(SUB.alice, { cnf: { jkt: 'x' } })), 400, 'invalid_grant');
    expectOAuth(await exchange(await assertion(SUB.alice, { tenant: 'tenant-b' })), 400, 'invalid_grant');
    expectOAuth(await exchange(await assertion(SUB.alice, { resource: 'https://elsewhere.example/mcp' })), 400, 'invalid_grant');
    expectOAuth(await exchange(await assertion(SUB.alice, { jti: undefined })), 400, 'invalid_grant');
  });
  await test('3d. One assertion works once: the second use is refused, and of two requests at once exactly one gets a token', async () => {
    const once = await assertion(SUB.alice);
    assert((await exchange(once)).status === 200, 'the first use');
    expectOAuth(await exchange(once), 400, 'invalid_grant');
    const raced = await assertion(SUB.alice);
    const both = await Promise.all([exchange(raced), exchange(raced)]);
    const statuses = both.map((r) => r.status).sort();
    assert(JSON.stringify(statuses) === JSON.stringify([200, 400]), `two requests with one assertion: ${JSON.stringify(statuses)}`);
  });

  console.log('\n4. The person and the group');
  await test('4a. An unknown subject, a subject of another connection and a person in no listed group get access_denied', async () => {
    const unknown = await exchange(await assertion(`nobody-${stamp}`));
    expectOAuth(unknown, 400, 'access_denied');
    // carol is a real account, of the other connection: this issuer does not reach her.
    const foreign = await exchange(await assertion(SUB.carol));
    expectOAuth(foreign, 400, 'access_denied');
    const noGroup = await exchange(await assertion(SUB.alice, { groups: ['visitors'] }));
    expectOAuth(noGroup, 400, 'access_denied');
    expectOAuth(await exchange(await assertion(SUB.alice, { groups: undefined })), 400, 'access_denied');
    assert(unknown.body.error_description === noGroup.body.error_description && unknown.body.error_description === foreign.body.error_description, 'one sentence for all of them');
    const carols = await json('/v1/admin/agents', { headers: auth(op.token) });
    assert(!JSON.stringify(carols.body).includes(`-${CONN}#carol`), 'no agent was made for the other connection\'s person');
  });
  await test('4b. An assertion asking past the group\'s set gets only what the set holds, and nothing when nothing is left', async () => {
    const r = await exchange(await assertion(SUB.alice, { scope: 'memory:read memory:write operator:admin *' }));
    assert(r.status === 200 && r.body.scope === 'memory:read', `narrowed to the set: ${r.status} ${r.body.scope}`);
    expectCall(await writesMemory(r.body.access_token), 403, 'the wider permission is not in the token');
    expectOAuth(await exchange(await assertion(SUB.alice, { scope: 'memory:write operator:admin' })), 400, 'invalid_scope');
    const full = await exchange(await assertion(SUB.alice, { scope: 'aimeat:full' }));
    assert(full.status === 200 && String(full.body.scope).split(' ').length === 4, `aimeat:full is the whole set and no more: ${full.body.scope}`);
  });
  await test('4c. The owner narrows the agent; a list wider than the group\'s set is refused and gives it nothing', async () => {
    // A list past what the organisation gives is refused with the permissions it withholds (the
    // pages' commit de770779c made it a refusal; it was saved and then cut at the token before).
    const wide = await json(`/v1/agents/${agentName}/scopes`, { method: 'PATCH', headers: auth(aliceSession), body: JSON.stringify({ scopes: ['memory:read', 'memory:write', 'storage:read', 'catalogue:read', 'social:read'] }) });
    assert(wide.status === 403 && wide.body?.error?.code === 'ORGANISATION_MANAGED' && (wide.body?.error?.details?.withheld ?? []).includes('memory:write'),
      `a wider list is refused with what is withheld: ${wide.status} ${JSON.stringify(wide.body?.error)}`);
    expectCall(await writesMemory(aliceToken), 403, 'the token issued before does not write');
    const fresh = await exchange(await assertion(SUB.alice));
    assert(fresh.status === 200 && !String(fresh.body.scope).includes('memory:write'), `a new token has no write either: ${fresh.body.scope}`);
    expectCall(await writesMemory(fresh.body.access_token), 403, 'and does not write');
    const narrow = await json(`/v1/agents/${agentName}/scopes`, { method: 'PATCH', headers: auth(aliceSession), body: JSON.stringify({ scopes: ['catalogue:read'] }) });
    assert(narrow.status === 200, `the owner narrows: ${narrow.status}`);
    expectCall(await readsMemory(aliceToken), 403, 'the narrowing reaches the token issued before');
    const narrowed = await exchange(await assertion(SUB.alice));
    assert(narrowed.status === 200 && narrowed.body.scope === 'catalogue:read', `and a new token: ${narrowed.body.scope}`);
    const back = await json(`/v1/agents/${agentName}/scopes`, { method: 'PATCH', headers: auth(aliceSession), body: JSON.stringify({ scopes: ['memory:read', 'storage:read', 'catalogue:read', 'social:read'] }) });
    assert(back.status === 200, `the owner gives the read back: ${back.status}`);
    expectCall(await readsMemory(aliceToken), 200, 'the read is back, inside the set');
  });
  await test('4d. A person in two listed groups gets both sets; the operator narrowing the group map reaches a token already issued', async () => {
    const two = await exchange(await assertion(SUB.bob, { groups: ['staff', 'writers', 'visitors'] }));
    assert(two.status === 200 && String(two.body.scope).includes('memory:write') && String(two.body.scope).includes('social:read'), `both sets: ${two.body.scope}`);
    bobToken = two.body.access_token;
    expectCall(await writesMemory(bobToken), 200, 'the second group\'s set lets it write');
    const narrowed = await updateConnection(op.token, { mcp_groups: [{ group: 'staff', preset: 'read-only' }] });
    assert(narrowed.status === 200, `the operator in person changes the map: ${narrowed.status} ${JSON.stringify(narrowed.body?.error)}`);
    expectCall(await writesMemory(bobToken), 403, 'the token issued before stops writing at once');
    expectCall(await readsMemory(bobToken), 200, 'and still reads, through the group that is left');
  });
  await test('4e. The operator\'s list of approved programs holds on this grant: a program not on it gets no token', async () => {
    assert((await setConfig(op.token, 'agents.approved_client_list', ['other-desk-ai'])).status === 200, 'the operator names another program');
    assert((await setConfig(op.token, 'agents.approved_clients', true)).status === 200, 'and switches the list on');
    try {
      const r = await exchange(await assertion(SUB.alice));
      expectOAuth(r, 400, 'invalid_grant');
      assert(r.body.reason === 'CLIENT_NOT_APPROVED', `the reason names the list: ${JSON.stringify(r.body)}`);
    } finally {
      assert((await setConfig(op.token, 'agents.approved_clients', false)).status === 200, 'the operator in person switches the list off');
      await setConfig(op.token, 'agents.approved_client_list', []).catch(() => undefined);
    }
    const again = await exchange(await assertion(SUB.alice));
    assert(again.status === 200, `with the list off the grant works again: ${again.status} ${JSON.stringify(again.body)}`);
  });

  console.log('\n5. The cut-off');
  await test('5a. A revoked token stops', async () => {
    const r = await exchange(await assertion(SUB.alice));
    assert(r.status === 200, `exchange: ${r.status} ${JSON.stringify(r.body)}`);
    expectCall(await readsMemory(r.body.access_token), 200, 'a working token');
    const revoked = await json('/v1/mcp/token/revoke', { method: 'POST', body: JSON.stringify({ token: r.body.access_token }) });
    assert(revoked.status === 200, `revoke: ${revoked.status}`);
    expectCall(await readsMemory(r.body.access_token), 401, 'the revoked token is refused');
    expectCall(await readsMemory(aliceToken), 200, 'another token of the same agent still works');
  });
  await test('5b. A deactivated account: its token stops, and an assertion for it gets no token', async () => {
    expectCall(await readsMemory(bobToken), 200, 'bob\'s token works before');
    // The directory deprovisions bob: the same SCIM request an identity provider sends for a leaver.
    const off = await scim(scimToken, CONN, 'PATCH', `/Users/${bobName}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', path: 'active', value: false }] });
    assert(off.status === 200 && off.body.active === false, `deprovision: ${off.status} ${JSON.stringify(off.body).slice(0, 200)}`);
    expectCall(await readsMemory(bobToken), 401, 'the token of the deactivated account is refused');
    expectCall(await readsMemory(aliceToken), 200, 'another person\'s token is not touched');
    expectOAuth(await exchange(await assertion(SUB.bob)), 400, 'access_denied');
  });
  await test('5c. The setting switched off: every managed token stops at once, the mark says so, and the grant answers plainly again', async () => {
    expectCall(await readsMemory(aliceToken), 200, 'alice\'s token works before');
    assert((await setConfig(op.token, SETTING, false)).status === 200, 'the operator switches it off');
    expectCall(await readsMemory(aliceToken), 403, 'the token holds nothing now');
    const row = ((await json('/v1/agents', { headers: auth(aliceSession) })).body.data.agents as any[]).find((a) => a.name === agentName);
    assert(row.managed_by.active === false && row.managed_by.scopes_at_most.length === 0, `the mark: ${JSON.stringify(row.managed_by)}`);
    expectOAuth(await exchange(await assertion(SUB.alice)), 400, 'unsupported_grant_type');
    assert(!(await metadata()).grant_types_supported.includes(GRANT), 'the metadata no longer lists the grant');
    const gone = await json(`/v1/agents/${agentName}`, { method: 'DELETE', headers: auth(aliceSession) });
    assert(gone.status === 200, `the person deletes the agent like any other: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
  });
} finally {
  if (op) {
    await setConfig(op.token, SETTING, false).catch(() => undefined);
    await setConfig(op.token, 'sso.enabled', false).catch(() => undefined);
  }
  idp.close();
}
finish();
