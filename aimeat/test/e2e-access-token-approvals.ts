/**
 * @file e2e-access-token-approvals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what a session on a personal access token approves: it ends when the token is
 *   revoked, and nothing the agent or app stored is deleted (services/owner/pat-approvals.ts). Phase
 *   11: an agent (by consent and by the same-owner approval), an app grant and an ecosystem app.
 *   Phase 11b: an agent registered, imported or rekeyed, an MCP client consented to, and key-and-card
 *   agents approved (a proposal, the basic agents), with a connector the test holds as a socket, as in
 *   e2e-agent-v2.ts. Each phase also proves the use kept: approving with a token works, and an
 *   approval the person gave with their own sign-in is not touched.
 * @structure Phase 11 agent, app grant, ecosystem app · Phase 11b registration, import, rekey, MCP
 *   client, proposal, basic agents, a waiting agent's late enrolment.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-access-token-approvals
 * @version-history
 *   2026-12-13 — Another person's DELETE of the token answers 404 and ends nothing its session approved.
 *   2026-12-13 — Initial: Phase 11 and 11b moved unchanged out of e2e-access-tokens.ts (which went past
 *     800 lines), onto test/helpers/harness.ts, with the consent device flow through
 *     test/helpers/agent-device.ts (security review M3).
 */
