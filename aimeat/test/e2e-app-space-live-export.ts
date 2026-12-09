/**
 * @file test/e2e-app-space-live-export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for two parts of an app's own space (app space phase 5), through the real routes:
 *   THE LIVE EVENT OF A KEY OR A FILE (services/app-space/part-live.ts). A person's open stream hears
 *   a key of a signed-in part and a file of a public folder written and deleted, by the domain
 *   `appspace:<appId>/keys:<key>` or `.../files:<path>`, never the value; it does not hear a builders'
 *   key or a draft key, which the owner's stream hears.
 *   THE DATA EXPORT (services/owner-export/app-spaces.ts). The owner's GET /v1/owners/:name/export
 *   carries `app_spaces`: the app with its keys of both sides and their values, its files with the
 *   address of their bytes (which serves them to the owner), and the row another person appended with
 *   `mine` false and no author; that person's own export carries no space of this app.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-space-live-export
 * @version-history
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5).
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';

const stamp = Date.now();
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const page = (filename: string) => [
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<meta name="aimeat-locales" content="en fi">',
  '<title>Live</title></head><body><p>live</p></body></html>',
].join('\n');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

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

/** Wait until the stream's text holds `needle`, at most `ms`. */
async function until(s: { text: () => string }, needle: string, ms = 6000): Promise<boolean> {
  for (let i = 0; i < ms / 100 && !s.text().includes(needle); i++) await sleep(100);
  return s.text().includes(needle);
}

