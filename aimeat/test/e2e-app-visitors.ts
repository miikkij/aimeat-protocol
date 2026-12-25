/**
 * @file test/e2e-app-visitors.ts
 * @description E2E for the visitor report of one published app (GET /v1/apps/visitors, PUT
 *   /v1/apps/visitors/measurement): opens split by whether anybody was signed in, answered as counts
 *   and never as names; the measurement switch that creates the page's signal stream; people against
 *   AI with the AIs named; and where people came from, at the precision the app's owner picked, read
 *   from the headers a reverse proxy sets. The suite stands in for that proxy by sending X-Geo-*
 *   itself, which the runner allows by starting the node with AIMEAT_GEO_HEADERS=true.
 *
 *   The refusals are measured: a second owner asking about this app, a second owner switching its
 *   measurement, an agent of the right owner holding the wrong scope, and an app that does not exist.
 *
 *   Phase 5 is the privacy notice's thirteen months: old visits are written into the node's own
 *   database from this process, and the node's real job, fired through the operator's door, folds
 *   the fourteen-month one and leaves the twelve-month one and a call of another kind alone.
 * @version-history
 *   2026-12-25 — 19g and 19h: sources and campaigns per app, and events an agent writes.
 *   2026-12-24 — Phase 4b: the statistics of every app of the account, read as owner, agent and CLI.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: the narrow agent's refused measurement write reads the owner's report unchanged.
 *   2026-10-20 — Phase 5's fourteen-month visitor is an account seen only then, not B, whose recent
 *     opens now carry B's GHII.
 *   2026-09-27 — Tests 16-19 call aimeat_app_manage (actions visitors, visitors_measure).
 *   v1.1.0 — 2026-09-25 — Phase 5: core:usage-visit-retention on the runner's backend.
 *   v1.0.0 — 2026-09-18 — Initial.
 */

// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-visitors

