/**
 * @file e2e-remake-home.ts
 * @description E2E for the welcome mat and the home state (aimeat_remake/03-welcome-mat.md +
 *   06-koti-feed-suostumus.md, phases 2–3). A live agent and its Hello MCP proof initialize the
 *   connected home. The personal webpage is optional, and useful notes retain owner isolation.
 *
 *   The six fixtures the phase names, end to end against the running node: clean HTML, HTML in a
 *   fenced code block, HTML buried in chatter, HTML with no <head> metadata, a body fragment with
 *   no doctype, and plain prose. The first five are accepted; the sixth is refused with a message
 *   naming what was missing.
 *
 *   Failure modes covered:
 *     - a live agent and its connection proof initialize a home without a webpage;
 *     - a refused paste still counts but never blocks connecting an AI;
 *     - the portfolio accepts an upload from an owner with NO agent (the old 400 NO_AGENT would
 *       have blocked the entire path);
 *     - an agent token cannot paste the mat on the person's behalf.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-remake-home
 * @version-history
 *   2026-12-25 — Rule 2b: the unknown room is sent by the account that entered none, and its home still shows none.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-11-15 — Audit M060, M061: an agent token is refused ai-client, room and both ui-track routes; a fresh account's feed holds only its own account_created row.
 *   v1.4.0 — 2026-10-17 — The stored page is read at html.url with the owner's session, and an
 *     anonymous read is refused. The old assertion read it anonymously, which was the hole itself
 *     (plan doc-mvcn6c7e4e5q, V0.3).
 *   v1.3.0 — 2026-10-11 — The Gemini app is region-dependent (Jouni's ruling, 2026-10-11): naming it
 *     raises the `conditions` question, "no" reaches B and is kept, "yes" reaches A. The Copilot app
 *     holds the "variant that cannot connect" case alone.
 *   v1.2.0 — 2026-10-03 — Phase 1b: the pasted card's private profile block fills journey.state
 *     (merged, never overwritten with an empty answer) and is removed from the published page; a
 *     paste without the block, or with a broken one, writes nothing.
 *   2026-09-09: Home journey starts with a connected AI; useful prompts and account settings are within reach.
 *   v1.1.0 — 2026-08-10 — Cover the JSON door on PUT /v1/portfolio/upload (happy path read back
 *     through the public endpoint, plus the missing-field refusal). It is the only shape an MCP
 *     agent can send, so without it aimeat_portfolio_publish had no connector half.
 *   v1.0.0 — 2026-08-07 — Initial (remake phases 2–3).
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner as registerWithPassword } from './helpers/owner-login.js';
import { expectHiddenFromOther } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const stamp = Date.now() % 100000;

const ownerMat = `hmmat${stamp}`;      // walks the happy path
const ownerFail = `hmfail${stamp}`;    // only ever pastes junk
const ownerAgent = `hmag${stamp}`;     // has an agent, tries to paste with its token

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
        ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

const auth = (token: string, opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${token}` } });

async function registerOwner(name: string): Promise<string> {
    return (await registerWithPassword(BASE, name)).token;
}

const paste = (token: string, text: string) =>
    json('/v1/home/welcome-mat', auth(token, { method: 'POST', body: JSON.stringify({ paste: text }) }));

const homeState = async (token: string) => {
    const { status, body } = await json('/v1/home/state', auth(token));
    assert(status === 200, `home state ${status}: ${JSON.stringify(body.error)}`);
    return body.data.state;
};

/** A full page as the prompt asks for it, with the client field parameterized. */
const page = (client: string, model = 'claude-opus-5') => `<!doctype html>
<html lang="fi">
<head>
  <meta charset="utf-8">
  <title>Tervetuloa</title>
  <meta name="aimeat-welcome-mat" content="1">
  <meta name="ai-model" content="${model}">
  <meta name="ai-vendor" content="anthropic">
  <meta name="ai-client" content="${client}">
  <meta name="ai-can-mcp" content="yes">
</head>
<body><h1>Moi</h1><p>Rakennan tänne työkaluja.</p></body>
</html>`;

let tokenMat = '';
let tokenFail = '';
let tokenAgentOwner = '';
let agentToken = '';

console.log('\n=== Remake Home E2E (phases 2–3: the welcome mat) ===\n');
console.log('Phase 0: a fresh account has no home');

await test('Register owners', async () => {
    tokenMat = await registerOwner(ownerMat);
    tokenFail = await registerOwner(ownerFail);
    tokenAgentOwner = await registerOwner(ownerAgent);
});

await test('A brand-new account is on step 1 with nothing done', async () => {
    const s = await homeState(tokenMat);
    assert(s.initialized === false, 'a new account must not have an initialized home');
    assert(s.step === 'first-agent', `first step is connecting the AI, got ${s.step}`);
    assert(s.mat.done === false && s.mat.attempts === 0, `mat must be untouched: ${JSON.stringify(s.mat)}`);
    assert(s.agent === null, 'a new account has no agent');
    assert(s.helloMcp === false, 'nothing has proved a connection yet');
    assert(s.track === 'remake', `new accounts are on the remake path, got ${s.track}`);
});

console.log('\nPhase 1: the six fixtures');

await test('FIXTURE 1 — clean HTML with the markers is accepted (level 1)', async () => {
    const body = `<!-- AIMEAT WELCOME MAT BEGIN -->\n${page('claude.ai')}\n<!-- AIMEAT WELCOME MAT END -->`;
    const { status, body: r } = await paste(tokenMat, body);
    assert(status === 200, `paste ${status}: ${JSON.stringify(r.error)}`);
    assert(r.data.level === 1, `expected level 1, got ${r.data.level}`);
    assert(r.data.saved === true, 'the mat must be saved');
    assert(r.data.meta.client === 'claude.ai', `client read from the page: ${JSON.stringify(r.data.meta)}`);
    assert(r.data.branch === 'A', `claude.ai is MCP-capable → branch A, got ${r.data.branch}`);
    assert(r.data.attempts === 1, `first attempt, got ${r.data.attempts}`);
});

await test('...and the mat is now the portfolio, readable without an agent', async () => {
    const { status, body } = await json(`/v1/portfolio/data/${ownerMat}`);
    assert(status === 200, `portfolio ${status}: ${JSON.stringify(body.error)}`);
    assert(body.data.has_html === true, 'the mat must be there as HTML');
    assert(String(body.data.portfolio_html).includes('<h1>Moi</h1>'), 'the stored page must be the page pasted');
});

await test('...and the home advanced to step 2 but is NOT initialized', async () => {
    const s = await homeState(tokenMat);
    assert(s.mat.done === true, 'the mat is done');
    assert(s.step === 'first-agent', `next step is the agent, got ${s.step}`);
    assert(s.initialized === false, 'a mat alone must never initialize a home');
});

