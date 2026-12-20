// E2E Tests for the Crew tab's routes — /v1/agents/:name/crew (read, draft, validate, try,
// publish, restore). The agent's "runtime" is the tunnel test harness answering `invoke` frames,
// which is exactly what a crewaimeat JSON runtime does behind the serve daemon.
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-crew
//
// Covers: offline refusals (409, nothing written), a validator verdict returned verbatim, publish
// refused on a dirty verdict (422, nothing written), publish writing the live key + a .version.N
// copy + waking the runtime, restore going through the validator again, draft save/discard,
// the trial's start+poll shape, cross-owner → 403, and the window prune.
//
// @version-history
//   2026-12-20 — The runtime is a crewaimeat computer (install id, crew_def): an agent no computer
//     has held is refused CREW_RUNTIME_ABSENT, and AGENT_OFFLINE is read after the computer held it.
//   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
//   2026-12-15 — Rule 2b: the refused llm choices leave no 'coding' on GET /v1/agents/:name/crew/llm.
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { TunnelClient } from './helpers/tunnel-harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { appGrantToken } from './helpers/purpose-kit.js';
import { sameJson } from './helpers/same-json.js';
import { expectRefusal } from './helpers/harness.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }
async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() : { _raw: await res.text() };
  return { status: res.status, body };
}
async function signMsg(privB64: string, message: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}
async function getToken(gaii: string, priv: string): Promise<string> {
  const ts = new Date().toISOString();
  const message = gaii + ts;
  const signature = await signMsg(priv, message);
  const payload = { gaii, timestamp: ts, signature };
  const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify(payload) });
  assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
  return body.data.token;
}

// ─── State ───
const stamp = Date.now();
const ownerName = `crewowner${stamp}`;
const otherName = `crewother${stamp}`;
const agentName = 'crewbot';
let ownerToken = '';
let otherToken = '';
let agentToken = '';
let agentGaii = '';
const auth = (tok: string) => ({ Authorization: `Bearer ${tok}` });
const crew = (path = '') => `/v1/agents/${agentName}/crew${path}`;

const goodDoc = {
  agent_name: agentName,
  agents: [{ name: 'r', role: 'Researcher', goal: 'Find', backstory: 'Reads', tools: ['web'], allow_delegation: false }],
  tasks: [{ id: 'research', description: 'Do this: {{ctx.prompt}}', expected_output: 'A brief', agent: 'r', context: [], async: false }],
};
const badDoc = { ...goodDoc, agents: [{ ...goodDoc.agents[0], tools: ['taikasauva'] }], temperature: 7 };
const BAD_ERRORS = [
  'temperature: must be a number in [0, 2]',
  "agents[0] (r): unknown tool 'taikasauva' (known: app_build, article_fetch, web)",
];

/** A runtime that answers like crewaimeat: validate by looking at the doc, try by echoing. */
function runtimeReply(f: any): { ok: boolean; result: unknown } {
  const doc = f.input?.doc ?? {};
  if (f.capability === 'crew.validate') {
    const unknown = (doc.agents ?? []).flatMap((a: any) => (a.tools ?? []).filter((t: string) => t === 'taikasauva'));
    const errors: string[] = [];
    if (typeof doc.temperature === 'number' && doc.temperature > 2) errors.push(BAD_ERRORS[0]);
    if (unknown.length) errors.push(BAD_ERRORS[1]);
    return { ok: true, result: { errors } };
  }
  if (f.capability === 'crew.try') {
    return { ok: true, result: { output: `ran once with: ${f.input?.prompt}`, duration_ms: 12 } };
  }
  if (f.capability === 'crew.menu') {
    // Two tools this node's served list does NOT carry, which is the whole point: the runtime is the
    // one that knows, and the node had been answering from a copy that drifted two names behind.
    return {
      ok: true,
      result: {
        spec: 'aimeat.crew-menu/1',
        tools: [
          { id: 'web', purpose: 'search the live web' },
          { id: 'taikasauva', purpose: 'a tool only this runtime has' },
        ],
        llm: {
          profiles: ['content', 'coding'],
          models: [{ label: 'openrouter:m/one', type: 'openrouter', id: 'm/one', api_key_env: 'OPENROUTER_API_KEY' }],
        },
        // What this runtime honours beyond its tools. Two entries that are not names, to see that
        // only plain strings reach the page.
        features: ['record_spaces', 7, ''],
      },
    };
  }
  return { ok: false, result: { code: 'UNSUPPORTED', message: `no ${f.capability}` } };
}

console.log('\n=== AIMEAT Crew tab routes — E2E ===\n');

