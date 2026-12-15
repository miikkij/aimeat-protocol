/**
 * @file e2e-app-structure.ts
 * @description An app's structure and its plan, from the first moment of building: the AI starts the
 *   plan before any code, the person's choice waits for the AI and stays the person's when the AI
 *   builds it, the AI's own choice is built at once, a value the node does not offer is refused with
 *   the values it does, a stranger and an agent without app:write are refused, the owner lists the
 *   apps they started, and the plan goes with the app; over REST and through aimeat_app_manage on the
 *   node's MCP server.
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-structure
 * @version-history
 *   2026-12-15 — structure_set with the kit's nav "side" is refused naming frame "tool" with nav "rail",
 *     stores nothing, and that match is accepted and read back (ninth walk, 15.12).
 *   2026-12-15 — Rule 2b: after the stranger's and the read-only agent's refused writes, the owner
 *     reads the plan's look and now as they were.
 *   v1.5.0 — 2026-12-14 — A plan started under the bare name is the published app's: one row in the
 *     list, published, with the plan carried on; deleting the app takes it; an app named exactly
 *     `name` (no extension) keeps its own plan when `name.html` is read. The structure_clear test
 *     no longer asserts that the published app's first plan is listed as not published, which was
 *     the defect (wish-sovelluskatalogin-aloitettujen-lista-ei-n-yt-julkaistuja-sov).
 *   v1.4.0 — 2026-12-07 — structure_clear: a plan under the bare name goes, the published app stays,
 *     a stranger is refused, a second removal answers removed: false.
 *   v1.3.0 — 2026-11-27 — The frame and the moments: an unknown frame or moment refused, stage kept, a moments
 *     list sorted and deduplicated, "" as none (wish-atelier-contextual-templates-pyynt-lohko-ask).
 *   v1.2.0 — 2026-10-30 — Layouts the AI drew: the person's pick with a change waits under the option's name;
 *     a list that drops the chosen option, an option nobody drew and a preset's id are refused.
 *   v1.1.0 — 2026-10-29 — A custom nav with a 340-character description, and custom without one refused.
 *   v1.0.0 — 2026-10-29 — Initial (wish-sovelluksen-rakenne-ja-tila-sivu-luonnoksesta-asti-josta-voi).
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
ed.hashes.sha512 = m => new Uint8Array(createHash('sha512').update(m).digest());

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (e) { failed++; console.log(`  ❌ ${name}: ${(e as Error).message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function setupOwner(label: string) {
    const name = `st${label}${Date.now().toString(36)}`;
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'ST', password: 'StTest1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) {
        await new Promise(r => setTimeout(r, 1200));
        reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'ST', password: 'StTest1234' }) });
    }
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: name, password: 'StTest1234' }) });
    assert(tok.status === 200, `login ${tok.status}`);
    return { name, token: tok.body.data.token as string };
}

async function makeAgent(owner: { token: string; name: string }, scopes: string[]): Promise<string> {
    const name = `st${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 1000)}`;
    const reg = await json('/v1/agents', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name, owner: owner.name, scopes }) });
    assert(reg.status === 201, `agent ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const timestamp = new Date().toISOString();
    const sig = await ed.signAsync(new TextEncoder().encode(gaii + timestamp), Buffer.from(reg.body.data.private_key, 'base64'));
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature: Buffer.from(sig).toString('base64') }) });
    assert(tok.status === 200, `agent token ${tok.status}`);
    return tok.body.data.token as string;
}

interface McpSession { token: string; sessionId?: string }
let rpcId = 0;
async function mcpRpc(session: McpSession, method: string, params: Record<string, any> = {}): Promise<any> {
    const id = ++rpcId;
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${session.token}`,
            ...(session.sessionId ? { 'mcp-session-id': session.sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) session.sessionId = sid;
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
        const msgs = (await res.text()).split('\n').filter(l => l.startsWith('data: '))
            .map(l => { try { return JSON.parse(l.slice(6)); } catch { return null; } }).filter(Boolean);
        return msgs.find(m => m.id === id) ?? msgs[0] ?? {};
    }
    return await res.json();
}
async function callTool(token: string, name: string, args: Record<string, unknown>) {
    const session: McpSession = { token };
    await mcpRpc(session, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e-app-structure', version: '1.0.0' } });
    const body = await mcpRpc(session, 'tools/call', { name, arguments: args });
    const text: string = body?.result?.content?.[0]?.text ?? JSON.stringify(body?.error ?? body ?? {});
    let data: any;
    try { data = JSON.parse(text); } catch { data = { _text: text }; }
    return { isError: body?.result?.isError === true || body?.error !== undefined, data, text };
}

const html = (s: string) => Buffer.from(`<!doctype html><meta name="viewport" content="width=device-width"><h1>${s}</h1>`).toString('base64');
const stepOf = (data: any, id: string) => (data.steps as any[]).find(s => s.id === id);

console.log('\n=== AIMEAT app structure E2E ===\n');

let owner: Awaited<ReturnType<typeof setupOwner>>;
let stranger: Awaited<ReturnType<typeof setupOwner>>;
let ai: string;
let readOnlyAgent: string;
const APP = 'structure-demo.html';
const path = () => `/v1/apps/${owner.name}/${APP}/structure`;

await test('setup: an owner, the owner\'s AI with app:write, one without it, and a stranger', async () => {
    owner = await setupOwner('own');
    stranger = await setupOwner('str');
    ai = await makeAgent(owner, ['app:write', 'memory:read']);
    readOnlyAgent = await makeAgent(owner, ['memory:read']);
});

await test('FAILURE: before anything is started there is no structure, and the answer says how to start one', async () => {
    const r = await json(path(), { headers: auth(owner.token) });
    assert(r.status === 404, `expected 404, got ${r.status}`);
    assert(String(r.body?.error?.message).includes('PUT'), `the refusal names the start: ${JSON.stringify(r.body?.error)}`);
});

await test('the AI starts the plan before any code, and the page exists from then on', async () => {
    const r = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ name: 'Talkoolista', purpose: 'Members sign up for shifts.', now: 'Asking about the data' }) });
    assert(r.status === 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const d = r.body.data;
    assert(d.published === false && d.has_draft === false, 'nothing is built or published');
    assert(String(d.page_url).includes(`/v1/appcat/structure?app=${encodeURIComponent(`${owner.name}/${APP}`)}`), `page_url: ${d.page_url}`);
    assert(stepOf(d, 'purpose').state === 'fine', 'the purpose is written');
    assert(stepOf(d, 'data').state === 'missing', 'the data is not stated yet');
    assert(stepOf(d, 'layout').state === 'optional' && stepOf(d, 'look').state === 'optional', 'layout and look are optional');
    assert(stepOf(d, 'build').state === 'progress', 'the work has started');
    assert(stepOf(d, 'visibility').state === 'missing', 'visibility waits for a decision');
    assert(d.steps.length === 8 && d.total === 8, `eight steps (got ${d.steps.length})`);
});

await test('the person picks a look on the page: it waits for the AI and the step says so', async () => {
    const r = await json(path(), { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ choices: { look: { value: 'workbench' } } }) });
    assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const c = r.body.data.plan.choices.look;
    assert(c.value === 'workbench' && c.by === 'owner' && c.state === 'waiting', `the choice: ${JSON.stringify(c)}`);
    assert(stepOf(r.body.data, 'look').state === 'progress', 'the look step is in progress');
    assert(String(stepOf(r.body.data, 'look').said).includes('done'), 'the AI is told what to do');
});

await test('the AI builds it and confirms it: the choice is done and stays the person\'s', async () => {
    const r = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { look: { value: 'workbench', state: 'done' } } }) });
    assert(r.status === 200, `expected 200, got ${r.status}`);
    const c = r.body.data.plan.choices.look;
    assert(c.by === 'owner' && c.state === 'done', `the choice: ${JSON.stringify(c)}`);
    assert(stepOf(r.body.data, 'look').state === 'fine', 'the look step is done');
});

await test('the AI\'s own choice, with its reason, is built at once and says the AI chose it', async () => {
    const r = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { layout: { value: 'work-queue', note: 'The queue is what people do here.' }, nav: { value: 'bottom-bar' } } }) });
    assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const c = r.body.data.plan.choices;
    assert(c.layout.by === 'ai' && c.layout.state === 'done' && c.layout.note.includes('queue'), `layout: ${JSON.stringify(c.layout)}`);
    assert(c.look.value === 'workbench', 'the look stays as it was');
    assert(stepOf(r.body.data, 'layout').state === 'fine', 'the layout step is done');
});

await test('FAILURE: a layout the node does not offer is refused, and the refusal lists the ones it does', async () => {
    const r = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { layout: { value: 'carousel-of-doom' } } }) });
    assert(r.status === 400, `expected 400, got ${r.status}`);
    assert(String(r.body?.error?.message).includes('dashboard'), `the refusal names the layouts: ${JSON.stringify(r.body?.error)}`);
});

await test('a screen no preset fits is written as custom with its description, and custom without one is refused', async () => {
    const bare = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { nav: { value: 'custom' } } }) });
    assert(bare.status === 400, `custom with no note: expected 400, got ${bare.status}`);
    const note = 'One screen: the cube in the middle turns by drag, and the three layers sit beside it. '.repeat(4).trim();
    const r = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { nav: { value: 'custom', note } } }) });
    assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.plan.choices.nav.note === note, 'the description is kept whole');
    const back = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { nav: { value: 'bottom-bar' } } }) });
    assert(back.status === 200, `restoring the nav: ${back.status}`);
});

await test('FAILURE: a frame the node does not offer is refused, naming the frames; stage is kept and answered', async () => {
    const bad = await json(path(), { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ choices: { frame: { value: 'theatre' } } }) });
    assert(bad.status === 400 && String(bad.body?.error?.message).includes('reading'), `an unknown frame: ${bad.status} ${JSON.stringify(bad.body?.error)}`);
    const r = await json(path(), { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ choices: { frame: { value: 'stage' } } }) });
    assert(r.status === 200, `stage: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const c = r.body.data.plan.choices.frame;
    assert(c.value === 'stage' && c.by === 'owner' && c.state === 'waiting', `the frame: ${JSON.stringify(c)}`);
    assert(stepOf(r.body.data, 'layout').state === 'progress' && stepOf(r.body.data, 'layout').detail.frame?.value === 'stage', `the layout step carries it: ${JSON.stringify(stepOf(r.body.data, 'layout'))}`);
    const back = await json(path(), { headers: auth(owner.token) });
    assert(back.body.data.plan.choices.frame.value === 'stage', 'the frame is stored');
    assert(JSON.stringify(back.body.data.values?.frame) === '["pages","tool","stage","reading"]', `values.frame: ${JSON.stringify(back.body.data.values?.frame)}`);
    const built = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { frame: { value: 'stage', state: 'done' } } }) });
    assert(built.status === 200 && built.body.data.plan.choices.frame.by === 'owner' && built.body.data.plan.choices.frame.state === 'done', `the AI builds it: ${JSON.stringify(built.body.data?.plan?.choices?.frame)}`);
});

await test('moments take a list, sorted and without repeats; an unknown id is refused; "" is none', async () => {
    const r = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { moments: { value: 'propose:draft,ask:signIn,propose:draft', note: 'Members sign in, and a message is read before it goes.' } } }) });
    assert(r.status === 200, `a list: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const c = r.body.data.plan.choices.moments;
    assert(c.value === 'ask:signIn,propose:draft' && c.by === 'ai' && c.state === 'done', `the moments: ${JSON.stringify(c)}`);
    assert(Array.isArray(r.body.data.values?.moments) && r.body.data.values.moments.includes('handoff:prompt'), `values.moments: ${JSON.stringify(r.body.data.values?.moments)}`);
    const all = 'handoff:prompt,handoff:say,propose:run,propose:change,propose:extract,propose:draft,ask:device,ask:access,ask:signIn';
    const long = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { moments: { value: all } } }) });
    assert(long.status === 200 && long.body.data.plan.choices.moments.value === all.split(',').sort().join(','), `every moment: ${long.status} ${JSON.stringify(long.body?.error ?? long.body.data.plan.choices.moments)}`);
    const before = (await json(path(), { headers: auth(owner.token) })).body.data.plan.revision;
    const bad = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { moments: { value: 'ask:signIn,ask:telepathy' } } }) });
    assert(bad.status === 400 && String(bad.body?.error?.message).includes('ask:telepathy'), `an unknown moment: ${bad.status} ${JSON.stringify(bad.body?.error)}`);
    const after = (await json(path(), { headers: auth(owner.token) })).body.data.plan.revision;
    assert(before === after, `nothing was written (revision ${before} → ${after})`);
    const none = await json(path(), { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ choices: { moments: { value: '' } } }) });
    assert(none.status === 200 && none.body.data.plan.choices.moments.value === '' && none.body.data.plan.choices.moments.by === 'owner', `none: ${none.status} ${JSON.stringify(none.body?.error ?? none.body.data.plan.choices.moments)}`);
    const clear = await json(path(), { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ choices: { moments: null, frame: null } }) });
    assert(clear.status === 200 && !clear.body.data.plan.choices.moments && !clear.body.data.plan.choices.frame, 'null clears both');
});

await test('the AI draws layouts for the app; the person picks one with a change, and it waits for the AI under its name', async () => {
    const sketch = [{ height: 's', cells: [{ w: 'full', label: 'Vuoro', tone: 'ink' }] }, { height: 'l', cells: [{ w: 'main', label: 'Kuutio', tone: 'sun' }, { w: 'side', label: 'Kerrokset' }] }];
    const proposals = { layout: [
        { id: 'board-layers', name: 'Lauta ja kerrokset', note: 'Kuutio isona, kerrokset vieressä.', sketch },
        { id: 'board-only', name: 'Pelkkä lauta', note: 'Kuutio koko ruudulla.', sketch: [{ height: 'l', cells: [{ w: 'full', label: 'Kuutio', tone: 'sun' }] }] },
    ] };
    const w = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ proposals }) });
    assert(w.status === 200, `proposals: expected 200, got ${w.status}: ${JSON.stringify(w.body?.error)}`);
    assert(w.body.data.plan.proposals.layout.length === 2, 'both options are kept');
    assert(Array.isArray(w.body.data.values?.layout) && w.body.data.values.layout.includes('dashboard'), 'the answer lists the layout values');
    const pick = await json(path(), { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ choices: { layout: { value: 'board-layers', note: 'Kerrokset alle puhelimella.' } } }) });
    assert(pick.status === 200, `the person's pick: ${pick.status} ${JSON.stringify(pick.body?.error)}`);
    const layout = stepOf(pick.body.data, 'layout');
    assert(layout.state === 'progress', `the pick waits for the AI: ${layout.state}`);
    assert(layout.detail.layout.name === 'Lauta ja kerrokset' && layout.detail.layout.note === 'Kerrokset alle puhelimella.' && layout.detail.layout.by === 'owner', `the step names the option and the change: ${JSON.stringify(layout.detail.layout)}`);
});

await test('FAILURE: a list that drops the chosen option, and a choice of an option nobody drew, are refused', async () => {
    const drop = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ proposals: { layout: [{ id: 'board-only', name: 'Pelkkä lauta', note: 'Kuutio koko ruudulla.', sketch: [{ height: 'l', cells: [{ w: 'full' }] }] }] } }) });
    assert(drop.status === 400 && String(drop.body?.error?.message).includes('board-layers'), `dropping the chosen option: ${drop.status} ${JSON.stringify(drop.body?.error)}`);
    const ghost = await json(path(), { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ choices: { layout: { value: 'never-drawn' } } }) });
    assert(ghost.status === 400, `an option nobody drew: expected 400, got ${ghost.status}`);
    const bad = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ proposals: { layout: [{ id: 'dashboard', name: 'x', note: 'y', sketch: [{ height: 'l', cells: [{ w: 'full' }] }] }] } }) });
    assert(bad.status === 400, `a preset's id as an option: expected 400, got ${bad.status}`);
    const back = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ proposals: { layout: null }, choices: { layout: { value: 'work-queue', note: 'The queue is what people do here.' } } }) });
    assert(back.status === 200 && !back.body.data.plan.proposals, `restoring the layout: ${back.status} ${JSON.stringify(back.body?.error)}`);
});

await test('FAILURE: an unknown choice key is refused before anything is written', async () => {
    const before = (await json(path(), { headers: auth(owner.token) })).body.data.plan.revision;
    const r = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ choices: { colour: { value: 'red' } } }) });
    assert(r.status === 400, `expected 400, got ${r.status}`);
    const after = (await json(path(), { headers: auth(owner.token) })).body.data.plan.revision;
    assert(before === after, `nothing was written (revision ${before} → ${after})`);
});

await test('FAILURE: a write on an old revision is refused with the plan as it stands', async () => {
    const r = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ now: 'x', expected_revision: 1 }) });
    assert(r.status === 409 && r.body?.error?.code === 'REVISION_MISMATCH', `expected 409 REVISION_MISMATCH, got ${r.status} ${r.body?.error?.code}`);
});

await test('FAILURE: a stranger can neither read nor write somebody else\'s plan', async () => {
    const g = await json(`/v1/apps/${owner.name}/${APP}/structure`, { headers: auth(stranger.token) });
    assert(g.status === 403, `read: expected 403, got ${g.status}`);
    const p = await json(`/v1/apps/${owner.name}/${APP}/structure`, { method: 'PUT', headers: auth(stranger.token), body: JSON.stringify({ choices: { look: { value: 'flat' } } }) });
    assert(p.status === 403, `write: expected 403, got ${p.status}`);
    const plan = (await json(path(), { headers: auth(owner.token) })).body.data?.plan;
    assert(plan?.choices?.look?.value === 'workbench', `the stranger's write left the look as it was: ${JSON.stringify(plan?.choices?.look)}`);
});

await test('FAILURE: the owner\'s agent without app:write is refused, on the plan and on the list', async () => {
    const r = await json(`/v1/apps/${owner.name}/${APP}/structure`, { method: 'PUT', headers: auth(readOnlyAgent), body: JSON.stringify({ now: 'x' }) });
    assert(r.status === 403, `write: expected 403, got ${r.status}`);
    const plan = (await json(path(), { headers: auth(owner.token) })).body.data?.plan;
    assert(plan && plan.now !== 'x', `the refused write left the plan's now as it was: ${JSON.stringify(plan?.now)}`);
    const l = await json('/v1/app-plans', { headers: auth(readOnlyAgent) });
    assert(l.status === 403, `list: expected 403, got ${l.status}`);
});

await test('FAILURE: a plan write whose purpose is past its length is refused by the schema, before the service', async () => {
    const r = await json(path(), { method: 'PUT', headers: auth(ai), body: JSON.stringify({ purpose: 'x'.repeat(801) }) });
    assert(r.status === 400, `expected 400, got ${r.status}`);
});

await test('the owner lists the apps they started, with the one not published first', async () => {
    const r = await json('/v1/app-plans', { headers: auth(owner.token) });
    assert(r.status === 200, `expected 200, got ${r.status}`);
    const row = (r.body.data.plans as any[]).find(p => p.filename === APP);
    assert(row && row.published === false && row.name === 'Talkoolista' && row.total === 8, `the row: ${JSON.stringify(row)}`);
    const theirs = await json('/v1/app-plans', { headers: auth(stranger.token) });
    assert(!(theirs.body.data.plans as any[]).some(p => p.filename === APP), 'the stranger does not see it');
});

await test('through aimeat_app_manage: structure, structure_set and plans answer what REST answers', async () => {
    const set = await callTool(ai, 'aimeat_app_manage', { action: 'structure_set', filename: APP, data: { summary: 'Shifts are shared, sign-ups are each member\'s own.', personalData: 'yes' } });
    assert(!set.isError, `structure_set: ${set.text}`);
    assert(stepOf(set.data, 'data').state === 'fine', `the data step: ${JSON.stringify(stepOf(set.data, 'data'))}`);
    const read = await callTool(ai, 'aimeat_app_manage', { action: 'structure', filename: APP });
    assert(!read.isError && read.data.plan.data.personalData === 'yes', `structure: ${read.text.slice(0, 200)}`);
    assert(stepOf(read.data, 'requirements').detail.personal === true, 'the requirements step knows about personal data');
    const plans = await callTool(ai, 'aimeat_app_manage', { action: 'plans' });
    assert(!plans.isError && plans.data.plans.some((p: any) => p.filename === APP), `plans: ${plans.text.slice(0, 200)}`);
    const bad = await callTool(ai, 'aimeat_app_manage', { action: 'structure_set', filename: APP, choices: { look: { value: 'no-such-look' } } });
    assert(bad.isError && bad.text.includes('INVALID_INPUT'), `a bad look is refused: ${bad.text.slice(0, 200)}`);
    // The kit's own nav value names its match in the plan; the AI follows it, and the plan reads it back.
    const side = await callTool(ai, 'aimeat_app_manage', { action: 'structure_set', filename: APP, choices: { nav: { value: 'side' } } });
    assert(side.isError && side.text.includes('INVALID_INPUT') && side.text.includes('frame "tool" with nav "rail"'), `nav side: ${side.text.slice(0, 300)}`);
    assert((await callTool(ai, 'aimeat_app_manage', { action: 'structure', filename: APP })).data.plan.choices?.nav?.value !== 'side', 'the refused nav was stored');
    const tool = await callTool(ai, 'aimeat_app_manage', { action: 'structure_set', filename: APP, choices: { frame: { value: 'tool' }, nav: { value: 'rail' } } });
    const after = await callTool(ai, 'aimeat_app_manage', { action: 'structure', filename: APP });
    assert(!tool.isError && after.data.plan.choices.frame.value === 'tool' && after.data.plan.choices.nav.value === 'rail', `the match: ${tool.text.slice(0, 200)}`);
});

await test('after the first publish the steps read the app itself', async () => {
    const pub = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename: APP, name: 'Talkoolista', description: 'structure e2e', content: html('v1') }) });
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const r = await json(path(), { headers: auth(owner.token) });
    assert(r.status === 200 && r.body.data.published === true, `published: ${JSON.stringify(r.body.data?.published)}`);
    assert(stepOf(r.body.data, 'visibility').state === 'fine', 'the visibility is the app\'s listing now');
    assert(stepOf(r.body.data, 'build').detail.version === 1, 'the build step says version 1');
    assert(r.body.data.plan.choices.look.value === 'workbench', 'the choices stay with the plan');
});

await test('deleting the app takes its plan with it', async () => {
    const del = await json(`/v1/apps/${APP}`, { method: 'DELETE', headers: auth(owner.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    const r = await json(path(), { headers: auth(owner.token) });
    assert(r.status === 404, `expected 404 after the delete, got ${r.status}`);
});

const startedPlans = async () => (await json('/v1/app-plans', { headers: auth(owner.token) })).body.data.plans as any[];
const publishApp = async (filename: string, name: string) => {
    const pub = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename, name, description: 'structure e2e', content: html('v1') }) });
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
};

await test('a plan started under the bare name is the published app\'s plan, listed once as published', async () => {
    // The builder starts the plan as `adopt-demo` and the publish makes `adopt-demo.html`. The list
    // showed the published app under "started, not yet published" while its structure page said
    // published, and a second plan under `.html` added a row for every such app.
    const start = await json(`/v1/apps/${owner.name}/adopt-demo/structure`, { method: 'PUT', headers: auth(ai), body: JSON.stringify({ name: 'Adopt', purpose: 'Started before the publish.', choices: { look: { value: 'workbench' } } }) });
    assert(start.status === 201, `start ${start.status}: ${JSON.stringify(start.body?.error)}`);
    await publishApp('adopt-demo.html', 'Adopt');
    const rows = (await startedPlans()).filter(p => p.filename.startsWith('adopt-demo'));
    assert(rows.length === 1, `FAILURE: one row for the app, got ${JSON.stringify(rows)}`);
    assert(rows[0].published === true && rows[0].filename === 'adopt-demo.html', `FAILURE: the row is the published app: ${JSON.stringify(rows[0])}`);
    const page = await json(`/v1/apps/${owner.name}/adopt-demo.html/structure`, { headers: auth(owner.token) });
    assert(page.status === 200 && page.body.data.published === true, `the page: ${page.status}`);
    assert(page.body.data.plan?.purpose === 'Started before the publish.' && page.body.data.plan.choices.look.value === 'workbench', `the plan carries on: ${JSON.stringify(page.body.data.plan)}`);
    const write = await callTool(ai, 'aimeat_app_manage', { action: 'structure_set', filename: 'adopt-demo', now: 'Adding the second view' });
    assert(!write.isError && write.data.plan.purpose === 'Started before the publish.', `a write after the publish continues the plan: ${write.text.slice(0, 200)}`);
    assert((await startedPlans()).filter(p => p.filename.startsWith('adopt-demo')).length === 1, 'still one row after the write');
    await json('/v1/apps/adopt-demo.html', { method: 'DELETE', headers: auth(owner.token) });
});

await test('FAILURE: reading name.html leaves the plan of an app named exactly name where it is', async () => {
    // An app with no extension and an HTML app of the same name are two apps with two plans.
    const json1 = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename: 'keep-demo', mime_type: 'application/json', name: 'Keep', description: 'structure e2e', content: Buffer.from('{"a":1}').toString('base64') }) });
    assert(json1.status === 201 && json1.body.data.filename === 'keep-demo', `the JSON app: ${json1.status} ${JSON.stringify(json1.body?.data?.filename ?? json1.body?.error)}`);
    const start = await json(`/v1/apps/${owner.name}/keep-demo/structure`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ name: 'Keep', purpose: 'The plan of the JSON app.' }) });
    assert(start.status === 201, `start ${start.status}: ${JSON.stringify(start.body?.error)}`);
    await publishApp('keep-demo.html', 'Keep page');
    await json(`/v1/apps/${owner.name}/keep-demo.html/structure`, { headers: auth(owner.token) });
    const kept = await json(`/v1/apps/${owner.name}/keep-demo/structure`, { headers: auth(owner.token) });
    assert(kept.body.data?.plan?.purpose === 'The plan of the JSON app.', `FAILURE: the JSON app keeps its plan, got ${JSON.stringify(kept.body.data?.plan ?? kept.body.error)}`);
    for (const f of ['keep-demo.html', 'keep-demo']) await json(`/v1/apps/${f}`, { method: 'DELETE', headers: auth(owner.token) });
});

await test('deleting an app takes the plan started under its bare name too', async () => {
    const start = await json(`/v1/apps/${owner.name}/sweep-demo/structure`, { method: 'PUT', headers: auth(ai), body: JSON.stringify({ name: 'Sweep', purpose: 'Deleted with its app.' }) });
    assert(start.status === 201, `start ${start.status}: ${JSON.stringify(start.body?.error)}`);
    await publishApp('sweep-demo.html', 'Sweep');
    const del = await json('/v1/apps/sweep-demo.html', { method: 'DELETE', headers: auth(owner.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    const left = (await startedPlans()).filter(p => p.filename.startsWith('sweep-demo'));
    assert(left.length === 0, `FAILURE: no plan of the deleted app is listed, got ${JSON.stringify(left)}`);
});

await test('a plan started under a name the app was never published as is removed, and the app stays', async () => {
    // structure_clear removes the plan under the bare name, the one this action is for, and never the app.
    const bare = `/v1/apps/${owner.name}/leftover-demo/structure`;
    const start = await json(bare, { method: 'PUT', headers: auth(ai), body: JSON.stringify({ name: 'Leftover', purpose: 'A plan under the bare name.' }) });
    assert(start.status === 201, `start ${start.status}: ${JSON.stringify(start.body?.error)}`);
    await publishApp('leftover-demo.html', 'Leftover');
    const theirs = await json(`/v1/apps/${owner.name}/leftover-demo/structure`, { method: 'DELETE', headers: auth(stranger.token) });
    assert(theirs.status === 403, `FAILURE: another account is refused 403, got ${theirs.status}: ${JSON.stringify(theirs.body?.error)}`);
    const clear = await callTool(ai, 'aimeat_app_manage', { action: 'structure_clear', filename: 'leftover-demo' });
    assert(!clear.isError && clear.data.removed === true && clear.data.app === `${owner.name}/leftover-demo`, `structure_clear: ${clear.text}`);
    assert(!(await startedPlans()).some(p => p.filename.startsWith('leftover-demo')), 'the plan is gone from the list');
    const app = await json('/v1/apps/' + owner.name + '/leftover-demo.html', { headers: auth(owner.token) });
    assert(app.status === 200, `the app stays: ${app.status}`);
    await json('/v1/apps/leftover-demo.html', { method: 'DELETE', headers: auth(owner.token) });
});

await test('cleanup: the test accounts go', async () => {
    for (const p of [owner, stranger]) await json(`/v1/owners/${p.name}`, { method: 'DELETE', headers: auth(p.token) });
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