import { createHash } from 'node:crypto';
import * as ed from '@noble/ed25519';
import type { Kysely } from 'kysely';
import { createStorage, type StorageProvider } from '../src/storage/storage-factory.js';
import { USAGE_FOLDED_VISITOR, type Storage } from '../src/storage/interface.js';
import { rebuildUsageRollup } from '../src/services/usage/rollup-engine.js';
import { readAppVisitors, type AppVisitorsReport } from '../src/services/app/visitors.js';
import { pinnedSqlitePath, serverDbUrl } from './helpers/server-db.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`✅ ${name}`);
  } catch (e) {
    failed++;
    console.log(`❌ ${name}: ${(e as Error).message}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any; text: string }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
    });
    if (res.status === 429 && attempt < 5) { await new Promise((r) => setTimeout(r, 1200)); continue; }
    const text = await res.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = { _raw: text }; }
    return { status: res.status, body, text };
  }
}

(ed as any).hashes.sha512 = (...msgs: Uint8Array[]) => {
  const h = createHash('sha512');
  for (const m of msgs) h.update(m);
  return new Uint8Array(h.digest());
};

async function signMsg(privB64: string, msg: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}

async function makeOwner(name: string): Promise<{ token: string; ghii: string; owner: string }> {
  const owner = `${name}${Date.now().toString(36).slice(-6)}`;
  for (let attempt = 0; ; attempt++) {
    const reg = await json('/v1/ghii', {
      method: 'POST',
      body: JSON.stringify({ username: owner, display_name: owner, password: 'VisitorsTest1234' }),
    });
    if (reg.status === 429 && attempt < 8) { await new Promise((r) => setTimeout(r, 1500)); continue; }
    assert(reg.status === 201, `registration failed: ${reg.status} ${JSON.stringify(reg.body)}`);
    const tok = await ownerSignIn(BASE, owner, 'VisitorsTest1234');
    assert(tok.status === 200, `token failed: ${tok.status}`);
    return { token: tok.body.data.token as string, ghii: `${owner}@${NODE_ID}`, owner };
  }
}

async function makeAgent(ownerCtx: { token: string; owner: string }, scopes: string[]): Promise<string> {
  const name = `visagent${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 900 + 100)}`;
  const reg = await json('/v1/agents', {
    method: 'POST', headers: authed(ownerCtx.token),
    body: JSON.stringify({ name, owner: ownerCtx.owner, scopes }),
  });
  assert(reg.status === 201, `agent registration failed: ${reg.status}`);
  const gaii = reg.body.data.agent.gaii as string;
  const privKey = reg.body.data.private_key as string;
  const timestamp = new Date().toISOString();
  const signature = await signMsg(privKey, gaii + timestamp);
  const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature }) });
  assert(tok.status === 200, 'agent token failed');
  return tok.body.data.token as string;
}

const authed = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
const CHATGPT_ASKED = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot';
const GPTBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot';

/** A header value the way nginx forwards a UTF-8 name: raw bytes, which fetch carries as latin1. */
const asProxyBytes = (s: string): string => Buffer.from(s, 'utf8').toString('latin1');

/** Open the app the way a visitor does, with what a proxy would add. */
async function open(path: string, userAgent: string, extra: Record<string, string> = {}): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, { headers: { 'User-Agent': userAgent, ...extra } });
    if (res.status === 429 && attempt < 5) { await new Promise((r) => setTimeout(r, 1200)); continue; }
    await res.arrayBuffer();
    return res.status;
  }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 600));   // the serve path does not await its counters

console.log('═══ E2E: app visitors — who opened my app, when and from where ═══');
console.log(`Base: ${BASE}`);

console.log('\nSetup');
const A = await makeOwner('visown');
const B = await makeOwner('visother');
const narrowAgentToken = await makeAgent(A, ['memory:read']);

const filename = `visitors${Date.now().toString(36).slice(-5)}.html`;
const APP_ID = `${A.owner}/${filename}`;
const appPath = `/v1/apps/${A.owner}/${filename}`;
const reportUrl = (days?: number | string): string =>
  `/v1/apps/visitors?app_id=${encodeURIComponent(APP_ID)}${days === undefined ? '' : `&days=${days}`}`;

await test('0. publish the app the report is about', async () => {
  const html = '<!doctype html><html><body><h1>Visitors demo</h1></body></html>';
  const pub = await json('/v1/apps', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({
      filename, content: Buffer.from(html, 'utf-8').toString('base64'),
      name: 'Visitors demo', description: 'visitor report fixture', category: 'utility', tags: ['demo'],
    }),
  });
  assert(pub.status === 201, `publish failed: ${pub.status} ${JSON.stringify(pub.body)}`);
});

console.log('\nPhase 1 — opens are always counted, split by whether anybody was signed in');

await test('1. three anonymous opens and two signed-in opens by one person read as 3 + 2, one person', async () => {
  for (let i = 0; i < 3; i++) assert((await open(appPath, CHROME)) === 200, 'anonymous open failed');
  for (let i = 0; i < 2; i++) assert((await open(appPath, CHROME, authed(B.token))) === 200, 'signed-in open failed');
  await settle();

  const rep = await json(reportUrl(), { headers: authed(A.token) });
  assert(rep.status === 200, `expected a report, got ${rep.status} ${JSON.stringify(rep.body)}`);
  const d = rep.body.data;
  assert(d.app === APP_ID, `app echoed as ${d.app}`);
  assert(d.days === 30, `the default window is 30 days, got ${d.days}`);
  assert(d.opens.anonymous === 3, `expected 3 anonymous opens, got ${JSON.stringify(d.opens)}`);
  assert(d.opens.signed_in === 2, `expected 2 signed-in opens, got ${d.opens.signed_in}`);
  assert(d.opens.total === 5, `expected 5 opens, got ${d.opens.total}`);
  assert(d.opens.signed_in_people === 1, `two opens by one person are one person, got ${d.opens.signed_in_people}`);
  assert(d.opens.lifetime >= 5, `the lifetime counter should hold at least these five, got ${d.opens.lifetime}`);
  assert(Array.isArray(d.opens.series) && d.opens.series.length === 1, 'one day of opens is one series entry');
  assert(d.opens.series[0].anonymous === 3 && d.opens.series[0].signed_in === 2, 'the day carries the same split');
});

await test('2. the report counts the visitor and never names them', async () => {
  const rep = await json(reportUrl(), { headers: authed(A.token) });
  assert(!rep.text.includes(B.owner), 'the signed-in visitor\'s name must not appear anywhere in the answer');
});

await test('3. before measurement is on, the second half of the report is null, not zeros', async () => {
  const rep = await json(reportUrl(), { headers: authed(A.token) });
  assert(rep.body.data.measurement.on === false, 'measurement starts off');
  assert(rep.body.data.measurement.geo === 'off', 'and keeps no place');
  assert(rep.body.data.visitors === null, 'an unmeasured app answers null so nobody reads "no AI came"');
});

await test('4. the window is 0 to 360 days: 0 is today, too large is clamped, nonsense is the default', async () => {
  const today = await json(reportUrl(0), { headers: authed(A.token) });
  assert(today.body.data.days === 0 && today.body.data.from === today.body.data.to, 'days=0 is today only');
  assert(today.body.data.opens.total === 5, 'today still holds today\'s opens');
  const wide = await json(reportUrl(9999), { headers: authed(A.token) });
  assert(wide.body.data.days === 360, `9999 clamps to 360, got ${wide.body.data.days}`);
  const junk = await json(reportUrl('abc'), { headers: authed(A.token) });
  assert(junk.body.data.days === 30, `nonsense falls back to 30, got ${junk.body.data.days}`);
});

console.log('\nPhase 2 — the switch, and who came once it is on');

await test('5. switching measurement on at city precision creates the page stream', async () => {
  const on = await json('/v1/apps/visitors/measurement', {
    method: 'PUT', headers: authed(A.token),
    body: JSON.stringify({ app_id: APP_ID, on: true, geo: 'city' }),
  });
  assert(on.status === 200, `switch failed: ${on.status} ${JSON.stringify(on.body)}`);
  assert(on.body.data.on === true && on.body.data.geo === 'city', `answered ${JSON.stringify(on.body.data)}`);
  assert(on.body.data.geo_available === true, 'the runner starts the node with the place headers on');
  const streams = await json('/v1/signals/streams', { headers: authed(A.token) });
  assert(streams.body.data.streams.some((s: any) => s.streamId === on.body.data.stream_id), 'the stream exists on the signals door too');
});

await test('6. two people and two AI fetches: people are placed, machines are not', async () => {
  const helsinki = { 'X-Geo-Country': 'FI', 'X-Geo-Region': 'Uusimaa', 'X-Geo-City': 'Helsinki', 'X-Geo-Lat': '60.1699', 'X-Geo-Lon': '24.9384' };
  const jyvaskyla = { 'X-Geo-Country': 'fi', 'X-Geo-Region': asProxyBytes('Keski-Suomi'), 'X-Geo-City': asProxyBytes('Jyväskylä'), 'X-Geo-Lat': '62.2415', 'X-Geo-Lon': '25.7209' };
  const dataCentre = { 'X-Geo-Country': 'US', 'X-Geo-Region': 'Virginia', 'X-Geo-City': 'Ashburn', 'X-Geo-Lat': '39.0438', 'X-Geo-Lon': '-77.4874' };
  await open(appPath, CHROME, helsinki);
  await open(appPath, CHROME, jyvaskyla);
  await open(appPath, CHATGPT_ASKED, dataCentre);
  await open(appPath, GPTBOT, dataCentre);
  await settle();

  const rep = await json(reportUrl(), { headers: authed(A.token) });
  const v = rep.body.data.visitors;
  assert(v, 'a measured app answers the second half');
  assert(v.total === 4 && v.humans === 2 && v.ai === 2, `expected 2 people and 2 AI, got ${JSON.stringify({ t: v.total, h: v.humans, ai: v.ai })}`);
  const chatgpt = v.ai_agents.find((a: any) => a.name === 'chatgpt');
  assert(chatgpt && chatgpt.asked === 1 && chatgpt.crawled === 1, `chatgpt asked once and crawled once, got ${JSON.stringify(v.ai_agents)}`);

  assert(v.countries.length === 1 && v.countries[0].country === 'FI' && v.countries[0].people === 2,
    `both people are in FI and the data centre is on no map, got ${JSON.stringify(v.countries)}`);
  const cities = v.places.map((p: any) => p.city).sort();
  assert(JSON.stringify(cities) === JSON.stringify(['Helsinki', 'Jyväskylä']), `a UTF-8 city name must survive the header, got ${JSON.stringify(cities)}`);
  const hel = v.places.find((p: any) => p.city === 'Helsinki');
  assert(hel.lat === 60.2 && hel.lon === 24.9, `coordinates are kept to one decimal, got ${hel.lat}, ${hel.lon}`);
  assert(hel.region === 'Uusimaa' && hel.people === 1, `the place carries its region and count, got ${JSON.stringify(hel)}`);
});

await test('7. a person the proxy could not place is counted as unknown, not dropped', async () => {
  await open(appPath, CHROME);   // told nothing: the proxy looked and found no place
  await settle();
  const rep = await json(reportUrl(), { headers: authed(A.token) });
  const v = rep.body.data.visitors;
  const unknown = v.countries.find((c: any) => c.country === v.unknown_country);
  assert(unknown && unknown.people === 1, `expected one unknown place, got ${JSON.stringify(v.countries)}`);
});

await test('8. at country precision a city is not kept, whatever the proxy sends', async () => {
  const set = await json('/v1/apps/visitors/measurement', {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ app_id: APP_ID, on: true, geo: 'country' }),
  });
  assert(set.body.data.geo === 'country', 'precision changed');
  await open(appPath, CHROME, { 'X-Geo-Country': 'SE', 'X-Geo-Region': 'Stockholm', 'X-Geo-City': 'Stockholm', 'X-Geo-Lat': '59.33', 'X-Geo-Lon': '18.07' });
  await settle();
  const v = (await json(reportUrl(), { headers: authed(A.token) })).body.data.visitors;
  assert(v.countries.some((c: any) => c.country === 'SE' && c.people === 1), 'the country is counted');
  assert(!v.places.some((p: any) => p.country === 'SE'), `no Swedish place may be kept at country precision, got ${JSON.stringify(v.places)}`);
});

await test('9. a place that is not a country code is not used as one', async () => {
  await open(appPath, CHROME, { 'X-Geo-Country': '__proto__' });
  await open(appPath, CHROME, { 'X-Geo-Country': 'FIN' });
  await settle();
  const v = (await json(reportUrl(), { headers: authed(A.token) })).body.data.visitors;
  assert(v.countries.every((c: any) => /^[A-Z]{2}$/.test(c.country)), `every key is two capital letters, got ${JSON.stringify(v.countries)}`);
  assert(v.countries.find((c: any) => c.country === v.unknown_country).people === 3, 'both land in the unknown place');
});

await test('10. switching off keeps what was collected and stops counting', async () => {
  const off = await json('/v1/apps/visitors/measurement', {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ app_id: APP_ID, on: false }),
  });
  assert(off.status === 200 && off.body.data.on === false, `switch off failed: ${off.status}`);
  assert(off.body.data.geo === 'country', 'the chosen precision is remembered for the next time it goes on');
  const before = (await json(reportUrl(), { headers: authed(A.token) })).body.data;
  assert(before.measurement.on === false, 'the report says it is off');
  assert(before.visitors && before.visitors.total === 8, `the eight counted visits are still there, got ${before.visitors?.total}`);
  await open(appPath, CHROME, { 'X-Geo-Country': 'NO' });
  await settle();
  const after = (await json(reportUrl(), { headers: authed(A.token) })).body.data;
  assert(after.visitors.total === 8, 'a disabled stream counts nothing more');
  assert(after.opens.total === before.opens.total + 1, 'while the open itself is still counted, as it always is');
});

console.log('\nPhase 3 — refusals');

await test('11. a second owner cannot read this app\'s visitors', async () => {
  const rep = await json(reportUrl(), { headers: authed(B.token) });
  assert(rep.status === 403, `expected 403 for another owner, got ${rep.status}`);
});

await test('12. a second owner cannot switch this app\'s measurement', async () => {
  const set = await json('/v1/apps/visitors/measurement', {
    method: 'PUT', headers: authed(B.token), body: JSON.stringify({ app_id: APP_ID, on: true, geo: 'city' }),
  });
  assert(set.status === 403, `expected 403 for another owner, got ${set.status}`);
  const still = (await json(reportUrl(), { headers: authed(A.token) })).body.data.measurement;
  assert(still.on === false && still.geo === 'country', 'and nothing changed');
});

await test('13. the owner\'s own agent without the signals scope is refused on both doors', async () => {
  const read = await json(reportUrl(), { headers: authed(narrowAgentToken) });
  assert(read.status === 403, `expected 403 without signals:read, got ${read.status}`);
  const write = await json('/v1/apps/visitors/measurement', {
    method: 'PUT', headers: authed(narrowAgentToken), body: JSON.stringify({ app_id: APP_ID, on: true }),
  });
  assert(write.status === 403, `expected 403 without signals:write, got ${write.status}`);
  const still = (await json(reportUrl(), { headers: authed(A.token) })).body.data.measurement;
  assert(still.on === false && still.geo === 'country', `the narrow agent's refused write changed the measurement: ${JSON.stringify(still)}`);
});

