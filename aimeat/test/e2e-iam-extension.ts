/**
 * @file e2e-iam-extension.ts
 * @description E2E for the EVOLVED aimeat-iam extension (P5 slice 2): installs the ACTUAL package
 *   extension (under a unique name) and verifies the level + command evolution is backward-compatible.
 *   Legacy check{permission} is unchanged; admin seeds BBS ordinal levels (admin:0/editor:10/viewer:20)
 *   + an empty command manifest; setCommands + check{command} resolves a command's required capability,
 *   mutation tier, level, and needsConfirmation; a viewer is denied an irreversible '*' command that the
 *   admin role may run. Proves the extension now runs on the shared level/capability model.
 * @version-history
 *   v1.0.0 — 2026-07-02 — Initial: level + command evolution + backward-compat, against the real package.
 *   v1.1.0 — 2026-07-29 — Add a second owner and point it at the admin surface: the in-script
 *            `isOwner` check is the ONLY gate there (the route is requireAuth() only), and batch 01
 *            mutation I2 deleted it with the suite still 7/7 green.
 *   v1.2.0 — 2026-09-13 — Test 11: an admin op with a missing or misnamed field refuses by name and
 *            writes nothing, while the shared panel's { ghii, role, owner, note } shape still assigns.
 *   v1.3.0 — 2026-10-01 — Tests 12 and 13 (audit 2026-10-01, defect A): on an UNCLAIMED install a
 *            different owner and that owner's agent are refused claim and every admin op and do not
 *            become owner; the installer, or the installer's own agent, claims as before.
 *   v1.5.0 — 2026-10-27 — Test 14: a row for another node's GHII does not resolve for the local
 *            account of the same local part; rows by bare name and owner@this-node still do
 *            (secaudit2026oct26).
 *   v1.4.0 — 2026-10-12 — The agents hold ext:invoke as well, the word node 4.0.0 asks on the
 *            extension action route (REST scope gates): there the agent tests were refused at the
 *            route, and the stranger-agent refusals of tests 8 and 12 passed on that refusal.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=iam-extension

import { aimeatIamPackage } from '../src/data/aimeat-iam-package.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

import { ownerSignIn } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
async function setupOwner(label: string) {
    const name = `iamext${label}${Date.now()}`;
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'IAM Ext', password: 'IamExt1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) {
        await new Promise(r => setTimeout(r, 1500));
        reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'IAM Ext', password: 'IamExt1234' }) });
    }
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'IamExt1234');
    return { name, token: tok.body.data.token as string };
}
const authH = (t: string) => ({ Authorization: `Bearer ${t}` });

/**
 * Connect an agent for `ownerName` via device authorization and return its token + full GAII. It
 * holds ext:invoke, the word POST /v1/ext/:name/:action asks from 4.0.0, so a refusal the tests
 * assert comes from the extension's own role check and never from the action route.
 */
