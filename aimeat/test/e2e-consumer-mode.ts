/**
 * @file test/e2e-consumer-mode.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node in consumer mode (AIMEAT_NODE_MODE=consumer, src/config/node-mode.ts): accounts sold to people
 *   who do not know each other. A new account publishes nothing by accident.
 *
 *   The person: nobody registers an account by themselves, by an invitation, by a key or through the username
 *   question; the administration makes one of an e-mail address, as an install set does (services/install/internal/set-people.ts),
 *   its name comes from the address, and the mailed link opens it.
 *   One address has one account. The name of a deleted account is not given again.
 *
 *   The content: alice, and her agent over MCP, makes one of each kind WITHOUT saying who may read it. She reads each
 *   one back; another account and a caller who is not signed in get none of it, by address and in the lists. Then she
 *   opens the same things and the same callers read them, because sharing is hers to choose.
 *
 *   It starts its own node in this process (28745), as test/e2e-install-sets.ts does; mail is captured in process.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-consumer-mode
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts phase 4).
 */
import { setActiveEmailService, type EmailService } from '../src/services/email.js';
import { NODE_MODE_DEFAULTS } from '../src/config/node-mode.js';
import { joinMember, welcomeCreated } from '../src/services/install/internal/set-people.js';
import { bootNode, type BootedNode } from './helpers/boot-node.js';
import { setupOperator } from './helpers/owner-login.js';
import { openInBrowser } from './helpers/open-sign-in-link.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { assert, finish, jsonAt, test } from './helpers/harness.js';

const PORT = 28745;
const S = Date.now() % 1000000;
/** Stands in the content alone: an answer may repeat the address it was asked for, and that shows nothing. */
const WORD = `kvartsi${S}`;
/** Stands in the names and addresses. */
const THING = `thing${S}`;
type Person = { name: string; ghii: string; token: string };

const mails: { to: string; text: string }[] = [];
const captureMail = new Proxy({ enabled: true } as Record<string | symbol, unknown>, {
    get: (target, prop) => {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return async (to: string, ...args: unknown[]) => { mails.push({ to, text: args.map(String).join('\n') }); return true; };
    },
}) as unknown as EmailService;

let node: BootedNode;
let json: ReturnType<typeof jsonAt>;
let op: Person;
let alice: Person;
let bob: Person;
let agent: McpAgent;
let mcp: McpSession;

