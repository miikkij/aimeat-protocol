/**
 * @file test/e2e-app-exposure-paths.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for one exposure decision on every path that stores an app (secaudit 2026-12,
 *   portion 24). Who may open an app and who finds it is decided where the app is stored; three paths
 *   decided less than a publish does:
 *     - F-373b133daf: a republish through POST /v1/apps with `"access_code": ""` removed the code with
 *       no publish request and past the label's audience cap. Now an agent the owner is asked about
 *       stores the version with the code kept and files a request to remove it (202), and a label that
 *       caps the audience refuses it (409 LABEL_CAPS_AUDIENCE), as PATCH /v1/apps/:filename does.
 *     - C1: a backup restored as a new app was stored listed and open to anyone. Now it takes the
 *       node's new-app defaults and the label's audience cap, and an app the archive marks protected
 *       gets a fresh access code named in the answer (`access_codes`; decided 2026-12-17).
 *     - C2: a fork dropped the access code its label's audience cap adds. Now the fork stores it and
 *       the forker reads it on their own catalogue row.
 *   Uses kept: the owner republishing with the code unchanged; the owner in person removing the code
 *   on a republish and through PATCH; the owner approving the agent's request; a restored app that
 *   was not protected stays open; a fork with no cap stays open.
 *   The first account is the operator: it sets the publish gate, the node's label caps and the
 *   classification switch, and puts all three back at the end.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-exposure-paths
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 24: F-373b133daf, C1, C2). Red on the code
 *     before the change: the agent's republish answered 201 and the app opened without its code; the
 *     capped republish answered 201; the restored protected app opened without a code; the capped fork
 *     and the capped restore opened without a code.
 */
import { BASE, assert, expectRefusal, finish, json, test, type JsonResponse } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

const stamp = Date.now();

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
/** One request through the harness. `method` is always written out, so a refusal test names what it refuses. */
function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, token?: string, body?: unknown): Promise<JsonResponse<Body>> {
    return json<Body>(path, {
        method,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
    });
}
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const html = (s: string) => `<!DOCTYPE html><html><head><title>${s}</title></head><body><p>${s}</p></body></html>`;
const HIGH = 'erittain-luottamuksellinen';

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let asker!: McpAgent;

const setGate = (value: string) => call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'visibility.publish_gate', value }] });
const setSwitch = (mode: string) => call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'classification.mode', value: mode }] });
const publish = (token: string, filename: string, extra: Body = {}) =>
    call('POST', '/v1/apps', token, { filename, content: b64(html(`${filename} ${Date.now()}`)), mime_type: 'text/html', description: 'Exposure path fixture', ...extra });