await test('FIXTURE 2 — HTML in a fenced code block (level 2)', async () => {
    const t = await registerOwner(`hmf2${stamp}`);
    const body = `Here is your welcome mat!\n\n\`\`\`html\n${page('Claude Desktop')}\n\`\`\`\n\nWant changes?`;
    const { status, body: r } = await paste(t, body);
    assert(status === 200, `paste ${status}: ${JSON.stringify(r.error)}`);
    assert(r.data.level === 2, `expected level 2, got ${r.data.level}`);
    assert(r.data.branch === 'A', `Claude Desktop → A, got ${r.data.branch}`);
});

await test('FIXTURE 3 — HTML buried in chatter, no fence (level 3)', async () => {
    const t = await registerOwner(`hmf3${stamp}`);
    const body = `Absolutely, here you go.\n\n${page('ChatGPT')}\n\nPaste that into the box.`;
    const { status, body: r } = await paste(t, body);
    assert(status === 200, `paste ${status}: ${JSON.stringify(r.error)}`);
    assert(r.data.level === 3, `expected level 3, got ${r.data.level}`);
    assert(!String(r.data.portfolio_url).includes('Absolutely'), 'sanity');
    // ChatGPT needs a paid tier: that is a QUESTION, never a refusal.
    assert(r.data.branch === 'ask' && r.data.question === 'paid-plan',
        `ChatGPT must be asked about the tier, got ${JSON.stringify(r.data)}`);
});

await test('FIXTURE 4 — a page with no <head> metadata is still accepted', async () => {
    const t = await registerOwner(`hmf4${stamp}`);
    const body = '<!doctype html><html><head><title>Mat</title></head><body><h1>Hei</h1><p>Tässä.</p></body></html>';
    const { status, body: r } = await paste(t, body);
    assert(status === 200, `paste ${status}: ${JSON.stringify(r.error)}`);
    assert(r.data.meta.client === null, 'no client field on the page');
    // Unknown app → ask which one. Never straight to B.
    assert(r.data.branch === 'ask' && r.data.question === 'which-client',
        `a page with no client must ask, got ${JSON.stringify(r.data)}`);
});

await test('FIXTURE 5 — a body fragment with no doctype is wrapped and accepted (level 4)', async () => {
    const t = await registerOwner(`hmf5${stamp}`);
    const { status, body: r } = await paste(t, 'Here you go:\n\n<body><h1>Moi</h1><p>Kotini.</p></body>\n\nEnjoy!');
    assert(status === 200, `paste ${status}: ${JSON.stringify(r.error)}`);
    assert(r.data.level === 4 && r.data.wrapped === true, `expected a wrapped level 4, got ${JSON.stringify(r.data)}`);
});

await test('FIXTURE 6 — plain prose is REFUSED, and the refusal says what was missing', async () => {
    const { status, body: r } = await paste(tokenFail,
        'A welcome mat is a great idea! Start with a warm greeting and a short paragraph about yourself.');
    assert(status === 400, `prose must be refused, got ${status}`);
    assert(r.error.code === 'WELCOME_MAT_UNREADABLE', `code: ${JSON.stringify(r.error)}`);
    const missing = r.error.details?.missing ?? [];
    assert(missing.includes('doctype') && missing.includes('html-tag') && missing.includes('body-tag'),
        `the refusal must name what was missing, got ${JSON.stringify(missing)}`);
    assert(r.error.details?.attempts === 1, `attempts must be counted, got ${JSON.stringify(r.error.details)}`);
});

console.log('\nPhase 1b: the interview answers in the pasted card go to journey.state');

/** The private profile block the welcome-mat prompt asks for, inside the page's <head>. */
const profileBlock = (answers: Record<string, unknown>) =>
    `<script type="application/json" id="aimeat-profile">${JSON.stringify(answers)}</script>`;
const pageWith = (headExtra: string) => page('ChatGPT').replace('</head>', `  ${headExtra}\n</head>`);
const journeyRecord = async (token: string) => {
    const { status, body } = await json('/v1/memory/journey.state?soft=1', auth(token));
    assert(status === 200, `journey.state read ${status}: ${JSON.stringify(body.error)}`);
    return body.data;
};
const ownerProfile = `hmprof${stamp}`;
let tokenProfile = '';

await test('A paste with the profile block fills journey.state, merged with what is there', async () => {
    tokenProfile = await registerOwner(ownerProfile);
    // What the home page and the person's AI wrote before: the road, a want, and one answer.
    const seed = await json('/v1/memory', auth(tokenProfile, { method: 'POST', body: JSON.stringify({
        key: 'journey.state', visibility: 'private',
        value: { road: 'prompt', want: 'less phone work', unclear: 'VAT on catering', work: 'old words' },
    }) }));
    assert(seed.status === 201, `seed ${seed.status}: ${JSON.stringify(seed.body.error)}`);
    const block = profileBlock({
        work: 'I run a bakery\nwith two staff', needs: 'take orders without the phone',
        challenges: ['orders get lost', 'no time for the books'], repetitive: 'typing order confirmations',
        unclear: '   ', extra: 'ignored',
    });
    const { status, body: r } = await paste(tokenProfile, pageWith(block));
    assert(status === 200, `paste ${status}: ${JSON.stringify(r.error)}`);
    assert(JSON.stringify(r.data.profile_saved) === JSON.stringify(['work', 'needs', 'challenges', 'repetitive']),
        `the answer names what it saved: ${JSON.stringify(r.data.profile_saved)}`);
    const s = await json('/v1/home/state', auth(tokenProfile));
    const p = s.body.data.journey.profile;
    assert(p.work === 'I run a bakery with two staff', `work, on one line and replacing the old words: ${p.work}`);
    assert(p.needs === 'take orders without the phone', `needs: ${p.needs}`);
    assert(p.challenges === 'orders get lost; no time for the books', `a list is joined: ${p.challenges}`);
    assert(p.repetitive === 'typing order confirmations', `repetitive: ${p.repetitive}`);
    assert(p.unclear === 'VAT on catering', `an empty answer never overwrites a stored one: ${p.unclear}`);
    const rec = await journeyRecord(tokenProfile);
    assert(rec.value.road === 'prompt' && rec.value.want === 'less phone work',
        `the other fields are kept: ${JSON.stringify(rec.value)}`);
    assert(!('extra' in rec.value), `an unknown field from the paste is not stored: ${JSON.stringify(rec.value)}`);
});

await test('...and the private answers never reach the published page', async () => {
    const { status, body } = await json(`/v1/portfolio/data/${ownerProfile}`);
    assert(status === 200, `portfolio ${status}: ${JSON.stringify(body.error)}`);
    const stored = String(body.data.portfolio_html);
    assert(stored.includes('<h1>Moi</h1>'), 'the page itself is stored');
    assert(!stored.includes('aimeat-profile') && !stored.includes('orders get lost'),
        'the profile block is removed before the page is stored');
});

