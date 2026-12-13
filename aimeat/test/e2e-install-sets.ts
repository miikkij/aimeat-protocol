/**
 * @file e2e-install-sets.ts
 * @description An install set applied to a customer node (install packages, phase 4). A repository
 *   node sells an install bundle: a package that lists another package, an organism with two
 *   workspaces and a crew agent. The customer node holds an entitlement to the bundle only, and its
 *   operator applies an install set: the owner user, two other users (one gets an account now, one an
 *   email invitation), the organism's name, the app's config and the update setting. Applying the
 *   set again creates nothing twice and deploys the agent once a runner is connected.
 * @structure
 *   - Setup: boot R (repository) and C (customer), each the other's active peer; R publishes the
 *     package and the bundle, and entitles C to the bundle only
 *   - Phase 1: refusals: not the operator, a malformed set, a missing config value (nothing created)
 *   - Phase 2: the plan (dry run) and the first apply
 *   - Phase 3: what the apply made: the install, the app config, the organism, the members, and the
 *     welcome sign-in link mailed to the account it created, which opens a browser session once
 *   - Phase 4: the second apply: nothing twice, the agent deployed through the runner
 *   - Phase 5: a set whose owner has no account creates the account
 *   - Phase 6: the operator's agent, holding operator:admin, plans and lists over MCP
 *   - Phase 6b: an owner the shop created before the set is welcomed once at its verified address,
 *     even after the shop's crew image signed in as the owner; another address gets nothing
 *   - Phase 7: a new node started with AIMEAT_INSTALL_SET links the repository, is refused until it
 *     is entitled, tries again and applies the set; the shop's agent grants the bundle and registers
 *     the node as a packages-only peer in one call; a key that differs is refused on both sides
 *   - Phase 8 also: a seller cannot revoke, reset or shorten a grant it did not sell, and may extend
 *     one to a later date (2026-10-02, package sale design phase 1).
 *   - Phase 8: selling node to node with no token: R's author names C a seller; C's operator asks C,
 *     which signs with its own key, for the questions, a grant, an end of updates and a revoke; a
 *     node that is not a seller, an agent without operator:admin and a replayed signature are refused
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-install-sets
 * @version-history
 *   2026-12-13 — Phase 7: once D is marked sold, GET /v1/site/header-nav names the place its start-up set
 *     made, by its name after a rename, and to an account only when the node is signed-in only.
 *   2026-12-01 — openInBrowser comes from helpers/open-sign-in-link.ts and presses Sign in after the GET, which no longer spends the link.
 *   2026-11-15 — Phase 7: a key that is not an Ed25519 key, or is small-order, is refused 400
 *     INVALID_PEER_KEY as a new install-set repository, a sale repository, a granted node and a
 *     seller, with a card that publishes that very key; nothing is linked, pending or granted. A new
 *     repository under a generated key passes to the bundle step (audit 2026-11 L056).
 *   2026-10-31 — Phase 6b: `owner.welcome: false` sends a shop-made owner no mail at any apply, keeps the
 *     sign-in link on, and a non-boolean value is refused (v28 #8).
 *   2026-10-29 — A set naming the node it is applied on as its repository is refused with 400
 *     SELF_NODE_ID (secaudit2026oct26 round 8c, federation-07).
 *   2026-10-24 — The start-up apply is awaited until its run claim is gone, not until its record
 *     appears: the record is written first with `running` since 2026-10-18, and the nightly Postgres
 *     sweep read the empty claim (2026-10-22 and 2026-10-23).
 *   2026-10-23 — setupOwner uses setupOperator and mintToken the password sign-in; POST
 *     /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22).
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   2026-10-15 — With no runner the bundled agent is proposed to the owner (result proposed, a waiting
 *     proposal); it asserted `pending`, which nobody could approve. The apply with a runner withdraws
 *     that proposal (feature-list audit #90).
 *   v1.4.0 — 2026-10-01 — A node is registered as a peer only after its own card answers with the same
 *     id and key (the peer-registration incident, finding F). The sale to a node nothing answers for
 *     (127.0.0.1:28799) now stands with its registration pending (`peer_pending`), and the seller whose
 *     signatures are replayed answers its card from a server this test runs. Setup that no longer
 *     matched production: both had registered addresses where nothing listened.
 *   v1.3.0 — 2026-09-29 — Phase 6b: an owner the crew image already signed in as is still welcomed;
 *     an owner whose verified address differs from the set's is not.
 *   v1.2.0 — 2026-09-29 — Phase 6b: the welcome for an owner the shop created before the set.
 *   v1.1.0 — 2026-09-29 — The welcome sign-in link for accounts the apply creates, and the browser
 *     endpoint it points at; mail is captured in process.
 *   v1.0.0 — 2026-09-28 — Initial (install packages, phase 4).
 */

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from '../src/server.js';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.js';
import { sign, generateKeyPair } from '../src/auth/keypair.js';
import type { AimeatConfig } from '../src/config.js';
import type { Server } from 'node:http';
import { setActiveEmailService, type EmailService } from '../src/services/email.js';
import { provisionOwner } from '../src/services/owner/provisioning.js';
import { publishSkill } from '../src/services/skills.js';
import { signedPackageHeaders } from '../src/services/packages/peer/package-node-auth.js';
import { refreshInstalledPackages, UPDATES_ENDED_SENTENCE } from '../src/services/packages/peer/package-upstream-refresh.js';
import type { Storage } from '../src/storage/interface.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { ownerToken, setupOperator } from './helpers/owner-login.js';
import { openInBrowser } from './helpers/open-sign-in-link.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

