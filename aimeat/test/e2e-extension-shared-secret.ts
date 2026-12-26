/**
 * @file e2e-extension-shared-secret.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The installer's own vault secret that an extension uses for everyone who calls it,
 *   against a real node and a real receiver (wish-laajennus-k-ytt-asentajan-holvin-avainta-kaikkien-kutsujien-).
 *
 *   THE DESIGNED USE: one company key, stored once by the person who installed the extension, with
 *   the host it is for. A colleague on another account calls the extension; `{{secret:NAME}}` takes
 *   the installer's value and the receiver gets it. Nobody else sees it.
 *
 *   THE LIMITS: only the installing account decides, in person or through a principal holding
 *   secrets:manage (an agent with ext:write alone, and an operator managing someone else's
 *   extension, are refused); a secret not stored, or stored with no host, is refused; the value goes
 *   only to its bound host; the caller's own secret of the same name wins; storing the value again
 *   clears the host and stops the shared use; an update keeps the list; an empty list stops it.
 *
 *   FIRST FAIL, measured 2026-12-10 on SQLite: with `installerShared` left out of the ctx.fetch call
 *   (services/extension/internal/ctx.ts), 6, 7, 9 and 10 fail, because the colleague's call is refused as
 *   unknown and the receiver gets nothing; 11 fails after them, because 10 never set the host again.
 *
 *   THE RECEIVER runs on 127.0.0.1, which the runner admits with AIMEAT_ALLOW_PRIVATE_EGRESS=true,
 *   on E2E_SHARED_SECRET_PORT (28676 by default).
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-14 — 11: the list starts empty and the colleague is refused; the agent's set over
 *     aimeat_extension_config_set then admits the colleague's call with the installer's key, and the
 *     plain agent's refused set leaves the list as it was (Rule 2b, stub scan round 2 B22).
 *   v1.0.0 — 2026-12-10 — Initial, on the shared harness (test/helpers/harness.ts).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=extension-shared-secret

import { createServer, type Server } from 'node:http';
import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const RECEIVER_PORT = parseInt(process.env.E2E_SHARED_SECRET_PORT ?? '28676', 10);
const RECEIVER_HOST = '127.0.0.1';
const RECEIVER = `http://${RECEIVER_HOST}:${RECEIVER_PORT}`;
const RECEIVER_BOUND = `${RECEIVER_HOST}:${RECEIVER_PORT}`;
const STAMP = Date.now().toString(36);

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function setupOwner(label: string) {
    const name = `ssv${label}${Date.now()}`;
    const reg = await json('/v1/ghii', {
        method: 'POST', body: JSON.stringify({ username: name, display_name: 'Shared', password: 'SharedTest12345' }),
    });
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(BASE, name, 'SharedTest12345');
    assert(tok.body?.ok === true, `token: ${JSON.stringify(tok.body?.error)}`);
    return { name, ghii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}

// ── The receiver: a real HTTP server, recording exactly what arrived ──
const deliveries: Array<{ url: string; headers: Record<string, string | string[] | undefined> }> = [];
let receiver: Server | null = null;
function startReceiver(): Promise<void> {
    return new Promise((resolve, reject) => {
        receiver = createServer((req, res) => {
            req.on('data', () => undefined);
            req.on('end', () => {
                deliveries.push({ url: req.url ?? '/', headers: req.headers });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end('{"received":true}');
            });
        });
        receiver.on('error', reject);
        receiver.listen(RECEIVER_PORT, RECEIVER_HOST, () => resolve());
    });
}
const stopReceiver = (): Promise<void> => new Promise(resolve => { if (!receiver) return resolve(); receiver.close(() => resolve()); });
const arrived = (path: string) => deliveries.filter(d => d.url === path);

const PROBE_JS = `export default async function (ctx, input) {
    var failed = null, status = 0;
    try { var res = await ctx.fetch(input.url, { method: 'GET', headers: input.headers }); status = res.status; }
    catch (err) { failed = err && err.message ? err.message : String(err); }
    return { status: status, failed: failed };
}`;
const manifestFor = (name: string, version: string) => `extension: "1.0"
metadata:
  name: "${name}"
  version: "${version}"
  description: "Calls an address with a header that names a secret."
  author: "test"
required_apis:
  - memory
actions:
  - id: probe
    description: "Call the given URL with the given headers."
    method: POST
    path: "/v1/ext/${name}/probe"
    auth: required
    script: "actions/probe.js"
limits:
  memory_mb: 16
  timeout_ms: 5000
  max_api_calls: 5
`;

async function probe(ext: string, token: string, path: string, secret: string): Promise<{ status: number; failed: string | null }> {
    const r = await json(`/v1/ext/${ext}/probe`, {
        method: 'POST', headers: auth(token),
        body: JSON.stringify({ url: path.startsWith('http') ? path : `${RECEIVER}${path}`, headers: { 'X-Api-Key': `{{secret:${secret}}}` } }),
    });
    assert(r.status === 200, `invoke ${ext} ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return r.body.data?.result ?? r.body.data;
}
async function storeSecret(token: string, name: string, value: string, host?: string) {
    const r = await json(`/v1/secrets/${name}`, { method: 'PUT', headers: auth(token), body: JSON.stringify(host ? { value, host } : { value }) });
    assert(r.status === 200, `store ${name} ${r.status}: ${JSON.stringify(r.body?.error)}`);
}
const share = (ext: string, token: string, names: string[]) =>
    json(`/v1/extensions/${ext}/config`, { method: 'PATCH', headers: auth(token), body: JSON.stringify({ shared_vault_secrets: names }) });

console.log('\n=== An extension uses its installer\'s secret for everyone who calls it ===\n');
await startReceiver();

const operator = await setupOwner('op');     // first owner on a cleared database: the operator
const installer = await setupOwner('in');
const colleague = await setupOwner('co');
const EXT = `ssv-ext-${STAMP}`;
const KEY = 'SSV_COMPANY_KEY';
const VALUE = 'zz-company-key-zz';

await test('1. the installer installs an extension and stores the company key for the receiver', async () => {
    const install = await json('/v1/extensions', {
        method: 'POST', headers: auth(installer.token),
        body: JSON.stringify({ manifest: manifestFor(EXT, '1.0.0'), scripts: { 'actions/probe.js': PROBE_JS } }),
    });
    assert(install.status === 201, `install ${install.status}: ${JSON.stringify(install.body?.error)}`);
    const activate = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(installer.token) });
    assert(activate.status === 200, `activate ${activate.status}`);
    await storeSecret(installer.token, KEY, VALUE, RECEIVER_BOUND);
    // Before it is shared, the colleague's call reads the colleague's own vault, which has no such key.
    deliveries.length = 0;
    const out = await probe(EXT, colleague.token, '/before', KEY);
    assert(typeof out.failed === 'string' && out.failed.startsWith('SECRET_UNKNOWN:'), `before sharing: ${JSON.stringify(out)}`);
    assert(deliveries.length === 0, 'something reached the receiver before sharing');
});

await test('2. an agent of the installer holding ext:write but not secrets:manage is refused', async () => {
    const agent = await makeAgent(BASE, installer, ['ext:write', 'ext:invoke']);
    expectRefusal(await share(EXT, agent.token, [KEY]), 403, 'SECRETS_MANAGE_REQUIRED');
});

await test("3. the operator, who may manage the installer's extension, may not share the installer's secrets", async () => {
    expectRefusal(await share(EXT, operator.token, [KEY]), 403, 'NOT_THE_INSTALLER');
    expectRefusal(await share(EXT, colleague.token, [KEY]), 404, 'NOT_FOUND');
});

await test('4. a secret not stored, or stored with no host, is refused and nothing changes', async () => {
    await storeSecret(installer.token, 'SSV_NO_HOST', 'zz-no-host-zz');
    const r = await share(EXT, installer.token, [KEY, 'SSV_NEVER_SET', 'SSV_NO_HOST']);
    expectRefusal(r, 400, 'SECRET_NOT_READY');
    assert(String(r.body?.error?.message).includes('SSV_NEVER_SET') && String(r.body?.error?.message).includes('SSV_NO_HOST'), 'the refusal does not name both');
    const d = await json(`/v1/extensions/${EXT}`, { headers: auth(installer.token) });
    assert(JSON.stringify(d.body?.data?.shared_vault_secrets ?? d.body?.data?.extension?.shared_vault_secrets) === '[]', `changed: ${JSON.stringify(d.body?.data)}`);
});

await test('5. the installer in person shares the key; the public detail names it, never its value', async () => {
    const r = await share(EXT, installer.token, [KEY]);
    assert(r.status === 200 && sameJson(r.body?.data?.shared_vault_secrets, [KEY]), `share: ${r.status} ${JSON.stringify(r.body)}`);
    const d = await json(`/v1/extensions/${EXT}`, { headers: auth(colleague.token) });
    const detail = d.body?.data?.extension ?? d.body?.data;
    assert(sameJson(detail?.shared_vault_secrets, [KEY]), `detail: ${JSON.stringify(detail?.shared_vault_secrets)}`);
    assert(!JSON.stringify(d.body).includes(VALUE), 'the detail carries the value');
});

await test("6. THE USE: the colleague's call sends the installer's key to the receiver", async () => {
    deliveries.length = 0;
    const out = await probe(EXT, colleague.token, '/colleague', KEY);
    assert(out.failed === null, `refused: ${out.failed}`);
    assert(arrived('/colleague')[0]?.headers['x-api-key'] === VALUE, `the receiver got: ${JSON.stringify(arrived('/colleague'))}`);
});

await test('7. …and never to another host the script names; nothing is sent there', async () => {
    deliveries.length = 0;
    const out = await probe(EXT, colleague.token, `http://localhost:${RECEIVER_PORT}/elsewhere`, KEY);
    assert(typeof out.failed === 'string' && out.failed.startsWith('SECRET_HOST:') && out.failed.includes(installer.name) && out.failed.includes(RECEIVER_BOUND),
        `not refused, or the refusal does not name the installer and the host: ${JSON.stringify(out)}`);
    assert(!out.failed.includes(VALUE), 'the refusal carries the value');
    assert(deliveries.length === 0, `${deliveries.length} request(s) reached the other host`);
});

await test("8. a caller's own secret of the same name wins over the installer's", async () => {
    await storeSecret(colleague.token, KEY, 'zz-colleague-own-zz', RECEIVER_BOUND);
    deliveries.length = 0;
    const out = await probe(EXT, colleague.token, '/own', KEY);
    assert(out.failed === null, `refused: ${out.failed}`);
    assert(arrived('/own')[0]?.headers['x-api-key'] === 'zz-colleague-own-zz', `the receiver got: ${JSON.stringify(arrived('/own'))}`);
    const del = await json(`/v1/secrets/${KEY}`, { method: 'DELETE', headers: auth(colleague.token) });
    assert(del.status === 200, `delete ${del.status}`);
});

await test('9. an update of the extension keeps the list, and the use keeps working', async () => {
    const put = await json(`/v1/extensions/${EXT}`, {
        method: 'PUT', headers: auth(installer.token),
        body: JSON.stringify({ manifest: manifestFor(EXT, '1.0.1'), scripts: { 'actions/probe.js': PROBE_JS } }),
    });
    assert(put.status === 200, `update ${put.status}: ${JSON.stringify(put.body?.error)}`);
    const d = await json(`/v1/extensions/${EXT}`, { headers: auth(installer.token) });
    const detail = d.body?.data?.extension ?? d.body?.data;
    assert(sameJson(detail?.shared_vault_secrets, [KEY]), `after update: ${JSON.stringify(detail?.shared_vault_secrets)}`);
    deliveries.length = 0;
    const out = await probe(EXT, colleague.token, '/after-update', KEY);
    assert(out.failed === null && arrived('/after-update')[0]?.headers['x-api-key'] === VALUE, `after update: ${JSON.stringify(out)}`);
});

await test('10. storing the value again clears its host, and the shared use stops; nothing is sent', async () => {
    await storeSecret(installer.token, KEY, 'zz-rotated-zz');
    deliveries.length = 0;
    const out = await probe(EXT, colleague.token, '/rotated', KEY);
    assert(typeof out.failed === 'string' && out.failed.startsWith('SECRET_HOST:'), `not refused: ${JSON.stringify(out)}`);
    assert(deliveries.length === 0, 'the rotated key was sent with no host');
    // The installer sets the host again, and it works with the new value.
    await storeSecret(installer.token, KEY, 'zz-rotated-zz', RECEIVER_BOUND);
    const again = await probe(EXT, colleague.token, '/rotated-again', KEY);
    assert(again.failed === null && arrived('/rotated-again')[0]?.headers['x-api-key'] === 'zz-rotated-zz', `again: ${JSON.stringify(again)}`);
});

await test('11. over MCP, an agent of the installer holding secrets:manage sets the list; one without it is refused', async () => {
    // Rule 2b (stub scan round 2 B22): the list starts empty here, so the colleague's admitted call
    // below is the MCP set's doing, not what the REST share left behind.
    const cleared = await share(EXT, installer.token, []);
    assert(cleared.status === 200, `clear: ${cleared.status}`);
    const before = await probe(EXT, colleague.token, '/before-mcp', KEY);
    assert(typeof before.failed === 'string' && before.failed.startsWith('SECRET_UNKNOWN:'), `with no list the colleague is refused: ${JSON.stringify(before)}`);
    const manager = await makeAgent(BASE, installer, ['ext:write', 'ext:invoke', 'secrets:manage']);
    const session = await openSession(BASE, manager.token, 'shared-secret');
    const ok = await callTool(session, 'aimeat_extension_config_set', { name: EXT, shared_vault_secrets: [KEY] });
    assert(!ok.isError && sameJson(ok.data?.shared_vault_secrets, [KEY]), `manager: ${ok.text}`);
    deliveries.length = 0;
    const admitted = await probe(EXT, colleague.token, '/after-mcp', KEY);
    assert(admitted.failed === null && arrived('/after-mcp')[0]?.headers['x-api-key'] === 'zz-rotated-zz', `the colleague's call after the MCP set: ${JSON.stringify(admitted)}`);
    const plain = await makeAgent(BASE, installer, ['ext:write', 'ext:invoke']);
    const plainSession = await openSession(BASE, plain.token, 'shared-secret-plain');
    const no = await callTool(plainSession, 'aimeat_extension_config_set', { name: EXT, shared_vault_secrets: [] });
    assert(no.isError && no.text.startsWith('SECRETS_MANAGE_REQUIRED'), `plain agent: ${no.text}`);
    const d = await json(`/v1/extensions/${EXT}`, { headers: auth(installer.token) });
    const detail = d.body?.data?.extension ?? d.body?.data;
    assert(sameJson(detail?.shared_vault_secrets, [KEY]), `the refused set changed the list: ${JSON.stringify(detail?.shared_vault_secrets)}`);
    const both = await callTool(session, 'aimeat_extension_config_set', { name: EXT, shared_vault_secrets: [KEY], config: { x: 1 } });
    assert(both.isError && both.text.startsWith('INVALID_INPUT'), `both: ${both.text}`);
});

await test('12. an empty list stops it: the colleague is refused as unknown again', async () => {
    const r = await share(EXT, installer.token, []);
    assert(r.status === 200 && JSON.stringify(r.body?.data?.shared_vault_secrets) === '[]', `stop: ${r.status} ${JSON.stringify(r.body)}`);
    deliveries.length = 0;
    const out = await probe(EXT, colleague.token, '/stopped', KEY);
    assert(typeof out.failed === 'string' && out.failed.startsWith('SECRET_UNKNOWN:'), `after stop: ${JSON.stringify(out)}`);
    assert(deliveries.length === 0, 'something reached the receiver after the stop');
});

await stopReceiver();
finish();
