/**
 * @file test/e2e-extension-caller-app.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ctx.caller.app over POST /v1/ext/:ext/:action with real credentials: the hosted app an
 *   app grant's call came from, read by the node from the grant record (services/extension/invoke.ts).
 *   The designed use is the one audit finding F-ba3dfaa0e2 asked for: an extension lets only its own
 *   page approve something, and another app of the same owner holding ext:invoke is refused and
 *   approves nothing. A value the client sends (body, header, query) never becomes the field, and
 *   every caller that is not an app grant (the owner in person, an agent by device authorization and
 *   over the node MCP, an access token, a visitor) reads null.
 *
 *   FAIL FIRST, 2026-12-20: on the code before the change 5 of 7 were red at their first assertion:
 *   ctx.caller had no `app`, so the own page read `has: false`, its approval was refused
 *   OTHER_APP_DENIED, and every null case read `has: false`. Green before and after: the setup, and
 *   the other app's refusal, because a script with nothing to compare refuses every app.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=extension-caller-app
 * @version-history
 *   2026-12-20 — Initial (wish wish-lis-osa-n-kee-mik-sovellus-sit-kutsuu-ctx-caller-app).
 */
import { harness, assert, json, auth, installExtension, appGrantToken, BASE } from './helpers/purpose-kit.js';
import { registerOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';

const h = harness('ctx.caller.app: an extension sees which app calls it');
const stamp = Date.now().toString(36);
const owner = await registerOwner(BASE, `capp${stamp}`);
const EXT = `capp${stamp}`;
const OWN = 'tuki.html';
const OTHER = 'other.html';
const ownApp = `${owner.name}/${OWN}`;
const otherApp = `${owner.name}/${OTHER}`;
const PAGE = '<!doctype html><html><head><meta name="aimeat-scopes" content="ext:invoke"></head><body>app</body></html>';

let ownToken = '';
let otherToken = '';

await h.test('setup: two apps of one owner hold ext:invoke, and an extension gates the first', async () => {
    const manifest = [
        'metadata:', `  name: ${EXT}`, '  version: 1.0.0', '  description: approves only from its own page', '  author: t',
        'config:', '  app:', '    type: string', `    default: ${ownApp}`,
        'required_apis:', '  - memory', 'actions:',
        '  - id: whoami', '    method: POST', '    path: /whoami', '    public: true',
        '    input: { type: object }', '    output: { type: object }', '    script: whoami.js',
        '  - id: approve', '    method: POST', '    path: /approve',
        '    input: { type: object }', '    output: { type: object }', '    script: approve.js',
        '  - id: approved', '    method: POST', '    path: /approved',
        '    input: { type: object }', '    output: { type: object }', '    script: approved.js',
    ].join('\n');
    const scripts = {
        'whoami.js': 'export default async function (ctx) { return { has: "app" in ctx.caller, app: ctx.caller.app === undefined ? "undefined" : ctx.caller.app }; }',
        // The check the extension prompt teaches, word for word.
        'approve.js': [
            'export default async function (ctx, input) {',
            "  if (ctx.caller.roles.includes('app') && ctx.caller.app !== ctx.config.app) throw new Error('OTHER_APP_DENIED: another app called');",
            "  const list = (await ctx.memory.get('approved')) || [];",
            '  list.push({ reply: input.reply, by: ctx.caller.app || ctx.caller.gaii });',
            "  await ctx.memory.set('approved', list);",
            '  return { approved: input.reply };',
            '}',
        ].join('\n'),
        'approved.js': "export default async function (ctx) { return { list: (await ctx.memory.get('approved')) || [] }; }",
    };
    await installExtension(owner.token, EXT, manifest, scripts);
    ownToken = await appGrantToken(owner, OWN, 'ext:invoke', PAGE);
    otherToken = await appGrantToken(owner, OTHER, 'ext:invoke', PAGE);
    assert(ownToken && otherToken, 'both apps signed in');
});

const call = (action: string, token: string | null, body: Record<string, unknown> = {}, extra: { headers?: Record<string, string>; query?: string } = {}) =>
    json(`/v1/ext/${EXT}/${action}${extra.query ?? ''}`, {
        method: 'POST', headers: { ...(token ? auth(token) : {}), ...(extra.headers ?? {}) }, body: JSON.stringify(body),
    });
const appOf = async (token: string | null, body: Record<string, unknown> = {}, extra: { headers?: Record<string, string>; query?: string } = {}) => {
    const r = await call('whoami', token, body, extra);
    assert(r.status === 200, `whoami ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return r.body.data as { has: boolean; app: string | null };
};
const approvedList = async () => {
    const r = await call('approved', owner.token);
    assert(r.status === 200, `approved ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return r.body.data.list as Array<{ reply: string; by: string }>;
};

await h.test('an app grant\'s call names its own app, and another app of the same owner names its own', async () => {
    const own = await appOf(ownToken);
    assert(own.has && own.app === ownApp, `own page: ${JSON.stringify(own)}`);
    const other = await appOf(otherToken);
    assert(other.has && other.app === otherApp, `other app: ${JSON.stringify(other)}`);
});

await h.test('the own page approves, and the approval is stored under its app', async () => {
    const r = await call('approve', ownToken, { reply: 'from-own-page' });
    assert(r.status === 200 && r.body?.data?.approved === 'from-own-page', `own page approves: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const list = await approvedList();
    assert(list.some(a => a.reply === 'from-own-page' && a.by === ownApp), `read back: ${JSON.stringify(list)}`);
});

await h.test('another app of the same owner is refused 403 OTHER_APP_DENIED, and approves nothing', async () => {
    const before = (await approvedList()).length;
    const r = await call('approve', otherToken, { reply: 'from-other-app' });
    assert(r.status === 403, `refused: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(r.body?.error?.details?.reason === 'OTHER_APP_DENIED', `the reason names it: ${JSON.stringify(r.body?.error)}`);
    const list = await approvedList();
    assert(list.length === before && !list.some(a => a.reply === 'from-other-app'), `nothing was stored: ${JSON.stringify(list)}`);
});

await h.test('a value the client sends in the body, a header or the query never becomes the field', async () => {
    const spoof = { app: ownApp, caller: { app: ownApp } };
    const headers = { 'X-AIMEAT-App': ownApp, 'X-AIMEAT-Caller-App': ownApp, 'X-AIMEAT-App-Grant': 'none' };
    const query = `?app=${encodeURIComponent(ownApp)}&caller.app=${encodeURIComponent(ownApp)}`;
    const seen = await appOf(otherToken, spoof, { headers, query });
    assert(seen.app === otherApp, `the grant decides: ${JSON.stringify(seen)}`);
    const r = await call('approve', otherToken, { reply: 'spoofed', ...spoof }, { headers, query });
    assert(r.status === 403, `still refused: ${r.status}`);
    assert(!(await approvedList()).some(a => a.reply === 'spoofed'), 'nothing was stored');
    // The owner in person sending the same values reads null.
    const asOwner = await appOf(owner.token, spoof, { headers, query });
    assert(asOwner.has && asOwner.app === null, `owner: ${JSON.stringify(asOwner)}`);
});

await h.test('null for the owner in person, an agent, an access token and a visitor', async () => {
    const ownerSeen = await appOf(owner.token);
    assert(ownerSeen.has && ownerSeen.app === null, `owner: ${JSON.stringify(ownerSeen)}`);
    const agent = await connectAgentByDevice(BASE, { owner: owner.name, ownerToken: owner.token, name: `capp${stamp}`, scopes: ['ext:invoke'] });
    const agentSeen = await appOf(agent.token);
    assert(agentSeen.has && agentSeen.app === null, `agent: ${JSON.stringify(agentSeen)}`);
    const pat = await json('/v1/access/tokens', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ label: `capp${stamp}`, scopes: ['ext:invoke'] }) });
    assert(pat.status === 201 && typeof pat.body?.data?.token === 'string', `token: ${pat.status} ${JSON.stringify(pat.body?.error)}`);
    const patSeen = await appOf(pat.body.data.token);
    assert(patSeen.has && patSeen.app === null, `access token: ${JSON.stringify(patSeen)}`);
    const visitor = await appOf(null);
    assert(visitor.has && visitor.app === null, `visitor: ${JSON.stringify(visitor)}`);
});