await test('14. no token, a malformed id, an unknown app and an unknown precision', async () => {
  assert((await json(reportUrl())).status === 401, 'no token is 401');
  assert((await json('/v1/apps/visitors?app_id=nonsense', { headers: authed(A.token) })).status === 400, 'a malformed id is 400');
  const missing = await json(`/v1/apps/visitors?app_id=${encodeURIComponent(`${A.owner}/no-such-app.html`)}`, { headers: authed(A.token) });
  assert(missing.status === 404, `an app that does not exist is 404, got ${missing.status}`);
  const bad = await json('/v1/apps/visitors/measurement', {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ app_id: APP_ID, on: true, geo: 'street' }),
  });
  assert(bad.status === 400, `an unknown precision is 400, got ${bad.status}`);
});

await test('15. switching off an app that was never measured creates nothing', async () => {
  const other = `unmeasured${Date.now().toString(36).slice(-5)}.html`;
  const pub = await json('/v1/apps', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({
      filename: other, content: Buffer.from('<!doctype html><p>x</p>', 'utf-8').toString('base64'),
      name: 'Unmeasured', description: 'never measured', category: 'utility', tags: ['demo'],
    }),
  });
  assert(pub.status === 201, `publish failed: ${pub.status}`);
  const before = (await json('/v1/signals/streams', { headers: authed(A.token) })).body.data.streams.length;
  const off = await json('/v1/apps/visitors/measurement', {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ app_id: `${A.owner}/${other}`, on: false }),
  });
  assert(off.status === 200 && off.body.data.on === false, 'answers off');
  const after = (await json('/v1/signals/streams', { headers: authed(A.token) })).body.data.streams.length;
  assert(after === before, 'and no stream was made just to be disabled');
});