console.log('Setup');
await test('Register owner, agent and a second owner', async () => {
  ownerToken = (await registerOwner(BASE, ownerName)).token;
  otherToken = (await registerOwner(BASE, otherName)).token;
  const r = await json('/v1/agents', { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ name: agentName, owner: ownerName, capabilities: ['memory'], scopes: ['*'] }) });
  assert(r.status === 201, `agent ${r.status}: ${JSON.stringify(r.body)}`);
  agentGaii = r.body.data.agent.gaii;
  agentToken = await getToken(agentGaii, r.body.data.private_key);
});

console.log('\nPhase 1 — nothing yet, agent offline');
await test('1. Empty state reads as empty and offline', async () => {
  const { status, body } = await json(crew(), { headers: auth(ownerToken) });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.online === false, 'offline');
  assert(body.data.published === null, 'no live def');
  assert(body.data.draft === null, 'no draft');
  assert(Array.isArray(body.data.versions) && body.data.versions.length === 0, 'no versions');
  assert(body.data.key === `crews.registry.${agentName}`, `key ${body.data.key}`);
});
await test('2. Validate before any computer held the agent → 409 CREW_RUNTIME_ABSENT, no guess', async () => {
  // No computer has held this agent yet, so no crew runtime is known to run it: starting something
  // would not help, and the refusal says so (services/crews/runtime-presence.ts). AGENT_OFFLINE is
  // the answer once crewaimeat's computer has held it: test 'Offline after the computer held it'.
  const { status, body } = await json(crew('/validate'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: goodDoc }) });
  assert(status === 409, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'CREW_RUNTIME_ABSENT', `code ${body.error?.code}`);
});
await test('3. Publish while offline → 409 and the live key stays empty', async () => {
  const { status, body } = await json(crew('/publish'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: goodDoc }) });
  assert(status === 409, `status ${status}: ${JSON.stringify(body)}`);
  const mem = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/crews.registry.${agentName}`, { headers: auth(ownerToken) });
  assert(mem.status === 404, `live key must not exist, got ${mem.status}`);
});
await test('4. Try while offline → 409', async () => {
  const { status } = await json(crew('/try'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: goodDoc, prompt: 'hello' }) });
  assert(status === 409, `status ${status}`);
});
await test('5. Draft save + read + discard work without the agent', async () => {
  let r = await json(crew('/draft'), { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ doc: badDoc }) });
  assert(r.status === 200 && r.body.data.saved === true, `save ${r.status}: ${JSON.stringify(r.body)}`);
  r = await json(crew(), { headers: auth(ownerToken) });
  assert(r.body.data.draft?.doc?.temperature === 7, 'draft round-trips');
  r = await json(crew('/draft'), { method: 'DELETE', headers: auth(ownerToken) });
  assert(r.status === 200 && r.body.data.discarded === true, `discard ${r.status}`);
  r = await json(crew(), { headers: auth(ownerToken) });
  assert(r.body.data.draft === null, 'draft gone');
});

console.log('\nPhase 2 — agent connected, answering invokes');
let tunnel: TunnelClient | null = null;
await test('6. Agent on the tunnel reads as online', async () => {
  // A crewaimeat computer: it names itself and says it runs crew definitions.
  tunnel = await TunnelClient.connect(BASE, agentToken, { installId: `inst-crew-${agentName}`, installName: 'Crew computer', features: 'crew_def' });
  await tunnel.waitForBacklog(1000);
  tunnel.onInvoke(runtimeReply);
  const { body } = await json(crew(), { headers: auth(ownerToken) });
  assert(body.data.online === true, 'online');
});
await test('7. Validate returns the runtime\'s messages verbatim', async () => {
  const { status, body } = await json(crew('/validate'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: badDoc }) });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.valid === false, 'invalid');
  assert(sameJson(body.data.errors, BAD_ERRORS), `errors verbatim: ${JSON.stringify(body.data.errors)}`);
  const inv = await tunnel!.waitForInvoke(500);
  assert(inv?.capability === 'crew.validate', 'the invoke frame carried crew.validate');
  assert(typeof inv?.timeout_ms === 'number' && inv.timeout_ms > 0, 'timeout_ms travels with the invoke');
  assert(inv?.caller === `${ownerName}@${NODE_ID}`, `caller is the owner GHII: ${inv?.caller}`);
});
await test('8. Validate a good doc → valid, no errors, nothing written', async () => {
  const { status, body } = await json(crew('/validate'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: goodDoc }) });
  assert(status === 200 && body.data.valid === true && body.data.errors.length === 0, `verdict ${JSON.stringify(body.data)}`);
  const mem = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/crews.registry.${agentName}`, { headers: auth(ownerToken) });
  assert(mem.status === 404, 'validate stores nothing');
});
await test('9. Publish a bad doc → 422 CREW_INVALID with the messages, nothing written', async () => {
  const { status, body } = await json(crew('/publish'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: badDoc }) });
  assert(status === 422, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'CREW_INVALID', `code ${body.error?.code}`);
  assert(sameJson(body.error?.details?.errors, BAD_ERRORS), 'details carry the verbatim errors');
  const mem = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/crews.registry.${agentName}`, { headers: auth(ownerToken) });
  assert(mem.status === 404, 'nothing published');
});
await test('10. Publish a good doc → revision 1 live, .version.1 kept, runtime woken', async () => {
  await tunnel!.waitForDeliver(50); // drain anything pending
  const { status, body } = await json(crew('/publish'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: goodDoc }) });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.revision === 1, `revision ${body.data.revision}`);
  const state = await json(crew(), { headers: auth(ownerToken) });
  assert(state.body.data.published?.revision === 1, 'live revision 1');
  assert(state.body.data.published?.doc?.agent_name === agentName, 'doc in envelope');
  assert(state.body.data.published?.publishedBy === `${ownerName}@${NODE_ID}`, `publishedBy ${state.body.data.published?.publishedBy}`);
  assert(state.body.data.versions.length === 1 && state.body.data.versions[0].revision === 1, 'one kept version');
  const live = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/crews.registry.${agentName}`, { headers: auth(ownerToken) });
  assert(live.status === 200 && live.body.data?.value?.doc?.agent_name === agentName, `live key readable: ${live.status}`);
  const d = await tunnel!.waitForDeliver(1500);
  assert(d?.kind === 'crew.def_updated', `runtime woken with crew.def_updated, got ${d?.kind}`);
  assert((d?.payload as any)?.revision === 1, 'wake carries the revision');
});
await test('11. The agent itself reads its live key under its own token (crew_registry.py path)', async () => {
  const r = await tunnel!.request('GET', `/v1/memory/crews.registry.${agentName}`);
  assert(r.status === 200, `agent read ${r.status}: ${JSON.stringify(r.body)}`);
  assert((r.body as any).data?.value?.doc?.agent_name === agentName, 'same doc');
});
await test('12. A second publish removes the draft and becomes revision 2', async () => {
  const doc2 = { ...goodDoc, tags: ['v2'] };
  let r = await json(crew('/draft'), { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ doc: doc2 }) });
  assert(r.status === 200, 'draft saved');
  r = await json(crew('/publish'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: doc2 }) });
  assert(r.status === 200 && r.body.data.revision === 2, `revision ${r.body.data?.revision}`);
  const state = await json(crew(), { headers: auth(ownerToken) });
  assert(state.body.data.draft === null, 'draft consumed');
  assert(state.body.data.versions.map((v: any) => v.revision).join(',') === '2,1', `versions newest first: ${JSON.stringify(state.body.data.versions)}`);
  assert(state.body.data.published.doc.tags?.[0] === 'v2', 'live is v2');
});
await test('13. Restore revision 1 → goes through the validator, becomes revision 3', async () => {
  const { status, body } = await json(crew('/restore'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ revision: 1 }) });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.revision === 3, `revision ${body.data.revision}`);
  const inv = await tunnel!.waitForInvoke(500);
  assert(inv?.capability === 'crew.validate', 'restore asked the validator');
  const state = await json(crew(), { headers: auth(ownerToken) });
  assert(state.body.data.published.revision === 3 && !state.body.data.published.doc.tags?.length, 'live is revision 1\'s doc again');
});
await test('14. Restore an unknown revision → 404 REVISION_NOT_FOUND', async () => {
  const { status, body } = await json(crew('/restore'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ revision: 99 }) });
  assert(status === 404 && body.error?.code === 'REVISION_NOT_FOUND', `status ${status} ${body.error?.code}`);
});
async function crewKeyNames(): Promise<string[]> {
  const keys = await json(`/v1/memory?agent=${encodeURIComponent(agentGaii)}&prefix=crews.&per_page=100`, { headers: auth(ownerToken) });
  return ((keys.body.data?.items ?? keys.body.data?.memories ?? []) as any[]).map(m => m.key).sort();
}
await test('15. Try → 202 with an id, then done with the runtime\'s output; nothing stored', async () => {
  const before = await crewKeyNames();
  const start = await json(crew('/try'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: goodDoc, prompt: 'kissoista' }) });
  assert(start.status === 202, `status ${start.status}: ${JSON.stringify(start.body)}`);
  const id = start.body.data.try_id;
  let done: any = null;
  for (let i = 0; i < 20 && !done; i++) {
    await sleep(100);
    const poll = await json(crew(`/try/${id}`), { headers: auth(ownerToken) });
    if (poll.body.data?.status !== 'running') done = poll.body.data;
  }
  assert(done?.status === 'done', `trial ended: ${JSON.stringify(done)}`);
  assert(done.result?.output === 'ran once with: kissoista', `output ${JSON.stringify(done.result)}`);
  const after = await crewKeyNames();
  assert(before.length > 0, `the live key and its versions are listed: ${before.join(', ')}`);
  assert(sameJson(after, before), `a trial writes no key: before ${before.join(', ')} / after ${after.join(', ')}`);
  // Earlier validates left unread invoke frames in the harness buffer; read forward to the try.
  let inv: any = null;
  for (let i = 0; i < 20; i++) {
    inv = await tunnel!.waitForInvoke(300);
    if (!inv || inv.capability === 'crew.try') break;
  }
  assert(inv?.capability === 'crew.try' && inv?.input?.prompt === 'kissoista', `the invoke carried crew.try with the prompt: ${JSON.stringify(inv)}`);
});
await test('16. Unknown trial id → 404', async () => {
  const { status } = await json(crew('/try/nope'), { headers: auth(ownerToken) });
  assert(status === 404, `status ${status}`);
});
await test('17. Runtime that does not answer this call → 409 CREW_RUNTIME_MISSING', async () => {
  tunnel!.onInvoke(() => ({ ok: false, result: { code: 'NO_HANDLER', message: 'nobody polling' } }));
  const { status, body } = await json(crew('/validate'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: goodDoc }) });
  assert(status === 409 && body.error?.code === 'CREW_RUNTIME_MISSING', `status ${status} ${body.error?.code}`);
  tunnel!.onInvoke(runtimeReply);
});

