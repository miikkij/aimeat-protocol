/**
 * @file test/e2e-app-code-guesses.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's access code cannot be guessed, and the app's own people still open it at once
 *   (security review portion 22: F-b23b94a075, C4, Q2, remark 7). On a node this suite boots, trusting
 *   the loopback proxy, so each request names its own address in X-Forwarded-For and the suite can be
 *   several callers.
 *
 *   Attack: one address sends wrong codes to the app read, the opening route, the fork and the config
 *   read; past ten wrong codes in fifteen minutes that address is refused 429 TOO_MANY_TRIES, the
 *   right code included, and the config read stops giving the workspace ids to it. The MCP fork counts
 *   the caller's account. A caller the app's audience refuses learns nothing about the code: a wrong
 *   and a right code answer the same 401, because the audience is asked first.
 *   Usage kept: the right code from another address opens the app at once, also while the app is
 *   being guessed; the owner opens the coded app with no code; the owner's agent holding app:write
 *   forks it with no code; a signed-in person the audience admits opens the gated app with its code.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-code-guesses
 * @version-history
 *   2026-12-16 — Initial (security review portion 22).
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);

console.log('\n=== App access code guessing E2E ===\n');

const PORT = suitePort(30600, BASE);
const node = await bootNode({
    port: PORT, nodeId: 'aimeat-codeguess-001-e2e',
    configure: (c) => { c.trustProxy = 'loopback'; },
});
const N = node.baseUrl;

let addressSeq = 0;
/** A new client address for each caller: the node reads it from X-Forwarded-For. */
const nextAddress = (): string => { addressSeq++; return `203.0.${Math.floor(addressSeq / 250)}.${(addressSeq % 250) + 1}`; };

