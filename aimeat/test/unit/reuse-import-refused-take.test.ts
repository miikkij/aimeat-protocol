/**
 * @file test/unit/reuse-import-refused-take.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A file of a shared folder is brought into a project, and the take that writes its receipt is
 *   refused after the import wrote the copy: here the sharer changed the licence between the copy and the
 *   take. The import left the copy on the importer's account, readable to the organism, with no document
 *   and no receipt (security review U5, decision 7, hint u008). Now it removes what it made new: the
 *   stored file, the data product's definition and its package; and never what an earlier import made.
 *   The world is the one of test/unit/reuse-import-folder-audience.test.ts.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/reuse-import-refused-take.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U5, decision 7).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateKeyPair as joseKeys } from 'jose';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { changeFolder, stopFolderWatch } from '../../src/services/folder-share/home.js';
import { syncFolders } from '../../src/services/folder-share/lists.js';
import { initSharedFileKeys } from '../../src/services/folder-share/transfer.js';
import { answerFolderAsk, folderRequestRefusal } from '../../src/services/folder-share/wire.js';
import { homeComputers } from '../../src/services/home-link-record/store.js';
import { recordPeerOrigin } from '../../src/services/peer/origin.js';
import { readAllRows } from '../../src/services/datapackage/store.js';
import { listReceipts } from '../../src/services/reuse/receipts.js';
import { reuseImport } from '../../src/services/reuse/service.js';
import type { OrganismMembershipRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { homeUrlOf, setHomeTransport } from '../../src/utils/home-route.js';

const ONLINE = 'folder-take-online';
const HOME = 'folder-take-home';
const HC = 'hc_00112233445566cc';
const FID = 'abcdef654322';
const ORG = 'org-club';
const BOB = `bob@${ONLINE}`;
// Before the share: an account made after a record was issued does not take it over (ownerRefuses).
const at = '2026-12-20T12:00:00.000Z';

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
  const root = mkdtempSync(path.join(tmpdir(), 'aimeat-folder-take-'));
  const folder = path.join(root, 'Harbour');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'prices.csv'), 'city,year,rent\nTurku,2025,14.2\nOulu,2025,12.1\n');
  writeFileSync(path.join(folder, 'notes.txt'), 'Harbour notes');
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
  for (const n of ['alice', 'bob']) await person(online, ONLINE, n);
  await person(home, HOME, 'alice', ['owner', 'operator']);

  await online.createOrganism({
    id: ORG, name: ORG, description: 'x', type: 'project', interests: [], creatorGhii: 'bob', createdBy: 'bob', owners: ['bob'], admins: [], members: ['bob', 'alice'], agentGaiis: [],
    boardId: `b-${ORG}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
  } as unknown as OrganismRecord);
  for (const m of ['bob', 'alice']) await online.createMembership({ id: `m-${ORG}-${m}`, organismId: ORG, ghii: m, role: m === 'bob' ? 'creator' : 'member', status: 'active', joinedAt: at } as OrganismMembershipRecord);
  const rec = (key: string, value: unknown) => online.setMemory({ key, ownerGaii: BOB, value: value as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  await rec(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: `ws-${ORG}`, name: 'W', createdAt: at, createdBy: 'bob' }] });
  await rec(`organism.${ORG}.w.ws-${ORG}.meta.manifest`, { manifestVersion: '1', name: 'W', kind: 'project', objectTypes: [] });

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
  await home.setMemory({ key: 'home.link', ownerGaii: `system@${HOME}`, value: { try_id: 't1', state: 'joined', url: 'http://127.0.0.1:9', node_id: ONLINE, public_key: onlineKeys.publicKey, name: 'Laptop', asked_at: at, id: HC, account: `alice@${ONLINE}`, joined_at: at } as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  await home.setMemory({ key: 'federation.memberships', ownerGaii: `alice@${HOME}`, value: { nodes: { [ONLINE]: { organisms: [{ id: ORG, name: 'Club' }], updated_at: at } } } as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });

  const homeDeps = { config: homeConfig, storage: home };
  const off = setHomeTransport(HC, async (r) => {
    const checked = await folderRequestRefusal({ ...homeDeps, peers: homePeers }, Object.fromEntries(r.headers), r.path, 'joined');
    const out = checked.ok ? await answerFolderAsk(homeDeps, r.path) : checked;
    if (!out.ok) return new Response(JSON.stringify({ ok: false, error: { code: out.code, message: out.message } }), { status: out.status });
    return 'bytes' in out ? new Response(new Uint8Array(out.bytes)) : new Response(JSON.stringify({ ok: true, data: out.json }));
  });
  const alice = signedIn(home, HOME, 'alice', ['owner', 'operator']);
  const sync = () => syncFolders({ config, storage: online }, computer);
  // Runs `act` once, right after the next stored file of the online node is written: the moment between
  // the import's copy and its take.
  const afterNextFile: { act?: () => Promise<void> } = {};
  const createStorageFile = online.createStorageFile.bind(online);
  online.createStorageFile = (async (record: Parameters<typeof createStorageFile>[0]) => {
    const out = await createStorageFile(record);
    const act = afterNextFile.act;
    if (act) { delete afterNextFile.act; await act(); }
    return out;
  }) as typeof online.createStorageFile;
  return {
    deps: { config, storage: online }, homeDeps, alice, sync, afterNextFile, folder,
    share: async () => {
      const out = await changeFolder(homeDeps, alice, FID, { title: 'Harbour prices', description: 'Rents of the harbour city', license: 'CC-BY-4.0', visibility: `organism:${ORG}`, share: true });
      if (!out.ok) throw new Error(`${out.code} ${out.message}`);
      await sync();
    },
    end: () => { off(); stopFolderWatch(HOME); online.close(); home.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

type World = Awaited<ReturnType<typeof makeWorld>>;
let w: World;
beforeEach(async () => { w = await makeWorld(); await w.share(); });
afterEach(() => { w.end(); });

const ITEM = `folder:alice/${FID}`;
const bob = () => callerFromAuth({ sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] }, ONLINE, w.deps.storage);
const into = (file: string) => reuseImport(w.deps, bob(), { id: ITEM, organism_id: ORG, ws: `ws-${ORG}`, purpose: 'City newsletter', uses: ['commercial'], file });
/** The licence turns to one that does not give the asked use, once the next file of the copy is stored. */
const licenceChangesAfterTheCopy = () => {
  w.afterNextFile.act = async () => {
    const out = await changeFolder(w.homeDeps, w.alice, FID, { license: 'CC-BY-NC-4.0' });
    if (!out.ok) throw new Error(`${out.code} ${out.message}`);
    await w.sync();
  };
};
/**
 * Everything bob's account holds: its memory keys and its stored files, and his receipts. The workspace's
 * list of spaces (meta.structure) is left out: the import adds its materials space there before it reads
 * the terms, also for an import refused before any copy, and the space is the workspace's, not the copy's.
 */