interface NodeState {
    server: Server; config: AimeatConfig; storage: Storage; baseUrl: string; nodeId: string; adminPw: string;
    json: (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>;
}

function makeJson(baseUrl: string) {
    return async (path: string, opts: RequestInit = {}) => {
        const res = await fetch(`${baseUrl}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
        return { status: res.status, body };
    };
}

async function bootNode(port: number, nodeId: string, repository: boolean, extra: Partial<AimeatConfig> = {}): Promise<NodeState> {
    const adminPw = randomBytes(16).toString('base64url');
    process.env.AIMEAT_PORT = String(port);
    process.env.AIMEAT_DEV_MODE = 'true';
    process.env.AIMEAT_TEST_MODE = 'true';
    process.env.AIMEAT_ADMIN_PASSWORD = adminPw;
    process.env.AIMEAT_NODE_ID = nodeId;
    process.env.AIMEAT_BASE_URL = `http://127.0.0.1:${port}`;

    const { config } = loadConfig({});
    config.port = port;
    config.nodeId = nodeId;
    config.baseUrl = `http://127.0.0.1:${port}`;
    config.devMode = true;
    config.testMode = true;
    config.adminPassword = adminPw;
    Object.assign(config, (await ownNodeDb(String(port), { memory: true })).config);
    config.packagesEnabled = true;
    config.packageFederationEnabled = true;
    config.packageCreateRole = 'owner';
    config.packageRepository = repository;
    Object.assign(config, extra);

    const { app, storage } = await createServer(config);
    const server = await new Promise<Server>((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
    return { server, config, storage, baseUrl: `http://127.0.0.1:${port}`, nodeId, adminPw, json: makeJson(`http://127.0.0.1:${port}`) };
}

/** A token for an account this test registered: the password sign-in. */
async function mintToken(node: NodeState, ownerName: string): Promise<string> {
    return ownerToken(node.baseUrl, ownerName);
}

/** An operator account with a password, through the admin setup route, and a token for it. */
async function setupOwner(node: NodeState, ownerName: string): Promise<string> {
    return (await setupOperator(node.baseUrl, node.adminPw, ownerName)).token;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function peer(from: NodeState, fromToken: string, to: NodeState): Promise<void> {
    const card = await to.json('/.well-known/aimeat');
    const key = card.body.data?.public_key;
    assert(typeof key === 'string' && key.length > 0, `${to.nodeId} publishes a key`);
    const add = await from.json('/v1/federation/peers', {
        method: 'POST', headers: auth(fromToken), body: JSON.stringify({ node_id: to.nodeId, url: to.baseUrl, public_key: key }),
    });
    assert(add.status === 201, `add peer: ${add.status} ${JSON.stringify(add.body)}`);
    const act = await from.json(`/v1/federation/peers/${encodeURIComponent(to.nodeId)}`, {
        method: 'PUT', headers: auth(fromToken), body: JSON.stringify({ status: 'active', share_catalogue: true }),
    });
    assert(act.status === 200, `activate: ${act.status} ${JSON.stringify(act.body)}`);
}

/** An agent of `owner`, registered with its own key, and its token. */
async function registerAgent(node: NodeState, ownerToken: string, owner: string, name: string, mode: string, scopes: string[]) {
    const reg = await node.json('/v1/agents', {
        method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ name, owner, capabilities: ['memory'], mode, scopes }),
    });
    assert(reg.status === 201, `agent ${name}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const signature = await sign(reg.body.data.private_key, gaii + ts);
    const tok = await node.json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature }) });
    assert(tok.body.ok === true, `agent token ${name}: ${JSON.stringify(tok.body.error)}`);
    return tok.body.data.token as string;
}

const CREW = {
    agent_name: 'shopkeeper',
    readme_md: '# Shopkeeper\n\nAsks what you sell and writes it down.',
    process: 'sequential',
    agents: [{ role: 'Interviewer', goal: 'Find out what this person sells.', backstory: 'You ask short questions.', allow_delegation: false }],
    tasks: [{ id: 'interview', description: 'Interview the owner: {{ctx.prompt}}', expected_output: 'What the person said.', agent: 'Interviewer' }],
};
const CONFIG_SCHEMA = { type: 'object', properties: { shop_name: { type: 'string', title: 'Shop name' } }, required: ['shop_name'] };
const APP_HTML = '<!DOCTYPE html><html><head><title>Shop</title>'
    + `<script type="application/json" id="aimeat-config">${JSON.stringify(CONFIG_SCHEMA)}</script>`
    + `<script type="application/json" id="aimeat-crews">${JSON.stringify([CREW])}</script>`
    + '</head><body><div>shop</div></body></html>';

/** The shop app's operating guide, carried in its package (a `skill` component). */
const SHOP_SKILL_MD = '---\nname: shop-guide\ndescription: How to run the shop app, its products, orders and the shopkeeper agent.\n'
    + 'metadata:\n  binding: app:vendor/app-shop.html\n---\n# Shop guide\n\nOpen the shop, add products, and ask the shopkeeper.\n';

/** A workspace with one records type: the least a workspace manifest may hold. */
const MANIFEST = (type: string, space: string) => ({
    objectTypes: [{ name: type, schemaRef: `schema:${type}@1`, namespace: space, backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }],
});

/**
 * Every message the in-process nodes send, instead of SMTP. The email service is process-wide
 * (email.ts setActiveEmailService), so it is installed after the nodes boot; each method records its
 * arguments and reports the message as sent.
 */
const mails: { to: string; method: string; args: unknown[] }[] = [];
const captureMail = new Proxy({ enabled: true } as Record<string | symbol, unknown>, {
    get: (target, prop) => {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return async (to: string, ...args: unknown[]) => { mails.push({ to, method: prop, args }); return true; };
    },
}) as unknown as EmailService;
const mailsTo = (email: string) => mails.filter(m => m.to === email);

console.log('\n=== AIMEAT Install Sets E2E ===\n');

let R: NodeState;
let C: NodeState;
let vendorToken = '';
let opsToken = '';
let acmeToken = '';
const ts = Date.now() % 1000000;
const SHOP = `shop${ts}`;
const SETUP = `setup${ts}`;
let shopOnR = '';
let setupOnR = '';
const ANN = `ann${ts}@example.org`;
const BOB = `bob${ts}@example.org`;
const NEWCO = `newco${ts}@example.org`;

const installSet = (extra: Record<string, unknown> = {}) => ({
    spec: 'aimeat.install-set/1',
    bundle: { group_id: setupOnR, node_id: R.nodeId },
    owner: { name: 'acme', email: `acme${ts}@example.org` },
    members: [
        { email: ANN, join: 'account', memberships: [{ organism: 'team', role: 'member', workspaces: ['orders'] }] },
        { email: BOB, join: 'invite', memberships: [{ organism: 'team', workspaces: [{ key: 'notes', role: 'viewer' }] }] },
    ],
    organism_names: { team: 'Acme team' },
    config: { [shopOnR]: { 'app-shop': { shop_name: 'Acme Shop' } } },
    auto_update: false,
    ...extra,
});

console.log('Setup');

await test('Boot R (repository) and C (customer), each the other\'s active peer', async () => {
    // 28733-28734: clear of every other suite's fixed ports (the runner lists them from the files).
    R = await bootNode(28733, `aimeat-test-001-isrepo${ts}`, true);
    C = await bootNode(28734, `aimeat-test-001-iscust${ts}`, false);
    vendorToken = await setupOwner(R, `vendor${ts}`);
    opsToken = await setupOwner(C, `ops${ts}`);
    // acme exists before the apply, with a key this test holds, so its runner agent can be registered
    // in Phase 4. Phase 5 applies a set whose owner does not exist yet.
    acmeToken = await setupOwner(C, 'acme');
    await peer(C, opsToken, R);
    await peer(R, vendorToken, C);
    setActiveEmailService(captureMail);
});

await test('R publishes a private app package and a private bundle that lists it, and entitles C to the bundle only', async () => {
    const shop = await R.json('/v1/packages', {
        method: 'POST', headers: auth(vendorToken),
        body: JSON.stringify({ name: SHOP, description: 'A shop app', category: 'utility', visibility: 'private',
            components: [
                { id: 'app-shop', type: 'app', label: 'Shop', content: APP_HTML, dependencies: [] },
                { id: 'skill-shop-guide', type: 'skill', label: 'Shop guide', content: JSON.stringify({ files: { 'SKILL.md': SHOP_SKILL_MD } }),
                    dependencies: ['app-shop'], meta: { skill: { bindsTo: 'app-shop' } } },
            ] }),
    });
    assert(shop.status === 201, `shop: ${shop.status} ${JSON.stringify(shop.body)}`);
    shopOnR = shop.body.data.packageGroupId;
    const bundle = {
        spec: 'aimeat.install-bundle/1', name: 'Shop setup',
        packages: [{ group_id: shopOnR, mode: 'managed' }],
        organisms: [{ key: 'team', name: 'Team', workspaces: [
            { key: 'orders', name: 'Orders', manifest: MANIFEST('order', 'orders') },
            { key: 'notes', name: 'Notes', manifest: MANIFEST('note', 'notes') },
        ] }],
        agents: [{ group_id: shopOnR, app: 'app-shop', agent: 'shopkeeper', organism: 'team' }],
    };
    const setup = await R.json('/v1/packages', {
        method: 'POST', headers: auth(vendorToken),
        body: JSON.stringify({ name: SETUP, description: 'The shop setup', category: 'utility', visibility: 'private',
            components: [{ id: 'install-bundle', type: 'memory', label: 'Install bundle', content: JSON.stringify(bundle), dependencies: [] }] }),
    });
    assert(setup.status === 201, `bundle: ${setup.status} ${JSON.stringify(setup.body)}`);
    setupOnR = setup.body.data.packageGroupId;
    const g = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ note: 'order 1' }),
    });
    assert(g.status === 200, `grant: ${g.status} ${JSON.stringify(g.body)}`);
});

console.log('\nPhase 1 — Refusals');

await test('An agent of the operator without operator:admin is refused', async () => {
    const agentToken = await registerAgent(C, opsToken, `ops${ts}`, 'helper', 'interactive', ['*']);
    const r = await C.json('/v1/install-sets/apply', { method: 'POST', headers: auth(agentToken), body: JSON.stringify({ install_set: installSet(), dry_run: true }) });
    assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
});

await test('The shop learns before payment what the bundle needs asked: the app field, required, not secret', async () => {
    const r = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/config-needs`, { headers: auth(vendorToken) });
    assert(r.status === 200 && r.body.data.bundle === true && r.body.data.name === 'Shop setup' && r.body.data.problems.length === 0,
        `needs: ${r.status} ${JSON.stringify(r.body)}`);
    const q = (r.body.data.questions as any[]).find((x) => x.package === shopOnR && x.component === 'app-shop' && x.field === 'shop_name');
    assert(q?.kind === 'app' && q?.required === true && q?.secret === false && q?.schema?.title === 'Shop name', `the question: ${JSON.stringify(r.body.data.questions)}`);
});

await test('An agent of the author without packages:write cannot read the questions', async () => {
    const reader = await registerAgent(R, vendorToken, `vendor${ts}`, 'reader', 'interactive', ['memory:read']);
    const r = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/config-needs`, { headers: auth(reader) });
    assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
});

await test('A set with a user who has no email is refused, naming the field', async () => {
    const r = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ install_set: installSet({ members: [{ join: 'account', memberships: [] }] }) }),
    });
    assert(r.status === 400 && /members\[0\]\.email/.test(r.body.error?.message), `expected 400 on the email: ${r.status} ${JSON.stringify(r.body)}`);
});

await test('Without the app\'s required config value the set is refused, and no account is created', async () => {
    const r = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ install_set: installSet({ owner: { name: 'newco', email: NEWCO }, members: [], config: {} }) }),
    });
    assert(r.status === 409 && r.body.error?.code === 'CANNOT_APPLY', `expected 409 CANNOT_APPLY: ${r.status} ${JSON.stringify(r.body)}`);
    assert(JSON.stringify(r.body.error).includes('shop_name'), `the refusal names the field: ${JSON.stringify(r.body.error)}`);
    const newco = await C.json('/v1/owners/newco');
    assert(newco.status === 404, `newco does not exist: ${newco.status}`);
});

console.log('\nPhase 2 — Plan and apply');

await test('The plan names the owner, the organism, the users and the agent, and creates nothing', async () => {
    const r = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken), body: JSON.stringify({ install_set: installSet(), dry_run: true }),
    });
    assert(r.status === 200 && r.body.data.dry_run === true, `plan: ${r.status} ${JSON.stringify(r.body)}`);
    const plan = r.body.data.plan;
    assert(plan.owner.exists === true && plan.organisms[0].name === 'Acme team' && plan.members.length === 2 && plan.agents.length === 1,
        `plan: ${JSON.stringify(plan)}`);
    assert(plan.problems.length === 0, `no problems: ${JSON.stringify(plan.problems)}`);
});

let record: any;
await test('Applying installs the package managed for the owner, makes the organism and brings the users in', async () => {
    const r = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken), body: JSON.stringify({ install_set: installSet() }),
    });
    assert(r.status === 201 && r.body.data.owner_created === false, `apply: ${r.status} ${JSON.stringify(r.body)}`);
    record = r.body.data.record;
    assert(record.packages[shopOnR]?.result === 'installed' && record.packages[shopOnR].mode === 'managed', `package: ${JSON.stringify(record.packages)}`);
    assert(typeof record.organisms.team?.id === 'string' && Object.keys(record.organisms.team.workspaces).length === 2, `organism: ${JSON.stringify(record.organisms)}`);
    assert(record.members[ANN].created === true && record.members[ANN].joined[0] === 'team', `ann: ${JSON.stringify(record.members[ANN])}`);
    assert(record.members[BOB].invited[0] === 'team' && record.members[BOB].account === null, `bob: ${JSON.stringify(record.members[BOB])}`);
    // With no runner the agent reaches the owner as a proposal they can approve. It sat at `pending`,
    // with nothing anyone could approve, until 2026-10-15 (feature-list audit #90).
    const step = record.agents[`${shopOnR}/app-shop/shopkeeper`];
    assert(step.result === 'proposed' && typeof step.proposal_id === 'string', `the agent is proposed to the owner: ${JSON.stringify(record.agents)}`);
    const waiting = await C.json('/v1/agents/v2/agent-proposals', { headers: auth(acmeToken) });
    assert((waiting.body.data?.proposals ?? []).some((p: any) => p.id === step.proposal_id && p.state === 'proposed'),
        `the owner sees it waiting: ${JSON.stringify(waiting.body.data ?? waiting.body.error).slice(0, 300)}`);
});

console.log('\nPhase 3 — What the apply made');

let appFile = '';
await test('The install is managed, its updates do not apply by themselves, and the app reads its config', async () => {
    const list = await C.json(`/v1/install-sets`, { headers: auth(opsToken) });
    assert(list.status === 200 && list.body.data.install_sets.length === 1, `list: ${JSON.stringify(list.body)}`);
    const inst = await C.json(`/v1/instances/${record.packages[shopOnR].instance_id}`, { headers: auth(acmeToken) });
    assert(inst.body.data?.mode === 'managed' && inst.body.data?.autoUpdate === false, `instance: ${JSON.stringify(inst.body.data)}`);
    const apps = await C.json('/v1/apps?owner=acme', { headers: auth(acmeToken) });
    appFile = (apps.body.data?.apps ?? []).map((a: any) => a.filename).find((f: string) => f.endsWith('app-shop.html')) ?? '';
    assert(!!appFile, `the app is published for acme: ${JSON.stringify(apps.body).slice(0, 400)}`);
    const cfg = await C.json(`/v1/apps/acme/${encodeURIComponent(appFile)}/config`);
    assert(cfg.status === 200 && cfg.body.data.values?.shop_name === 'Acme Shop', `config: ${cfg.status} ${JSON.stringify(cfg.body)}`);
});

await test('The node\'s AIMEAT_APP_BADGE=off takes the aimeat.io badge off the installed app; the default keeps it', async () => {
    // A node the shop sells: every app a package installs would otherwise carry the badge, and
    // on LATTICE it covered the Sheets bar (aimeat-apps wish, 2026-09-29). C.config is the object
    // the routes read, so switching it here is switching the node's setting.
    const served = async () => {
        const r = await fetch(`${C.baseUrl}/v1/apps/acme/${encodeURIComponent(appFile)}?mode=inline`, { headers: auth(acmeToken) });
        return { status: r.status, html: await r.text() };
    };
    const on = await served();
    assert(on.status === 200 && on.html.includes('id="aimeat-app-badge"'), `badge by default: ${on.status} ${on.html.slice(0, 200)}`);
    C.config.appBadge = 'off';
    try {
        const off = await served();
        assert(off.status === 200 && !off.html.includes('id="aimeat-app-badge"'), `no badge with the node switch off: ${off.status}`);
    } finally {
        C.config.appBadge = 'aimeat';
    }
});

await test('The organism is private and invite-only, ann is an active member, and bob holds an email invitation', async () => {
    const org = await C.json(`/v1/organisms/${record.organisms.team.id}`, { headers: auth(acmeToken) });
    const o = org.body.data?.organism;
    assert(o?.name === 'Acme team' && o?.visibility === 'private' && o?.joinPolicy === 'invite_only' && org.body.data.your_membership?.role === 'creator',
        `organism: ${JSON.stringify(org.body.data)}`);
    const members = await C.json(`/v1/organisms/${record.organisms.team.id}/members`, { headers: auth(acmeToken) });
    const ann = (members.body.data.members as any[]).find((m) => m.ghii === record.members[ANN].account || m.ghii.startsWith(`${record.members[ANN].account}@`));
    assert(ann?.status === 'active' && ann?.role === 'member', `ann: ${JSON.stringify(members.body.data.members)}`);
    const invites = await C.json(`/v1/organisms/${record.organisms.team.id}/invitations/email`, { headers: auth(acmeToken) });
    const bob = (invites.body.data?.invitations as any[] ?? []).find((i) => i.email === BOB);
    assert(bob?.status === 'pending' && bob?.org_role === 'member', `bob's invitation: ${JSON.stringify(invites.body)}`);
});

await test('ann, whose account the apply created, is mailed a sign-in link that opens a browser session once', async () => {
    assert(record.accounts_created?.includes(ANN) && record.welcomed?.includes(ANN) && !record.accounts_created.includes(`acme${ts}@example.org`),
        `created and welcomed: ${JSON.stringify({ created: record.accounts_created, welcomed: record.welcomed })}`);
    const sent = mailsTo(ANN).filter(m => m.method === 'sendRaw');
    assert(sent.length === 1 && sent[0].args[0] === 'Your AIMEAT account is ready', `one welcome to ann: ${JSON.stringify(mailsTo(ANN).map(m => [m.method, m.args[0]]))}`);
    const text = String(sent[0].args[2]);
    assert(text.includes(record.members[ANN].account), `the mail names the account: ${text}`);
    const url = /(http:\/\/\S+\/v1\/ghii\/magic-link\/open\?token=[a-f0-9]{64})/.exec(text)?.[1];
    assert(!!url, `the mail carries the browser sign-in link: ${text}`);

    const opened = await openInBrowser(url!);
    assert(opened.status === 302 && opened.location === `${C.baseUrl}/` && !!opened.rt, `the link signs in and goes to the front page: ${JSON.stringify(opened)}`);
    const refresh = await C.json('/v1/auth/refresh', { method: 'POST', headers: { Cookie: `aimeat_rt=${encodeURIComponent(opened.rt!)}`, 'X-AIMEAT-Refresh': '1' } });
    assert(refresh.status === 200 && typeof refresh.body.data?.token === 'string', `the session refreshes: ${refresh.status} ${JSON.stringify(refresh.body)}`);
    const me = await C.json('/v1/ghii/me', { headers: auth(refresh.body.data.token) });
    assert(me.status === 200 && JSON.stringify(me.body.data).includes(record.members[ANN].account), `the session is ann's: ${JSON.stringify(me.body).slice(0, 300)}`);

    const again = await openInBrowser(url!);
    assert(again.status === 302 && again.location === `${C.baseUrl}/?auth_error=INVALID_TOKEN` && !again.rt, `a used link opens nothing: ${JSON.stringify(again)}`);
});

await test('On a node that sends no mail, the sign-in dialog is told so and offers no emailed link', async () => {
    const lib = await fetch(`${C.baseUrl}/v1/libs/aimeat-auth.js`).then(r => r.text());
    assert(lib.includes('"emailLogin":false'), `the auth prelude must say emailLogin false: ${lib.slice(0, 400)}`);
});

await test('A made-up sign-in link opens nothing', async () => {
    const r = await openInBrowser(`${C.baseUrl}/v1/ghii/magic-link/open?token=${'0'.repeat(64)}`);
    assert(r.status === 302 && r.location.endsWith('?auth_error=INVALID_TOKEN') && !r.rt, `refused: ${JSON.stringify(r)}`);
});

console.log('\nPhase 4 — Applying again');

await test('With a runner connected, the second apply deploys the agent and creates nothing twice', async () => {
    await registerAgent(C, acmeToken, 'acme', 'crew-forge', 'task-runner', ['*']);
    const r = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken), body: JSON.stringify({ install_set: installSet() }),
    });
    assert(r.status === 201 && r.body.data.owner_created === false, `apply 2: ${r.status} ${JSON.stringify(r.body)}`);
    const again = r.body.data.record;
    assert(again.runs === 2 && again.organisms.team.id === record.organisms.team.id, `same organism: ${JSON.stringify(again.organisms)}`);
    assert(again.packages[shopOnR].result === 'present' && again.packages[shopOnR].instance_id === record.packages[shopOnR].instance_id, `same install: ${JSON.stringify(again.packages)}`);
    assert(again.members[ANN].created === false && again.members[ANN].already[0] === 'team', `ann once: ${JSON.stringify(again.members[ANN])}`);
    assert(again.members[BOB].already[0] === 'team', `bob once: ${JSON.stringify(again.members[BOB])}`);
    assert(again.agents[`${shopOnR}/app-shop/shopkeeper`].result === 'deployed', `deployed: ${JSON.stringify(again.agents)}`);
    // The runner took the job, so the proposal from the first apply is withdrawn rather than left to
    // make a second agent when approved.
    const proposals = await C.json('/v1/agents/v2/agent-proposals', { headers: auth(acmeToken) });
    const first = (proposals.body.data?.proposals ?? []).find((p: any) => p.id === record.agents[`${shopOnR}/app-shop/shopkeeper`].proposal_id);
    assert(first?.state === 'declined', `the earlier proposal is withdrawn: ${JSON.stringify(first)}`);
    assert(mailsTo(ANN).filter(m => m.method === 'sendRaw').length === 1, `ann is welcomed once: ${mailsTo(ANN).length}`);
});