async function setupAgent(agentName: string, ownerName: string, ownerToken: string, scopes: string[] = ['memory:read', 'memory:write', 'ext:invoke']) {
    const da = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: agentName, owner: ownerName }) });
    assert(da.status === 200, `device-authorize ${da.status}: ${JSON.stringify(da.body)}`);
    const v = await json('/v1/agents/verify', { method: 'POST', body: JSON.stringify({ user_code: da.body.data.user_code, action: 'approve', scopes, owner_token: ownerToken }) });
    assert(v.status === 200, `verify ${v.status}: ${JSON.stringify(v.body.error ?? v.body)}`);
    const t = await json('/v1/agents/device-token', { method: 'POST', body: JSON.stringify({ device_code: da.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
    assert(t.status === 200, `device-token ${t.status}: ${JSON.stringify(t.body)}`);
    return { token: t.body.token as string, gaii: t.body.gaii as string };
}

// The evolved extension, extracted from the real package under a unique name (avoids collisions + re-runnable).
const EXT = `iamx${Date.now()}`;
const extComponent = aimeatIamPackage().components.find(c => c.type === 'extension')!;
const extDef = JSON.parse(extComponent.content) as { manifest: string; scripts: Record<string, string> };
const manifest = extDef.manifest.replace('name: iam', `name: ${EXT}`);
const scripts = extDef.scripts;

console.log('\n=== AIMEAT aimeat-iam Extension Evolution E2E ===\n');

let A: Awaited<ReturnType<typeof setupOwner>>;
let B: Awaited<ReturnType<typeof setupOwner>>;
let aGaii = '';
const admin = (op: string, extra: Record<string, unknown> = {}) =>
    json(`/v1/ext/${EXT}/admin`, { method: 'POST', headers: authH(A.token), body: JSON.stringify({ op, ...extra }) });
const check = (input: Record<string, unknown>) =>
    json(`/v1/ext/${EXT}/check`, { method: 'POST', headers: authH(A.token), body: JSON.stringify(input) });
const data = (r: { body: any }) => (r.body && r.body.data !== undefined ? r.body.data : r.body);

await test('Setup owner A', async () => { A = await setupOwner('a'); });

await test('Install + activate the evolved iam extension', async () => {
    const inst = await json('/v1/extensions', { method: 'POST', headers: authH(A.token), body: JSON.stringify({ manifest, scripts }) });
    assert(inst.status === 200 || inst.status === 201, `install ${inst.status}: ${JSON.stringify(inst.body.error || inst.body)}`);
    const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: authH(A.token), body: '{}' });
    assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body.error || act.body)}`);
});

/**
 * The package declares a JSON Schema for both actions, and for a long time none of it survived
 * installation: the manifest said `input_schema:` while the parser reads `input:`, so every install
 * advertised check and admin with `{}` and an agent had no way to learn the gate's shape. Nothing
 * failed loudly, because a dropped schema looks exactly like an action that never had one. Assert
 * the schemas ARRIVE, not merely that the install returned 200.
 */
await test('Install carries the declared action schemas through the manifest parse', async () => {
    const det = await json(`/v1/extensions/${EXT}`, { headers: authH(A.token) });
    assert(det.status === 200, `detail ${det.status}`);
    // This route serializes camelCase while the MCP twin serializes snake_case, so read either
    // rather than pinning the test to one surface's spelling.
    type Action = { id: string; inputSchema?: Record<string, unknown>; input_schema?: Record<string, unknown>;
                    outputSchema?: Record<string, unknown>; output_schema?: Record<string, unknown> };
    const actions: Action[] = (det.body.data.extension ?? det.body.data).actions;
    const inOf = (a: Action) => a.inputSchema ?? a.input_schema;
    const outOf = (a: Action) => a.outputSchema ?? a.output_schema;
    for (const id of ['check', 'admin']) {
        const a = actions.find(x => x.id === id);
        assert(!!a, `action ${id} is installed`);
        const inProps = (inOf(a!)?.properties ?? {}) as Record<string, unknown>;
        const outProps = (outOf(a!)?.properties ?? {}) as Record<string, unknown>;
        assert(Object.keys(inProps).length > 0, `${id} input schema survived the parse: ${JSON.stringify(inOf(a!))}`);
        assert(Object.keys(outProps).length > 0, `${id} output schema survived the parse: ${JSON.stringify(outOf(a!))}`);
    }
    const props = inOf(actions.find(x => x.id === 'check')!)!.properties as Record<string, unknown>;
    assert(!!props.permission && !!props.command, `check declares both modes: ${JSON.stringify(props)}`);
});

await test('1. claim + getState seed BBS levels + an empty command manifest', async () => {
    aGaii = data(await admin('claim')).ownerGhii;
    assert(!!aGaii, 'claim returned an ownerGhii');
    const s = data(await admin('getState'));
    assert(sameJson(s.levels, { admin: 0, editor: 10, viewer: 20 }), `levels: ${JSON.stringify(s.levels)}`);
    assert(Array.isArray(s.commands) && s.commands.length === 0, `commands: ${JSON.stringify(s.commands)}`);
});

await test('2. legacy check{permission} is unchanged (backward-compatible)', async () => {
    await admin('assign', { ghii: aGaii, role: 'viewer' });
    const read = data(await check({ permission: 'read' }));
    assert(read.allowed === true && read.role === 'viewer', `read: ${JSON.stringify(read)}`);
    const del = data(await check({ permission: 'delete' }));
    assert(del.allowed === false, `delete: ${JSON.stringify(del)}`);
});

await test('3. setCommands + check{command} resolves capability + tier + level (viewer)', async () => {
    await admin('setCommands', { commands: [
        { id: 'list', description: 'List items', capability: 'read', tier: 'read' },
        { id: 'purge', description: 'Delete everything', capability: '*', tier: 'irreversible' },
    ] });
    const list = data(await check({ command: 'list' }));
    assert(list.allowed === true && list.tier === 'read' && list.needsConfirmation === false && list.level === 20, `list: ${JSON.stringify(list)}`);
    const purge = data(await check({ command: 'purge' }));
    assert(purge.allowed === false && purge.tier === 'irreversible', `purge(viewer): ${JSON.stringify(purge)}`);
});

await test('4. the admin role runs the irreversible command with needsConfirmation + level 0', async () => {
    await admin('assign', { ghii: aGaii, role: 'admin' });
    const purge = data(await check({ command: 'purge' }));
    assert(purge.allowed === true && purge.needsConfirmation === true && purge.level === 0, `purge(admin): ${JSON.stringify(purge)}`);
});

await test('5. an unknown command is denied with an error', async () => {
    const u = data(await check({ command: 'nope' }));
    assert(u.allowed === false && /unknown/.test(u.error || ''), `unknown: ${JSON.stringify(u)}`);
});

await test('6. a DIFFERENT authenticated owner CANNOT drive the admin surface', async () => {
    // /v1/ext/:name/:actionId is requireAuth() only, so the in-script `isOwner` check is the ONLY
    // gate on setConfig/setRoles/setLevels/setCommands/assign. Any authenticated caller who gets
    // past it owns the app's whole permission model.
    B = await setupOwner('b');
    const bGhii = `${B.name}@${NODE_ID}`;
    const asB = (op: string, extra: Record<string, unknown> = {}) =>
        json(`/v1/ext/${EXT}/admin`, { method: 'POST', headers: authH(B.token), body: JSON.stringify({ op, ...extra }) });

    const st = data(await asB('getState'));
    assert(st.isOwner === false, `B must not be the extension owner: ${JSON.stringify(st.isOwner)}`);
    assert(st.ownerGhii === aGaii, `the extension owner must still be A: ${JSON.stringify(st.ownerGhii)}`);

    const ops: [string, Record<string, unknown>][] = [
        ['setConfig', { config: { defaultRole: 'admin' } }],
        ['setRoles', { roles: { admin: ['*'], viewer: ['*'] } }],
        ['setLevels', { levels: { admin: 0, editor: 0, viewer: 0 } }],
        ['setCommands', { commands: [{ id: 'pwn', description: 'pwn', capability: 'read', tier: 'read' }] }],
        ['assign', { ghii: bGhii, role: 'admin' }],
        ['revoke', { ghii: aGaii }],
    ];
    for (const [op, extra] of ops) {
        const r = data(await asB(op, extra));
        assert(r.ok === false && /forbidden/.test(r.error || ''), `${op} by a non-owner must be refused, got ${JSON.stringify(r)}`);
    }

    // …and the case the comment above makes dangerous: NO caller at all. `isOwner` is computed by
    // comparing the caller's gaii to the extension's owner, so the whole admin surface rests on
    // there BEING a caller. If the door ever let an anonymous request through, the comparison would
    // be made against nothing — and every refusal proven above would have been proven against the
    // one principal the check can see. This is the only assertion in the suite that tests the door
    // rather than the script behind it.
    const noone = await json(`/v1/ext/${EXT}/admin`, { method: 'POST', body: JSON.stringify({ op: 'getState' }) });
    assert(noone.status === 401 || noone.status === 403,
        `the admin action answered a caller with no token at all: ${noone.status} ${JSON.stringify(noone.body?.data ?? noone.body?.error)}`);

    // The refusals were real: none of what B tried to write landed.
    const after = data(await admin('getState'));
    assert(sameJson(after.levels, { admin: 0, editor: 10, viewer: 20 }), `levels must be untouched: ${JSON.stringify(after.levels)}`);
    assert(after.roles.viewer.length === 1 && after.roles.viewer[0] === 'read', `viewer role must be untouched: ${JSON.stringify(after.roles.viewer)}`);
    assert(after.commands.every((c: any) => c.id !== 'pwn'), `command manifest must be untouched: ${JSON.stringify(after.commands)}`);
    assert(after.assignments[bGhii] === undefined, `B must not have assigned itself a role: ${JSON.stringify(after.assignments)}`);
    assert(after.assignments[aGaii] === 'admin', `A's own assignment must survive B's revoke: ${JSON.stringify(after.assignments)}`);
});

/**
 * The reason three of the six iam-family extensions on this node exist: a role used to be keyed to
 * the ACTING identity, so an approved member who worked through an agent matched no row and fell to
 * the default role. In a members-only app that is the guest tier, and nothing reports it: from the
 * agent's side the app simply does not offer those tools.
 */
await test('7. a member\'s AGENT inherits the member\'s role (owner-keyed by default)', async () => {
    const agent = await setupAgent('helper', A.name, A.token);
    assert(agent.gaii.includes('#'), `an agent gaii carries '#': ${agent.gaii}`);
    assert(agent.gaii !== aGaii, `the agent identity differs from the human's: ${agent.gaii}`);

    const asAgent = (input: Record<string, unknown>) =>
        json(`/v1/ext/${EXT}/check`, { method: 'POST', headers: authH(agent.token), body: JSON.stringify(input) });

    // A holds 'admin' from test 4, assigned under A's own GHII. The agent has NO row of its own.
    const r = data(await asAgent({ permission: 'read' }));
    assert(r.allowed === true, `the agent must inherit its human's access: ${JSON.stringify(r)}`);
    assert(r.role === 'admin', `the agent resolves to the human's role: ${JSON.stringify(r)}`);
    assert(r.via === 'owner', `and it must resolve VIA THE OWNER, not by an agent row: ${JSON.stringify(r)}`);

    // The irreversible command still asks for confirmation when an agent is the caller.
    const purge = data(await asAgent({ command: 'purge' }));
    assert(purge.allowed === true && purge.needsConfirmation === true, `purge via agent: ${JSON.stringify(purge)}`);

    // One revoke on the PERSON takes the right from every agent they have.
    await admin('revoke', { ghii: aGaii });
    const after = data(await asAgent({ permission: 'read' }));
    assert(after.role === 'viewer' && after.via === 'none',
        `revoking the person must drop their agents to the default role: ${JSON.stringify(after)}`);
    await admin('assign', { ghii: aGaii, role: 'admin' });
});