await test('14b. A definition published from the crewaimeat CLI (old envelope, no revision) reads as unnumbered and the next tab publish numbers on', async () => {
  // crew_registry.publish_crew_def writes { version, publishedAt, agent_name, doc } under the agent's
  // own token, with capabilities.technical as {name, type} objects. The tab must show it, not "0".
  const cliDoc = { ...goodDoc, capabilities: { technical: [{ name: 'web-search', type: 'tool' }], domain: ['news'], languages: ['fi'] } };
  const w = await tunnel!.request('POST', '/v1/memory', { body: { key: `crews.registry.${agentName}`, value: { version: 1, publishedAt: new Date().toISOString(), agent_name: agentName, doc: cliDoc }, visibility: 'owner' } });
  assert(w.status === 201 || w.status === 200, `cli-style write ${w.status}: ${JSON.stringify(w.body)}`);
  const state = await json(crew(), { headers: auth(ownerToken) });
  assert(state.body.data.published !== null, 'the CLI-published definition is the live one');
  assert(state.body.data.published.revision === 0, `no revision number on a CLI publish: ${state.body.data.published.revision}`);
  assert(state.body.data.published.doc.capabilities.technical[0].type === 'tool', 'objects survive the read untouched');
  const r = await json(crew('/publish'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: cliDoc }) });
  assert(r.status === 200 && r.body.data.revision === 4, `next tab publish numbers on from the kept history (expected 4): ${r.status} ${r.body.data?.revision}`);
});