console.log('\nPhase 5 — An owner who does not exist yet');

await test('A set whose owner has no account creates it, with the email verified', async () => {
    const r = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ install_set: installSet({ owner: { name: 'newco', email: NEWCO }, members: [], organism_names: { team: 'Newco' } }) }),
    });
    assert(r.status === 201 && r.body.data.owner_created === true && r.body.data.record.owner === 'newco', `apply: ${r.status} ${JSON.stringify(r.body)}`);
    const newco = await C.json('/v1/owners/newco');
    assert(newco.status === 200, `newco exists: ${newco.status} ${JSON.stringify(newco.body)}`);
    const list = await C.json(`/v1/install-sets`, { headers: auth(opsToken) });
    assert(list.body.data.install_sets.length === 2, `two records, one per owner: ${JSON.stringify(list.body.data.install_sets.map((s: any) => s.owner))}`);
    const welcome = mailsTo(NEWCO).find(m => m.method === 'sendRaw');
    assert(r.body.data.record.welcomed?.includes(NEWCO) && String(welcome?.args[2]).includes('newco'), `newco is welcomed by name: ${JSON.stringify(mailsTo(NEWCO))}`);
});

console.log('\nPhase 6 — The operator\'s AI, over MCP');

await test('An agent of the operator holding operator:admin plans and lists the sets through aimeat_admin_install_set', async () => {
    const agent = await C.json('/v1/agents', {
        method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ name: 'setupai', owner: `ops${ts}`, capabilities: ['memory'], scopes: ['operator:admin'] }),
    });
    assert(agent.status === 201, `agent: ${agent.status} ${JSON.stringify(agent.body)}`);
    const gaii = agent.body.data.agent.gaii as string;
    const client = await C.json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'Install Sets E2E', redirect_uris: [] }) });
    assert(client.status === 201, `mcp register: ${client.status}`);
    const at = new Date().toISOString();
    const pkce = mcpPkce(C.baseUrl);
    const params = new URLSearchParams({
        response_type: 'code', client_id: client.body.client_id, gaii, timestamp: at,
        signature: await sign(agent.body.data.private_key, gaii + C.nodeId + at),
        ...authorizeParams(pkce),
    });
    const code = await C.json(`/v1/mcp/authorize?${params}`);
    assert(typeof code.body.code === 'string', `authorize: ${JSON.stringify(code.body)}`);
    const tok = await C.json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code: code.body.code, client_id: client.body.client_id, client_secret: client.body.client_secret, ...tokenParams(pkce) }),
    });
    assert(tok.status === 200, `mcp token: ${tok.status}`);
    let session = '';
    const rpc = async (method: string, rpcParams: Record<string, unknown>, id: number) => {
        const res = await fetch(`${C.baseUrl}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${tok.body.access_token}`,
                ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params: rpcParams }),
        });
        session = res.headers.get('mcp-session-id') ?? session;
        const ct = res.headers.get('content-type') ?? '';
        if (!ct.includes('text/event-stream')) return await res.json() as any;
        const messages = (await res.text()).split('\n\n').map(evt => {
            const data = evt.trim().split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('');
            return data ? JSON.parse(data) : null;
        }).filter(Boolean);
        return messages.find((m: any) => m.id === id) ?? messages[0] ?? {};
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Install Sets E2E', version: '1.0.0' } }, 1);
    const plan = await rpc('tools/call', { name: 'aimeat_admin_install_set', arguments: { action: 'plan', install_set: installSet() } }, 2);
    assert(plan?.result?.isError !== true, `plan errored: ${JSON.stringify(plan?.result ?? plan).slice(0, 400)}`);
    const planned = JSON.parse(plan.result.content[0].text);
    assert(planned.dry_run === true && planned.plan.owner.exists === true && planned.plan.problems.length === 0, `plan: ${JSON.stringify(planned).slice(0, 400)}`);
    const list = await rpc('tools/call', { name: 'aimeat_admin_install_set', arguments: { action: 'list' } }, 3);
    const listed = JSON.parse(list.result.content[0].text);
    assert(listed.install_sets.length === 2, `list: ${JSON.stringify(listed).slice(0, 300)}`);
});