/**
 * Comparing the caller's gaii against config.ownerGhii refused the OWNER'S OWN agent, so an owner
 * could not manage members from an AI chat at all. Administration is gated by capability instead:
 * the agent inherits '*' from its human and gets in, while a stranger's agent does not.
 */
await test('8. the owner administers through their own agent, a stranger\'s agent does not', async () => {
    const mine = await setupAgent('admin-hand', A.name, A.token);
    const theirs = await setupAgent('intruder', B.name, B.token);
    const adminAs = (token: string, op: string, extra: Record<string, unknown> = {}) =>
        json(`/v1/ext/${EXT}/admin`, { method: 'POST', headers: authH(token), body: JSON.stringify({ op, ...extra }) });

    const ok = data(await adminAs(mine.token, 'getState'));
    assert(ok.isOwner === true, `the owner's own agent must administer: ${JSON.stringify(ok.isOwner)}`);
    assert(Object.keys(ok.assignments || {}).length > 0, `and it must see the roster: ${JSON.stringify(ok.assignments)}`);

    const no = data(await adminAs(theirs.token, 'getState'));
    assert(no.isOwner === false, `another owner's agent must NOT administer: ${JSON.stringify(no.isOwner)}`);
    assert(Object.keys(no.assignments || {}).length === 0, `and must not see the roster: ${JSON.stringify(no.assignments)}`);

    const w = data(await adminAs(theirs.token, 'assign', { ghii: `${B.name}@${NODE_ID}`, role: 'admin' }));
    assert(w.ok === false && /forbidden/.test(w.error || ''), `a stranger's agent must not write: ${JSON.stringify(w)}`);
});

