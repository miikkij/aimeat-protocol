/**
 * @file e2e-receivers-lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what happens to a receiver, and to an outside party, when the people and
 *   principals around it change (secaudit2026nov08 round 14). Owners A and B, an operator.
 *     Operator start: a receiver the owner paused, then the operator stopped, is paused again after the
 *       operator's start (403 PAUSED until the owner resumes); one waiting for the operator waits again;
 *       an active one stopped and started is active again (the designed use).
 *     Change waiting: where the operator approves, a change that gives an approved receiver more (a verb, a
 *       limit, another CSM version) waits for the operator and the receiver works as it was approved; the
 *       approval puts it in force, a refusal drops it, a replaced change is 409 CHANGE_REPLACED; a narrower
 *       setting, a name, an end date and a new key apply at once; elsewhere every change does.
 *     Deactivation: B's receiver key answers 403 ACCOUNT_DISABLED to a write, a read and a delete while
 *       B is deactivated, and writes again after the operator reactivates B. B's outside party key and
 *       party token answer 403 ACCOUNT_DISABLED the same way and read again after reactivation.
 *     Maker removed: an agent and an ecosystem app that made a receiver are deleted; the delete answer
 *       names the receiver (receivers_kept), the owner gets one notice, and the receiver keeps writing
 *       (developer ruling 3, 2026-11-08). An agent that made none answers count 0 and sends no notice.
 *     Key holder removed: an agent that changed the key of a receiver the owner made is deleted; the
 *       answer names the receiver, the owner gets one notice of its own kind, the list view names the
 *       agent in `key_holders`, and the receiver keeps writing.
 *     Erasure: the rows an erased account's receiver wrote into another owner's row space name the
 *       erasure's pseudonym, and a later account of the name with a receiver of the same name lists
 *       none of them; before the erasure the receiver reads its own row (the designed use).
 *     Place stop: while a lead holds the agents' work in an organism stopped, a webhook's row write and
 *       record write answer 409 PLACE_AGENTS_STOPPED and store nothing; the person writes in person, and
 *       after the lead starts the work both webhooks write again (the designed use).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=receivers-lifecycle
 * @version-history
 *   2026-12-25 — Change waiting (security review, decisions of portions 53 and 54).
 *   2026-12-13 — Place stop (F-2bbf6fb531, decided 2026-12-13): the webhook's writes decided as the owner
 *     in person and landed in a stopped place.
 *   v1.1.0 — 2026-11-08 — Key holder removed and Erasure (secaudit2026nov08b round 15:
 *     rotated-key-holder-not-surfaced, receiver-principal-not-pseudonymised).
 *   v1.0.0 — 2026-11-08 — Initial (secaudit2026nov08 round 14: start-drops-owner-pause,
 *     owner-deactivation-not-asked, maker-lifecycle-not-surfaced, older item O3).
 */