console.log('\nPhase 6b — An owner the shop created before the set');

const PRECO = `preco${ts}@example.org`;
const USEDCO = `usedco${ts}@example.org`;
await test('An owner the shop created, never signed in to, with the set\'s verified address, is welcomed once', async () => {
    // What the shop's automation does before the node applies the set: the account, verified email,
    // no sign-in link switched on.
    await provisionOwner(C.storage, C.config, { via: 'provisioning', username: 'preco', displayName: 'Preco', verifiedEmail: PRECO });
    const body = JSON.stringify({ install_set: installSet({ owner: { name: 'preco', email: PRECO }, members: [], organism_names: { team: 'Preco' } }) });
    // preco keeps a guide of their own under the package skill's name, so the install leaves the
    // package's out. That used to happen in silence (aimeat-apps, 2026-09-29).
    await publishSkill(C.storage, C.config, { scope: 'user', owner: 'preco', publisher: `preco@${C.nodeId}`,
        files: new Map([['SKILL.md', '---\nname: shop-guide\ndescription: Preco\'s own notes on running a shop.\n---\n# Mine\n']]) });
    const plan = await C.json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ ...JSON.parse(body), dry_run: true }) });
    assert(plan.status === 200 && (plan.body.data.plan.warnings ?? []).some((w: string) => w.includes('shop-guide')) && plan.body.data.plan.problems.length === 0,
        `the plan says the skill will be left out, and it is not a problem: ${JSON.stringify(plan.body.data?.plan).slice(0, 400)}`);
    const r = await C.json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken), body });
    assert(r.status === 201 && r.body.data.owner_created === false, `apply: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
    const warned = (r.body.data.warnings ?? []) as string[];
    assert(warned.length === 1 && warned[0].includes('shop-guide') && (r.body.data.record.packages[shopOnR]?.warnings ?? []).length === 1,
        `the skipped skill is named in the answer and kept on the package step: ${JSON.stringify({ warned, step: r.body.data.record.packages[shopOnR] })}`);
    const sent = mailsTo(PRECO).filter(m => m.method === 'sendRaw');
    assert(r.body.data.record.welcomed?.includes(PRECO) && sent.length === 1 && String(sent[0].args[2]).includes('/v1/ghii/magic-link/open?token='),
        `preco is welcomed with a sign-in link: ${JSON.stringify(mailsTo(PRECO).map(m => [m.method, m.args[0]]))}`);
    const again = await C.json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken), body });
    assert(again.status === 201 && mailsTo(PRECO).filter(m => m.method === 'sendRaw').length === 1, `welcomed once: ${mailsTo(PRECO).length}`);
    assert((again.body.data.warnings ?? []).length === 1, `the warning stays on the second run: ${JSON.stringify(again.body.data.warnings)}`);
});

await test('An owner the shop\'s crew image already signed in as is still welcomed; another address is not', async () => {
    // The crew image signs in with the owner's password at boot to get its agent token
    // (wish-crew-image-kirjautuu-omistajana-sis-n-bootstrapissa-ja-vie-h), which counts a sign-in.
    const made = await provisionOwner(C.storage, C.config, { via: 'provisioning', username: 'usedco', displayName: 'Usedco', verifiedEmail: USEDCO });
    await C.storage.updateGHII(made.ghii.ghii, { loginCount: 1, lastLoginAt: new Date().toISOString() });
    const r = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ install_set: installSet({ owner: { name: 'usedco', email: USEDCO }, members: [], organism_names: { team: 'Usedco' } }) }),
    });
    assert(r.status === 201 && (r.body.data.record.welcomed ?? []).includes(USEDCO) && mailsTo(USEDCO).filter(m => m.method === 'sendRaw').length === 1,
        `welcomed after the crew image's sign-in: ${JSON.stringify({ welcomed: r.body.data.record.welcomed, mails: mailsTo(USEDCO).length })}`);

    // An account whose verified address is not the one the set names gets nothing.
    const other = `other${ts}@example.org`;
    await provisionOwner(C.storage, C.config, { via: 'provisioning', username: 'otherco', displayName: 'Otherco', verifiedEmail: other });
    const wrong = `wrong${ts}@example.org`;
    const w = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ install_set: installSet({ owner: { name: 'otherco', email: wrong }, members: [], organism_names: { team: 'Otherco' } }) }),
    });
    assert(w.status === 201 && !(w.body.data.record.welcomed ?? []).length && mailsTo(wrong).length === 0 && mailsTo(other).length === 0,
        `no mail when the verified address differs: ${w.status} ${JSON.stringify({ welcomed: w.body.data?.record?.welcomed, a: mailsTo(wrong).length, b: mailsTo(other).length })}`);
});