/** An ext: namespace is world-readable by default, so a roster written the plain way is served to
 *  anyone who asks for the key. The roster and config must be private; the capability vocabulary
 *  is product configuration and stays public. */
await test('9. the roster is NOT readable without a token, the capability vocabulary still is', async () => {
    const anon = (key: string) => json(`/v1/memory/ext:${EXT}/${key}`);

    for (const key of ['iam.assignments', 'iam.config']) {
        const r = await anon(key);
        assert(r.status !== 200, `${key} must not be world-readable, got ${r.status}: ${JSON.stringify(r.body.data)}`);
    }
    const roles = await anon('iam.roles');
    assert(roles.status === 200, `iam.roles stays public (no personal data): ${roles.status}`);
});


/**
 * The third value of the keying axis. `owner` and `both` were proven in production; `gaii` never was,
 * and an axis with an untested arm is an axis with an untested arm however confident the other two
 * make you. It exists for the case where an agent must NOT inherit its human's access — a shared
 * machine account, a narrow bot — so the thing to prove is precisely that inheritance stops.
 */
await test('10. subject=gaii: an agent is enrolled on its OWN, and inherits nothing', async () => {
    const agent = await setupAgent('solo', A.name, A.token);
    // A holds admin from earlier. Under `owner` (and `both`) that reaches the agent; under `gaii` it must not.
    const asAgent = (input: Record<string, unknown>) =>
        json(`/v1/ext/${EXT}/check`, { method: 'POST', headers: authH(agent.token), body: JSON.stringify(input) });

    const inherited = data(await asAgent({ permission: 'read' }));
    assert(inherited.allowed === true && inherited.via === 'owner',
        `before the switch the agent inherits, which is what makes the switch meaningful: ${JSON.stringify(inherited)}`);

    const sw = data(await admin('setSubject', { subject: 'gaii' }));
    assert(sw.subject === 'gaii', `switched: ${JSON.stringify(sw)}`);

    const alone = data(await asAgent({ permission: 'read' }));
    assert(alone.subject === 'gaii', `the answer says which axis decided it: ${JSON.stringify(alone)}`);
    assert(alone.via === 'none',
        `under gaii an agent must NOT resolve through its human: ${JSON.stringify(alone)}`);
    assert(alone.role === 'viewer',
        `it falls to the default role instead: ${JSON.stringify(alone)}`);

    // The human is unaffected: their own row is still theirs.
    const human = data(await check({ permission: 'read' }));
    assert(human.allowed === true && human.role === 'admin',
        `the person keeps what they hold: ${JSON.stringify(human)}`);

    // Enrolling the agent explicitly is how it gets in under this axis.
    await admin('assign', { ghii: agent.gaii, role: 'editor' });
    const enrolled = data(await asAgent({ permission: 'create' }));
    assert(enrolled.allowed === true && enrolled.role === 'editor' && enrolled.via === 'agent',
        `an explicitly enrolled agent holds its OWN role: ${JSON.stringify(enrolled)}`);

    // Put the axis back so later runs and any other assertion see the default.
    await admin('setSubject', { subject: 'owner' });
    const restored = data(await asAgent({ permission: 'read' }));
    assert(restored.via === 'owner', `switching back restores inheritance: ${JSON.stringify(restored)}`);
});

