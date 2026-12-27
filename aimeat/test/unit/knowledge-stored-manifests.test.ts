/**
 * @file test/unit/knowledge-stored-manifests.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Knowledge package manifests stored before the secaudit2026nov26 fixes, on a real SQLite
 *   store: the once-only step takes the inline entry values off their lines and keeps each value in an
 *   entry record (F4), a restore from the bin does the same, and a manifest counts as shared with an
 *   organism only while its author's account is an active member of it (F5, read time).
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial (secaudit2026nov26).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';
import { readStoredRecord } from '../../src/services/memory/record-read.js';
import { moveManifestEntryValuesOnce, MANIFEST_ENTRY_VALUES_STEP_KEY } from '../../src/services/knowledge-record/manifest-entry-values.js';
import { sharedKnowledgeFor } from '../../src/services/knowledge/shared.js';
import { restoreMemoryRecord } from '../../src/services/memory-bin/bin.js';
import { clearCache } from '../../src/services/cache.js';

const N = 'n';
const ORG = 'org-s1';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const AGENT = `claude#alice@${N}`;
const AUTHS: Record<string, { sub: string; owner: string; roles: string[]; scopes?: string[] }> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner'] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'] },
  carol: { sub: 'carol', owner: 'carol', roles: ['owner'] },
  dave: { sub: 'dave', owner: 'dave', roles: ['owner'] },
};

function rec(ownerGaii: string, key: string, value: unknown, visibility: MemoryRecord['visibility'], tags: string[] = []): MemoryRecord {
  const at = new Date().toISOString();
  return { key, ownerGaii, value, visibility, tags, ttlHours: null, version: 1, createdAt: at, updatedAt: at };
}

/** A manifest as a store holds it; `entries` and `sharing` given by the test. */
const manifest = (entries: unknown[], sharing: Record<string, unknown>) => ({
  type: 'knowledge-package', name: 'Field notes', version: '1.0.0', author: 'x', content_type: 'research',
  tags: ['notes'], language: 'en', synthesis: { level: 'original', description: 'notes' }, entries, sharing,
});

