/**
 * @file test/unit/knowledge-clone-links.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The clone, the export and the links of a knowledge package, on a real SQLite store
 *   behind the knowledge router (security review 2026-12-13). Each defect has a test that was red on
 *   the code before the fix and a test of the designed use that stays green:
 *   F-26de6ea364 the clone copies a record its manifest line calls public only when the record's own
 *   read rule admits the cloner; C3 a public package a person imported in person can be cloned; C9 the
 *   clone and the export read a line's short key under the package; F-643db80973 the links read picks
 *   the package by the first-copy rule among every copy the caller may read; F-827956277e an incoming
 *   row from a package the reader may not read is listed without that package's id and its linker;
 *   F-b46ff1cfaf clone_count counts the rows the clone wrote; F-19dee82539 POST /link writes the
 *   manifest through the memory ceilings before the row.
 * @usage cd aimeat && pnpm exec vitest run test/unit/knowledge-clone-links.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (security review 2026-12-13).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';

const N = 'n';
const ORG = 'org-k2';
const BOB = `bob@${N}`;
const CAROL = `carol@${N}`;
const AGENT = `claude#alice@${N}`;
const BOB_AGENT = `claw#bob@${N}`;
const RW = ['memory:read', 'memory:write'];
const AUTHS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner', 'operator'] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'] },
  carol: { sub: 'carol', owner: 'carol', roles: ['owner'] },
  dave: { sub: 'dave', owner: 'dave', roles: ['owner'] },
  agent: { sub: AGENT, owner: 'alice', roles: ['agent'], scopes: RW },
  bobagent: { sub: BOB_AGENT, owner: 'bob', roles: ['agent'], scopes: RW },
  bobwriter: { sub: BOB_AGENT, owner: 'bob', roles: ['agent'], scopes: [...RW, 'memory:write-as-owner'] },
};

function rec(ownerGaii: string, key: string, value: unknown, visibility: MemoryRecord['visibility'], tags: string[] = [], createdAt?: string): MemoryRecord {
  const at = createdAt ?? new Date().toISOString();
  return { key, ownerGaii, value, visibility, tags, ttlHours: null, version: 1, createdAt: at, updatedAt: at };
}

const LISTED = { catalog_listed: true, allow_clone: true, toll_morsels: 0 };

/** A manifest the import accepts. */
const pkg = (over: Record<string, unknown> = {}) => ({
  type: 'knowledge-package', name: 'Field notes', version: '1.0.0', author: 'x', content_type: 'research',
  tags: ['notes'], language: 'en', synthesis: { level: 'original', description: 'notes' },
  sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
  entries: [{ key: 'e1', title: 'e1', visibility: 'private' }],
  ...over,
});