console.log('\nPhase 4 — the same answer in chat: the two MCP tools');

function parseSSE(text: string): any[] {
  const out: any[] = [];
  const NL = String.fromCharCode(10);
  for (const evt of text.split(NL + NL)) {
    let data = '';
    for (const line of evt.trim().split(NL)) if (line.startsWith('data: ')) data += line.slice(6);
    if (data) { try { out.push(JSON.parse(data)); } catch { /* not a JSON frame */ } }
  }
  return out;
}

/** One MCP tool call on a fresh session. */
async function mcpCall(token: string, name: string, args: Record<string, unknown>): Promise<{ raw: string; parsed: any; isError: boolean; rpcError: any }> {
  let sessionId = '';
  let id = 1;
  const rpc = async (method: string, params: Record<string, unknown>): Promise<any> => {
    const res = await fetch(`${BASE}/v1/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
        ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('text/event-stream')) return parseSSE(await res.text())[0] ?? {};
    return await res.json();
  };
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'App visitors E2E', version: '1.0.0' } });
  const out = await rpc('tools/call', { name, arguments: args });
  const raw = out?.result?.content?.[0]?.text ?? '';
  let parsed: any = null;
  try { parsed = JSON.parse(raw); } catch { /* a refusal is prose */ }
  return { raw, parsed, isError: !!out?.result?.isError, rpcError: out?.error ?? null };
}

const signalsAgentToken = await makeAgent(A, ['signals:read', 'signals:write']);
const otherOwnersAgentToken = await makeAgent(B, ['signals:read', 'signals:write']);

await test('16. aimeat_app_manage visitors answers what the REST door answers', async () => {
  const viaRest = (await json(reportUrl(), { headers: authed(A.token) })).body.data;
  const viaMcp = await mcpCall(signalsAgentToken, 'aimeat_app_manage', { action: 'visitors', filename });
  assert(!viaMcp.isError && viaMcp.parsed, `the tool refused: ${viaMcp.raw} ${JSON.stringify(viaMcp.rpcError)}`);
  assert(viaMcp.parsed.app === APP_ID, `the agent's own account names the app, got ${viaMcp.parsed.app}`);
  assert(viaMcp.parsed.opens.total === viaRest.opens.total, 'same opens on both doors');
  assert(viaMcp.parsed.visitors.total === viaRest.visitors.total, 'same visitors on both doors');
});

await test('17. aimeat_app_manage visitors_measure switches it back on, and the REST door sees it', async () => {
  const on = await mcpCall(signalsAgentToken, 'aimeat_app_manage', { action: 'visitors_measure', filename, on: true, geo: 'region' });
  assert(!on.isError && on.parsed?.on === true && on.parsed?.geo === 'region', `the tool answered ${on.raw}`);
  const seen = (await json(reportUrl(), { headers: authed(A.token) })).body.data.measurement;
  assert(seen.on === true && seen.geo === 'region', `the REST door reads ${JSON.stringify(seen)}`);
});

await test('18. another owner\'s agent naming this filename reaches its own account, which has no such app', async () => {
  const read = await mcpCall(otherOwnersAgentToken, 'aimeat_app_manage', { action: 'visitors', filename });
  assert(read.isError && read.raw.includes('APP_NOT_FOUND'), `expected APP_NOT_FOUND, got ${read.raw}`);
  const write = await mcpCall(otherOwnersAgentToken, 'aimeat_app_manage', { action: 'visitors_measure', filename, on: false });
  assert(write.isError && write.raw.includes('APP_NOT_FOUND'), `expected APP_NOT_FOUND, got ${write.raw}`);
  const still = (await json(reportUrl(), { headers: authed(A.token) })).body.data.measurement;
  assert(still.on === true, 'and this app\'s measurement is untouched');
});

await test('19. an agent without the signals scope cannot call either action', async () => {
  const read = await mcpCall(narrowAgentToken, 'aimeat_app_manage', { action: 'visitors', filename });
  assert(read.isError || read.rpcError, `expected a refusal without signals:read, got ${read.raw}`);
  const write = await mcpCall(narrowAgentToken, 'aimeat_app_manage', { action: 'visitors_measure', filename, on: false });
  assert(write.isError || write.rpcError, `expected a refusal without signals:write, got ${write.raw}`);
  const still = (await json(reportUrl(), { headers: authed(A.token) })).body.data.measurement;
  assert(still.on === true, 'and nothing was switched');
});

console.log('\nPhase 4b — every app of the account in one answer (no app named)');

{
  const second = `stats${Date.now().toString(36).slice(-5)}.html`;
  const SECOND_ID = `${A.owner}/${second}`;
  const secondPath = `/v1/apps/${A.owner}/${second}`;
  const publishSecond = async (body: string): Promise<void> => {
    const pub = await json('/v1/apps', {
      method: 'POST', headers: authed(A.token),
      body: JSON.stringify({
        filename: second, content: Buffer.from(`<!doctype html><p>${body}</p>`, 'utf-8').toString('base64'),
        name: 'Statistics demo', description: 'statistics fixture', category: 'utility', tags: ['demo'],
      }),
    });
    assert(pub.status === 201 || pub.status === 200, `publish failed: ${pub.status} ${JSON.stringify(pub.body)}`);
  };
  /**
   * The answer without the instant the counts were last folded, which moves between two reads, and
   * without whether the owner's posts were read, which is the caller's own permission (19h).
   */
  const still = (d: any): any => ({ ...d, computed_through: null, events: { ...d?.events, posts: null } });
  const rowOf = (d: any, app: string): any => d.apps.find((a: any) => a.app === app);

  await test('19a. the owner reads the whole and each app: people, data-centre visits and AIs apart', async () => {
    await publishSecond('one');
    const on = await json('/v1/apps/visitors/measurement', {
      method: 'PUT', headers: authed(A.token), body: JSON.stringify({ app_id: SECOND_ID, on: true, geo: 'city' }),
    });
    assert(on.status === 200, `switch failed: ${on.status}`);
    const helsinki = { 'X-Geo-Country': 'FI', 'X-Geo-Region': 'Uusimaa', 'X-Geo-City': 'Helsinki', 'X-Geo-Lat': '60.1699', 'X-Geo-Lon': '24.9384' };
    const ashburn = { 'X-Geo-Country': 'US', 'X-Geo-Region': 'Virginia', 'X-Geo-City': 'Ashburn', 'X-Geo-Lat': '39.0438', 'X-Geo-Lon': '-77.4874' };
    await open(secondPath, CHROME, helsinki);
    await open(secondPath, CHROME, ashburn);
    await open(secondPath, CHATGPT_ASKED, ashburn);
    await settle();

    const rep = await json('/v1/apps/visitors?days=7', { headers: authed(A.token) });
    assert(rep.status === 200, `expected the statistics, got ${rep.status} ${JSON.stringify(rep.body)}`);
    const d = rep.body.data;
    assert(d.days === 7 && d.day_list.length === 8, `seven days and today, got ${d.day_list?.length}`);
    const row = rowOf(d, SECOND_ID);
    assert(row, `the second app is listed: ${JSON.stringify(d.apps.map((a: any) => a.app))}`);
    assert(row.opens.total === 3 && row.opens.series[7] === 3, `three opens, all today: ${JSON.stringify(row.opens)}`);
    assert(row.visitors.people === 2 && row.visitors.data_centre === 1 && row.visitors.ai === 1,
      `two people, one of them from a data-centre town, and one AI: ${JSON.stringify(row.visitors)}`);
    const town = (city: string): any => d.places.find((p: any) => p.city === city);
    assert(town('Ashburn')?.data_centre === true && town('Helsinki')?.data_centre === false, `the towns are told apart: ${JSON.stringify(d.places)}`);
    const us = d.countries.find((c: any) => c.country === 'US');
    assert(us?.people === 1 && us.data_centre === 1, `the country says the same: ${JSON.stringify(us)}`);

    // The whole is the sum of its apps, and each app reads as its own report does.
    const sumOf = (pick: (a: any) => number): number => d.apps.reduce((n: number, a: any) => n + pick(a), 0);
    assert(d.totals.opens === sumOf((a) => a.opens.total), `the opens add up: ${d.totals.opens}`);
    assert(d.totals.people === sumOf((a) => a.visitors?.people ?? 0), `the people add up: ${d.totals.people}`);
    const one = (await json(reportUrl(7), { headers: authed(A.token) })).body.data;
    const first = rowOf(d, APP_ID);
    assert(first.opens.total === one.opens.total && first.opens.signed_in === one.opens.signed_in, 'the first app\'s opens are those of its own report');
    assert(first.visitors.people === one.visitors.humans && first.visitors.ai === one.visitors.ai, 'and so are its people and AIs');
    assert(!rep.text.includes(B.owner), 'the signed-in visitor is counted and never named');
  });

  await test('19b. an app that is not measured has opens and null visitors, and is not counted as measured', async () => {
    const d = (await json('/v1/apps/visitors', { headers: authed(A.token) })).body.data;
    const all = [...d.apps, ...d.quiet.apps];
    assert(d.totals.apps === all.length, `every app is in one of the two lists: ${d.totals.apps} against ${all.length}`);
    const bare = d.apps.find((a: any) => a.filename.startsWith('unmeasured'));
    assert(bare && bare.visitors === null && bare.measurement.on === false, `null, not zeros: ${JSON.stringify(bare)}`);
    assert(d.totals.measured_apps === 2, `two apps are measured, got ${d.totals.measured_apps}`);
  });

  await test('19c. a day the app was published on carries its newest version and says it was the first day', async () => {
    await publishSecond('two');
    const d = (await json('/v1/apps/visitors?days=7', { headers: authed(A.token) })).body.data;
    const row = rowOf(d, SECOND_ID);
    assert(sameJson(row.publishes, [{ day: d.to, version: 2, first: true }]), `got ${JSON.stringify(row.publishes)}`);
    assert(row.new === true, 'an app first published today is new');
  });

  await test('19d. an agent reads the same over MCP and through the CLI', async () => {
    const viaRest = (await json('/v1/apps/visitors?days=7', { headers: authed(A.token) })).body.data;
    const viaMcp = await mcpCall(signalsAgentToken, 'aimeat_app_manage', { action: 'visitors', days: 7 });
    assert(!viaMcp.isError && viaMcp.parsed, `the tool refused: ${viaMcp.raw} ${JSON.stringify(viaMcp.rpcError)}`);
    const cli = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_app_manage');
    assert(!!cli, 'aimeat_app_manage is in the CLI dispatch table');
    const viaCli = await cli.handler({ client: new AimeatClient(BASE, signalsAgentToken), config: {} as never, agentPath: 'e2e' }, { action: 'visitors', days: 7 }) as any;
    assert(viaRest.totals.opens > 0, 'there is something to compare');
    assert(sameJson(still(viaMcp.parsed), still(viaRest)), `MCP differs: ${viaMcp.raw.slice(0, 300)}`);
    assert(sameJson(still(viaCli?.data), still(viaRest)), `CLI differs: ${JSON.stringify(viaCli).slice(0, 300)}`);
  });

  await test('19e. a page of one app says where the next begins, and the totals stay whole', async () => {
    const whole = (await json('/v1/apps/visitors?days=7', { headers: authed(A.token) })).body.data;
    const seen: string[] = [];
    let next: number | null = 0;
    for (let i = 0; next !== null && i < 20; i++) {
      const d: any = (await json(`/v1/apps/visitors?days=7&limit=1&offset=${next}`, { headers: authed(A.token) })).body.data;
      assert(d.apps.length <= 1, 'one app at most');
      assert(sameJson(d.totals, whole.totals), `the totals cover every app: ${JSON.stringify(d.totals)}`);
      seen.push(...d.apps.map((a: any) => a.app));
      next = d.next_offset;
    }
    assert(sameJson(seen, whole.apps.map((a: any) => a.app)), `the pages hold every app once, in order: ${JSON.stringify(seen)}`);
    assert((await json('/v1/apps/visitors?limit=0', { headers: authed(A.token) })).status === 400, 'a page of none is 400');
  });

  await test('19f. another account reads its own apps only, and a caller without the scope reads nothing', async () => {
    const other = await json('/v1/apps/visitors', { headers: authed(B.token) });
    assert(other.status === 200 && other.body.data.totals.opens === 0, `B has no opens: ${JSON.stringify(other.body.data?.totals)}`);
    assert(!other.text.includes(A.owner), 'and nothing of A is in B\'s answer');
    const agent = await mcpCall(otherOwnersAgentToken, 'aimeat_app_manage', { action: 'visitors' });
    assert(!agent.isError && agent.parsed?.totals.opens === 0 && !agent.raw.includes(A.owner), `nor in its agent's: ${agent.raw.slice(0, 200)}`);
    const narrow = await json('/v1/apps/visitors', { headers: authed(narrowAgentToken) });
    assert(narrow.status === 403 && !narrow.text.includes(second), `expected 403 without signals:read, got ${narrow.status}`);
    const narrowMcp = await mcpCall(narrowAgentToken, 'aimeat_app_manage', { action: 'visitors' });
    assert((narrowMcp.isError || narrowMcp.rpcError) && !narrowMcp.raw.includes(second), `expected a refusal, got ${narrowMcp.raw.slice(0, 200)}`);
    assert((await json('/v1/apps/visitors')).status === 401, 'no token is 401');
  });

  await test('19g. people are counted by source and campaign, and an app without measurement has them too', async () => {
    const before = (await json('/v1/apps/visitors?days=7', { headers: authed(A.token) })).body.data;
    const bareApp = before.apps.find((a: any) => a.filename.startsWith('unmeasured')) as { app: string; filename: string };
    const barePath = `/v1/apps/${A.owner}/${bareApp.filename}`;
    await open(`${barePath}?utm_source=mastodon&utm_campaign=Winter%20Sale`, CHROME);
    await open(`${barePath}?utm_source=mastodon&utm_campaign=Winter%20Sale`, CHROME);
    await open(`${barePath}?utm_source=mastodon&utm_campaign=Winter%20Sale`, CHROME, { 'Sec-GPC': '1' });
    await open(`${barePath}?utm_source=mastodon&utm_campaign=Winter%20Sale`, GPTBOT);
    await open(barePath, CHROME, { Referer: 'https://www.google.fi/search?q=a' });
    await settle();
    const d = (await json('/v1/apps/visitors?days=7', { headers: authed(A.token) })).body.data;
    const row = rowOf(d, bareApp.app);
    assert(row.visitors === null, 'the app is still not measured');
    const label = row.sources.named.find((s: any) => s.campaign === 'winter-sale');
    assert(label?.source === 'mastodon' && label.people === 2 && label.days[d.to] === 2,
      `two people by the campaign; the opted-out one and the crawler are not in it: ${JSON.stringify(row.sources)}`);
    assert(row.sources.channels.social === 2 && row.sources.channels.search === 1, `the channels say the same: ${JSON.stringify(row.sources.channels)}`);
    assert(d.sources.counting === true && d.sources.since === d.to, `counted since today: ${JSON.stringify({ c: d.sources.counting, s: d.sources.since })}`);
    assert(d.sources.channels.social === before.sources.channels.social + 2, `and the whole grew by them: ${JSON.stringify(d.sources.channels)}`);
    assert(row.trend === null && d.trends.days === 28 && d.trends.whole.last28 === 0, `an app published today has no trend: ${JSON.stringify(d.trends)}`);
    assert(typeof row.search.state === 'string' && typeof d.search.node_on === 'boolean', `the search state is there: ${JSON.stringify(row.search)}`);
  });

  await test('19h. an event the owner\'s agent writes is in the answer, and a caller of another account sees none of it', async () => {
    const writer = await makeAgent(A, ['signals:read', 'memory:read', 'memory:write', 'memory:write-as-owner', 'memory:read-as-owner']);
    const today = (await json('/v1/apps/visitors?days=7', { headers: authed(A.token) })).body.data;
    const key = today.events.key as string;
    const wrote = await mcpCall(writer, 'aimeat_memory_write', {
      key, owner_scope: true, visibility: 'owner',
      value: { events: [
        { id: 'ad-1', day: today.to, where: 'Local paper', message: 'An advertisement of the demo', app: second },
        { id: 'broken', day: 'yesterday', where: 'Nowhere' },
      ] },
    });
    assert(!wrote.isError && !wrote.rpcError, `the agent writes the record: ${wrote.raw.slice(0, 300)}`);
    const d = (await json('/v1/apps/visitors?days=7', { headers: authed(A.token) })).body.data;
    assert(d.events.list.length === 1, `the line that is no event is left out: ${JSON.stringify(d.events.list)}`);
    const [event] = d.events.list;
    assert(event.kind === 'written' && event.day === d.to && event.where === 'Local paper' && sameJson(event.apps, [second]), `got ${JSON.stringify(event)}`);
    const agents = await mcpCall(writer, 'aimeat_app_manage', { action: 'visitors', days: 7 });
    assert(sameJson(agents.parsed?.events.list, d.events.list), `the agent reads the same events: ${agents.raw.slice(0, 200)}`);
    // The owner's posts are another permission's to give (connections:read-as-owner).
    assert(agents.parsed.events.posts.read === false && agents.parsed.events.posts.reason !== null, `the posts say they were not read: ${JSON.stringify(agents.parsed.events.posts)}`);
    const other = await json('/v1/apps/visitors?days=7', { headers: authed(B.token) });
    assert(other.body.data.events.list.length === 0 && !other.text.includes('Local paper'), 'nothing of it reaches the other account');

    // The visibility of the record decides, on both interfaces: an agent that does not read as the owner loses a private one.
    const eventsOf = async (token: string): Promise<number[]> => [
      (await json('/v1/apps/visitors?days=7', { headers: authed(token) })).body.data.events.list.length,
      (await mcpCall(token, 'aimeat_app_manage', { action: 'visitors', days: 7 })).parsed?.events.list.length,
    ];
    assert(sameJson(await eventsOf(signalsAgentToken), [1, 1]), 'an agent of the owner reads events kept for the owner\'s agents');
    const hidden = await mcpCall(writer, 'aimeat_memory_write', {
      key, owner_scope: true, visibility: 'private', value: { events: [{ id: 'ad-1', day: today.to, where: 'Local paper', message: 'An advertisement of the demo', app: second }] },
    });
    assert(!hidden.isError && !hidden.rpcError, `the record is made private: ${hidden.raw.slice(0, 300)}`);
    assert(sameJson(await eventsOf(signalsAgentToken), [0, 0]), 'and then that agent reads none of them');
    assert(sameJson(await eventsOf(writer), [1, 1]), 'while an agent that reads as the owner still does');
  });
}

console.log('\nPhase 5 — after thirteen months a visit keeps its count and loses the name');

// Nothing reachable over HTTP can backdate a visit, so this phase writes old ones into the node's
// own database from here, the way e2e-organism-scope-gate reaches its backend, and then drives the
// node's real job through the operator's trigger door. On both backends: the runner pins which.
const provider = (process.env.AIMEAT_DB ?? 'memory') as StorageProvider;
const dbUrl = serverDbUrl();
const sqlitePath = pinnedSqlitePath();
// An in-memory backend lives inside the server process, and a second handle would open a DIFFERENT
// empty database. That is a failure here rather than a skip: a phase that passes by not running
// proves nothing, and the runner always pins one of the two backends it can reach.
const canOpenBackend = (provider === 'sqlite' && !!sqlitePath) || (provider === 'postgres-kysely' && !!dbUrl);

/** Noon UTC on the day `months` calendar months ago. */
const monthsAgo = (months: number): string => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, now.getUTCDate(), 12, 0, 0)).toISOString();
};