console.log('\nPhase 3 — isolation');
await test('18. Another owner cannot read, validate or publish this agent\'s crew → 403/404', async () => {
  const r1 = await json(crew(), { headers: auth(otherToken) });
  assert(r1.status === 403 || r1.status === 404, `read ${r1.status}`);
  const r2 = await json(crew('/publish'), { method: 'POST', headers: auth(otherToken), body: JSON.stringify({ doc: goodDoc }) });
  assert(r2.status === 403 || r2.status === 404, `publish ${r2.status}`);
  const state = await json(crew(), { headers: auth(ownerToken) });
  assert(state.body.data.published.revision === 4, 'unchanged');
});
await test('19. The agent\'s own token (memory:write) publishes through this door, into its own namespace', async () => {
  // A chat session over MCP is an agent principal too; this is the door it uses. The agent here
  // holds '*', so requireScope passes, and the service resolves the target against its owner.
  const r = await tunnel!.request('POST', crew('/publish'), { body: { doc: { ...goodDoc, tags: ['self'] } } });
  assert(r.status === 200, `agent publish ${r.status}: ${JSON.stringify(r.body)}`);
  const rev = (r.body as any).data.revision;
  const state = await json(crew(), { headers: auth(ownerToken) });
  assert(state.body.data.published.revision === rev && state.body.data.published.doc.tags?.[0] === 'self', 'landed as the live definition in the agent\'s namespace');
  assert(state.body.data.published.publishedBy === agentGaii, `publishedBy names the agent: ${state.body.data.published.publishedBy}`);
});
await test('19b. A plain memory write of crews.registry.<agent> from another principal is refused with the pointer', async () => {
  // The owner writing the key lands in the OWNER namespace, where neither the tab nor the runtime
  // looks; the write is refused and told where to go. Public copies stay allowed (sharing).
  const r = await json('/v1/memory', { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ key: `crews.registry.${agentName}`, value: { doc: goodDoc }, visibility: 'owner' }) });
  assert(r.status === 403, `owner-namespace crew write ${r.status}: ${JSON.stringify(r.body)}`);
  assert(/aimeat_crew_publish/.test(r.body.error?.message ?? ''), `message points at the publish tool: ${r.body.error?.message}`);
  const pub = await json('/v1/memory', { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ key: `crews.registry.${agentName}`, value: { doc: goodDoc }, visibility: 'public' }) });
  assert(pub.status === 201 || pub.status === 200, `a public copy under the publisher is a share, not a misdirection: ${pub.status}`);
  await json(`/v1/memory/${encodeURIComponent(`crews.registry.${agentName}`)}`, { method: 'DELETE', headers: auth(ownerToken) });
  const own = await tunnel!.request('POST', '/v1/memory', { body: { key: `crews.registry.${agentName}`, value: { doc: goodDoc }, visibility: 'owner' } });
  assert(own.status === 201 || own.status === 200, `the agent itself writing its own key stays allowed (crew_registry.py): ${own.status}`);
});
await test('19c. A same-owner agent WITHOUT memory:write cannot publish → 403', async () => {
  const r = await json('/v1/agents', { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ name: 'noscope', owner: ownerName, capabilities: ['memory'], scopes: ['memory:read'] }) });
  assert(r.status === 201, `register noscope ${r.status}`);
  const tok = await getToken(r.body.data.agent.gaii, r.body.data.private_key);
  const pub = await json(crew('/publish'), { method: 'POST', headers: auth(tok), body: JSON.stringify({ doc: goodDoc }) });
  assert(pub.status === 403, `scope-less sibling publish ${pub.status}: ${JSON.stringify(pub.body)}`);
  const get = await json(crew(), { headers: auth(tok) });
  assert(get.status === 200 && get.body.data.agent === agentName, `a sibling may still READ the definition: ${get.status}`);
});
await test('20. Unauthenticated → 401', async () => {
  const { status } = await json(crew());
  assert(status === 401, `status ${status}`);
});

