/**
 * @file test/unit/reuse-import-folder-audience.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A file of a folder shared from a person's own computer goes into a project of an organism
 *   the folder is shared with. The audience was checked before the file was fetched, and after the fetch
 *   only the licence was read again, so a file whose sharer took that organism out of the audience while
 *   it was on its way still reached the organism's workspace (security review portion 70, F-d8c66553dd).
 *   The world is the one of test/unit/folder-share.test.ts: a real folder on the disk, the home
 *   computer's storage and the joined AIMEAT's storage, the signed requests checked by both ends' code.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/reuse-import-folder-audience.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-29 — A folder's table and file on a page that anyone with the link opens (security review portion 92, B-3).
 *   v1.1.0 — 2026-12-29 — The space for material: a refused import of a folder's file makes none (security review portion 90).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-d8c66553dd).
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
import { grantWorkspaceRole } from '../../src/services/place/roles.js';
import { listSuggestions } from '../../src/services/workspace/operations/suggestions.js';
import { listReceipts } from '../../src/services/reuse/receipts.js';
import { reuseImport } from '../../src/services/reuse/service.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { createPublicCollectors } from '../../src/services/workspace/operations/public-collectors.js';
import { readShareMetaOf, setWorkspaceShareOp } from '../../src/services/workspace/share.js';
import type { OrganismMembershipRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { homeUrlOf, setHomeTransport } from '../../src/utils/home-route.js';

const ONLINE = 'folder-aud-online';
const HOME = 'folder-aud-home';
const HC = 'hc_00112233445566bb';
const FID = 'abcdef654321';
const ORG = 'org-club';
const OTHER_ORG = 'org-other';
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
  const root = mkdtempSync(path.join(tmpdir(), 'aimeat-folder-aud-'));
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
  // Alice shares with both organisms; bob is a member of both.
  await organism(ORG, ['bob', 'alice']);
  await organism(OTHER_ORG, ['bob', 'alice', 'carol']);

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
  await home.setMemory({ key: 'federation.memberships', ownerGaii: `alice@${HOME}`, value: { nodes: { [ONLINE]: { organisms: [{ id: ORG, name: 'Club' }, { id: OTHER_ORG, name: 'Other' }], updated_at: at } } } as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });

  const homeDeps = { config: homeConfig, storage: home };
  const hook: { during?: (path: string) => Promise<void> } = {};
  const off = setHomeTransport(HC, async (r) => {
    await hook.during?.(r.path);
    const checked = await folderRequestRefusal({ ...homeDeps, peers: homePeers }, Object.fromEntries(r.headers), r.path, 'joined');
    const out = checked.ok ? await answerFolderAsk(homeDeps, r.path) : checked;
    if (!out.ok) return new Response(JSON.stringify({ ok: false, error: { code: out.code, message: out.message } }), { status: out.status });
    return 'bytes' in out ? new Response(new Uint8Array(out.bytes)) : new Response(JSON.stringify({ ok: true, data: out.json }));
  });
  const deps = { config, storage: online };
  const alice = signedIn(home, HOME, 'alice', ['owner', 'operator']);
  return {
    deps, homeDeps, hook, alice,
    who: (n: string) => signedIn(online, ONLINE, n),
    share: async (visibility: string) => {
      const out = await changeFolder(homeDeps, alice, FID, { title: 'Harbour prices', description: 'Rents of the harbour city', license: 'CC-BY-4.0', visibility, share: true });
      if (!out.ok) throw new Error(`${out.code} ${out.message}`);
      await syncFolders(deps, computer);
    },
    sync: () => syncFolders(deps, computer),
    end: () => { off(); stopFolderWatch(HOME); online.close(); home.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

type World = Awaited<ReturnType<typeof makeWorld>>;
let w: World;
beforeEach(async () => { w = await makeWorld(); });
afterEach(() => { w.end(); });

const ITEM = `folder:alice/${FID}`;
const into = (org: string, file: string) => reuseImport(w.deps, w.who('bob'), { id: ITEM, organism_id: org, ws: `ws-${org}`, purpose: 'City newsletter', file });
/** Do this once, while the file is on its way. */
const duringTheFile = (act: () => Promise<unknown>) => {
  w.hook.during = async (p) => { if (/\/files\/[0-9a-f]{16}/.test(p)) { delete w.hook.during; await act(); } };
};
/** What the other organism's workspace and bob's account hold of the folder. */
const inOther = async () => ({
  documents: (await w.deps.storage.listAllMemory({ prefix: `organism.${OTHER_ORG}.w.ws-${OTHER_ORG}.shared.materials.`, limit: 100 })).items.length,
  files: (await w.deps.storage.listStorageFiles(`bob@${ONLINE}`)).filter(f => f.workspaceRef === `${OTHER_ORG}/ws-${OTHER_ORG}`).length,
  receipts: (await listReceipts(w.deps.storage, `bob@${ONLINE}`)).length,
});

