/**
 * @file test/unit/knowledge-package-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the knowledge package routes write and read their records, on a real SQLite store
 *   behind the knowledge router (secaudit2026nov26, findings F1 to F9): the import measures the memory
 *   ceilings over the whole package and writes through the shared memory writer, an organism share and
 *   a non-boolean catalog_listed are decided before anything is written, inline entry values do not
 *   stay in the manifest, a manifest written as plain memory names only an organism its writer is in,
 *   the package read picks the first copy among those the caller may read, the export reads each entry
 *   on the ordinary read rule, the clone asks the publish gate, and a broken manifest neither slips
 *   past the schema check nor takes the catalogue rows down.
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
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { knowledgeManifestWriteRefusal } from '../../src/services/knowledge-record/manifest-write.js';
import * as library from '../../src/routes/catalogue-library.js';
import type { ManifestRow } from '../../src/routes/catalogue-library.js';

const { knowledgeItemOf, manifestTexts } = library;

const N = 'n';
const ORG = 'org-k1';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const CAROL = `carol@${N}`;
const AGENT = `claude#alice@${N}`;
const BOB_AGENT = `claw#bob@${N}`;
const CAROL_AGENT = `cleo#carol@${N}`;
const RW = ['memory:read', 'memory:write'];
const AUTHS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner', 'operator'] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'] },
  carol: { sub: 'carol', owner: 'carol', roles: ['owner'] },
  dave: { sub: 'dave', owner: 'dave', roles: ['owner'] },
  agent: { sub: AGENT, owner: 'alice', roles: ['agent'], scopes: RW },
  bobagent: { sub: BOB_AGENT, owner: 'bob', roles: ['agent'], scopes: RW },
  carolagent: { sub: CAROL_AGENT, owner: 'carol', roles: ['agent'], scopes: RW },
};

function rec(ownerGaii: string, key: string, value: unknown, visibility: MemoryRecord['visibility'], tags: string[] = [], createdAt?: string): MemoryRecord {
  const at = createdAt ?? new Date().toISOString();
  return { key, ownerGaii, value, visibility, tags, ttlHours: null, version: 1, createdAt: at, updatedAt: at };
}

/** A manifest the import accepts. */
const pkg = (over: Record<string, unknown> = {}) => ({
  type: 'knowledge-package', name: 'Field notes', version: '1.0.0', author: 'x', content_type: 'research',
  tags: ['notes'], language: 'en', synthesis: { level: 'original', description: 'notes' },
  sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
  entries: [{ key: 'e1', title: 'e1', visibility: 'private' }],
  ...over,
});