describe('knowledge clone, export and links (security review 2026-12-13)', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, publishGate: 'off' };
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob', 'carol', 'dave']) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: name === 'alice' ? ['owner', 'operator'] : ['owner'], createdAt: now });
    }
    for (const [name, owner, gaii] of [['claude', 'alice', AGENT], ['claw', 'bob', BOB_AGENT]]) {
      await storage.createAgent({ name, owner, gaii, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now } as never);
    }
    await storage.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: BOB, createdBy: BOB, owners: [BOB],
      admins: [BOB], members: [BOB], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as OrganismRecord);
    for (const [name, role] of [['bob', 'creator'], ['dave', 'member']]) {
      await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now } as OrganismMembershipRecord);
    }
    const app = express();
    app.use(express.json({ limit: '5mb' }));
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

  const call = async (method: string, path: string, as: string | null, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${base}${path}`, {
      method, headers: { ...(as ? { 'x-test-as': as } : {}), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const importAs = async (as: string, over: Record<string, unknown> = {}, entryData?: Record<string, unknown>) => {
    const out = await call('POST', '/v1/knowledge/import', as, { package: pkg(over), ...(entryData ? { entry_data: entryData } : {}) });
    expect(out.status).toBe(201);
    return out.body.data.package_id as string;
  };
  const publicPackage = (as: string, text = 'shared text') => importAs(as, {
    sharing: LISTED, entries: [{ key: 'e1', title: 'e1', visibility: 'public' }],
  }, { e1: { t: text } });
  const cloneValues = async (owner: string, cloneId: string) =>
    (await storage.listMemory(owner, { prefix: `packages/${cloneId}/` })).filter(r => !r.key.endsWith('/manifest')).map(r => r.value);

  describe('F-26de6ea364: the clone copies a record on its own read rule', () => {
    it('a line that calls a private record public does not copy the record to the cloner', async () => {
      // In an agent's namespace, which the clone searched before C3 too.
      await storage.setMemory(rec(BOB_AGENT, 'packages/p8/secret', { t: 'SECRET-F26' }, 'private'));
      await storage.setMemory(rec(BOB_AGENT, 'packages/p8/e1', { t: 'open' }, 'public'));
      await storage.setMemory(rec(BOB_AGENT, 'packages/p8/manifest', pkg({
        sharing: LISTED,
        entries: [{ key: 'packages/p8/e1', title: 'e1', visibility: 'public' }, { key: 'packages/p8/secret', title: 's', visibility: 'public' }],
      }), 'public', ['knowledge-package']));
      const cl = await call('POST', '/v1/knowledge/p8/clone', 'carol', {});
      expect(cl.status).toBe(201);
      const values = await cloneValues(CAROL, cl.body.data.cloned_package_id);
      expect(JSON.stringify(values)).not.toContain('SECRET-F26');
      expect(values).toEqual([{ t: 'open' }]);
      expect(cl.body.data.entries_cloned).toBe(1);
    });

    it('use kept: an agent\'s public package is cloned with its public entries', async () => {
      const id = await publicPackage('bobagent');
      const cl = await call('POST', `/v1/knowledge/${id}/clone`, 'carol', {});
      expect(cl.status).toBe(201);
      expect(await cloneValues(CAROL, cl.body.data.cloned_package_id)).toEqual([{ t: 'shared text' }]);
    });
  });

  describe('C3: a public package a person imported in person', () => {
    it('is cloned by another account', async () => {
      const id = await publicPackage('bob', 'in person');
      expect((await storage.getMemory(BOB, `packages/${id}/manifest`))?.visibility).toBe('public');
      const cl = await call('POST', `/v1/knowledge/${id}/clone`, 'carol', {});
      expect(cl.status).toBe(201);
      expect(await cloneValues(CAROL, cl.body.data.cloned_package_id)).toEqual([{ t: 'in person' }]);
    });

    it('a younger public record in an agent namespace at the key does not answer for it', async () => {
      const id = await publicPackage('bob', 'the real one');
      const later = new Date(Date.now() + 60_000).toISOString();
      await storage.setMemory(rec(BOB_AGENT, `packages/${id}/e1`, { t: 'DECOY' }, 'public', [], later));
      await storage.setMemory(rec(BOB_AGENT, `packages/${id}/manifest`, pkg({ name: 'DECOY', sharing: LISTED, entries: [{ key: `packages/${id}/e1`, title: 'e1', visibility: 'public' }] }), 'public', ['knowledge-package'], later));
      const cl = await call('POST', `/v1/knowledge/${id}/clone`, 'carol', {});
      expect(cl.status).toBe(201);
      expect(await cloneValues(CAROL, cl.body.data.cloned_package_id)).toEqual([{ t: 'the real one' }]);
    });
  });

  describe('C9: a line\'s short key names the record under the package', () => {
    beforeEach(async () => {
      await storage.setMemory(rec(BOB_AGENT, 'e1', { t: 'ROOT-RECORD' }, 'public'));
      await storage.setMemory(rec(BOB_AGENT, 'packages/p9/e1', { t: 'PACKAGE-ENTRY' }, 'public'));
      await storage.setMemory(rec(BOB_AGENT, 'packages/p9/manifest', pkg({ sharing: LISTED, entries: [{ key: 'e1', title: 'e1', visibility: 'public' }] }), 'public', ['knowledge-package']));
    });

    it('the clone copies the package\'s entry, not the root record of the same name', async () => {
      const cl = await call('POST', '/v1/knowledge/p9/clone', 'carol', {});
      expect(cl.status).toBe(201);
      expect(await cloneValues(CAROL, cl.body.data.cloned_package_id)).toEqual([{ t: 'PACKAGE-ENTRY' }]);
    });

    it('the export hands out the package\'s entry, not the root record of the same name', async () => {
      const ex = await call('GET', '/v1/knowledge/p9/export', 'carol');
      expect(ex.status).toBe(200);
      expect(ex.body.entry_data.e1).toEqual({ t: 'PACKAGE-ENTRY' });
    });
  });

  describe('F-643db80973: the links read picks the package by the first-copy rule', () => {
    it('a younger public record of another account does not answer for a members package\'s links', async () => {
      const id = await importAs('bob', {
        sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: 'members' },
        links: [{ target: 'packages/elsewhere/manifest', relation: 'references', description: 'members-link', linked_at: new Date().toISOString() }],
      });
      const later = new Date(Date.now() + 60_000).toISOString();
      await storage.setMemory(rec(CAROL, `packages/${id}/manifest`, pkg({ name: 'DECOY', sharing: LISTED }), 'public', ['knowledge-package'], later));
      const r = await call('GET', `/v1/knowledge/${id}/links`, 'dave');
      expect(r.status).toBe(200);
      expect(r.body.data.links.map((l: { description: string }) => l.description)).toContain('members-link');
    });

    it('use kept: the anonymous reader reads a public package\'s links', async () => {
      const id = await importAs('bobagent', {
        sharing: LISTED, links: [{ target: 'packages/elsewhere/manifest', relation: 'references', description: 'public-link', linked_at: new Date().toISOString() }],
      });
      const r = await call('GET', `/v1/knowledge/${id}/links`, null);
      expect(r.status).toBe(200);
      expect(r.body.data.links.map((l: { description: string }) => l.description)).toContain('public-link');
    });
  });

  describe('F-827956277e: incoming rows on the audience rule of the package they come from', () => {
    const linkFrom = (as: string, target: string, description: string, sharing?: Record<string, unknown>) => importAs(as, {
      ...(sharing ? { sharing } : {}),
      links: [{ target: `packages/${target}/manifest`, relation: 'references', description, linked_at: new Date().toISOString() }],
    });
    const incoming = async (id: string, as: string | null) => {
      const r = await call('GET', `/v1/knowledge/${id}/links?direction=incoming`, as);
      expect(r.status).toBe(200);
      return r.body.data.links as Array<Record<string, unknown>>;
    };

    it('a row from a private package keeps its description and hides the package id and the linker', async () => {
      const target = await publicPackage('bobagent');
      const source = await linkFrom('carol', target, 'carol-note');
      for (const who of [null, 'dave', 'bob']) {
        const row = (await incoming(target, who)).find(l => l.description === 'carol-note');
        expect(row).toBeTruthy();
        expect(JSON.stringify(row)).not.toContain(source);
        expect(JSON.stringify(row)).not.toContain(CAROL);
        expect(row!.source_hidden).toBe(true);
      }
    });

    it('use kept: the linker and a reader the source package admits see the whole row', async () => {
      const target = await publicPackage('bobagent');
      const source = await linkFrom('carol', target, 'members-note', { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: 'members' });
      for (const who of ['carol', 'dave']) {
        const row = (await incoming(target, who)).find(l => l.description === 'members-note');
        expect(row?.source).toBe(`packages/${source}/manifest`);
        expect(row?.linked_by).toBe(CAROL);
      }
      const anon = (await incoming(target, null)).find(l => l.description === 'members-note');
      expect(anon?.source_hidden).toBe(true);
    });

    it('use kept: a clone\'s derived-from row is listed in full, to the anonymous reader too', async () => {
      const target = await publicPackage('bobagent');
      const cl = await call('POST', `/v1/knowledge/${target}/clone`, 'carol', {});
      expect(cl.status).toBe(201);
      const row = (await incoming(target, null)).find(l => l.source === `packages/${cl.body.data.cloned_package_id}/manifest`);
      expect(row?.relation).toBe('derived-from');
      expect(row?.linked_by).toBe(CAROL);
    });
  });

  describe('F-b46ff1cfaf: clone_count counts clones', () => {
    it('a derived-from link from a package that is no clone does not count', async () => {
      const target = await publicPackage('bobagent');
      const own = await importAs('carol');
      const l = await call('POST', `/v1/knowledge/${own}/link`, 'carol', { target: `packages/${target}/manifest`, relation: 'derived-from', description: 'says so' });
      expect(l.status).toBe(201);
      const rep = await call('GET', `/v1/knowledge/${target}/reputation`, null);
      expect(rep.status).toBe(200);
      expect(rep.body.data.clone_count).toBe(0);
    });

    it('use kept: each clone counts, and the derived-from link stays listed', async () => {
      const target = await publicPackage('bobagent');
      for (const who of ['carol', 'dave']) expect((await call('POST', `/v1/knowledge/${target}/clone`, who, {})).status).toBe(201);
      const rep = await call('GET', `/v1/knowledge/${target}/reputation`, null);
      expect(rep.body.data.clone_count).toBe(2);
    });
  });

  describe('C2: an agent adds an entry to the package its owner imported in person', () => {
    const add = (as: string, id: string, entry_key = 'notes') => call('POST', `/v1/knowledge/${id}/entries`, as, { entry_key, content: 'from the agent' });

    it('without memory:write-as-owner the answer names the permission, not "not found", and nothing is written', async () => {
      const id = await importAs('bob');
      const r = await add('bobagent', id);
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('SCOPE_DENIED');
      expect(r.body.error.message).toContain('memory:write-as-owner');
      expect(await storage.getMemory(BOB, `packages/${id}/notes`)).toBeNull();
      expect(await storage.getMemory(BOB_AGENT, `packages/${id}/notes`)).toBeNull();
    });

    it('with memory:write-as-owner the entry lands in the owner\'s package and its manifest lists it', async () => {
      const id = await importAs('bob');
      const r = await add('bobwriter', id);
      expect(r.status).toBe(201);
      expect((await storage.getMemory(BOB, `packages/${id}/notes`))?.value).toBe('from the agent');
      const m = await storage.getMemory(BOB, `packages/${id}/manifest`);
      expect((m?.value as { entries: Array<{ key: string }> }).entries.map(e => e.key)).toContain(`packages/${id}/notes`);
      expect(await storage.getMemory(BOB_AGENT, `packages/${id}/manifest`)).toBeNull();
    });

    it('use kept: an agent adds to its own package, and another owner\'s agent still gets 404', async () => {
      const id = await importAs('bobagent');
      expect((await add('bobagent', id)).status).toBe(201);
      expect((await storage.getMemory(BOB_AGENT, `packages/${id}/notes`))?.value).toBe('from the agent');
      const theirs = await importAs('carol');
      expect((await add('bobwriter', theirs)).status).toBe(404);
    });

    it('use kept: a package the owner keeps private stays "not found" to an agent that does not read as the owner', async () => {
      const id = await importAs('bob');
      const key = `packages/${id}/manifest`;
      const m = await storage.getMemory(BOB, key);
      await storage.setMemory({ ...m!, visibility: 'private', version: m!.version + 1 });
      expect((await add('bobwriter', id)).status).toBe(404);
    });
  });

  describe('F-19dee82539: POST /link writes the manifest through the memory ceilings', () => {
    it('a link that grows the manifest past the value ceiling is refused, and no row is written', async () => {
      const id = await importAs('bob');
      config.memoryMaxValueSizeKb = 1;
      const l = await call('POST', `/v1/knowledge/${id}/link`, 'bob', { target: 'packages/x/manifest', relation: 'references', description: 'D'.repeat(1500) });
      expect(l.status).toBe(413);
      expect(await storage.listLinks(`packages/${id}/manifest`, { direction: 'outgoing', sourceOwner: BOB })).toEqual([]);
      const m = await storage.getMemory(BOB, `packages/${id}/manifest`);
      expect((m?.value as { links?: unknown[] }).links ?? []).toEqual([]);
    });

    it('use kept: a link is written to the row and to the manifest, and the record keeps its flag count', async () => {
      const id = await importAs('bob');
      const key = `packages/${id}/manifest`;
      const stored = await storage.getMemory(BOB, key);
      await storage.setMemory({ ...stored!, flagCount: 2, version: stored!.version + 1 });
      const l = await call('POST', `/v1/knowledge/${id}/link`, 'bob', { target: 'packages/x/manifest', relation: 'references', description: 'see also' });
      expect(l.status).toBe(201);
      const rows = await storage.listLinks(key, { direction: 'outgoing', sourceOwner: BOB });
      expect(rows.map(r => r.description)).toEqual(['see also']);
      const m = await storage.getMemory(BOB, key);
      expect((m?.value as { links: Array<{ description: string }> }).links.map(x => x.description)).toEqual(['see also']);
      expect(m?.flagCount).toBe(2);
      expect(m?.visibility).toBe(stored?.visibility);
    });
  });
});
