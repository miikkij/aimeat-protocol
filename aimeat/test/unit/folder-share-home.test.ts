/**
 * @file test/unit/folder-share-home.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's own computer when the AIMEAT it joined does not hear it: the person is told
 *   that new terms or the end of a share did not arrive, with the files that are kept there, and the
 *   notice is sent again until it is heard. One file with a time the list cannot say is left out and
 *   stops nothing else, and a piece of a file is as long as it was asked. A folder that would take the
 *   account over a million files is not shared, and the answer says the limit and what is used.
 * @usage cd aimeat && pnpm exec vitest run test/unit/folder-share-home.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — The limit of one account.
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 *   v1.0.1 — 2026-12-26 — The notice that is sent again is waited for until it has gone out: it is signed
 *     first, off the main thread, and on a busy machine that takes longer than fifty rounds of the event loop.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => ({ reached: false, calls: 0 }));
// Windows reports a time before 1970 as one of the next century, so the file with such a time is named.
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, lstat: async (p: string) => { const s = await fs.lstat(p); if (p.endsWith('before 1970.txt')) s.mtimeMs = -14_256_000_000.5; return s; } };
});
// How many files a folder holds, by the last part of its path; without a number the disk says it.
const holds = vi.hoisted(() => new Map<string, number>());
vi.mock('../../src/services/folder-share/internal/scan.js', async (original) => {
  const scan = await original<typeof import('../../src/services/folder-share/internal/scan.js')>();
  return { ...scan, walkFolder: async (...a: Parameters<typeof scan.walkFolder>) => {
    const list = await scan.walkFolder(...a);
    const n = holds.get(a[0].split(/[\\/]/).pop()!);
    return n === undefined ? list : { ...list, files: Array(n).fill(list.files[0]) as typeof list.files };
  } };
});
vi.mock('../../src/utils/peer-fetch.js', () => ({
  peerFetch: async () => { net.calls++; return net.reached ? { ok: true, status: 200, data: {} } : { ok: false, status: 0, error: 'timeout' }; },
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { fileIdOf, FileEntrySchema, FOLDERS_PATH, type FileEntry } from '../../src/services/folder-share/contract.js';
import { cardsFor, changeFolder, endFolder, folderShares, stopFolderWatch } from '../../src/services/folder-share/home.js';
import { walkFolder } from '../../src/services/folder-share/internal/scan.js';
import { answerFolderAsk } from '../../src/services/folder-share/wire.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const HOME = 'limits-home';
const FID = 'abcdef123456';
const at = '2026-12-24T12:00:00.000Z';
const TERMS = { title: 'Harbour', license: 'CC-BY-4.0', visibility: 'members', share: true };

let root: string;
let folder: string;
let st: SqliteStorage;
let deps: { config: AimeatConfig; storage: SqliteStorage };
let alice: ReturnType<typeof callerFromAuth>;

beforeEach(async () => {
  holds.clear();
  net.reached = false;
  net.calls = 0;
  setThisNodeId(HOME);
  root = mkdtempSync(path.join(tmpdir(), 'aimeat-folder-home-'));
  folder = path.join(root, 'Harbour');
  mkdirSync(folder);
  writeFileSync(path.join(folder, 'notes.txt'), 'Harbour notes');
  const chosen = path.join(root, 'app', 'shared-folders');
  mkdirSync(chosen, { recursive: true });
  writeFileSync(path.join(chosen, `${FID}.json`), JSON.stringify({ id: FID, path: folder, chosen_at: at }));
  st = new SqliteStorage(':memory:');
  const keys = await generateKeyPair();
  await st.setNodeKey(keys.publicKey, keys.privateKey);
  await st.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: at });
  await st.setMemory({
    key: 'home.link', ownerGaii: `system@${HOME}`, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    value: { try_id: 't1', state: 'joined', url: 'http://127.0.0.1:9', node_id: 'limits-hub', public_key: keys.publicKey, name: 'Laptop', asked_at: at, id: 'hc_00112233445566cc', account: 'alice@limits-hub', joined_at: at } as never,
  });
  deps = { storage: st, config: { ...loadConfig().config, nodeId: HOME, baseUrl: 'http://localhost:40999', sharedFoldersDir: chosen, sqlitePath: ':memory:' } };
  alice = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner', 'operator'], scopes: [] }, HOME, st);
});
afterEach(() => { vi.useRealTimers(); stopFolderWatch(HOME); st.close(); rmSync(root, { recursive: true, force: true }); });

describe('when the joined AIMEAT does not hear', () => {
  it('the person is told that new terms did not arrive, and nothing is said when they did', async () => {
    const lost = await changeFolder(deps, alice, FID, TERMS);
    expect(lost).toMatchObject({ ok: true, data: { folder: { state: 'shared' }, told: false, note: expect.stringMatching(/earlier/) } });
    net.reached = true;
    const heard = await changeFolder(deps, alice, FID, { title: 'Harbour 2' });
    expect(heard).toMatchObject({ ok: true, data: { folder: { title: 'Harbour 2' }, told: true } });
    expect(heard.ok && 'note' in heard.data).toBe(false);
  });

  it('words that are only prepared say nothing of the other AIMEAT', async () => {
    const out = await changeFolder(deps, alice, FID, { title: 'Prepared' });
    expect(out.ok && ('told' in out.data || 'note' in out.data)).toBe(false);
  });

  it('the end of a share names the files that are kept there', async () => {
    await changeFolder(deps, alice, FID, { ...TERMS, keep: ['notes.txt'] });
    const out = await endFolder(deps, alice, FID);
    expect(out).toMatchObject({ ok: true, data: { ended: FID, told: false, kept: 1, note: expect.stringMatching(/kept there.*can still be taken/) } });
  });

  it('the notice is sent again until it is heard', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Not expect.poll: it waits with the timers that are held here.
    const quiet = async () => { for (let i = 0; i < 50; i++) await new Promise(r => { setImmediate(r); }); };
    const until = async (done: () => boolean) => { const from = performance.now(); while (!done() && performance.now() - from < 20_000) await quiet(); };
    await changeFolder(deps, alice, FID, TERMS);
    const first = net.calls;
    const armed = vi.getTimerCount();
    vi.advanceTimersByTime(61_000);
    // Sent, not heard, and the next time is set.
    await until(() => net.calls > first && vi.getTimerCount() === armed);
    expect(net.calls).toBe(first + 1);
    net.reached = true;
    vi.advanceTimersByTime(6 * 60_000);
    await until(() => net.calls > first + 1);
    await quiet();
    expect(net.calls).toBe(first + 2);
    vi.advanceTimersByTime(60 * 60_000);
    await quiet();
    expect(net.calls).toBe(first + 2);
  });
});

describe('the files of all shared folders of one account', () => {
  const other = (n: number) => `other000000${n}`;
  /** Ten more picked folders of a hundred thousand files, nine of them shared. */
  async function many(): Promise<void> {
    net.reached = true;
    for (let n = 0; n < 10; n++) {
      const dir = path.join(root, `Big ${n}`);
      mkdirSync(dir);
      writeFileSync(path.join(dir, 'a.txt'), 'a');
      writeFileSync(path.join(deps.config.sharedFoldersDir!, `${other(n)}.json`), JSON.stringify({ id: other(n), path: dir, chosen_at: at }));
      holds.set(`Big ${n}`, 100_000);
    }
    for (let n = 0; n < 9; n++) expect(await changeFolder(deps, alice, other(n), TERMS)).toMatchObject({ ok: true });
  }

  it('a folder that fits is shared, one that would go over a million is not, and the answer says the limit', async () => {
    await many();
    expect(await folderShares(deps, alice)).toMatchObject({ ok: true, data: { shared_files: 900_000, file_limit: 1_000_000 } });
    expect(await changeFolder(deps, alice, other(9), TERMS)).toMatchObject({ ok: true, data: { folder: { state: 'shared' } } });
    expect(await changeFolder(deps, alice, FID, TERMS)).toMatchObject({ ok: false, status: 409, code: 'TOO_MANY_SHARED_FILES', message: expect.stringMatching(/at most 1000000 files.*1000001/) });
    // Room comes when another share ends; the words of a folder that is shared change as before.
    expect(await changeFolder(deps, alice, other(3), { ...TERMS, title: 'Harbour 3' })).toMatchObject({ ok: true, data: { folder: { title: 'Harbour 3' } } });
    await endFolder(deps, alice, other(9));
    expect(await changeFolder(deps, alice, FID, TERMS)).toMatchObject({ ok: true, data: { folder: { state: 'shared' } } });
  });

  it('an account over the limit keeps its folders and changes their terms', async () => {
    await many();
    holds.set('Harbour', 1);
    await changeFolder(deps, alice, other(9), { ...TERMS, share: undefined, title: 'Prepared' });
    const sys = (await st.getMemory(`system@${HOME}`, `home.folder.${other(0)}`))!;
    await st.setMemory({ ...sys, key: `home.folder.${other(9)}` });
    await st.setMemory({ ...sys, key: `home.folder.${FID}` });
    expect(await folderShares(deps, alice)).toMatchObject({ ok: true, data: { shared_files: 1_000_001 } });
    expect(await changeFolder(deps, alice, FID, { ...TERMS, title: 'Harbour 2' })).toMatchObject({ ok: true, data: { folder: { state: 'shared', title: 'Harbour 2' } } });
    expect(await cardsFor(deps)).toHaveLength(11);
  });
});

