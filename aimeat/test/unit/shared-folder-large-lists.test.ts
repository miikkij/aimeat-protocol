/**
 * @file test/unit/shared-folder-large-lists.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A shared folder of a hundred thousand files, asked again and again. The ids of a list are
 *   computed once per version, at the joined AIMEAT and at the home computer; a file is found from its
 *   one page when the list itself is not in memory any more; a search with words that no file has reads no
 *   list, and one that reads a list leaves the event loop its turns. Every file is still found by its id, a new
 *   version of the list replaces the old one, and a search by file name answers as before. Work is counted
 *   (ids computed, records read, turns of the event loop), never timed.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/shared-folder-large-lists.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review, portion 90).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPair as joseKeys } from 'jose';

const seen = vi.hoisted(() => ({ ids: 0, forgetLists: false }));
vi.mock('../../src/services/folder-share/contract.js', async (original) => {
  const real = await original<typeof import('../../src/services/folder-share/contract.js')>();
  return { ...real, fileIdOf: (folder: string, p: string) => { seen.ids++; return real.fileIdOf(folder, p); } };
});
// `forgetLists`: a list is never kept, as when the lists of other folders take its place in memory.
vi.mock('../../src/utils/sized-cache.js', async (original) => {
  const real = await original<typeof import('../../src/utils/sized-cache.js')>();
  return { ...real, SizedCache: class<V> extends real.SizedCache<V> {
    override set(key: string, value: V): void { if (!seen.forgetLists || !Array.isArray(value)) super.set(key, value); }
  } };
});

const { generateKeyPair } = await import('../../src/auth/keypair.js');
const { loadConfig } = await import('../../src/config.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { deriveTierFlags } = await import('../../src/services/federation-record/tiers.js');
const { FOLDERS_PATH, fileIdOf, versionOf } = await import('../../src/services/folder-share/contract.js');
const { pieceFor } = await import('../../src/services/folder-share/home.js');
const { sharedFolders, syncFolders } = await import('../../src/services/folder-share/lists.js');
const { describeDownload, fileAddress, initSharedFileKeys } = await import('../../src/services/folder-share/transfer.js');
const { homeComputers } = await import('../../src/services/home-link-record/store.js');
const { recordPeerOrigin } = await import('../../src/services/peer/origin.js');
const { reuseFind, reuseLook } = await import('../../src/services/reuse/service.js');
const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { homeUrlOf, setHomeTransport } = await import('../../src/utils/home-route.js');
type PeerInfo = import('../../src/services/federation.js').PeerInfo;
type FileEntry = import('../../src/services/folder-share/contract.js').FileEntry;

const HUB = 'folder-hub';
const HC = 'hc_00112233445566dd';
const FID = 'abcdef123456';
const at = '2026-12-24T12:00:00.000Z';
const MANY = 100_000;
const photo = (i: number): string => `photos/${String(i % 97).padStart(2, '0')}/IMG_${String(i).padStart(6, '0')}.jpg`;
const listOf = (...paths: string[]): FileEntry[] => paths.sort().map(p => ({ p, s: 10, m: 1000 }));

beforeAll(async () => {
  const k = await joseKeys('EdDSA', { crv: 'Ed25519', extractable: true });
  initSharedFileKeys(k.privateKey as CryptoKey, k.publicKey as CryptoKey);
});

/** How many turns the event loop got while the work ran. */
async function turnsDuring(work: () => Promise<unknown>): Promise<number> {
  const state = { turns: 0, on: true };
  const tick = (): void => { state.turns++; if (state.on) setImmediate(tick); };
  setImmediate(tick);
  await work();
  state.on = false;
  return state.turns;
}

