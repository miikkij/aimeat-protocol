/**
 * @file test/helpers/stranger/kinds-network-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The second half of area "network": attached MCP servers, outside accounts (connections) and what
 *   goes out through them, a person's own server, a network and its agreement, an app only its owner opens, an
 *   unlisted agent at the sign-in routes, and the account itself. kinds-network.ts joins these to its own.
 * @structure startFarServer · connectionOf · linkKinds
 * @usage import { linkKinds } from './kinds-network-2.js';
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { assert, BASE } from '../harness.js';
import { suitePort } from '../free-port.js';
import { startFakeProvider, type FakeProvider } from '../fake-oauth-provider.js';
import { makeAgent } from '../mcp-session.js';
import { BROWSER_START, roundCookie } from '../oauth-round.js';
import { plantMemoryRecord } from '../plant-memory.js';
import { appConsent } from '../purpose-kit.js';
import { setAgentsHidden } from './kinds-core-agent.js';
import { CLOSED, makeOrganism } from './kinds-core-organism.js';
import { pick, type Kind } from './kind.js';
import type { World } from './world.js';

/** The runner locks the ports a suite's own file names, so both suites that make these kinds name this one and the provider's in their headers. */
const FAR_PORT = suitePort(32600, BASE);
let farServer: http.Server | null = null;

/** The server alice attaches: one tool that repeats its input, a new session for each request without one. */
async function startFarServer(): Promise<string> {
    const sessions = new Map<string, NodeStreamableHTTPServerTransport>();
    farServer ??= await new Promise<http.Server>((ready) => {
        const s = http.createServer(async (req, res) => {
            const sid = req.headers['mcp-session-id'] as string | undefined;
            let transport = sid ? sessions.get(sid) : undefined;
            if (!transport) {
                const srv = new McpServer({ name: 'stranger-far-side', version: '1.0.0' });
                srv.registerTool('echo', { description: 'Repeats its input.', inputSchema: z.object({ text: z.string() }), annotations: { readOnlyHint: true } },
                    async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }));
                const made: NodeStreamableHTTPServerTransport = new NodeStreamableHTTPServerTransport({
                    sessionIdGenerator: () => randomUUID(), onsessioninitialized: (id: string) => { sessions.set(id, made); },
                });
                transport = made;
                await srv.connect(made);
            }
            const chunks: Buffer[] = [];
            for await (const c of req) chunks.push(c as Buffer);
            await transport.handleRequest(req, res, chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined);
        });
        s.listen(FAR_PORT, '127.0.0.1', () => ready(s));
    });
    return `http://127.0.0.1:${FAR_PORT}/mcp`;
}

let provider: FakeProvider | null = null;

