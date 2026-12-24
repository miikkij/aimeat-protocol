/**
 * @file test/unit/folder-share.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A folder shared from a person's own computer, end to end in one process: a real folder on
 *   the disk, the home computer's storage and the joined AIMEAT's storage, with the signed requests
 *   between them checked by the code both ends run. Who finds it, who does not, what is downloaded, what
 *   a changed file, a changed licence, an ended share, an absent computer and a spent day do, what goes
 *   into a project, and who is told. The connection itself is test/e2e-home-folders.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/folder-share.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateKeyPair as joseKeys } from 'jose';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { FOLDER_LIMITS, FOLDERS_PATH } from '../../src/services/folder-share/contract.js';
import { changeFolder, endFolder, folderFiles, folderShares, stopFolderWatch } from '../../src/services/folder-share/home.js';
import { dropStaleFolders, folderFilesOf, forgetFoldersOf, sharedFolders, syncFolders } from '../../src/services/folder-share/lists.js';
import { describeDownload, initSharedFileKeys, openDownload } from '../../src/services/folder-share/transfer.js';
import { answerFolderAsk, folderRequestRefusal } from '../../src/services/folder-share/wire.js';
import { homeComputers } from '../../src/services/home-link/store.js';
import { recordPeerOrigin } from '../../src/services/peer/origin.js';
import { reuseFind, reuseImport, reuseLook, reuseTake, reuseUses, reuseWatch, reuseWatches, reuseUnwatch } from '../../src/services/reuse/service.js';
import type { OrganismMembershipRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { homeUrlOf, setHomeTransport } from '../../src/utils/home-route.js';

const ONLINE = 'folder-online';
const HOME = 'folder-home';
const HC = 'hc_00112233445566aa';
const FID = 'abcdef123456';
const ORG = 'org-club';
const OTHER_ORG = 'org-other';
const at = '2026-12-24T12:00:00.000Z';

beforeAll(async () => {
  const k = await joseKeys('EdDSA', { crv: 'Ed25519', extractable: true });
  initSharedFileKeys(k.privateKey as CryptoKey, k.publicKey as CryptoKey);
});

async function person(storage: Storage, nodeId: string, name: string, roles = ['owner']): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at });
  await storage.createGHII({ ghii: `${name}@${nodeId}`, username: name, nodeId, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
}
const signedIn = (storage: Storage, nodeId: string, name: string, roles = ['owner']) => callerFromAuth({ sub: name, owner: name, roles, scopes: [] }, nodeId, storage);

async function makeWorld() {
  setThisNodeId(ONLINE);
  const root = mkdtempSync(path.join(tmpdir(), 'aimeat-folder-'));
  const folder = path.join(root, 'Harbour');
  mkdirSync(path.join(folder, 'old'), { recursive: true });
  const put = (name: string, body: string | Buffer): void => { writeFileSync(path.join(folder, name), body); };
  put('prices.csv', 'city,year,rent\nTurku,2025,14.2\nOulu,2025,12.1\nTotal,2025,26.3\n');
  put('old/ferry at dawn.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]));
  put('notes.txt', 'Harbour notes');
  put('.env', 'SECRET=1');
  put('server.pem', 'KEY');
  const chosen = path.join(root, 'app', 'shared-folders');
  mkdirSync(chosen, { recursive: true });
  writeFileSync(path.join(chosen, `${FID}.json`), JSON.stringify({ id: FID, path: folder, chosen_at: at }));

  const base = loadConfig().config;
  const config: AimeatConfig = { ...base, nodeId: ONLINE, baseUrl: 'http://localhost:40050', reuseCatalogues: [], homeComputersEnabled: true, homeComputersFolders: true, homeComputersTransferDailyMb: 2048, sharedFoldersDir: '' };
  const homeConfig: AimeatConfig = { ...base, nodeId: HOME, baseUrl: 'http://localhost:40999', sharedFoldersDir: chosen, sqlitePath: ':memory:', reuseCatalogues: [] };
  const online = new SqliteStorage(':memory:');
  const home = new SqliteStorage(':memory:');
  const [onlineKeys, homeKeys] = [await generateKeyPair(), await generateKeyPair()];
  await online.setNodeKey(onlineKeys.publicKey, onlineKeys.privateKey);
  await home.setNodeKey(homeKeys.publicKey, homeKeys.privateKey);
  for (const n of ['alice', 'bob', 'carol']) await person(online, ONLINE, n);
  await person(home, HOME, 'alice', ['owner', 'operator']);

  const organism = async (id: string, members: string[]): Promise<void> => {
    await online.createOrganism({
      id, name: id, description: 'x', type: 'project', interests: [], creatorGhii: members[0], createdBy: members[0], owners: [members[0]], admins: [], members, agentGaiis: [],
      boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at,
    } as unknown as OrganismRecord);
    for (const m of members) await online.createMembership({ id: `m-${id}-${m}`, organismId: id, ghii: m, role: m === members[0] ? 'creator' : 'member', status: 'active', joinedAt: at } as OrganismMembershipRecord);
    const rec = (key: string, value: unknown) => online.setMemory({ key, ownerGaii: `${members[0]}@${ONLINE}`, value: value as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    await rec(`organism.${id}.meta.workspaces`, { workspaces: [{ id: `ws-${id}`, name: 'W', createdAt: at, createdBy: members[0] }] });
    await rec(`organism.${id}.w.ws-${id}.meta.manifest`, { manifestVersion: '1', name: 'W', kind: 'project', objectTypes: [] });
  };
  await organism(ORG, ['bob', 'alice']);
  await organism(OTHER_ORG, ['bob', 'carol']);

  const peerOf = (nodeId: string, url: string, publicKey: string, tier: PeerInfo['tier']): PeerInfo => ({
    nodeId, url, publicKey, status: 'active', addedAt: at, lastSeen: new Date().toISOString(), shareCatalogue: false, replicateMemory: false, allowRouting: false,
    allowMessaging: true, allowBroadcast: false, allowSettlement: false, peerMode: 'private', allowFederatedAuth: false, federationAuthScopes: [], tier,
  });
  const computer = peerOf(HOME, homeUrlOf(HC), homeKeys.publicKey, 'home');
  await online.saveFederationPeer(computer);
  await recordPeerOrigin(online, { nodeId: HOME, source: 'home-computer', by: `alice@${ONLINE}`, at } as never);
  await homeComputers(online).put(`alice@${ONLINE}`, HC, { id: HC, name: 'Laptop', node_id: HOME, approved_at: at });
  const joined = peerOf(ONLINE, 'http://127.0.0.1:9', onlineKeys.publicKey, 'genesis');
  const homePeers = new Map([[ONLINE, joined]]);
  const system = (key: string, value: unknown) => home.setMemory({ key, ownerGaii: `system@${HOME}`, value: value as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  await system('home.link', { try_id: 't1', state: 'joined', url: 'http://127.0.0.1:9', node_id: ONLINE, public_key: onlineKeys.publicKey, name: 'Laptop', asked_at: at, id: HC, account: `alice@${ONLINE}`, joined_at: at });
  await home.setMemory({ key: 'federation.memberships', ownerGaii: `alice@${HOME}`, value: { nodes: { [ONLINE]: { organisms: [{ id: ORG, name: 'Club' }], updated_at: at } } } as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });

  // The computer's end of the connection: the signature is checked, then the question is answered.
  const homeDeps = { config: homeConfig, storage: home };
  const asked: string[] = [];
  const off = setHomeTransport(HC, async (r) => {
    asked.push(r.path);
    const checked = await folderRequestRefusal({ ...homeDeps, peers: homePeers }, Object.fromEntries(r.headers), r.path, 'joined');
    const out = checked.ok ? await answerFolderAsk(homeDeps, r.path) : checked;
    if (!out.ok) return new Response(JSON.stringify({ ok: false, error: { code: out.code, message: out.message } }), { status: out.status });
    return 'bytes' in out ? new Response(new Uint8Array(out.bytes)) : new Response(JSON.stringify({ ok: true, data: out.json }));
  });
  const deps = { config, storage: online };
  const alice = signedIn(home, HOME, 'alice', ['owner', 'operator']);
  return {
    deps, homeDeps, computer, folder, put, asked, alice, homePeers,
    who: (n: string) => signedIn(online, ONLINE, n),
    share: async (over: Record<string, unknown> = {}) => {
      const out = await changeFolder(homeDeps, alice, FID, { title: 'Harbour pictures', description: 'Ferries and rents of the harbour city', license: 'CC-BY-4.0', visibility: 'members', share: true, ...over });
      if (!out.ok) throw new Error(`${out.code} ${out.message}`);
      await syncFolders(deps, computer);
    },
    sync: () => syncFolders(deps, computer),
    status: async (status: string, lastSeen = new Date().toISOString()) => { await online.saveFederationPeer({ ...computer, status, lastSeen }); },
    end: () => { off(); stopFolderWatch(HOME); online.close(); home.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

type World = Awaited<ReturnType<typeof makeWorld>>;
let w: World;
beforeEach(async () => { w = await makeWorld(); });
afterEach(() => { w.end(); });

const ITEM = `folder:alice/${FID}`;
const partsOf = (url: string) => { const [token, file] = url.split('/v1/reuse/files/')[1]!.split('/'); return { token: token!, file }; };
const take = async (who = 'bob', file?: string) => {
  const out = await reuseTake(w.deps, w.who(who), { id: ITEM, purpose: 'City newsletter', ...(file ? { file } : {}) });
  if (!out.ok) throw new Error(`${out.code} ${out.message}`);
  return out.data as typeof out.data & { read: { files: Array<{ path: string; url: string; id: string }>; connected: boolean; left_today_bytes?: number } };
};
const download = async (url: string, part = {}) => {
  const p = partsOf(url);
  const out = await openDownload(w.deps, p.token, p.file, part);
  return out.ok ? { ...out.data, bytes: await buffer(out.data.stream) } : out;
};

describe('on the person\'s own computer', () => {
  it('shows what the folder holds and what stays, and shares nothing before the person says so', async () => {
    const out = await folderShares(w.homeDeps, w.alice);
    expect(out.ok && out.data.folders).toMatchObject([{ id: FID, state: 'chosen', files: 3, left_out: { secret: 2 }, shared_at: null }]);
    const files = await folderFiles(w.homeDeps, w.alice, FID, {});
    expect(files.ok && (files.data.files as Array<{ path: string }>).map(f => f.path).sort()).toEqual(['notes.txt', 'old/ferry at dawn.jpg', 'prices.csv']);
    await w.sync();
    expect(await sharedFolders(w.deps)).toEqual([]);
  });

  it('needs a title, a licence and who finds it, and refuses an organism the person is not in', async () => {
    const code = async (c: Parameters<typeof changeFolder>[3]) => { const o = await changeFolder(w.homeDeps, w.alice, FID, c); return o.ok ? 'ok' : o.code; };
    expect(await code({ share: true })).toBe('TERMS_MISSING');
    expect(await code({ share: true, title: 'A', license: 'CC0-1.0' })).toBe('TERMS_MISSING');
    expect(await code({ share: true, title: 'A', license: 'CC0-1.0', visibility: 'public' })).toBe('INVALID_INPUT');
    expect(await code({ share: true, title: 'A', license: 'CC0-1.0', visibility: `organism:${OTHER_ORG}` })).toBe('NOT_YOUR_ORGANISM');
    expect(await code({ share: true, title: 'A', license: 'CC0-1.0', visibility: `organism:${ORG}` })).toBe('ok');
  });

  it('is shared the first time by the person, never by an agent or another account', async () => {
    const agent = callerFromAuth({ sub: `claude#alice@${HOME}`, owner: 'alice', roles: ['agent'], scopes: ['*', 'operator:admin'] }, HOME, w.homeDeps.storage);
    const terms = { title: 'A', license: 'CC0-1.0', visibility: 'members', share: true as const };
    expect(await changeFolder(w.homeDeps, agent, FID, terms)).toMatchObject({ ok: false, code: 'PERSON_SHARES_FIRST' });
    // The agent prepares the words, one at a time, and the person shares.
    expect(await changeFolder(w.homeDeps, agent, FID, { title: 'Prepared' })).toMatchObject({ ok: true, data: { folder: { state: 'chosen', title: 'Prepared' } } });
    expect(await changeFolder(w.homeDeps, w.alice, FID, { share: true })).toMatchObject({ ok: false, code: 'TERMS_MISSING' });
    await person(w.homeDeps.storage, HOME, 'dave');
    const other = await changeFolder(w.homeDeps, signedIn(w.homeDeps.storage, HOME, 'dave'), FID, terms);
    expect(other).toMatchObject({ ok: false, code: 'NOT_THIS_COMPUTER' });
    expect(await sharedFolders(w.deps)).toEqual([]);
  });

  it('answers nobody but the AIMEAT it joined, and nothing after a join of another one', async () => {
    await w.share();
    expect(await folderRequestRefusal({ ...w.homeDeps, peers: w.homePeers }, {}, FOLDERS_PATH, 'joined')).toMatchObject({ ok: false });
    const rec = (await w.homeDeps.storage.getMemory(`system@${HOME}`, 'home.link'))!;
    await w.homeDeps.storage.setMemory({ ...rec, value: { ...(rec.value as object), node_id: 'elsewhere' } as never, version: rec.version + 1 });
    expect(await answerFolderAsk(w.homeDeps, FOLDERS_PATH)).toEqual({ ok: true, json: { folders: [] } });
  });
});

describe('on the joined AIMEAT', () => {
  it('is found by a file\'s name and by the folder\'s own words, with its licence and no file moved', async () => {
    await w.share();
    for (const q of ['ferry dawn', 'harbour pictures']) {
      const out = await reuseFind(w.deps, w.who('bob'), { q, where: ['here'] });
      expect(out.ok && out.data.items[0]).toMatchObject({ id: ITEM, maker: 'alice', connected: true, terms: { licence: expect.stringMatching(/CC-BY-4\.0/i) }, folder: { files: 3 } });
    }
    expect(w.asked.some(p => /\/files\/[0-9a-f]/.test(p))).toBe(false);
    expect((await w.deps.storage.listStorageFiles(`alice@${ONLINE}`)).length).toBe(0);
  });

  it('shared with one organism is found by its members only, and downloaded by them only', async () => {
    await w.share({ visibility: `organism:${ORG}` });
    const found = async (n: string) => { const o = await reuseFind(w.deps, w.who(n), { q: 'harbour pictures', where: ['here'] }); return o.ok && o.data.items.some(i => i.id === ITEM); };
    expect(await found('bob')).toBe(true);
    expect(await found('carol')).toBe(false);
    expect(await reuseTake(w.deps, w.who('carol'), { id: ITEM, purpose: 'x' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await reuseLook(w.deps, w.who('carol'), { id: ITEM })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    const { read } = await take('bob', 'notes.txt');
    await w.deps.storage.updateMembership(`m-${ORG}-bob`, { status: 'left' } as never);
    const org = (await w.deps.storage.getOrganism(ORG))!;
    await w.deps.storage.updateOrganism(ORG, { ...org, members: ['alice'] });
    expect(await download(read.files[0]!.url)).toMatchObject({ ok: false, code: 'NOT_SHARED' });
  });

  it('shows its files and what a table holds before anything is taken', async () => {
    await w.share();
    const all = await reuseLook(w.deps, w.who('bob'), { id: ITEM });
    expect(all.ok && all.data.folder).toMatchObject({ total: 3, next: null, connected: true });
    const one = await reuseLook(w.deps, w.who('bob'), { id: ITEM, file: 'prices.csv' });
    expect(one.ok && one.data.table).toMatchObject({ rows: 3, file: 'prices.csv' });
    const uses = await reuseUses(w.deps, w.who('bob'), {});
    expect(uses.ok && uses.data.total).toBe(0);
  });

  it('gives the file as it is, a part of it, its size without the computer, and one receipt', async () => {
    await w.share();
    const big = Buffer.alloc(FOLDER_LIMITS.piece * 2 + 12345, 7);
    big.write('start'); big.write('end', big.length - 3);
    w.put('film.mp4', big);
    await changeFolder(w.homeDeps, w.alice, FID, { keep: ['notes.txt'], release: ['notes.txt'] });
    await w.sync();
    const { read, receipt, credit } = await take('bob', 'film.mp4');
    expect(credit).toContain('alice');
    const got = await download(read.files[0]!.url);
    expect('bytes' in got && got.bytes.equals(big)).toBe(true);
    const tail = await download(read.files[0]!.url, { range: `bytes=${big.length - 3}-` });
    expect('bytes' in tail && [tail.bytes.toString(), tail.partial, tail.size]).toEqual(['end', true, big.length]);
    // A part of a version that is gone is the whole of the new one.
    const other = await download(read.files[0]!.url, { range: 'bytes=5-', ifRange: '"another"' });
    expect('bytes' in other && other.partial).toBe(false);
    const before = w.asked.length;
    const p = partsOf(read.files[0]!.url);
    expect(await describeDownload(w.deps, p.token, p.file)).toMatchObject({ ok: true, data: { size: big.length, name: 'film.mp4' } });
    expect(w.asked.length).toBe(before);
    const uses = await reuseUses(w.deps, w.who('bob'), {});
    expect(uses.ok && uses.data.uses.map(u => [u.id, u.now])).toEqual([[receipt.id, 'available']]);
  });

  it('refuses an address that was changed, another file by a file\'s address, and a changed licence', async () => {
    await w.share();
    const { read } = await take('bob', 'notes.txt');
    const { token } = partsOf(read.files[0]!.url);
    const folderRead = (await take('bob')).read;
    const csv = partsOf(folderRead.files.find(f => f.path === 'prices.csv')!.url).file;
    expect(await openDownload(w.deps, token, csv)).toMatchObject({ ok: false, code: 'NOT_SHARED' });
    expect(await openDownload(w.deps, `${token.slice(0, -4)}AAAA`, undefined)).toMatchObject({ ok: false, code: 'NOT_SHARED' });
    await changeFolder(w.homeDeps, w.alice, FID, { license: 'CC-BY-NC-4.0' });
    await w.sync();
    expect(await download(read.files[0]!.url)).toMatchObject({ ok: false, code: 'LICENCE_CHANGED' });
  });

  it('never hands out a file that changed after the list, and hands out the new one after it', async () => {
    await w.share();
    const { read } = await take('bob', 'notes.txt');
    const f = path.join(w.folder, 'notes.txt');
    w.put('notes.txt', 'Other notes, longer');
    utimesSync(f, new Date(), new Date(statSync(f).mtimeMs + 5000));
    const stale = await download(read.files[0]!.url);
    expect(stale).toMatchObject({ ok: false });
    await changeFolder(w.homeDeps, w.alice, FID, { keep: ['prices.csv'], release: ['prices.csv'] });
    await w.sync();
    const now = await download(read.files[0]!.url);
    expect('bytes' in now && now.bytes.toString()).toBe('Other notes, longer');
  });

  it('counts a day\'s transfers of one account, not the sharer\'s own, and gives back what was not sent', async () => {
    w.put('five.bin', Buffer.alloc(5 * 1024 * 1024, 1));
    await w.share();
    w.deps.config.homeComputersTransferDailyMb = 8;
    const { read } = await take('bob', 'five.bin');
    expect(read.left_today_bytes).toBe(8 * 1024 * 1024);
    const p = partsOf(read.files[0]!.url);
    const cut = await openDownload(w.deps, p.token, p.file);
    if (!cut.ok) throw new Error(cut.code);
    cut.data.stream.destroy();
    await new Promise((r) => { cut.data.stream.once('close', r); });
    await expect.poll(async () => (await take('bob', 'five.bin')).read.left_today_bytes).toBeGreaterThan(3 * 1024 * 1024);
    w.deps.config.homeComputersTransferDailyMb = 9;
    expect('bytes' in await download(read.files[0]!.url)).toBe(true);
    expect(await download(read.files[0]!.url)).toMatchObject({ ok: false, status: 429, code: 'DAILY_TRANSFER_LIMIT' });
    const own = await reuseTake(w.deps, w.who('alice'), { id: ITEM, file: 'five.bin', purpose: 'mine' });
    if (!own.ok) throw new Error(own.code);
    const url = (own.data.read.files as Array<{ url: string }>)[0]!.url;
    for (let i = 0; i < 3; i++) expect('bytes' in await download(url)).toBe(true);
  });

  it('says that the computer is away, and still has the file the person keeps here too', async () => {
    await w.share({ keep: ['notes.txt'] });
    const whole = (await take('bob')).read;
    const urlOf = (p: string) => whole.files.find(f => f.path === p)!.url;
    await w.status('offline');
    const found = await reuseFind(w.deps, w.who('bob'), { q: 'harbour', where: ['here'] });
    expect(found.ok && found.data.items[0]?.connected).toBe(false);
    expect(await download(urlOf('prices.csv'))).toMatchObject({ ok: false, status: 503, code: 'NOT_CONNECTED' });
    const kept = await download(urlOf('notes.txt'));
    expect('bytes' in kept && kept.bytes.toString()).toBe('Harbour notes');
  });

  it('is gone when the person ends the share, removes the computer, or stays away for a month, and nothing is left', async () => {
    const left = async () => ({
      records: (await w.deps.storage.listAllMemory({ prefix: 'home.shared', limit: 100 })).items.length,
      files: (await w.deps.storage.listStorageFiles(`alice@${ONLINE}`)).length,
    });
    await w.share({ keep: ['notes.txt'] });
    const { read } = await take('bob', 'notes.txt');
    expect(await left()).toEqual({ records: 2, files: 1 });
    expect(await endFolder(w.homeDeps, w.alice, FID)).toMatchObject({ ok: true });
    await w.sync();
    expect(await left()).toEqual({ records: 0, files: 0 });
    expect(await download(read.files[0]!.url)).toMatchObject({ ok: false, code: 'NOT_SHARED' });
    const uses = await reuseUses(w.deps, w.who('bob'), {});
    expect(uses.ok && uses.data.uses[0]?.now).toBe('gone');
    expect(statSync(path.join(w.folder, 'notes.txt')).size).toBe(13);
  });

  it('forgets the folders of a removed computer, and of one away for a month', async () => {
    await w.share({ keep: ['notes.txt'] });
    await w.status('offline', new Date(Date.now() - 31 * 86_400_000).toISOString());
    expect(await dropStaleFolders(w.deps)).toBe(1);
    expect(await sharedFolders(w.deps)).toEqual([]);
    await w.status('active');
    await w.sync();
    expect((await folderFilesOf(w.deps, (await sharedFolders(w.deps))[0]!)).length).toBe(3);
    expect(await forgetFoldersOf(w.deps, `alice@${ONLINE}`, HC)).toBe(1);
    expect((await w.deps.storage.listAllMemory({ prefix: 'home.shared', limit: 100 })).items).toEqual([]);
  });
});

describe('into a project', () => {
  const into = (org: string, file?: string, who = 'bob') => reuseImport(w.deps, w.who(who), { id: ITEM, organism_id: org, ws: `ws-${org}`, purpose: 'City newsletter', ...(file ? { file } : {}) });

  it('brings a table as a package and a picture as a file of the workspace, each with its source and licence', async () => {
    await w.share();
    const table = await into(ORG, 'prices.csv');
    expect(table).toMatchObject({ ok: true, data: { rows: 3, columns: ['city', 'year', 'rent'], document: { published: true }, readers: `organism:${ORG}` } });
    const picture = await into(ORG, 'old/ferry at dawn.jpg');
    expect(picture).toMatchObject({ ok: true, data: { stored: { media_type: 'image/jpeg', size: 8 }, document: { published: true } } });
    if (!picture.ok || !table.ok) return;
    const file = await w.deps.storage.getStorageFileMeta(`bob@${ONLINE}`, picture.data.stored!.key);
    expect([file?.visibility, file?.workspaceRef]).toEqual(['workspace', `${ORG}/ws-${ORG}`]);
    const docs = (await w.deps.storage.listAllMemory({ prefix: `organism.${ORG}.w.ws-${ORG}.shared.materials.`, limit: 100 })).items.filter(r => r.key.endsWith('.latest'));
    const texts = docs.map(d => (d.value as { markdown: string }).markdown);
    expect(texts).toHaveLength(2);
    for (const t of texts) expect(t).toMatch(/alice[\s\S]*CC-BY-4\.0/i);
    expect(texts.some(t => t.includes(`![ferry at dawn.jpg](/v1/pub/`))).toBe(true);
    // The same file again is the same package and document.
    const again = await into(ORG, 'prices.csv');
    expect(again.ok && again.data.package).toBe(table.data.package);
  });

  it('keeps a folder of one organism out of another one\'s project', async () => {
    await w.share({ visibility: `organism:${ORG}` });
    expect(await into(OTHER_ORG, 'prices.csv')).toMatchObject({ ok: false, code: 'NOT_OPEN_TO_PROJECT' });
    expect(await into(ORG)).toMatchObject({ ok: false, code: 'FILE_REQUIRED' });
    expect(await into(ORG, 'none.csv')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });
});

describe('tell me when it is found', () => {

  it('tells each match once, only what the person may have, and stops when it is ended', async () => {
    const bob = w.who('bob');
    const saved = await reuseWatch(w.deps, bob, { q: 'ferry pictures, lauttakuvia', where: ['here'] });
    if (!saved.ok) throw new Error(saved.code);
    await reuseWatch(w.deps, w.who('carol'), { q: 'ferry pictures', where: ['here'] });
    const told = async (n: string) => { const o = await reuseWatches(w.deps, w.who(n)); return o.ok ? o.data.watches[0]?.told : null; };
    await w.share({ visibility: `organism:${ORG}`, title: 'Ferry pictures' });
    await expect.poll(() => told('bob')).toBe(1);
    expect(await told('carol')).toBe(0);
    w.put('notes2.txt', 'x');
    await changeFolder(w.homeDeps, w.alice, FID, { keep: ['prices.csv'], release: ['prices.csv'] });
    await w.sync();
    await new Promise(r => { setTimeout(r, 200); });
    expect(await told('bob')).toBe(1);
    const same = await reuseWatch(w.deps, bob, { q: 'Ferry pictures,  lauttakuvia', where: ['here'] });
    expect(same.ok && same.data.watch.id).toBe(saved.data.watch.id);
    expect(await reuseUnwatch(w.deps, w.who('carol'), { watch: saved.data.watch.id })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await reuseUnwatch(w.deps, bob, { watch: saved.data.watch.id })).toMatchObject({ ok: true });
  });
});