const QUIETCO = `quietco${ts}@example.org`;
await test('owner.welcome false: a shop-made owner gets no welcome at any apply, and its sign-in link is on (v28 #8)', async () => {
    // The store mails its own ready message with the sign-in link, so the set's welcome was a second,
    // near-identical mail to the buyer. The source was broken.
    const made = await provisionOwner(C.storage, C.config, { via: 'provisioning', username: 'quietco', displayName: 'Quietco', verifiedEmail: QUIETCO });
    const body = JSON.stringify({ install_set: installSet({ owner: { name: 'quietco', email: QUIETCO, welcome: false }, members: [], organism_names: { team: 'Quietco' } }) });
    for (const round of [1, 2]) {
        const r = await C.json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken), body });
        assert(r.status === 201 && !(r.body.data.record.welcomed ?? []).includes(QUIETCO), `apply ${round}: ${r.status} ${JSON.stringify(r.body.data?.record?.welcomed)}`);
    }
    assert(mailsTo(QUIETCO).length === 0, `no mail to the owner: ${JSON.stringify(mailsTo(QUIETCO).map(m => [m.method, m.args[0]]))}`);
    assert((await C.storage.getGHII(made.ghii.ghii))?.magicLinkEnabled === true, 'the owner can still sign in by emailed link');
    const bad = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ dry_run: true, install_set: installSet({ owner: { name: 'quietco', email: QUIETCO, welcome: 'no' }, members: [], organism_names: { team: 'Quietco' } }) }),
    });
    assert(bad.status === 400 && JSON.stringify(bad.body).includes('owner.welcome'), `a non-boolean welcome is refused: ${bad.status} ${JSON.stringify(bad.body).slice(0, 300)}`);
});

console.log('\nPhase 7 — A new node applies its set at start-up');