async function call(method: string, path: string, opts: { token?: string; body?: unknown; from?: string; accept?: string } = {}): Promise<{ status: number; body: Body; text: string; ms: number }> {
    const t0 = Date.now();
    const res = await fetch(`${N}${path}`, {
        method, redirect: 'manual',
        headers: {
            'Content-Type': 'application/json',
            ...(opts.accept ? { Accept: opts.accept } : {}),
            ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
            ...(opts.from ? { 'X-Forwarded-For': opts.from } : {}),
        },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    const text = await res.text();
    let body: Body; try { body = JSON.parse(text); } catch { body = { _raw: text.slice(0, 200) }; }
    return { status: res.status, body, text, ms: Date.now() - t0 };
}
const err = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 300);

const CODE = '7391';
const CODED = `guess-coded-${stamp}.html`;
const GATED = `guess-gated-${stamp}.html`;
const MARK = `guess-mark-${stamp}`;
const CONTRACT = `guess.orders${stamp}/1`;
const WS_ID = `ws-guess-${stamp}`;
const WORKSPACE = {
    workspaces: [{
        contract: CONTRACT, name: 'Orders',
        manifest: { objectTypes: [{ name: 'order', schemaRef: 'schema:order@1', namespace: 'orders', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] },
        schemas: { orders: { type: 'object', properties: { item: { type: 'string' } } } },
    }],
};

let alice: RegisteredOwner;
let bob: RegisteredOwner;
let carol: RegisteredOwner;
let bobAgent: McpSession;
let aliceWriterToken = '';

const appPath = (file: string, sub = '') => `/v1/apps/${alice.name}/${file}${sub ? `/${sub}` : ''}`;
/** Ten wrong codes from one caller, each answered with the plain refusal and never with the limit. */
async function tenWrong(send: (wrong: string) => Promise<{ status: number; body: Body }>, status: number, code: string): Promise<void> {
    for (let i = 0; i < 10; i++) {
        const r = await send(`${1000 + i}`);
        assert(r.status === status && r.body?.error?.code === code, `wrong code ${i + 1}: ${err(r)}`);
    }
}
const bobsFork = (file: string) => call('GET', `/v1/apps/${bob.name}/${file}`, { token: bob.token });

await test('Seed: an operator, alice with a coded app and an app for signed-in people behind a code, bob and carol', async () => {
    await registerOwner(N, `guessop${stamp}`);   // the first account of a fresh node is its operator
    alice = await registerOwner(N, `guessal${stamp}`);
    bob = await registerOwner(N, `guessbo${stamp}`);
    carol = await registerOwner(N, `guessca${stamp}`);
    const block = `<script type="application/json" id="aimeat-workspace">${JSON.stringify(WORKSPACE)}</script>`;
    for (const [file, head] of [[CODED, block], [GATED, '']] as const) {
        const html = `<!DOCTYPE html><html><head><title>${file}</title>${head}</head><body>${MARK}</body></html>`;
        const p = await call('POST', '/v1/apps', { token: alice.token, body: { filename: file, content: Buffer.from(html).toString('base64'), description: 'A code guessing fixture.', access_code: CODE } });
        assert(p.status === 201, `publish ${file}: ${err(p)}`);
    }
    const f = await call('PATCH', `/v1/apps/${CODED}`, { token: alice.token, body: { forkable: true } });
    assert(f.status === 200, `forkable: ${err(f)}`);
    const g = await call('PATCH', `/v1/apps/${GATED}`, { token: alice.token, body: { open_to: 'signed-in' } });
    assert(g.status === 200, `signed-in: ${err(g)}`);
    const links = await call('POST', '/v1/memory', {
        token: alice.token,
        body: { key: `apps.${CODED}.workspaces`, value: { spec: 'aimeat.app-workspaces/1', links: { [CONTRACT]: { organism_id: 'org-guess', workspace_id: WS_ID } } } },
    });
    assert(links.status === 201, `workspace links: ${err(links)}`);
    bobAgent = await openSession(N, (await makeAgent(N, bob, ['app:read', 'app:write'])).token, 'e2e-code-guess-bob');
    aliceWriterToken = (await makeAgent(N, alice, ['app:read', 'app:write'])).token;
});

console.log('\nThe app read');

await test('USE: the right code from a new address opens the app at once', async () => {
    const r = await call('GET', `${appPath(CODED)}?code=${CODE}`, { from: nextAddress() });
    assert(r.status === 200 && r.text.includes(MARK), `right code: ${err(r)}`);
    assert(r.ms < 1500, `no wait for the first right code: ${r.ms} ms`);
});

await test('ATTACK: ten wrong codes from one address, then that address is refused 429, the right code included', async () => {
    const from = nextAddress();
    await tenWrong((w) => call('GET', `${appPath(CODED)}?code=${w}`, { from }), 403, 'ACCESS_DENIED');
    const eleventh = await call('GET', `${appPath(CODED)}?code=0000`, { from });
    assert(eleventh.status === 429 && eleventh.body?.error?.code === 'TOO_MANY_TRIES', `the 11th wrong code: ${err(eleventh)}`);
    const right = await call('GET', `${appPath(CODED)}?code=${CODE}`, { from });
    assert(right.status === 429 && right.body?.error?.code === 'TOO_MANY_TRIES' && !right.text.includes(MARK), `the right code from the stopped address: ${err(right)}`);
    // The same address's browser gets the page with the reason, not the app.
    const page = await call('GET', `${appPath(CODED)}?mode=inline&code=0001`, { from, accept: 'text/html' });
    assert(page.status === 429 && /Too many wrong codes|Liian monta/.test(page.text) && !page.text.includes(MARK), `the browser page: ${page.status} ${page.text.slice(0, 200)}`);
});

await test('USE: while the app is being guessed, the right code from another address still opens it', async () => {
    const r = await call('GET', `${appPath(CODED)}?code=${CODE}`, { from: nextAddress() });
    assert(r.status === 200 && r.text.includes(MARK), `right code during guessing: ${err(r)}`);
    assert(r.ms < 4000, `a delay at most, never a refusal: ${r.ms} ms`);
});

await test('USE: the owner opens the coded app with no code, also while it is being guessed', async () => {
    const r = await call('GET', appPath(CODED), { token: alice.token, from: nextAddress() });
    assert(r.status === 200 && r.text.includes(MARK), `owner: ${err(r)}`);
});

console.log('\nThe audience is asked before the code (remark 7)');

await test('ATTACK: a caller the audience refuses gets the same 401 for a wrong and a right code', async () => {
    const from = nextAddress();
    const wrong = await call('GET', `${appPath(GATED)}?code=0000`, { from });
    const right = await call('GET', `${appPath(GATED)}?code=${CODE}`, { from });
    assert(wrong.status === 401 && wrong.body?.error?.code === 'SIGN_IN_REQUIRED', `wrong code, no sign-in: ${err(wrong)}`);
    assert(right.status === 401 && right.body?.error?.code === 'SIGN_IN_REQUIRED', `right code, no sign-in: ${err(right)}`);
    // A browser without a session goes to the page that asks for the sign-in and the code together.
    const nav = await call('GET', `${appPath(GATED)}?mode=inline`, { from, accept: 'text/html' });
    assert(nav.status === 302 && !nav.text.includes(MARK), `browser: ${nav.status}`);
});

await test('USE: a signed-in person the audience admits opens the gated app with its code, and is refused without it', async () => {
    const from = nextAddress();
    const without = await call('GET', appPath(GATED), { token: carol.token, from });
    assert(without.status === 403 && without.body?.error?.code === 'ACCESS_DENIED', `no code: ${err(without)}`);
    const withCode = await call('GET', `${appPath(GATED)}?code=${CODE}`, { token: carol.token, from });
    assert(withCode.status === 200 && withCode.text.includes(MARK), `with the code: ${err(withCode)}`);
});

console.log('\nThe opening route, the fork and the config read count the same wrong codes');

await test('ATTACK: POST .../open refuses the address past ten wrong codes, the right code included', async () => {
    const from = nextAddress();
    await tenWrong((w) => call('POST', appPath(CODED, 'open'), { token: bob.token, from, body: { code: w } }), 403, 'ACCESS_CODE_REQUIRED');
    const right = await call('POST', appPath(CODED, 'open'), { token: bob.token, from, body: { code: CODE } });
    assert(right.status === 429 && right.body?.error?.code === 'TOO_MANY_TRIES' && !right.body?.data?.url, `right code past the limit: ${err(right)}`);
    const other = await call('POST', appPath(CODED, 'open'), { token: bob.token, from: nextAddress(), body: { code: CODE } });
    assert(other.status === 200 && typeof other.body?.data?.url === 'string', `the right code from another address: ${err(other)}`);
});

await test('ATTACK: the REST fork refuses the address past ten wrong codes, and no fork is made', async () => {
    const from = nextAddress();
    const file = `guess-fork-${stamp}.html`;
    await tenWrong((w) => call('POST', appPath(CODED, 'fork'), { token: bob.token, from, body: { new_filename: file, access_code: w } }), 403, 'ACCESS_DENIED');
    const right = await call('POST', appPath(CODED, 'fork'), { token: bob.token, from, body: { new_filename: file, access_code: CODE } });
    assert(right.status === 429 && right.body?.error?.code === 'TOO_MANY_TRIES', `right code past the limit: ${err(right)}`);
    const landed = await bobsFork(file);
    assert(landed.status === 404, `no fork in bob's catalogue: ${err(landed)}`);
});

await test('ATTACK: aimeat_app_fork counts the caller\'s account: past ten wrong codes the agent is refused, and no fork is made', async () => {
    const file = `guess-mcpfork-${stamp}.html`;
    for (let i = 0; i < 10; i++) {
        const r = await callTool(bobAgent, 'aimeat_app_fork', { owner: alice.name, filename: CODED, new_filename: file, access_code: `${2000 + i}` });
        assert(r.isError && /ACCESS_DENIED/.test(r.text), `wrong code ${i + 1}: ${r.text.slice(0, 200)}`);
    }
    const right = await callTool(bobAgent, 'aimeat_app_fork', { owner: alice.name, filename: CODED, new_filename: file, access_code: CODE });
    assert(right.isError && /TOO_MANY_TRIES/.test(right.text), `right code past the limit: ${right.text.slice(0, 200)}`);
    const landed = await bobsFork(file);
    assert(landed.status === 404, `no fork in bob's catalogue: ${err(landed)}`);
});

await test('USE: the owner\'s agent holding app:write forks the coded app with no code', async () => {
    const file = `guess-ownfork-${stamp}.html`;
    const r = await call('POST', appPath(CODED, 'fork'), { token: aliceWriterToken, from: nextAddress(), body: { new_filename: file } });
    assert(r.status === 201, `owner's agent fork: ${err(r)}`);
    const landed = await call('GET', `/v1/apps/${alice.name}/${file}`, { token: alice.token });
    assert(landed.status === 200 && landed.text.includes(MARK), `the fork is in alice's catalogue: ${err(landed)}`);
});

await test('ATTACK: the config read stops giving the workspace ids to an address past ten wrong codes', async () => {
    const from = nextAddress();
    for (let i = 0; i < 10; i++) {
        const r = await call('GET', `${appPath(CODED, 'config')}?code=${3000 + i}`, { from });
        assert(r.status === 200 && !r.body?.data?.workspaces, `wrong code ${i + 1}: ${err(r)}`);
    }
    const right = await call('GET', `${appPath(CODED, 'config')}?code=${CODE}`, { from });
    assert(right.status === 200 && !right.body?.data?.workspaces, `the right code past the limit gives no ids: ${JSON.stringify(right.body?.data)}`);
    const other = await call('GET', `${appPath(CODED, 'config')}?code=${CODE}`, { from: nextAddress() });
    assert(other.body?.data?.workspaces?.[CONTRACT]?.workspace_id === WS_ID, `the right code from another address: ${JSON.stringify(other.body?.data)}`);
});

await new Promise<void>((r) => node.server.close(() => r()));
finish();