/**
 * Every admin write op used to skip a missing field and still answer ok:true with the state it
 * already had, so a parameter under the wrong name looked applied and governed nothing (appdev
 * pitfall iam/admin-ops-ignore-unknown-fields, 2026-09-13). Each must refuse, say what it takes,
 * name the field it did not read, and leave the stored state exactly as it was.
 */
await test('11. an admin op with a missing or misnamed field refuses by name and writes nothing', async () => {
    const before = data(await admin('getState'));
    assert(before.isOwner === true, `A administers: ${JSON.stringify(before.isOwner)}`);

    const asUser = data(await admin('assign', { user: 'bob', role: 'editor' }));
    assert(asUser.ok === false, `assign with user instead of ghii must refuse, got ${JSON.stringify(asUser)}`);
    assert(/ghii/.test(asUser.error || '') && /user/.test(asUser.error || ''),
        `the refusal names the field it needs and the one it did not read: ${JSON.stringify(asUser.error)}`);

    const cases: [string, Record<string, unknown>, RegExp][] = [
        ['assign', { ghii: `iam-probe-nobody@${NODE_ID}` }, /role/],
        ['revoke', { owner: A.name }, /ghii/],
        ['setConfig', { defaultRole: 'admin' }, /config/],
        ['setRoles', { roles: ['admin'] }, /roles/],
        ['setRoles', { roles: { viewer: 'read' } }, /viewer/],
        ['setLevels', {}, /levels/],
        ['setCommands', { commands: { id: 'x', capability: 'read' } }, /commands/],
        ['setSubject', { subject: 'person' }, /owner, gaii or both/],
    ];
    for (const [op, extra, names] of cases) {
        const r = data(await admin(op, extra));
        assert(r.ok === false, `${op} ${JSON.stringify(extra)} must refuse, got ${JSON.stringify(r)}`);
        assert(names.test(r.error || ''), `${op} refusal must say ${names}: ${JSON.stringify(r.error)}`);
    }

    // The proof is the stored state, not the answers above.
    const after = data(await admin('getState'));
    for (const field of ['assignments', 'roles', 'levels', 'commands', 'subject'] as const) {
        assert(sameJson(after[field], before[field]),
            `${field} must be untouched: before ${JSON.stringify(before[field])}, after ${JSON.stringify(after[field])}`);
    }
    assert(after.config.defaultRole === before.config.defaultRole, `defaultRole must be untouched: ${JSON.stringify(after.config)}`);

    // A field an op does not read is not a refusal on its own: the shared iam panel sends owner and
    // note beside ghii, and that shape must keep assigning.
    const bob = `iam-probe-bob@${NODE_ID}`;
    const panel = data(await admin('assign', { ghii: bob, role: 'editor', owner: bob, note: 'panel shape' }));
    assert(panel.ok === true && panel.assignments[bob] === 'editor', `the panel's assign shape still assigns: ${JSON.stringify(panel)}`);
    const gone = data(await admin('revoke', { ghii: bob }));
    assert(gone.ok === true && gone.removed === true && gone.assignments[bob] === undefined, `revoke removes: ${JSON.stringify(gone)}`);
    const again = data(await admin('revoke', { ghii: bob }));
    assert(again.ok === true && again.removed === false, `a revoke that matched no row says so: ${JSON.stringify(again)}`);
});