let D: NodeState | undefined;
let dOperatorToken = '';
const setFile = join(tmpdir(), `aimeat-install-set-${ts}.json`);
await test('A new node started with an install set links the repository, waits for its entitlement, and applies the set', async () => {
    const card = await R.json('/.well-known/aimeat');
    writeFileSync(setFile, JSON.stringify(installSet({
        owner: { name: 'dco', email: `dco${ts}@example.org` }, members: [],
        repository: { node_id: R.nodeId, url: R.baseUrl, public_key: card.body.data.public_key },
    })));
    // Package federation stays off, as on a node nobody configured beyond its install set: the
    // repository the set names is reached anyway (services/install/set-trust.ts).
    D = await bootNode(28735, `aimeat-test-001-isnew${ts}`, false, { installSetPath: setFile, packageFederationEnabled: false });
    // A node booted in this process takes over the token signing the earlier two used, so their
    // tokens are minted again.
    vendorToken = await mintToken(R, `vendor${ts}`);
    opsToken = await mintToken(C, `ops${ts}`);
    const dToken = await setupOwner(D, `dops${ts}`);
    // The repository learns the new node's key only now that the node exists. The shop's automation,
    // an agent of the bundle's author holding packages:write, grants the bundle and registers the
    // node in one call; until then the start-up apply is refused and tries again.
    const shopAgent = await registerAgent(R, vendorToken, `vendor${ts}`, 'shopsale', 'interactive', ['packages:write']);
    const dCard = await D.json('/.well-known/aimeat');
    const g = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements/${D.nodeId}`, {
        method: 'PUT', headers: auth(shopAgent),
        body: JSON.stringify({ note: 'order 2', node: { url: D.baseUrl, public_key: dCard.body.data.public_key } }),
    });
    assert(g.status === 200 && g.body.data.peer_registered === true, `grant D with its node: ${g.status} ${JSON.stringify(g.body)}`);
    const onR = await R.json('/v1/federation/peers', { headers: auth(vendorToken) });
    const dOnR = (onR.body.data?.peers as any[] ?? []).find((p) => p.node_id === D!.nodeId);
    assert(dOnR?.status === 'active' && dOnR?.tier === 'contact' && dOnR?.share_catalogue === false,
        `D is a packages-only peer on R: ${JSON.stringify(dOnR)}`);
    // Until the start-up run has FINISHED, not until the record exists: since 2026-10-18 the run writes
    // the record first with its claim (`running`, services/install/set-run.ts) and fills it at the end,
    // so a record that has appeared can still be the empty claim.
    let sets: any[] = [];
    for (let i = 0; i < 40 && (sets.length === 0 || sets[0].running); i++) {
        await new Promise(r => setTimeout(r, 500));
        sets = (await D.json('/v1/install-sets', { headers: auth(dToken) })).body.data?.install_sets ?? [];
    }
    assert(sets.length === 1 && sets[0].owner === 'dco' && sets[0].applied_by === 'startup' && sets[0].via === 'startup', `applied at start-up: ${JSON.stringify(sets).slice(0, 400)}`);
    assert(sets[0].packages[shopOnR]?.result === 'installed' && typeof sets[0].organisms.team?.id === 'string', `what it made: ${JSON.stringify(sets[0]).slice(0, 400)}`);
    const peers = await D.json('/v1/federation/peers', { headers: auth(dToken) });
    const link = (peers.body.data?.peers as any[] ?? []).find((p) => p.node_id === R.nodeId);
    assert(link?.status === 'active', `D links R as an active peer: ${JSON.stringify(peers.body.data).slice(0, 300)}`);
    // Everything but the named repository stays refused with federation off.
    const other = await D.json('/v1/federation/packages/pull', {
        method: 'POST', headers: auth(dToken), body: JSON.stringify({ group_id: 'x::y', source_url: C.baseUrl, trust: 'tofu' }),
    });
    assert(other.status === 403 && other.body.error?.code === 'PACKAGE_FEDERATION_DISABLED', `another source is refused: ${other.status} ${JSON.stringify(other.body)}`);
    dOperatorToken = dToken;
});

await test('The front page of a node the store sold names the place by its current name, to a stranger only on an open node', async () => {
    // The front page showed the server's address to a person the buyer had invited, though the place
    // had been renamed after the sale (walk of 2026-12-13). GET /v1/site/header-nav place_name.
    const nav = async (headers: Record<string, string> = {}) => (await D!.json('/v1/site/header-nav', { headers })).body.data;
    assert(!('place_name' in await nav()), 'a node the store did not sell names no place');
    const site = D!.config.siteLinks, access = D!.config.contentAccess;
    try {
        site.purchasePlan = 'Solo';
        assert((await nav()).place_name === 'Acme team', `the name the set gave: ${JSON.stringify(await nav())}`);
        const sets = (await D!.json('/v1/install-sets', { headers: auth(dOperatorToken) })).body.data.install_sets;
        await D!.storage.updateOrganism(sets[0].organisms.team.id, { name: 'Carol and Dave\'s family' });
        assert((await nav()).place_name === 'Carol and Dave\'s family', 'the name after a rename');
        // A node that shows its content to its own accounts only names the place to them alone.
        D!.config.contentAccess = 'signed-in';
        assert(!('place_name' in await nav()), 'a stranger on a signed-in-only node gets no name');
        assert((await nav(auth(dOperatorToken))).place_name === 'Carol and Dave\'s family', 'an account on a signed-in-only node gets the name');
    } finally {
        site.purchasePlan = '';
        D!.config.contentAccess = access;
    }
});

await test('When D\'s bundle update period is over, the repository says so, and D\'s owner is told once in plain words', async () => {
    // A sold node holds the bundle's entitlement, and reaches the packages in it through that. With the
    // period over, the repository answered a bare 403 and the owner read "SOURCE_REFUSED ... 403"
    // (the shop's test, 2026-09-30).
    const end = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements/${D!.nodeId}`, {
        method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ updates_until: '2020-01-01T00:00:00.000Z', note: 'fee ended' }),
    });
    assert(end.status === 200, `end D's updates: ${end.status} ${JSON.stringify(end.body)}`);
    try {
        const at = `${R.baseUrl}/v1/federation/packages/${encodeURIComponent(shopOnR)}/attestation`, headers = await signedPackageHeaders(D!.storage, D!.config, shopOnR, R.nodeId, at);
        const read = await fetch(at, { headers });
        const body = await read.json() as any;
        assert(read.status === 403 && body.error?.code === 'UPDATES_ENDED', `the repository says the updates ended: ${read.status} ${JSON.stringify(body.error)}`);

        const deps = { storage: D!.storage, config: D!.config, peers: new Map() };
        const first = await refreshInstalledPackages(deps, { owner: 'dco' }, { notify: true });
        const shop = first.find(o => o.package.startsWith(`${SHOP}::`));
        assert(shop?.result === 'updates_ended' && shop.detail === UPDATES_ENDED_SENTENCE, `plain words for the owner: ${JSON.stringify(first)}`);
        await refreshInstalledPackages(deps, { owner: 'dco' }, { notify: true });
        const notes = (await D!.storage.listMemory(`dco@${D!.nodeId}`, { prefix: 'notif.' }))
            .filter(r => (r.value as { type?: string } | undefined)?.type === 'package_updates_ended');
        assert(notes.length === 1, `told once, not every night: ${notes.length}`);
    } finally {
        await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements/${D!.nodeId}`, {
            method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ updates_until: null }),
        });
    }
});

await test('A grant naming a known peer under another key is refused, and grants nothing', async () => {
    const r = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(vendorToken),
        body: JSON.stringify({ note: 'wrong key', node: { url: C.baseUrl, public_key: 'AAAAnotthekey' } }),
    });
    assert(r.status === 409 && r.body.error?.code === 'PEER_KEY_MISMATCH', `expected 409 PEER_KEY_MISMATCH: ${r.status} ${JSON.stringify(r.body)}`);
    const list = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements`, { headers: auth(vendorToken) });
    const cEnt = (list.body.data.entitlements as any[]).find((e) => e.nodeId === C.nodeId);
    assert(cEnt?.note === 'order 1', `C's grant is unchanged: ${JSON.stringify(cEnt)}`);
});

await test('A set naming the repository under another key than the linked peer is refused', async () => {
    const r = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ install_set: installSet({ repository: { node_id: R.nodeId, url: R.baseUrl, public_key: 'AAAAnotthekey' } }), dry_run: true }),
    });
    assert(r.status === 409 && r.body.error?.code === 'PEER_KEY_MISMATCH', `expected 409 PEER_KEY_MISMATCH: ${r.status} ${JSON.stringify(r.body)}`);
});

// A new peer's key is an Ed25519 public key (audit 2026-11 L056). The card stub answers with the very
// key it is given, as a node run by whoever names it would, so the card check alone lets it through.
// The uses on the same paths with a generated key are Phase 7 (the repository an install set links),
// the grants to newNode and the seller registered below (a grant and a seller), and the linked
// repository of the package-sales test below (a sale repository).
const SMALL_ORDER_KEY = Buffer.from([1, ...new Array(31).fill(0)]).toString('base64');
const UNUSABLE_KEYS: Array<[string, string]> = [['not a key', 'deadbeef1234567890abcdef'], ['small-order', SMALL_ORDER_KEY]];
async function keyCard(nodeId: string, publicKey: string): Promise<{ url: string; close: () => void }> {
    const s = createHttpServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, data: { node_id: nodeId, public_key: publicKey } })); });
    const port = await new Promise<number>(r => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
    return { url: `http://127.0.0.1:${port}`, close: () => { s.closeAllConnections(); s.close(); } };
}
const hasPeer = async (node: NodeState, token: string, nodeId: string) => {
    const r = await node.json('/v1/federation/peers', { headers: auth(token) });
    return (r.body.data?.peers ?? []).some((p: any) => p.node_id === nodeId) || (r.body.data?.pending_registrations ?? []).some((p: any) => p.node_id === nodeId);
};

