/**
 * @file test/e2e-app-identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for an app's stable id (utils/app-id.ts, storage AppIdentity), through the real
 *   routes: a publish gives the app an `app_<uuidv7>` id that the served page's #aimeat-app-ref block
 *   carries as `stable_id`; a new version keeps it; a deleted app takes its id with it, so a later app
 *   of the same name gets a new one; and another owner's app of the same file name has an id of its
 *   own. A second owner cannot delete the first owner's app (the refusal of a second principal). A
 *   write through the app's grant marks the record with the app's stable id (`written_by_app`), and
 *   the person's own write of the same key clears the mark. The same holds for a file (inline and
 *   through a presigned address), a bulk entry and a board post, and the mark of a post is told to the
 *   author's own account only.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-identity
 * @version-history
 *   2027-01-02 — The PUT to an app's presigned address answers the mark too.
 *   2027-01-02 — A shared record does not tell one member which app another member used.
 *   2027-01-02 — The mark on files, bulk entries and board posts (Core 2027-01 ID-04).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { appGrantToken } from './helpers/purpose-kit.js';

const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const page = (filename: string, n: number) => [
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<meta name="aimeat-locales" content="en fi">',
  `<title>Id ${n}</title></head><body><p>version ${n}</p></body></html>`,
].join('\n');

const UUID7 = /^app_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

(async () => {
  console.log('\n── App stable id ──');
  const alice = await registerOwner(BASE, `appid${Date.now()}`);
  const bob = await registerOwner(BASE, `appidb${Date.now()}`);
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const filename = `ident${Date.now()}.html`;
  const publish = (token: string, n: number) => json('/v1/apps', {
    method: 'POST', headers: auth(token),
    body: JSON.stringify({ filename, mime_type: 'text/html', content: b64(page(filename, n)), name: 'Id', description: 'An app whose id is read.' }),
  });
  /** The stable id the served page carries, or null. */
  const servedId = async (owner: string): Promise<string | null> => {
    const r = await fetch(`${BASE}/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}?mode=inline`);
    const html = await r.text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    if (!m) return null;
    return (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? null;
  };

  let first: string | null = null;
  await test('a publish gives the app an app_<uuidv7> id, which the served page carries', async () => {
    const r = await publish(alice.token, 1);
    assert(r.status === 201, `publish failed: ${r.status} ${JSON.stringify(r.body?.error)}`);
    first = await servedId(alice.name);
    assert(!!first && UUID7.test(first), `expected a stable id in #aimeat-app-ref, got ${first}`);
  });

  await test('a new version keeps the id', async () => {
    const r = await publish(alice.token, 2);
    assert(r.status === 201, `second publish failed: ${r.status}`);
    assert(await servedId(alice.name) === first, 'the id changed with a new version');
  });

  await test('another owner\'s app of the same file name has an id of its own', async () => {
    const r = await publish(bob.token, 1);
    assert(r.status === 201, `bob's publish failed: ${r.status}`);
    const bobs = await servedId(bob.name);
    assert(!!bobs && UUID7.test(bobs) && bobs !== first, `expected a different id for bob's app, got ${bobs}`);
  });

  await test('a second owner cannot delete the first owner\'s app', async () => {
    const r = await json(`/v1/apps/${encodeURIComponent(alice.name)}/${encodeURIComponent(filename)}/publish-draft`, {
      method: 'POST', headers: auth(bob.token), body: JSON.stringify({}),
    });
    expectRefusal(r, 403);
    assert(await servedId(alice.name) === first, 'alice\'s app lost its id');
  });

  await test('a write through the app\'s grant marks the record with the app\'s stable id, and the person\'s own write clears it', async () => {
    const grantApp = `mark${Date.now()}.html`;
    const token = await appGrantToken(alice, grantApp, 'memory:read memory:write', page(grantApp, 1));
    const id = await (async () => {
      const r = await fetch(`${BASE}/v1/apps/${encodeURIComponent(alice.name)}/${encodeURIComponent(grantApp)}?mode=inline`);
      const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(await r.text());
      return m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? null : null;
    })();
    assert(!!id && UUID7.test(id), `the app has no stable id: ${id}`);
    const key = `markgame.save.${Date.now()}`;
    const w = await json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key, value: { level: 3 }, visibility: 'private' }) });
    assert(w.status === 201, `the app's write failed: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const read = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(alice.token) });
    assert(read.body?.data?.written_by_app === id, `expected written_by_app ${id}, got ${JSON.stringify(read.body?.data?.written_by_app)}`);
    const own = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key, value: { level: 4 }, visibility: 'private' }) });
    assert(own.status === 200, `the person's write failed: ${own.status}`);
    const after = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(alice.token) });
    assert(after.body?.data?.written_by_app === null, `the person's own write must clear the mark: ${JSON.stringify(after.body?.data?.written_by_app)}`);
  });

  await test('a file, a bulk entry and a board post written through the grant carry the app\'s id too', async () => {
    const stamp = Date.now();
    const grantApp = `every${stamp}.html`;
    const token = await appGrantToken(alice, grantApp, 'memory:read memory:write storage:read storage:write social:read social:write', page(grantApp, 1));
    const served = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(alice.name)}/${encodeURIComponent(grantApp)}?mode=inline`)).text();
    const id = (JSON.parse(/<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(served)![1]!) as { stable_id?: string }).stable_id;
    assert(!!id && UUID7.test(id), `the app has no stable id: ${id}`);
    const post = (path: string, t: string, body: unknown) => json(path, { method: 'POST', headers: auth(t), body: JSON.stringify(body) });
    const fileMark = async (key: string) => {
      const r = await json('/v1/memory/files', { headers: auth(alice.token) });
      const row = (r.body?.data?.files as { key: string; written_by_app?: string | null }[]).find(f => f.key === key);
      assert(!!row, `${key} is not listed`);
      return row!.written_by_app;
    };

    const inline = `every/inline-${stamp}.txt`;
    const up = await post('/v1/storage', token, { key: inline, data: b64('from the app'), mime_type: 'text/plain' });
    assert(up.status === 201, `the app's upload failed: ${up.status} ${JSON.stringify(up.body?.error)}`);
    assert(up.body.data.written_by_app === id && await fileMark(inline) === id, 'an uploaded file must carry the app');

    const later = `every/presigned-${stamp}.txt`;
    const minted = await post('/v1/storage', token, { key: later, mode: 'presigned', mime_type: 'text/plain' });
    assert(minted.status === 200, `mint failed: ${minted.status} ${JSON.stringify(minted.body?.error)}`);
    const put = await fetch((minted.body.data.upload_url as string).replace(/^(?!http)/, BASE), { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'later bytes' });
    const putAnswer = await put.json() as { data?: { written_by_app?: string } };
    assert(put.ok, `PUT failed: ${put.status} ${JSON.stringify(putAnswer)}`);
    assert(putAnswer.data?.written_by_app === id, `the PUT must answer which app wrote the file, got ${JSON.stringify(putAnswer.data?.written_by_app)}`);
    assert(await fileMark(later) === id, 'a file put through the app\'s presigned address must carry the app');

    const own = await post('/v1/storage', alice.token, { key: inline, data: b64('from the person'), mime_type: 'text/plain' });
    assert(own.status === 201, `the person's upload failed: ${own.status} ${JSON.stringify(own.body?.error)}`);
    assert(await fileMark(inline) === null, 'the person\'s own upload must clear the mark');

    const key = `every.bulk.${stamp}`;
    const bulk = await post('/v1/memory/bulk', token, { entries: [{ key, value: { n: 1 } }] });
    assert(bulk.status === 200, `bulk failed: ${bulk.status} ${JSON.stringify(bulk.body?.error)}`);
    const rec = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(alice.token) });
    assert(rec.body?.data?.written_by_app === id, `a bulk entry must carry the app, got ${JSON.stringify(rec.body?.data?.written_by_app)}`);

    const board = await post('/v1/boards', alice.token, { name: `every ${stamp}`, visibility: 'shared', allowed_gaiis: [bob.ghii] });
    assert(board.status === 201, `board failed: ${board.status} ${JSON.stringify(board.body?.error)}`);
    const posts = `/v1/boards/${board.body.data.id}/posts`;
    const posted = await post(posts, token, { title: 'From the app', body: 'Hello' });
    assert(posted.status === 201, `post failed: ${posted.status} ${JSON.stringify(posted.body?.error)}`);
    const seen = async (t: string) => {
      const r = await json(posts, { headers: auth(t) });
      assert(r.status === 200, `posts: ${r.status} ${JSON.stringify(r.body?.error)}`);
      return (r.body.data.posts as Record<string, unknown>[]).find(p => p.title === 'From the app')!;
    };
    assert((await seen(alice.token)).written_by_app === id, 'the author must see which app wrote the post');
    assert(!('written_by_app' in await seen(bob.token)), 'another reader must not be told which app the author uses');

    // Every change the grant makes is in the person's trail too, with the app as the one who did it.
    const trail = await json('/v1/build-with-you/trail?limit=100', { headers: auth(alice.token) });
    const by = (trail.body?.data?.entries as { actorKind: string; app?: string }[] ?? []).filter(e => e.actorKind === 'app' && e.app === `${alice.name}/${grantApp}`);
    assert(by.length >= 3, `the trail must name the app on its changes: ${JSON.stringify((trail.body?.data?.entries ?? []).slice(0, 6))}`);
  });

  await test('a shared record another member changed through an app does not tell its holder which app that was', async () => {
    const stamp = Date.now();
    const post = (path: string, token: string, body: unknown) => json(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
    const done = async (status: number, path: string, token: string, body: unknown) => {
      const r = await post(path, token, body);
      assert(r.status === status, `${path}: ${r.status} ${JSON.stringify(r.body?.error)}`);
      return r.body.data;
    };
    const grantApp = `shared${stamp}.html`;
    const token = await appGrantToken(bob, grantApp, 'memory:read memory:write organism:read organism:write', page(grantApp, 1));
    const made = await done(201, '/v1/organisms', alice.token, { name: `Shared ${stamp}`, description: 'd', purpose: 'p', visibility: 'private', join_policy: 'invite' });
    const org = made.organism?.id ?? made.id;
    await done(201, `/v1/organisms/${org}/members`, alice.token, { ghii: bob.name });
    const { ws } = await done(201, `/v1/organisms/${org}/workspaces`, alice.token, { name: 'Notes', manifest: { objectTypes: [{ name: 'note', namespace: 'notes', mode: 'records', writeRole: 'member' }] } });
    await done(200, `/v1/organisms/${org}/workspace-access/grant`, alice.token, { ws, ghii: bob.ghii, grantee: bob.ghii, role: 'contributor' });
    const publishNote = async (t: string, text: string) => {
      await done(200, `/v1/organisms/${org}/workspace/drafts`, t, { ws, space: 'note', id: 'n1', value: { title: 'A', text } });
      await done(200, `/v1/organisms/${org}/publish`, t, { ws, namespace: 'notes', id: 'n1' });
    };
    const key = `organism.${org}.w.${ws}.notes.n1.latest`;
    await publishNote(alice.token, 'by alice');
    await publishNote(token, 'by the app');
    const read = await json(`/v1/memory/${key}`, { headers: auth(alice.token) });
    assert(read.status === 200 && read.body.data.value.text === 'by the app', `the holder reads the new text: ${read.status} ${JSON.stringify(read.body?.data?.value)}`);
    assert(!('written_by_app' in read.body.data), `the holder must not be told which app the member uses: ${JSON.stringify(read.body.data.written_by_app)}`);
    const trail = await json('/v1/build-with-you/trail?limit=100', { headers: auth(bob.token) });
    assert((trail.body.data.entries as { app?: string }[]).some(e => e.app === `${bob.name}/${grantApp}`), 'the member sees the app in their own trail');
  });

  await test('a deleted app takes its id with it: the same name published again gets a new one', async () => {
    const del = await json(`/v1/apps/${encodeURIComponent(filename)}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(del.status === 200, `delete failed: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const r = await publish(alice.token, 3);
    assert(r.status === 201, `re-publish failed: ${r.status}`);
    const again = await servedId(alice.name);
    assert(!!again && UUID7.test(again) && again !== first, `expected a new id after the delete, got ${again}`);
  });

  finish();
})();