/** Start a sign-in round of alice's at the test provider. `browser`: as her own browser does. */
async function startRound(w: World, browser: boolean, mode = 'personal'): Promise<{ state: string; cookie: string }> {
    // The address the runner gives the node (AIMEAT_CONNECT_FAKE_BASE_URL).
    provider ??= await startFakeProvider(28388);
    const res = await fetch(`${BASE}/v1/connections/start`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${w.alice.token}`, ...(browser ? BROWSER_START : {}) },
        body: JSON.stringify({ provider: 'fake', mode, return_url: '/profile#access' }),
    });
    const body = await res.json() as any;
    assert(res.status === 200, `the round starts: ${res.status} ${JSON.stringify(body.error)}`);
    return { state: body.data.state, cookie: roundCookie(res) };
}

/** An outside account of alice's that she shares through her apps, connected as `subject`. */
async function connectionOf(w: World, subject: string): Promise<string> {
    const { state, cookie } = await startRound(w, true, 'shared');
    const back = await fetch(`${BASE}/v1/connections/callback?state=${encodeURIComponent(state)}&code=code-${subject}`, { redirect: 'manual', headers: { Cookie: cookie } });
    assert(back.status === 302, `the callback: ${back.status}`);
    const list: any[] = (await w.get('/v1/connections', w.alice.token)).body.data.connections;
    const mine = list.find((c) => JSON.stringify(c).includes(subject));
    assert(typeof mine?.id === 'string', `alice's connections name ${subject}: ${JSON.stringify(list)}`);
    return mine.id;
}

const video = (w: World, token: string) => w.post('/v1/storage', token, {
    key: `video-${w.S}.mp4`, visibility: 'private', mime_type: 'video/mp4', data: Buffer.from('not really a video').toString('base64'),
});

export const linkKinds: Kind[] = [
    {
        name: 'attached MCP server',
        make: async (w) => {
            const url = await startFarServer();
            const real: string = (await w.post('/v1/mcp-servers', w.alice.token, { name: `closed${w.S}`, title: `Closed server ${w.word}`, description: w.word, url })).server.id;
            await w.post(`/v1/mcp-servers/${real}/grants`, w.alice.token, { grantee: w.aliceAgent.gaii, tools: '*' }, 'PUT');
            return { real, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/mcp-servers/{id}'),
        params: (w, id) => ({ id, grantee: w.aliceAgent.gaii }),
        fill: (w) => ({
            'PATCH /v1/mcp-servers/{id}': { body: { title: `Closed server ${w.word} again` } },
            'PUT /v1/mcp-servers/{id}/grants': { body: { grantee: w.aliceAgent.gaii, tools: '*' } },
            'POST /v1/mcp-servers/{id}/call': { body: { tool: 'echo', arguments: { text: 'x' } } },
        }),
        args: (_w, props, id, tool) => (/^aimeat_mcp_(tools|call|authorize|sign_out|update|detach|grant_list|grant_set|grant_revoke)$/.test(tool) ? pick(props, id, ['server']) : null),
        read: () => '/v1/mcp-servers',
    },
    {
        name: 'group an MCP server is attached to',
        make: async (w) => {
            await startFarServer();
            return { real: await makeOrganism(w, `Closed servers ${w.word}`, CLOSED), made: randomUUID() };
        },
        under: (p) => p === '/v1/mcp-servers/organism', params: () => ({}),
        body: (w, id) => ({ organism_id: id, name: `group${w.S}`, url: `http://127.0.0.1:${FAR_PORT}/mcp` }),
        args: () => null, read: (_w, id) => `/v1/organisms/${id}`,
    },
    {
        name: 'sign-in to an outside account that waits',
        make: async (w) => {
            const { state } = await startRound(w, false);
            return { real: state, made: state.split('').reverse().join('') };
        },
        under: (p) => p.startsWith('/v1/oauth-rounds/{state}'), params: (_w, id) => ({ state: id }),
        args: () => null, read: (_w, id) => `/v1/oauth-rounds/${encodeURIComponent(id)}`,
    },
    {
        name: 'published post',
        make: async (w) => {
            const connection = await connectionOf(w, `posted-${w.S}`);
            await video(w, w.alice.token);
            const done = await w.post('/v1/connections/publish', w.alice.token, { connection_id: connection, storage_key: `video-${w.S}.mp4`, caption: w.word });
            return { real: done.attempt.id, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/connections/attempts/{id}'), params: (_w, id) => ({ id }),
        args: (_w, props, id, tool) => (tool === 'aimeat_connection_replies' ? pick(props, id, ['attempt_id']) : null),
        read: () => '/v1/connections/attempts',
    },
    {
        name: 'post that waits for an answer', inPublic: true,
        make: async (w) => {
            const connection = await connectionOf(w, `held-${w.S}`);
            const file = `campaign-${w.S}.html`;
            await w.post('/v1/apps', w.alice.token, { filename: file, content: Buffer.from('<!DOCTYPE html><html><body>app</body></html>').toString('base64'), name: `Campaign ${w.S}`, description: 'x', category: 'utility' });
            await w.post(`/v1/connections/${connection}/delegations`, w.alice.token, { app_id: `app:campaign-${w.S}`, action: 'publish-video', moderation: 'hold' });
            const inApp = await appConsent(`${w.alice.name}/${file}`, w.dave.token, 'connections:use storage:write', BASE);
            await video(w, w.dave.token);
            const held = await w.post('/v1/connections/publish', inApp.token, { app_id: `app:campaign-${w.S}`, action: 'publish-video', storage_key: `video-${w.S}.mp4`, caption: w.word });
            const post = (await w.get(`/v1/connections/waiting/${held.attempt.id}`, w.alice.token)).body.data.post;
            w.memo.set('waitingFingerprint', post.fingerprint);
            return { real: held.attempt.id, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/connections/waiting/{id}'), params: (_w, id) => ({ id }),
        body: (w) => ({ decision: 'refuse', fingerprint: w.memo.get('waitingFingerprint') ?? 'x' }),
        args: (_w, props, id, tool) => (tool === 'aimeat_connection_waiting' ? pick(props, id, ['attempt_id']) : null),
        read: (_w, id) => `/v1/connections/waiting/${id}`,
    },
    {
        name: 'permission to post through an outside account',
        make: async (w) => {
            const connection = await connectionOf(w, `given-${w.S}`);
            const real: string = (await w.post(`/v1/connections/${connection}/delegations`, w.alice.token, { app_id: `app:given-${w.S}`, action: 'publish-video' })).delegation.id;
            return { real, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/connections/delegations/{did}'), params: (_w, id) => ({ did: id }),
        body: () => ({ enabled: false }),
        args: () => null, read: (_w, id) => `/v1/connections/delegations/${id}/quota`,
    },
    {
        name: 'outside account',
        make: async (w) => ({ real: await connectionOf(w, `closed-${w.S}`), made: randomUUID() }),
        under: (p) => (p.startsWith('/v1/connections/{id}') || p === '/v1/connections/publish'), params: (_w, id) => ({ id, resource: 'items' }),
        fill: (w, id) => ({
            'POST /v1/connections/publish': { body: { connection_id: id, storage_key: `video-${w.S}.mp4`, caption: `${w.word} again` } },
            'POST /v1/connections/{id}/delegations': { body: { app_id: `app:closed-${w.S}`, action: 'publish-video' } },
        }),
        args: (_w, props, id) => pick(props, id, ['connection_id']),
        read: () => '/v1/connections',
    },
    {
        name: 'agent with an outside account',
        make: async (w) => {
            // An agent whose own account of the test provider alice reads and takes away as its owner.
            const agent = await makeAgent(BASE, w.alice, ['connections:read', 'connections:write', 'connections:use'], `linked${w.S}`);
            const attached = await w.send('/v1/connections/attach', agent.token, { provider: 'fake-static', fields: { identifier: `agent-${w.S}`, password: 'good-secret' } });
            assert(attached.status < 300, `the agent's own account: ${attached.status} ${JSON.stringify(attached.body?.error)}`);
            const list: any[] = Object.values((await w.get('/v1/connections/agents', w.alice.token)).body.data).find((v) => Array.isArray(v)) as any[];
            return { real: list[0].id, made: randomUUID() };
        },
        under: (p) => p === '/v1/connections/agents/{id}', params: (_w, id) => ({ id }),
        args: () => null, read: () => '/v1/connections/agents',
    },
    {
        name: 'own server',
        make: async (w) => {
            const real = `personal-closed-${w.S}`;
            await w.post('/v1/personal/anchor', w.alice.token, { node_id: real, owner_name: w.alice.name, public_key: 'dGVzdC1rZXk=', agent_gaiis: [], visibility: 'private' });
            const sub = await w.post('/v1/personal/push/subscribe', w.alice.token, { personalNodeId: real, endpoint: `https://fcm.googleapis.com/fcm/send/${w.word}`, keys: { p256dh: 'x', auth: 'x' } });
            w.memo.set('ownServerPush', String(sub.id ?? sub.subscription_id ?? sub.subscription?.id));
            return { real, made: `personal-nosuch-${w.S}`, also: [w.memo.get('ownServerPush')!, 'push-nobody'] };
        },
        under: (p) => /^\/v1\/personal\/(anchor|mailbox|push)\/./.test(p),
        params: (w, id) => ({ nodeId: id, id: id.includes('-closed-') ? w.memo.get('ownServerPush') ?? 'x' : 'push-nobody' }),
        fill: (w, id) => ({
            'PATCH /v1/personal/anchor/{nodeId}': { body: { visibility: 'private' } },
            'PATCH /v1/personal/anchor/{nodeId}/notifications': { body: { cooldownMinutes: 30 } },
            'POST /v1/personal/push/subscribe': { body: { personalNodeId: id, endpoint: `https://fcm.googleapis.com/fcm/send/${w.word}-2`, keys: { p256dh: 'x', auth: 'x' } } },
        }),
        args: () => null, read: () => '/v1/personal/status',
    },
    {
        name: 'agreement of a network',
        make: async (w) => {
            const network = `net-${w.S}`;
            await w.post('/v1/federation/networks', w.operator.token, { id: network, name: `Network ${w.S}` });
            const org: string = (await w.get('/v1/federation/networks', w.operator.token)).body.data.hub.find((n: any) => n.id === network).organism_id;
            // Alice decides the network's agreements as an owner of its organism.
            await w.post(`/v1/organisms/${org}`, w.operator.token, { join_policy: 'open' }, 'PUT');
            await w.post(`/v1/organisms/${org}/join`, w.alice.token, {});
            await w.post(`/v1/organisms/${org}/owners`, w.operator.token, { ghii: w.alice.name });
            await w.post(`/v1/organisms/${org}`, w.operator.token, { join_policy: 'invite_only' }, 'PUT');
            // Another hub proposes one with a signed message; the record it leaves is written here, as this is one node.
            const real = `agr-${randomBytes(8).toString('hex')}`;
            await plantMemoryRecord('__federation_network__', `network.agreement.${real}`, {
                id: real, network, partner: { network: `far-${w.S}`, hub: 'far-hub-node', hub_url: 'http://127.0.0.1:9', hub_key: 'x' },
                state: 'asked', outgoing: false, our_map: {}, their_map: {}, proposed_at: new Date().toISOString(), valid_until: '2099-01-01T00:00:00.000Z',
            });
            w.memo.set('network', network);
            return { real, made: `agr-${randomBytes(8).toString('hex')}` };
        },
        under: (p) => p.startsWith('/v1/federation/agreements/{agreementId}'), params: (_w, id) => ({ agreementId: id }),
        fill: () => ({
            'POST /v1/federation/agreements/{agreementId}/approve': { body: { map: { member: 'member' } } },
            'PUT /v1/federation/agreements/{agreementId}/handover-choice': { body: { ask_handover: true } },
        }),
        args: (_w, props, id, tool) => (tool === 'aimeat_network_agreement' ? { ...pick(props, id, ['agreement']), network: id, map: { member: 'member' }, ask_handover: true } : null),
        read: (w) => `/v1/federation/networks/${w.memo.get('network')}/agreements`,
    },
    {
        name: 'agreements of a network',
        make: async (w) => ({ real: w.memo.get('network')!, made: `not-${w.S}` }),
        under: (p) => p === '/v1/federation/networks/{id}/agreements', params: (_w, id) => ({ id }),
        body: () => ({ partner_url: 'http://127.0.0.1:9', partner_network: 'far', map: { member: 'member' } }),
        args: () => null, read: (_w, id) => `/v1/federation/networks/${id}/agreements`,
    },
    {
        name: 'app only its owner opens',
        make: async (w) => {
            const file = `mine-${w.S}.html`;
            await w.post('/v1/apps', w.alice.token, { filename: file, content: Buffer.from(`<!DOCTYPE html><html><body>${w.word}</body></html>`).toString('base64'), name: `Mine ${w.word}`, description: w.word, category: 'utility' });
            await w.post(`/v1/apps/${file}`, w.alice.token, { open_to: 'owner' }, 'PATCH');
            return { real: `${w.alice.name}/${file}`, made: `${w.alice.name}/nosuch-${w.S}.html`, also: [file, `nosuch-${w.S}.html`] };
        },
        under: (p) => ['/v1/events/ticket', '/v1/events/visitor-ticket', '/v1/app-grants/authorize', '/v1/auth/app-grant-silent'].includes(p),
        params: () => ({}),
        query: (_w, id) => ({
            app: id, response_type: 'code', redirect_uri: 'http://localhost:9913/x', scope: 'memory:read', origin: 'http://localhost:9913',
            code_challenge: createHash('sha256').update('x').digest('base64url'), code_challenge_method: 'S256',
        }),
        body: (_w, id) => ({ app: id }),
        args: (_w, props, id, tool) => (tool === 'aimeat_access_request' ? { ...pick(props, id, ['ref']), kind: 'app', check: true } : null),
        read: (_w, id) => `/v1/apps/${id}/versions`,
        blind: [{ what: /POST \/v1\/events\/visitor-ticket$/, why: 'The ticket of a visitor without an account: it reads no session, so the owner is answered as any visitor is.' }],
        designed: [{
            what: /: GET \/v1\/(app-grants\/authorize|auth\/app-grant-silent)$/,
            why: 'The app sends its owner\'s browser here before the person is known, so the owner could not sign in to it otherwise. src/routes/app-grants.ts: '
                + '"An app only its owner opens is named by its file alone, with no icon and no description". A person who is signed in and is not its owner gets no code.',
        }],
    },
    {
        name: 'unlisted agent that signs in',
        make: async (w) => {
            await w.post(`/v1/agents/${encodeURIComponent(w.aliceAgent.gaii)}/tags`, w.alice.token, { tags: ['unlisted'] }, 'PATCH');
            await setAgentsHidden(w, true);
            const client = await w.send('/v1/mcp/register', undefined, { client_name: 'stranger e2e', redirect_uris: ['http://localhost:9913/x'] });
            w.memo.set('oauthClient', String(client.body?.client_id));
            return { real: w.aliceAgent.gaii, made: `n${w.aliceAgent.name.slice(1).split('').reverse().join('')}#${w.aliceAt}` };
        },
        under: (p) => ['/v1/auth/token', '/v1/federation/resolve/{gaii}', '/v1/mcp/authorize', '/v1/mcp/authorize-consent'].includes(p),
        params: (_w, id) => ({ gaii: id }),
        query: (w, id) => ({
            gaii: id, client_id: w.memo.get('oauthClient') ?? 'x', response_type: 'code', redirect_uri: 'http://localhost:9913/x',
            signature: Buffer.alloc(64, 1).toString('base64'), timestamp: new Date().toISOString(),
            code_challenge: createHash('sha256').update('x').digest('base64url'), code_challenge_method: 'S256',
        }),
        fill: (w, id) => ({
            'POST /v1/auth/token': { body: { gaii: id, timestamp: new Date().toISOString(), signature: Buffer.alloc(64, 1).toString('base64') } },
            // Bob is signed in and names an agent that is not his, whoever sends the request.
            'POST /v1/mcp/authorize-consent': { body: {
                client_id: w.memo.get('oauthClient') ?? 'x', redirect_uri: 'http://localhost:9913/x', gaii: id, owner_token: w.bob.token,
                code_challenge: createHash('sha256').update('x').digest('base64url'), code_challenge_method: 'S256',
            } },
        }),
        args: () => null, read: (_w, id) => `/v1/agents/${encodeURIComponent(id)}`,
        blind: [{
            what: /^POST \/v1\/mcp\/authorize-consent$/,
            why: 'The account is the one of the owner_token in the body, which is bob\'s for every caller here. e2e-stranger-network.ts sends alice\'s own token in a test of its own.',
        }],
    },
    {
        name: 'private package, read as another AIMEAT reads it',
        make: async (w) => {
            const p = await w.post('/v1/packages', w.alice.token, { name: `closed-far-${w.S}`, description: w.word, category: 'utility', visibility: 'private', status: 'published',
                components: [{ id: 'c', type: 'csm', label: 'C', content: '{"fields":[]}', dependencies: [] }] });
            const real: string = p.packageGroupId;
            w.memo.set('farPackage', real);
            return { real, made: /^[0-9a-f-]{36}$/.test(real) ? randomUUID() : real.replace('closed-far', 'nosuch-far'), also: [`closed-far-${w.S}`, `nosuch-far-${w.S}`] };
        },
        under: (p) => p.startsWith('/v1/federation/packages/{groupId}'), params: (_w, id) => ({ groupId: id }),
        args: () => null, read: (_w, id) => `/v1/packages/${id}`,
    },
    {
        // The name of an account is public: GET /v1/owners/:name is the "public owner profile" and answers 404 for a name nobody has.
        name: 'account name',
        make: async (w) => ({ real: w.alice.name, made: `nosuch${w.S}`, also: [w.aliceAt, `nosuch${w.S}@${w.nodeId}`] }),
        under: (p, method) => ['/v1/owners/{ownerName}@{node}/trust', '/v1/ghii/{ghii}', '/v1/ghii/{ghii}/credential', '/v1/vault/device-keys/of/{who}', '/v1/ecosystem-apps/hello'].includes(p)
            || (p === '/v1/app-dev-grants/{account}' && method === 'put'),
        params: (w, id) => ({ ownerName: id, node: w.nodeId, ghii: `${id}@${w.nodeId}`, who: id, account: id }),
        fill: (_w, id) => ({
            'PUT /v1/app-dev-grants/{account}': { body: { level: 'publisher' } },
            'POST /v1/ecosystem-apps/hello': { body: { owner: id, app: 'asks-by-name', public_key: Buffer.from('x').toString('base64'), scopes: ['memory:read'] } },
        }),
        args: () => null, read: (w) => `/v1/ghii/${w.aliceAt}`,
        designed: [
            { what: /: GET \/v1\/(owners\/\{ownerName\}@\{node\}\/trust|ghii\/\{ghii\})$/, why: 'The public profile and the public trust figures of an account (src/routes/ghii/profile.ts: "Public profile (Tier 0, no auth)").' },
            { what: /: GET \/v1\/ghii\/\{ghii\}\/credential$/, why: 'It says that the account is another person\'s, and GET /v1/ghii/:ghii says to anyone that it exists.' },
            { what: /: GET \/v1\/vault\/device-keys\/of\/\{who\}$/, why: 'src/services/secret-shares/device-keys.ts: "Anyone signed in may read a person\'s public keys: they are public by design."' },
            { what: /: PUT \/v1\/app-dev-grants\/\{account\}$/, why: 'The caller lets a person into their own apps by that person\'s account name, and a mistyped name is told apart, as GET /v1/owners/:name does for anyone.' },
            { what: /: POST \/v1\/ecosystem-apps\/hello$/, why: 'src/routes/ecosystem-apps.ts: "This tells nobody more than GET /v1/owners/:name, which answers 404 for such a name to anyone."' },
        ],
    },
    {
        // Last: the writes at the end erase the account, and every kind above belongs to it.
        name: 'account',
        make: async (w) => ({ real: w.alice.name, made: `nosuch${w.S}`, also: [w.aliceAt, `nosuch${w.S}@${w.nodeId}`] }),
        under: (p) => p.startsWith('/v1/owners/{name}'), params: (_w, id) => ({ name: id }),
        args: () => null, read: (_w, id) => `/v1/owners/${id}/erasure`,
        designed: [{ what: /: GET \/v1\/owners\/\{name\}$/, why: 'The public profile of an account: the name a person took is theirs to be found by, and a registration says of it that it is taken.' }],
    },
];