describe('knowledge package writes and reads (secaudit2026nov26)', () => {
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
    for (const [name, owner, gaii] of [['claude', 'alice', AGENT], ['claw', 'bob', BOB_AGENT], ['cleo', 'carol', CAROL_AGENT]]) {
      await storage.createAgent({ name, owner, gaii, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now } as never);
    }
    // bob and dave are active members of ORG; alice and carol are not.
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

  const call =async (method: string, path: string, as: string | null, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${base}${path}`, {
      method, headers: { ...(as ? { 'x-test-as': as } : {}), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const keysOf = async (owner: string, prefix = 'packages/') => (await storage.listMemory(owner, { prefix })).map(r => r.key);

  describe('F1: the import writes through the memory writer', () => {
    it('refuses an entry over the value ceiling with 413, and stores nothing of the package', async () => {
      config.memoryMaxValueSizeKb = 1;
      const out = await call('POST', '/v1/knowledge/import', 'bob', {
        package: pkg({ entries: [{ key: 'small', title: 's', visibility: 'private', value: { t: 'ok' } }, { key: 'big', title: 'b', visibility: 'private', value: { t: 'A'.repeat(2000) } }] }),
      });
      expect(out.status).toBe(413);
      expect(out.body.error.code).toBe('QUOTA_EXCEEDED');
      expect(await keysOf(BOB)).toEqual([]);
    });

    it('measures the key ceiling over the whole package before the first write', async () => {
      config.memoryMaxKeysPerAgent = 3;
      const out = await call('POST', '/v1/knowledge/import', 'bob', {
        package: pkg({ entries: ['a', 'b', 'c'].map(k => ({ key: k, title: k, visibility: 'private', value: { k } })) }),
      });
      expect(out.status).toBe(413);
      expect(await keysOf(BOB)).toEqual([]);
    });

    it('stores an entry key naming another package under the new package, and the old record keeps its value and flag count', async () => {
      await storage.setMemory({ ...rec(BOB, 'packages/old/e1', { t: 'old' }, 'public'), flagCount: 5 });
      const out = await call('POST', '/v1/knowledge/import', 'bob', {
        package: pkg({ entries: [{ key: 'packages/old/e1', title: 'e1', visibility: 'public', value: { t: 'new' } }] }),
      });
      expect(out.status).toBe(201);
      const old = await storage.getMemory(BOB, 'packages/old/e1');
      expect(old?.value).toEqual({ t: 'old' });
      expect(old?.flagCount).toBe(5);
      const id = out.body.data.package_id as string;
      expect((await storage.getMemory(BOB, `packages/${id}/e1`))?.value).toEqual({ t: 'new' });
      const manifest = (await storage.getMemory(BOB, `packages/${id}/manifest`))?.value as { entries: Array<{ key: string }> };
      expect(manifest.entries.map(e => e.key)).toEqual([`packages/${id}/e1`]);
    });

    it('keeps the happy path: manifest and entries stored, entry_data by short name', async () => {
      const out = await call('POST', '/v1/knowledge/import', 'agent', {
        package: pkg({ entries: [{ key: 'e1', title: 'e1', visibility: 'private' }] }), entry_data: { e1: { t: 'from entry_data' } },
      });
      expect(out.status).toBe(201);
      const id = out.body.data.package_id as string;
      expect((await storage.getMemory(AGENT, `packages/${id}/e1`))?.value).toEqual({ t: 'from entry_data' });
      expect((await storage.getMemory(AGENT, `packages/${id}/manifest`))?.visibility).toBe('owner');
    });
  });

  describe('F2: overrides.organism_share', () => {
    it('answers a private organism the caller is not in as a missing one, before anything is written', async () => {
      const out = await call('POST', '/v1/knowledge/import', 'carolagent', { package: pkg(), overrides: { organism_share: ORG } });
      const missing = await call('POST', '/v1/knowledge/import', 'carolagent', { package: pkg(), overrides: { organism_share: 'no-such-org' } });
      expect(out.status).toBe(404);
      expect(out.body.error.code).toBe(missing.body.error.code);
      expect(out.body.error.message.replace(ORG, 'x')).toBe(missing.body.error.message.replace('no-such-org', 'x'));
      expect(await keysOf(CAROL_AGENT)).toEqual([]);
      expect((await storage.listConsents(CAROL_AGENT)).length).toBe(0);
    });

    it('gives the operator\'s agent the private organism\'s own refusal, because the operator may know of it', async () => {
      const out = await call('POST', '/v1/knowledge/import', 'agent', { package: pkg(), overrides: { organism_share: ORG } });
      expect(out.status).toBe(403);
      expect(out.body.error.code).toBe('NOT_MEMBER');
      expect(await keysOf(AGENT)).toEqual([]);
      expect((await storage.listConsents(AGENT)).length).toBe(0);
    });

    it('is refused 403 NOT_MEMBER for a public organism the caller is not in, before anything is written', async () => {
      await storage.updateOrganism(ORG, { visibility: 'public' });
      const out = await call('POST', '/v1/knowledge/import', 'agent', { package: pkg(), overrides: { organism_share: ORG } });
      expect(out.status).toBe(403);
      expect(out.body.error.code).toBe('NOT_MEMBER');
      expect(await keysOf(AGENT)).toEqual([]);
      expect((await storage.listConsents(AGENT)).length).toBe(0);
    });

    it('is 404 for an organism that does not exist', async () => {
      const out = await call('POST', '/v1/knowledge/import', 'bob', { package: pkg(), overrides: { organism_share: 'no-such-org' } });
      expect(out.status).toBe(404);
      expect(await keysOf(BOB)).toEqual([]);
    });

    it('shares the package with an organism its member names', async () => {
      const out = await call('POST', '/v1/knowledge/import', 'bob', { package: pkg(), overrides: { organism_share: ORG } });
      expect(out.status).toBe(201);
      const consents = await storage.listConsents(BOB);
      expect(consents.some(c => c.recipient === `organism.${ORG}`)).toBe(true);
    });
  });

  describe('F3: a non-boolean overrides.catalog_listed', () => {
    it('asks the publish gate as true does, and lists nothing', async () => {
      config.publishGate = 'agents';
      const out = await call('POST', '/v1/knowledge/import', 'agent', { package: pkg(), overrides: { catalog_listed: 'yes' } });
      expect(out.status).toBe(202);
      expect(out.body.data.catalog_listed).toBe(false);
      expect(out.body.data.publish_request).toBeTruthy();
      const stored = await storage.getMemory(AGENT, `packages/${out.body.data.package_id}/manifest`);
      expect((stored?.value as { sharing: { catalog_listed: unknown } }).sharing.catalog_listed).toBe(false);
    });
  });

  describe('F4: inline entry values', () => {
    it('stay out of the stored manifest and out of the package read', async () => {
      const out = await call('POST', '/v1/knowledge/import', 'bob', {
        package: pkg({
          sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 },
          entries: [{ key: 'open', title: 'open', visibility: 'public', value: { t: 'public text' } }, { key: 'kept', title: 'kept', visibility: 'private', value: { t: 'PRIVATE-F4' } }],
        }),
      });
      expect(out.status).toBe(201);
      const id = out.body.data.package_id as string;
      expect(JSON.stringify((await storage.getMemory(BOB, `packages/${id}/manifest`))?.value)).not.toContain('PRIVATE-F4');
      expect((await storage.getMemory(BOB, `packages/${id}/kept`))?.value).toEqual({ t: 'PRIVATE-F4' });
      const read = await call('GET', `/v1/knowledge/${id}`, null);
      expect(read.status).toBe(200);
      expect(JSON.stringify(read.body)).not.toContain('PRIVATE-F4');
    });

    it('a manifest read hides an entry value an older import left in the stored manifest', async () => {
      await storage.setMemory(rec(BOB, 'packages/legacy/manifest', pkg({
        sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 },
        entries: [{ key: 'packages/legacy/kept', title: 'kept', visibility: 'private', value: { t: 'LEGACY-F4' } }],
      }), 'public', ['knowledge-package']));
      const read = await call('GET', '/v1/knowledge/legacy', null);
      expect(read.status).toBe(200);
      expect(JSON.stringify(read.body)).not.toContain('LEGACY-F4');
    });

    it('the manifest schema refuses an entry that carries its value', () => {
      const refused = knowledgeManifestWriteRefusal('packages/p/manifest', pkg({ entries: [{ key: 'packages/p/e1', title: 'e1', visibility: 'private', value: 'x' }] }), ['knowledge-package'], undefined);
      expect(refused?.code).toBe('SCHEMA_VALIDATION_FAILED');
    });
  });

  describe('F5 and F9: a manifest written as plain memory', () => {
    const as = (owner: string) => ({ principal: owner, targetGaii: owner, scopes: [], roles: ['owner'] });
    const write = (owner: string, key: string, value: unknown, tags: string[] = ['knowledge-package']) =>
      writeMemoryRecord({ storage, config }, as(owner), { key, value, visibility: 'owner', tags, pipeline: 'test' });

    it('naming an organism its writer is not in is refused 400 NOT_ORGANISM_MEMBER, the package audience and an entry line alike', async () => {
      const a = await write(CAROL, 'packages/c1/manifest', pkg({ sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: `organism:${ORG}` } }));
      expect(a).toMatchObject({ ok: false, status: 400, code: 'NOT_ORGANISM_MEMBER' });
      const b = await write(CAROL, 'packages/c2/manifest', pkg({ entries: [{ key: 'packages/c2/e1', title: 'e1', visibility: `organism:${ORG}` }] }));
      expect(b).toMatchObject({ ok: false, status: 400, code: 'NOT_ORGANISM_MEMBER' });
      expect(await keysOf(CAROL)).toEqual([]);
    });

    it('a member names the organism, and a rewrite keeps an organism the stored manifest already named', async () => {
      const shared = pkg({ sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: `organism:${ORG}` } });
      expect((await write(BOB, 'packages/b1/manifest', shared)).ok).toBe(true);
      await storage.setMemory(rec(CAROL, 'packages/c3/manifest', shared, 'owner', ['knowledge-package']));
      expect((await write(CAROL, 'packages/c3/manifest', { ...shared, name: 'Renamed' })).ok).toBe(true);
    });

    it('a malformed manifest over a record that was never a manifest is refused 422', async () => {
      expect((await write(BOB, 'packages/y/manifest', { note: 'plain' }, [])).ok).toBe(true);
      const bad = await write(BOB, 'packages/y/manifest', { ...pkg(), entries: 'not-a-list' });
      expect(bad).toMatchObject({ ok: false, status: 422, code: 'SCHEMA_VALIDATION_FAILED' });
      expect(knowledgeManifestWriteRefusal('packages/y/manifest', { ...pkg(), entries: 'x' }, ['knowledge-package'], { note: 'plain' })?.code).toBe('SCHEMA_VALIDATION_FAILED');
    });

    it('the catalogue row builder takes a manifest whose lists are not lists', () => {
      const row: ManifestRow = { key: 'packages/z/manifest', ownerGaii: BOB, tags: [], createdAt: 'a', updatedAt: 'a', value: { name: 'Z', tags: 'notes' as never, entries: 'not-a-list' as never, references: 7 as never } };
      expect(() => knowledgeItemOf(config, row)).not.toThrow();
      expect(knowledgeItemOf(config, row)).toMatchObject({ entries_count: 0, public_entries: 0, references_count: 0 });
      expect(() => manifestTexts({ ...row, value: { name: 'Z', tags: 5 as never } })).not.toThrow();
    });
  });

  describe('F6: another account\'s public record at a package\'s key', () => {
    it('does not answer for a package shared with members', async () => {
      const out = await call('POST', '/v1/knowledge/import', 'bob', { package: pkg({ name: 'REAL', sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: 'members' } }) });
      const id = out.body.data.package_id as string;
      const later = new Date(Date.now() + 60_000).toISOString();
      await storage.setMemory(rec(CAROL, `packages/${id}/manifest`, pkg({ name: 'DECOY', sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 } }), 'public', ['knowledge-package'], later));
      expect((await call('GET', `/v1/knowledge/${id}`, 'dave')).body.data.manifest.name).toBe('REAL');
      expect((await call('GET', `/v1/knowledge/${id}`, 'bob')).body.data.manifest.name).toBe('REAL');
    });

    it('does not replace a public package\'s catalogue row', () => {
      const real = rec(BOB, 'packages/p/manifest', pkg({ name: 'REAL' }), 'public', ['knowledge-package'], '2026-01-01T00:00:00.000Z');
      const decoy = rec(CAROL, 'packages/p/manifest', pkg({ name: 'DECOY' }), 'public', ['knowledge-package'], '2026-02-01T00:00:00.000Z');
      const rows = library.publicKnowledgeRows([decoy, real]);
      expect(rows.map(r => `${r.ownerGaii}:${r.value.name}`)).toEqual([`${BOB}:REAL`]);
    });
  });

  describe('F7: the export reads each entry on the ordinary read rule', () => {
    it('hands out no private record a public manifest line names, to anybody', async () => {
      await storage.setMemory(rec(ALICE, 'notes.secret', { t: 'SECRET-F7' }, 'private'));
      await storage.setMemory(rec(ALICE, 'packages/p7/manifest', pkg({
        sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 },
        entries: [{ key: 'notes.secret', title: 'x', visibility: 'public' }],
      }), 'public', ['knowledge-package']));
      for (const who of [null, 'agent', 'carol']) {
        const ex = await call('GET', '/v1/knowledge/p7/export', who);
        expect(ex.status).toBe(200);
        expect(JSON.stringify(ex.body)).not.toContain('SECRET-F7');
      }
    });

    it('an organism member exports the entries shared with the organism, and only those under the package', async () => {
      const out = await call('POST', '/v1/knowledge/import', 'bob', {
        package: pkg({ sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: `organism:${ORG}` }, entries: [{ key: 'e1', title: 'e1', visibility: `organism:${ORG}`, value: { t: 'ORG-ENTRY' } }] }),
      });
      expect(out.status).toBe(201);
      const id = out.body.data.package_id as string;
      const ex = await call('GET', `/v1/knowledge/${id}/export`, 'dave');
      expect(ex.status).toBe(200);
      expect(ex.body.entry_data.e1).toEqual({ t: 'ORG-ENTRY' });
      // A line in the same manifest naming an owner-visibility record outside the package is not admitted.
      await storage.setMemory(rec(BOB, 'notes.bob', { t: 'BOB-PRIVATE' }, 'owner'));
      const m = await storage.getMemory(BOB, `packages/${id}/manifest`);
      const v = m!.value as { entries: Array<Record<string, unknown>> };
      v.entries.push({ key: 'notes.bob', title: 'x', visibility: `organism:${ORG}` });
      await storage.setMemory({ ...m!, value: v, version: m!.version + 1 });
      const ex2 = await call('GET', `/v1/knowledge/${id}/export`, 'dave');
      expect(ex2.body.entry_data.e1).toEqual({ t: 'ORG-ENTRY' });
      expect(JSON.stringify(ex2.body)).not.toContain('BOB-PRIVATE');
    });
  });

  describe('F8: the clone asks the publish gate', () => {
    const source = async () => (await call('POST', '/v1/knowledge/import', 'bobagent', {
      package: pkg({ sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 }, entries: [{ key: 'e1', title: 'e1', visibility: 'public', value: { t: 'shared text' } }] }),
    })).body.data.package_id as string;

    it('an agent without publish:public stores the copies private and gets 202 with the request', async () => {
      const id = await source();
      config.publishGate = 'agents';
      const cl = await call('POST', `/v1/knowledge/${id}/clone`, 'agent', {});
      expect(cl.status).toBe(202);
      expect(cl.body.data.publish_request).toBeTruthy();
      const copy = await storage.getMemory(AGENT, `packages/${cl.body.data.cloned_package_id}/e1`);
      expect(copy?.value).toEqual({ t: 'shared text' });
      expect(copy?.visibility).toBe('private');
    });

    it('a person cloning in person keeps the public copy', async () => {
      const id = await source();
      config.publishGate = 'agents';
      const cl = await call('POST', `/v1/knowledge/${id}/clone`, 'carol', {});
      expect(cl.status).toBe(201);
      expect((await storage.getMemory(CAROL, `packages/${cl.body.data.cloned_package_id}/e1`))?.visibility).toBe('public');
    });
  });

  describe('the sharing PATCH writes the manifest through the memory writer', () => {
    it('keeps the record\'s flag count, and an archived package refuses the change', async () => {
      const out = await call('POST', '/v1/knowledge/import', 'bob', { package: pkg() });
      const id = out.body.data.package_id as string;
      const key = `packages/${id}/manifest`;
      const m = await storage.getMemory(BOB, key);
      await storage.setMemory({ ...m!, flagCount: 3, version: m!.version + 1 });
      const ok = await call('PATCH', `/v1/knowledge/${id}/sharing`, 'bob', { audience: 'members' });
      expect(ok.status).toBe(200);
      const after = await storage.getMemory(BOB, key);
      expect(after?.flagCount).toBe(3);
      expect(after?.visibility).toBe('members');
      await storage.archiveMemoryByKey(key, { archivedRoot: key, archivedBy: BOB, archivedAt: new Date().toISOString(), match: 'exact' });
      const refused = await call('PATCH', `/v1/knowledge/${id}/sharing`, 'bob', { audience: 'owner' });
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('ARCHIVED');
    });
  });

  describe('the operator import writes through the memory writer', () => {
    it('refuses an entry over the value ceiling and stores nothing', async () => {
      config.memoryMaxValueSizeKb = 1;
      const out = await call('POST', '/v1/admin/knowledge/import', 'alice', {
        name: 'System', content_type: 'research', entries: [{ title: 'a', content: 'ok' }, { title: 'b', content: 'A'.repeat(2000) }],
      });
      expect(out.status).toBe(413);
      expect(await keysOf(ALICE)).toEqual([]);
      const ok = await call('POST', '/v1/admin/knowledge/import', 'alice', { name: 'System', content_type: 'research', entries: [{ title: 'a', content: 'ok' }] });
      expect(ok.status).toBe(201);
      expect((await keysOf(ALICE)).length).toBe(2);
    });
  });
});