await test('FAILURE MODE: a paste without the block changes nothing in journey.state', async () => {
    const before = await journeyRecord(tokenProfile);
    const { status } = await paste(tokenProfile, page('ChatGPT'));
    assert(status === 200, `paste ${status}`);
    const after = await journeyRecord(tokenProfile);
    assert(after.version === before.version, `no write without the block: v${before.version} → v${after.version}`);
    assert(sameJson(after.value, before.value), 'the record is unchanged');
});

await test('FAILURE MODE: a broken block changes nothing, and still never reaches the page', async () => {
    const before = await journeyRecord(tokenProfile);
    const broken = '<script type="application/json" id="aimeat-profile">{"work": "secret words",</script>';
    const { status } = await paste(tokenProfile, pageWith(broken));
    assert(status === 200, `a page with a broken block is still a page: ${status}`);
    const after = await journeyRecord(tokenProfile);
    assert(after.version === before.version, `no write from a broken block: v${before.version} → v${after.version}`);
    const { body } = await json(`/v1/portfolio/data/${ownerProfile}`);
    assert(!String(body.data.portfolio_html).includes('secret words'), 'the broken block is removed too');
});

await test('A first paste with the block makes the record when none exists', async () => {
    const t = await registerOwner(`hmprof2${stamp}`);
    const { status } = await paste(t, pageWith(profileBlock({ work: 'Teacher', needs: '' })));
    assert(status === 200, `paste ${status}`);
    const rec = await journeyRecord(t);
    assert(rec.exists !== false && rec.value?.work === 'Teacher', `record made: ${JSON.stringify(rec)}`);
    assert(!('needs' in rec.value), `an empty answer is not stored: ${JSON.stringify(rec.value)}`);
});

console.log('\nPhase 2: there is no way past the gate');

await test('A refused paste leaves the account with no home, and attempts accumulate', async () => {
    await paste(tokenFail, 'still not html');
    const { body: r } = await paste(tokenFail, 'nor this');
    assert(r.error.details.attempts === 3, `three refusals must count as three, got ${r.error.details.attempts}`);
    const s = await homeState(tokenFail);
    assert(s.mat.done === false, 'no mat exists');
    assert(s.mat.result === 'failed', `the latest outcome is a failure, got ${s.mat.result}`);
    assert(s.step === 'first-agent', 'an optional page failure must not block connecting the AI');
    assert(s.initialized === false, 'an account without an AI connection is not initialized');
});

await test('There is no skip: no field, no value, no route grants a home', async () => {
    // Every shape a "skip" could take, refused. If any of these ever succeeds, the product has
    // quietly acquired the escape hatch the design removed on purpose.
    for (const attempt of [
        { paste: '' },
        { paste: null },
        { skip: true },
        { paste: 'x', skip: true },
        { paste: 'x', result: 'skipped' },
        {},
    ]) {
        const { status } = await json('/v1/home/welcome-mat',
            auth(tokenFail, { method: 'POST', body: JSON.stringify(attempt) }));
        assert(status === 400, `${JSON.stringify(attempt)} must be refused, got ${status}`);
    }
    assert((await homeState(tokenFail)).initialized === false, 'still homeless');
});

await test('An agent without Hello MCP proof does not initialize the home', async () => {
    // The second gate. An agent record alone is not a working connection: the proof is a write
    // that came THROUGH the connection, which is the only thing a person cannot fake by clicking.
    const reg = await json('/v1/agents', auth(tokenAgentOwner, {
        method: 'POST',
        body: JSON.stringify({ name: 'hmagent', owner: ownerAgent, capabilities: ['actions'], scopes: ['*'], model: 'test-model' }),
    }));
    assert(reg.status === 201, `agent register ${reg.status}: ${JSON.stringify(reg.body)}`);
    const gaii = reg.body.data.agent.gaii;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(reg.body.data.private_key, gaii + ts) }),
    });
    assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);
    agentToken = tok.body.data.token;

    const s = await homeState(tokenAgentOwner);
    assert(s.mat.done === false && s.agent !== null, `setup: agent without optional page, got ${JSON.stringify(s)}`);
    assert(s.helloMcp === false, 'no proof key has been written');
    assert(s.initialized === false, 'THE SECOND GATE: an agent without a proven connection is not a home');
});

await test('...and once the agent writes the proof key through its own session, the home IS initialized', async () => {
    const w = await json('/v1/memory', auth(agentToken, {
        method: 'POST',
        body: JSON.stringify({ key: 'onboarding.hello_mcp', value: { ok: true }, visibility: 'private' }),
    }));
    assert(w.status === 201, `hello_mcp write ${w.status}: ${JSON.stringify(w.body)}`);
    const s = await homeState(tokenAgentOwner);
    assert(s.helloMcp === true, 'the proof key must be visible owner-scope');
    assert(s.mat.done === false, 'a working AI must unlock the home without a welcome mat');
    assert(s.initialized === true, `live agent and proof initialize the home, got ${JSON.stringify(s)}`);
    assert(s.step === null, `an initialized home has no next step, got ${s.step}`);
});

await test('Adding the optional page afterwards preserves the connected home', async () => {
    const p = await paste(tokenAgentOwner, page('Cursor'));
    assert(p.status === 200, `optional paste ${p.status}`);
    const s = await homeState(tokenAgentOwner);
    assert(s.initialized === true && s.mat.done === true, 'the optional page enriches an already connected home');
});