console.log('\nPhase 4 — the window');
await test('21. Thirteen publishes keep the last ten revisions', async () => {
  // 19b left a CLI-shaped (unnumbered) live key; the kept history ends at revision 5, so the next
  // publish numbers on from there.
  for (let i = 6; i <= 13; i++) {
    const r = await json(crew('/publish'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: { ...goodDoc, tags: [`r${i}`] } }) });
    assert(r.status === 200 && r.body.data.revision === i, `publish ${i}: ${r.status} ${r.body.data?.revision}`);
  }
  const state = await json(crew(), { headers: auth(ownerToken) });
  const revs = state.body.data.versions.map((v: any) => v.revision);
  assert(revs.length === 10, `kept ${revs.length}: ${revs.join(',')}`);
  assert(revs[0] === 13 && revs[9] === 4, `window 4..13, got ${revs.join(',')}`);
  const pruned = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/crews.registry.${agentName}.version.1`, { headers: auth(ownerToken) });
  assert(pruned.status === 404, 'revision 1 pruned');
});

console.log("Phase 5: the runtime's own menu, and which model it thinks with");

await test("22. The menu comes from the RUNTIME, not from this node's copy of it", async () => {
  const r = await json(crew('/menu'), { headers: auth(ownerToken) });
  assert(r.status === 200, `menu ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.source === 'runtime', `expected the agent to answer, got ${r.body.data.source}`);
  const ids = (r.body.data.tools as any[]).map(x => x.id);
  // The node's own served list has no `taikasauva`. If this came from the copy, it could not be here.
  assert(ids.includes('taikasauva'), `the runtime's own names should come through: ${ids.join(',')}`);
  assert(r.body.data.profiles.includes('coding'), "the machine's profiles come with it");
  assert(r.body.data.choice === null, 'nothing is chosen yet');
  // FAILED FIRST, on 2026-10-12: the menu was built field by field and dropped what the runtime
  // said it honours, so a page could not tell a runtime that subscribes a definition's
  // `record_spaces` from one that ignores the field.
  assert(JSON.stringify(r.body.data.features) === '["record_spaces"]', `features: ${JSON.stringify(r.body.data.features)}`);
});

await test("23. A choice is stored, read back, and is the agent's own", async () => {
  const w = await json(crew('/llm'), { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ choice: { kind: 'profile', profile: 'coding' } }) });
  assert(w.status === 200 && w.body.data.key === `crews.llm.${agentName}`, `set ${w.status}: ${JSON.stringify(w.body)}`);

  const r = await json(crew('/menu'), { headers: auth(ownerToken) });
  assert(r.body.data.choice?.scope === 'agent', `scope ${r.body.data.choice?.scope}`);
  assert(r.body.data.choice?.value?.profile === 'coding', `profile ${JSON.stringify(r.body.data.choice)}`);

  // In the OWNER's namespace, which is the one the runtime reads with an owner-scope lookup. A copy
  // under the agent would be written happily and read by nobody.
  const mem = await json(`/v1/memory/crews.llm.${agentName}`, { headers: auth(ownerToken) });
  assert(mem.status === 200, `the owner should hold the record, got ${mem.status}`);
});

