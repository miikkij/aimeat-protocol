/**
 * @file test/e2e-home-folders.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A folder on a person's own computer is shared with the people of the AIMEAT the computer
 *   joined. TWO REAL NODES in processes of their own: O is the AIMEAT on the internet, where alice, bob
 *   and carol have accounts, and H is alice's home computer with a real folder on the disk. The list, the
 *   pieces of the files and the notice of a change go over the one connection H opened.
 *
 *   WHAT IT ASSERTS:
 *     - Picking a folder shares nothing. Alice's agent cannot share it the first time; she can.
 *     - bob finds it on O by a file's name, looks at a table, takes one file and downloads it byte for
 *       byte, a large one and a part of it too. O keeps no copy.
 *     - Nobody signed in, a changed address and a request to H's own endpoints without the signature get nothing.
 *     - A new file on the disk reaches O by itself. Sharing with one organism hides it from carol.
 *     - From home, with the account connected, alice's AI searches O and gets the address of a file.
 *     - bob brings a table and a picture into his project.
 *     - With the computer off the search says so and the file kept on O is still there; when the
 *       computer is back, the download works again.
 *     - Ending the share, and removing the computer, leave nothing on O.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-home-folders
 * @version-history
 *   v1.2.0 — 2026-12-26 — 1b: the files the shared folders hold together, and the limit of one account.
 *   v1.1.0 — 2026-12-24 — 7b: a changed table of the folder is fetched again.
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { assert, BASE as RUNNER_BASE, expectHiddenFromOther, expectRefusal, finish, test } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const O_ID = `aimeat-online-${stamp}`;
const H_ID = `aimeat-home-${stamp}`;
const FID = 'e2efolder001';
const root = mkdtempSync(path.join(tmpdir(), 'aimeat-e2e-folder-'));
const folder = path.join(root, 'Harbour');
const chosen = path.join(root, 'app', 'shared-folders');
const film = randomBytes(9 * 1024 * 1024 + 321);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: unknown }) => `${r.status} ${JSON.stringify(r.body).slice(0, 500)}`;

let O!: NodeProcess;
let H!: NodeProcess;
let alice!: RegisteredOwner;
let bob!: RegisteredOwner;
let carol!: RegisteredOwner;
let itemId = '';
let orgId = '';
let ws = '';

async function until<T>(what: string, read: () => Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await read();
    if (v) return v;
    await new Promise(r => { setTimeout(r, 200); });
  }
  throw new Error(`waited ${ms} ms for: ${what}`);
}

const link = async () => (await H.json('/v1/home-link', { headers: auth(H.operator.token) })).body?.data?.link;
const requestOf = (url: string) => new URL(url).searchParams.get('r')!;
const find = async (who: RegisteredOwner, q: string) => {
  const r = await O.json(`/v1/reuse/find?${new URLSearchParams({ q, where: 'here' }).toString()}`, { headers: auth(who.token) });
  return (r.body?.data?.items ?? []).find((i: any) => String(i.id).startsWith('folder:'));
};
const take = (who: RegisteredOwner, file?: string) =>
  O.json('/v1/reuse/uses', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ id: itemId, purpose: 'City newsletter', ...(file ? { file } : {}) }) });
const change = (token: string, body: unknown) => H.json(`/v1/home-folders/${FID}`, { method: 'PATCH', headers: auth(token), body: JSON.stringify(body) });
const filesOnO = async () => JSON.stringify((await O.json('/v1/storage?limit=200', { headers: auth(alice.token) })).body);

console.log('\n=== A folder on a home computer, shared with the people of the AIMEAT it joined: two real nodes ===\n');

try {
  mkdirSync(path.join(folder, 'pictures'), { recursive: true });
  mkdirSync(chosen, { recursive: true });
  writeFileSync(path.join(folder, 'rents.csv'), 'city,year,rent\nTurku,2025,14.2\nOulu,2025,12.1\n');
  writeFileSync(path.join(folder, 'pictures', 'ferry at dawn.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7]));
  writeFileSync(path.join(folder, 'film.mp4'), film);
  writeFileSync(path.join(folder, '.env'), 'SECRET=1');

  await test('1. The computer joins; a picked folder shares nothing, and only alice shares it the first time', async () => {
    [O, H] = await Promise.all([
      startNodeProcess({ port: suitePort(30900, RUNNER_BASE), nodeId: O_ID, operatorName: `hfoop${stamp}`, env: { AIMEAT_REUSE_CATALOGUES: '' } }),
      startNodeProcess({ port: suitePort(30300, RUNNER_BASE), nodeId: H_ID, operatorName: `hfhome${stamp}`, env: { AIMEAT_SHARED_FOLDERS_DIR: chosen } }),
    ]);
    [alice, bob, carol] = [await registerOwner(O.baseUrl, `alice${stamp}`), await registerOwner(O.baseUrl, `bob${stamp}`), await registerOwner(O.baseUrl, `carol${stamp}`)];
    const org = await O.json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Harbour club ${stamp}`, description: 'The harbour club', join_policy: 'open', visibility: 'public' }) });
    assert(org.status === 201, `organism: ${show(org)}`);
    orgId = org.body.data.organism?.id ?? org.body.data.id;
    const joined = await O.json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(bob.token), body: '{}' });
    assert(joined.status < 300, `bob joins: ${show(joined)}`);
    const asked = await H.json('/v1/home-link', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ url: O.baseUrl, name: 'Laptop' }) });
    assert(asked.status === 201, `join: ${show(asked)}`);
    const ok = await O.json('/v1/home-computers', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ request: requestOf(asked.body.data.link.approve_url) }) });
    assert(ok.status === 201, `allow: ${show(ok)}`);
    await until('H is connected', async () => (await link())?.connected === true);

    writeFileSync(path.join(chosen, `${FID}.json`), JSON.stringify({ id: FID, path: folder, chosen_at: new Date().toISOString() }));
    const mine = await H.json('/v1/home-folders', { headers: auth(H.operator.token) });
    const f = mine.body?.data?.folders?.[0];
    assert(f?.id === FID && f.state === 'chosen' && f.files === 3 && f.left_out.secret === 1, `the folder: ${show(mine)}`);
    assert(!(await find(bob, 'ferry')), 'nothing is shared yet');
    const terms = { title: 'Harbour pictures', description: 'Ferries and rents', license: 'CC-BY-4.0', visibility: 'members', share: true };
    const agent = await makeAgent(H.baseUrl, H.operator, ['*'], 'eager');
    const byAgent = await change(agent.token, terms);
    expectRefusal(byAgent, 403, 'PERSON_SHARES_FIRST');
    const words = await change(agent.token, { title: 'Harbour pictures', description: 'Ferries and rents' });
    assert(words.status === 200, `an agent prepares the words: ${show(words)}`);
    assert(!(await find(bob, 'ferry')), 'still nothing is shared');
    const shared = await change(H.operator.token, terms);
    assert(shared.status === 200, `share: ${show(shared)}`);
  });

  await test('1b. The person and their agent see how many files the shared folders hold, and the limit of one account', async () => {
    const mine = await H.json('/v1/home-folders', { headers: auth(H.operator.token) });
    assert(mine.body?.data?.file_limit === 1_000_000 && mine.body.data.shared_files === 3, `the limit and the use: ${show(mine)}`);
    const agent = await openSession(H.baseUrl, (await makeAgent(H.baseUrl, H.operator, ['*'], 'counter')).token, 'counter');
    const said = await callTool(agent, 'aimeat_reuse', { action: 'folders' });
    assert(!said.isError && said.text.includes('"file_limit"') && said.text.includes('1000000'), `the tool says the same: ${said.text.slice(0, 400)}`);
  });

  let url = '';
  await test('2. bob finds it by a file\'s name, looks at a table, and downloads a large file byte for byte', async () => {
    const item = await until('O has the list', async () => find(bob, 'ferry dawn'));
    itemId = item.id;
    assert(item.connected === true && item.folder.files === 3 && item.terms.licence.includes('CC-BY'), `the item: ${JSON.stringify(item)}`);
    const look = await O.json(`/v1/reuse/material?${new URLSearchParams({ id: itemId, file: 'rents.csv' }).toString()}`, { headers: auth(bob.token) });
    assert(look.status === 200 && look.body.data.table.rows === 2, `look: ${show(look)}`);
    const got = await take(bob, 'film.mp4');
    assert(got.status === 201, `take: ${show(got)}`);
    url = got.body.data.read.files[0].url;
    assert(url.startsWith(`${O.baseUrl}/v1/reuse/files/`), `the address: ${url}`);
    const res = await fetch(url);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert(res.status === 200 && bytes.equals(film), `the file: ${res.status}, ${bytes.length} bytes`);
    assert(/attachment/.test(res.headers.get('content-disposition') ?? '') && res.headers.get('content-type') === 'application/octet-stream', 'it is saved, never shown');
    const rest = await fetch(url, { headers: { Range: `bytes=${film.length - 1000}-`, 'If-Range': res.headers.get('etag')! } });
    assert(rest.status === 206 && Buffer.from(await rest.arrayBuffer()).equals(film.subarray(-1000)), `a part: ${rest.status}`);
    assert(!(await filesOnO()).includes('film.mp4'), 'O keeps no copy');
  });

  await test('3. A changed address and the computer\'s own endpoints without the signature give nothing', async () => {
    const bad = await fetch(`${url.slice(0, -5)}AAAAA`);
    expectRefusal({ status: bad.status, body: await bad.json() }, 404, 'NOT_SHARED');
    for (const p of ['/v1/federation/shared-folders', `/v1/federation/shared-folders/${FID}/files`]) {
      const r = await H.json(p);
      assert(r.status === 401, `${p}: ${show(r)}`);
      const signedIn = await H.json(p, { headers: auth(H.operator.token) });
      assert(signedIn.status === 401, `${p} with a sign-in: ${show(signedIn)}`);
    }
    const heard = await O.json('/v1/federation/shared-folders/changed', { method: 'POST', body: '{}' });
    assert(heard.status === 401, `changed: ${show(heard)}`);
    expectRefusal(await H.json('/v1/home-folders'), 401);
  });

  await test('3b. An agent of the person without the word reads no list of the folder, and changes and ends nothing', async () => {
    const reader = await makeAgent(H.baseUrl, H.operator, ['memory:read'], 'reader');
    const listed = await H.json(`/v1/home-folders/${FID}/files`, { headers: auth(reader.token) });
    expectRefusal(listed, 403);
    const files = await makeAgent(H.baseUrl, H.operator, ['storage:read'], 'looker');
    const ended = await H.json(`/v1/home-folders/${FID}`, { method: 'DELETE', headers: auth(files.token) });
    expectRefusal(ended, 403);
    expectRefusal(await change(files.token, { title: 'Another name' }), 403);
    const now = (await H.json('/v1/home-folders', { headers: auth(H.operator.token) })).body?.data?.folders?.[0];
    assert(now?.state === 'shared' && now.title === 'Harbour pictures', `the folder is as it was: ${JSON.stringify(now)}`);
  });

  await test('4. A new file reaches O by itself', async () => {
    writeFileSync(path.join(folder, 'lighthouse plan.txt'), 'Paint it white');
    await until('O hears of the new file', async () => (await find(bob, 'lighthouse plan'))?.folder?.files === 4, 60_000);
    assert(!!(await find(carol, 'lighthouse')), 'carol finds it while it is for everybody signed in');
    // At home nobody knows alice's organisms on O before her account is connected.
    expectRefusal(await change(H.operator.token, { visibility: `organism:${orgId}` }), 400, 'NOT_YOUR_ORGANISM');
  });

  await test('5. With the account connected, alice\'s AI at home searches O and gets the address of a file', async () => {
    const asked = await H.json('/v1/home-link/account', { method: 'POST', headers: auth(H.operator.token), body: '{}' });
    const ok = await O.json('/v1/home-computers/account', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ request: requestOf(asked.body.data.account.approve_url), rights: { write: true, notes: false, messages: false } }) });
    assert(ok.status === 201, `allow the account: ${show(ok)}`);
    await until('H knows', async () => (await link())?.account_link?.state === 'linked');
    const s = await openSession(H.baseUrl, (await makeAgent(H.baseUrl, H.operator, ['*'], 'helper')).token, 'e2e-hf');
    const found = await callTool(s, 'aimeat_reuse', { action: 'find', q: 'lighthouse plan', where: ['nodes'] });
    const item = found.data?.items?.find((i: any) => String(i.id).includes('folder:'));
    assert(item && item.where === O_ID, `found from home: ${found.text.slice(0, 500)}`);
    const got = await callTool(s, 'aimeat_reuse', { action: 'take', id: item.id, file: 'lighthouse plan.txt', purpose: 'A note' });
    const address = got.data?.read?.files?.[0]?.url ?? '';
    assert(address.startsWith(O.baseUrl), `taken from home: ${got.text.slice(0, 500)}`);
    assert(await (await fetch(address)).text() === 'Paint it white', 'the file by that address');
  });

  await test('6. Shared with one organism, carol finds it no more and gets no file, and bob does', async () => {
    const names = await until('H knows her organisms on O', async () => { const o = (await H.json('/v1/home-folders', { headers: auth(H.operator.token) })).body?.data?.organisms; return o?.length && o; });
    assert(names.some((o: any) => o.id === orgId), `her organisms: ${JSON.stringify(names)}`);
    const taken = await take(carol, 'rents.csv');
    assert(taken.status < 300, `carol takes it while she may: ${show(taken)}`);
    const r = await change(H.operator.token, { visibility: `organism:${orgId}` });
    assert(r.status === 200, `for one organism: ${show(r)}`);
    await until('carol finds it no more', async () => !(await find(carol, 'lighthouse')));
    assert(!!(await find(bob, 'lighthouse')), 'bob is a member and finds it');
    expectRefusal(await take(carol, 'rents.csv'), 404, 'NOT_FOUND');
    const late = await fetch(taken.body.data.read.files[0].url);
    expectHiddenFromOther(late, `the address she has gives nothing now: ${late.status}`);
  });

  await test('7. bob brings a table and a picture into his project, each with its source', async () => {
    const os = await openSession(O.baseUrl, (await makeAgent(O.baseUrl, bob, ['*'], 'editor')).token, 'e2e-hf-o');
    const made = await callTool(os, 'aimeat_workspace_create', { organism_id: orgId, name: 'Newsletter', manifest: { objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', writeRole: 'member' }] } });
    assert(!made.isError, `workspace: ${made.text.slice(0, 300)}`);
    ws = made.data.ws;
    const bring = (file: string) => O.json('/v1/reuse/imports', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ id: itemId, organism_id: orgId, ws, file, purpose: 'City newsletter' }) });
    const table = await bring('rents.csv');
    assert(table.status < 300 && table.body.data.rows === 2 && table.body.data.document.published, `the table: ${show(table)}`);
    const picture = await bring('pictures/ferry at dawn.jpg');
    assert(picture.status < 300 && picture.body.data.stored?.media_type === 'image/jpeg', `the picture: ${show(picture)}`);
    const read = await callTool(os, 'aimeat_workspace_read', { organism_id: orgId, ws, ids: [picture.body.data.document.id] });
    assert(read.text.includes('CC-BY-4.0') && read.text.includes(alice.name ?? `alice${stamp}`), `the document: ${read.text.slice(0, 500)}`);
  });

  await test('7b. A changed table of the folder comes into the same document, on the same receipt', async () => {
    const mine = async () => ((await O.json('/v1/reuse/uses?limit=500', { headers: auth(bob.token) })).body.data.uses as any[]).filter(u => u.material.id.startsWith(itemId) && u.material.title.endsWith('rents.csv') && u.projects?.length);
    const [before] = await mine();
    assert(!!before, 'the receipt of the table knows its project');
    writeFileSync(path.join(folder, 'rents.csv'), 'city,year,rent\nTurku,2025,14.2\nOulu,2025,12.1\nPori,2025,10.4\n');
    const fetchIt = () => O.json(`/v1/reuse/uses/${before.id}/update`, { method: 'POST', headers: auth(bob.token), body: '{}' });
    const got = await until('the new version', async () => { const r = await fetchIt(); return r.status !== 200 || r.body.data.changed ? r : null; }, 60_000);
    assert(got.status === 200 && got.body.data.projects[0].rows === 3, `the update: ${show(got)}`);
    const after = await mine();
    assert(after.length === 1 && after[0].id === before.id && after[0].material.version !== before.material.version, `one receipt: ${JSON.stringify(after).slice(0, 500)}`);
  });

  await test('8. With the computer off the search says so, a kept file is there, and it works again after', async () => {
    const kept = await change(H.operator.token, { keep: ['rents.csv'] });
    assert(kept.status === 200, `keep: ${show(kept)}`);
    await until('O has the kept file', async () => (await filesOnO()).includes(FID));
    const all = (await take(bob)).body.data.read.files as Array<{ path: string; url: string }>;
    const urlOf = (p: string) => all.find(f => f.path === p)!.url;
    await stopNodeProcess(H);
    const away = await until('O sees it away', async () => { const i = await find(bob, 'harbour pictures'); return i?.connected === false && i; });
    assert(away.folder.files === 4, 'the folder is still in the list');
    const off = await O.json(new URL(urlOf('lighthouse plan.txt')).pathname);
    expectRefusal(off, 503, 'NOT_CONNECTED');
    assert((await (await fetch(urlOf('rents.csv'))).text()).startsWith('city,year,rent'), 'the kept file');
    H.child = H.respawn();
    await waitForServer(H.child, H.baseUrl, { label: 'home again' });
    await until('O sees it back', async () => (await find(bob, 'harbour pictures'))?.connected === true, 60_000);
    assert(await (await fetch(urlOf('lighthouse plan.txt'))).text() === 'Paint it white', 'the same address works again');
  });

  await test('9. Ending the share leaves nothing on O, and so does removing the computer', async () => {
    const ended = await H.json(`/v1/home-folders/${FID}`, { method: 'DELETE', headers: auth(H.operator.token) });
    assert(ended.status === 200, `end: ${show(ended)}`);
    await until('nobody finds it', async () => !(await find(bob, 'harbour pictures')));
    await until('the kept file is gone', async () => !(await filesOnO()).includes(FID));
    writeFileSync(path.join(chosen, `${FID}.json`), JSON.stringify({ id: FID, path: folder, chosen_at: new Date().toISOString() }));
    const again = await change(H.operator.token, { title: 'Harbour again', license: 'CC0-1.0', visibility: 'members', share: true });
    assert(again.status === 200, `share again: ${show(again)}`);
    await until('found again', async () => find(bob, 'harbour again'));
    const c = (await O.json('/v1/home-computers', { headers: auth(alice.token) })).body.data.computers[0];
    const gone = await O.json(`/v1/home-computers/${c.id}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(gone.status === 200, `remove the computer: ${show(gone)}`);
    assert(!(await find(bob, 'harbour again')), 'the folder went with the computer');
  });
} finally {
  await Promise.all([stopNodeProcess(O), stopNodeProcess(H)]);
  rmSync(root, { recursive: true, force: true });
}
finish();