await test('The first useful note appears for its owner and stays private to that account', async () => {
    const value = { title: 'Project preference', text: 'Show the conclusion first, then the evidence.' };
    const write = await json('/v1/memory', auth(agentToken, {
        method: 'POST', body: JSON.stringify({ key: 'home.first-note', value, visibility: 'private' }),
    }));
    assert(write.status === 201, `first useful note: ${write.status}`);
    const read = await json('/v1/memory/home.first-note?soft=1', auth(tokenAgentOwner));
    assert(read.status === 200 && read.body.data.value.text === value.text, 'home must read the actual agent-written note');
    const other = await json('/v1/memory/home.first-note?soft=1', auth(tokenFail));
    assert(other.body.data.exists === false, 'another home must not see this private result');
    const direct = await json(`/v1/memory/${encodeURIComponent(`hmagent#${ownerAgent}@${NODE_ID}`)}/home.first-note`, auth(tokenFail));
    expectHiddenFromOther(direct, 'a direct cross-owner read must be refused (f-2026-11-26-public-memory-read-private-record-existence)');
    const home = await json('/v1/home/state', auth(agentToken));
    assert(home.status === 403, `agent scope must not grant the account holder home: ${home.status}`);
});

console.log('\nPhase 3: who may paste, and the portfolio without an agent');

await test('An AGENT token cannot paste the mat on the person\'s behalf (403)', async () => {
    // The mat is evidence that a human has an AI, so pasting it is the owner's act.
    const before = JSON.stringify((await homeState(tokenAgentOwner)).mat);
    const { status } = await json('/v1/home/welcome-mat', auth(agentToken, { method: 'POST', body: JSON.stringify({ paste: page('claude.ai') }) }));
    assert(status === 403, `an agent token must be refused, got ${status}`);
    assert(JSON.stringify((await homeState(tokenAgentOwner)).mat) === before, 'the refused paste changed the mat');
});

await test('An AGENT token is refused the other owner-session routes of the home (403 each)', async () => {
    const calls: Array<[string, string, unknown]> = [
        ['POST', '/v1/home/ai-client', { client: 'claude', paid: true }],
        ['POST', '/v1/home/room', { room: 'learn' }],
        ['GET', '/v1/home/ui-track', undefined],
        ['PUT', '/v1/home/ui-track', { track: 'simple' }],
    ];
    for (const [method, path, body] of calls) {
        const r = await json(path, auth(agentToken, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
        assert(r.status === 403 && r.body?.error?.code === 'ACCESS_DENIED', `${method} ${path} with an agent token: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
});

await test('PUT /v1/portfolio/upload works for an owner with NO agent (was 400 NO_AGENT)', async () => {
    const name = `hmpf${stamp}`;
    const t = await registerOwner(name);
    const html = '<!doctype html><html><head><title>t</title></head><body><h1>direct upload</h1></body></html>';
    const res = await fetch(`${BASE}/v1/portfolio/upload`, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/html', Authorization: `Bearer ${t}` },
        body: html,
    });
    assert(res.status === 200, `upload without an agent must succeed, got ${res.status}`);
    const cfg = await json('/v1/portfolio/config', auth(t));
    assert(cfg.status === 200, `config read ${cfg.status}`);
});

await test('The same upload as JSON { html } — the door an MCP agent can reach', async () => {
    // The connector has one JSON dispatch point for every request, tunnel included, so a raw
    // text/html PUT is not a request it can make. Without this door aimeat_portfolio_publish sat
    // on the agent surface with no way to carry it out.
    const name = `hmjson${stamp}`;
    const t = await registerOwner(name);
    const html = '<!doctype html><html><head><title>t</title></head><body><h1>json upload</h1></body></html>';
    const up = await json('/v1/portfolio/upload', auth(t, { method: 'PUT', body: JSON.stringify({ html }) }));
    assert(up.status === 200, `json upload ${up.status}: ${JSON.stringify(up.body.error)}`);

    // The file and the switch are two things: uploading a page does not publish it, and the public
    // reader refuses until the owner has turned the portfolio on. Asserted BETWEEN the upload and the
    // enable, because that is the only moment the difference exists — the comment above claimed this
    // rule and nothing measured it, so a portfolio that published on upload would have passed.
    const beforeEnable = await json(`/v1/portfolio/data/${name}`);
    assert(beforeEnable.status === 404,
        `an uploaded but not-yet-enabled portfolio must not serve, got ${beforeEnable.status}: ${JSON.stringify(beforeEnable.body)}`);
    assert(!JSON.stringify(beforeEnable.body).includes('json upload'),
        'and the page bytes must not leak in the refusal');

    // The config read says where the stored page IS, even while it is not published: the Portfolio
    // tab previews from this address, and a page taken off the web must still be previewable.
    const before = await json('/v1/portfolio/config', auth(t));
    assert(before.status === 200 && before.body.data.html && typeof before.body.data.html.url === 'string',
        `config must carry html.url for a stored page, got ${JSON.stringify(before.body.data)}`);
    assert(before.body.data.html.size_kb >= 0 && typeof before.body.data.html.stored_at === 'string', 'html carries size_kb and stored_at');
    // The owner previews it with their session. The file is theirs, not public: this assertion read
    // it anonymously until 2026-10-17, which was the hole itself, a page not yet on the web readable
    // by anyone at its file address (plan doc-mvcn6c7e4e5q, V0.3).
    const file = await fetch(`${BASE}${before.body.data.html.url}`, auth(t));
    assert(file.status === 200, `the owner must read the stored page at html.url, got ${file.status}`);
    assert((await file.text()).includes('<h1>json upload</h1>'), 'and it must be the page that was sent');
    const anonFile = await fetch(`${BASE}${before.body.data.html.url}`);
    assert(anonFile.status === 404, `a page not on the web must not be readable anonymously at its file address, got ${anonFile.status}`);

    const cfg = await json('/v1/portfolio/config', auth(t, { method: 'PUT', body: JSON.stringify({ enabled: true }) }));
    assert(cfg.status === 200, `enable ${cfg.status}: ${JSON.stringify(cfg.body.error)}`);

    // Read it back through the public door: an accepted write that serves nothing is not a publish.
    const { status, body } = await json(`/v1/portfolio/data/${name}`);
    assert(status === 200, `portfolio read ${status}: ${JSON.stringify(body.error)}`);
    assert(body.data.has_html === true, 'the page must be found');
    assert(String(body.data.portfolio_html).includes('<h1>json upload</h1>'), 'and it must be the page that was sent');
});

await test('FAILURE MODE: JSON with no html field is refused, and the refusal says which field', async () => {
    // The message matters as much as the status here. "Content-Type must be text/html" is also a
    // 400 INVALID_INPUT, so a test that checked only the code would pass against a node that had
    // never accepted JSON at all, and would prove nothing about this door.
    const t = await registerOwner(`hmjbad${stamp}`);
    const { status, body } = await json('/v1/portfolio/upload',
        auth(t, { method: 'PUT', body: JSON.stringify({ page: 'wrong field name' }) }));
    assert(status === 400, `expected 400, got ${status}`);
    assert(body.error.code === 'INVALID_INPUT', `code: ${body.error?.code}`);
    assert(/html is required/.test(body.error.message), `the refusal must name the field, got: ${body.error?.message}`);
});

await test('A mat made BEFORE an agent stays visible AFTER one arrives', async () => {
    // The write lands under the GHII while there is no agent and under the agent afterwards, so
    // this is the case where a naive reader would lose the first thing the person ever made.
    const name = `hmord${stamp}`;
    const t = await registerOwner(name);
    const p = await paste(t, page('claude.ai'));
    assert(p.status === 200, `paste ${p.status}: ${JSON.stringify(p.body.error)}`);

    const reg = await json('/v1/agents', auth(t, {
        method: 'POST',
        body: JSON.stringify({ name: 'later', owner: name, capabilities: ['actions'], scopes: ['*'], model: 'test-model' }),
    }));
    assert(reg.status === 201, `agent register ${reg.status}`);

    const { status, body } = await json(`/v1/portfolio/data/${name}`);
    assert(status === 200, `portfolio after the agent arrived: ${status} ${JSON.stringify(body.error)}`);
    assert(body.data.has_html === true, 'the mat must still be found');
    assert(String(body.data.portfolio_html).includes('<h1>Moi</h1>'), 'and it must be the same page');
});

console.log('\nPhase 4: answering the question');

await test('Naming a capable app moves an asked account to branch A', async () => {
    const t = await registerOwner(`hmask${stamp}`);
    const p = await paste(t, '<!doctype html><html><head><title>x</title></head><body><p>hei</p></body></html>');
    assert(p.body.data.question === 'which-client', `setup: must be asked, got ${JSON.stringify(p.body.data)}`);

    const a = await json('/v1/home/ai-client', auth(t, { method: 'POST', body: JSON.stringify({ client: 'Claude Desktop' }) }));
    assert(a.status === 200, `answer ${a.status}: ${JSON.stringify(a.body.error)}`);
    assert(a.body.data.branch === 'A', `Claude Desktop → A, got ${JSON.stringify(a.body.data)}`);
    const s = await homeState(t);
    assert(s.ai.source === 'asked', `the answer is recorded as asked, got ${s.ai?.source}`);
    assert(s.branch === 'A', `branch recorded, got ${s.branch}`);
});

await test('"I am not sure" tries branch A rather than turning the person away', async () => {
    const t = await registerOwner(`hmdk${stamp}`);
    await paste(t, '<!doctype html><html><head><title>x</title></head><body><p>hei</p></body></html>');
    const a = await json('/v1/home/ai-client', auth(t, { method: 'POST', body: JSON.stringify({ client: 'dont-know' }) }));
    assert(a.body.data.branch === 'A', `an unsure answer must try A, got ${JSON.stringify(a.body.data)}`);
});

await test('Only a stated missing tier reaches branch B', async () => {
    const t = await registerOwner(`hmb${stamp}`);
    const p = await paste(t, page('ChatGPT', 'gpt-5'));
    assert(p.body.data.question === 'paid-plan', `setup: tier question, got ${JSON.stringify(p.body.data)}`);
    const a = await json('/v1/home/ai-client', auth(t, { method: 'POST', body: JSON.stringify({ has_paid_plan: false }) }));
    assert(a.body.data.branch === 'B', `no tier → B, got ${JSON.stringify(a.body.data)}`);
    const s = await homeState(t);
    assert(s.branch === 'B' && s.initialized === false, 'branch B is not a home');
    assert(s.step === 'first-agent', `the current path connects an AI independently of the page, got ${s.step}`);
});

// One name, two apps (2026-09-18). A page made in Gemini used to read as an unknown app: the person
// was asked "which app", picked "something else", was sent down the MCP road and failed once
// before the prompt-driven road opened. The name now raises one question, and only their own
// answer decides. The page below is a MODEL's claim, which is why it may not reach B by itself.
await test('A page made in Gemini asks which Gemini, and the person\'s answer decides', async () => {
    const t = await registerOwner(`hmgem${stamp}`);
    const p = await paste(t, page('Gemini', 'gemini-2.5-pro'));
    assert(p.body.data.branch === 'ask' && p.body.data.question === 'which-variant',
        `a Gemini page raises the variant question, got ${JSON.stringify(p.body.data)}`);
    assert(p.body.data.family === 'gemini', `the family is named, got ${p.body.data.family}`);
    const ids = (p.body.data.variant_options ?? []).map((o: { id: string }) => o.id);
    assert(ids.includes('gemini-app') && ids.includes('gemini-cli'), `both apps are offered, got ${ids.join(', ')}`);

    // The Gemini app connects over MCP in the United States only (Jouni's ruling, 2026-10-11), so
    // naming it asks about Google's conditions; until then this answer went straight to B.
    const a = await json('/v1/home/ai-client', auth(t, { method: 'POST', body: JSON.stringify({ client: 'gemini-app' }) }));
    assert(a.status === 200, `answer ${a.status}: ${JSON.stringify(a.body.error)}`);
    assert(a.body.data.branch === 'ask' && a.body.data.question === 'conditions' && a.body.data.tool_id === 'gemini-app',
        `the Gemini app → the conditions question, got ${JSON.stringify(a.body.data)}`);
    const n = await json('/v1/home/ai-client', auth(t, { method: 'POST', body: JSON.stringify({ meets_conditions: false }) }));
    assert(n.body.data.branch === 'B' && n.body.data.reason === 'conditions-missing',
        `outside the conditions → B on the person's own word, got ${JSON.stringify(n.body.data)}`);
    const s = await homeState(t);
    assert(s.branch === 'B', `branch recorded, got ${s.branch}`);
    assert(s.ai.source === 'asked' && s.ai.client === 'gemini-app', `their answer is what is kept, got ${JSON.stringify(s.ai)}`);
    // The second answer (about the same app) is kept too, so the state recomputes B from it.
    assert(s.needsBetterApp === true, `the "no" is kept and still reads as B, got ${s.needsBetterApp}`);
});

await test('The Gemini app in the United States goes to branch A', async () => {
    const t = await registerOwner(`hmgus${stamp}`);
    await paste(t, page('Gemini', 'gemini-2.5-pro'));
    const a = await json('/v1/home/ai-client', auth(t, { method: 'POST', body: JSON.stringify({ client: 'gemini-app', meets_conditions: true }) }));
    assert(a.body.data.branch === 'A' && a.body.data.reason === 'conditions-confirmed',
        `the conditions met → A, got ${JSON.stringify(a.body.data)}`);
});

await test('The Copilot app is still the variant that cannot connect', async () => {
    const t = await registerOwner(`hmcop${stamp}`);
    await paste(t, page('Microsoft Copilot', 'gpt-5'));
    const a = await json('/v1/home/ai-client', auth(t, { method: 'POST', body: JSON.stringify({ client: 'microsoft-copilot-app' }) }));
    assert(a.body.data.branch === 'B' && a.body.data.reason === 'variant-has-no-mcp',
        `the Copilot app → B on the person's own word, got ${JSON.stringify(a.body.data)}`);
});

await test('Gemini CLI is the same name and goes to branch A', async () => {
    const t = await registerOwner(`hmgcli${stamp}`);
    await paste(t, page('Google Gemini', 'gemini-2.5-pro'));
    const a = await json('/v1/home/ai-client', auth(t, { method: 'POST', body: JSON.stringify({ client: 'gemini-cli' }) }));
    assert(a.body.data.branch === 'A', `Gemini CLI speaks MCP → A, got ${JSON.stringify(a.body.data)}`);
});

await test('FAILURE MODE: a page CLAIMING to be the Gemini app does not reach B without the person', async () => {
    const t = await registerOwner(`hmgclaim${stamp}`);
    const p = await paste(t, page('gemini-app', 'gemini-2.5-pro'));
    assert(p.body.data.branch === 'ask' && p.body.data.question === 'conditions',
        `a model's claim is a name, and a name only asks; got ${JSON.stringify(p.body.data)}`);
    const s = await homeState(t);
    assert(s.branch !== 'B', `nobody is sent to B on a model's word, got ${s.branch}`);
});

console.log('\nPhase 5: the first agent (branch A, step 2)');

await test('GET /v1/prompts/agent-connect carries the prompt AND the manual steps', async () => {
    const { status, body } = await json('/v1/prompts/agent-connect?agent_name=claude', auth(tokenMat));
    assert(status === 200, `prompt ${status}: ${JSON.stringify(body.error)}`);
    const d = body.data;
    assert(typeof d.prompt === 'string' && d.prompt.length > 200, 'a prompt must come back');
    assert(d.prompt.includes('"agent_name": "claude"'), 'the chosen name must be in the prompt');
    assert(d.prompt.includes(ownerMat), 'the prompt must name the account it is for');
    // The proof key is the thing that finishes the home, so the prompt has to ask for it.
    assert(d.prompt.includes('onboarding.hello_mcp'), 'the prompt must tell the AI to write the proof key');
    // A silent failure leaves a person watching a spinner forever.
    assert(/say so plainly|sano se minulle/i.test(d.prompt), 'the prompt must tell the AI to say so when it cannot');
    assert(Array.isArray(d.steps) && d.steps.length >= 3, `the manual steps must exist: ${JSON.stringify(d.steps)}`);
    assert(d.steps.join(' ').includes('onboarding.hello_mcp'),
        'the manual steps must describe the same flow as the prompt, proof key included');
});

await test('The Finnish prompt is Finnish, not English with a header', async () => {
    const { body } = await json('/v1/prompts/agent-connect?lang=fi&agent_name=claude', auth(tokenMat));
    const p = body.data.prompt as string;
    assert(/[äö]/.test(p), 'Finnish copy must actually be in Finnish');
    assert(p.includes('laitevaltuutusta'), `expected the Finnish flow description, got: ${p.slice(0, 120)}`);
});

await test('FAILURE MODE: first-agent cannot be marked before an agent exists (409)', async () => {
    // Otherwise the funnel would carry a step that never happened, and the funnel is the only
    // thing that says whether any of this works.
    const t = await registerOwner(`hmfa${stamp}`);
    const { status, body } = await json('/v1/home/first-agent', auth(t, { method: 'POST', body: '{}' }));
    assert(status === 409, `expected 409, got ${status}: ${JSON.stringify(body)}`);
});

await test('FAILURE MODE: an agent token cannot mark its own arrival', async () => {
    const { status } = await json('/v1/home/first-agent', auth(agentToken, { method: 'POST', body: '{}' }));
    assert(status === 403, `an agent must not write its owner's funnel; got ${status}`);
});

await test('Marking the first agent is write-once and records its name', async () => {
    const first = await json('/v1/home/first-agent', auth(tokenAgentOwner, { method: 'POST', body: '{}' }));
    assert(first.status === 200, `first call ${first.status}: ${JSON.stringify(first.body.error)}`);
    const { body } = await json(`/v1/memory/${encodeURIComponent('onboarding.first_agent_connected')}?soft=1`,
        auth(tokenAgentOwner));
    const marker = body.data?.value;
    assert(marker?.agentName === 'hmagent', `the marker names the agent: ${JSON.stringify(marker)}`);

    const second = await json('/v1/home/first-agent', auth(tokenAgentOwner, { method: 'POST', body: '{}' }));
    assert(second.status === 200, `second call ${second.status}`);
    assert(second.body.data.recorded === false, 'a second call must not re-record');
    const after = await json(`/v1/memory/${encodeURIComponent('onboarding.first_agent_connected')}?soft=1`,
        auth(tokenAgentOwner));
    assert(after.body.data.value.at === marker.at, 'the timestamp must not move');
});

await test('The home_initialized marker is stamped exactly once, with the branch it came through', async () => {
    // This account already has mat + agent + proof key from phase 2.
    const s = await homeState(tokenAgentOwner);
    assert(s.initialized === true, 'setup: this home is initialized');
    const { body } = await json(`/v1/memory/${encodeURIComponent('onboarding.home_initialized')}?soft=1`,
        auth(tokenAgentOwner));
    const marker = body.data?.value;
    assert(!!marker?.at, `home_initialized must be stamped: ${JSON.stringify(body.data)}`);
    assert(marker.via === 'A' || marker.via === 'B' || marker.via === 'agent',
        `via must say which branch: ${JSON.stringify(marker)}`);

    await homeState(tokenAgentOwner);          // read again — must not re-stamp
    const again = await json(`/v1/memory/${encodeURIComponent('onboarding.home_initialized')}?soft=1`,
        auth(tokenAgentOwner));
    assert(again.body.data.value.at === marker.at, 'reading the state again must not move the timestamp');
});

console.log('\nPhase 6: branch B is a loop back to step 1, not a dead end');

let tokenB = '';
const ownerB = `hmbb${stamp}`;

await test('Historical app capability metadata does not replace the connection step', async () => {
    tokenB = await registerOwner(ownerB);
    const p = await paste(tokenB, page('ChatGPT', 'gpt-5'));
    assert(p.status === 200, `paste ${p.status}`);
    const a = await json('/v1/home/ai-client', auth(tokenB, { method: 'POST', body: JSON.stringify({ has_paid_plan: false }) }));
    assert(a.body.data.branch === 'B', `setup: expected B, got ${JSON.stringify(a.body.data)}`);

    const s = await homeState(tokenB);
    assert(s.needsBetterApp === true, `they are blocked on the app: ${JSON.stringify(s.needsBetterApp)}`);
    assert(s.step === 'first-agent', `connect with the current tool guide, got ${s.step}`);
    assert(s.initialized === false, 'THE GATE: branch B is not a home');
});

await test('A verified connection initializes the home despite historical branch B metadata', async () => {
    // The actual connection supersedes what the optional webpage reported about its authoring app.
    const reg = await json('/v1/agents', auth(tokenB, {
        method: 'POST',
        body: JSON.stringify({ name: 'bagent', owner: ownerB, capabilities: ['actions'], scopes: ['*'], model: 'test-model' }),
    }));
    assert(reg.status === 201, `agent register ${reg.status}`);
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({
            gaii: reg.body.data.agent.gaii, timestamp: ts,
            signature: await signMsg(reg.body.data.private_key, reg.body.data.agent.gaii + ts),
        }),
    });
    const bAgentToken = tok.body.data.token;
    await json('/v1/memory', auth(bAgentToken, {
        method: 'POST',
        body: JSON.stringify({ key: 'onboarding.hello_mcp', value: { ok: true }, visibility: 'private' }),
    }));

    const s = await homeState(tokenB);
    // The live agent and proof are the boundary; historical branch metadata cannot lock them out.
    assert(s.helloMcp === true, 'setup: the proof key exists');
    assert(s.initialized === true,
        'once an agent has genuinely proven a connection, the home IS finished — B gates the route, not the result');
});

await test('Re-pasting a mat from a CAPABLE app clears the block by itself', async () => {
    // No "I upgraded" button anywhere: the new mat is the evidence, and the same endpoint
    // re-reads it. A claim would be a claim; a mat is a thing their AI actually made.
    const name = `hmbup${stamp}`;
    const t = await registerOwner(name);
    await paste(t, page('ChatGPT', 'gpt-5'));
    await json('/v1/home/ai-client', auth(t, { method: 'POST', body: JSON.stringify({ has_paid_plan: false }) }));
    const before = await homeState(t);
    assert(before.step === 'first-agent', `the optional page must not choose the connection path, got ${before.step}`);

    const again = await paste(t, page('Claude Desktop'));
    assert(again.status === 200, `re-paste ${again.status}: ${JSON.stringify(again.body.error)}`);

    const after = await homeState(t);
    assert(after.needsBetterApp === false, 'the block must clear on its own');
    assert(after.step === 'first-agent', `they move to the agent step, got ${after.step}`);
    // The funnel keeps the truth of how they ARRIVED — write-once — while the live state moved on.
    assert(after.branch === 'B', `the funnel still records the B arrival, got ${after.branch}`);
});

await test('The branch-B screen offers exactly ONE way, from the checked list', async () => {
    // The design removed a second route (a CLI, a local runner, an API key, picking a model): it
    // belongs to another track, and offering it here answers a question nobody on this screen has.
    //
    // This used to assert `tools.length === 8`, and it went red the day goose was added as a ninth
    // (97f41f638) — a legitimate addition failing a test that meant to guard something else. The
    // count was a proxy for two things worth stating directly, so they are stated: every entry is
    // an MCP connector a person can actually follow, and exactly one is the recommended way in.
    // A number that has to be edited whenever a vendor ships MCP support is a tripwire people learn
    // to step over.
    const { status, body } = await json('/v1/ai-tools');
    assert(status === 200, `ai-tools ${status}`);
    const tools = body.data.tools ?? [];
    // A floor rather than an exact count: the list may grow as vendors ship MCP, and must not
    // silently shrink or empty, which is the failure that would leave branch B with no way out.
    assert(tools.length >= 8, `the checked list has lost entries, got ${tools.length}`);
    // Every entry a person is sent to must carry its vendor's own instructions — check rather
    // than trust — and steps they can follow once they get there. That IS "the checked list".
    for (const t of tools) {
        assert(typeof t.mcp?.docs === 'string' && t.mcp.docs.startsWith('http'),
            `${t.id} must link its vendor's own docs`);
        assert(Array.isArray(t.mcp?.steps) && t.mcp.steps.length > 0,
            `${t.id} must carry the steps to follow, not just a link`);
    }
    // "Exactly ONE way": one entry is the recommended first path (K2 — the free tier's single
    // connector slot is enough to start). Two recommendations is a choice this screen does not ask.
    const recommended = tools.filter((t: any) => t.recommended);
    assert(recommended.length === 1,
        `one recommended way in, got ${recommended.length}: ${recommended.map((t: any) => t.id).join(', ')}`);
    // The paid-tier ones must say so, since the tier is what blocked the person to begin with.
    const paid = tools.filter((t: any) => t.mcp?.capability === 'plan-dependent');
    for (const t of paid) {
        assert(typeof t.mcp.plans === 'string' && t.mcp.plans.length > 10,
            `${t.id} must state its plan requirement — that is what blocked the person`);
    }
});

console.log('\nPhase 7: the feed, and the four rooms');

const feedOf = async (token: string) => {
    const { status, body } = await json('/v1/home/feed', auth(token));
    assert(status === 200, `feed ${status}: ${JSON.stringify(body.error)}`);
    return body.data.items as Array<{ kind: string; at: string; link: string | null }>;
};

await test('A BRAND-NEW account has a feed row before it has done anything', async () => {
    // The phase's own acceptance criterion. An empty feed on a first visit reads as broken, and
    // the account being created is a real event with a real timestamp — so it is shown, not invented.
    const t = await registerOwner(`hmfd${stamp}`);
    const items = await feedOf(t);
    assert(items.length >= 1, `a new account must already have a row, got ${items.length}`);
    // Its OWN rows only: the token owner's mat, agent and room rows exist by now and must not show.
    assert(items.length === 1 && items.every(i => i.kind === 'account_created'),
        `a fresh account's feed carries another account's rows: ${JSON.stringify(items.map(i => i.kind)).slice(0, 200)}`);
    assert(!items.some(i => (i.link ?? '').includes(ownerAgent)), `a row links to another owner: ${JSON.stringify(items)}`);
    assert(items[items.length - 1].kind === 'account_created',
        `the oldest row is the account being created, got ${items[items.length - 1].kind}`);
});

await test('The feed grows from the SAME markers the funnel counts', async () => {
    // One store, one write path: a feed with its own events would drift from the numbers, and then
    // the screen and the operator would describe the same account differently.
    const items = await feedOf(tokenAgentOwner);
    const kinds = items.map(i => i.kind);
    for (const expected of ['account_created', 'welcome_mat', 'agent_connected', 'home_initialized']) {
        assert(kinds.includes(expected), `feed is missing ${expected}: ${JSON.stringify(kinds)}`);
    }
    // Newest first, so the thing that just happened is the thing you read first.
    for (let i = 1; i < items.length; i++) {
        assert(items[i - 1].at >= items[i].at, `feed must be newest-first: ${JSON.stringify(items.map(x => x.at))}`);
    }
    // A row is a link to the thing itself, not to a page about it.
    const mat = items.find(i => i.kind === 'welcome_mat');
    assert(mat?.link?.includes('/v1/portfolio/'), `the mat row links to the mat: ${mat?.link}`);
});

// This assertion USED to read "an agent must not read its owner's history; got 403". The product
// decision changed on 2026-08-17: whether an agent may read this is the owner's call, and the node's
// job is to give them a word for it rather than answer it for them. So the gate is `memory:read`,
// and the test now holds the gate instead of the old blanket refusal — the scope decides, both ways.
await test('The feed is the account holder\'s own, and the scope is what opens it (K1)', async () => {
    const granted = await json('/v1/home/feed', auth(agentToken));
    assert(granted.status === 200,
        `an agent the owner gave memory:read may read it; got ${granted.status}`);
});

await test('FAILURE MODE: an agent without memory:read is refused the feed', async () => {
    const reg = await json('/v1/agents', auth(tokenAgentOwner, {
        method: 'POST',
        body: JSON.stringify({ name: 'hmnarrow', owner: ownerAgent, capabilities: ['actions'], scopes: ['catalogue:read'], model: 'test-model' }),
    }));
    assert(reg.status === 201, `narrow agent register ${reg.status}: ${JSON.stringify(reg.body)}`);
    const gaii = reg.body.data.agent.gaii;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(reg.body.data.private_key, gaii + ts) }),
    });
    assert(tok.body.ok === true, `narrow agent token: ${JSON.stringify(tok.body.error)}`);
    const { status } = await json('/v1/home/feed', auth(tok.body.data.token));
    assert(status === 403, `without the scope the door stays shut; got ${status}`);
});