/** Install + activate a fresh copy of the package extension as `token`, unclaimed, under `name`. */
async function installFresh(name: string, token: string) {
    const m = extDef.manifest.replace('name: iam', `name: ${name}`);
    const inst = await json('/v1/extensions', { method: 'POST', headers: authH(token), body: JSON.stringify({ manifest: m, scripts }) });
    // POST /v1/extensions answers 201 for a new name (e2e-iam-generated-extension.ts D3 pins it).
    assert(inst.status === 201, `install ${name} ${inst.status}: ${JSON.stringify(inst.body.error || inst.body)}`);
    const act = await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: authH(token), body: '{}' });
    assert(act.status === 200, `activate ${name} ${act.status}: ${JSON.stringify(act.body.error || act.body)}`);
}
const adminOn = (name: string, token: string, op: string, extra: Record<string, unknown> = {}) =>
    json(`/v1/ext/${name}/admin`, { method: 'POST', headers: authH(token), body: JSON.stringify({ op, ...extra }) });

/**
 * Audit 2026-10-01, defect A. canAdmin opened with `!config.ownerGhii`, so before the owner first
 * opened the dashboard EVERY signed-in caller was admin of their install, and `claim` gave the
 * instance to whoever called first. On an unclaimed install, a different owner and that owner's
 * agent must be refused every admin op and must not become owner; the installer then claims as usual.
 */