describe('a folder whose audience narrows while its file is fetched', () => {
  it.each(['notes.txt', 'prices.csv'])('writes nothing of %s into the organism that was taken out', async (file) => {
    await w.share(`organism:${ORG},organism:${OTHER_ORG}`);
    duringTheFile(async () => { await changeFolder(w.homeDeps, w.alice, FID, { visibility: `organism:${ORG}` }); await w.sync(); });
    expect(await into(OTHER_ORG, file)).toMatchObject({ ok: false, code: 'CHANGED_MEANWHILE' });
    expect(await inOther()).toEqual({ documents: 0, files: 0, receipts: 0 });
  });

  it('still brings the file into an organism that stays in the audience', async () => {
    await w.share(`organism:${ORG},organism:${OTHER_ORG}`);
    duringTheFile(async () => { await changeFolder(w.homeDeps, w.alice, FID, { visibility: `organism:${OTHER_ORG}` }); await w.sync(); });
    expect(await into(OTHER_ORG, 'notes.txt')).toMatchObject({ ok: true, data: { readers: `organism:${OTHER_ORG}` } });
    const after = await inOther();
    expect([after.files, after.receipts]).toEqual([1, 1]);
  });

  it('brings it in when nothing changed', async () => {
    await w.share(`organism:${ORG},organism:${OTHER_ORG}`);
    expect(await into(OTHER_ORG, 'prices.csv')).toMatchObject({ ok: true, data: { rows: 2 } });
    expect((await inOther()).receipts).toBe(1);
  });
});

describe('a file of a shared folder brought into a workspace', () => {
  const share = (body: Record<string, unknown>) => setWorkspaceShareOp(w.deps, { sub: `bob@${ONLINE}`, owner: 'bob' }, { orgId: OTHER_ORG, ws: `ws-${OTHER_ORG}`, body });
  /** The pages as the public viewer hands them to a visitor with no account. */
  const asVisitor = async (): Promise<string> => {
    const found = await createPublicCollectors(w.deps.storage, w.deps.config).collectPublicDocs(OTHER_ORG, `ws-${OTHER_ORG}`, await readShareMetaOf(w.deps.storage, w.deps.config, OTHER_ORG, `ws-${OTHER_ORG}`));
    return JSON.stringify(await found.release(readerFor(w.deps, undefined)));
  };
  const address = `/v1/pub/${encodeURIComponent(`bob@${ONLINE}`)}/materials/`;

  it('that anyone with the link opens has no rows, no description and no address of the file', async () => {
    await w.share('members');
    expect(await share({ public: true, access: 'open' })).toMatchObject({ ok: true });
    for (const file of ['prices.csv', 'notes.txt']) expect(await into(OTHER_ORG, file)).toMatchObject({ ok: true, data: { document: { published: true } } });
    const pages = await asVisitor();
    for (const part of ['prices.csv', 'notes.txt', 'CC-BY-4.0', 'aimeat_storage_download']) expect(pages).toContain(part);
    for (const part of ['Turku', 'Rents of the harbour city', address]) expect(pages).not.toContain(part);
  });

  it('that only the organism reads has them all, and opening it names both pages', async () => {
    await w.share('members');
    for (const file of ['prices.csv', 'notes.txt']) expect(await into(OTHER_ORG, file)).toMatchObject({ ok: true });
    const told = await share({ public: true, access: 'open' });
    expect(told).toMatchObject({ ok: true, data: { imported_count: 2 } });
    const pages = await asVisitor();
    for (const part of ['Turku', 'Rents of the harbour city', address]) expect(pages).toContain(part);
  });
});

