/**
 * @file test/unit/folder-share-other-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shared folders of a home computer that leaves an AIMEAT and joins it again
 *   (services/folder-share/home.ts): the same account keeps its shares with the same date, and for
 *   another account the words stay prepared until the person shares the folder again. A record made
 *   before the account was kept takes the one of the link when it is first read. The folder is a real
 *   one on the disk and the storage a real SQLite one; the joined AIMEAT is a stand-in.
 * @usage cd aimeat && pnpm exec vitest run test/unit/folder-share-other-account.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, G-4).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/peer-fetch.js', () => ({ peerFetch: async () => ({ ok: true, status: 200, data: {} }) }));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { FOLDERS_PATH } from '../../src/services/folder-share/contract.js';
import { cardsFor, changeFolder, folderShares, startFolderWatch, stopFolderWatch } from '../../src/services/folder-share/home.js';
import { answerFolderAsk } from '../../src/services/folder-share/wire.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const HOME = 'rejoin-home';
const HUB = 'rejoin-hub';
const FID = 'abcdef123456';
const at = '2026-12-24T12:00:00.000Z';
const TERMS = { title: 'Harbour', license: 'CC-BY-4.0', visibility: 'members', share: true };

let root: string;
let folder: string;
let st: SqliteStorage;
let deps: { config: AimeatConfig; storage: SqliteStorage };
let alice: ReturnType<typeof callerFromAuth>;
let joins = 0;

const put = (key: string, value: unknown) => st.setMemory({ key, ownerGaii: `system@${HOME}`, value: value as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
/** The link record as a new join, a reconnect or a leave writes it. */
const link = (account: string, state = 'joined', node = HUB) => put('home.link', {
  try_id: `t${++joins}`, state, url: 'http://127.0.0.1:9', node_id: node, public_key: 'pk', name: 'Laptop', asked_at: at, id: 'hc_00112233445566cc', account, joined_at: new Date().toISOString(),
});
const kept = async () => (await st.getMemory(`system@${HOME}`, `home.folder.${FID}`))?.value as Record<string, unknown>;
const view = async () => {
  const out = await folderShares(deps, alice);
  return out.ok ? (out.data.folders as Array<Record<string, unknown>>)[0]! : {};
};

beforeEach(async () => {
  setThisNodeId(HOME);
  root = mkdtempSync(path.join(tmpdir(), 'aimeat-folder-rejoin-'));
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
  deps = { storage: st, config: { ...loadConfig().config, nodeId: HOME, baseUrl: 'http://localhost:40999', sharedFoldersDir: chosen, sqlitePath: ':memory:' } };
  alice = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner', 'operator'], scopes: [] }, HOME, st);
  await link(`alice@${HUB}`);
  expect(await changeFolder(deps, alice, FID, TERMS)).toMatchObject({ ok: true, data: { folder: { state: 'shared' } } });
});
afterEach(() => { stopFolderWatch(HOME); st.close(); rmSync(root, { recursive: true, force: true }); });

describe('a computer that joins the same AIMEAT again', () => {
  it('under another account shares nothing there until the person shares the folder', async () => {
    await link(`alice@${HUB}`, 'ended');
    await link(`bob@${HUB}`);
    expect(await cardsFor(deps)).toEqual([]);
    expect(await answerFolderAsk(deps, `${FOLDERS_PATH}/${FID}/files?from=0`)).toMatchObject({ ok: false, code: 'NOT_SHARED' });
    // The words are there, prepared, and the first share is the person's own act.
    expect(await view()).toMatchObject({ state: 'chosen', title: 'Harbour', license: 'CC-BY-4.0', shared_at: null });
    const agent = callerFromAuth({ sub: `bot#alice@${HOME}`, owner: 'alice', roles: ['agent', 'operator'], scopes: ['*'] }, HOME, st);
    expect(await changeFolder(deps, agent, FID, TERMS)).toMatchObject({ ok: false });
    expect(await cardsFor(deps)).toEqual([]);
    expect(await changeFolder(deps, alice, FID, { share: true })).toMatchObject({ ok: true, data: { folder: { state: 'shared' } } });
    expect(await cardsFor(deps)).toHaveLength(1);
    // And from now on it is this account's share, not the earlier one's.
    await link(`alice@${HUB}`);
    expect(await cardsFor(deps)).toEqual([]);
  });

  it('under the same account shares its folder there again with the same date', async () => {
    const [before] = await cardsFor(deps);
    await link(`alice@${HUB}`, 'ended');
    expect(await cardsFor(deps)).toEqual([]);
    await link(`alice@${HUB}`);
    expect(await cardsFor(deps)).toEqual([before]);
  });

  it('a restart, a reconnect and new terms keep the folder shared with the same date', async () => {
    const [before] = await cardsFor(deps);
    stopFolderWatch(HOME);
    await startFolderWatch(deps);
    await link(`alice@${HUB}`);
    expect(await cardsFor(deps)).toEqual([before]);
    await changeFolder(deps, alice, FID, { ...TERMS, title: 'Harbour 2' });
    await changeFolder(deps, alice, FID, { description: 'More words' });
    expect(await cardsFor(deps)).toEqual([{ ...before, title: 'Harbour 2', description: 'More words' }]);
  });
});

describe('a record made before the account was kept', () => {
  beforeEach(async () => {
    const { account, ...old } = await kept();
    void account;
    await put(`home.folder.${FID}`, old);
  });

  it('stays shared under the account that is joined, and is not another account\'s after a new join', async () => {
    const { shared_at } = await kept();
    stopFolderWatch(HOME);
    // The first start of the new version reads it.
    await startFolderWatch(deps);
    expect(await cardsFor(deps)).toMatchObject([{ id: FID, shared_at }]);
    expect(await kept()).toMatchObject({ account: `alice@${HUB}`, shared_at });
    await link(`bob@${HUB}`);
    expect(await cardsFor(deps)).toEqual([]);
  });

  it('takes the account of the link that ended last, when nothing is joined at the first start', async () => {
    await link(`alice@${HUB}`, 'ended');
    stopFolderWatch(HOME);
    await startFolderWatch(deps);
    await link(`bob@${HUB}`);
    expect(await cardsFor(deps)).toEqual([]);
    await link(`alice@${HUB}`);
    expect(await cardsFor(deps)).toHaveLength(1);
  });

  it('is read while its folder cannot be reached', async () => {
    rmSync(folder, { recursive: true });
    stopFolderWatch(HOME);
    await startFolderWatch(deps);
    await link(`bob@${HUB}`);
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'notes.txt'), 'Harbour notes');
    expect(await cardsFor(deps)).toEqual([]);
  });
});