const auth = (token?: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
const send = (method: string, path: string, token: string | undefined, body?: unknown) =>
    json(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const said = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 300)}`;

/** The administration makes an account of an address, with the function an install set makes its people with. */
const provision = async (email: string, name?: string) => {
    const out = await joinMember(node.storage, node.config, op.name, { email, join: 'account', memberships: [], ...(name ? { name } : {}) }, {});
    if (out.created) await welcomeCreated(node.storage, node.config, [email], []);
    return out;
};

/** Opens the link the node mailed to `email` and answers the signed-in person. */
async function openWelcome(email: string, name: string): Promise<Person> {
    const url = /(http:\/\/\S+\/v1\/ghii\/magic-link\/open\?token=[a-f0-9]{64})/.exec(mails.filter(m => m.to === email).map(m => m.text).join('\n'))?.[1];
    assert(!!url, `a sign-in link was mailed to ${email}`);
    const opened = await openInBrowser(url!);
    assert(opened.status === 302 && !!opened.rt, `the link signs in: ${JSON.stringify(opened)}`);
    const refresh = await json('/v1/auth/refresh', { method: 'POST', headers: { Cookie: `aimeat_rt=${encodeURIComponent(opened.rt!)}`, 'X-AIMEAT-Refresh': '1' } });
    assert(refresh.status === 200, `the session refreshes: ${said(refresh)}`);
    return { name, ghii: `${name}@${node.nodeId}`, token: refresh.body.data.token };
}

interface Kind {
    what: string;
    /** Makes it as alice without naming who may read it; answers the address it is read at. */
    make: () => Promise<string>;
    /** Lists a stranger may read, where a public one of it would stand. */
    lists?: string[];
    /** Alice opens it to everybody. */
    open?: (at: string) => Promise<{ status: number; body: any }>;
    /** Who reads the opened one (default both). */
    opensTo?: 'signed-in';
    /** The refusal of a caller who is not signed in, where it is not the 404 of a missing one: the address asks everybody to sign in. */
    signedOut?: 401;
}
const page = Buffer.from(`<!DOCTYPE html><html><head><title>${WORD}</title></head><body>${WORD}</body></html>`).toString('base64');
const csm = (name: string) => `csm: "1.0"\nservice:\n  name: ${name}\n  type: data\n  description: Rows about ${WORD}\ndata_schema:\n  required:\n    temperature: { type: number }\n`;
const made = async (r: Promise<{ status: number; body: any }>, what: string, status = 201) => {
    const answer = await r;
    assert(answer.status === status, `${what} is made: ${said(answer)}`);
    return answer.body.data;
};

const kinds: Kind[] = [
    {
        what: 'a board', signedOut: 401, lists: ['/v1/boards', '/v1/catalogue/boards'],
        make: async () => {
            const board = await made(send('POST', '/v1/boards', alice.token, { name: `${THING}-board`, description: WORD }), 'the board');
            const posts = `/v1/boards/${board.id}/posts`;
            await made(send('POST', posts, alice.token, { title: 'First', body: WORD }), 'the post');
            return posts;
        },
        open: at => send('PATCH', at.replace('/posts', '/visibility'), alice.token, { visibility: 'public' }),
    },
    {
        what: 'an organism', lists: ['/v1/organisms'],
        make: async () => `/v1/organisms/${(await made(send('POST', '/v1/organisms', alice.token, { name: `${THING} org`, description: WORD, type: 'project' }), 'the organism')).organism.id}`,
        open: at => send('PUT', at, alice.token, { visibility: 'public' }),
    },
    {
        what: 'a data package', lists: ['/v1/datapackages', '/v1/catalogue/dcat'],
        make: async () => {
            await made(send('POST', '/v1/datapackages', alice.token, { name: `${THING}-data`, changes: 'First.', resources: [{ name: 'rows', rows: [{ n: WORD }] }] }), 'the data package');
            return `/v1/datapackages/${alice.name}/${THING}-data`;
        },
    },
    {
        what: 'a data description', lists: ['/v1/csm'],
        make: async () => `/v1/csm/${(await made(send('POST', '/v1/csm', alice.token, { yaml: csm(`${THING}-csm`) }), 'the data description')).csm.name}`,
        open: at => send('PATCH', at, alice.token, { visibility: 'public' }),
    },
    {
        what: 'an app', signedOut: 401, lists: ['/v1/apps', '/v1/apps?scope=community', '/v1/catalogue/search?q=' + WORD],
        make: async () => {
            const app = await made(send('POST', '/v1/apps', alice.token, { filename: `${THING}.html`, content: page, mime_type: 'text/html', description: WORD }), 'the app');
            assert(app.open_to === 'owner' && /opens for nobody else/.test(app.open_to_note), `the answer says that nobody else opens it: ${JSON.stringify([app.open_to, app.open_to_note])}`);
            return `/v1/apps/${alice.name}/${THING}.html?mode=inline`;
        },
        open: () => send('PATCH', `/v1/apps/${THING}.html`, alice.token, { listing: 'listed', open_to: 'anyone' }),
    },
    {
        what: 'a memory record',
        make: async () => {
            await made(send('POST', '/v1/memory', alice.token, { key: `notes.${THING}`, value: { text: WORD } }), 'the record');
            return `/v1/memory/${encodeURIComponent(alice.ghii)}/notes.${THING}`;
        },
        open: () => send('POST', '/v1/memory', alice.token, { key: `notes.${THING}`, value: { text: WORD }, visibility: 'public' }),
    },
    {
        what: 'a file',
        make: async () => {
            await made(send('POST', '/v1/storage', alice.token, { key: `own/${THING}.txt`, data: Buffer.from(WORD).toString('base64'), mime_type: 'text/plain' }), 'the file');
            return `/v1/pub/${encodeURIComponent(alice.ghii)}/own/${THING}.txt`;
        },
        open: () => send('PATCH', `/v1/storage/own/${THING}.txt/visibility`, alice.token, { visibility: 'public' }),
    },
    {
        what: 'an agent', lists: ['/v1/agents', '/v1/catalogue/agents'],
        make: async () => `/v1/agents/${encodeURIComponent(agent.gaii)}`,
    },
];

const readAt = async (at: string, token?: string) => {
    const res = await fetch(node.baseUrl + at, { headers: auth(token) });
    return { status: res.status, text: await res.text() };
};
/** Names alice: her word, her things' names or her account. */
const shows = (text: string) => [WORD, THING, alice.name].filter(w => text.includes(w));

async function main() {
    console.log('\n=== A node in consumer mode ===\n');
    // What an operator would have set themselves stays theirs, so the runner's own environment gives way here.
    const kept = Object.fromEntries(NODE_MODE_DEFAULTS.consumer.map(d => [d.variable, process.env[d.variable]]));
    for (const d of NODE_MODE_DEFAULTS.consumer) delete process.env[d.variable];
    process.env.AIMEAT_NODE_MODE = 'consumer';
    process.env.AIMEAT_ANONYMOUS = 'false';

    await test('The node starts in consumer mode and its operator makes the first account in the setup', async () => {
        node = await bootNode({ port: PORT, nodeId: `aimeat-test-001-consumer${S}`, configure: (c) => { c.testMode = false; c.devMode = false; } });
        json = jsonAt(node.baseUrl);
        assert(node.config.nodeMode === 'consumer', `the mode: ${node.config.nodeMode}`);
        const { name, token } = await setupOperator(node.baseUrl, node.adminPw, `keeper${S}`);
        op = { name, token, ghii: `${name}@${node.nodeId}` };
        setActiveEmailService(captureMail);
    });

    await test('Nobody gets an account by themselves, and the refusal does not tell which names exist', async () => {
        const password = 'E2eOwnerPass-2026';
        for (const name of [op.name, `someone${S}`]) {
            for (const [path, body] of [
                ['/v1/ghii', { username: name, display_name: name, password, email: `x${S}@example.org` }],
                ['/v1/ghii/register-web', { username: name, display_name: name, email: `x${S}@example.org` }],
                ['/v1/owners', { name, display_name: name, public_key: 'A'.repeat(43) }],
            ] as const) {
                const r = await send('POST', path, undefined, body);
                assert(r.status === 403 && r.body.error?.code === 'REGISTRATION_CLOSED', `${path} for ${name}: ${said(r)}`);
            }
            const asked = await json(`/v1/ghii/username-available?name=${name}`);
            assert(asked.status === 403, `username-available for ${name}: ${said(asked)}`);
        }
        assert((await node.storage.listOwners()).filter(o => o.name.startsWith('someone')).length === 0, 'no account was made');
    });

    await test('The administration makes accounts of e-mail addresses: the name comes from the address, and the mailed link opens it', async () => {
        const people = [`alice.aalto${S}@example.org`, `bob.berg${S}@example.org`];
        const names = [(await provision(people[0])).account, (await provision(people[1])).account];
        assert(names[0] === `alice-aalto${S}` && names[1] === `bob-berg${S}`, `the names come from the addresses: ${names.join()}`);
        alice = await openWelcome(people[0], names[0]!);
        bob = await openWelcome(people[1], names[1]!);
        const me = await json('/v1/ghii/me', { headers: auth(alice.token) });
        assert(me.body.data?.username === alice.name || JSON.stringify(me.body.data).includes(alice.ghii), `the session is alice's: ${said(me)}`);
        agent = await makeAgent(node.baseUrl, alice, ['*'], `${THING}-helper`);
        mcp = await openSession(node.baseUrl, agent.token, 'e2e-consumer-mode');
    });

    await test('One address has one account: the same address again makes no second one', async () => {
        const before = (await node.storage.listOwners()).length;
        const again = await provision(`Alice.Aalto${S}@example.org`);
        assert(!again.created && again.account === alice.name, `the address is alice's: ${JSON.stringify(again)}`);
        assert((await node.storage.listOwners()).length === before, 'no second account was made for the address');
    });

    const at = new Map<string, string>();
    for (const kind of kinds) {
        await test(`Alice makes ${kind.what} without saying who may read it, and only she reads it`, async () => {
            const address = await kind.make();
            at.set(kind.what, address);
            const own = await readAt(address, alice.token);
            assert(own.status === 200, `alice reads her own: ${own.status} ${own.text.slice(0, 200)}`);
            for (const [who, token] of [['bob', bob.token], ['a caller who is not signed in', undefined]] as const) {
                const r = await readAt(address, token);
                assert(r.status === (token ? 404 : kind.signedOut ?? 404) && !r.text.includes(WORD), `${who} reads ${address}: ${r.status} ${r.text.slice(0, 200)}`);
                for (const list of kind.lists ?? []) {
                    const l = await readAt(list, token);
                    assert(l.status < 500 && shows(l.text).length === 0, `${who} finds alice in ${list}: ${shows(l.text).join()}`);
                }
            }
        });
    }

    await test('A live room made without saying so is in no list, and a presence is not shown to a stranger', async () => {
        const room = await made(send('POST', '/v1/realtime/rooms', alice.token, { app_type: 'game', name: WORD }), 'the room');
        assert(room.is_public === false, `the room says it is private: ${JSON.stringify(room)}`);
        const list = await readAt('/v1/realtime/rooms', bob.token);
        assert(list.status === 200 && shows(list.text).length === 0, `bob finds it in the list: ${list.text.slice(0, 200)}`);
        const seen = await json(`/v1/presence/${encodeURIComponent(alice.ghii)}`, { headers: auth(bob.token) });
        assert(seen.body.data?.status === 'unknown', `bob sees when alice is here: ${said(seen)}`);
        const mine = await json('/v1/presence/me', { headers: auth(alice.token) });
        assert(mine.body.data?.config?.visibility === 'contacts', `alice reads who sees her: ${said(mine)}`);
    });

    await test('What her agent makes over MCP starts closed too', async () => {
        const board = await callTool(mcp, 'aimeat_board_create', { name: `${THING}-agent-board`, description: WORD });
        assert(!board.isError, `the board tool: ${board.text}`);
        const app = await callTool(mcp, 'aimeat_app_publish', { filename: `${THING}-agent.html`, name: 'Agent page', content: page, mime_type: 'text/html', description: WORD });
        assert(!app.isError && /"open_to":\s*"owner"/.test(app.text), `the app tool: ${app.text}`);
        const mine = await readAt(`/v1/apps/${alice.name}/${THING}-agent.html?mode=inline`, alice.token);
        assert(mine.status === 200, `alice opens her agent's app: ${mine.status}`);
        for (const token of [bob.token, undefined]) {
            const r = await readAt(`/v1/apps/${alice.name}/${THING}-agent.html?mode=inline`, token);
            assert(r.status === (token ? 404 : 401) && !r.text.includes(WORD), `a stranger opens the agent's app: ${r.status}`);
            for (const list of ['/v1/boards', '/v1/apps']) assert(shows((await readAt(list, token)).text).length === 0, `a stranger finds the agent's work in ${list}`);
        }
    });

    await test('An agent that asks for public is told the person decides, and nothing is public before that', async () => {
        const narrow = await makeAgent(node.baseUrl, alice, ['social:read', 'social:write'], `${THING}-narrow`);
        const r = await send('POST', '/v1/boards', narrow.token, { name: `${THING}-asked`, description: WORD, visibility: 'public' });
        assert(r.status === 202 && r.body.data?.visibility === 'private', `the agent's public board: ${r.status} ${said(r)}`);
        const ask = r.body.data.publish_request?.request_id as string;
        const name = `${THING}-asked`;
        const listed = async () => (await readAt('/v1/boards')).text.includes(name);
        assert(!(await listed()), 'the board is not in the public list');
        const own = await send('POST', `/v1/publish-requests/${ask}/decision`, narrow.token, { decision: 'approve' });
        assert(own.status === 403 && !(await listed()), `the agent answers its own question: ${own.status} ${said(own)}`);
        const yes = await send('POST', `/v1/publish-requests/${ask}/decision`, alice.token, { decision: 'approve' });
        assert(yes.status === 200 && await listed(), `alice allows it, and the list shows it: ${yes.status} ${said(yes)}`);
    });

    for (const kind of kinds.filter(k => k.open)) {
        await test(`Alice opens ${kind.what}, and the others read it`, async () => {
            const address = at.get(kind.what)!;
            const r = await kind.open!(address);
            assert(r.status === 200, `alice opens it: ${r.status} ${said(r)}`);
            for (const token of [bob.token, undefined]) {
                const got = await readAt(address, token);
                assert(got.status === 200 && got.text.includes(WORD), `${token ? 'bob' : 'a caller who is not signed in'} reads the opened one at ${address}: ${got.status} ${got.text.slice(0, 200)}`);
            }
        });
    }

    await test('The name of a deleted account is given to nobody else, and the answer is that of a name in use', async () => {
        const plan = await json(`/v1/owners/${bob.name}/erasure`, { headers: auth(bob.token) });
        assert((plan.body.data?.stays?.other ?? []).some((s: { id: string }) => s.id === 'name_reserved'), `bob reads beforehand that the name stays reserved: ${said(plan)}`);
        const gone = await send('DELETE', `/v1/owners/${bob.name}`, op.token, {});
        assert(gone.status === 200, `the operator deletes bob: ${said(gone)}`);
        assert(!(await node.storage.getOwner(bob.name)), 'the account is gone');
        const again = await provision(`other${S}@example.org`, bob.name);
        const inUse = await provision(`other${S}@example.org`, alice.name);
        assert(!again.created && !(await node.storage.getOwner(bob.name)), `nobody gets the name: ${JSON.stringify(again)}`);
        assert(again.errors.join().replaceAll(bob.name, '') === inUse.errors.join().replaceAll(alice.name, ''), `the two answers: ${again.errors} | ${inUse.errors}`);
        // The same person comes back with the same address and gets a name of their own.
        const back = await provision(`bob.berg${S}@example.org`);
        assert(back.created && new RegExp(`^${bob.name}-[0-9a-f]{4}$`).test(back.account ?? ''), `bob is back under another name: ${JSON.stringify(back)}`);
    });

    node.server.close();
    for (const [k, v] of Object.entries(kept)) if (v !== undefined) process.env[k] = v;
}

await main();
finish();