const held = async () => ({
  memory: (await w.deps.storage.listMemoryMeta(BOB)).map(m => m.key).filter(k => k !== `organism.${ORG}.meta.structure`).sort(),
  files: (await w.deps.storage.listStorageFiles(BOB)).map(f => f.key).sort(),
  receipts: (await listReceipts(w.deps.storage, BOB)).length,
});

describe('a take refused after the import wrote its copy', () => {
  it.each(['notes.txt', 'prices.csv'])('leaves nothing of %s on the importer\'s account', async (file) => {
    const before = await held();
    licenceChangesAfterTheCopy();
    expect(await into(file)).toMatchObject({ ok: false, code: 'LICENCE_FORBIDS' });
    expect(w.afterNextFile.act).toBeUndefined();
    expect(await held()).toEqual(before);
  });

  it.each(['notes.txt', 'prices.csv'])('keeps what an earlier import of %s made', async (file) => {
    expect(await into(file)).toMatchObject({ ok: true });
    const earlier = await held();
    const product = earlier.memory.filter(k => k.startsWith('dataproducts.'));
    licenceChangesAfterTheCopy();
    expect(await into(file)).toMatchObject({ ok: false, code: 'LICENCE_FORBIDS' });
    const after = await held();
    // The earlier import's copy, product, package and receipt stay; the earlier document is a key too.
    expect(after.files).toEqual(earlier.files);
    expect(after.memory.filter(k => k.startsWith('dataproducts.'))).toEqual(product);
    expect(after.receipts).toBe(1);
    if (file === 'prices.csv') expect(after.files.some(k => k.endsWith('/latest.json'))).toBe(true);
  });

  it('puts back the bytes and the record of the file an earlier import stored', async () => {
    expect(await into('notes.txt')).toMatchObject({ ok: true });
    const [stored] = await w.deps.storage.listStorageFiles(BOB);
    const earlier = (await w.deps.storage.getStorageFile(BOB, stored!.key))!;
    // The file on the computer changes, and its next import is refused after it wrote the new bytes.
    writeFileSync(path.join(w.folder, 'notes.txt'), 'Harbour notes, the second version');
    // The computer's list of the folder is held in its process; a watch would read it again on the change.
    stopFolderWatch(HOME);
    await w.sync();
    licenceChangesAfterTheCopy();
    expect(await into('notes.txt')).toMatchObject({ ok: false, code: 'LICENCE_FORBIDS' });
    const now = (await w.deps.storage.getStorageFile(BOB, stored!.key))!;
    expect(now.data.toString('utf8')).toBe('Harbour notes');
    const facts = ({ mimeType, size, visibility, workspaceRef, tags, createdAt, aiProvenanceId }: typeof now) => ({ mimeType, size, visibility, workspaceRef, tags, createdAt, aiProvenanceId });
    expect(facts(now)).toEqual(facts(earlier));
  });

  it('moves the package back to the version an earlier import made, and removes the refused one', async () => {
    const first = await into('prices.csv');
    expect(first).toMatchObject({ ok: true, data: { rows: 2 } });
    const ref = (first as { data: { package: string } }).data.package;
    const name = ref.split('/').pop()!;
    const earlier = (await held()).files;
    const pointer = async () => JSON.parse((await w.deps.storage.getStorageFile(BOB, `datapkg/${name}/latest.json`))!.data.toString('utf8')) as { contentHash: string };
    const before = (await pointer()).contentHash;
    const record = async (key: string) => (await w.deps.storage.getMemory(BOB, key))?.value as Record<string, unknown>;
    const runFacts = async () => { const p = await record(`dataproducts.${name}`); return { lastRun: p.lastRun, sourceShapes: p.sourceShapes }; };
    const recordedVersions = async () => Object.keys((await record(`datapkg-audience.${name}`)).versions as object).sort();
    const [productBefore, versionsBefore] = [await runFacts(), await recordedVersions()];
    expect(productBefore.lastRun).toBeTruthy();
    // The table on the computer changes, and its next import is refused after the run published it.
    writeFileSync(path.join(w.folder, 'prices.csv'), 'city,year,rent\nTurku,2025,14.2\nOulu,2025,12.1\nVaasa,2025,11.0\n');
    stopFolderWatch(HOME);
    await w.sync();
    licenceChangesAfterTheCopy();
    expect(await into('prices.csv')).toMatchObject({ ok: false, code: 'LICENCE_FORBIDS' });
    expect((await pointer()).contentHash).toBe(before);
    // The refused version's files are gone; the earlier ones are what they were.
    expect((await held()).files.filter(k => k !== `datapkg/${name}/latest.json`)).toEqual(earlier.filter(k => k !== `datapkg/${name}/latest.json`));
    // A member of the organism reads the earlier rows.
    const alice = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, ONLINE, w.deps.storage);
    const rows = await readAllRows(w.deps, ref, ONLINE, 'table', alice.auth);
    expect(rows?.rows.map(r => r.city)).toEqual(['Turku', 'Oulu']);
    // The product says the earlier run again, and the audience record names no deleted version.
    expect(await runFacts()).toEqual(productBefore);
    expect(await recordedVersions()).toEqual(versionsBefore);
  });

  it('use kept: with the licence unchanged the file comes in with its receipt', async () => {
    expect(await into('prices.csv')).toMatchObject({ ok: true, data: { rows: 2 } });
    expect((await held()).receipts).toBe(1);
  });
});
