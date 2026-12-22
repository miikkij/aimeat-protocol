/**
 * @file test/e2e-app-space-closed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what an app's own space keeps closed and counts (security review portion 30):
 *   an app the operator hid answers its space to its owner and nobody else, an upload address given out
 *   before the hide included, and answers everyone again when it is shown; a list's cursor names no
 *   key its reader may not read; people's rows stop at the app's quota and cost the owner nothing; the
 *   per-minute limit counts a replaced row; two people who choose one row id never write in each
 *   other's name; an agent adopts and releases only what its own permissions reach; and a promote run
 *   again passes over what is live already. Each refusal is followed by a read that shows nothing changed.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-space-closed
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now();
const enc = encodeURIComponent;
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
type Who = { name: string; token: string };
const page = (file: string, body: string) => ['<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">', `<meta name="aimeat-app" content="${file}">`,
  `<title>Closed</title></head><body>${body}</body></html>`].join('\n');

(async () => {
  console.log('\n── App space: closed and counted ──');
  const alice = await registerOwner(BASE, `cla${stamp}`);
  const bob = await registerOwner(BASE, `clb${stamp}`);
  const carol = await registerOwner(BASE, `clc${stamp}`);
  const dave = await registerOwner(BASE, `cld${stamp}`);
  const operator = await setupOperator(BASE, ADMIN_PW, `clop${stamp}`);
  const FILE = `closed${stamp}.html`;
  let appId = '';
  const at = (p: string, id = appId) => `/v1/apps/${id}/space${p}`;
  const get = (who: Who | null, p: string) => json(p, { headers: who ? auth(who.token) : {} });
  const post = (who: Who, p: string, body: unknown, method = 'POST') => json(p, { method, headers: auth(who.token), body: JSON.stringify(body) });
  const append = (who: Who, space: string, rows: unknown[]) => post(who, at(`/rows/${space}`), { rows });
  const rowsOf = async (space: string) => (await get(alice, at(`/rows/${space}?limit=500`))).body.data.rows as Array<{ row_id: string; author: string; body: Record<string, unknown> }>;
  const publish = async (file: string, html: string): Promise<string> => {
    const r = await post(alice, '/v1/apps', { filename: file, mime_type: 'text/html', content: b64(html), name: 'Closed', description: 'An app with a space.' });
    assert(r.status === 201, `publish ${file}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const served = await (await fetch(`${BASE}/v1/apps/${enc(alice.name)}/${enc(file)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(served);
    return m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
  };
  const setting = (path: string, value: number) => post(operator, '/v1/admin/config', { changes: [{ path, value }] }, 'PUT');

  await test('setup: an app with public content, row spaces, a collaborator and a row a person wrote', async () => {
    appId = await publish(FILE, page(FILE, '<p>closed</p>'));
    assert(/^app_/.test(appId), `stable id: ${appId}`);
    const map = await post(alice, `/v1/datamap/apps/${alice.name}/${FILE}`, {
      spec: 'aimeat.datamap/2', what: 'A game.', usedFor: 'Playing.', form: 'static', arrangement: 'The app space.', machinery: [], leaves: [], held: [], elsewhere: [],
      space: {
        parts: [{ kind: 'files', prefix: 'art/', audience: 'public' }, { kind: 'keys', prefix: 'levels.', audience: 'public' }, { kind: 'keys', prefix: 'levels.secret', audience: 'builders' }],
        rows: [{ name: 'board', audience: 'public', append: 'users', own: 'edit' }, { name: 'mine', audience: 'public', append: 'users', onePerUser: true, perMinute: 2 }],
      },
    }, 'PUT');
    assert(map.status === 200, `data map: ${map.status} ${JSON.stringify(map.body?.error)}`);
    const collab = await post(alice, `/v1/apps/${alice.name}/${FILE}/dev-grants/${carol.name}`, { level: 'publisher' }, 'PUT');
    assert(collab.status === 200, `collaborator: ${collab.status} ${JSON.stringify(collab.body?.error)}`);
    for (const k of ['levels.a', 'levels.secret-boss', 'levels.z']) assert((await post(alice, at(`/keys/${k}`), { value: 1 }, 'PUT')).status === 200, `key ${k}`);
    assert((await post(alice, at('/files'), { path: 'art/note.txt', content: 'hello' })).status === 201, 'file');
    assert((await append(bob, 'board', [{ row_id: 'first', body: { by: bob.name } }])).status === 201, 'row');
  });

  await test('a signed-out reader\'s cursor never names a key kept for the builders, and the list still reaches its end', async () => {
    const seen: string[] = [];
    const cursors: string[] = [];
    let cursor = '';
    for (let i = 0; i < 6; i++) {
      const r = await json(at(`/keys?prefix=levels.&limit=1${cursor ? `&cursor=${enc(cursor)}` : ''}`));
      assert(r.status === 200, `list: ${r.status}`);
      seen.push(...(r.body.data.items as Array<{ key: string }>).map(x => x.key));
      if (!r.body.data.next_cursor) break;
      cursors.push(cursor = r.body.data.next_cursor as string);
    }
    assert(seen.join() === 'levels.a,levels.z', `keys listed: ${seen.join()}`);
    assert(!cursors.join().includes('secret'), `a cursor names a hidden key: ${cursors.join()}`);
  });

  await test('an app the operator hid answers its space to its owner alone, and everybody again when it is shown', async () => {
    // Given out while the app was open, and used after the hide.
    const mint = await post(carol, at('/upload-url'), { path: 'art/late.png', mime_type: 'image/png' });
    assert(mint.status === 200, `the collaborator's address: ${mint.status} ${JSON.stringify(mint.body?.error)}`);
    const moderate = (hidden: boolean) => post(operator, `/v1/admin/apps/${enc(alice.name)}/${enc(FILE)}/moderate`, { hidden, reason: 'test' });
    assert((await moderate(true)).status === 200, 'hide');
    try {
      const file = await fetch(`${BASE}${at('/files/art/note.txt')}`);
      assert(file.status === 404, `a signed-out reader is served a hidden app's file: ${file.status}`);
      for (const [who, name] of [[bob, 'a user'], [carol, 'a collaborator']] as const) {
        for (const p of ['/files/art/note.txt', '/keys/levels.a', '/keys?prefix=levels.', '/files?folder=art/', '/rows/board', '/usage']) {
          const r = await get(who, at(p));
          assert(r.status === 404 && r.body?.error?.code === 'APP_NOT_FOUND', `${name} on ${p}: ${r.status} ${r.body?.error?.code}`);
        }
      }
      const row = await append(bob, 'board', [{ row_id: 'late', body: { by: bob.name } }]);
      assert(row.status === 404, `a user appends to a hidden app: ${row.status}`);
      const write = await post(carol, at('/keys/levels.a'), { value: 'changed' }, 'PUT');
      assert(write.status === 404, `a collaborator writes to a hidden app: ${write.status}`);
      const put = await fetch(`${BASE}${new URL(mint.body.data.upload_url as string).pathname}`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: Buffer.from('x') });
      assert(put.status === 401, `the address given out before the hide: ${put.status}`);
      // The owner has what the owner had, and nothing above changed it.
      assert((await rowsOf('board')).map(r => r.row_id).join() === 'first', 'the refused row is not stored');
      const kept = await get(alice, at('/keys/levels.a'));
      assert(kept.status === 200 && kept.body.data.value === 1, `the owner's key: ${kept.status} ${JSON.stringify(kept.body?.data)}`);
      assert((await get(alice, at('/files/art/late.png'))).status === 404, 'the refused upload stored nothing');
      const own = await fetch(`${BASE}${at('/files/art/note.txt')}`, { headers: auth(alice.token) });
      assert(own.status === 200 && (own.headers.get('cache-control') ?? '').startsWith('private'), `the owner's read: ${own.status} ${own.headers.get('cache-control')}`);
      assert((await get(operator, at('/keys/levels.a'))).status === 200, 'the operator reads for moderation');
      const log = await get(alice, `/v1/apps/${alice.name}/${FILE}/audit`);
      assert(JSON.stringify(log.body).includes('space.operator_read'), 'the operator\'s read is in the app\'s audit log');
    } finally {
      assert((await moderate(false)).status === 200, 'show again');
    }
    const open = await fetch(`${BASE}${at('/files/art/note.txt')}`);
    assert(open.status === 200 && (open.headers.get('cache-control') ?? '').startsWith('public'), `shown again: ${open.status} ${open.headers.get('cache-control')}`);
    assert((await append(bob, 'board', [{ row_id: 'after', body: { by: bob.name } }])).status === 201, 'people append again');
  });

  await test('two people who send one row id at the same moment never write in each other\'s name', async () => {
    for (let i = 0; i < 12; i++) {
      const id = `match-${i}`;
      const both = await Promise.all([bob, dave].map(who => append(who, 'board', [{ row_id: id, body: { by: who.name } }])));
      const codes = both.map(r => r.status).sort().join();
      assert(codes === '201,403', `row ${id}: ${codes}`);
    }
    for (const r of await rowsOf('board')) assert(r.author.split('@')[0] === r.body.by, `row ${r.row_id} of ${r.author} holds the words of ${String(r.body.by)}`);
  });

  await test('the per-minute limit counts a replaced row', async () => {
    assert((await append(dave, 'mine', [{ body: { n: 1 } }])).status === 201, 'first');
    assert((await append(dave, 'mine', [{ body: { n: 2 } }])).status === 201, 'second, over the first');
    const third = await append(dave, 'mine', [{ body: { n: 3 } }]);
    assert(third.status === 429, `third: ${third.status}`);
    assert(third.body?.error?.code === 'RATE_LIMITED', `code: ${third.body?.error?.code}`);
    const stored = await rowsOf('mine');
    assert(stored.length === 1 && stored[0]!.body.n === 2, `stored: ${JSON.stringify(stored)}`);
  });

  await test('people\'s rows stop at the app\'s quota and take nothing from the owner; the owner\'s own row goes on', async () => {
    const balance = async () => {
      const b = (await get(alice, '/v1/wallet')).body?.data?.balance as unknown;
      assert(typeof b === 'number', `wallet: ${String(b)}`);
      return b as number;
    };
    const set = await setting('quota.app_space_mb', 1);
    assert(set.status === 200, `set the quota: ${set.status} ${JSON.stringify(set.body?.error)}`);
    try {
      const big = await fetch(`${BASE}${at('/files/art/fill.png')}`, { method: 'PUT', headers: { ...auth(alice.token), 'Content-Type': 'image/png' }, body: Buffer.alloc(1024 * 1024 - 2000, 1) });
      assert(big.status === 201, `fill: ${big.status}`);
      const before = await balance();
      const rows = (await rowsOf('board')).length;
      const refused = await append(carol, 'board', [{ row_id: 'small', body: { by: carol.name } }]);
      assert(refused.status === 201, `a builder's row inside the quota: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
      const over = await append(dave, 'board', [{ row_id: 'over', body: { by: dave.name, text: 'x'.repeat(4000) } }]);
      assert(over.status === 413, `a user's row past the quota: ${over.status}`);
      assert(over.body?.error?.code === 'QUOTA_EXCEEDED' && !/morsel|balance/i.test(over.body.error.message), `refusal: ${JSON.stringify(over.body?.error)}`);
      assert(await balance() === before, `the owner paid for a user's row: ${before} → ${await balance()}`);
      const after = await rowsOf('board');
      assert(after.length === rows + 1 && !after.some(r => r.row_id === 'over'), 'the refused row is not stored');
      // The same file again takes no more room, so it is not refused.
      const again = await fetch(`${BASE}${at('/files/art/fill.png')}`, { method: 'PUT', headers: { ...auth(alice.token), 'Content-Type': 'image/png' }, body: Buffer.alloc(1024 * 1024 - 2000, 2) });
      // The answer has no charge to name since 2026-12-22: morsels have no part in storage (Jouni, 2026-12-22).
      assert(again.status === 201 && !JSON.stringify(await again.json()).includes('overage'), `a new version of the file: ${again.status}`);
      assert(await balance() === before, 'the owner paid for a file that takes no more room');
    } finally {
      assert((await setting('quota.app_space_mb', 2048)).status === 200, 'set the quota back');
    }
  });

  await test('an agent adopts the files its permissions reach, over MCP: a private file is neither shown nor copied, and the release needs storage:write', async () => {
    const file = `media${stamp}.html`;
    const base = `/v1/pub/${enc(alice.ghii)}/media/`;
    const store = (key: string, text: string, visibility: string) => post(alice, '/v1/storage', { key, data: b64(text), mime_type: 'image/png', visibility });
    assert((await store('media/open.png', 'open', 'public')).status === 201, 'public file');
    assert((await store('media/diary.png', 'my diary', 'private')).status === 201, 'private file');
    const id = await publish(file, page(file, `<script>const M='${base}';</script>`));
    const words = ['app:write', 'memory:read', 'memory:write'];
    const s = await openSession(BASE, (await makeAgent(BASE, alice, words)).token, 'e2e-closed-adopt');
    const plan = await callTool(s, 'aimeat_app_space_adopt', { app_id: id, action: 'plan' });
    assert(!plan.isError && !plan.text.includes('diary') && /storage:read/.test(plan.text), `plan: ${plan.text.slice(0, 600)}`);
    const copy = await callTool(s, 'aimeat_app_space_adopt', { app_id: id, action: 'copy' });
    assert(!copy.isError && JSON.parse(copy.text).copied === 1, `copy: ${copy.text.slice(0, 400)}`);
    const inSpace = await get(alice, at('/files', id));
    assert((inSpace.body.data.items as Array<{ path: string }>).map(x => x.path).join() === 'media/open.png', `in the space: ${JSON.stringify(inSpace.body.data.items)}`);
    const draft = await post(alice, `/v1/apps/${enc(alice.name)}/${enc(file)}/publish-draft`, {});
    assert(draft.status === 201, `publish the draft: ${draft.status} ${JSON.stringify(draft.body?.error)}`);
    const refused = await callTool(s, 'aimeat_app_space_adopt', { app_id: id, action: 'release' });
    assert(refused.isError && /SCOPE_DENIED/.test(refused.text) && /storage:write/.test(refused.text), `release without storage:write: ${refused.text.slice(0, 300)}`);
    assert((await fetch(`${BASE}${base}open.png`)).status === 200, 'the refused release deleted the original');
    const may = await openSession(BASE, (await makeAgent(BASE, alice, [...words, 'storage:write'])).token, 'e2e-closed-release');
    const released = await callTool(may, 'aimeat_app_space_adopt', { app_id: id, action: 'release' });
    assert(!released.isError && JSON.parse(released.text).deleted === 1 && !released.text.includes('diary'), `release: ${released.text.slice(0, 400)}`);
    assert((await fetch(`${BASE}${base}open.png`)).status === 404, 'the released original is gone');
    const diary = await fetch(`${BASE}${base}diary.png`, { headers: auth(alice.token) });
    assert(diary.status === 200 && (await diary.text()) === 'my diary', `the owner's private file stays: ${diary.status}`);
    const copied = await fetch(`${BASE}${at('/files/media/open.png', id)}`, { headers: auth(alice.token) });
    assert(copied.status === 200 && (await copied.text()) === 'open', `the copy: ${copied.status}`);
  });

  await test('a promote run again passes over what is live already, and a changed draft is copied', async () => {
    const draft = (k: string, value: unknown) => post(alice, at(`/keys/${k}`), { value, side: 'draft' }, 'PUT');
    assert((await draft('levels.p1', 1)).status === 200 && (await draft('levels.p2', 2)).status === 200, 'draft');
    const run = async () => (await post(alice, at('/promote'), { prefix: 'levels.p' })).body.data as { keys: number; unchanged: number; more: boolean };
    const first = await run();
    assert(first.keys === 2 && first.unchanged === 0 && first.more === false, `first: ${JSON.stringify(first)}`);
    assert((await draft('levels.p2', 'two')).status === 200, 'change the draft');
    const second = await run();
    assert(second.keys === 1 && second.unchanged === 1, `second: ${JSON.stringify(second)}`);
    const live = await json(at('/keys/levels.p2'));
    assert(live.status === 200 && live.body.data.value === 'two', `live: ${JSON.stringify(live.body?.data)}`);
  });

  await test('a stranger\'s agent plans and copies nothing on an app that is not its owner\'s', async () => {
    const s = await openSession(BASE, (await makeAgent(BASE, bob, ['app:write', 'memory:read', 'memory:write', 'storage:write'])).token, 'e2e-closed-stranger');
    const plan = await callTool(s, 'aimeat_app_space_adopt', { app_id: appId, action: 'plan' });
    assert(plan.isError && /FORBIDDEN/.test(plan.text), `plan: ${plan.text.slice(0, 200)}`);
    const before = (await get(alice, at('/files'))).body.data.items as unknown[];
    const copy = await callTool(s, 'aimeat_app_space_adopt', { app_id: appId, action: 'copy' });
    assert(copy.isError && /FORBIDDEN/.test(copy.text), `copy: ${copy.text.slice(0, 200)}`);
    const after = await get(alice, at('/files'));
    assert(after.status === 200 && after.body.data.items.length === before.length, `the refused copy wrote a file: ${JSON.stringify(after.body?.data?.items)}`);
    expectRefusal(await get(bob, at('/keys/levels.secret-boss')), 403);
  });

  finish();
})();
