/**
 * @file test/e2e-oauth-resource-metadata.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The protected-resource metadata (RFC 9728) of the origin and of every MCP address, read
 *   the way an MCP client reads it: the 401 challenge, the document it names, and that document's
 *   `resource`.
 *
 *   Designed use: a client connects to `/v1/mcp`, `/mcp` or a `/v2/mcp/<role>` surface without a
 *   token, follows the 401's `resource_metadata` and finds a document whose `resource` is the
 *   address it connected to, so it goes on to the node's OAuth flow.
 *   Failure mode: a document whose `resource` is another address, which §3.3 has the client reject;
 *   an unknown surface has no document (404).
 *   Seen red on the old code: test 3, step "/mcp: the challenge names this address's own document"
 *   (the 401 on /mcp and on every /v2/mcp/<role> named the /v1/mcp document, and the v2 documents
 *   answered 404; Copilot Studio refused to add a v2 surface).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-oauth-resource-metadata
 * @version-history
 *   v1.1.0 — 2026-12-18 — Test 4: the token, registration and consent answers carry Cache-Control:
 *     no-store and Pragma: no-cache on every grant (seen red on the old code at "token,
 *     authorization_code": no Cache-Control).
 *   v1.0.0 — 2026-12-18 — Tests 35b and 35c moved from e2e-mcp.ts unchanged, and test 3 (every MCP
 *     address) added.
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';

console.log('\n=== Protected-resource metadata of the origin and of every MCP address ===\n');

const origin = BASE.replace(/\/+$/, '');

await test('1. The two protected-resource documents each name what their own address means', async () => {
    // RFC 9728 §3.1 gives a resource WITH A PATH its metadata at `/.well-known/…-resource<path>`,
    // so the bare URL describes the ORIGIN. The apex answered `<origin>/v1/mcp` there, which §3.3
    // entitles a conformant client to reject — and isitagentready did, against production, while
    // the MCP 401 challenge was pointing every client at exactly that document. The app-origin and
    // portfolio branches had been fixed for this in July; the branch the fix started from had not.
    const bare = await json('/.well-known/oauth-protected-resource');
    assert(bare.status === 200, `bare metadata: ${bare.status}`);
    assert(bare.body.resource === origin,
        `the bare well-known URL describes the origin, got ${bare.body.resource}`);

    const scoped = await json('/.well-known/oauth-protected-resource/v1/mcp');
    assert(scoped.status === 200, `scoped metadata: ${scoped.status}`);
    assert(scoped.body.resource === `${origin}/v1/mcp`,
        `the path-suffixed URL describes the MCP endpoint, got ${scoped.body.resource}`);
    assert(Array.isArray(scoped.body.authorization_servers) && scoped.body.authorization_servers.length > 0,
        'and it still says where to get a token');
});

await test('2. The 401 challenge points at the document that matches the resource', async () => {
    // The half that makes the other half safe. A challenge naming the origin's document sends a
    // client protecting /v1/mcp to a `resource` it must reject; these two ship together or the
    // change is worse than what it replaced.
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    const challenge = res.headers.get('www-authenticate') ?? '';
    assert(challenge.includes('/.well-known/oauth-protected-resource/v1/mcp'),
        `the challenge must name the MCP resource's own metadata, got ${challenge}`);
    // Fetch what the challenge actually names and check the client would accept it.
    const named = challenge.match(/resource_metadata="([^"]+)"/)?.[1];
    assert(!!named, `the challenge carries a resource_metadata URL, got ${challenge}`);
    const doc = await (await fetch(named!)).json() as any;
    assert(doc.resource === `${origin}/v1/mcp`,
        `and that document names the resource the client is talking to, got ${doc.resource}`);
});

await test('3. Every MCP address names its own document, and that document names the address', async () => {
    // The /mcp alias and each /v2/mcp/<role> surface are resource identifiers of their own. A 401 on
    // /v2/mcp/primitives named the /v1/mcp document and /.well-known/…/v2/mcp/primitives was 404, so a
    // client following RFC 9728 §3.3 found no document it could accept and refused the server
    // (Copilot Studio: "Can't create MCP server"). Each address is followed the way a client does:
    // the challenge, then the document it names, then that document's `resource`.
    const roles = ['appdev', 'agent', 'service', 'admin', 'commerce', 'primitives', 'chat', 'full'];
    for (const path of ['/v1/mcp', '/mcp', ...roles.map(r => `/v2/mcp/${r}`)]) {
        const res = await fetch(`${BASE}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        });
        assert(res.status === 401, `${path}: initialize without a credential is 401, got ${res.status}`);
        const challenge = res.headers.get('www-authenticate') ?? '';
        const named = challenge.match(/resource_metadata="([^"]+)"/)?.[1];
        assert(named === `${origin}/.well-known/oauth-protected-resource${path}`,
            `${path}: the challenge names this address's own document, got ${challenge}`);
        const meta = await json(named!);
        assert(meta.status === 200, `${path}: the named document answers 200, got ${meta.status}`);
        assert(meta.body.resource === `${origin}${path}`, `${path}: the document's resource is the address, got ${meta.body.resource}`);
        assert(Array.isArray(meta.body.authorization_servers) && meta.body.authorization_servers[0] === origin,
            `${path}: and it names this node as the authorization server, got ${JSON.stringify(meta.body.authorization_servers)}`);
    }
    const unknown = await json('/.well-known/oauth-protected-resource/v2/mcp/nosuchrole');
    assert(unknown.status === 404, `an unknown surface has no document, got ${unknown.status}`);
});

await test('4. Every answer that can carry a credential tells a cache not to keep it', async () => {
    // RFC 6749 5.1: a token response carries Cache-Control: no-store and Pragma: no-cache. Only the
    // jwt-bearer grant did; the authorization code and refresh token grants answered with no cache
    // header, so a node got it only when a proxy in front of it added it. A client registration can
    // carry a client secret, and the consent answer an authorization code, so they say the same.
    const form = (body: string) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    const answers: Array<[string, Response]> = [
        ['token, authorization_code', await fetch(`${BASE}/v1/mcp/token`, form('grant_type=authorization_code&code=nosuchcode&client_id=nosuchclient'))],
        ['token, refresh_token', await fetch(`${BASE}/v1/mcp/token`, form('grant_type=refresh_token&refresh_token=nosuchtoken&client_id=nosuchclient'))],
        ['token, no grant', await fetch(`${BASE}/v1/mcp/token`, form(''))],
        ['register', await fetch(`${BASE}/v1/mcp/register`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_name: 'cache-header check', redirect_uris: ['https://client.example/cb'] }),
        })],
        ['authorize-consent', await fetch(`${BASE}/v1/mcp/authorize-consent`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
        })],
    ];
    for (const [what, res] of answers) {
        await res.arrayBuffer();
        assert(/\bno-store\b/.test(res.headers.get('cache-control') ?? ''), `${what} (${res.status}): Cache-Control no-store, got ${res.headers.get('cache-control')}`);
        assert(res.headers.get('pragma') === 'no-cache', `${what} (${res.status}): Pragma no-cache, got ${res.headers.get('pragma')}`);
    }
});

finish();