describe('at the joined AIMEAT', () => {
  let st: InstanceType<typeof SqliteStorage>;
  let deps: { config: ReturnType<typeof loadConfig>['config']; storage: InstanceType<typeof SqliteStorage> };
  let peer: PeerInfo;
  let files: FileEntry[];
  let said: number | null;
  let off: () => void;

  beforeEach(async () => {
    seen.forgetLists = false;
    said = null;
    st = new SqliteStorage(':memory:');
    const keys = await generateKeyPair();
    await st.setNodeKey(keys.publicKey, keys.privateKey);
    for (const n of ['alice', 'bob']) await st.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: at });
    deps = { storage: st, config: { ...loadConfig().config, nodeId: HUB, baseUrl: 'http://localhost:40050', reuseCatalogues: [], homeComputersEnabled: true, homeComputersFolders: true } };
    peer = { nodeId: 'laptop', url: homeUrlOf(HC), publicKey: 'k', status: 'active', addedAt: at, lastSeen: new Date().toISOString(), ...deriveTierFlags('home'), tier: 'home' } as PeerInfo;
    await st.saveFederationPeer(peer);
    await recordPeerOrigin(st, { nodeId: 'laptop', source: 'home-computer', by: `alice@${HUB}`, url: peer.url, publicKey: 'k', proof: 'signed-request', requestedAt: at, provenAt: at });
    await homeComputers(st).put(`alice@${HUB}`, HC, { id: HC, name: 'Laptop', node_id: 'laptop', approved_at: at });
    off = setHomeTransport(HC, async (r) => {
      const u = new URL(r.path, 'http://home.invalid');
      const version = versionOf(files);
      const data = u.pathname === FOLDERS_PATH
        ? { folders: [{ id: FID, title: 'Harbour', description: '', licence: 'CC-BY-4.0', audience: { kind: 'members' }, files: said ?? files.length, bytes: 1, version, shared_at: at }] }
        : ((from: number) => ({ version, files: files.slice(from, from + 2000), next: from + 2000 < files.length ? from + 2000 : null }))(Number(u.searchParams.get('from')));
      return new Response(JSON.stringify({ ok: true, data }));
    });
  });
  afterEach(() => { off(); st.close(); });

  const bob = () => callerFromAuth({ sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] }, HUB, st);
  const address = async () => (await fileAddress(deps, (await sharedFolders(deps))[0]!, { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] } as never)).split('/v1/reuse/files/')[1]!;
  /** Records of file lists read during the work. */
  const listsRead = async (work: () => Promise<unknown>) => {
    const reads = vi.spyOn(st, 'getMemory');
    await work();
    const n = reads.mock.calls.filter(c => String(c[1]).startsWith('home.sharedlist.')).length;
    reads.mockRestore();
    return n;
  };
  const find = async (q: string) => {
    const out = await reuseFind(deps, bob(), { q, where: ['here'] });
    if (!out.ok) throw new Error(out.code);
    return out.data.items.find(i => i.id.startsWith('folder:')) ?? null;
  };

  it('a file is found by its id without computing the ids of the folder each time', async () => {
    files = listOf(...Array.from({ length: MANY }, (_, i) => photo(i)));
    await syncFolders(deps, peer);
    const token = await address();
    const last = files.at(-1)!.p;
    expect(await describeDownload(deps, token, fileIdOf(FID, last))).toMatchObject({ ok: true, data: { name: last.split('/').pop() } });
    const wanted = files.filter((_, i) => i % 5000 === 0).map(f => ({ p: f.p, id: fileIdOf(FID, f.p) }));
    seen.ids = 0;
    for (const f of wanted) expect(await describeDownload(deps, token, f.id)).toMatchObject({ ok: true, data: { name: f.p.split('/').pop() } });
    expect(await describeDownload(deps, token, '0123456789abcdef')).toMatchObject({ ok: false, code: 'NOT_SHARED' });
    expect(seen.ids).toBeLessThan(100);

    // Looked at by its id, and asked again when other lists have taken the place of this one in memory.
    const item = `folder:alice/${FID}/${wanted.at(-1)!.id}`;
    expect(await reuseLook(deps, bob(), { id: item })).toMatchObject({ ok: true, data: { folder: { files: [{ path: wanted.at(-1)!.p }], total: 1 } } });
    seen.ids = 0;
    await reuseLook(deps, bob(), { id: item });
    expect(seen.ids).toBeLessThan(100);
  }, 60_000);

  it('a list that has no place in memory is not read whole for one file', async () => {
    seen.forgetLists = true;
    files = listOf(...Array.from({ length: 20_000 }, (_, i) => photo(i)));
    await syncFolders(deps, peer);
    const token = await address();
    await describeDownload(deps, token, fileIdOf(FID, files[0]!.p));
    for (const f of [files[0]!, files[1999]!, files[2000]!, files.at(-1)!]) {
      const read = await listsRead(async () => { expect(await describeDownload(deps, token, fileIdOf(FID, f.p))).toMatchObject({ ok: true, data: { name: f.p.split('/').pop() } }); });
      expect(read).toBe(1);
    }
  }, 60_000);

  it('a new version of the list replaces the ids of the old one', async () => {
    files = listOf('a.txt', 'b.txt');
    await syncFolders(deps, peer);
    const token = await address();
    expect(await describeDownload(deps, token, fileIdOf(FID, 'b.txt'))).toMatchObject({ ok: true });
    files = listOf('a.txt', 'c.txt');
    await syncFolders(deps, peer);
    expect(await describeDownload(deps, token, fileIdOf(FID, 'b.txt'))).toMatchObject({ ok: false, code: 'NOT_SHARED' });
    expect(await describeDownload(deps, token, fileIdOf(FID, 'c.txt'))).toMatchObject({ ok: true, data: { name: 'c.txt' } });
  });

  it('a search reads a list that has no place in memory only when a file may have the words, and leaves the event loop its turns', async () => {
    seen.forgetLists = true;
    files = listOf('notes/ferry timetable.pdf', 'notes/ferry prices.csv', ...Array.from({ length: 60_000 }, (_, i) => photo(i)));
    await syncFolders(deps, peer);
    expect(await turnsDuring(() => find('ferry timetable'))).toBeGreaterThan(5);
    expect(await listsRead(() => find('zebra crossing'))).toBe(0);
    expect(await find('harbour')).toMatchObject({ folder: { files: 60_002, matching: 0, names: files.slice(0, 5).map(f => f.p) }, kind: 'content', importable: 'probably' });
    // By a file's name, the one that has the most of the words first.
    expect(await find('ferry timetable')).toMatchObject({ folder: { files: 60_002, matching: 2, names: ['notes/ferry timetable.pdf', 'notes/ferry prices.csv'] }, updated: new Date(1000).toISOString() });
  }, 60_000);

  it('a list is kept in memory also when the computer named another number of files', async () => {
    files = listOf('a.txt', 'b.txt', 'harbour.txt');
    said = 7;
    await syncFolders(deps, peer);
    expect(await find('harbour')).toMatchObject({ folder: { files: 3 } });
    const token = await address();
    await describeDownload(deps, token, fileIdOf(FID, 'a.txt'));
    expect(await listsRead(async () => { await find('harbour txt'); await describeDownload(deps, token, fileIdOf(FID, 'b.txt')); })).toBe(0);
  });
});

