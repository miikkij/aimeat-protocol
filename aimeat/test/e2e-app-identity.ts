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
 *   the person's own write of the same key clears the mark.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-identity
 * @version-history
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
    assert(r.status === 201 || r.status === 200, `publish failed: ${r.status} ${JSON.stringify(r.body?.error)}`);
    first = await servedId(alice.name);
    assert(!!first && UUID7.test(first), `expected a stable id in #aimeat-app-ref, got ${first}`);
  });

  await test('a new version keeps the id', async () => {
    const r = await publish(alice.token, 2);
    assert(r.status === 201 || r.status === 200, `second publish failed: ${r.status}`);
    assert(await servedId(alice.name) === first, 'the id changed with a new version');
  });

  await test('another owner\'s app of the same file name has an id of its own', async () => {
    const r = await publish(bob.token, 1);
    assert(r.status === 201 || r.status === 200, `bob's publish failed: ${r.status}`);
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
    assert(w.status === 200 || w.status === 201, `the app's write failed: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const read = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(alice.token) });
    assert(read.body?.data?.written_by_app === id, `expected written_by_app ${id}, got ${JSON.stringify(read.body?.data?.written_by_app)}`);
    const own = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key, value: { level: 4 }, visibility: 'private' }) });
    assert(own.status === 200 || own.status === 201, `the person's write failed: ${own.status}`);
    const after = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(alice.token) });
    assert(after.body?.data?.written_by_app === null, `the person's own write must clear the mark: ${JSON.stringify(after.body?.data?.written_by_app)}`);
  });

  await test('a deleted app takes its id with it: the same name published again gets a new one', async () => {
    const del = await json(`/v1/apps/${encodeURIComponent(filename)}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(del.status === 200 || del.status === 204, `delete failed: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const r = await publish(alice.token, 3);
    assert(r.status === 201 || r.status === 200, `re-publish failed: ${r.status}`);
    const again = await servedId(alice.name);
    assert(!!again && UUID7.test(again) && again !== first, `expected a new id after the delete, got ${again}`);
  });

  finish();
})();