describe('the list of a folder', () => {
  it('leaves out a file whose time the list cannot say, and keeps the others', async () => {
    writeFileSync(path.join(folder, 'before 1970.txt'), 'x');
    const list = await walkFolder(folder);
    expect(list.files.map(f => f.p)).toEqual(['notes.txt']);
    expect(list.left_out).toMatchObject({ unreadable: 1 });
    expect(list.files.every(f => FileEntrySchema.safeParse(f).success)).toBe(true);
  });
});

describe('a piece of a file', () => {
  it('is as long as it was asked, and the whole rest when no length is said', async () => {
    net.reached = true;
    await changeFolder(deps, alice, FID, TERMS);
    expect(await cardsFor(deps)).toHaveLength(1);
    const s = statSync(path.join(folder, 'notes.txt'));
    const f: FileEntry = { p: 'notes.txt', s: s.size, m: Math.floor(s.mtimeMs) };
    const ask = async (more: string) => answerFolderAsk(deps, `${FOLDERS_PATH}/${FID}/files/${fileIdOf(FID, f.p)}?from=2&size=${f.s}&modified=${f.m}${more}`);
    const bytes = (out: Awaited<ReturnType<typeof ask>>) => (out.ok && 'bytes' in out ? out.bytes.toString() : out);
    expect(bytes(await ask('&length=3'))).toBe('rbo');
    expect(bytes(await ask(''))).toBe('rbour notes');
    expect(bytes(await ask('&length=9000'))).toBe('rbour notes');
    expect(await ask('&length=x')).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });
});