/** The status a visitor with no account gets for the app; `code` is the access code to try. */
async function visitor(owner: string, filename: string, code?: string): Promise<number> {
    const r = await fetch(`${BASE}/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}${code ? `?code=${encodeURIComponent(code)}` : ''}`, { signal: AbortSignal.timeout(60_000) });
    await r.arrayBuffer();
    return r.status;
}
/** The owner's own catalogue row of the app. */
async function ownRow(who: RegisteredOwner, filename: string): Promise<Body> {
    const r = await call('GET', '/v1/apps?own=true&limit=200', who.token);
    assert(r.status === 200, `own list: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const row = (r.body.data.apps as Body[]).find(a => a.filename === filename);
    assert(row !== undefined && row.filename === filename, `${filename} is not on ${who.name}'s own list`);
    return row;
}

console.log('\n=== One exposure decision on every path that stores an app (secaudit 2026-12, portion 24) ===\n');

await test('Setup: an operator, alice with an agent that lacks publish:public, and bob', async () => {
    op = await registerOwner(BASE, `expop${stamp}`);
    alice = await registerOwner(BASE, `expalice${stamp}`);
    bob = await registerOwner(BASE, `expbob${stamp}`);
    asker = await makeAgent(BASE, alice, ['app:write', 'memory:read', 'memory:write'], `expbot${stamp % 100000}`);
    assert(typeof asker.token === 'string' && asker.token.length > 0, 'the agent has no token');
});

// ─── F-373b133daf: a republish that removes the access code ───
console.log('\nA republish that removes the access code asks what the settings route asks');

const gated = `expgate${stamp}.html`;
await test('F-373b133daf: with the gate on, the agent\'s republish with "access_code": "" keeps the code and files a request (202)', async () => {
    const p = await publish(alice.token, gated, { access_code: 'gate-code-1234' });
    assert(p.status === 201 && p.body.data.protected === true, `publish: ${p.status} ${JSON.stringify(p.body?.error ?? p.body?.data?.protected)}`);
    const g = await setGate('agents-and-apps');
    assert(g.status === 200, `gate: ${g.status} ${JSON.stringify(g.body?.error)}`);
    const r = await publish(asker.token, gated, { access_code: '' });
    assert(r.status === 202 && r.body.data.publish_request?.kind === 'app', `republish: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data?.publish_request)}`);
    assert(r.body.data.protected === true, `the stored version lost its code: protected ${r.body.data.protected}`);
    assert(await visitor(alice.name, gated) === 403, 'a visitor opens the app without the code');
    assert(await visitor(alice.name, gated, 'gate-code-1234') === 200, 'the code no longer opens the app');
    const list = await call('GET', '/v1/publish-requests', alice.token);
    const req = (list.body.data.requests as Body[]).find(x => x.id === r.body.data.publish_request.request_id);
    assert(req?.change?.field === 'access_code', `the owner reads the request: ${JSON.stringify(req)}`);
});

await test('F-373b133daf use kept: alice approves the request and the app opens to anyone', async () => {
    const list = await call('GET', '/v1/publish-requests', alice.token);
    const req = (list.body.data.requests as Body[]).find(x => x.change?.field === 'access_code' && x.state === 'awaiting_owner');
    assert(req !== undefined && typeof req.id === 'string', `no waiting request: ${JSON.stringify(list.body.data.requests)}`);
    const d = await call('POST', `/v1/publish-requests/${req.id}/decision`, alice.token, { decision: 'approve' });
    assert(d.status === 200 && d.body.data.request.state === 'approved', `approve: ${d.status} ${JSON.stringify(d.body?.error ?? d.body?.data)}`);
    assert(await visitor(alice.name, gated) === 200, 'the approved removal did not open the app');
});

await test('Use kept: the owner republishes with the code unchanged, and in person removes it on a republish, with the gate on', async () => {
    const own = `expown${stamp}.html`;
    assert((await publish(alice.token, own, { access_code: 'own-code-1234' })).status === 201, 'publish');
    const same = await publish(alice.token, own);
    assert(same.status === 201 && same.body.data.protected === true, `republish keeps the code: ${same.status} ${JSON.stringify(same.body?.error ?? same.body?.data?.protected)}`);
    assert(await visitor(alice.name, own) === 403, 'the code was lost on a plain republish');
    const off = await publish(alice.token, own, { access_code: '' });
    assert(off.status === 201 && off.body.data.protected === false && !off.body.data.publish_request,
        `the owner's own removal: ${off.status} ${JSON.stringify(off.body?.error ?? off.body?.data?.publish_request)}`);
    assert(await visitor(alice.name, own) === 200, 'the owner removed the code and the app does not open');
});

await test('Use kept: the owner removes a code through PATCH /v1/apps/:filename', async () => {
    const own = `exppatch${stamp}.html`;
    assert((await publish(alice.token, own, { access_code: 'patch-code-1234' })).status === 201, 'publish');
    const p = await call('PATCH', `/v1/apps/${encodeURIComponent(own)}`, alice.token, { access_code: '' });
    assert(p.status === 200, `patch: ${p.status} ${JSON.stringify(p.body?.error)}`);
    assert(await visitor(alice.name, own) === 200, 'the app does not open after the owner removed its code');
    const g = await setGate('off');
    assert(g.status === 200, `gate off: ${g.status} ${JSON.stringify(g.body?.error)}`);
});

// ─── C1: a backup restored as a new app ───
console.log('\nA backup restored as a new app takes the exposure of a first publish');

const coded = `expbkp${stamp}.html`;
const open = `expbko${stamp}.html`;
let backupZip = '';
let freshCode = '';
await test('C1: a restored app the archive marks protected gets a fresh code named in the answer; the old code does not open it', async () => {
    assert((await publish(alice.token, coded, { access_code: 'old-code-1234' })).status === 201, 'publish coded');
    assert((await publish(alice.token, open)).status === 201, 'publish open');
    const res = await fetch(`${BASE}/v1/apps/backup`, { headers: { Authorization: `Bearer ${alice.token}` }, signal: AbortSignal.timeout(60_000) });
    assert(res.status === 200, `export: ${res.status}`);
    backupZip = Buffer.from(await res.arrayBuffer()).toString('base64');
    for (const f of [coded, open]) {
        const del = await call('DELETE', `/v1/apps/${encodeURIComponent(f)}`, alice.token);
        assert(del.status === 200, `delete ${f}: ${del.status} ${JSON.stringify(del.body?.error)}`);
    }
    const r = await call('POST', '/v1/apps/backup/restore', alice.token, { zip_base64: backupZip, selections: [{ filename: coded }, { filename: open }] });
    assert(r.status === 200 && r.body.data.apps_created.includes(coded) && r.body.data.apps_created.includes(open), `restore: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const named = (r.body.data.access_codes as Body[] | undefined)?.find(c => c.filename === coded);
    assert(named && typeof named.access_code === 'string' && named.access_code !== 'old-code-1234', `access_codes: ${JSON.stringify(r.body.data.access_codes)}`);
    freshCode = named.access_code;
    assert(await visitor(alice.name, coded) === 403, 'the restored protected app opens without a code');
    assert(await visitor(alice.name, coded, 'old-code-1234') === 403, 'the old code opens the restored app');
    assert(await visitor(alice.name, coded, freshCode) === 200, 'the code in the answer does not open the app');
    assert((await ownRow(alice, coded)).access_code === freshCode, 'the owner\'s own row does not show the code the answer named');
});

await test('C1 use kept: a restored app that was not protected stays open and is not named in access_codes', async () => {
    assert(await visitor(alice.name, open) === 200, 'the restored open app does not open');
    const row = await ownRow(alice, open);
    assert(!row.access_code && row.protected !== true, `the open app came back with a code: ${JSON.stringify({ protected: row.protected })}`);
});

// ─── The label's audience cap on the republish, the fork and the restore ───
console.log('\nThe label\'s audience cap holds on the republish, the fork and the restore');

let nodePolicyBefore: Body | null = null;
const capCoded = `expcap${stamp}.html`;
const bobApp = `expbob${stamp}.html`;
await test('Setup: Highly confidential is capped at organism, classification is on, and alice\'s default label is Highly confidential', async () => {
    assert((await publish(alice.token, capCoded, { access_code: 'cap-code-1234' })).status === 201, 'publish capCoded');
    const pb = await publish(bob.token, bobApp);
    assert(pb.status === 201, `bob publishes: ${pb.status} ${JSON.stringify(pb.body?.error)}`);
    const fk = await call('PATCH', `/v1/apps/${encodeURIComponent(bobApp)}`, bob.token, { forkable: true });
    assert(fk.status === 200, `bob makes it forkable: ${fk.status} ${JSON.stringify(fk.body?.error)}`);
    const now = await call('GET', '/v1/classification/policy?level=node', op.token);
    assert(now.status === 200, `node policy: ${now.status} ${JSON.stringify(now.body?.error)}`);
    nodePolicyBefore = now.body.data.effective;
    const labels = (nodePolicyBefore!.labels as Body[]).map(l => ({ ...l, maxAudience: l.id === HIGH ? 'organism' : null }));
    const put = await call('PUT', '/v1/classification/policy', op.token, { level: 'node', policy: { ...nodePolicyBefore, labels } });
    assert(put.status === 200 && put.body.data.applied === true, `node caps: ${put.status} ${JSON.stringify(put.body?.error ?? put.body?.data)}`);
    const on = await setSwitch('all');
    assert(on.status === 200, `switch all: ${on.status} ${JSON.stringify(on.body?.error)}`);
    const mine = await call('PUT', '/v1/classification/policy', alice.token, { level: 'owner', policy: { enabled: true, defaultLabel: HIGH } });
    assert(mine.status === 200 && mine.body.data.applied === true, `alice's default: ${mine.status} ${JSON.stringify(mine.body?.error ?? mine.body?.data)}`);
});

await test('F-373b133daf: the owner\'s republish that removes the code past the cap is refused (409) and the app keeps its code', async () => {
    expectRefusal(await publish(alice.token, capCoded, { access_code: '' }), 409, 'LABEL_CAPS_AUDIENCE');
    assert(await visitor(alice.name, capCoded) === 403, 'the refused republish opened the app');
    assert(await visitor(alice.name, capCoded, 'cap-code-1234') === 200, 'the code no longer opens the app');
});

await test('C2: alice\'s fork of bob\'s open app is stored with the code its cap adds; alice reads it on her own row', async () => {
    const forkName = `expfork${stamp}.html`;
    const f = await call('POST', `/v1/apps/${encodeURIComponent(bob.name)}/${encodeURIComponent(bobApp)}/fork`, alice.token, { new_filename: forkName });
    assert(f.status === 201, `fork: ${f.status} ${JSON.stringify(f.body?.error ?? f.body?.data)}`);
    assert(await visitor(alice.name, forkName) === 403, 'the fork opens to anyone past its cap');
    const code = (await ownRow(alice, forkName)).access_code;
    assert(typeof code === 'string' && code.length >= 4, `alice's row has no code: ${JSON.stringify(code)}`);
    assert(await visitor(alice.name, forkName, code) === 200, 'the code on alice\'s row does not open the fork');
    assert(await visitor(bob.name, bobApp) === 200, 'bob\'s own app stopped opening');
});

await test('C1: a copy restored under alice\'s capped default label is stored with a code, named in the answer', async () => {
    const r = await call('POST', '/v1/apps/backup/restore', alice.token, { zip_base64: backupZip, selections: [{ filename: open, conflict: 'copy' }] });
    const copy = (r.body?.data?.apps_copied as Body[] | undefined)?.find(c => c.from === open)?.to as string | undefined;
    assert(r.status === 200 && copy, `restore copy: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const named = (r.body.data.access_codes as Body[] | undefined)?.find(c => c.filename === copy);
    assert(named?.access_code, `access_codes: ${JSON.stringify(r.body.data.access_codes)}`);
    assert(await visitor(alice.name, copy) === 403, 'the restored copy opens to anyone past its cap');
    assert(await visitor(alice.name, copy, named.access_code) === 200, 'the named code does not open the copy');
});

await test('Cleanup: classification off, the node policy and the gate as they were, the accounts erased', async () => {
    assert((await setSwitch('off')).status === 200, 'switch off');
    assert(nodePolicyBefore !== null, 'the node policy was not read in the setup');
    const back = await call('PUT', '/v1/classification/policy', op.token, { level: 'node', policy: nodePolicyBefore });
    assert(back.status === 200, `policy back: ${back.status} ${JSON.stringify(back.body?.error)}`);
    assert((await setGate('off')).status === 200, 'gate off');
    for (const who of [alice, bob]) {
        const d = await call('DELETE', `/v1/owners/${encodeURIComponent(who.name)}`, who.token);
        assert(d.status === 200, `erase ${who.name}: ${d.status} ${JSON.stringify(d.body?.error)}`);
    }
});

finish();
