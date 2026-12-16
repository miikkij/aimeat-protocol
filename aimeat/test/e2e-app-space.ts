/**
 * @file test/e2e-app-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for an app's own space (services/app-space/, routes/app-space.ts), through the real
 *   routes, principal by principal: the owner writes and reads both sides and promotes; a drafter
 *   writes the draft side only and is refused DRAFT_ONLY on live and on promote; a publisher writes
 *   live and promotes; a signed-in person reads the public and signed-in parts the data map declares
 *   and nothing else, and never writes; the anonymous caller reads public parts only; the app's own
 *   token writes only when its person is a builder; another app's token reads public parts only; the
 *   operator reads a builders part with an audit entry the owner sees, and does not write. The draft
 *   side stays out of every live read until a promote, which overwrites and adds. A value holding a
 *   key is refused 422; the key limit refuses a new key past it; a file is served with nosniff and a
 *   sandbox policy; the space is no person's memory (the public read and the owner's own memory never
 *   reach it); the owner's agent works through all seven aimeat_app_space_* tools, and another
 *   person's agent and an agent without app:write are refused; a deleted app takes its space and its
 *   id with it.
 *   An upload address stores the bytes sent to it (owner in person, publisher, the owner's agent with
 *   app:write only), and refuses them once the writer was lowered to drafter or lost app:write.
 *   A file answers byte ranges, HEAD and revalidation, as /v1/pub does.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-space
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.3.0 — 2026-12-14 — aimeat_app_space_delete read back: the live key is gone on REST, the read and
 *     list tools while the draft keeps its copy, a deleted file is gone from read and list, and the key
 *     another person's agent was refused to delete still reads.
 *   v1.2.0 — 2026-12-14 — A file answers a byte range (206), HEAD, ETag revalidation (304) and a range
 *     past the end (416), keeps the sandbox policy on a range, and a builders part refuses a stranger's
 *     range; before, the route answered 200 with the whole file to every Range.
 *   v1.1.0 — 2026-12-13 — The bytes are sent to the upload addresses; before, the suite checked only
 *     that an address was made (wish-sovelluksen-omaan-tilaan-voi-ladata-suuren-tiedoston-latauso).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { appConsent } from './helpers/purpose-kit.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now();
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const page = (filename: string) => [
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<meta name="aimeat-locales" content="en fi">',
  '<title>Space</title></head><body><p>space</p></body></html>',
].join('\n');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
type Who = { name: string; token: string };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f00f0005fe02fea72d7e3a0000000049454e44ae426082', 'hex');
/** PUT the bytes to an upload address, on this test's node whatever host the address names. */
const putTo = async (uploadUrl: string, bytes: Buffer, type = 'image/png') => {
  const res = await fetch(`${BASE}${new URL(uploadUrl).pathname}`, { method: 'PUT', headers: { 'Content-Type': type }, body: bytes });
  return { status: res.status, body: await res.json().catch(() => ({})) as { error?: string; message?: string; key?: string; size?: number } };
};