await test("24. The owner's default is inherited, and the agent's own overrides it", async () => {
  const d = await json('/v1/agents/llm-default', { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ choice: { kind: 'profile', profile: 'content' } }) });
  assert(d.status === 200, `default ${d.status}: ${JSON.stringify(d.body?.error)}`);

  let r = await json(crew('/menu'), { headers: auth(ownerToken) });
  assert(r.body.data.choice?.scope === 'agent', 'its own still wins while it has one');

  const c = await json(crew('/llm'), { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ choice: null }) });
  assert(c.status === 200 && c.body.data.cleared === true, `clear ${c.status}`);

  r = await json(crew('/menu'), { headers: auth(ownerToken) });
  assert(r.body.data.choice?.scope === 'default' && r.body.data.choice?.value?.profile === 'content',
    `after clearing it should inherit, got ${JSON.stringify(r.body.data.choice)}`);
});

await test('25. A provider carrying a credential is refused', async () => {
  // The record is written from a browser and read by a process that would use whatever it finds.
  const r = await json(crew('/llm'), {
    method: 'PUT', headers: auth(ownerToken),
    body: JSON.stringify({ choice: { kind: 'model', label: 'x', provider: { type: 'openrouter', api_key: 'sk-a-real-looking-secret' } } }),
  });
  assert(r.status === 400 && r.body?.error?.code === 'SECRET_IN_CHOICE', `got ${r.status} ${r.body?.error?.code}`);
});

await test("25b. A pinned model the owner's policy leaves out is saved, and both answers say so (audit #82)", async () => {
  // FAILED FIRST, on 2026-10-15: writeLlmChoice computed the warning and neither PUT answered with it.
  const pol = await json('/v1/ai/policy', { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ policy: { mode: 'custom', allow: ['openrouter:vendor-a/alpha-one'] } }) });
  assert(pol.status === 200, `policy ${pol.status}: ${JSON.stringify(pol.body?.error)}`);
  const pin = (model: string) => JSON.stringify({ choice: { kind: 'model', label: model, provider: { type: 'openrouter', model, api_key_env: 'OPENROUTER_API_KEY' } } });
  try {
    const one = await json(crew('/llm'), { method: 'PUT', headers: auth(ownerToken), body: pin('vendor-b/beta-two') });
    assert(one.status === 200, `set ${one.status}: ${JSON.stringify(one.body?.error)}`);
    assert(typeof one.body.data.warning === 'string' && one.body.data.warning.includes('vendor-b/beta-two'), `the agent answer carries the warning: ${JSON.stringify(one.body.data)}`);
    const all = await json('/v1/agents/llm-default', { method: 'PUT', headers: auth(ownerToken), body: pin('vendor-b/beta-two') });
    assert(all.status === 200 && typeof all.body.data.warning === 'string', `the default answer carries the warning: ${JSON.stringify(all.body.data)}`);
    const fine = await json(crew('/llm'), { method: 'PUT', headers: auth(ownerToken), body: pin('vendor-a/alpha-one') });
    assert(fine.status === 200 && fine.body.data.warning === undefined, `an allowed model has no warning: ${JSON.stringify(fine.body.data)}`);
  } finally {
    await json('/v1/ai/policy', { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ policy: { mode: 'open' } }) });
    await json(crew('/llm'), { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ choice: null }) });
    await json('/v1/agents/llm-default', { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ choice: null }) });
  }
});

await test('26. Another owner can neither read the menu nor set the choice', async () => {
  const m = await json(crew('/menu'), { headers: auth(otherToken) });
  assert(m.status === 404 || m.status === 403, `menu as another owner: ${m.status}`);
  const w = await json(crew('/llm'), { method: 'PUT', headers: auth(otherToken), body: JSON.stringify({ choice: { kind: 'profile', profile: 'coding' } }) });
  assert(w.status === 404 || w.status === 403, `set as another owner: ${w.status}`);
});

const PAGE = '<!doctype html><html><head><title>crew llm probe</title></head><body>probe</body></html>';
const POINTED = { kind: 'model', label: 'probe', provider: { type: 'openai_compat', base_url: 'https://8.8.8.8/v1', model: 'm', api_key_env: 'OPENROUTER_API_KEY' } };
const defaultChoice = async () => (await json('/v1/memory/crews.llm.default', { headers: auth(ownerToken) })).body?.data?.value;