import { registerOwner, setupOperator, ownerToken } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string }
interface CallOpts { token?: string; auth?: string; body?: unknown; method?: string }
async function call(path: string, opts: CallOpts = {}): Promise<Answer> {
    const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
    const authorization = opts.auth ?? (opts.token ? `Bearer ${opts.token}` : undefined);
    const res = await fetch(BASE + path, {
        method,
        headers: {
            ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(authorization ? { Authorization: authorization } : {}),
        },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let body: Body = { _raw: text };
    try { body = JSON.parse(text) as Body; } catch { /* a non-JSON body stays raw */ }
    return { status: res.status, body, text };
}
const show = (r: Answer) => `${r.status} ${r.text.slice(0, 400)}`;
const codeOf = (r: Answer) => r.body?.error?.code;
const stamp = Date.now() % 10_000_000;

console.log('\n=== AIMEAT receivers lifecycle E2E ===\n');
let A = { name: '', token: '', ghii: '' }, B = { name: '', token: '', ghii: '', password: '' }, OP = { name: '', token: '' };

const send = (owner: string, name: string, key: string, body: unknown, method = 'POST') =>
    call(`/v1/receive/${owner}/${name}`, { token: key, method, ...(method === 'GET' || method === 'DELETE' ? {} : { body }) });
async function make(token: string, body: Body): Promise<{ receiver: Body; key: string }> {
    const r = await call('/v1/receivers', { token, body });
    assert(r.status === 201, `create ${body.name}: ${show(r)}`);
    return { receiver: r.body.data.receiver, key: r.body.data.key };
}
async function memoryVersion(token: string, key: string): Promise<number | null> {
    const r = await call(`/v1/memory/${encodeURIComponent(key)}`, { token });
    if (r.status === 404 || r.body?.data?.exists === false) return null;
    assert(r.status === 200, `read ${key}: ${show(r)}`);
    return r.body.data.version as number;
}
async function setMode(value: string): Promise<void> {
    const r = await call('/v1/admin/config', { token: OP.token, method: 'PUT', body: { changes: [{ path: 'visibility.receivers_mode', value }] } });
    assert(r.status === 200 && !(r.body.data?.errors ?? []).length, `receivers_mode ${value}: ${show(r)}`);
}
const notices = async (token: string): Promise<Body[]> => ((await call('/v1/notifications', { token })).body?.data?.notifications ?? []) as Body[];

await test('Setup: owners A and B and an operator', async () => {
    const a = await registerOwner(BASE, `rlca${stamp}`);
    const b = await registerOwner(BASE, `rlcb${stamp}`);
    const op = await setupOperator(BASE, ADMIN_PW, `rlcop${stamp}`);
    A = { name: a.name, token: a.token, ghii: a.ghii };
    B = { name: b.name, token: b.token, ghii: b.ghii, password: b.password };
    OP = { name: op.name, token: op.token };
});

// ── The operator's start keeps the owner's pause ─────────────────────────────

await test('Operator start, designed use: an active receiver stopped and started is active again and writes', async () => {
    const { key } = await make(A.token, { name: 'plain', target: { key: 'rlc.plain' } });
    assert((await call(`/v1/admin/receivers/${A.name}/plain/stop`, { token: OP.token, body: { reason: 'checking it' } })).status === 200, 'stop');
    const start = await call(`/v1/admin/receivers/${A.name}/plain/start`, { token: OP.token, body: {} });
    assert(start.status === 200 && start.body.data.receiver.state === 'active', `start: ${show(start)}`);
    assert((await send(A.name, 'plain', key, { v: 1 })).status === 201, 'writes after the start');
});

await test('Operator start: a receiver the owner paused stays paused (403 PAUSED, nothing written) until the owner resumes it', async () => {
    const { key } = await make(A.token, { name: 'held', target: { key: 'rlc.held' } });
    assert((await call('/v1/receivers/held/pause', { token: A.token, body: {} })).status === 200, 'the owner pauses');
    assert((await call(`/v1/admin/receivers/${A.name}/held/stop`, { token: OP.token, body: { reason: 'too many writes' } })).status === 200, 'the operator stops');
    const start = await call(`/v1/admin/receivers/${A.name}/held/start`, { token: OP.token, body: {} });
    assert(start.status === 200 && start.body.data.receiver.state === 'paused', `the operator's start keeps the pause: ${show(start)}`);
    const w = await send(A.name, 'held', key, { leaked: true });
    assert(w.status === 403 && codeOf(w) === 'PAUSED', `a write after the operator's start: ${show(w)}`);
    assert((await memoryVersion(A.token, 'rlc.held')) === null, 'nothing written');
    assert((await call('/v1/receivers/held/resume', { token: A.token, body: {} })).status === 200, 'the owner resumes');
    assert((await send(A.name, 'held', key, { ok: true })).status === 201, 'writes after the owner resumes');
});

await test('Operator start: a receiver waiting for the operator, stopped and started, waits again until the operator approves it', async () => {
    await setMode('operator');
    try {
        const { key } = await make(A.token, { name: 'queued', target: { key: 'rlc.queued' } });
        assert((await call(`/v1/admin/receivers/${A.name}/queued/stop`, { token: OP.token, body: { reason: 'look later' } })).status === 200, 'stop');
        const start = await call(`/v1/admin/receivers/${A.name}/queued/start`, { token: OP.token, body: {} });
        assert(start.status === 200 && start.body.data.receiver.state === 'awaiting_operator', `start: ${show(start)}`);
        const w = await send(A.name, 'queued', key, { early: true });
        assert(w.status === 403 && codeOf(w) === 'NOT_APPROVED', `a write before the approval: ${show(w)}`);
        const d = await call(`/v1/admin/receivers/${A.name}/queued/decide`, { token: OP.token, body: { decision: 'approve' } });
        assert(d.status === 200 && d.body.data.receiver.state === 'active', `approve: ${show(d)}`);
        assert((await send(A.name, 'queued', key, { approved: true })).status === 201, 'writes after the approval');
    } finally { await setMode('auto'); }
});

// ── A change of an approved webhook, where the operator approves ─────────────

const decide = (name: string, body: Body, token = OP.token) => call(`/v1/admin/receivers/${A.name}/${name}/decide`, { token, body });
const patch = (name: string, body: Body, token = A.token) => call(`/v1/receivers/${name}`, { token, method: 'PATCH', body });
const mine = async (name: string): Promise<Body> => (await call(`/v1/receivers/${name}`, { token: A.token })).body.data.receiver as Body;
/** A webhook of A's that the operator has approved: POST only, 60 calls a minute, one memory key. */
async function approved(name: string, extra: Body = {}): Promise<string> {
    const { key } = await make(A.token, { name, target: { key: `rlc.${name}` }, ...extra });
    assert((await decide(name, { decision: 'approve' })).status === 200, `the operator approves ${name}`);
    return key;
}

await test('Change waiting: a verb and higher limits wait for the operator (403 to the new verb), the webhook works as approved, and the approval puts them in force', async () => {
    await setMode('operator');
    try {
        const key = await approved('grows');
        assert((await send(A.name, 'grows', key, { v: 1 })).status === 201, 'writes as approved');
        const p = await patch('grows', { verbs: ['write', 'read'], limits: { per_minute: 120 }, display_name: 'Grows more' });
        assert(p.status === 200 && p.body.data.waits_for_operator === true, `the change waits: ${show(p)}`);
        const r = await mine('grows');
        assert(r.state === 'active' && r.verbs.join() === 'write' && r.limits.per_minute === 60, `in force: ${JSON.stringify(r)}`);
        assert(r.display_name === 'Grows more', 'the new name applies at once');
        assert(r.pending_change?.verbs?.join() === 'write,read' && r.pending_change.limits?.per_minute === 120, `waiting: ${JSON.stringify(r.pending_change)}`);
        const early = await send(A.name, 'grows', key, undefined, 'GET');
        assert(early.status === 403 && codeOf(early) === 'VERB_NOT_ALLOWED', `a read before the approval: ${show(early)}`);
        assert((await send(A.name, 'grows', key, { v: 2 })).status === 200, 'writes while the change waits');
        const op = (await call('/v1/admin/receivers', { token: OP.token })).body.data;
        const row = (op.receivers as Body[]).find(x => x.owner === A.name && x.name === 'grows');
        assert(row?.pending_change?.id === r.pending_change.id && op.counts.waiting >= 1, `the operator's list: ${JSON.stringify(row)}`);
        assert((await decide('grows', { decision: 'approve' }, B.token)).status === 403, 'another owner approves nothing');
        assert((await mine('grows')).verbs.join() === 'write', 'the refused approval changed nothing');
        const ok = await decide('grows', { decision: 'approve', change_id: r.pending_change.id });
        assert(ok.status === 200 && !ok.body.data.receiver.pending_change, `approve: ${show(ok)}`);
        const after = await mine('grows');
        assert(after.verbs.join() === 'write,read' && after.limits.per_minute === 120 && after.change_decision?.decision === 'approve', `after: ${JSON.stringify(after)}`);
        const read = await send(A.name, 'grows', key, undefined, 'GET');
        assert(read.status === 200 && read.body.data.value?.v === 2, `reads after the approval: ${show(read)}`);
    } finally { await setMode('auto'); }
});

await test('Change waiting: a refusal keeps the webhook as approved; a decision on a replaced change is 409 CHANGE_REPLACED; the present value withdraws it', async () => {
    await setMode('operator');
    try {
        const key = await approved('stays');
        assert((await patch('stays', { limits: { per_day: 6000 } })).status === 200, 'the first change');
        const first = (await mine('stays')).pending_change?.id;
        assert((await patch('stays', { limits: { per_day: 90_000 } })).status === 200, 'the owner asks for more');
        const stale = await decide('stays', { decision: 'approve', change_id: first });
        assert(stale.status === 409 && codeOf(stale) === 'CHANGE_REPLACED', `the replaced change: ${show(stale)}`);
        const now = await mine('stays');
        assert(now.limits.per_day === 5000 && now.pending_change?.limits?.per_day === 90_000, `nothing decided: ${JSON.stringify(now)}`);
        const no = await decide('stays', { decision: 'refuse', reason: 'too many a day', change_id: now.pending_change.id });
        assert(no.status === 200, `refuse: ${show(no)}`);
        const after = await mine('stays');
        assert(after.state === 'active' && after.limits.per_day === 5000 && !after.pending_change, `after the refusal: ${JSON.stringify(after)}`);
        assert(after.change_decision?.decision === 'refuse' && after.change_decision.reason === 'too many a day', 'the owner reads the reason');
        assert((await send(A.name, 'stays', key, { v: 1 })).status === 201, 'still writes');
        const none = await decide('stays', { decision: 'approve' });
        assert(none.status === 409 && codeOf(none) === 'NOT_WAITING', `nothing waits: ${show(none)}`);
        assert((await patch('stays', { limits: { per_day: 6000 } })).body.data.waits_for_operator === true, 'a new change waits');
        assert((await patch('stays', { limits: { per_day: 5000 } })).body.data.waits_for_operator === undefined, 'the present value does not wait');
        assert(!(await mine('stays')).pending_change, 'and withdraws the change');
    } finally { await setMode('auto'); }
});

await test('Change waiting, designed use: a narrower setting, a later end date and a new key apply at once; a mixed change narrows now and widens later', async () => {
    await setMode('operator');
    try {
        const old = await approved('narrows', { verbs: ['merge', 'delete'], limits: { per_minute: 50 } });
        const before = (await mine('narrows')).expires_at;
        const p = await patch('narrows', { verbs: ['write', 'merge'], limits: { per_minute: 20 }, expires_days: 500 });
        assert(p.status === 200 && p.body.data.waits_for_operator === undefined, `nothing waits: ${show(p)}`);
        const r = await mine('narrows');
        assert(r.verbs.join() === 'write,merge' && r.limits.per_minute === 20 && Date.parse(r.expires_at) > Date.parse(before) && !r.pending_change, `applied: ${JSON.stringify(r)}`);
        const rot = await call('/v1/receivers/narrows/rotate', { token: A.token, body: { overlap_minutes: 0 } });
        assert(rot.status === 200 && rot.body.data.receiver.state === 'active', `rotate: ${show(rot)}`);
        assert((await send(A.name, 'narrows', rot.body.data.key, { v: 1 })).status === 201, 'the new key works at once');
        assert((await send(A.name, 'narrows', old, { v: 2 })).status === 401, 'the old key does not');
        await patch('narrows', { verbs: ['write', 'read'] });
        const mixed = await mine('narrows');
        assert(mixed.verbs.join() === 'write' && mixed.pending_change?.verbs?.join() === 'write,read', `mixed: ${JSON.stringify(mixed)}`);
        const merge = await send(A.name, 'narrows', rot.body.data.key, { v: 3 }, 'PATCH');
        assert(merge.status === 403 && codeOf(merge) === 'VERB_NOT_ALLOWED', `the verb taken away is gone now: ${show(merge)}`);
    } finally { await setMode('auto'); }
});

await test('Change waiting: another version of the CSM waits, and messages are checked against the approved version meanwhile', async () => {
    const make1 = async (sample: Body) => {
        const d = await call('/v1/csm/draft', { token: A.token, body: { name: `rlcshape${stamp}`, sample } });
        assert(d.status === 200, `draft: ${show(d)}`);
        return d.body.data.yaml as string;
    };
    const v1 = await call('/v1/csm', { token: A.token, body: { yaml: await make1({ temperature: 21.5 }), visibility: 'private' } });
    assert(v1.status === 201, `CSM: ${show(v1)}`);
    const csm = v1.body.data.csm.name as string;
    await setMode('operator');
    try {
        const key = await approved('shaped', { csm });
        assert((await send(A.name, 'shaped', key, { temperature: 1 })).status === 201, 'v1 message');
        const v2 = await call(`/v1/csm/${encodeURIComponent(csm)}`, { token: A.token, method: 'PUT', body: { yaml: await make1({ humidity: 'wet' }), expected_version: 1 } });
        assert(v2.status === 200, `CSM v2: ${show(v2)}`);
        const p = await patch('shaped', { csm_version: 2 });
        assert(p.status === 200 && p.body.data.waits_for_operator === true, `the version waits: ${show(p)}`);
        const r = await mine('shaped');
        assert(r.schema.version === 1 && r.pending_change?.schema?.version === 2, `versions: ${JSON.stringify(r)}`);
        const early = await send(A.name, 'shaped', key, { humidity: 'dry' });
        assert(early.status === 422, `a v2 message before the approval: ${show(early)}`);
        assert((await decide('shaped', { decision: 'approve', change_id: r.pending_change.id })).status === 200, 'approve');
        assert((await mine('shaped')).schema.version === 2, 'v2 in force');
        assert((await send(A.name, 'shaped', key, { humidity: 'dry' })).status === 200, 'a v2 message after the approval');
    } finally { await setMode('auto'); }
});

await test('Change waiting: where the owner\'s word is enough, a wider change is in force at once, as before', async () => {
    const { key } = await make(A.token, { name: 'free', target: { key: 'rlc.free' } });
    const p = await patch('free', { verbs: ['write', 'read'], limits: { per_minute: 200 } });
    assert(p.status === 200 && p.body.data.waits_for_operator === undefined, `applies: ${show(p)}`);
    const r = await mine('free');
    assert(r.verbs.join() === 'write,read' && r.limits.per_minute === 200 && !r.pending_change, `in force: ${JSON.stringify(r)}`);
    assert((await send(A.name, 'free', key, { v: 1 })).status === 201, 'writes');
    assert((await send(A.name, 'free', key, undefined, 'GET')).status === 200, 'reads');
});

await test('Change waiting over MCP: aimeat_receiver update says it waits, and aimeat_admin_receivers decides it by change_id', async () => {
    await setMode('operator');
    try {
        await approved('bytool');
        const ag = await makeAgent(BASE, A, ['receivers:manage', 'receivers:read', 'memory:read-as-owner']);
        const s = await openSession(BASE, ag.token, 'rlc-agent');
        const up = await callTool(s, 'aimeat_receiver', { action: 'update', name: 'bytool', verbs: ['write', 'read'] });
        assert(!up.isError && up.data?.waits_for_operator === true, `update: ${up.text?.slice(0, 300)}`);
        const id = (await mine('bytool')).pending_change?.id;
        assert(typeof id === 'string' && (await mine('bytool')).pending_change.asked_by === ag.gaii, 'the record names who asked');
        const opAgent = await makeAgent(BASE, OP, ['*', 'operator:admin']);
        const os = await openSession(BASE, opAgent.token, 'rlc-op');
        const stale = await callTool(os, 'aimeat_admin_receivers', { action: 'decide', owner: A.name, name: 'bytool', decision: 'approve', change_id: 'chg_other' });
        assert(stale.isError && /CHANGE_REPLACED/.test(stale.text), `another change's id: ${stale.text?.slice(0, 300)}`);
        assert((await mine('bytool')).verbs.join() === 'write', 'nothing decided');
        const ok = await callTool(os, 'aimeat_admin_receivers', { action: 'decide', owner: A.name, name: 'bytool', decision: 'approve', change_id: id });
        assert(!ok.isError, `decide: ${ok.text?.slice(0, 300)}`);
        assert((await mine('bytool')).verbs.join() === 'write,read', 'in force');
    } finally { await setMode('auto'); }
});

// ── A deactivated account ────────────────────────────────────────────────────

let bKey = '', partyKey = '', partyToken = '';
await test('Deactivation, designed use: B\'s receiver writes and B\'s party reads before the deactivation', async () => {
    ({ key: bKey } = await make(B.token, { name: 'bsensor', target: { key: 'rlc.bsensor' }, verbs: ['read', 'delete'] }));
    assert((await send(B.name, 'bsensor', bKey, { v: 1 })).status === 201, 'B\'s receiver writes');
    const p = await call('/v1/parties', { token: B.token, body: { name: 'bparty', kind: 'program' } });
    assert(p.status === 201, `B's party: ${show(p)}`);
    partyKey = p.body.data.key;
    const me = await call('/v1/parties/me', { auth: `Basic ${Buffer.from(`${B.name}/bparty:${partyKey}`).toString('base64')}` });
    assert(me.status === 200, `the party reads /v1/parties/me: ${show(me)}`);
    const tok = await call('/v1/parties/token', { body: { grant_type: 'client_credentials', client_id: `${B.name}/bparty`, client_secret: partyKey } });
    assert(tok.status === 200 && typeof tok.body.access_token === 'string', `party token: ${show(tok)}`);
    partyToken = tok.body.access_token;
    assert((await call('/v1/parties/me', { token: partyToken })).status === 200, 'the party token reads');
});

await test('Deactivation: while B is deactivated, B\'s receiver key is 403 ACCOUNT_DISABLED for a write, a read and a delete', async () => {
    const off = await call(`/v1/admin/owners/${B.name}/disable`, { token: OP.token, body: {} });
    assert(off.status === 200 && off.body.data.disabled === true, `disable: ${show(off)}`);
    for (const method of ['POST', 'GET', 'DELETE']) {
        const r = await send(B.name, 'bsensor', bKey, { v: 2 }, method);
        assert(r.status === 403 && codeOf(r) === 'ACCOUNT_DISABLED', `${method} while deactivated: ${show(r)}`);
        assert(/deactivated/.test(r.body.error.message) && /reactivates/.test(r.body.error.message), `the refusal names the deactivation: ${show(r)}`);
    }
});

await test('Deactivation: while B is deactivated, B\'s party key and party token are 403 ACCOUNT_DISABLED', async () => {
    const basic = await call('/v1/parties/me', { auth: `Basic ${Buffer.from(`${B.name}/bparty:${partyKey}`).toString('base64')}` });
    assert(basic.status === 403 && codeOf(basic) === 'ACCOUNT_DISABLED', `key: ${show(basic)}`);
    const tok = await call('/v1/parties/me', { token: partyToken });
    assert(tok.status === 403 && codeOf(tok) === 'ACCOUNT_DISABLED', `token: ${show(tok)}`);
    const mint = await call('/v1/parties/token', { body: { grant_type: 'client_credentials', client_id: `${B.name}/bparty`, client_secret: partyKey } });
    assert(mint.status === 400 && mint.body.error === 'unauthorized_client' && mint.body.access_token === undefined, `no new party token: ${show(mint)}`);
});

await test('Deactivation: after the operator reactivates B, the receiver writes again, the record is as it was, and the party reads again', async () => {
    const on = await call(`/v1/admin/owners/${B.name}/enable`, { token: OP.token, body: {} });
    assert(on.status === 200 && on.body.data.disabled === false, `enable: ${show(on)}`);
    B.token = await ownerToken(BASE, B.name, B.password);
    assert((await memoryVersion(B.token, 'rlc.bsensor')) === 1, 'nothing was written or deleted while B was deactivated');
    assert((await send(B.name, 'bsensor', bKey, { v: 3 })).status === 200, 'the receiver writes again');
    const me = await call('/v1/parties/me', { auth: `Basic ${Buffer.from(`${B.name}/bparty:${partyKey}`).toString('base64')}` });
    assert(me.status === 200, `the party reads again: ${show(me)}`);
    assert((await call('/v1/parties/me', { token: partyToken })).status === 200, 'the party token reads again');
});

// ── The maker of a receiver is removed (developer ruling 3, 2026-11-08) ──────

await test('Maker removed, designed use: deleting an agent that made no receiver answers receivers_kept 0 and sends no receiver notice', async () => {
    const ag = await makeAgent(BASE, A, ['memory:read'], `rlcnone${stamp % 1000}`);
    const d = await call(`/v1/agents/${ag.name}`, { token: A.token, method: 'DELETE' });
    assert(d.status === 200 && d.body.data.deleted === true, `delete: ${show(d)}`);
    assert(d.body.data.receivers_kept?.count === 0, `receivers_kept: ${show(d)}`);
    assert(!(await notices(A.token)).some(n => n.i18n?.key === 'receivers_kept_after_maker' && n.i18n?.vars?.maker === ag.name), 'no receiver notice');
});

await test('Maker removed: deleting the agent that made a receiver names it in the answer and a notice, and the receiver keeps writing', async () => {
    const ag = await makeAgent(BASE, A, ['receivers:manage'], `rlcmk${stamp % 1000}`);
    const m = await call('/v1/receivers', { token: ag.token, body: { name: 'byagent', target: { key: 'rlc.byagent' } } });
    assert(m.status === 201 && typeof m.body.data.key === 'string', `the agent makes a receiver: ${show(m)}`);
    const key = m.body.data.key as string;
    const d = await call(`/v1/agents/${ag.name}`, { token: A.token, method: 'DELETE' });
    assert(d.status === 200 && d.body.data.deleted === true, `delete: ${show(d)}`);
    const kept = d.body.data.receivers_kept;
    assert(kept?.count === 1 && kept.receivers?.[0]?.name === 'byagent', `the answer names the receiver: ${show(d)}`);
    const n = (await notices(A.token)).filter(x => x.i18n?.key === 'receivers_kept_after_maker' && x.i18n?.vars?.maker === ag.name);
    assert(n.length === 1 && String(n[0]!.i18n.vars.count) === '1', `one notice: ${JSON.stringify(n)}`);
    assert(String(n[0]!.link ?? '').includes('tab=receivers'), `the notice opens the Receivers page: ${JSON.stringify(n[0])}`);
    assert((await send(A.name, 'byagent', key, { after: true })).status === 201, 'the receiver keeps writing after its maker is gone');
});

await test('Maker removed: removing the ecosystem app that made a receiver names it in the answer and a notice, and the receiver keeps writing', async () => {
    const app = `rlceco${stamp % 10000}`;
    const hello = await call('/v1/ecosystem-apps/hello', { body: { owner: A.name, app, display_name: 'Receiver maker', public_key: `e2e-rlc-key-${stamp}`, scopes: ['receivers:manage'] } });
    assert(hello.status === 200, `hello: ${show(hello)}`);
    const ok = await call(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, { token: A.token, body: { action: 'approve', scopes: ['receivers:manage'] } });
    assert(ok.status === 200, `approve: ${show(ok)}`);
    const tok = await call('/v1/ecosystem-apps/token', { body: { device_code: hello.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' } });
    assert(tok.status === 200 && tok.body.access_token, `eco token: ${show(tok)}`);
    const m = await call('/v1/receivers', { token: tok.body.access_token, body: { name: 'byeco', target: { key: 'rlc.byeco' } } });
    assert(m.status === 201 && typeof m.body.data.key === 'string', `the app makes a receiver: ${show(m)}`);
    const key = m.body.data.key as string;
    const d = await call(`/v1/ecosystem-apps/${app}`, { token: A.token, method: 'DELETE' });
    assert(d.status === 200 && d.body.data.deleted === true, `remove: ${show(d)}`);
    const kept = d.body.data.receivers_kept;
    assert(kept?.count === 1 && kept.receivers?.[0]?.name === 'byeco', `the answer names the receiver: ${show(d)}`);
    const n = (await notices(A.token)).filter(x => x.i18n?.key === 'receivers_kept_after_maker' && x.i18n?.vars?.maker === app);
    assert(n.length === 1 && String(n[0]!.i18n.vars.count) === '1', `one notice: ${JSON.stringify(n)}`);
    assert((await send(A.name, 'byeco', key, { after: true })).status === 201, 'the receiver keeps writing after its maker is gone');
});

// ── The principal that holds a receiver's key is removed (secaudit2026nov08b round 15) ──────

await test('Key holder removed: deleting an agent that changed the key of a receiver the owner made names it in the answer and a notice, and the receiver keeps writing', async () => {
    await make(A.token, { name: 'rotated', target: { key: 'rlc.rotated' } });
    const ag = await makeAgent(BASE, A, ['receivers:manage'], `rlcrot${stamp % 1000}`);
    const rot = await call('/v1/receivers/rotated/rotate', { token: ag.token, body: { overlap_minutes: 0 } });
    assert(rot.status === 200 && typeof rot.body.data.key === 'string', `the agent changes the key: ${show(rot)}`);
    const key = rot.body.data.key as string;
    const d = await call(`/v1/agents/${ag.name}`, { token: A.token, method: 'DELETE' });
    assert(d.status === 200 && d.body.data.deleted === true, `delete: ${show(d)}`);
    const kept = d.body.data.receivers_kept;
    assert(kept?.count === 1 && kept.receivers?.[0]?.name === 'rotated', `the answer names the receiver whose key the agent holds: ${show(d)}`);
    const n = (await notices(A.token)).filter(x => x.i18n?.key === 'receivers_key_kept_after_holder' && x.i18n?.vars?.maker === ag.name);
    assert(n.length === 1 && String(n[0]!.i18n.vars.count) === '1', `one notice: ${JSON.stringify(n)}`);
    assert(!(await notices(A.token)).some(x => x.i18n?.key === 'receivers_kept_after_maker' && x.i18n?.vars?.maker === ag.name), 'no "made" notice for a receiver it did not make');
    assert((await send(A.name, 'rotated', key, { after: true })).status === 201, 'the receiver keeps writing after the key holder is gone');
});

await test('Key holder removed, designed use: the list view names who holds each receiver\'s key', async () => {
    await make(A.token, { name: 'ownheld', target: { key: 'rlc.ownheld' } });
    const ag = await makeAgent(BASE, A, ['receivers:manage'], `rlcview${stamp % 1000}`);
    assert((await call('/v1/receivers/ownheld/rotate', { token: ag.token, body: { overlap_minutes: 0 } })).status === 200, 'rotate');
    const list = await call('/v1/receivers', { token: A.token });
    const r = (list.body.data.receivers as Body[]).find(x => x.name === 'ownheld');
    assert(Array.isArray(r?.key_holders) && r!.key_holders.includes(ag.gaii), `key_holders: ${JSON.stringify(r)}`);
    assert((await call(`/v1/agents/${ag.name}`, { token: A.token, method: 'DELETE' })).status === 200, 'clean up the agent');
});

// ── An erased account's receiver rows (secaudit2026nov08b round 15) ───────────

await test('Erasure: rows an erased account\'s receiver wrote into another owner\'s row space name the erasure, and a later account of the name does not get them', async () => {
    const o = await call('/v1/organisms', { token: A.token, body: { name: `Rlc ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' } });
    assert(o.status === 201, `organism: ${show(o)}`);
    const org = o.body.data.organism.id as string;
    const w = await call(`/v1/organisms/${org}/workspaces`, { token: A.token, body: { name: 'Sensors', manifest: { objectTypes: [
        { name: 'readings', schemaRef: 'schema:readings@1', namespace: 'sensors.readings', backing: 'rows', writeRole: 'member' },
    ] } } });
    assert(w.status === 201, `workspace: ${show(w)}`);
    const ws = w.body.data.ws as string;
    const cname = `rlcc${stamp}`, rowId = `x${stamp}`;
    const joinAndMake = async (): Promise<{ token: string; key: string }> => {
        const c = await registerOwner(BASE, cname);
        const add = await call(`/v1/organisms/${org}/members`, { token: A.token, body: { ghii: c.name, role: 'member', workspaces: [{ ws, role: 'contributor' }] } });
        assert(add.status === 201, `add ${c.name}: ${show(add)}`);
        const { key } = await make(c.token, { name: 'r1', target: { organism_id: org, ws, space: 'readings' }, verbs: ['read'] });
        return { token: c.token, key };
    };
    const first = await joinAndMake();
    const wrote = await send(cname, 'r1', first.key, { rows: [{ row_id: rowId, body: { celsius: 1 } }] });
    assert(wrote.status === 201 && wrote.body.data.written === 1, `the receiver writes a row: ${show(wrote)}`);
    const own = await call(`/v1/receive/${cname}/r1`, { token: first.key });
    assert(own.status === 200 && own.body.data.rows.some((r: Body) => r.rowId === rowId), `designed use: the receiver reads its own row: ${show(own)}`);
    const erase = await call(`/v1/owners/${cname}`, { token: first.token, method: 'DELETE' });
    assert(erase.status === 200, `erase: ${show(erase)}`);
    const later = await joinAndMake();
    const listed = await call(`/v1/receive/${cname}/r1`, { token: later.key });
    assert(listed.status === 200 && Array.isArray(listed.body.data.rows), `read: ${show(listed)}`);
    assert(!listed.body.data.rows.some((r: Body) => r.rowId === rowId), `a later account's receiver lists the erased account's row: ${show(listed)}`);
    const row = await call(`/v1/organisms/${org}/workspace/rows/readings/${rowId}?ws=${ws}`, { token: A.token });
    assert(row.status === 200, `the row stays for the organism: ${show(row)}`);
    assert(!row.text.includes(`receiver:${cname}/`) && row.text.includes('erased:'), `the row names the erasure, not the name: ${show(row)}`);
});

// ── The place stop ───────────────────────────────────────────────────────────
// A lead stops the agents' work in an organism: a write from any caller that is not a person signed
// in is refused, and an incoming webhook is not a person (F-2bbf6fb531, decided 2026-12-13). It decided
// as its owner in person, so its rows and records landed in a stopped place.

let stopOrg = '', stopWs = '', stopRowsKey = '', stopRecordsKey = '';
const stopRowCount = async (): Promise<number> => {
    const s = await call(`/v1/organisms/${stopOrg}/workspace/rows/readings/stats?ws=${stopWs}`, { token: A.token });
    assert(s.status === 200, `stats: ${show(s)}`);
    return s.body.data.stats.rows as number;
};
const stopRecord = async (id: string): Promise<number | null> => memoryVersion(A.token, `organism.${stopOrg}.w.${stopWs}.sensors.alerts.${id}.latest`);
const placeStop = (path: '/v1/agent-stop' | '/v1/agent-stop/start') => call(path, { token: A.token, body: { reach: 'place', organism_id: stopOrg } });

await test('Place stop, designed use: before the stop a webhook writes a row and publishes a record in A\'s organism', async () => {
    const o = await call('/v1/organisms', { token: A.token, body: { name: `Rlc stop ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' } });
    assert(o.status === 201, `organism: ${show(o)}`);
    stopOrg = o.body.data.organism.id as string;
    const w = await call(`/v1/organisms/${stopOrg}/workspaces`, { token: A.token, body: { name: 'Sensors', manifest: { objectTypes: [
        { name: 'readings', schemaRef: 'schema:readings@1', namespace: 'sensors.readings', backing: 'rows', writeRole: 'member' },
        { name: 'alerts', schemaRef: 'schema:alerts@1', namespace: 'sensors.alerts', writeRole: 'member' },
    ] } } });
    assert(w.status === 201, `workspace: ${show(w)}`);
    stopWs = w.body.data.ws as string;
    ({ key: stopRowsKey } = await make(A.token, { name: 'stoprows', target: { organism_id: stopOrg, ws: stopWs, space: 'readings' } }));
    ({ key: stopRecordsKey } = await make(A.token, { name: 'stoprecs', target: { organism_id: stopOrg, ws: stopWs, space: 'alerts' } }));
    const row = await send(A.name, 'stoprows', stopRowsKey, { celsius: 1 });
    assert(row.status === 201 && row.body.data.written === 1, `a row before the stop: ${show(row)}`);
    const rec = await send(A.name, 'stoprecs', stopRecordsKey, { level: 'low' });
    assert(rec.status === 201 && rec.body.data.published === true, `a record before the stop: ${show(rec)}`);
});

await test('Place stop: while the lead holds it, a webhook row write and a record write → 409 PLACE_AGENTS_STOPPED; nothing written', async () => {
    const stop = await placeStop('/v1/agent-stop');
    assert(stop.status === 200 && stop.body.data.changed === true, `the lead stops the place: ${show(stop)}`);
    const rowsBefore = await stopRowCount();
    const row = await send(A.name, 'stoprows', stopRowsKey, { celsius: 2 });
    assert(row.status === 409 && codeOf(row) === 'PLACE_AGENTS_STOPPED', `a row during the stop: ${show(row)}`);
    assert(/stopped since/.test(row.body?.error?.message ?? ''), `the place stop's own reason: ${show(row)}`);
    assert(await stopRowCount() === rowsBefore, 'a row was written during the stop');
    const rec = await call(`/v1/receive/${A.name}/stoprecs/held${stamp}`, { token: stopRecordsKey, body: { level: 'high' } });
    assert(rec.status === 409 && codeOf(rec) === 'PLACE_AGENTS_STOPPED', `a record during the stop: ${show(rec)}`);
    assert(rec.body?.error?.details?.organism_id === stopOrg, `the refusal names the place: ${show(rec)}`);
    assert((await stopRecord(`held${stamp}`)) === null, 'a record was published during the stop');
});

// A dry run answers as the real write would, and the row refusal carries the stop's details as the
// record refusal does (round 2 of F-2bbf6fb531, decided 2026-12-13).
await test('Place stop: a row dry run answers 409 as the write would; the row refusal carries stopped_at on the webhook and on an agent\'s own row write', async () => {
    const rowsBefore = await stopRowCount();
    const dry = await call(`/v1/receive/${A.name}/stoprows?dry_run=true`, { token: stopRowsKey, body: { celsius: 9 } });
    assert(dry.status === 409 && codeOf(dry) === 'PLACE_AGENTS_STOPPED', `a row dry run during the stop: ${show(dry)}`);
    const row = await send(A.name, 'stoprows', stopRowsKey, { celsius: 9 });
    const d = row.body?.error?.details;
    assert(row.status === 409 && d?.organism_id === stopOrg && typeof d?.stopped_at === 'string', `the webhook's row refusal names the stop: ${show(row)}`);
    const agent = await makeAgent(BASE, A, ['organism:read', 'organism:write']);
    const own = await call(`/v1/organisms/${stopOrg}/workspace/rows/readings?ws=${stopWs}`, { token: agent.token, body: { rows: [{ body: { celsius: 9 } }] } });
    const od = own.body?.error?.details;
    assert(own.status === 409 && codeOf(own) === 'PLACE_AGENTS_STOPPED' && od?.organism_id === stopOrg && typeof od?.stopped_at === 'string', `an agent's row write names the stop: ${show(own)}`);
    assert(await stopRowCount() === rowsBefore, 'a row was written during the stop');
});

await test('Place stop, designed use: the person writes a row in person during the stop; after the lead starts it the webhooks write again', async () => {
    try {
        const own = await call(`/v1/organisms/${stopOrg}/workspace/rows/readings?ws=${stopWs}`, { token: A.token, body: { rows: [{ body: { celsius: 3 } }] } });
        assert(own.status === 200 && own.body.data.written === 1, `A in person during the stop: ${show(own)}`);
    } finally {
        const start = await placeStop('/v1/agent-stop/start');
        assert(start.status === 200 && start.body.data.changed === true, `the lead starts the place: ${show(start)}`);
    }
    const row = await send(A.name, 'stoprows', stopRowsKey, { celsius: 4 });
    assert(row.status === 201 && row.body.data.written === 1, `a row after the start: ${show(row)}`);
    const rec = await call(`/v1/receive/${A.name}/stoprecs/after${stamp}`, { token: stopRecordsKey, body: { level: 'ok' } });
    assert(rec.status === 201 && rec.body.data.published === true, `a record after the start: ${show(rec)}`);
    assert((await stopRecord(`after${stamp}`)) !== null, 'the record after the start is stored');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