(async () => {
  console.log('\n── App space ──');
  const owner = await registerOwner(BASE, `spo${stamp}`);
  const drafter = await registerOwner(BASE, `spd${stamp}`);
  const publisher = await registerOwner(BASE, `spp${stamp}`);
  const reader = await registerOwner(BASE, `spr${stamp}`);
  const operator = await setupOperator(BASE, ADMIN_PW, `spop${stamp}`);
  const FILE = `space${stamp}.html`;
  const OTHER = `spother${stamp}.html`;
  let appId = '';
  const at = (path: string) => `/v1/apps/${appId}/space${path}`;
  const key = (k: string, side = 'live') => at(`/keys/${encodeURIComponent(k)}${side === 'draft' ? '?side=draft' : ''}`);
  const put = (who: Who | null, k: string, value: unknown, side = 'live') =>
    json(at(`/keys/${encodeURIComponent(k)}`), { method: 'PUT', headers: who ? auth(who.token) : {}, body: JSON.stringify({ value, side }) });
  const get = (who: Who | null, path: string) => json(path, { headers: who ? auth(who.token) : {} });

  await test('setup: the owner publishes an app, gives two people build levels and declares who reads which part', async () => {
    for (const f of [FILE, OTHER]) {
      const r = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(f)), name: 'Space', description: 'An app with a space.' }) });
      assert(r.status === 201 || r.status === 200, `publish ${f}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
    const html = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(owner.name)}/${encodeURIComponent(FILE)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    appId = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(appId), `no stable id: ${appId}`);
    for (const [who, level] of [[drafter, 'drafter'], [publisher, 'publisher']] as const) {
      const g = await json(`/v1/apps/${owner.name}/${FILE}/dev-grants/${who.name}`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level }) });
      assert(g.status === 200, `dev grant ${level}: ${g.status} ${JSON.stringify(g.body?.error)}`);
    }
    const map = await json(`/v1/datamap/apps/${owner.name}/${FILE}`, {
      method: 'PUT', headers: auth(owner.token),
      body: JSON.stringify({
        spec: 'aimeat.datamap/2', what: 'A game.', usedFor: 'Playing.', form: 'static', arrangement: 'The app space.', machinery: [], leaves: [], held: [], elsewhere: [],
        space: { parts: [
          { kind: 'files', prefix: 'art/', audience: 'public' },
          { kind: 'keys', prefix: 'levels.', audience: 'public' },
          { kind: 'keys', prefix: 'board.', audience: 'signed-in' },
        ] },
      }),
    });
    assert(map.status === 200, `data map: ${map.status} ${JSON.stringify(map.body?.error)}`);
  });

  await test('the owner writes and reads a key; the answer names its version', async () => {
    const w = await put(owner, 'levels.one', { size: 3 });
    assert(w.status === 200 && w.body?.data?.version === 1, `write: ${w.status} ${JSON.stringify(w.body)}`);
    const r = await get(owner, key('levels.one'));
    assert(r.status === 200 && r.body?.data?.value?.size === 3, `read: ${r.status} ${JSON.stringify(r.body)}`);
    assert((await put(owner, 'secret.plan', { x: 1 })).status === 200, 'a builders key');
    assert((await put(owner, 'board.top', [1, 2])).status === 200, 'a signed-in key');
  });

  await test('the anonymous caller reads a public part, is refused 401 on any other part and on every write', async () => {
    const pub = await get(null, key('levels.one'));
    assert(pub.status === 200, `anonymous public read: ${pub.status}`);
    expectRefusal(await get(null, key('board.top')), 401);
    expectRefusal(await get(null, key('secret.plan')), 401);
    expectRefusal(await put(null, 'levels.two', 1), 401);
  });

  await test('a signed-in person reads public and signed-in parts, is refused a builders part and every write', async () => {
    assert((await get(reader, key('board.top'))).status === 200, 'signed-in part');
    expectRefusal(await get(reader, key('secret.plan')), 403);
    expectRefusal(await put(reader, 'levels.one', 9), 403);
    const usage = await json(`/v1/apps/${appId}/space/usage`, { headers: auth(reader.token) });
    assert(usage.status === 403, `a signed-in person read the usage: ${usage.status}`);
  });

  await test('a list shows a reader only the keys of the parts they read', async () => {
    const mine = await get(owner, at('/keys'));
    const theirs = await get(reader, at('/keys?prefix=levels.'));
    assert(mine.status === 200 && mine.body.data.items.length === 3, `owner list: ${JSON.stringify(mine.body)}`);
    assert(theirs.status === 200 && theirs.body.data.items.every((i: { key: string }) => i.key.startsWith('levels.')), `reader list: ${JSON.stringify(theirs.body)}`);
    expectRefusal(await get(reader, at('/keys')), 403);
  });

  await test('a drafter writes the draft side only; live and promote are refused DRAFT_ONLY', async () => {
    assert((await put(drafter, 'levels.two', { size: 5 }, 'draft')).status === 200, 'draft write');
    const live = await put(drafter, 'levels.two', { size: 5 });
    expectRefusal(live, 403);
    assert(live.body?.error?.code === 'DRAFT_ONLY', `code: ${live.body?.error?.code}`);
    const pr = await json(`/v1/apps/${appId}/space/promote`, { method: 'POST', headers: auth(drafter.token), body: '{}' });
    assert(pr.status === 403, `a drafter promoted: ${pr.status}`);
    assert(pr.body?.error?.code === 'DRAFT_ONLY', `promote code: ${pr.body?.error?.code}`);
  });

  await test('the draft side stays out of every live read until a publisher promotes it; the promote overwrites and adds, and never deletes', async () => {
    expectRefusal(await get(owner, key('levels.two')), 404);
    expectRefusal(await get(reader, key('levels.two', 'draft')), 403);
    const pr = await json(at('/promote'), { method: 'POST', headers: auth(publisher.token), body: JSON.stringify({ prefix: 'levels.' }) });
    assert(pr.status === 200 && pr.body.data.keys === 1, `promote: ${pr.status} ${JSON.stringify(pr.body)}`);
    const r = await get(null, key('levels.two'));
    assert(r.status === 200 && r.body.data.value.size === 5, `after promote: ${JSON.stringify(r.body)}`);
    assert((await get(owner, key('levels.one'))).status === 200, 'a live key the draft did not have stays');
    const log = await get(owner, `/v1/apps/${owner.name}/${FILE}/audit`);
    assert(JSON.stringify(log.body).includes('space.promote'), `the promote is in the audit log: ${JSON.stringify(log.body).slice(0, 400)}`);
  });

  await test('a value holding a key is refused 422 SECRET_IN_VALUE', async () => {
    // A key body of many different characters: a run of one letter reads as a placeholder and passes.
    const r = await put(owner, 'levels.bad', { stripe: 'sk_live_' + 'Zq8Lm2Np4Rt6Vx9Bc1Df3Gh5Jk7' });
    expectRefusal(r, 422);
    assert(r.body?.error?.code === 'SECRET_IN_VALUE', `code: ${r.body?.error?.code}`);
  });

  await test('the app\'s own token writes only for a builder; another app\'s token reads public parts only', async () => {
    const forReader = await appConsent(`${owner.name}/${FILE}`, reader.token, 'memory:read memory:write');
    assert(forReader.status === 200, `reader's app token: ${forReader.status}`);
    expectRefusal(await json(at('/keys/levels.three'), { method: 'PUT', headers: auth(forReader.token), body: JSON.stringify({ value: 1 }) }), 403);
    assert((await json(at('/keys/board.top'), { headers: auth(forReader.token) })).status === 200, 'the app token reads a signed-in part for its person');
    const forPublisher = await appConsent(`${owner.name}/${FILE}`, publisher.token, 'memory:read memory:write');
    assert(forPublisher.status === 200, `publisher's app token: ${forPublisher.status}`);
    const w = await json(at('/keys/levels.three'), { method: 'PUT', headers: auth(forPublisher.token), body: JSON.stringify({ value: 3 }) });
    assert(w.status === 200, `the app's own token for a publisher: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const other = await appConsent(`${owner.name}/${OTHER}`, owner.token, 'memory:read memory:write');
    assert(other.status === 200, `other app token: ${other.status}`);
    assert((await json(at('/keys/levels.one'), { headers: auth(other.token) })).status === 200, 'another app reads a public part');
    expectRefusal(await json(at('/keys/board.top'), { headers: auth(other.token) }), 403);
    expectRefusal(await json(at('/keys/levels.one'), { method: 'PUT', headers: auth(other.token), body: JSON.stringify({ value: 0 }) }), 403);
  });

  await test('the operator reads a builders part, the owner sees the read in the audit log, and the operator does not write', async () => {
    const r = await get(operator, key('secret.plan'));
    assert(r.status === 200, `operator read: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const log = await get(owner, `/v1/apps/${owner.name}/${FILE}/audit`);
    assert(JSON.stringify(log.body).includes('space.operator_read'), 'the operator read is in the audit log');
    expectRefusal(await put(operator, 'levels.one', 0), 403);
  });

  await test('a file is stored, served to anyone from a public folder with nosniff and a sandbox policy, and listed', async () => {
    const png = PNG;
    const up = await fetch(`${BASE}${at('/files/art/ship.png')}`, { method: 'PUT', headers: { ...auth(owner.token), 'Content-Type': 'image/png' }, body: png });
    assert(up.status === 201, `upload: ${up.status} ${await up.text()}`);
    const r = await fetch(`${BASE}${at('/files/art/ship.png')}`);
    assert(r.status === 200, `anonymous file read: ${r.status}`);
    assert(r.headers.get('x-content-type-options') === 'nosniff', 'nosniff');
    assert(/sandbox/.test(r.headers.get('content-security-policy') ?? ''), 'sandbox policy');
    assert(Buffer.from(await r.arrayBuffer()).equals(png), 'the same bytes');
    const list = await get(reader, at('/files?folder=art/'));
    assert(list.status === 200 && list.body.data.items[0]?.path === 'art/ship.png', `file list: ${JSON.stringify(list.body)}`);
    expectRefusal(await fetch(`${BASE}${at('/files/notes/plan.txt')}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'x' }).then(async res => ({ status: res.status, body: await res.json().catch(() => ({})) })), 401);
  });

  await test('a file answers byte ranges, HEAD and revalidation, so a browser plays and seeks a sound from the space', async () => {
    const url = `${BASE}${at('/files/art/ship.png')}`;
    const part = await fetch(url, { headers: { Range: 'bytes=8-15' } });
    assert(part.status === 206, `a range answered ${part.status}, not 206`);
    assert(part.headers.get('content-range') === `bytes 8-15/${PNG.length}`, `content-range: ${part.headers.get('content-range')}`);
    assert(part.headers.get('accept-ranges') === 'bytes', 'accept-ranges');
    assert(Buffer.from(await part.arrayBuffer()).equals(PNG.subarray(8, 16)), 'the bytes of the range');
    assert(/sandbox/.test(part.headers.get('content-security-policy') ?? ''), `the range keeps the sandbox policy: ${part.headers.get('content-security-policy')}`);
    assert(/Content-Range/.test(part.headers.get('access-control-expose-headers') ?? ''), 'a cross-origin reader reads Content-Range');
    const head = await fetch(url, { method: 'HEAD' });
    assert(head.status === 200 && head.headers.get('content-length') === String(PNG.length), `HEAD: ${head.status} ${head.headers.get('content-length')}`);
    const etag = head.headers.get('etag');
    assert(!!etag, 'an ETag');
    const again = await fetch(url, { headers: { 'If-None-Match': etag! } });
    assert(again.status === 304, `revalidation answered ${again.status}, not 304`);
    // A browser copies a 304's headers onto its cached copy, so the 304 carries the sandbox too.
    assert(/sandbox/.test(again.headers.get('content-security-policy') ?? ''), `the 304 keeps the sandbox policy: ${again.headers.get('content-security-policy')}`);
    const past = await fetch(url, { headers: { Range: `bytes=${PNG.length + 10}-` } });
    assert(past.status === 416, `a range past the end answered ${past.status}, not 416`);
    assert(/sandbox/.test(past.headers.get('content-security-policy') ?? ''), `the 416 keeps the sandbox policy: ${past.headers.get('content-security-policy')}`);
    // A builders part still refuses a stranger before any byte or range is read.
    const hidden = await fetch(`${BASE}${at('/files/notes/plan.png')}`, { method: 'PUT', headers: { ...auth(owner.token), 'Content-Type': 'image/png' }, body: PNG });
    assert(hidden.status === 201, `builders file: ${hidden.status}`);
    const stranger = await fetch(`${BASE}${at('/files/notes/plan.png')}`, { headers: { Range: 'bytes=0-3' } });
    assert(stranger.status === 401, `a stranger's range on a builders part: ${stranger.status}`);
    const mine = await fetch(`${BASE}${at('/files/notes/plan.png')}`, { headers: { ...auth(owner.token), Range: 'bytes=0-3' } });
    assert(mine.status === 206 && mine.headers.get('cache-control') === 'private, no-store', `the owner's range on a builders part: ${mine.status} ${mine.headers.get('cache-control')}`);
    const gone = await fetch(`${BASE}${at('/files/notes/plan.png')}`, { method: 'DELETE', headers: auth(owner.token) });
    assert(gone.status === 200, `the builders file is removed for the usage test: ${gone.status}`);
    expectRefusal(await fetch(`${BASE}${at('/files/art/none.png')}`, { headers: { Range: 'bytes=0-3' } }).then(async res => ({ status: res.status, body: await res.json().catch(() => ({})) })), 404);
  });

  await test('the space is no person\'s memory: the public read and the owner\'s own memory never reach it', async () => {
    const pub = await json(`/v1/pub/${encodeURIComponent(`app:${appId}`)}/${encodeURIComponent('appspace.levels.one')}`, {});
    assert(pub.status === 404 || pub.status === 403, `public read of a space row: ${pub.status}`);
    const own = await json(`/v1/memory/${encodeURIComponent('appspace.levels.one')}`, { headers: auth(owner.token) });
    assert(own.status === 404, `the owner's own memory: ${own.status}`);
  });

  await test('the usage answers the owner, and the key limit refuses a new key past it', async () => {
    const u = await get(owner, at('/usage'));
    assert(u.status === 200 && u.body.data.usage.keys >= 5 && u.body.data.usage.files === 1, `usage: ${JSON.stringify(u.body)}`);
    const set = (v: number) => json('/v1/admin/config', { method: 'PUT', headers: auth(operator.token), body: JSON.stringify({ changes: [{ path: 'quota.app_space_max_keys', value: v }] }) });
    const s = await set(u.body.data.usage.keys);
    assert(s.status === 200, `set key limit: ${s.status} ${JSON.stringify(s.body?.error)}`);
    try {
      const r = await put(owner, 'levels.over', 1);
      expectRefusal(r, 413);
      assert(r.body?.error?.code === 'QUOTA_EXCEEDED', `code: ${r.body?.error?.code}`);
      assert((await put(owner, 'levels.one', { size: 4 })).status === 200, 'an existing key still updates');
    } finally {
      await set(10000);
    }
  });

  // Until 2026-12-13 no test sent bytes to an upload address of a space, and the PUT refused every one:
  // it looked the space's name up as an account (services/upload/principal.ts). The first half is the
  // designed use, the second the rights the PUT asks again inside the address's hour.
  await test('an upload address of the space stores the bytes for the owner in person and a publisher, and is refused once the writer loses the right', async () => {
    const mint = (who: Who, path: string) => json(at('/upload-url'), { method: 'POST', headers: auth(who.token), body: JSON.stringify({ path, mime_type: 'image/png' }) });
    const own = await mint(owner, 'art/big-owner.png');
    assert(own.status === 200, `owner's address: ${own.status} ${JSON.stringify(own.body?.error)}`);
    const landed = await putTo(own.body.data.upload_url, PNG);
    assert(landed.status === 200, `owner's PUT: ${landed.status} ${JSON.stringify(landed.body)}`);
    const back = await fetch(`${BASE}${at('/files/art/big-owner.png')}`);
    assert(back.status === 200 && Buffer.from(await back.arrayBuffer()).equals(PNG), `the owner's file reads back: ${back.status}`);

    const pub = await mint(publisher, 'art/big-publisher.png');
    assert(pub.status === 200, `publisher's address: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
    const pubLanded = await putTo(pub.body.data.upload_url, PNG);
    assert(pubLanded.status === 200, `publisher's PUT: ${pubLanded.status} ${JSON.stringify(pubLanded.body)}`);

    const later = await mint(publisher, 'art/after-demotion.png');
    assert(later.status === 200, `publisher's second address: ${later.status}`);
    const level = (l: string) => json(`/v1/apps/${owner.name}/${FILE}/dev-grants/${publisher.name}`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: l }) });
    assert((await level('drafter')).status === 200, 'the owner lowers the publisher to drafter');
    try {
      const refused = await putTo(later.body.data.upload_url, PNG);
      assert(refused.status === 401 && /no longer writes in this app space/.test(refused.body.message ?? ''), `a live address after the demotion: ${refused.status} ${JSON.stringify(refused.body)}`);
    } finally {
      assert((await level('publisher')).status === 200, 'the publisher level back');
    }
    expectRefusal(await get(owner, at('/files/art/after-demotion.png')), 404);

    const agent = await makeAgent(BASE, owner, ['memory:read', 'app:write']);
    const forAgent = await mint({ name: agent.name, token: agent.token }, 'art/after-narrow.png');
    assert(forAgent.status === 200, `agent's address: ${forAgent.status} ${JSON.stringify(forAgent.body?.error)}`);
    const narrowed = await json(`/v1/agents/${agent.name}/scopes`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ scopes: ['memory:read'] }) });
    assert(narrowed.status === 200, `narrow: ${narrowed.status} ${JSON.stringify(narrowed.body?.error)}`);
    const noWord = await putTo(forAgent.body.data.upload_url, PNG);
    assert(noWord.status === 401 && /app:write/.test(noWord.body.message ?? ''), `the agent's address without app:write: ${noWord.status} ${JSON.stringify(noWord.body)}`);
    expectRefusal(await get(owner, at('/files/art/after-narrow.png')), 404);
  });

  await test('the owner\'s agent works on the space through every tool; another person\'s agent and one without app:write are refused', async () => {
    const s = await openSession(BASE, (await makeAgent(BASE, owner, ['memory:read', 'app:write'])).token);
    const w = await callTool(s, 'aimeat_app_space_write', { app_id: appId, key: 'levels.mcp', value: { n: 1 }, side: 'draft' });
    assert(!w.isError && w.data?.side === 'draft', `write: ${w.text}`);
    const r = await callTool(s, 'aimeat_app_space_read', { app_id: appId, key: 'levels.mcp', side: 'draft' });
    assert(!r.isError && r.data?.value?.n === 1, `read: ${r.text}`);
    const l = await callTool(s, 'aimeat_app_space_list', { app_id: appId, kind: 'keys', prefix: 'levels.mcp', side: 'draft' });
    assert(!l.isError && l.data?.items?.length === 1, `list: ${l.text}`);
    const text = await callTool(s, 'aimeat_app_space_upload', { app_id: appId, path: 'art/notes.txt', content: 'hello', mime_type: 'text/plain' });
    assert(!text.isError && text.data?.file?.path === 'art/notes.txt', `inline upload: ${text.text}`);
    const big = await callTool(s, 'aimeat_app_space_upload', { app_id: appId, path: 'art/big.png', mime_type: 'image/png' });
    assert(!big.isError && /^https?:\/\//.test(big.data?.upload_url ?? ''), `upload address: ${big.text}`);
    // The agent holds app:write and not storage:write: the space's word is the one asked at the PUT.
    const landed = await putTo(big.data.upload_url, PNG);
    assert(landed.status === 200, `the agent's PUT: ${landed.status} ${JSON.stringify(landed.body)}`);
    const back = await callTool(s, 'aimeat_app_space_read', { app_id: appId, path: 'art/big.png' });
    assert(!back.isError && back.data?.size === PNG.length, `the agent's file reads back: ${back.text}`);
    const p = await callTool(s, 'aimeat_app_space_promote', { app_id: appId, prefix: 'levels.mcp', only: 'keys' });
    assert(!p.isError && p.data?.keys === 1, `promote: ${p.text}`);
    const u = await callTool(s, 'aimeat_app_space_usage', { app_id: appId });
    assert(!u.isError && typeof u.data?.usage?.keys === 'number', `usage: ${u.text}`);
    const d = await callTool(s, 'aimeat_app_space_delete', { app_id: appId, key: 'levels.mcp' });
    assert(!d.isError && d.data?.deleted === true, `delete: ${d.text}`);
    // Read-back (Rule 2b, 2026-12-14): the live key is gone on REST, the read tool and the list tool; the draft side keeps its copy.
    const liveGone = await get(owner, key('levels.mcp'));
    assert(liveGone.status === 404, `the owner still reads the deleted live key: ${liveGone.status} ${JSON.stringify(liveGone.body)}`);
    const readGone = await callTool(s, 'aimeat_app_space_read', { app_id: appId, key: 'levels.mcp' });
    assert(readGone.isError, `the read tool still answers the deleted key: ${readGone.text}`);
    const listGone = await callTool(s, 'aimeat_app_space_list', { app_id: appId, kind: 'keys', prefix: 'levels.mcp' });
    assert(!listGone.isError && listGone.data?.items?.length === 0, `the list tool still lists it: ${listGone.text}`);
    assert((await get(owner, key('levels.mcp', 'draft'))).status === 200, 'deleting the live side took the draft side too');
    const fd = await callTool(s, 'aimeat_app_space_delete', { app_id: appId, path: 'art/notes.txt' });
    assert(!fd.isError, `file delete: ${fd.text}`);
    const fileGone = await callTool(s, 'aimeat_app_space_read', { app_id: appId, path: 'art/notes.txt' });
    assert(fileGone.isError, `the deleted file still reads: ${fileGone.text}`);
    const filesLeft = await callTool(s, 'aimeat_app_space_list', { app_id: appId, kind: 'files', prefix: 'art/' });
    assert(!filesLeft.isError && !JSON.stringify(filesLeft.data).includes('notes.txt'), `the file is still listed: ${filesLeft.text}`);

    const keptBefore = await get(owner, key('levels.one'));
    assert(keptBefore.status === 200, `levels.one before the refusals: ${keptBefore.status}`);
    const stranger = await openSession(BASE, (await makeAgent(BASE, reader, ['memory:read', 'app:write'])).token);
    for (const [tool, args] of [
      ['aimeat_app_space_write', { key: 'levels.one', value: 0 }],
      ['aimeat_app_space_upload', { path: 'art/x.txt', content: 'x' }],
      ['aimeat_app_space_delete', { key: 'levels.one' }],
      ['aimeat_app_space_promote', {}],
      ['aimeat_app_space_usage', {}],
      ['aimeat_app_space_read', { key: 'secret.plan' }],
      ['aimeat_app_space_list', { kind: 'keys', side: 'draft' }],
    ] as const) {
      const a = await callTool(stranger, tool, { app_id: appId, ...args });
      assert(a.isError && /FORBIDDEN/.test(a.text), `${tool} for another person's agent: ${a.text}`);
    }
    const kept = await get(owner, key('levels.one'));
    assert(kept.status === 200 && kept.body?.data?.version === keptBefore.body?.data?.version && sameJson(kept.body?.data?.value, keptBefore.body?.data?.value),
      `the refused delete or write changed levels.one: ${kept.status} ${JSON.stringify(kept.body?.data)}`);
    const noWord = await openSession(BASE, (await makeAgent(BASE, owner, ['memory:read'])).token);
    const refused = await callTool(noWord, 'aimeat_app_space_write', { app_id: appId, key: 'levels.one', value: 0 });
    assert(refused.isError && /SCOPE_DENIED/.test(refused.text), `write without app:write: ${refused.text}`);
  });

  await test('a deleted app takes its space and its id with it', async () => {
    const del = await json(`/v1/apps/${encodeURIComponent(FILE)}`, { method: 'DELETE', headers: auth(owner.token) });
    assert(del.status === 200 || del.status === 204, `delete: ${del.status}`);
    const r = await get(owner, key('levels.one'));
    expectRefusal(r, 404);
    assert(r.body?.error?.code === 'APP_NOT_FOUND', `code: ${r.body?.error?.code}`);
    const rows = await get(operator, `/v1/admin/memory?owner=${encodeURIComponent(`app:${appId}`)}`);
    assert(rows.status === 200 && rows.body.data.total === 0, `space rows left: ${JSON.stringify(rows.body?.data?.total)}`);
  });

  finish();
})();