await test('Only rooms that EXIST on this node are offered', async () => {
    const { body } = await json('/v1/home/state', auth(tokenAgentOwner));
    const rooms = body.data.rooms as Array<{ id: string; url: string }>;
    assert(Array.isArray(rooms), 'an initialized home is offered rooms');
    // The two core surfaces are on every node; the other two depend on what is deployed here.
    const ids = rooms.map(r => r.id);
    assert(ids.includes('create') && ids.includes('organise'),
        `the two core rooms are always there: ${JSON.stringify(ids)}`);
    for (const r of rooms) {
        assert(typeof r.url === 'string' && r.url.startsWith('/'), `${r.id} must carry a destination`);
    }
    // E11: no card without a room. A door into nothing breaks the empty-state rule at exactly the
    // moment the person has finally got excited.
    assert(ids.every(id => ['create', 'organise', 'monetise', 'company', 'messages'].includes(id)),
        `unknown room offered: ${JSON.stringify(ids)}`);
});

await test('An un-initialized home is offered NO rooms', async () => {
    const { body } = await json('/v1/home/state', auth(tokenFail));
    assert(Array.isArray(body.data.rooms) && body.data.rooms.length === 0,
        `rooms open only after the home does: ${JSON.stringify(body.data.rooms)}`);
});

