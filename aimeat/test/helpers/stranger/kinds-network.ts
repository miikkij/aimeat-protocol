/**
 * @file test/helpers/stranger/kinds-network.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "network": servers, connections, secrets, sign-in, ecosystem apps, computers and the other things that link an account to something outside it.
 *   Asked by test/e2e-stranger-network.ts. What a route or a tool of the area answers for is in
 *   security/stranger-questions/network.json when no kind asks it.
 *
 *   This file holds what an account keeps for itself: outside apps, app grants, sign-ins, computers and
 *   secrets. kinds-network-2.ts holds the links to other servers and services, and the account itself.
 * @structure reversed · ecoApp · networkKinds
 * @usage await askKinds(w, networkKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { assert, BASE, json } from '../harness.js';
import { appConsent, installExtension } from '../purpose-kit.js';
import { SoftAuthenticator } from '../soft-authenticator.js';
import { linkKinds } from './kinds-network-2.js';
import { pick, type Kind } from './kind.js';
import type { World } from './world.js';

/** An id of the same form that nobody has. */
export const reversed = (id: string): string => id.split('').reverse().join('');

/** An id of a handed-over secret that nobody has: the node refuses another form before it looks. */
const madeShareId = (): string => `shr_${Array.from(randomBytes(20), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('')}`;

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** An outside app that asks alice for access, and what the node answered it. */
async function ecoHello(w: World, app: string): Promise<{ user_code: string; device_code: string }> {
    const r = await w.send('/v1/ecosystem-apps/hello', undefined, {
        owner: w.alice.name, app, display_name: `Closed app ${w.word}`, public_key: Buffer.from(app).toString('base64'), scopes: ['memory:read', 'memory:write'],
        manifest: { app, scopes: ['memory:read', 'memory:write'], capabilities: [{ id: 'act' }], automation: { schedulable: [{ id: 'stats', produces: 'stats@1', produces_key: 'stats.day', cadences: ['daily'] }] } },
    });
    assert(r.status < 300, `hello: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data;
}

/** The extension of bob's that asks for alice's secret, so that a question waits on it. Nothing listens at its host. */
const ASK_HOST = '127.0.0.1:9';
const askingExtension = (name: string, secret: string) => `extension: "1.0"
metadata:
  name: "${name}"
  version: "1.0.0"
  description: "Sends a secret to a shop service."
  author: "test"
required_apis:
  - memory
uses_secrets:
  - name: "${secret}"
    hosts: ["${ASK_HOST}"]
    why: "to read the orders"
actions:
  - id: probe
    description: "Call the service."
    method: POST
    path: "/v1/ext/${name}/probe"
    auth: required
    script: "actions/probe.js"
limits:
  memory_mb: 16
  timeout_ms: 5000
  max_api_calls: 5
`;

const ownKinds: Kind[] = [
    {
        name: 'request of an outside app',
        make: async (w) => {
            const real = (await ecoHello(w, `closed-ask-${w.S}`)).user_code;
            return { real, made: reversed(real) };
        },
        under: (p) => p === '/v1/ecosystem-apps/{userCode}/approve',
        params: (_w, id) => ({ userCode: id }), body: () => ({ action: 'deny' }),
        args: () => null,
        read: () => '/v1/ecosystem-apps/pending',
    },
    {
        name: 'outside app', inPublic: true,
        make: async (w) => {
            const app = `closed-eco-${w.S}`;
            const hello = await ecoHello(w, app);
            await w.post(`/v1/ecosystem-apps/${hello.user_code}/approve`, w.alice.token, { action: 'approve', scopes: ['memory:read', 'memory:write'] });
            await w.send('/v1/ecosystem-apps/token', undefined, { device_code: hello.device_code, grant_type: DEVICE_GRANT });
            await w.post(`/v1/ecosystem-apps/${app}/automation/recipe`, w.alice.token, { agents: [w.aliceAgent.name], trigger: { keyGlob: `${w.word}.*` } }, 'PUT');
            await w.post('/v1/ecosystem/subscriptions', w.alice.token, { app, event: 'memory.write', match: { key: `${w.word}.*` } });
            for (const id of ['one', 'two']) {
                await w.post('/v1/memory', w.alice.token, {
                    key: `eco.${app}.advisory.pending.${id}`, visibility: 'owner',
                    value: { type: 'advisory-delivery', id, app, recipeId: null, advisory: { id, title: w.word }, status: 'pending', createdAt: new Date().toISOString() },
                });
            }
            // Bob's own capability asks alice's outside app to act, so a question waits for alice.
            const cap: string = (await w.post('/v1/capabilities', w.bob.token, {
                name: 'Desk act', summary: 'acts on a desk', callable: true, visibility: 'private',
                source: { type: 'ecosystem', ref: `eco:${app}:act`, version: '1.0.0' }, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
            })).id;
            const tools = `ecotools${w.S}.html`;
            await w.post('/v1/memory', w.bob.token, { key: `apps.${tools}.tools`, visibility: 'public', value: { version: 1, tools: [{ name: 't', description: 'Acts', action_id: cap }] } });
            w.memo.set('ecoCapability', cap);
            w.memo.set('ecoTool', `/v1/apps/${w.bob.name}/${tools}/webmcp/tools/t`);
            const asked = await w.send(w.memo.get('ecoTool')!, w.alice.token, { input: {} });
            assert(asked.body?.error?.code === 'ECOSYSTEM_CAPABILITY_NEEDS_APPROVAL', `the capability asks: ${asked.status} ${JSON.stringify(asked.body?.error)}`);
            return { real: app, made: `nosuch-eco-${w.S}`, also: [cap] };
        },
        under: (p) => p.startsWith('/v1/ecosystem-apps/{app}') || p === '/v1/ecosystem/subscriptions',
        params: (_w, id) => ({ app: id, id: 'one' }),
        query: (w, id) => ({ app: id, capability: w.memo.get('ecoCapability') ?? 'x' }),
        body: (w, id) => ({ app: id, capability: w.memo.get('ecoCapability') ?? 'x', event: 'memory.write' }),
        fill: (w) => ({
            'PUT /v1/ecosystem-apps/{app}/automation/recipe': { body: { agents: [w.aliceAgent.name], enabled: true } },
            'POST /v1/ecosystem-apps/{app}/advisories/{id}/reject': { params: { id: 'two' } },
        }),
        args: (_w, props, id, tool) => (tool.includes('ecosystem') ? pick(props, id, ['app']) : null),
        read: () => '/v1/ecosystem-apps',
        blind: [
            {
                what: /POST \S+\/capability-approvals\/decline$/,
                why: 'It comes after the approval in the order of the contract, so no question waits, and a decline of a question that is gone says so for every app.',
            },
        ],
    },
    {
        name: 'app grant', inPublic: true,
        make: async (w) => {
            const file = `granted-${w.S}.html`;
            await w.post('/v1/apps', w.alice.token, {
                filename: file, content: Buffer.from('<!DOCTYPE html><html><body>app</body></html>').toString('base64'), name: `Granted ${w.S}`, description: 'x', category: 'utility',
            });
            const r = await appConsent(`${w.alice.name}/${file}`, w.alice.token, 'memory:read memory:write', BASE);
            assert(r.token, `the grant: ${r.status} ${JSON.stringify(r.error)}`);
            const grants: any[] = (await w.get('/v1/app-grants', w.alice.token)).body.data.grants;
            const mine = grants.find((g) => JSON.stringify(g).includes(file));
            const real: string = mine.grant_id ?? mine.id;
            return { real, made: /^[0-9a-f-]{36}$/.test(real) ? randomUUID() : reversed(real) };
        },
        under: (p) => p.startsWith('/v1/app-grants/{grantId}'), params: (_w, id) => ({ grantId: id }),
        fill: () => ({
            'PATCH /v1/app-grants/{grantId}': { body: { scopes: ['memory:read'] } },
            'PATCH /v1/app-grants/{grantId}/spend-cap': { body: { cap_morsels: 5 } },
        }),
        args: (_w, props, id) => pick(props, id, ['grant_id', 'app_grant_id']),
        read: () => '/v1/app-grants',
    },
    {
        name: 'access token',
        make: async (w) => {
            await w.post('/v1/access/tokens', w.alice.token, { label: `Closed token ${w.word}`, grant_owner: true, expires_in: 3600 });
            const real: string = (await w.get('/v1/access/tokens', w.alice.token)).body.data.tokens[0].id;
            return { real, made: /^[0-9a-f-]{36}$/.test(real) ? randomUUID() : reversed(real) };
        },
        under: (p) => p === '/v1/access/tokens/{id}', params: (_w, id) => ({ id }),
        args: () => null, read: () => '/v1/access/tokens',
    },
    {
        name: 'sign-in on a device',
        make: async (w) => {
            const list = async (): Promise<any[]> => (await w.get('/v1/auth/sessions', w.alice.token)).body.data.sessions;
            // The one the suite itself uses stays, so another is made to be ended.
            await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: w.alice.name, password: w.alice.password }) });
            const real: string = (await list()).find((s) => !s.current).session_id;
            return { real, made: /^[0-9a-f-]{36}$/.test(real) ? randomUUID() : reversed(real) };
        },
        under: (p) => p === '/v1/auth/sessions/{id}', params: (_w, id) => ({ id }),
        args: () => null, read: () => '/v1/auth/sessions',
    },
    {
        name: 'passkey',
        make: async (w) => {
            const asked = await w.post('/v1/ghii/passkeys/register/options', w.alice.token, {});
            const origin = process.env.AIMEAT_BASE_URL ?? BASE;
            const response = new SoftAuthenticator(origin, new URL(origin).hostname).register(asked.options);
            const real: string = (await w.post('/v1/ghii/passkeys/register/verify', w.alice.token, { ceremony_id: asked.ceremony_id, response, label: `Phone ${w.word}` })).passkey.id;
            return { real, made: /^[0-9a-f-]{36}$/.test(real) ? randomUUID() : reversed(real) };
        },
        under: (p) => p === '/v1/ghii/passkeys/{id}', params: (_w, id) => ({ id }), body: (w) => ({ label: `Phone ${w.word} again` }),
        args: () => null, read: () => '/v1/ghii/passkeys',
    },
    {
        name: 'computer that keeps a copy',
        make: async (w) => {
            const verifier = randomBytes(32).toString('base64url');
            const asked = await w.post('/v1/backup-computers', w.alice.token, { name: `Computer ${w.word}`, challenge: createHash('sha256').update(verifier).digest('base64url') });
            const real: string = asked.computer.id;
            const key = await w.send(`/v1/backup-computers/${w.alice.name}/${real}/key`, undefined, { code: asked.code, code_verifier: verifier });
            assert(key.status < 300, `the computer's key: ${key.status} ${JSON.stringify(key.body?.error)}`);
            w.memo.set('backupComputer', real);
            return { real, made: /^[0-9a-f-]{36}$/.test(real) ? randomUUID() : reversed(real) };
        },
        under: (p) => p === '/v1/backup-computers/{id}', params: (_w, id) => ({ id }),
        args: () => null, read: () => '/v1/backup-computers',
    },
    {
        name: 'secret', inPublic: true,
        make: async (w) => {
            const real = `CLOSED_${w.S}`;
            const ext = `asks-${w.S}`;
            w.memo.set('askingExtension', ext);
            await w.post(`/v1/secrets/${real}`, w.alice.token, { value: w.word }, 'PUT');
            await installExtension(w.bob.token, ext, askingExtension(ext, real), {
                'actions/probe.js': `export default async function (ctx) {
  try { await ctx.fetch('http://${ASK_HOST}/orders', { method: 'GET', headers: { 'X-Api-Key': '{{secret:${real}}}' } }); return { failed: null }; }
  catch (err) { return { failed: String(err && err.message ? err.message : err) }; }
}`,
            });
            await w.post(`/v1/ext/${ext}/probe`, w.alice.token, {});
            const row = (await w.get('/v1/secrets', w.alice.token)).body.data.secrets.find((s: any) => s.name === real);
            assert(row?.approvals?.length === 1, `a question waits on the secret: ${JSON.stringify(row)}`);
            return { real, made: `NOSUCH_${w.S}` };
        },
        // Not PUT, and not aimeat_secret_set: they store the caller's own secret of that name, and both names would be there after it.
        under: (p, method) => p.startsWith('/v1/secrets/{name}') && method !== 'put', params: (_w, id) => ({ name: id }),
        query: (w) => ({ extension: w.memo.get('askingExtension') ?? 'x', host: ASK_HOST, installer: w.bob.name }),
        body: (w) => ({ extension: w.memo.get('askingExtension') ?? 'x', host: ASK_HOST }),
        fill: () => ({ 'PATCH /v1/secrets/{name}': { body: { host: 'one.example' } } }),
        args: (w, props, id, tool) => {
            if (!/^aimeat_secret_(delete|host_set|approval_withdraw)$/.test(tool)) return null;
            const a = pick(props, id, ['name']);
            return a && { ...a, ...pick(props, w.memo.get('askingExtension') ?? 'x', ['extension']), ...pick(props, w.bob.name, ['installer']), ...pick(props, ASK_HOST, ['host']) };
        },
        read: () => '/v1/secrets',
        blind: [
            { what: /\/approvals\/decline$/, why: 'It comes after the approval in the order of the contract, so no question waits, and a decline of a question that is gone says so for every name.' },
        ],
    },
    {
        name: 'secret handed over',
        make: async (w) => {
            const real: string = (await w.post('/v1/secret-shares', w.alice.token, {
                kind: 'request', name: `Handed ${w.word}`, note: w.word, depositors: [w.alice.name, w.dave.name], recipients: { people: [w.alice.name], agents: true }, protection: 'open', retention: 'keep',
            })).share.id;
            return { real, made: madeShareId() };
        },
        under: (p) => p.startsWith('/v1/secret-shares/{id}'), params: (_w, id) => ({ id }),
        fill: () => ({
            'POST /v1/secret-shares/{id}/deposit': { body: { content: 'x' } }, 'POST /v1/secret-shares/{id}/deposit-with-token': { body: { content: 'x' } },
            'POST /v1/secret-shares/{id}/pickup': { body: { to: 'reveal' } }, 'POST /v1/secret-shares/{id}/pickup-with-code': { body: { to: 'reveal', code: 'ABCD-EFGH' } },
        }),
        args: (_w, props, id, tool) => (tool.startsWith('aimeat_secret_share') ? pick(props, id, ['id']) : null),
        read: (_w, id) => `/v1/secret-shares/${id}`,
        blind: [
            { what: /\/deposit(-card|-with-token)$/, why: 'The one who brings the content shows a token in a header, and without it the node says the same of every id.' },
            { what: /\/pickup-with-code$/, why: 'This one was made without a code; the kind "secret handed over with a code" asks it.' },
        ],
        designed: [
            { what: /GET \/v1\/secret-shares\/\{id\}\/card$/, why: 'services/secret-shares/view.ts: the card the pickup and deposit pages show before anyone signs in, for the one who was given the address.' },
        ],
    },
    {
        name: 'secret handed over with a code',
        make: async (w) => {
            const real: string = (await w.post('/v1/secret-shares', w.alice.token, { name: `Coded ${w.word}`, content: w.word, recipients: { people: [w.alice.name], code: true }, protection: 'open', retention: 'keep' })).share.id;
            return { real, made: madeShareId() };
        },
        under: (p) => /^\/v1\/secret-shares\/\{id\}(\/revoke|\/pickup-with-code)?$/.test(p), params: (_w, id) => ({ id }),
        body: () => ({ to: 'reveal', code: 'ABCD-EFGH' }),
        // The card, because alice's own view counts the wrong codes somebody tried.
        args: () => null, read: (_w, id) => `/v1/secret-shares/${id}/card`,
        designed: [
            { what: /POST \/v1\/secret-shares\/\{id\}\/pickup-with-code$/, why: 'services/secret-shares/pickup.ts: a caller with a role first, a code second. The address and the code are what the maker hands over, and the page at the address asks for the code.' },
        ],
    },
    {
        name: 'key of a browser',
        make: async (w) => {
            const { publicKey } = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
            const jwk = await crypto.subtle.exportKey('jwk', publicKey);
            await w.post('/v1/vault/device-keys', w.alice.token, { public_key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, label: `Laptop ${w.word}` });
            const real: string = (await w.get('/v1/vault/device-keys', w.alice.token)).body.data[0].key_id;
            return { real, made: reversed(real) };
        },
        under: (p) => p === '/v1/vault/device-keys/{keyId}', params: (_w, id) => ({ keyId: id }),
        args: () => null, read: () => '/v1/vault/device-keys',
    },
];

export const networkKinds: Kind[] = [...ownKinds, ...linkKinds];