await h.test('null for an agent over the node MCP (aimeat_extension_invoke)', async () => {
    const agent = await connectAgentByDevice(BASE, { owner: owner.name, ownerToken: owner.token, name: `cappmcp${stamp}`, scopes: ['ext:invoke'] });
    let sessionId = '';
    const rpc = async (method: string, params: Record<string, unknown>) => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${agent.token}`,
                ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
        });
        sessionId = res.headers.get('mcp-session-id') ?? sessionId;
        const text = await res.text();
        const line = (res.headers.get('content-type') ?? '').includes('text/event-stream')
            ? (text.split('\n').filter(l => l.startsWith('data: ')).pop() ?? 'data: {}').slice(6) : text;
        return JSON.parse(line);
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e-extension-caller-app', version: '1.0.0' } });
    const out = await rpc('tools/call', { name: 'aimeat_extension_invoke', arguments: { extension_name: `${owner.name}/${EXT}`, action_id: 'whoami', input: { app: ownApp } } });
    const text = out?.result?.content?.[0]?.text ?? '';
    assert(out?.result?.isError !== true, `the call ran: ${text || JSON.stringify(out)}`);
    const seen = JSON.parse(text);
    const data = seen.result ?? seen.data ?? seen;
    assert(data.has === true && data.app === null, `agent over MCP: ${text}`);
    // Read back as a visitor reads the extension's memory: the approvals still hold only the own page's.
    const stored = await json(`/v1/memory/ext:${EXT}/approved?soft=1`);
    assert(stored.status === 200, `read the approvals: ${stored.status} ${JSON.stringify(stored.body?.error)}`);
    const value = stored.body?.data?.value ?? stored.body?.data;
    const list = Array.isArray(value) ? value as Array<{ reply: string; by: string }> : [];
    assert(list.length === 1 && list[0].reply === 'from-own-page' && list[0].by === ownApp, `approvals: ${JSON.stringify(stored.body?.data)}`);
});

h.finish();
