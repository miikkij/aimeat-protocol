/**
 * @file test/unit/one-word-node-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records a node's services keep for an account, on a node whose id is one word
 *   (`localhost`): the accounts of that node have a service namespace as on every other node. A home
 *   computer's shared folder is taken in, found, told of and removed with the computer; a saved search
 *   is kept and ended; the export carries the records, and the erasure takes a shared matter with it.
 *   Everything runs once on an ordinary node id too, where nothing changes. An account of ANOTHER node
 *   with such an id has no service namespace here.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/one-word-node-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review, portion 90).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createFunctionCapability } from '../../src/services/ai-functions/ops.js';
import { functionRecords } from '../../src/services/ai-functions-record/store.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { FOLDERS_PATH, versionOf, type FileEntry } from '../../src/services/folder-share/contract.js';
import { sharedFolders, syncFolders } from '../../src/services/folder-share/lists.js';
import { homeComputers } from '../../src/services/home-link-record/store.js';
import { createMatter } from '../../src/services/matters/store.js';
import type { Matter } from '../../src/services/matters/types.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { measureExport } from '../../src/services/owner-export/parts.js';
import { recordPeerOrigin } from '../../src/services/peer/origin.js';
import { reuseFind, reuseUnwatch, reuseWatch, reuseWatches } from '../../src/services/reuse/service.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { homeUrlOf, setHomeTransport } from '../../src/utils/home-route.js';
import { hasServiceNamespace, ownerOfServiceNamespace, serviceNamespaceOf } from '../../src/utils/service-namespace.js';

const HC = 'hc_00112233445566cc';
const FID = 'abcdef123456';
const at = '2026-12-24T12:00:00.000Z';
const files: FileEntry[] = [{ p: 'harbour prices.csv', s: 10, m: 1000 }, { p: 'ferry.jpg', s: 10, m: 1000 }];
const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));

afterEach(() => { setThisNodeId(null); });

describe.each(['localhost', 'folder-hub'])('on a node with the id %s', (NODE) => {
  let st: SqliteStorage;
  let deps: { config: AimeatConfig; storage: SqliteStorage };
  let peer: PeerInfo;
  let off: () => void;
  const who = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, st);

  beforeEach(async () => {
    setThisNodeId(NODE);
    st = new SqliteStorage(':memory:');
    const keys = await generateKeyPair();
    await st.setNodeKey(keys.publicKey, keys.privateKey);
    for (const n of ['alice', 'bob']) {
      await st.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: at });
      await st.createGHII({ username: n, nodeId: NODE, ghii: `${n}@${NODE}`, displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    }
    deps = { storage: st, config: { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40050', reuseCatalogues: [], homeComputersEnabled: true, homeComputersFolders: true } };
    registerSessionAuth(st, deps.config);
    peer = { nodeId: 'laptop', url: homeUrlOf(HC), publicKey: 'k', status: 'active', addedAt: at, lastSeen: new Date().toISOString(), ...deriveTierFlags('home'), tier: 'home' } as PeerInfo;
    await st.saveFederationPeer(peer);
    await recordPeerOrigin(st, { nodeId: 'laptop', source: 'home-computer', by: `alice@${NODE}`, url: peer.url, publicKey: 'k', proof: 'signed-request', requestedAt: at, provenAt: at });
    await homeComputers(st).put(`alice@${NODE}`, HC, { id: HC, name: 'Laptop', node_id: 'laptop', approved_at: at });
    off = setHomeTransport(HC, async (r) => {
      const u = new URL(r.path, 'http://home.invalid');
      if (u.pathname === FOLDERS_PATH) {
        return json({ folders: [{ id: FID, title: 'Harbour', description: '', licence: 'CC-BY-4.0', audience: { kind: 'members' }, files: files.length, bytes: 20, version: versionOf(files), shared_at: at }] });
      }
      return json({ version: versionOf(files), files, next: null });
    });
  });
  afterEach(() => { off(); st.close(); });

  it('a shared folder is taken in, found by another person, told to their saved search, and gone with the computer', async () => {
    expect(await reuseWatch(deps, who('bob'), { q: 'harbour prices', where: ['here'] })).toMatchObject({ ok: true });
    await syncFolders(deps, peer);
    expect((await sharedFolders(deps)).map(r => [r.ownerGhii, r.card.title])).toEqual([[`alice@${NODE}`, 'Harbour']]);
    const found = await reuseFind(deps, who('bob'), { q: 'harbour', where: ['here'] });
    expect(found.ok && found.data.items.map(i => i.id)).toEqual([`folder:alice/${FID}`]);
    const told = async () => { const o = await reuseWatches(deps, who('bob')); return o.ok ? o.data.watches[0]?.told : null; };
    await expect.poll(told).toBe(1);

    const gone = await removePeer({ ...deps, peers: new Map([['laptop', peer]]) }, 'laptop', { emergency: true });
    expect(gone.ok).toBe(true);
    expect(await sharedFolders(deps)).toEqual([]);
    expect((await st.listAllMemory({ prefix: 'home.' })).items.map(r => r.key)).toEqual([]);

    const saved = await reuseWatches(deps, who('bob'));
    expect(await reuseUnwatch(deps, who('bob'), { watch: saved.ok ? saved.data.watches[0]!.id : '' })).toMatchObject({ ok: true });
  });

  it('an account saves an AI function of its own, and an account of another node does not', async () => {
    const make = (gaii: string) => createFunctionCapability({ storage: st, config: deps.config } as never, { gaii, isOperator: false } as never, { function: {
      name: 'shout', version: '1.0.0', title: 'Shout', summary: 'In capitals', prompt: 'Write {{text}} in capitals.',
      input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } } },
    } }, 'active');
    expect(await make(`alice@${NODE}`)).toMatchObject({ ok: true });
    expect((await functionRecords(st).list(`alice@${NODE}`)).map(r => r.value.name)).toEqual(['shout']);
    expect(await make('alice@another-node')).toMatchObject({ ok: false, code: 'FUNCTION_OWNER_NOT_LOCAL' });
  });

  it('the export counts the records, and the erasure of an account takes the matters it started', async () => {
    const [alice, bob] = [`alice@${NODE}`, `bob@${NODE}`];
    const matter = {
      id: 'mt_abcdefghijklmnopqrst', title: 'The harbour rent', state: 'open', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      people: [{ ghii: alice, name: 'alice', state: 'joined' }, { ghii: bob, name: 'bob', state: 'invited' }], points: [],
    } as unknown as Matter;
    const before = (await measureExport(st, { ghii: alice, agents: [] } as never)).memories.count;
    await createMatter({ storage: st, config: deps.config } as never, matter, '');
    expect((await measureExport(st, { ghii: alice, agents: [] } as never)).memories.count).toBe(before + 2);
    expect(await st.countMemory([`svc:${bob}`])).toBe(1);
    await eraseOwner(st, NODE, 'alice', deps.config);
    expect([await st.countMemory([`svc:${alice}`]), await st.countMemory([`svc:${bob}`])]).toEqual([0, 0]);
  }, 60_000);
});

describe('the name of a service namespace', () => {
  it('is there for this node\'s own accounts, and not for a visitor whose node has a one-word id', () => {
    setThisNodeId('localhost');
    expect(serviceNamespaceOf('alice@localhost')).toBe('svc:alice@localhost');
    expect(ownerOfServiceNamespace('svc:alice@localhost')).toBe('alice@localhost');
    for (const bad of ['claude#alice@localhost', 'eco:app#alice@localhost', 'alice', 'alice@otherhost', '@localhost', 'Alice@localhost']) {
      expect(hasServiceNamespace(bad)).toBe(false);
      expect(() => serviceNamespaceOf(bad)).toThrow();
    }
    setThisNodeId('folder-hub');
    expect(hasServiceNamespace('alice@localhost')).toBe(false);
    expect(ownerOfServiceNamespace('svc:alice@localhost')).toBeNull();
    expect(hasServiceNamespace('alice@folder-hub')).toBe(true);
    expect(hasServiceNamespace('bob@another-node')).toBe(true);
  });
});