await test("26b. A granted app sets a node or profile choice at once; a model address it names waits for the owner's Allow (secaudit2026oct22, Jouni 2026-10-25)", async () => {
  const appToken = await appGrantToken({ name: ownerName, token: ownerToken }, `crewllm${stamp}.html`, 'memory:read memory:write', PAGE, BASE);
  try {
    const prof = await json('/v1/agents/llm-default', { method: 'PUT', headers: auth(appToken), body: JSON.stringify({ choice: { kind: 'profile', profile: 'coding' } }) });
    assert(prof.status === 200 && !prof.body.data.approval_request, `app profile ${prof.status}: ${JSON.stringify(prof.body?.error ?? prof.body?.data)}`);
    const node = await json(crew('/llm'), { method: 'PUT', headers: auth(appToken), body: JSON.stringify({ choice: { kind: 'node' } }) });
    assert(node.status === 200, `app node choice ${node.status}: ${JSON.stringify(node.body?.error)}`);
    assert((await defaultChoice())?.profile === 'coding', 'the profile choice was not written');

    // The address: pending for the owner, nothing changed, readable by the app that asked.
    const asked = await json('/v1/agents/llm-default', { method: 'PUT', headers: auth(appToken), body: JSON.stringify({ choice: POINTED }) });
    const req = asked.body?.data?.approval_request;
    assert(asked.status === 202 && req?.status === 'awaiting_owner' && String(req.approve_url).includes('/v1/profile?tab=notifications'),
      `expected 202 pending for the owner, got ${asked.status} ${JSON.stringify(asked.body?.data ?? asked.body?.error)}`);
    assert((await defaultChoice())?.profile === 'coding', 'the address was written before the owner allowed it');
    const seen = await json(`/v1/publish-requests/${req.request_id}`, { headers: auth(appToken) });
    assert(seen.status === 200 && seen.body.data.request.state === 'awaiting_owner' && seen.body.data.request.kind === 'crew-model',
      `the app reads its request: ${seen.status} ${JSON.stringify(seen.body?.data ?? seen.body?.error)}`);
    const n = await json('/v1/notifications', { headers: auth(ownerToken) });
    const notice = (n.body?.data?.notifications ?? []).find((x: any) => x.i18n?.key === 'approval_crew_model_default');
    assert(!!notice && notice.i18n.vars.host === '8.8.8.8' && notice.i18n.vars.key === 'OPENROUTER_API_KEY'
      && (notice.actions ?? []).map((a: any) => a.id).sort().join(',') === 'allow,deny', `owner notice: ${JSON.stringify(notice)}`);

    // Don't allow: nothing changes, and the app sees the answer on its request.
    const no = await json(`/v1/publish-requests/${req.request_id}/decision`, { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ decision: 'decline' }) });
    assert(no.status === 200 && (await defaultChoice())?.profile === 'coding', `decline ${no.status}`);
    const after = await json(`/v1/publish-requests/${req.request_id}`, { headers: auth(appToken) });
    assert(after.body?.data?.request?.state === 'declined', `the app reads the decline: ${JSON.stringify(after.body?.data)}`);

    // Allow: exactly the asked choice is written.
    const again = await json('/v1/agents/llm-default', { method: 'PUT', headers: auth(appToken), body: JSON.stringify({ choice: POINTED }) });
    assert(again.status === 202, `ask again ${again.status}`);
    const yes = await json(`/v1/publish-requests/${again.body.data.approval_request.request_id}/decision`, { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ decision: 'approve' }) });
    assert(yes.status === 200, `approve ${yes.status}: ${JSON.stringify(yes.body?.error)}`);
    const v = await defaultChoice();
    assert(v?.kind === 'model' && v?.provider?.base_url === 'https://8.8.8.8/v1', `after Allow: ${JSON.stringify(v)}`);

    // The owner's own agent sets an address at once, and the app clears at once, as before.
    const own = await json(crew('/llm'), { method: 'PUT', headers: auth(agentToken), body: JSON.stringify({ choice: POINTED }) });
    assert(own.status === 200 && !own.body.data.approval_request, `agent address ${own.status}: ${JSON.stringify(own.body?.data ?? own.body?.error)}`);
    const clear = await json('/v1/agents/llm-default', { method: 'PUT', headers: auth(appToken), body: JSON.stringify({ choice: null }) });
    assert(clear.status === 200 && clear.body.data.cleared === true, `app clear ${clear.status}`);
  } finally {
    await json('/v1/agents/llm-default', { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ choice: null }) });
    await json(crew('/llm'), { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ choice: null }) });
  }
});