describe('at the home computer', () => {
  it('the pieces of a file are found without computing the ids of the folder for each', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'aimeat-folder-ids-'));
    const st = new SqliteStorage(':memory:');
    try {
      const folder = path.join(root, 'Harbour');
      const chosen = path.join(root, 'app', 'shared-folders');
      mkdirSync(folder, { recursive: true });
      mkdirSync(chosen, { recursive: true });
      for (let i = 0; i < 300; i++) writeFileSync(path.join(folder, `file ${String(i).padStart(3, '0')}.txt`), `text ${i}`);
      writeFileSync(path.join(chosen, `${FID}.json`), JSON.stringify({ id: FID, path: folder, chosen_at: at }));
      const deps = { storage: st, config: { ...loadConfig().config, nodeId: 'folder-ids-home', sharedFoldersDir: chosen } };
      const put = (key: string, value: unknown) => st.setMemory({ key, ownerGaii: 'system@folder-ids-home', value: value as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
      await put('home.link', { try_id: 't1', state: 'joined', url: 'http://127.0.0.1:9', node_id: HUB, public_key: 'pk', name: 'Laptop', asked_at: at, id: HC, account: `alice@${HUB}`, joined_at: at });
      await put(`home.folder.${FID}`, { terms: { title: 'Harbour', description: '', licence: 'CC-BY-4.0', audience: { kind: 'members' } }, keep: [], shared_at: at, on: HUB });
      const { lstatSync } = await import('node:fs');
      const piece = async (n: number) => {
        const name = `file ${String(n).padStart(3, '0')}.txt`;
        const s = lstatSync(path.join(folder, name));
        const got = await pieceFor(deps, FID, fileIdOf(FID, name), { from: 0, size: s.size, modified: Math.floor(s.mtimeMs), length: 100 });
        return got.ok ? got.data.toString('utf8') : got.code;
      };
      expect(await piece(299)).toBe('text 299');
      seen.ids = 0;
      for (const n of [299, 0, 150]) expect(await piece(n)).toBe(`text ${n}`);
      expect(await pieceFor(deps, FID, '0123456789abcdef', { from: 0, size: 1, modified: 1, length: 1 })).toMatchObject({ ok: false, code: 'NOT_SHARED' });
      expect(seen.ids).toBeLessThan(20);
    } finally {
      st.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
