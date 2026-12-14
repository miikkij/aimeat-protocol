/**
 * @file test/e2e-app-space-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the row spaces of an app's own space (services/app-space/rows.ts,
 *   rows-access.ts, live.ts), through the real routes, principal by principal. The app's data map
 *   declares four row spaces: a public board (users append, one row per person, the higher best kept,
 *   a schema), a guest book read by people signed in (users append, two a minute, indexed by topic), a
 *   builders' notes space and nothing else. Users append in their own name and read the board signed
 *   out, best first, seeing which row is their own and never whose the others are; the owner sees the
 *   authors. A lower score is kept out, a body the schema refuses writes nothing, the per-minute limit
 *   refuses the third row, a row id of another person is refused, the author removes their own row,
 *   another person cannot, the owner and the operator can (the operator's removal in the audit log).
 *   The anonymous caller, another app's token and a person outside a builders' space do not append;
 *   the app's own token appends for its person. An open stream of a reader hears the board change and
 *   a stream of someone who does not read the builders' space does not hear it. An agent with
 *   memory:write works through the three row tools; one without it is refused. Erasing a person's
 *   account removes every row they wrote; deleting the app removes the rest.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-space-rows
 * @version-history
 *   v1.1.0 — 2026-12-14 — aimeat_app_space_rows_delete read back as gone for the owner, another reader and
 *     the agent's own read; refused to another person's agent and to one without memory:write, the row stays.
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 2).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { appConsent } from './helpers/purpose-kit.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now();
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const page = (filename: string) => [
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<meta name="aimeat-locales" content="en fi">',
  '<title>Rows</title></head><body><p>rows</p></body></html>',
].join('\n');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
type Who = { name: string; token: string };

/** An open live stream, read as it arrives. */
async function openStream(token: string): Promise<{ text: () => string; close: () => void }> {
  const t = await json('/v1/events/ticket', { method: 'POST', headers: auth(token) });
  assert(t.status === 200 && !!t.body?.data?.ticket, `ticket: ${t.status}`);
  const ctrl = new AbortController();
  const res = await fetch(`${BASE}/v1/events?ticket=${t.body.data.ticket}`, { signal: ctrl.signal });
  assert(res.status === 200, `stream: ${res.status}`);
  let buf = '';
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  void (async () => {
    for (;;) {
      const r = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (r.done) break;
      if (r.value) buf += dec.decode(r.value, { stream: true });
    }
  })();
  return { text: () => buf, close: () => ctrl.abort() };
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('\n── App space rows ──');
  const owner = await registerOwner(BASE, `rwo${stamp}`);
  const ann = await registerOwner(BASE, `rwa${stamp}`);
  const ben = await registerOwner(BASE, `rwb${stamp}`);
  const operator = await setupOperator(BASE, ADMIN_PW, `rwop${stamp}`);
  const FILE = `rows${stamp}.html`;
  const OTHER = `rowsother${stamp}.html`;
  let appId = '';
  const at = (path: string) => `/v1/apps/${appId}/space/rows${path}`;
  const append = (who: Who | null, space: string, rows: unknown[]) =>
    json(at(`/${space}`), { method: 'POST', headers: who ? auth(who.token) : {}, body: JSON.stringify({ rows }) });
  const read = (who: Who | null, space: string, q = '') => json(at(`/${space}${q}`), { headers: who ? auth(who.token) : {} });
  const remove = (who: Who, space: string, rowId: string) => json(at(`/${space}/${encodeURIComponent(rowId)}`), { method: 'DELETE', headers: auth(who.token) });

  await test('setup: the owner publishes an app and declares its row spaces in the data map', async () => {
    for (const f of [FILE, OTHER]) {
      const r = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(f)), name: 'Rows', description: 'An app with rows.' }) });
      assert(r.status === 201 || r.status === 200, `publish ${f}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
    const html = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(owner.name)}/${encodeURIComponent(FILE)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    appId = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(appId), `no stable id: ${appId}`);
    const map = await json(`/v1/datamap/apps/${owner.name}/${FILE}`, {
      method: 'PUT', headers: auth(owner.token),
      body: JSON.stringify({
        spec: 'aimeat.datamap/2', what: 'A game.', usedFor: 'Playing.', form: 'static', arrangement: 'The app space.', machinery: [], leaves: [], held: [], elsewhere: [],
        space: { rows: [
          { name: 'scores', audience: 'public', append: 'users', onePerUser: true, rankBy: 'best', keep: 'higher',
            schema: { type: 'object', properties: { best: { type: 'number' }, name: { type: 'string' } }, required: ['best'] } },
          { name: 'guestbook', audience: 'signed-in', append: 'users', perMinute: 2, indexOn: ['topic'] },
          { name: 'notes', audience: 'builders', append: 'builders' },
        ] },
      }),
    });
    assert(map.status === 200, `data map: ${map.status} ${JSON.stringify(map.body?.error)}`);
    const bad = await json(`/v1/datamap/apps/${owner.name}/${FILE}`, {
      method: 'PUT', headers: auth(owner.token),
      body: JSON.stringify({
        spec: 'aimeat.datamap/2', what: 'x', usedFor: 'x', form: 'static', arrangement: 'x', machinery: [], leaves: [], held: [], elsewhere: [],
        space: { rows: [{ name: 'Bad Name', keep: 'higher' }] },
      }),
    });
    expectRefusal(bad, 400);
  });

  await test('people append to the public board in their own name; anyone reads it best first, sees only which row is their own, and the owner sees the authors', async () => {
    const a = await append(ann, 'scores', [{ body: { best: 10, name: 'Ann' } }]);
    assert(a.status === 201 && a.body?.data?.written === 1, `ann: ${a.status} ${JSON.stringify(a.body)}`);
    const b = await append(ben, 'scores', [{ body: { best: 42, name: 'Ben' } }]);
    assert(b.status === 201, `ben: ${b.status} ${JSON.stringify(b.body?.error)}`);
    const anon = await read(null, 'scores', '?order=rank-desc');
    assert(anon.status === 200, `anonymous read: ${anon.status}`);
    const rows = anon.body.data.rows as Array<{ body: { name: string }; rank: number; mine: boolean; author?: string }>;
    assert(rows.length === 2 && rows[0]!.body.name === 'Ben' && rows[0]!.rank === 42, `order: ${JSON.stringify(rows)}`);
    assert(rows.every(r => r.mine === false && r.author === undefined), 'a signed-out reader sees no author and no own row');
    const mine = await read(ann, 'scores', '?order=rank-desc');
    const annRows = mine.body.data.rows as Array<{ mine: boolean; author?: string; body: { name: string } }>;
    assert(annRows.find(r => r.body.name === 'Ann')?.mine === true && annRows.find(r => r.body.name === 'Ben')?.mine === false, 'mine marks the reader\'s own row');
    assert(annRows.every(r => r.author === undefined), 'a player sees no author');
    const own = await read(owner, 'scores', '?order=rank-desc');
    assert((own.body.data.rows as Array<{ author?: string }>).every(r => typeof r.author === 'string' && r.author.includes('@')), 'the owner sees the authors');
  });

  await test('one row per person: a lower score is kept out, a higher one replaces it, and a body the schema refuses writes nothing', async () => {
    const low = await append(ann, 'scores', [{ body: { best: 5, name: 'Ann' } }]);
    assert(low.status === 201 && low.body.data.written === 0 && low.body.data.kept === 1, `lower: ${JSON.stringify(low.body?.data)}`);
    const high = await append(ann, 'scores', [{ body: { best: 50, name: 'Ann' } }]);
    assert(high.status === 201 && high.body.data.written === 1, `higher: ${JSON.stringify(high.body?.data)}`);
    const board = await read(null, 'scores', '?order=rank-desc');
    const rows = board.body.data.rows as Array<{ rank: number; body: { name: string } }>;
    assert(rows.length === 2 && rows[0]!.body.name === 'Ann' && rows[0]!.rank === 50, `board: ${JSON.stringify(rows)}`);
    const bad = await append(ben, 'scores', [{ body: { name: 'no score' } }]);
    expectRefusal(bad, 422);
    assert(bad.body?.error?.code === 'SCHEMA_VALIDATION_FAILED', `code: ${bad.body?.error?.code}`);
    assert((await read(null, 'scores')).body.data.rows.length === 2, 'the refused row was not written');
  });

  await test('the anonymous caller and another app\'s token do not append; the app\'s own token appends for its person', async () => {
    expectRefusal(await append(null, 'scores', [{ body: { best: 1 } }]), 401);
    const other = await appConsent(`${owner.name}/${OTHER}`, ben.token, 'memory:read memory:write');
    assert(other.status === 200, `other app token: ${other.status}`);
    expectRefusal(await json(at('/scores'), { method: 'POST', headers: auth(other.token), body: JSON.stringify({ rows: [{ body: { best: 99 } }] }) }), 403);
    assert((await json(at('/scores'), { headers: auth(other.token) })).status === 200, 'another app reads a public row space');
    const own = await appConsent(`${owner.name}/${FILE}`, ben.token, 'memory:read memory:write');
    assert(own.status === 200, `own app token: ${own.status}`);
    const w = await json(at('/scores'), { method: 'POST', headers: auth(own.token), body: JSON.stringify({ rows: [{ body: { best: 60, name: 'Ben' } }] }) });
    assert(w.status === 201 && w.body.data.written === 1, `app token append: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const benRead = await read(ben, 'scores', '?mine=true');
    assert(benRead.body.data.rows.length === 1 && benRead.body.data.rows[0].rank === 60, `the app wrote in Ben's name: ${JSON.stringify(benRead.body.data)}`);
  });

  await test('the guest book: signed in to read, two rows a minute, filtered by its index, and a row is removed by its author, the owner or the operator', async () => {
    expectRefusal(await read(null, 'guestbook'), 401);
    assert((await append(ann, 'guestbook', [{ body: { topic: 'hello', text: 'Hi' } }])).status === 201, 'first');
    assert((await append(ann, 'guestbook', [{ body: { topic: 'bye', text: 'Bye' } }])).status === 201, 'second');
    const third = await append(ann, 'guestbook', [{ body: { topic: 'hello', text: 'Again' } }]);
    expectRefusal(third, 429);
    assert(third.body?.error?.code === 'RATE_LIMITED', `code: ${third.body?.error?.code}`);
    const hello = await read(ben, 'guestbook', `?where=${encodeURIComponent(JSON.stringify({ topic: 'hello' }))}`);
    assert(hello.status === 200 && hello.body.data.rows.length === 1, `where: ${JSON.stringify(hello.body)}`);
    expectRefusal(await read(ben, 'guestbook', `?where=${encodeURIComponent(JSON.stringify({ text: 'Hi' }))}`), 400);
    expectRefusal(await read(ben, 'guestbook', '?order=rank-desc'), 400);
    const [r1, r2] = (await read(ann, 'guestbook')).body.data.rows as Array<{ row_id: string }>;
    const taken = await json(at('/guestbook'), { method: 'POST', headers: auth(ben.token), body: JSON.stringify({ rows: [{ row_id: r1!.row_id, body: { text: 'mine now' } }] }) });
    expectRefusal(taken, 403);
    assert(taken.body?.error?.code === 'ROW_NOT_YOURS', `code: ${taken.body?.error?.code}`);
    const notBen = await json(`/v1/apps/${appId}/space/rows/guestbook/${encodeURIComponent(r1!.row_id)}`, { method: 'DELETE', headers: auth(ben.token) });
    assert(notBen.status === 403, `another person removed a row: ${notBen.status}`);
    assert((await remove(ann, 'guestbook', r1!.row_id)).status === 200, 'the author removes her row');
    const byOperator = await remove(operator, 'guestbook', r2!.row_id);
    assert(byOperator.status === 200, `operator removal: ${byOperator.status} ${JSON.stringify(byOperator.body?.error)}`);
    const log = await json(`/v1/apps/${owner.name}/${FILE}/audit`, { headers: auth(owner.token) });
    assert(JSON.stringify(log.body).includes('space.operator_remove'), 'the operator removal is in the audit log');
    const left = await read(owner, 'guestbook');
    assert(left.body.data.rows.length === 0, `guest book left: ${left.body.data.rows.length}`);
  });

  await test('a builders\' space takes rows from builders only and is read by them only; an unknown space is 404', async () => {
    const r = await json(`/v1/apps/${appId}/space/rows/notes`, { method: 'POST', headers: auth(ann.token), body: JSON.stringify({ rows: [{ body: { text: 'let me in' } }] }) });
    assert(r.status === 403, `a player appended to a builders' space: ${r.status}`);
    assert((await append(owner, 'notes', [{ body: { text: 'todo' } }])).status === 201, 'the owner appends');
    expectRefusal(await read(ann, 'notes'), 403);
    const unknown = await read(owner, 'nope');
    expectRefusal(unknown, 404);
    assert(unknown.body?.error?.code === 'ROW_SPACE_NOT_FOUND', `code: ${unknown.body?.error?.code}`);
  });

  await test('a reader\'s open stream hears the board change; a stream that does not read the builders\' space does not hear it', async () => {
    const annStream = await openStream(ann.token);
    const ownerStream = await openStream(owner.token);
    await sleep(300);
    assert((await append(owner, 'notes', [{ body: { text: 'secret' } }])).status === 201, 'notes append');
    assert((await append(ben, 'scores', [{ body: { best: 70, name: 'Ben' } }])).status === 201, 'board append');
    const board = `appspace:${appId}/scores`;
    const notes = `appspace:${appId}/notes`;
    for (let i = 0; i < 60 && !annStream.text().includes(board); i++) await sleep(100);
    for (let i = 0; i < 30 && !ownerStream.text().includes(notes); i++) await sleep(100);
    annStream.close();
    ownerStream.close();
    assert(annStream.text().includes(board), 'the player hears the board change');
    assert(!annStream.text().includes(notes), 'the player does not hear the builders\' space');
    assert(ownerStream.text().includes(notes), 'the owner hears the builders\' space');
  });

  await test('an agent with memory:write appends, reads and removes through the row tools; one without it is refused', async () => {
    const s = await openSession(BASE, (await makeAgent(BASE, ann, ['memory:read', 'memory:write'])).token);
    const w = await callTool(s, 'aimeat_app_space_rows_append', { app_id: appId, space: 'scores', rows: [{ body: { best: 80, name: 'Ann' } }] });
    assert(!w.isError && w.data?.written === 1, `append: ${w.text}`);
    const r = await callTool(s, 'aimeat_app_space_rows_read', { app_id: appId, space: 'scores', mine: true });
    assert(!r.isError && r.data?.rows?.[0]?.rank === 80 && r.data.rows[0].mine === true, `read: ${r.text}`);
    const d = await callTool(s, 'aimeat_app_space_rows_delete', { app_id: appId, space: 'scores', row_id: r.data.rows[0].row_id });
    assert(!d.isError && d.data?.removed === true, `delete: ${d.text}`);
    // Read-back (Rule 2b, 2026-12-14): the row is gone for the owner, for another reader and for the agent's own read.
    const goneId = r.data.rows[0].row_id as string;
    const ownerView = await read(owner, 'scores');
    assert(ownerView.status === 200 && !(ownerView.body.data.rows as Array<{ row_id: string }>).some(x => x.row_id === goneId), `the owner still reads the removed row: ${JSON.stringify(ownerView.body.data.rows)}`);
    const benView = await read(ben, 'scores');
    assert(!(benView.body.data.rows as Array<{ row_id: string }>).some(x => x.row_id === goneId), 'another reader still reads the removed row');
    const mineAfter = await callTool(s, 'aimeat_app_space_rows_read', { app_id: appId, space: 'scores', mine: true });
    assert(!mineAfter.isError && (mineAfter.data?.rows ?? []).length === 0, `the agent still reads its removed row: ${mineAfter.text}`);
    const noWord = await openSession(BASE, (await makeAgent(BASE, ann, ['memory:read'])).token);
    const refused = await callTool(noWord, 'aimeat_app_space_rows_append', { app_id: appId, space: 'scores', rows: [{ body: { best: 1 } }] });
    assert(refused.isError && /SCOPE_DENIED/.test(refused.text), `append without memory:write: ${refused.text}`);
  });

  await test('another person\'s agent cannot remove a row through the row tool, and the row stays on the board', async () => {
    const annS = await openSession(BASE, (await makeAgent(BASE, ann, ['memory:read', 'memory:write'])).token);
    const benS = await openSession(BASE, (await makeAgent(BASE, ben, ['memory:read', 'memory:write'])).token);
    const w = await callTool(annS, 'aimeat_app_space_rows_append', { app_id: appId, space: 'scores', rows: [{ body: { best: 81, name: 'Ann' } }] });
    assert(!w.isError && w.data?.written === 1, `append: ${w.text}`);
    const mine = await callTool(annS, 'aimeat_app_space_rows_read', { app_id: appId, space: 'scores', mine: true });
    const rowId = mine.data?.rows?.[0]?.row_id as string;
    assert(!!rowId, `ann's row: ${mine.text}`);
    const refused = await callTool(benS, 'aimeat_app_space_rows_delete', { app_id: appId, space: 'scores', row_id: rowId });
    assert(refused.isError, `another person's agent removed the row: ${refused.text}`);
    const board = await read(owner, 'scores');
    assert((board.body.data.rows as Array<{ row_id: string }>).some(x => x.row_id === rowId), 'the refused removal took the row away');
    const noWord = await openSession(BASE, (await makeAgent(BASE, ann, ['memory:read'])).token);
    const noScope = await callTool(noWord, 'aimeat_app_space_rows_delete', { app_id: appId, space: 'scores', row_id: rowId });
    assert(noScope.isError && /SCOPE_DENIED/.test(noScope.text), `remove without memory:write: ${noScope.text}`);
    assert((await read(owner, 'scores')).body.data.rows.some((x: { row_id: string }) => x.row_id === rowId), 'the row left after a refusal');
  });

  await test('erasing a person\'s account removes every row they wrote; deleting the app removes the rest', async () => {
    assert((await append(ann, 'scores', [{ body: { best: 90, name: 'Ann' } }])).status === 201, 'ann again');
    const before = (await read(owner, 'scores')).body.data.rows as Array<{ author: string }>;
    assert(before.some(r => r.author.startsWith(`${ann.name}@`)), 'ann has a row');
    const del = await json(`/v1/owners/${ann.name}`, { method: 'DELETE', headers: auth(ann.token) });
    assert(del.status === 200, `erase: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const after = (await read(owner, 'scores')).body.data.rows as Array<{ author: string }>;
    assert(!after.some(r => r.author.startsWith(`${ann.name}@`)) && after.some(r => r.author.startsWith(`${ben.name}@`)), `after erasure: ${JSON.stringify(after)}`);
    const gone = await json(`/v1/apps/${encodeURIComponent(FILE)}`, { method: 'DELETE', headers: auth(owner.token) });
    assert(gone.status === 200 || gone.status === 204, `app delete: ${gone.status}`);
    const r = await read(owner, 'scores');
    expectRefusal(r, 404);
    assert(r.body?.error?.code === 'APP_NOT_FOUND', `code: ${r.body?.error?.code}`);
  });

  finish();
})();