describe('knowledge manifests stored before secaudit2026nov26', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    // The shared-manifest scan is cached per process; each test has its own store.
    clearCache();
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, publishGate: 'off' };
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob', 'carol', 'dave']) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    }
    await storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now } as never);
    // bob and dave are active members of ORG; alice and carol are not.
    await storage.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: BOB, createdBy: BOB, owners: [BOB],
      admins: [BOB], members: [BOB], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as OrganismRecord);
    for (const [name, role] of [['bob', 'member'], ['dave', 'member']]) {
      await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now } as OrganismMembershipRecord);
    }
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const who = req.headers['x-test-as'] as string | undefined;
      if (who && AUTHS[who]) req.auth = AUTHS[who] as never;
      next();
    });
    app.use(knowledgeRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>(r => server.close(() => r()));
    storage.close();
  });

  const get = async (path: string, as: string): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${base}${path}`, { headers: { 'x-test-as': as } });
    return { status: res.status, body: await res.json() };
  };
  /** A raw memory read of the record by `as`, on the rule GET /v1/memory/:gaii/:key asks. */
  const rawRead = async (owner: string, key: string, as: string) => {
    const stored = await storage.getMemory(owner, key);
    if (!stored) return null;
    const auth = AUTHS[as];
    const decided = await readStoredRecord({ storage, config }, { auth, accessorGaii: `${as}@${N}`, hasReadWord: () => true }, stored);
    return decided.ok ? decided.record : null;
  };
  const lineValues = (value: unknown) => ((value as { entries: Array<Record<string, unknown>> }).entries).filter(e => 'value' in e).map(e => e.value);

  describe('F4: inline entry values on a stored manifest', () => {
    const KEY = 'packages/p1/manifest';
    const plant = async (owner = ALICE) => {
      await storage.setMemory(rec(owner, KEY, manifest([
        { key: 'packages/p1/kept', title: 'kept', visibility: 'private', value: { text: 'private words' } },
        { key: 'filled', title: 'filled', visibility: 'private', value: { text: 'only on the line' } },
        { key: 'packages/p1/gone', title: 'gone', visibility: 'public', value: { text: 'record was never written' } },
        { key: 'packages/p1/org', title: 'org', visibility: `organism:${ORG}`, value: { text: 'for the organism' } },
        { key: 'packages/p1/plain', title: 'plain', visibility: 'public' },
      ], { catalog_listed: true, allow_clone: true, toll_morsels: 0 }), 'public', ['knowledge-package', 'research']));
      await storage.setMemory(rec(owner, 'packages/p1/kept', { text: 'private words, edited' }, 'private', ['knowledge-entry']));
      await storage.setMemory(rec(owner, 'packages/p1/filled', {}, 'private', ['knowledge-entry']));
      await storage.setMemory(rec(owner, 'packages/p1/plain', { text: 'public' }, 'public', ['knowledge-entry']));
    };

    it('a raw read of a public manifest by another account returns no entry value after the step', async () => {
      await plant();
      // The planted state reproduces the leak: carol reads alice's private entry text raw.
      expect(lineValues((await rawRead(ALICE, KEY, 'carol'))!.value)).toContainEqual({ text: 'private words' });

      const out = await moveManifestEntryValuesOnce(storage, config);
      expect(out).toMatchObject({ ran: true, manifests: 1, moved: 4, filled: 1, created: 2, unplaced: 0 });
      const read = await rawRead(ALICE, KEY, 'carol');
      expect(read).not.toBeNull();
      expect(lineValues(read!.value)).toEqual([]);
      expect(JSON.stringify(read!.value)).not.toContain('private words');
      // The rest of the manifest is as it was.
      expect((read!.value as { entries: unknown[] }).entries).toHaveLength(5);
      expect((read!.value as { sharing: { catalog_listed: boolean } }).sharing.catalog_listed).toBe(true);
      expect(await storage.getMemory(`system@${N}`, MANIFEST_ENTRY_VALUES_STEP_KEY)).not.toBeNull();
    });

    it('keeps every value in an entry record at the entry\'s own visibility, and an edited record as it is', async () => {
      await plant();
      await moveManifestEntryValuesOnce(storage, config);
      expect((await storage.getMemory(ALICE, 'packages/p1/kept'))!.value).toEqual({ text: 'private words, edited' });
      const filled = (await storage.getMemory(ALICE, 'packages/p1/filled'))!;
      expect(filled.value).toEqual({ text: 'only on the line' });
      expect(filled.visibility).toBe('private');
      const gone = (await storage.getMemory(ALICE, 'packages/p1/gone'))!;
      expect(gone.value).toEqual({ text: 'record was never written' });
      expect(gone.visibility).toBe('public');
      expect(gone.tags).toContain('knowledge-entry');
      // An organism line's record is stored at 'owner' (entryRecordVisibility), never public.
      const org = (await storage.getMemory(ALICE, 'packages/p1/org'))!;
      expect(org.value).toEqual({ text: 'for the organism' });
      expect(org.visibility).toBe('owner');
      expect(await rawRead(ALICE, 'packages/p1/org', 'carol')).toBeNull();
    });

    it('runs once, and the owner still reads their whole manifest', async () => {
      await plant(AGENT);
      expect((await moveManifestEntryValuesOnce(storage, config)).ran).toBe(true);
      expect((await moveManifestEntryValuesOnce(storage, config)).ran).toBe(false);
      const own = await rawRead(AGENT, KEY, 'alice');
      expect(own).not.toBeNull();
      expect((own!.value as { name: string }).name).toBe('Field notes');
      const pkgRead = await get('/v1/knowledge/p1', 'alice');
      expect(pkgRead.status).toBe(200);
      expect(pkgRead.body.data.manifest.entries).toHaveLength(5);
    });

    it('leaves a data package manifest and another key alone', async () => {
      const data = { type: 'data-package', entries: [{ key: 'a', value: 1 }] };
      await storage.setMemory(rec(ALICE, 'packages/d1/manifest', data, 'public', ['data-package']));
      await storage.setMemory(rec(ALICE, 'packages/p2/notes', { entries: [{ key: 'a', value: 1 }] }, 'public', ['knowledge-package']));
      await moveManifestEntryValuesOnce(storage, config);
      expect((await storage.getMemory(ALICE, 'packages/d1/manifest'))!.value).toEqual(data);
      expect(lineValues((await storage.getMemory(ALICE, 'packages/p2/notes'))!.value)).toEqual([1]);
    });

    it('a manifest put back from the bin comes back without its entry values', async () => {
      await plant();
      await storage.deleteMemory(ALICE, KEY, ALICE);
      await moveManifestEntryValuesOnce(storage, config);
      const back = await restoreMemoryRecord({ storage, config }, { caller: ALICE, ownerName: 'alice', key: KEY, roles: ['owner'], ownerScope: true } as never);
      expect(back.ok).toBe(true);
      const read = await rawRead(ALICE, KEY, 'carol');
      expect(read).not.toBeNull();
      expect(lineValues(read!.value)).toEqual([]);
      expect((await storage.getMemory(ALICE, 'packages/p1/gone'))!.value).toEqual({ text: 'record was never written' });
    });
  });

  describe('F5: an organism audience counts only while the author is an active member', () => {
    const shared = (name: string) => manifest([
      { key: `packages/${name}/e1`, title: 'e1', visibility: `organism:${ORG}` },
    ], { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: `organism:${ORG}` });
    const plantShared = async (owner: string, id: string) => {
      await storage.setMemory(rec(owner, `packages/${id}/manifest`, shared(id), 'owner', ['knowledge-package', 'research']));
      await storage.setMemory(rec(owner, `packages/${id}/e1`, { text: `${id} entry` }, 'owner', ['knowledge-entry']));
    };
    const libraryOf = async (as: string) => (await sharedKnowledgeFor({ storage, config }, AUTHS[as], as)).map(m => m.key);

    it('a planted manifest naming an organism its author is not in is not listed for a member, nor opened', async () => {
      await plantShared(ALICE, 'planted');
      expect(await libraryOf('dave')).not.toContain('packages/planted/manifest');
      expect((await get('/v1/knowledge/planted', 'dave')).status).toBe(404);
      expect((await get('/v1/knowledge/planted/export', 'dave')).status).toBe(404);
    });

    it('an agent\'s planted manifest is judged by its owner\'s membership', async () => {
      await plantShared(AGENT, 'byagent');
      expect(await libraryOf('dave')).not.toContain('packages/byagent/manifest');
      expect((await get('/v1/knowledge/byagent', 'dave')).status).toBe(404);
    });

    it('a member\'s package shows to their organism, and stops showing when they leave', async () => {
      await plantShared(BOB, 'members');
      expect(await libraryOf('dave')).toContain('packages/members/manifest');
      expect((await get('/v1/knowledge/members', 'dave')).status).toBe(200);
      // bob leaves; the author still reads their own package, member or not.
      await storage.deleteMembership('m-bob');
      expect(await libraryOf('dave')).not.toContain('packages/members/manifest');
      expect((await get('/v1/knowledge/members', 'dave')).status).toBe(404);
      expect((await get('/v1/knowledge/members', 'bob')).status).toBe(200);
    });

    it('the organism package list leaves out a share whose author is not an active member', async () => {
      await plantShared(AGENT, 'consented');
      await storage.createConsent({
        id: 'c1', ownerGaii: AGENT, dataPattern: 'packages/consented/*', recipient: `organism.${ORG}`, purpose: 'x',
        scope: 'local', expires: null, status: 'active', grantedAt: new Date().toISOString(), revokedAt: null,
      } as never);
      const list = await get(`/v1/knowledge/organism/${ORG}`, 'dave');
      expect(list.status).toBe(200);
      expect(list.body.data.packages.map((p: { key: string }) => p.key)).not.toContain('packages/consented/manifest');
    });
  });
});
