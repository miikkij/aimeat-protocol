/**
 * @file test/unit/folder-share-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The joined AIMEAT against a home computer that answers in its own way, and against a reader
 *   who takes more than their part: new terms hold although the new list cannot be read; a small part of
 *   a file asks a small part of the computer; a list without an end, a file in crumbs and repeated
 *   notices stop; the lists kept in memory have a size; one reader leaves places for others.
 * @usage cd aimeat && pnpm exec vitest run test/unit/folder-share-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPair as joseKeys } from 'jose';
import { buffer } from 'node:stream/consumers';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { deriveTierFlags } from '../../src/services/federation/tiers.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { FOLDERS_PATH, fileIdOf, versionOf, type FileEntry } from '../../src/services/folder-share/contract.js';
import { folderFilesOf, sharedFolders, syncFolders } from '../../src/services/folder-share/lists.js';
import { fileAddress, folderFor, initSharedFileKeys, leftToday, openDownload } from '../../src/services/folder-share/transfer.js';
import { homeComputers } from '../../src/services/home-link/store.js';
import { recordPeerOrigin } from '../../src/services/peer/origin.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { homeUrlOf, setHomeTransport } from '../../src/utils/home-route.js';
import { SizedCache } from '../../src/utils/sized-cache.js';

const HUB = 'folder-hub';
const HC = 'hc_00112233445566bb';
const FID = 'abcdef123456';
const MB = 1024 * 1024;
const at = '2026-12-24T12:00:00.000Z';

beforeAll(async () => {
  const k = await joseKeys('EdDSA', { crv: 'Ed25519', extractable: true });
  initSharedFileKeys(k.privateKey as CryptoKey, k.publicKey as CryptoKey);
});

type Page = { version: string; files: unknown[]; next: number | null };
let st: SqliteStorage;
let deps: { config: AimeatConfig; storage: SqliteStorage };
let peer: PeerInfo;
let files: FileEntry[];
let audience: unknown;
let page: (from: number, version: string) => Page;
let bytesOf: (q: URLSearchParams) => Uint8Array<ArrayBuffer>;
let asked: string[];
let off: () => void;

const card = () => ({
  id: FID, title: 'Harbour', description: '', licence: 'CC-BY-4.0', audience, files: files.length, bytes: files.reduce((n, f) => n + f.s, 0), version: versionOf(files), shared_at: at,
});
const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const reader = (name: string) => ({ sub: name, owner: name, roles: ['owner'], scopes: [] }) as never;

beforeEach(async () => {
  st = new SqliteStorage(':memory:');
  const keys = await generateKeyPair();
  await st.setNodeKey(keys.publicKey, keys.privateKey);
  for (const n of ['alice', 'bob', 'carol']) await st.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: at });
  deps = { storage: st, config: { ...loadConfig().config, nodeId: HUB, baseUrl: 'http://localhost:40050', homeComputersEnabled: true, homeComputersFolders: true, homeComputersTransferDailyMb: 100 } };
  peer = { nodeId: 'laptop', url: homeUrlOf(HC), publicKey: 'k', status: 'active', addedAt: at, lastSeen: new Date().toISOString(), ...deriveTierFlags('home'), tier: 'home' } as PeerInfo;
  await st.saveFederationPeer(peer);
  await recordPeerOrigin(st, { nodeId: 'laptop', source: 'home-computer', by: `alice@${HUB}`, url: peer.url, publicKey: 'k', proof: 'signed-request', requestedAt: at, provenAt: at });
  await homeComputers(st).put(`alice@${HUB}`, HC, { id: HC, name: 'Laptop', node_id: 'laptop', approved_at: at });
  files = [{ p: 'film.mp4', s: 20 * MB, m: 1000 }];
  audience = { kind: 'members' };
  asked = [];
  page = (from, version) => ({ version, files: files.slice(from, from + 2000), next: from + 2000 < files.length ? from + 2000 : null });
  // A computer of the version before `length`: it sends a whole piece.
  bytesOf = q => new Uint8Array(Math.min(4 * MB, Number(q.get('size')) - Number(q.get('from'))));
  off = setHomeTransport(HC, async (r) => {
    asked.push(r.path);
    const u = new URL(r.path, 'http://home.invalid');
    if (u.pathname === FOLDERS_PATH) return json({ folders: [card()] });
    if (u.pathname.endsWith('/files')) return json(page(Number(u.searchParams.get('from')), u.searchParams.get('version') ?? ''));
    return new Response(bytesOf(u.searchParams));
  });
});
afterEach(() => { off(); st.close(); vi.useRealTimers(); });

const pieces = () => asked.filter(p => /\/files\/[0-9a-f]{16}/.test(p));
async function open(who: string, range?: string) {
  const row = (await sharedFolders(deps))[0]!;
  const token = (await fileAddress(deps, row, reader(who))).split('/v1/reuse/files/')[1]!;
  return openDownload(deps, token, fileIdOf(FID, files[0]!.p), { range });
}

describe('new terms of a folder', () => {
  it('hold at once although the new list cannot be read, and the old files stay listed until it can', async () => {
    await syncFolders(deps, peer);
    expect(await folderFor(deps, (await sharedFolders(deps))[0]!, reader('bob'))).toBe(true);
    const old = versionOf(files);
    audience = { kind: 'organisms', ids: ['org-club'] };
    files = [...files, { p: 'C: x', s: 1, m: 1 }];
    await syncFolders(deps, peer);
    let row = (await sharedFolders(deps))[0]!;
    expect(row.card).toMatchObject({ audience: { kind: 'organisms' }, version: old, files: 1 });
    expect(await folderFor(deps, row, reader('bob'))).toBe(false);
    expect((await folderFilesOf(deps, row)).map(f => f.p)).toEqual(['film.mp4']);
    files = [files[0]!, { p: 'x', s: 1, m: 1 }];
    await syncFolders(deps, peer);
    row = (await sharedFolders(deps))[0]!;
    expect((await folderFilesOf(deps, row)).map(f => f.p)).toEqual(['film.mp4', 'x']);
  });
});

describe('a part of a file', () => {
  it('asks its length of the computer, and counts what a computer sent beyond it', async () => {
    await syncFolders(deps, peer);
    const got = await open('bob', 'bytes=0-0');
    if (!got.ok) throw new Error(got.code);
    expect((await buffer(got.data.stream)).length).toBe(1);
    expect(new URLSearchParams(pieces()[0]!.split('?')[1]).get('length')).toBe('1');
    await expect.poll(async () => 100 * MB - (await leftToday(deps, `bob@${HUB}`))!).toBe(4 * MB);
    // A computer that knows the length sends that, and only that is counted.
    bytesOf = q => new Uint8Array(Math.min(4 * MB, Number(q.get('length'))));
    const next = await open('bob', 'bytes=0-0');
    if (!next.ok) throw new Error(next.code);
    await buffer(next.data.stream);
    await expect.poll(async () => 100 * MB - (await leftToday(deps, `bob@${HUB}`))!).toBe(4 * MB + 1);
  });

  it('a whole file is counted once, by its size', async () => {
    await syncFolders(deps, peer);
    const got = await open('bob');
    if (!got.ok) throw new Error(got.code);
    expect((await buffer(got.data.stream)).length).toBe(20 * MB);
    expect(100 * MB - (await leftToday(deps, `bob@${HUB}`))!).toBe(20 * MB);
  });
});

describe('a computer that answers without an end', () => {
  it('a list with empty pages, or with more pages than files, stops', async () => {
    let n = 0;
    page = (from, version) => { if (++n > 200) throw new Error('asked without an end'); return { version, files: [], next: from + 1 }; };
    await syncFolders(deps, peer);
    expect(n).toBeLessThan(5);
    n = 0;
    page = (from, version) => { if (++n > 200) throw new Error('asked without an end'); return { version, files: [{ p: `f${from}`, s: 1, m: 1 }], next: from + 1 }; };
    await syncFolders(deps, peer);
    expect(n).toBeLessThan(5);
    expect(await sharedFolders(deps)).toEqual([]);
  });

  it('a file to keep that comes a byte at a time is left, and one in whole pieces is kept', async () => {
    files = [{ p: 'film.mp4', s: 5 * MB, m: 1000, k: 1 }];
    let n = 0;
    bytesOf = () => { if (++n > 200) throw new Error('asked without an end'); return new Uint8Array(1); };
    await syncFolders(deps, peer);
    expect(n).toBeLessThan(5);
    bytesOf = q => new Uint8Array(Math.min(4 * MB, Number(q.get('size')) - Number(q.get('from'))));
    await syncFolders(deps, peer);
    expect(Object.keys((await sharedFolders(deps))[0]!.kept)).toHaveLength(1);
  });

  it('many notices at once are one more look at the folders, and the last change is seen', async () => {
    const first = syncFolders(deps, peer);
    const rest = Array.from({ length: 30 }, () => syncFolders(deps, peer));
    files = [...files, { p: 'late.txt', s: 1, m: 1 }];
    await Promise.all([first, ...rest]);
    expect(asked.filter(p => p === FOLDERS_PATH).length).toBeLessThan(4);
    expect((await sharedFolders(deps))[0]!.card.files).toBe(2);
  });
});

describe('the lists in memory', () => {
  it('are bounded by their size, and the one used longest ago goes', () => {
    const c = new SizedCache<string>(10, s => s.length);
    c.set('a', 'aaaa'); c.set('b', 'bbbb');
    expect(c.get('a')).toBe('aaaa');
    c.set('c', 'cccc');
    expect([c.get('a'), c.get('b'), c.get('c'), c.size]).toEqual(['aaaa', undefined, 'cccc', 8]);
    c.set('large', 'x'.repeat(11));
    expect([c.get('large'), c.size]).toEqual([undefined, 8]);
    c.set('a', 'a');
    expect(c.size).toBe(5);
  });

  it('are read from the store once for readers at the same moment', async () => {
    files = Array.from({ length: 5000 }, (_, i) => ({ p: `photo ${String(i).padStart(5, '0')}.jpg`, s: 1, m: 1 }));
    await syncFolders(deps, peer);
    const row = (await sharedFolders(deps))[0]!;
    const reads = vi.spyOn(st, 'getMemory');
    const all = await Promise.all(Array.from({ length: 20 }, () => folderFilesOf(deps, row)));
    expect(all.every(l => l.length === 5000)).toBe(true);
    expect(reads.mock.calls.length).toBeLessThan(5);
  });
});

describe('the places of one computer', () => {
  it('are not all taken by one reader, and a download nobody reads ends', async () => {
    await syncFolders(deps, peer);
    deps.config.homeComputersTransferDailyMb = 1000;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const bob = [];
    // Six at once, as before, and never the seventh and the eighth place.
    for (let i = 0; i < 8; i++) bob.push(await open('bob'));
    expect(bob.filter(b => b.ok)).toHaveLength(6);
    expect(bob[7]).toMatchObject({ ok: false, status: 503, code: 'BUSY' });
    const carol = await open('carol');
    expect(carol).toMatchObject({ ok: true });
    const streams = [...bob, carol].flatMap(b => (b.ok ? [b.data.stream] : []));
    for (const s of streams) { s.on('error', () => undefined); s.read(0); }
    await new Promise(r => { setImmediate(r); });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    vi.useRealTimers();
    await expect.poll(() => streams.every(s => s.destroyed)).toBe(true);
    expect(await open('bob')).toMatchObject({ ok: true });
  });

  it('a slow reader gets the whole file', async () => {
    await syncFolders(deps, peer);
    const got = await open('bob', `bytes=0-${2 * MB - 1}`);
    if (!got.ok) throw new Error(got.code);
    let n = 0;
    for await (const b of got.data.stream) { n += (b as Buffer).length; await new Promise(r => { setTimeout(r, 5); }); }
    expect(n).toBe(2 * MB);
  });
});