await test('12. an UNCLAIMED install refuses a different owner: no claim, no admin, no roster', async () => {
    if (!B) B = await setupOwner('b');
    const EXT2 = `${EXT}u`;
    await installFresh(EXT2, A.token);
    const bGhii = `${B.name}@${NODE_ID}`;
    const asB = (op: string, extra: Record<string, unknown> = {}) => adminOn(EXT2, B.token, op, extra);

    const claim = data(await asB('claim'));
    assert(claim.ok === false && claim.isOwner === false && /forbidden/.test(claim.error || ''),
        `B's claim on A's unclaimed install must be refused: ${JSON.stringify(claim)}`);

    const st = data(await asB('getState'));
    assert(st.isOwner === false, `B must not administer an unclaimed install: ${JSON.stringify(st.isOwner)}`);
    assert(st.ownerGhii === null, `and B's claim must not have landed: ${JSON.stringify(st.ownerGhii)}`);
    assert(Object.keys(st.assignments || {}).length === 0, `B sees no roster: ${JSON.stringify(st.assignments)}`);

    const ops: [string, Record<string, unknown>][] = [
        ['setConfig', { config: { defaultRole: 'admin' } }],
        ['setRoles', { roles: { admin: ['*'], viewer: ['*'] } }],
        ['setSubject', { subject: 'gaii' }],
        ['assign', { ghii: bGhii, role: 'admin' }],
    ];
    for (const [op, extra] of ops) {
        const r = data(await asB(op, extra));
        assert(r.ok === false && /forbidden/.test(r.error || ''), `${op} by a non-installer on an unclaimed install must be refused, got ${JSON.stringify(r)}`);
    }

    // B's own agent is the same account as B, so it is refused the same way.
    const bAgent = await setupAgent('claimer', B.name, B.token);
    const agentClaim = data(await adminOn(EXT2, bAgent.token, 'claim'));
    assert(agentClaim.ok === false && agentClaim.isOwner === false,
        `another owner's agent must not claim either: ${JSON.stringify(agentClaim)}`);

    // The installer claims exactly as before, and nothing B tried landed.
    const mine = data(await adminOn(EXT2, A.token, 'claim'));
    assert(mine.ok === true && mine.isOwner === true && mine.ownerGhii === aGaii,
        `the installer claims its own install: ${JSON.stringify(mine)}`);
    const after = data(await adminOn(EXT2, A.token, 'getState'));
    assert(after.isOwner === true, `the installer administers: ${JSON.stringify(after.isOwner)}`);
    assert(after.assignments[bGhii] === undefined, `B assigned itself nothing: ${JSON.stringify(after.assignments)}`);
    assert(after.roles.viewer.length === 1 && after.roles.viewer[0] === 'read', `roles untouched: ${JSON.stringify(after.roles)}`);
    assert(after.config.defaultRole === 'viewer' && after.subject === 'owner', `config is what claim seeds: ${JSON.stringify(after.config)}`);

    // Once claimed, B is refused exactly as on any claimed install (test 6), and claim reports A.
    const late = data(await asB('claim'));
    assert(late.isOwner === false && late.ownerGhii === aGaii, `a late claim by B changes nothing: ${JSON.stringify(late)}`);
});

/** The installer's own agent counts as the installer (ctx.caller.owner is the account behind it). */
await test('13. the installer\'s own agent may claim an unclaimed install, and the human still administers', async () => {
    const EXT3 = `${EXT}g`;
    await installFresh(EXT3, A.token);
    const agent = await setupAgent('first-claim', A.name, A.token);
    const claim = data(await adminOn(EXT3, agent.token, 'claim'));
    assert(claim.ok === true && claim.isOwner === true && claim.ownerGhii === agent.gaii,
        `the owner's agent claims the owner's install: ${JSON.stringify(claim)}`);
    const human = data(await adminOn(EXT3, A.token, 'getState'));
    assert(human.isOwner === true, `the human owner administers an install their agent claimed: ${JSON.stringify(human.isOwner)}`);
});

/**
 * secaudit2026oct26: a row written for another node's GHII names that person, not the local account
 * that shares its local part. The row for B on this node keeps resolving, by bare name or by
 * owner@this-node.
 */
await test('14. a row for bob@other-node is not the local account bob; bob@this-node still is', async () => {
    const asB = (action: string, input: Record<string, unknown>) =>
        json(`/v1/ext/${EXT}/${action}`, { method: 'POST', headers: authH(B.token), body: JSON.stringify(input) });
    const remote = `${B.name}@some-other-node.example`;
    const set = data(await admin('assign', { ghii: remote, role: 'admin' }));
    assert(set.ok === true, `the owner assigns a remote GHII: ${JSON.stringify(set)}`);
    try {
        const r = data(await asB('check', { permission: 'edit' }));
        assert(r.via === 'none' && r.allowed === false, `the local namesake does not get the remote row: ${JSON.stringify(r)}`);
        const st = data(await asB('admin', { op: 'getState' }));
        assert(st.isOwner === false && Object.keys(st.assignments ?? {}).length === 0, `the local namesake does not administer or read the roster: ${JSON.stringify(st)}`);
        // Designed use: a row for B on THIS node resolves for B, written either way.
        for (const key of [`${B.name}@${NODE_ID}`, B.name]) {
            assert(data(await admin('assign', { ghii: key, role: 'editor' })).ok === true, `assign ${key}`);
            const mine = data(await asB('check', { permission: 'edit' }));
            assert(mine.role === 'editor' && mine.via === 'owner' && mine.allowed === true, `${key} resolves for B: ${JSON.stringify(mine)}`);
            await admin('revoke', { ghii: key });
        }
    } finally {
        await admin('revoke', { ghii: remote });
    }
});

console.log(`\naimeat-iam Extension Evolution E2E: ${passed} passed, ${failed} failed (${passed + failed} total)\n`);
if (failed > 0) process.exit(1);