(async () => {
  console.log('\n── App space: live keys and files, and the data export ──');
  const owner = await registerOwner(BASE, `lxo${stamp}`);
  const ann = await registerOwner(BASE, `lxa${stamp}`);
  const FILE = `liveexp${stamp}.html`;
  const MARK = `mark${stamp}`;
  let appId = '';
  const at = (path: string) => `/v1/apps/${appId}/space${path}`;
  const put = (token: string, k: string, value: unknown, side?: string) =>
    json(at(`/keys/${encodeURIComponent(k)}`), { method: 'PUT', headers: auth(token), body: JSON.stringify({ value, ...(side ? { side } : {}) }) });

  await test('setup: the owner publishes an app whose data map declares a public folder, a signed-in key part and a public board', async () => {
    const r = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename: FILE, mime_type: 'text/html', content: b64(page(FILE)), name: 'Live', description: 'An app with a space.' }) });
    assert(r.status === 201, `publish: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const html = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(owner.name)}/${encodeURIComponent(FILE)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    appId = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(appId), `no stable id: ${appId}`);
    const map = await json(`/v1/datamap/apps/${owner.name}/${FILE}`, {
      method: 'PUT', headers: auth(owner.token),
      body: JSON.stringify({
        spec: 'aimeat.datamap/2', what: 'A game.', usedFor: 'Playing.', form: 'static', arrangement: 'The app space.', machinery: [], leaves: [], held: [], elsewhere: [],
        space: {
          parts: [
            { kind: 'files', prefix: 'art/', audience: 'public' },
            { kind: 'keys', prefix: 'board.', audience: 'signed-in' },
          ],
          rows: [{ name: 'scores', audience: 'public', append: 'users', rankBy: 'best', keep: 'higher', onePerUser: true }],
        },
      }),
    });
    assert(map.status === 200, `data map: ${map.status} ${JSON.stringify(map.body?.error)}`);
  });

  await test('a person\'s stream hears a signed-in key and a public file change by name, never the value, and not a builders\' or a draft key', async () => {
    const annStream = await openStream(ann.token);
    const ownerStream = await openStream(owner.token);
    await sleep(300);
    assert((await put(owner.token, 'secret.plan', { mark: MARK })).status === 200, 'builders key');
    assert((await put(owner.token, 'board.draft', { mark: MARK }, 'draft')).status === 200, 'draft key');
    assert((await put(owner.token, 'board.top', { mark: MARK })).status === 200, 'signed-in key');
    const up = await fetch(`${BASE}${at('/files/art/ship.png')}`, { method: 'PUT', headers: { ...auth(owner.token), 'Content-Type': 'image/png' }, body: Buffer.from([137, 80, 78, 71]) });
    assert(up.status === 201, `upload: ${up.status}`);
    const keyDomain = `appspace:${appId}/keys:board.top`;
    const fileDomain = `appspace:${appId}/files:art/ship.png`;
    const secretDomain = `appspace:${appId}/keys:secret.plan`;
    const draftDomain = `appspace:${appId}~draft/keys:board.draft`;
    assert(await until(annStream, keyDomain), 'the person hears the signed-in key');
    assert(await until(annStream, fileDomain), 'the person hears the public file');
    assert(await until(ownerStream, secretDomain), 'the owner hears the builders\' key');
    assert(await until(ownerStream, draftDomain), 'the owner hears the draft key');
    await sleep(1200);
    assert(!annStream.text().includes(secretDomain), 'the person does not hear the builders\' key');
    assert(!annStream.text().includes(draftDomain), 'the person does not hear the draft');
    assert(!annStream.text().includes(MARK) && !ownerStream.text().includes(MARK), 'no stream carries a value');
    const gone = await json(at('/keys/board.top'), { method: 'DELETE', headers: auth(owner.token) });
    assert(gone.status === 200, `delete: ${gone.status}`);
    const before = annStream.text().split(keyDomain).length;
    for (let i = 0; i < 60 && annStream.text().split(keyDomain).length === before; i++) await sleep(100);
    assert(annStream.text().split(keyDomain).length > before, 'the person hears the key deleted');
    annStream.close();
    ownerStream.close();
  });

  await test('the owner\'s export carries the app space: keys with values, files with the address of their bytes, rows with mine and no author', async () => {
    assert((await put(owner.token, 'board.top', { mark: MARK })).status === 200, 'the key again');
    const row = await json(at('/rows/scores'), { method: 'POST', headers: auth(ann.token), body: JSON.stringify({ rows: [{ body: { best: 7 } }] }) });
    assert(row.status === 201, `ann appends: ${row.status} ${JSON.stringify(row.body?.error)}`);
    const exp = await json(`/v1/owners/${owner.name}/export`, { headers: auth(owner.token) });
    assert(exp.status === 200, `export: ${exp.status} ${JSON.stringify(exp.body?.error)}`);
    type Space = { app_id: string; keys: unknown[]; files: unknown[]; rows: unknown[] };
    const spaces = exp.body.data.app_spaces as Space[];
    const s = spaces.find(x => x.app_id === appId);
    assert(!!s, `the app's space is in the export: ${JSON.stringify(spaces.map(x => x.app_id))}`);
    const keys = (s!.keys as Array<{ side: string; key: string; value: { mark?: string } }>).map(k => `${k.side}:${k.key}`).sort();
    assert(JSON.stringify(keys) === JSON.stringify(['draft:board.draft', 'live:board.top', 'live:secret.plan']), `keys: ${JSON.stringify(keys)}`);
    assert((s!.keys as Array<{ value: { mark?: string } }>).every(k => k.value?.mark === MARK), 'each key carries its value');
    const file = (s!.files as Array<{ path: string; size: number; download: string }>).find(f => f.path === 'art/ship.png');
    assert(!!file && file.size === 4 && file.download.endsWith(`/v1/apps/${appId}/space/files/art/ship.png`), `file: ${JSON.stringify(s!.files)}`);
    const bytes = await fetch(`${BASE}${at('/files/art/ship.png')}`, { headers: auth(owner.token) });
    assert(bytes.status === 200 && (await bytes.arrayBuffer()).byteLength === 4, `the address serves the bytes: ${bytes.status}`);
    const rows = s!.rows as Array<Record<string, unknown>>;
    assert(rows.length === 1 && rows[0]!.mine === false && (rows[0]!.body as { best: number }).best === 7, `rows: ${JSON.stringify(rows)}`);
    assert(rows.every(r => !('author' in r)), 'a row carries no author');
    assert(!JSON.stringify(s).includes(ann.name), 'the other person is not named');
  });

  await test('another person\'s export carries no space of an app they do not own', async () => {
    const exp = await json(`/v1/owners/${ann.name}/export`, { headers: auth(ann.token) });
    assert(exp.status === 200, `export: ${exp.status}`);
    const spaces = exp.body.data.app_spaces as Array<{ app_id: string }>;
    assert(Array.isArray(spaces) && !spaces.some(x => x.app_id === appId), `ann's export: ${JSON.stringify(spaces)}`);
    // Another person asking for the owner's export, with the app space in it, is refused.
    const theirs = await json(`/v1/owners/${owner.name}/export`, { headers: auth(ann.token) });
    assert(theirs.status === 403 || theirs.status === 401, `ann reads the owner's export: ${theirs.status}`);
  });

  finish();
})();