describe('the space for material in the workspace', () => {
  const spaces = async () => ((await w.deps.storage.getMemory(`bob@${ONLINE}`, `organism.${OTHER_ORG}.w.ws-${OTHER_ORG}.meta.manifest`))!.value as { objectTypes: unknown[] }).objectTypes;
  /** Carol is a contributor: a new space of hers waits for bob's approval. */
  const asCarol = async (over: Record<string, unknown>) => {
    await grantWorkspaceRole(w.deps.storage, w.deps.config, { creatorGhii: `bob@${ONLINE}`, orgId: OTHER_ORG, ws: `ws-${OTHER_ORG}`, grantee: `carol@${ONLINE}`, role: 'contributor', source: 'grant', grantedBy: `bob@${ONLINE}` });
    return reuseImport(w.deps, w.who('carol'), { id: ITEM, organism_id: OTHER_ORG, ws: `ws-${OTHER_ORG}`, purpose: 'City newsletter', file: 'notes.txt', ...over } as never);
  };
  const waiting = async () => {
    const out = await listSuggestions(w.deps, { principal: `bob@${ONLINE}`, owner: 'bob', roles: ['owner'], scopes: [] }, { orgId: OTHER_ORG, ws: `ws-${OTHER_ORG}` });
    if (!('suggestions' in out)) throw new Error(JSON.stringify(out));
    return out.suggestions.length;
  };

  // What bob, who may read the folder in both organisms, and carol, who is in one of them, are told.
  const REFUSED: Array<[string, () => Promise<unknown> | void, Record<string, unknown>, string, string]> = [
    ['a file the folder does not have', () => undefined, { file: 'nothing.csv' }, 'NOT_FOUND', 'NOT_FOUND'],
    ['a folder that is not shared', () => undefined, { id: 'folder:alice/abcdef000000' }, 'NOT_FOUND', 'NOT_FOUND'],
    ['a folder of another organism', () => w.share(`organism:${ORG}`), {}, 'NOT_OPEN_TO_PROJECT', 'NOT_FOUND'],
    ['a use the licence does not give', () => changeFolder(w.homeDeps, w.alice, FID, { license: 'CC-BY-NC-4.0' }).then(() => w.sync()), { uses: ['commercial'] }, 'LICENCE_FORBIDS', 'LICENCE_FORBIDS'],
    ['a file larger than a project takes', () => { w.deps.config.storageMaxFileSizeMb = 0; }, {}, 'FILE_TOO_LARGE', 'FILE_TOO_LARGE'],
  ];

  it.each(REFUSED)('is not made by an import of %s, and nobody is asked to approve it', async (_what, arrange, over, toBob, toCarol) => {
    await w.share(`organism:${OTHER_ORG}`);
    await arrange();
    expect(await reuseImport(w.deps, w.who('bob'), { id: ITEM, organism_id: OTHER_ORG, ws: `ws-${OTHER_ORG}`, purpose: 'City newsletter', file: 'notes.txt', ...over } as never)).toMatchObject({ ok: false, code: toBob });
    expect(await spaces()).toEqual([]);
    expect(await asCarol(over)).toMatchObject({ ok: false, code: toCarol });
    expect(await waiting()).toBe(0);
  });

  it.each(['notes.txt', 'prices.csv'])('is not made when %s does not arrive', async (file) => {
    await w.share(`organism:${OTHER_ORG}`);
    w.hook.during = async (p) => { if (/\/files\/[0-9a-f]{16}/.test(p)) throw new Error('the computer went away'); };
    expect(await into(OTHER_ORG, file)).toMatchObject({ ok: false });
    expect(await spaces()).toEqual([]);
    expect(await inOther()).toEqual({ documents: 0, files: 0, receipts: 0 });
  });

  it.each(['notes.txt', 'prices.csv'])('is made in the same call when %s comes in, and used the next time', async (file) => {
    await w.share(`organism:${OTHER_ORG}`);
    const bring = (space?: string) => reuseImport(w.deps, w.who('bob'), { id: ITEM, organism_id: OTHER_ORG, ws: `ws-${OTHER_ORG}`, purpose: 'City newsletter', file, ...(space ? { space } : {}) });
    expect(await bring('Sources')).toMatchObject({ ok: true, data: { document: { space: 'Sources', published: true } } });
    expect(await bring()).toMatchObject({ ok: true, data: { document: { space: 'Sources' } } });
    expect(await spaces()).toMatchObject([{ name: 'Sources', namespace: 'shared.materials' }]);
  });

  it('is asked for before the file is fetched when somebody has to approve it, and nothing is imported yet', async () => {
    await w.share(`organism:${OTHER_ORG}`);
    let fetched = 0;
    w.hook.during = async (p) => { if (/\/files\/[0-9a-f]{16}/.test(p)) fetched++; };
    expect(await asCarol({})).toMatchObject({ ok: false, code: 'SPACE_WAITS_FOR_APPROVAL' });
    expect([await waiting(), fetched]).toEqual([1, 0]);
    expect((await w.deps.storage.listStorageFiles(`carol@${ONLINE}`))).toEqual([]);
  });
});