/** One archived raw row by id. The archive has no read door on purpose, so this reads the table. */
async function archivedOwner(storage: Storage, id: string): Promise<string | undefined> {
  if (provider === 'sqlite') {
    const db = (storage as unknown as { db: { prepare(sql: string): { get(...a: unknown[]): unknown } } }).db;
    return (db.prepare('SELECT ownerGhii FROM usage_calls_archive WHERE id = ?').get(id) as { ownerGhii?: string } | undefined)?.ownerGhii;
  }
  const db = (storage as unknown as { db: Kysely<any> }).db;
  return (await db.selectFrom('UsageCallArchive').select('ownerGhii').where('id', '=', id).executeTakeFirst())?.ownerGhii;
}

async function fireJob(jobId: string): Promise<void> {
  const r = await json(`/v1/admin/scheduler/jobs/${jobId}/trigger`, { method: 'POST', headers: authed(A.token) });
  assert(r.status === 200, `trigger ${jobId}: ${r.status} ${JSON.stringify(r.body)}`);
  assert(r.body.data.job.lastRunResult === 'success', `${jobId} ran and failed: ${r.body.data.job.lastRunError}`);
}

{
  let storage!: Storage;
  const stamp = Date.now().toString(36).slice(-6);
  // A visitor seen only fourteen months ago. Not B: B opened the app signed in above, and since
  // 2026-10-20 those opens are filed under B's GHII (they were under the bare account name, which made
  // B two people), so folding B's old visit would split one person into B and a nameless visitor.
  const visitorOld = `vis14m${stamp}@${NODE_ID}`;
  const visitorNew = `vis12m${stamp}@${NODE_ID}`;
  const oldOpenId = `e2e-visit-14m-${stamp}`;
  const newOpenId = `e2e-visit-12m-${stamp}`;
  const mcpId = `e2e-mcp-14m-${stamp}`;
  const reportOf = (): Promise<AppVisitorsReport> =>
    readAppVisitors(storage, { app: { owner: A.owner, filename }, days: 500, geoAvailable: true });
  let before!: AppVisitorsReport;

  await test('20. the job is seeded, and the fold stands still while old visits are written', async () => {
    assert(canOpenBackend === true, `backend "${provider}" is not reachable from this process (no shared file or URL)`);
    storage = await createStorage({ provider, sqlitePath, dbUrl });
    const jobs = await json('/v1/admin/scheduler/jobs?type=core', { headers: authed(A.token) });
    assert(jobs.status === 200, `the first owner is the operator: ${jobs.status}`);
    assert((jobs.body.data.jobs as Array<{ id: string }>).some(j => j.id === 'core:usage-visit-retention'), 'core:usage-visit-retention is seeded');
    const off = await json('/v1/admin/scheduler/jobs/core:usage-rollup', {
      method: 'PATCH', headers: authed(A.token), body: JSON.stringify({ enabled: false }),
    });
    assert(off.status === 200, `stop the rollup cron: ${off.status}`);

    // The opens above are counted through a buffer that flushes on a timer. Wait until every one of
    // this app's opens is in the table, so the rebuild below counts each exactly once.
    for (let i = 0; i < 40; i++) {
      const seen = await json(`/v1/admin/usage/calls?app_id=${encodeURIComponent(APP_ID)}&surface=app&limit=2000`, { headers: authed(A.token) });
      const stored = await storage.listUsageCalls({ appId: APP_ID, surface: 'app', limit: 2000 });
      if (seen.body.data.count === stored.length) break;
      await new Promise((r) => setTimeout(r, 500));
    }

    const base = { actorKind: 'owner' as const, surface: 'app' as const, coordinate: APP_ID, appId: APP_ID,
      counterpartyGhii: A.ghii, outcome: 'ok' as const, reason: '', durationMs: 0, chargedUnits: 0, unit: '' as const,
      currency: '', entitlementId: '', runId: '', meta: {}, answerChars: 0 };
    await storage.appendUsageCall([
      { ...base, id: oldOpenId, ts: monthsAgo(14), ownerGhii: visitorOld, actorGaii: visitorOld },
      { ...base, id: newOpenId, ts: monthsAgo(12), ownerGhii: visitorNew, actorGaii: visitorNew },
      { ...base, id: mcpId, ts: monthsAgo(14), ownerGhii: visitorOld, actorGaii: visitorOld, surface: 'mcp', coordinate: 'aimeat_memory_write', appId: '', counterpartyGhii: '' },
    ]);
    // The fold counts them the way it counts everything, then the archive sweep moves them out of
    // the hot table, where a year-old row belongs.
    await rebuildUsageRollup(storage, { from: new Date(Date.now() - 500 * 86_400_000).toISOString().slice(0, 10) });
    await fireJob('core:usage-archive');
    assert(await archivedOwner(storage, oldOpenId) === visitorOld, 'the fourteen-month open is in the archive and still names the visitor');

    before = await reportOf();
    assert(before.opens.series.some(d => d.day === monthsAgo(14).slice(0, 10) && d.signed_in === 1), `the old open is counted: ${JSON.stringify(before.opens.series)}`);
  });

  await test('21. the retention job folds the fourteen-month visit, and only that', async () => {
    await fireJob('core:usage-visit-retention');
    assert(await archivedOwner(storage, oldOpenId) === USAGE_FOLDED_VISITOR, 'the fourteen-month open names nobody');
    assert(await archivedOwner(storage, newOpenId) === visitorNew, 'the twelve-month open keeps its visitor');
    assert(await archivedOwner(storage, mcpId) === visitorOld, 'a call of another kind is not a visit and keeps its account');
    const rows = await storage.queryUsageRollup({ cut: 'call.app.visitor', grain: 'day', from: monthsAgo(14).slice(0, 10), to: monthsAgo(14).slice(0, 10), appId: APP_ID });
    assert(!rows.some(r => r.ownerGhii === visitorOld), `the day's visitor row names nobody: ${JSON.stringify(rows.map(r => r.ownerGhii))}`);
    assert(rows.some(r => r.ownerGhii === USAGE_FOLDED_VISITOR && r.calls === 1), 'and the open is still counted');
  });

  await test('22. the owner\'s report gives the same totals before and after', async () => {
    const after = await reportOf();
    assert(after.opens.total === before.opens.total, `total ${before.opens.total} → ${after.opens.total}`);
    assert(after.opens.signed_in === before.opens.signed_in, `signed in ${before.opens.signed_in} → ${after.opens.signed_in}`);
    assert(after.opens.anonymous === before.opens.anonymous, `anonymous ${before.opens.anonymous} → ${after.opens.anonymous}`);
    assert(after.opens.signed_in_people === before.opens.signed_in_people, `people ${before.opens.signed_in_people} → ${after.opens.signed_in_people}`);
    assert(sameJson(after.opens.series, before.opens.series), 'every day reads the same');
    const on = await json('/v1/admin/scheduler/jobs/core:usage-rollup', {
      method: 'PATCH', headers: authed(A.token), body: JSON.stringify({ enabled: true }),
    });
    assert(on.status === 200, `the rollup cron back on: ${on.status}`);
  });
}

console.log(`\n═══ ${passed} passed, ${failed} failed ═══`);
process.exit(failed > 0 ? 1 : 0);