/** Runs `each` once per unusable key, against a card stub that publishes that key under its own node id. */
async function withUnusableKeys(path: string, each: (label: string, key: string, nodeId: string, url: string) => Promise<void>): Promise<void> {
    for (const [label, key] of UNUSABLE_KEYS) {
        const nodeId = `aimeat-test-001-bad${path}${label.replace(/\W+/g, '')}${ts}`;
        const card = await keyCard(nodeId, key);
        try { await each(label, key, nodeId, card.url); } finally { card.close(); }
    }
}

await test('REFUSED: an install set naming a new repository under such a key is 400 INVALID_PEER_KEY', async () => {
    await withUnusableKeys('set', async (label, key, nodeId, url) => {
        const set = await C.json('/v1/install-sets/apply', {
            method: 'POST', headers: auth(opsToken),
            body: JSON.stringify({ install_set: installSet({ bundle: { group_id: setupOnR, node_id: nodeId }, repository: { node_id: nodeId, url, public_key: key } }), dry_run: true }),
        });
        assert(set.status === 400 && set.body.error?.code === 'INVALID_PEER_KEY', `${label}: ${set.status} ${JSON.stringify(set.body.error)}`);
        assert(!(await hasPeer(C, opsToken, nodeId)), `${label}: no peer for ${nodeId}`);
    });
});

await test('REFUSED: a sale naming a new repository under such a key is 400 INVALID_PEER_KEY and links nothing', async () => {
    await withUnusableKeys('sale', async (label, key, nodeId, url) => {
        const sale = await C.json(`/v1/package-sales/config-needs?repository=${encodeURIComponent(nodeId)}&group_id=${encodeURIComponent(setupOnR)}&repository_url=${encodeURIComponent(url)}&repository_public_key=${encodeURIComponent(key)}`, { headers: auth(opsToken) });
        assert(sale.status === 400 && sale.body.error?.code === 'INVALID_PEER_KEY', `${label}: ${sale.status} ${JSON.stringify(sale.body.error)}`);
        assert(!(await hasPeer(C, opsToken, nodeId)), `${label}: no peer and no pending registration for ${nodeId}`);
    });
});

await test('REFUSED: a grant naming a new node under such a key is 400 INVALID_PEER_KEY, with no peer, no pending registration and no grant', async () => {
    await withUnusableKeys('grant', async (label, key, nodeId, url) => {
        const grant = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements/${nodeId}`, {
            method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ note: 'bad key', node: { url, public_key: key } }),
        });
        assert(grant.status === 400 && grant.body.error?.code === 'INVALID_PEER_KEY', `${label}: ${grant.status} ${JSON.stringify(grant.body.error)}`);
        assert(!(await hasPeer(R, vendorToken, nodeId)), `${label}: no peer and no pending registration for ${nodeId}`);
        const ents = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements`, { headers: auth(vendorToken) });
        assert(!(ents.body.data.entitlements as any[]).some((e) => e.nodeId === nodeId), `${label}: no grant was made`);
    });
});

await test('REFUSED: naming a new seller under such a key is 400 INVALID_PEER_KEY and registers no peer', async () => {
    await withUnusableKeys('seller', async (label, key, nodeId, url) => {
        const seller = await R.json(`/v1/package-sellers/${nodeId}`, {
            method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ node: { url, public_key: key } }),
        });
        assert(seller.status === 400 && seller.body.error?.code === 'INVALID_PEER_KEY', `${label}: ${seller.status} ${JSON.stringify(seller.body.error)}`);
        assert(!(await hasPeer(R, vendorToken, nodeId)), `${label}: no peer for ${nodeId}`);
    });
});

await test('A set naming a new repository under a generated key passes the key check and reaches the bundle step', async () => {
    // The dry run links a copy of the peers only. The card stub is no repository, so the plan stops
    // at the bundle; the key was taken.
    const k = await generateKeyPair();
    const nodeId = `aimeat-test-001-goodkey${ts}`;
    const card = await keyCard(nodeId, k.publicKey);
    try {
        const r = await C.json('/v1/install-sets/apply', {
            method: 'POST', headers: auth(opsToken),
            body: JSON.stringify({ install_set: installSet({ bundle: { group_id: setupOnR, node_id: nodeId }, repository: { node_id: nodeId, url: card.url, public_key: k.publicKey } }), dry_run: true }),
        });
        assert(r.body.error?.code === 'BUNDLE_UNAVAILABLE', `the plan passes the repository link: ${r.status} ${JSON.stringify(r.body.error)}`);
        assert(!(await hasPeer(C, opsToken, nodeId)), 'a dry run writes no peer');
    } finally { card.close(); }
});

await test('A set naming this node itself as the repository is refused (SELF_NODE_ID), though its own card answers', async () => {
    const card = await C.json('/.well-known/aimeat');
    const r = await C.json('/v1/install-sets/apply', {
        method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ install_set: installSet({ bundle: { group_id: setupOnR, node_id: C.nodeId }, repository: { node_id: C.nodeId, url: C.baseUrl, public_key: card.body.data.public_key } }), dry_run: true }),
    });
    assert(r.status === 400 && r.body.error?.code === 'SELF_NODE_ID', `expected 400 SELF_NODE_ID: ${r.status} ${JSON.stringify(r.body)}`);
    const peers = await C.json('/v1/federation/peers', { headers: auth(opsToken) });
    assert(!(peers.body.data?.peers ?? []).some((p: any) => p.node_id === C.nodeId), 'no peer under this node\'s own id');
});

console.log('\nPhase 8 — Selling node to node, with no token');

const newNode = `aimeat-test-001-sold${ts}`;
let newNodeKey = '';
await test('Before R\'s author names C a seller, C\'s signed sale is refused, and C\'s agent without operator:admin cannot even ask', async () => {
    newNodeKey = (await generateKeyPair()).publicKey;
    const r = await C.json('/v1/package-sales/entitlements', {
        method: 'PUT', headers: auth(opsToken),
        body: JSON.stringify({ repository: R.nodeId, group_id: setupOnR, node_id: newNode, node: { url: 'http://127.0.0.1:28799', public_key: newNodeKey } }),
    });
    assert(r.status === 403 && r.body.error?.code === 'NOT_A_SELLER', `expected 403 NOT_A_SELLER: ${r.status} ${JSON.stringify(r.body)}`);
    const helper = await registerAgent(C, opsToken, `ops${ts}`, 'shopbot', 'interactive', ['*']);
    const q = await C.json(`/v1/package-sales/config-needs?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(setupOnR)}`, { headers: auth(helper) });
    assert(q.status === 403, `an agent without operator:admin is refused: ${q.status} ${JSON.stringify(q.body)}`);
});