await test('26c. A principal without memory:write cannot set the choice (403)', async () => {
  const readOnly = await appGrantToken({ name: ownerName, token: ownerToken }, `crewllmro${stamp}.html`, 'memory:read', PAGE, BASE);
  const r = await json('/v1/agents/llm-default', { method: 'PUT', headers: auth(readOnly), body: JSON.stringify({ choice: { kind: 'profile', profile: 'coding' } }) });
  assert(r.status === 403, `expected 403 without memory:write, got ${r.status} ${JSON.stringify(r.body?.error)}`);
  const p = await json(crew('/llm'), { method: 'PUT', headers: auth(readOnly), body: JSON.stringify({ choice: { kind: 'profile', profile: 'coding' } }) });
  assert(p.status === 403, `per-agent: expected 403 without memory:write, got ${p.status}`);
  const after = await json(crew('/llm'), { headers: auth(ownerToken) });
  assert(after.status === 200 && !JSON.stringify(after.body.data).includes('coding'), `a refused choice was stored: ${after.status} ${JSON.stringify(after.body.data)}`);
});

await test('Teardown — close tunnel', async () => {
  // The registry records a computer two seconds after it connects (services/connector/registry.ts
  // SETTLE_MS); this suite runs faster than that, and a computer closed before then is not remembered.
  await new Promise(res => setTimeout(res, 2500));
  await tunnel?.close();
});

await test('Offline after the computer held it → 409 AGENT_OFFLINE naming the computer, nothing written', async () => {
  // The computer is remembered with what it said, so the agent is one crewaimeat runs that is only off.
  const offline = (x: { status: number; body: any }) => x.status === 409 && x.body?.error?.code === 'AGENT_OFFLINE';
  let r = await json(crew('/validate'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: goodDoc }) });
  for (let i = 0; i < 20 && !offline(r); i++) {
    await new Promise(res => setTimeout(res, 250));
    r = await json(crew('/validate'), { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ doc: goodDoc }) });
  }
  expectRefusal(r, 409, 'AGENT_OFFLINE');
  assert(String(r.body.error.message).includes('Crew computer'), `names the computer: ${r.body.error.message}`);
  const read = await json(crew(), { headers: auth(ownerToken) });
  assert(read.body.data.online === false && read.body.data.crew_runtime?.present === true, `read back: ${JSON.stringify(read.body.data.crew_runtime)}`);
});

console.log("\nPhase 6: the catalogue an offline agent left behind");

const catalogue = {
  spec: 'aimeat.llm-catalog/1',
  profiles: ['from-the-agent'],
  models: [{ label: 'openrouter:m/two', type: 'openrouter', id: 'm/two', api_key_env: 'OPENROUTER_API_KEY' }],
};

await test('27. The agent publishes its catalogue with its own token and no extra grant', async () => {
  // The agent holds '*', which does NOT carry memory:write-reserved. Into the owner's namespace that
  // write is refused, which is why the catalogue never reached a hosted node.
  const intoOwner = await json('/v1/memory', {
    method: 'POST', headers: auth(agentToken),
    body: JSON.stringify({ key: 'crews.llm.catalog', value: catalogue, visibility: 'owner', owner_scope: true }),
  });
  assert(intoOwner.status === 403, `into the owner's namespace should be refused, got ${intoOwner.status}`);

  const own = await json('/v1/memory', {
    method: 'POST', headers: auth(agentToken),
    body: JSON.stringify({ key: 'crews.llm.catalog', value: catalogue, visibility: 'owner' }),
  });
  assert(own.status === 201 || own.status === 200, `into its own namespace: ${own.status} ${JSON.stringify(own.body?.error)}`);
});

await test("28. The menu of an offline agent is that agent's own catalogue", async () => {
  // A catalogue in the owner's namespace is not this agent's: another agent on another machine could
  // have written it. The owner can write one there; the menu must not read it.
  const decoy = await json('/v1/memory', {
    method: 'POST', headers: auth(ownerToken),
    body: JSON.stringify({ key: 'crews.llm.catalog', value: { ...catalogue, profiles: ['from-the-owner-key'] }, visibility: 'owner' }),
  });
  assert(decoy.status === 201 || decoy.status === 200, `decoy ${decoy.status}`);

  let r = await json(crew('/menu'), { headers: auth(ownerToken) });
  for (let i = 0; i < 20 && r.body?.data?.source === 'runtime'; i++) { await sleep(250); r = await json(crew('/menu'), { headers: auth(ownerToken) }); }
  assert(r.status === 200, `menu ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.source === 'catalog', `expected the published catalogue, got ${r.body.data.source}`);
  assert(JSON.stringify(r.body.data.profiles) === '["from-the-agent"]', `profiles ${JSON.stringify(r.body.data.profiles)}`);
  assert(r.body.data.models[0]?.id === 'm/two', `models ${JSON.stringify(r.body.data.models)}`);
  // A runtime that does not answer is read as honouring nothing: the catalogue it published says
  // which models its computer reaches, not what its code does.
  assert(JSON.stringify(r.body.data.features) === '[]', `features of an agent that is away: ${JSON.stringify(r.body.data.features)}`);
});

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