await test('Entering a room is recorded ONCE — the first one, not the latest', async () => {
    const first = await json('/v1/home/room', auth(tokenAgentOwner, {
        method: 'POST', body: JSON.stringify({ room: 'create' }),
    }));
    assert(first.status === 200, `enter ${first.status}: ${JSON.stringify(first.body.error)}`);
    assert(first.body.data.recorded === true, 'the first entry is recorded');

    const second = await json('/v1/home/room', auth(tokenAgentOwner, {
        method: 'POST', body: JSON.stringify({ room: 'organise' }),
    }));
    assert(second.status === 200, `second enter ${second.status}`);
    assert(second.body.data.recorded === false, 'a later room must not overwrite the first');

    const s = await homeState(tokenAgentOwner);
    assert(s.room === 'create', `the FIRST room is the one kept, got ${s.room}`);
    // And it shows up in the feed, from that same marker.
    const items = await feedOf(tokenAgentOwner);
    assert(items.some(i => i.kind === 'room_entered'), 'entering a room appears in the feed');
});

// ── The mailbox room: the only one gated on the ACCOUNT rather than the node ────────────────────
//
// It is a CONTENTS room, not a DOING room: you go in to read what arrived. An empty one is not a
// starting state, it is the whole content — which is the door E11 forbids. In practice a new
// account is never empty (the operator welcomes it at registration), so these tests drive the
// check in BOTH directions against real mailbox states rather than a contrived one.