await test('R\'s author names C a seller; C then reads the bundle\'s questions and grants a new node, signed by C\'s own key', async () => {
    const s = await R.json(`/v1/package-sellers/${C.nodeId}`, { method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ note: 'the shop' }) });
    assert(s.status === 200 && s.body.data.seller.nodeId === C.nodeId, `seller: ${s.status} ${JSON.stringify(s.body)}`);
    const q = await C.json(`/v1/package-sales/config-needs?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(setupOnR)}`, { headers: auth(opsToken) });
    assert(q.status === 200 && (q.body.data.questions as any[]).some((x) => x.field === 'shop_name' && x.required), `questions: ${q.status} ${JSON.stringify(q.body)}`);
    // The link parameters of the questions call are read: the right address and key pass, a wrong key is refused.
    const rKey = (await R.json('/.well-known/aimeat')).body.data.public_key as string;
    const linked = await C.json(`/v1/package-sales/config-needs?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(setupOnR)}&repository_url=${encodeURIComponent(R.baseUrl)}&repository_public_key=${encodeURIComponent(rKey)}`, { headers: auth(opsToken) });
    assert(linked.status === 200, `questions with the link: ${linked.status} ${JSON.stringify(linked.body)}`);
    const wrongKey = await C.json(`/v1/package-sales/config-needs?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(setupOnR)}&repository_url=${encodeURIComponent(R.baseUrl)}&repository_public_key=AAAAnotthekey`, { headers: auth(opsToken) });
    assert(wrongKey.status === 409 && wrongKey.body.error?.code === 'PEER_KEY_MISMATCH', `a wrong repository key is refused: ${wrongKey.status} ${JSON.stringify(wrongKey.body)}`);
    const g = await C.json('/v1/package-sales/entitlements', {
        method: 'PUT', headers: auth(opsToken),
        body: JSON.stringify({ repository: R.nodeId, group_id: setupOnR, node_id: newNode, node: { url: 'http://127.0.0.1:28799', public_key: newNodeKey }, note: 'order 3' }),
    });
    // Nothing answers at that address, so the sale stands and the node becomes a peer on its first
    // signed request (e2e-peer-registration-proof.ts covers that request).
    assert(g.status === 200 && g.body.data.peer_registered === false && g.body.data.peer_pending === true, `grant: ${g.status} ${JSON.stringify(g.body)}`);
    const list = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements`, { headers: auth(vendorToken) });
    const e = (list.body.data.entitlements as any[]).find((x) => x.nodeId === newNode);
    assert(e?.updatesUntil === null && String(e?.note).startsWith(`sold by ${C.nodeId}`), `the grant on R: ${JSON.stringify(e)}`);
});

await test('A seller cannot revoke, reset or shorten a grant the author made, and may extend it to a later date as a new sale', async () => {
    // C.nodeId holds the author's own grant ("order 1"). Before 2026-10-02 any seller of the author
    // could end or revoke it (package sale design, phase 1; incident a-seller-node-can-change-or-revoke).
    const sale = (body: Record<string, unknown>) => C.json('/v1/package-sales/entitlements', {
        method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: setupOnR, node_id: C.nodeId, ...body }),
    });
    const del = await C.json(`/v1/package-sales/entitlements?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(setupOnR)}&node_id=${encodeURIComponent(C.nodeId)}`, {
        method: 'DELETE', headers: auth(opsToken),
    });
    assert(del.status === 403 && del.body.error?.code === 'NOT_YOUR_GRANT', `revoke refused: ${del.status} ${JSON.stringify(del.body)}`);
    const channel = await sale({ channel: 'beta' });
    assert(channel.status === 403 && channel.body.error?.code === 'NOT_YOUR_GRANT', `a change without a later date refused: ${channel.status} ${JSON.stringify(channel.body)}`);
    const later = new Date(Date.now() + 30 * 86400_000).toISOString();
    const set = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ updates_until: later }),
    });
    assert(set.status === 200 && set.body.data.entitlement.updatesUntil === later, `the author sets a date: ${set.status} ${JSON.stringify(set.body)}`);
    const shorter = await sale({ updates_until: new Date(Date.now() + 86400_000).toISOString() });
    assert(shorter.status === 403 && shorter.body.error?.code === 'NOT_YOUR_GRANT', `an earlier date refused: ${shorter.status} ${JSON.stringify(shorter.body)}`);
    const longer = new Date(Date.now() + 60 * 86400_000).toISOString();
    const extend = await sale({ updates_until: longer });
    assert(extend.status === 200 && extend.body.data.entitlement.updatesUntil === longer && extend.body.data.entitlement.soldBy === C.nodeId,
        `a later date is a new sale by C: ${extend.status} ${JSON.stringify(extend.body)}`);
    // The author changes any grant: back to updates that run on, for the phases that follow.
    const back = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ updates_until: null, note: 'order 1' }),
    });
    assert(back.status === 200 && back.body.data.entitlement.updatesUntil === null, `the author decides: ${back.status} ${JSON.stringify(back.body)}`);
});

await test('C ends the new node\'s updates and then revokes it, both signed', async () => {
    const until = new Date().toISOString();
    const end = await C.json('/v1/package-sales/entitlements', {
        method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: setupOnR, node_id: newNode, updates_until: until }),
    });
    assert(end.status === 200 && end.body.data.entitlement.updatesUntil === until, `end: ${end.status} ${JSON.stringify(end.body)}`);
    const del = await C.json(`/v1/package-sales/entitlements?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(setupOnR)}&node_id=${encodeURIComponent(newNode)}`, {
        method: 'DELETE', headers: auth(opsToken),
    });
    assert(del.status === 200 && del.body.data.revoked === true, `revoke: ${del.status} ${JSON.stringify(del.body)}`);
    const list = await R.json(`/v1/packages/${encodeURIComponent(setupOnR)}/entitlements`, { headers: auth(vendorToken) });
    assert(!(list.body.data.entitlements as any[]).some((x) => x.nodeId === newNode), 'the grant is gone');
});

await test('A seller\'s signature taken for reading the questions does not grant anything when replayed', async () => {
    // A seller node whose key this test holds, so its signatures can be made and replayed.
    const seller = await generateKeyPair();
    const sellerId = `aimeat-test-001-seller${ts}`;
    // Its card, which R reads before it registers the seller.
    const card = createHttpServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { node_id: sellerId, public_key: seller.publicKey } }));
    });
    const cardPort = await new Promise<number>(r => card.listen(0, '127.0.0.1', () => r((card.address() as AddressInfo).port)));
    const add = await R.json(`/v1/package-sellers/${sellerId}`, {
        method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ node: { url: `http://127.0.0.1:${cardPort}`, public_key: seller.publicKey } }),
    });
    card.closeAllConnections(); card.close();
    assert(add.status === 200 && add.body.data.peer_registered === true, `add seller: ${add.status} ${JSON.stringify(add.body)}`);
    const path = `/v1/federation/package-sales/${encodeURIComponent(setupOnR)}/config-needs`;
    const timestamp = new Date().toISOString();
    const digest = createHash('sha256').update('{}').digest('hex');
    // Since secaudit 2026-10 (PKG-10) the message names the repository it is for and a one-time nonce.
    const nonce = randomBytes(16).toString('hex');
    const signature = await sign(seller.privateKey, JSON.stringify({ source_node: sellerId, timestamp, purpose: 'package-sale', method: 'GET', path, body_sha256: digest, audience: R.nodeId, nonce }));
    const headers = { 'x-source-node': sellerId, 'x-timestamp': timestamp, 'x-audience': R.nodeId, 'x-nonce': nonce, 'x-signature': signature };
    const read = await R.json(path, { headers });
    assert(read.status === 200, `the signed read works: ${read.status} ${JSON.stringify(read.body)}`);
    const again = await R.json(path, { headers });
    assert(again.status === 401 && again.body.error?.code === 'REPLAYED', `the same signed read a second time is refused: ${again.status} ${JSON.stringify(again.body)}`);
    // The same request without the audience and nonce, as an older node would send it.
    const oldSig = await sign(seller.privateKey, JSON.stringify({ source_node: sellerId, timestamp, purpose: 'package-sale', method: 'GET', path, body_sha256: digest }));
    const old = await R.json(path, { headers: { 'x-source-node': sellerId, 'x-timestamp': timestamp, 'x-signature': oldSig } });
    assert(old.status === 401, `a request that names no audience is refused: ${old.status} ${JSON.stringify(old.body)}`);
    const replay = await R.json(`/v1/federation/package-sales/${encodeURIComponent(setupOnR)}/entitlements/${sellerId}`, {
        method: 'PUT', headers, body: JSON.stringify({ note: 'replayed' }),
    });
    assert(replay.status === 401, `the replay as a grant is refused: ${replay.status} ${JSON.stringify(replay.body)}`);
});

console.log('\nCleanup');
try { unlinkSync(setFile); } catch { /* already gone */ }
// Close and exit without awaiting: C fetched R over keep-alive (see e2e-federation-packages.ts).
try { R!.server.close(); C!.server.close(); D?.server.close(); } catch { /* the process is going away regardless */ }

console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
await new Promise<void>(r => process.stdout.write('', r));
process.exit(failed > 0 ? 1 : 0);