import { createHash, randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { CompactSign, importJWK, exportJWK, generateKeyPair as joseKeyPair, calculateJwkThumbprint } from 'jose';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { mcpPkce, authorizeParams, tokenParams } from './helpers/mcp-oauth-pkce.js';

/** The request shape the moved phases were written against: `data` is the answer's body. */
async function api(path: string, opts: { method?: string; body?: any; bearer?: string } = {}): Promise<{ status: number; data: any }> {
  const r = await json(path, {
    method: opts.method ?? 'POST',
    headers: opts.bearer ? { Authorization: 'Bearer ' + opts.bearer } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: r.status, data: r.body };
}

async function registerAndLogin(username: string, password: string): Promise<string> {
  const reg = await api('/v1/ghii', { body: { username, display_name: username, password } });
  assert(reg.status === 201 && reg.data?.ok, `register ${username} failed: ${reg.status} ${reg.data?.error?.message}`);
  const login = await api('/v1/ghii/login', { body: { username, password } });
  assert(login.status === 200 && login.data?.ok, `login ${username} failed: ${login.status}`);
  return login.data.data.token;
}

async function main() {
  const stamp = Date.now();
  const pw = 'AccessT0ken#Pw';

  // Security review M3 (2026-12-13): a session on a Full access token approved an agent, an app grant
  // and an ecosystem app, and each approval kept working after the person revoked the token. Each now
  // ends with the token; approving with a token stays possible, an approval the person gave with their
  // own sign-in is not touched, and nothing the agent or app stored is deleted.
  console.log('\nPhase 11 — What a token\'s session approved ends with that token');
  const userE = `pate${stamp}`;
  const appPat = `patgrant-${stamp}.html`, appOwn = `owngrant-${stamp}.html`;
  const ecoPat = `pateco${stamp % 100000}`, ecoOwn = `owneco${stamp % 100000}`;
  let jwtE = '', rootE = '', rootIdE = '', rootJwtE = '';
  const via: Record<string, { token: string; refresh?: string; privateKey?: string; gaii?: string }> = {};
  const own: Record<string, { token: string; refresh?: string; gaii?: string }> = {};
  const agentNote = `pat-agent-note-${stamp}`, appNote = `pat-app-note-${stamp}`, ecoNote = `pat-eco-note-${stamp}`;

  // The same-owner approval answers the device-token poll itself; the consent flow is the helper's.
  const devicePoll = async (deviceCode: string) => {
    const r = await api('/v1/agents/device-token', { body: { device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' } });
    assert(r.status === 200, `device-token: ${r.status} ${JSON.stringify(r.data)}`);
    return { token: r.data.access_token as string, privateKey: r.data.privateKey as string, gaii: r.data.gaii as string };
  };
  const agentByConsent = async (name: string, ownerToken: string) => {
    const a = await connectAgentByDevice(BASE, { owner: userE, ownerToken, name, scopes: ['*'] });
    return { token: a.token, privateKey: a.answer.privateKey as string, gaii: a.answer.gaii as string };
  };
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const REDIRECT = 'http://localhost:9911/callback';
  const appGrant = async (file: string, bearer: string) => {
    const q = new URLSearchParams({
      app: `${userE}/${file}`, response_type: 'code', scope: 'memory:read memory:write',
      redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    });
    const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const rid = decodeURIComponent(/req=([^&]+)/.exec(res.headers.get('location') ?? '')?.[1] ?? '');
    assert(!!rid, `authorize ${file}: ${res.status} ${res.headers.get('location')}`);
    const con = await api('/v1/app-grants/authorize-consent', { bearer, body: { request_id: rid } });
    assert(con.status === 200, `consent ${file}: ${con.status} ${JSON.stringify(con.data?.error)}`);
    const code = new URL(con.data.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await api('/v1/app-grants/token', { body: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT } });
    assert(tok.status === 200, `token ${file}: ${tok.status} ${JSON.stringify(tok.data?.error)}`);
    return { token: tok.data.data.access_token as string, refresh: tok.data.data.refresh_token as string };
  };
  const ecoApp = async (app: string, bearer: string) => {
    const keys = await generateKeyPair();
    const h = await api('/v1/ecosystem-apps/hello', { body: { owner: userE, app, display_name: app, public_key: keys.publicKey, scopes: ['memory:read', 'memory:write'] } });
    assert(h.status === 200, `hello ${app}: ${h.status} ${JSON.stringify(h.data?.error)}`);
    const ap = await api(`/v1/ecosystem-apps/${h.data.data.user_code}/approve`, { bearer, body: { action: 'approve', scopes: ['memory:read', 'memory:write'] } });
    assert(ap.status === 200, `approve ${app}: ${ap.status} ${JSON.stringify(ap.data?.error)}`);
    const t = await api('/v1/ecosystem-apps/token', { body: { device_code: h.data.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' } });
    assert(t.status === 200, `eco token ${app}: ${t.status} ${JSON.stringify(t.data)}`);
    return { token: t.data.access_token as string, gaii: ap.data.data.geai as string };
  };

  await test('setup: owner E signs in, makes a Full token (1 hour), and publishes two apps', async () => {
    jwtE = await registerAndLogin(userE, pw);
    const root = await api('/v1/access/tokens', { bearer: jwtE, body: { label: `approver-${stamp}`, grant_owner: true, expires_in: 3600 } });
    assert(root.status === 201, `mint: ${root.status}`);
    rootE = root.data.data.token; rootIdE = root.data.data.id;
    const x = await api('/v1/auth/token/exchange', { bearer: rootE });
    assert(x.status === 200, `exchange: ${x.status}`);
    rootJwtE = x.data.data.access_token;
    for (const file of [appPat, appOwn]) {
      const pub = await api('/v1/apps', { bearer: jwtE, body: { filename: file, content: Buffer.from('<!DOCTYPE html><html><body>grant</body></html>').toString('base64'), name: file, description: 'grant test app', category: 'utility' } });
      assert(pub.status === 201, `publish ${file}: ${pub.status} ${JSON.stringify(pub.data?.error)}`);
    }
  });

  await test('use kept: the Full token\'s session approves an agent, an app grant and an ecosystem app, and each works', async () => {
    via.agent = await agentByConsent(`patagent${stamp % 100000}`, rootJwtE);
    const auto = await api('/v1/agents/device-authorize', { bearer: rootE, body: { agent_name: `patauto${stamp % 100000}`, owner: userE, mode: 'interactive' } });
    assert(auto.status === 200 && auto.data?.data?.auto_approved === true, `same-owner approval: ${auto.status} ${JSON.stringify(auto.data?.data ?? auto.data?.error)}`);
    via.auto = await devicePoll(auto.data.data.device_code);
    via.app = await appGrant(appPat, rootE);
    via.eco = await ecoApp(ecoPat, rootE);
    for (const [name, c] of Object.entries(via)) {
      const r = await api('/v1/memory', { method: 'GET', bearer: c.token });
      assert(r.status === 200, `the ${name} approval does not work before the revoke, got ${r.status}`);
    }
    const w1 = await api('/v1/memory', { bearer: via.agent.token, body: { key: agentNote, value: { by: 'agent' }, visibility: 'private' } });
    const w2 = await api('/v1/memory', { bearer: via.app.token, body: { key: appNote, value: { by: 'app' }, visibility: 'private' } });
    const w3 = await api('/v1/memory', { bearer: via.eco.token, body: { key: ecoNote, value: { by: 'eco' }, visibility: 'private' } });
    assert([w1, w2, w3].every(w => w.status === 200 || w.status === 201), `writes: ${w1.status} ${w2.status} ${w3.status}`);
  });

  await test('use kept: the person approves an agent, an app grant and an ecosystem app with their own sign-in', async () => {
    own.agent = await agentByConsent(`ownagent${stamp % 100000}`, jwtE);
    own.app = await appGrant(appOwn, jwtE);
    own.eco = await ecoApp(ecoOwn, jwtE);
    for (const [name, c] of Object.entries(own)) {
      const r = await api('/v1/memory', { method: 'GET', bearer: c.token });
      assert(r.status === 200, `the person's ${name} approval does not work, got ${r.status}`);
    }
  });

  await test('another person can neither revoke the token nor end what its session approved', async () => {
    const stranger = await registerAndLogin(`patx${stamp}`, pw);
    const del = await json(`/v1/access/tokens/${rootIdE}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + stranger } });
    // The route answers another person's id as a missing token: nothing says the token exists.
    expectHiddenFromOther(del, 'a stranger revoking the token');
    expectRefusal(del, 404, 'NOT_FOUND');
    for (const [name, c] of Object.entries(via)) {
      const r = await api('/v1/memory', { method: 'GET', bearer: c.token });
      assert(r.status === 200, `${name} stopped after a stranger's revoke attempt: ${r.status}`);
    }
  });

  await test('revoking the Full token ends every approval its session gave', async () => {
    const del = await api(`/v1/access/tokens/${rootIdE}`, { method: 'DELETE', bearer: jwtE });
    assert(del.status === 200, `revoke: ${del.status}`);
    const still: string[] = [];
    for (const [name, c] of Object.entries(via)) {
      const r = await api('/v1/memory', { method: 'GET', bearer: c.token });
      if (r.status !== 401) still.push(`${name} token ${r.status}`);
    }
    const timestamp = new Date().toISOString();
    const signIn = await api('/v1/auth/token', { body: { gaii: via.agent.gaii, timestamp, signature: await sign(via.agent.privateKey!, via.agent.gaii + timestamp) } });
    if (signIn.status !== 401) still.push(`agent key sign-in ${signIn.status}`);
    const refresh = await api('/v1/app-grants/token', { body: { grant_type: 'refresh_token', refresh_token: via.app.refresh } });
    if (refresh.status !== 401) still.push(`app grant refresh ${refresh.status}`);
    assert(still.length === 0, `SECURITY: what the revoked token's session approved still works: ${still.join(', ')}`);
  });

  await test('use kept: the person\'s own approvals keep working after the token is revoked', async () => {
    for (const [name, c] of Object.entries(own)) {
      const r = await api('/v1/memory', { method: 'GET', bearer: c.token });
      assert(r.status === 200, `the person's ${name} approval stopped working, got ${r.status}`);
    }
    const refresh = await api('/v1/app-grants/token', { body: { grant_type: 'refresh_token', refresh_token: own.app.refresh } });
    assert(refresh.status === 200, `the person's app grant no longer refreshes, got ${refresh.status}`);
  });

  await test('use kept: the agent, the outside app and what they and the app wrote are still there for the owner', async () => {
    const agents = await api('/v1/agents', { method: 'GET', bearer: jwtE });
    const names = (agents.data?.data?.agents ?? []).map((a: any) => a.name);
    assert(names.includes(`patagent${stamp % 100000}`) && names.includes(`patauto${stamp % 100000}`), `the agents are gone: ${names.join(', ')}`);
    const apps = await api('/v1/ecosystem-apps', { method: 'GET', bearer: jwtE });
    const rec = (apps.data?.data?.ecosystem_apps ?? []).find((a: any) => a.app === ecoPat);
    assert(!!rec && rec.status === 'revoked', `the outside app's record: ${JSON.stringify(rec)}`);
    const mine = await api(`/v1/memory/${encodeURIComponent(appNote)}`, { method: 'GET', bearer: jwtE });
    assert(mine.status === 200, `the record the app wrote is gone: ${mine.status}`);
    const all = await api('/v1/memory', { method: 'GET', bearer: jwtE });
    const items = (all.data?.data?.items ?? []) as any[];
    assert(items.some(i => i.key === ecoNote && i.owner_gaii === via.eco.gaii), 'the record the outside app wrote is gone');
    assert(items.some(i => i.key === agentNote && i.owner_gaii === via.agent.gaii), 'the record the agent wrote is gone');
  });

  // The rest of the same defect: every other route where a token's session gives a credential. A
  // second Full token approves through each; the connector is a socket the test holds, as in
  // e2e-agent-v2.ts.
  console.log('\nPhase 11b — The other routes where a token\'s session gives a credential');
  let root2 = '', root2Id = '', root2Jwt = '';
  const v1: Record<string, { gaii: string; token: string; privateKey: string }> = {};
  const v2Tokens: Record<string, string> = {};
  const v2Keys = new Map<string, { privateKey: string; publicKey: string; kid: string }>();
  let mcp = { clientId: '', clientSecret: '', accessToken: '', refreshToken: '' };
  let seat = { gaii: '', token: '', privateKey: '' };
  let daemon: { ws: WebSocket; mode: 'enrol' | 'decline'; declined: any; close(): void } | null = null;
  const NODE = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
  const signIn = async (gaii: string, privateKey: string) => {
    const ts = new Date().toISOString();
    return api('/v1/auth/token', { body: { gaii, timestamp: ts, signature: await sign(privateKey, gaii + ts) } });
  };
  const registered = async (bearer: string, name: string) => {
    const r = await api('/v1/agents', { bearer, body: { name, owner: userE, capabilities: [], mode: 'interactive', scopes: ['*'] } });
    assert(r.status === 201, `POST /v1/agents ${name}: ${r.status} ${JSON.stringify(r.data?.error)}`);
    const gaii = r.data.data.agent.gaii as string;
    const t = await signIn(gaii, r.data.data.private_key);
    assert(t.status === 200, `sign-in ${name}: ${t.status}`);
    return { gaii, token: t.data.data.token as string, privateKey: r.data.data.private_key as string };
  };
  const mcpInit = async (token: string) => (await fetch(`${BASE}/v1/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'pat-e2e', version: '1.0.0' } } }),
  })).status;
  const makeV2Key = async () => {
    const pair = await joseKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    const priv = await exportJWK(pair.privateKey); const pub = await exportJWK(pair.publicKey);
    return { privateKey: priv.d!, publicKey: pub.x!, kid: await calculateJwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x: pub.x! }, 'sha256') };
  };
  const signJws = async (payload: unknown, key: { privateKey: string; publicKey: string; kid: string }) =>
    new CompactSign(new TextEncoder().encode(JSON.stringify(payload))).setProtectedHeader({ alg: 'EdDSA', kid: key.kid })
      .sign(await importJWK({ kty: 'OKP', crv: 'Ed25519', d: key.privateKey, x: key.publicKey }, 'EdDSA'));
  const enrol = async (offer: any) => {
    const cards: string[] = [];
    const made = new Map<string, { privateKey: string; publicKey: string; kid: string }>();
    for (const o of offer.agents) {
      const key = await makeV2Key();
      made.set(o.name, key);
      cards.push(await signJws({
        spec: 'aimeat.agent-card/v1', gaii: o.gaii, name: o.name, owner: userE, node: NODE,
        displayName: o.display_name ?? o.name, description: o.description ?? '', runtime: { platform: 'e2e-daemon', version: '1.0.0' },
        runMode: o.run_mode ?? 'spawn', skills: [], modalities: ['text'], requestedScopes: o.scopes ?? [],
        publicKey: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey, kid: key.kid }, jwksUri: o.jwks_url, cardUri: o.card_url,
        issuedAt: new Date().toISOString(),
      }, key));
    }
    const r = await api('/v1/agents/v2/enrol', { bearer: seat.token, body: { grant_id: offer.grant_id, cards } });
    if (r.status === 200) {
      for (const e of r.data.data.enrolled as any[]) { v2Tokens[e.name] = e.access_token; v2Keys.set(e.name, made.get(e.name)!); }
    }
    return r;
  };
  const v2Token = async (name: string) => {
    const key = v2Keys.get(name)!;
    const now = Math.floor(Date.now() / 1000);
    const assertion = await signJws({ sub: `${name}#${userE}@${NODE}`, aud: NODE, iat: now, exp: now + 60, jti: randomBytes(8).toString('hex') }, key);
    return api('/v1/agents/v2/token', { body: { grant_type: 'urn:aimeat:params:oauth:grant-type:agent-key', assertion } });
  };
  const crewDef = {
    agent_name: 'placeholder',
    agents: [{ role: 'Watcher', goal: 'watch', backstory: 'You watch.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'watch', description: 'Watch this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Watcher' }],
  };
  const proposeAndApprove = async (name: string, bearer: string) => {
    const p = await api('/v1/agents/v2/agent-proposals', { bearer: jwtE, body: { name, purpose: 'Watches the sources and reports what changed.', scopes: ['memory:read'], crew_def: crewDef } });
    assert(p.status === 201, `propose ${name}: ${p.status} ${JSON.stringify(p.data?.error)}`);
    return api(`/v1/agents/v2/agent-proposals/${p.data.data.proposal.id}/approve`, { bearer, body: {} });
  };

  await test('setup: a second Full token, and the person\'s own connector connected', async () => {
    const root = await api('/v1/access/tokens', { bearer: jwtE, body: { label: `approver2-${stamp}`, grant_owner: true, expires_in: 3600 } });
    assert(root.status === 201, `mint: ${root.status}`);
    root2 = root.data.data.token; root2Id = root.data.data.id;
    const x = await api('/v1/auth/token/exchange', { bearer: root2 });
    root2Jwt = x.data.data.access_token;
    seat = await registered(jwtE, `seat${stamp % 100000}`);
    daemon = await new Promise((resolve, reject) => {
      const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/v1/connect/tunnel', { headers: { Authorization: `Bearer ${seat.token}`, 'X-AIMEAT-Install': `inst-${stamp}` } });
      const d = { ws, mode: 'enrol' as 'enrol' | 'decline', declined: null as any, close: () => { try { ws.close(); } catch { /* gone */ } } };
      const timer = setTimeout(() => reject(new Error('tunnel did not welcome in time')), 10_000);
      ws.on('message', (data) => {
        let frame: any;
        try { frame = JSON.parse(data.toString()); } catch { return; }
        if (frame.type === 'welcome') { clearTimeout(timer); resolve(d); return; }
        if (frame.type !== 'invoke') return;
        const answer = frame.capability !== 'aimeat.agents.enrol'
          ? Promise.resolve({ ok: true, result: { valid: true } })
          : d.mode === 'decline'
            ? (d.declined = frame.input, Promise.resolve({ ok: false, result: { code: 'NOT_NOW', message: 'declined for the test' } }))
            : enrol(frame.input).then(r => r.status === 200
              ? { ok: true, result: { attached: (r.data.data.enrolled as any[]).map(e => e.name) } }
              : { ok: false, result: r.data?.error ?? null });
        void answer.then(r => ws.send(JSON.stringify({ type: 'invoke_result', id: frame.id, ok: r.ok, result: r.result })));
      });
      ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
  });

  await test('use kept: the token\'s session registers, imports and rekeys agents, consents to an MCP client, and approves key-and-card agents', async () => {
    v1.registered = await registered(root2, `patreg${stamp % 100000}`);
    const imp = await api('/v1/agents/import', { bearer: root2, body: { agent: { name: `patimp${stamp % 100000}`, owner: userE } } });
    assert(imp.status === 201, `import: ${imp.status} ${JSON.stringify(imp.data?.error)}`);
    const impGaii = imp.data.data.agent.gaii as string;
    const impIn = await signIn(impGaii, imp.data.data.private_key);
    assert(impIn.status === 200, `import sign-in: ${impIn.status}`);
    v1.imported = { gaii: impGaii, token: impIn.data.data.token, privateKey: imp.data.data.private_key };
    const toRekey = await registered(jwtE, `patrekey${stamp % 100000}`);
    const rk = await api(`/v1/agents/${encodeURIComponent(toRekey.gaii)}/rekey`, { bearer: root2 });
    assert(rk.status === 200, `rekey: ${rk.status} ${JSON.stringify(rk.data?.error)}`);
    const rkIn = await signIn(toRekey.gaii, rk.data.data.private_key);
    assert(rkIn.status === 200, `rekeyed sign-in: ${rkIn.status}`);
    v1.rekeyed = { gaii: toRekey.gaii, token: rkIn.data.data.token, privateKey: rk.data.data.private_key };
    for (const [name, c] of Object.entries(v1)) {
      const r = await api('/v1/memory', { method: 'GET', bearer: c.token });
      assert(r.status === 200, `the ${name} agent does not work before the revoke, got ${r.status}`);
    }

    const reg = await api('/v1/mcp/register', { body: { client_name: `pat-mcp-${stamp}`, redirect_uris: [] } });
    assert(reg.status === 201, `mcp/register ${reg.status}`);
    const pkce = mcpPkce(BASE);
    const consent = await api('/v1/mcp/authorize-consent', { body: { client_id: reg.data.client_id, gaii: own.agent.gaii, owner_token: root2Jwt, ...authorizeParams(pkce) } });
    assert(consent.status === 200 && typeof consent.data?.code === 'string', `mcp consent: ${consent.status} ${JSON.stringify(consent.data)}`);
    const tok = await api('/v1/mcp/token', { body: { grant_type: 'authorization_code', code: consent.data.code, client_id: reg.data.client_id, client_secret: reg.data.client_secret, ...tokenParams(pkce) } });
    assert(tok.status === 200, `mcp/token ${tok.status} ${JSON.stringify(tok.data)}`);
    mcp = { clientId: reg.data.client_id, clientSecret: reg.data.client_secret, accessToken: tok.data.access_token, refreshToken: tok.data.refresh_token };
    assert(await mcpInit(mcp.accessToken) === 200, 'the MCP client does not work before the revoke');

    const ap = await proposeAndApprove(`patprop${stamp % 100000}`, root2);
    assert(ap.status === 200, `proposal approve: ${ap.status} ${JSON.stringify(ap.data?.error)}`);
    const basic = await api('/v1/agents/v2/basic-agents', { bearer: root2, body: {} });
    assert(basic.status === 200, `basic agents: ${basic.status} ${JSON.stringify(basic.data?.error)}`);
    for (const name of [`patprop${stamp % 100000}`, 'concierge', 'workflow-manager']) {
      assert(!!v2Tokens[name], `no key-and-card credential for ${name}: ${Object.keys(v2Tokens).join(', ')}`);
      const r = await api('/v1/memory', { method: 'GET', bearer: v2Tokens[name] });
      assert(r.status === 200, `the ${name} agent does not work before the revoke, got ${r.status}`);
      assert((await v2Token(name)).status === 200, `${name} cannot mint from its key before the revoke`);
    }
    daemon!.mode = 'decline';
    const waiting = await proposeAndApprove(`patwait${stamp % 100000}`, root2);
    assert(waiting.status === 200 && !!daemon!.declined?.grant_id, `waiting approve: ${waiting.status} ${JSON.stringify(waiting.data?.error ?? waiting.data?.data)}`);
  });

  await test('revoking the second token ends every credential its session gave on those routes', async () => {
    const del = await api(`/v1/access/tokens/${root2Id}`, { method: 'DELETE', bearer: jwtE });
    assert(del.status === 200, `revoke: ${del.status}`);
    const still: string[] = [];
    for (const [name, c] of Object.entries(v1)) {
      const r = await api('/v1/memory', { method: 'GET', bearer: c.token });
      if (r.status !== 401) still.push(`${name} token ${r.status}`);
      const s = await signIn(c.gaii, c.privateKey);
      if (s.status !== 401) still.push(`${name} key sign-in ${s.status}`);
    }
    const init = await mcpInit(mcp.accessToken);
    if (init !== 401) still.push(`MCP access token ${init}`);
    const refresh = await api('/v1/mcp/token', { body: { grant_type: 'refresh_token', refresh_token: mcp.refreshToken, client_id: mcp.clientId, client_secret: mcp.clientSecret } });
    if (refresh.status !== 400) still.push(`MCP refresh ${refresh.status}`);
    for (const name of [`patprop${stamp % 100000}`, 'concierge', 'workflow-manager']) {
      const r = await api('/v1/memory', { method: 'GET', bearer: v2Tokens[name] });
      if (r.status !== 401) still.push(`${name} token ${r.status}`);
      const t = await v2Token(name);
      if (t.status === 200) still.push(`${name} key mint ${t.status}`);
    }
    const late = await enrol(daemon!.declined);
    if (late.status === 200) still.push(`a waiting agent enrolled after the revoke (${late.status})`);
    assert(still.length === 0, `SECURITY: what the revoked token's session gave still works: ${still.join(', ')}`);
  });

  await test('use kept: the person\'s own connector, agent and MCP-connected agent keep working, and the agents stay', async () => {
    const r = await api('/v1/memory', { method: 'GET', bearer: seat.token });
    assert(r.status === 200, `the person's connector agent stopped working, got ${r.status}`);
    const o = await api('/v1/memory', { method: 'GET', bearer: own.agent.token });
    assert(o.status === 200, `the agent the MCP client acted as stopped working, got ${o.status}`);
    const agents = await api('/v1/agents', { method: 'GET', bearer: jwtE });
    const names = (agents.data?.data?.agents ?? []).map((a: any) => a.name);
    for (const n of [`patreg${stamp % 100000}`, `patimp${stamp % 100000}`, `patrekey${stamp % 100000}`, `patprop${stamp % 100000}`, 'concierge'])
      assert(names.includes(n), `the agent ${n} is gone: ${names.join(', ')}`);
    daemon?.close();
  });

  finish();
}

main();