await test('The mailbox room is offered, last, once there is mail', async () => {
    const { body } = await json('/v1/home/state', auth(tokenAgentOwner));
    const rooms = body.data.rooms as Array<{ id: string; url: string }>;
    const mailbox = rooms.find(r => r.id === 'messages');
    assert(mailbox !== undefined,
        `the operator's welcome is mail, so the door is open: ${JSON.stringify(rooms.map(r => r.id))}`);
    assert(mailbox!.url === '/v1/profile?tab=messages',
        `and it leads to the real mailbox, got ${mailbox!.url}`);
    assert(rooms[rooms.length - 1].id === 'messages',
        `offered last — it is not an ambition anyone arrives with: ${JSON.stringify(rooms.map(r => r.id))}`);
});

await test('E11: emptying the mailbox closes the door again', async () => {
    // Live check, not a one-off computed at signup: clear the inbox and the card must go.
    const inbox = await json('/v1/messages/inbox', auth(tokenAgentOwner));
    assert(inbox.status === 200, `inbox ${inbox.status}`);
    const messages = inbox.body.data.messages as Array<{ id: string }>;
    assert(messages.length > 0, 'precondition: there is mail to clear');
    for (const m of messages) {
        const del = await json(`/v1/messages/${encodeURIComponent(m.id)}`, auth(tokenAgentOwner, { method: 'DELETE' }));
        assert(del.status === 200 || del.status === 204, `delete ${m.id}: ${del.status}`);
    }

    const { body } = await json('/v1/home/state', auth(tokenAgentOwner));
    const ids = (body.data.rooms as Array<{ id: string }>).map(r => r.id);
    assert(!ids.includes('messages'), `no mail, no door: ${JSON.stringify(ids)}`);
    // The other rooms are untouched — this gate is per-room, not a global off switch.
    assert(ids.includes('create') && ids.includes('organise'), `the core rooms stay: ${JSON.stringify(ids)}`);
});

await test('FAILURE MODE: entering a room that is closed for you is refused', async () => {
    // Same account, mailbox now empty — so the door it would walk through does not exist.
    const { status, body } = await json('/v1/home/room', auth(tokenAgentOwner, {
        method: 'POST', body: JSON.stringify({ room: 'messages' }),
    }));
    assert(status === 409, `expected 409 ROOM_CLOSED, got ${status}: ${JSON.stringify(body)}`);
    assert(body.error.code === 'ROOM_CLOSED', `code: ${body.error?.code}`);
});

await test('FAILURE MODE: an unknown room is refused', async () => {
    // The account that has entered no room: the first entry is the one kept, so only here could a refused one show.
    const { status, body } = await json('/v1/home/room', auth(tokenFail, { method: 'POST', body: JSON.stringify({ room: 'teleport' }) }));
    assert(status === 400, `expected 400, got ${status}`);
    assert((await homeState(tokenFail)).room === null, 'a refused room is on record');
    assert(/create/.test(body.error.message), 'the refusal names the real rooms');
});

console.log(`\n=== Remake Home: ${passed} passed, ${failed} failed ===\n`);
if (failed > 0) process.exit(1);
