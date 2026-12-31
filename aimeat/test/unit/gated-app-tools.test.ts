/**
 * @file test/unit/gated-app-tools.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads the tools of an app that does not open for everybody (its `access` setting, or an
 *   access code), on every configured provider: the record itself (appRecordFor, which the memory reads and
 *   aimeat_app_tools_get ask), the key list (withoutHiddenToolManifests) and the node-wide tool list
 *   (listPublicAppTools), the public search (librarianSearch), an extension's ctx.memory.getPublic and the
 *   capability rows when the app is closed. The people the app opens for read it whole; anybody else reads the tools the
 *   owner sells, and nothing when there are none. findGatedApps names the apps, by the newest version.
 *   A run without DATABASE_URL checks SQLite only.
 * @structure provs · world() · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/gated-app-tools.test.ts
 * @version-history
 *   2026-12-27 — The holder of a contract in force reads its tool, and a refused call and a skill's check
 *     name the fields only to a person who may read them.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { CapabilityRecord, Storage, MemoryRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { listPublicAppTools } from '../../src/commerce/app-tool-catalog.js';
import { putMember } from '../../src/services/app-members/members.js';
import { readAppTools } from '../../src/services/app-tools/read.js';
import { appRecordFor, withoutHiddenToolManifests, type ManifestReader } from '../../src/services/app-rights/tools-manifest-reach.js';
import { sameJson } from '../helpers/same-json.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { librarianSearch } from '../../src/services/discovery/librarian.js';
import { systemReader } from '../../src/services/classification/reader.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';
import { applyOwnerSettingsUpdate } from '../../src/services/app/settings.js';
import { createEntitlement, revokeEntitlement } from '../../src/services/metered/entitlements.js';
import { checkAppToolInputOrRefuse } from '../../src/services/app/tool-input-refusal.js';
import { skillToolFieldIssues } from '../../src/services/skill/tool-fields.js';

const SQLITE_PATH = `./test/.gated-tools-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
requirePostgresWhenAsked('gated-app-tools');
const config = { nodeId: 'node', baseUrl: 'http://node.test' } as AimeatConfig;
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);
afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

const now = new Date().toISOString();
const reader = (owner: string): ManifestReader => ({ owner, auth: { sub: owner, owner, roles: ['owner'], scopes: ['*'] } });
const NOBODY: ManifestReader = { owner: null, auth: null };

/** Alice's five apps, each with a free tool and a sold one, and one that sells nothing. */
async function world(s: Storage) {
  const run = randomUUID().slice(0, 8);
  const [alice, bob, carol] = ['alice', 'bob', 'carol'].map(n => `${n}${run}`) as [string, string, string];
  const orgId = `choir-${run}`;
  for (const name of [alice, bob, carol]) await s.createOwner({ name, publicKey: `pk-${name}`, createdAt: now, roles: ['owner'] } as never);
  const app = async (filename: string, versionNumber: number, over: { access?: string; accessCode?: string }) => s.createApp({
    ownerGaii: `${alice}@node`, ownerName: alice, filename, versionNumber,
    manifest: { name: filename, description: 'x', version: String(versionNumber), category: 'tool', tags: [], authorDisplay: alice, usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now, access: null, ...over,
  } as never);
  await app('open.html', 1, { accessCode: 'old' }); await app('open.html', 2, {});
  await app('signed.html', 1, { access: 'signed-in' });
  await app('team.html', 1, {}); await app('team.html', 2, { access: `organism:${orgId}` });
  await app('coded.html', 1, { accessCode: 'letmein' });
  await app('free.html', 1, { accessCode: 'letmein' });
  const names = ['open.html', 'signed.html', 'team.html', 'coded.html', 'free.html'];
  const recs: Record<string, MemoryRecord> = {};
  for (const f of names) {
    const tools = [
      { name: 'peek', description: `peek in ${f}`, inputSchema: { type: 'object', properties: {} }, action_id: 'ext:x:peek' },
      ...(f === 'free.html' ? [] : [{ name: 'buy', description: `buy in ${f}`, inputSchema: { type: 'object', properties: {} }, action_id: 'ext:x:buy', priceMoney: { amount: 1_000_000, currency: 'EUR' } }]),
    ];
    recs[f] = { key: `apps.${f}.tools`, ownerGaii: `${alice}@node`, value: { tools }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now };
    await s.setMemory(recs[f]!);
  }
  await s.createOrganism({
    id: orgId, name: 'Choir', description: '', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice],
    admins: [], members: [alice, bob], agentGaiis: [], boardId: `b-${run}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${orgId}`, createdAt: now, updatedAt: now,
  } as never);
  await s.createMembership({ id: `m-${run}`, organismId: orgId, ghii: bob, role: 'member', status: 'active', joinedAt: now, createdAt: now } as never);
  return { alice, bob, carol, orgId, names, recs };
}
const toolsOf = (r: MemoryRecord | null) => (r ? (r.value as { tools: Array<{ name: string }> }).tools.map(t => t.name) : null);

describe('findGatedApps', () => {
  it('names the apps whose newest version has an access setting or a code, never the code', async () => {
    for (const { name, storage: s } of provs) {
      const w = await world(s);
      const got = await s.findGatedApps([...w.names, 'not-hosted.html'].map(filename => ({ ownerName: w.alice, filename })));
      expect({ name, got: got.map(a => [a.filename, a.access, a.coded]).sort() }).toEqual({ name, got: [
        ['coded.html', null, true], ['free.html', null, true], ['signed.html', 'signed-in', false], ['team.html', `organism:${w.orgId}`, false],
      ] });
      expect(JSON.stringify(got)).not.toContain('letmein');
      expect(await s.findGatedApps([])).toEqual([]);
    }
  });
});

describe('the tools of an app that opens for some', () => {
  it('answer whole to the people it opens for, and to anybody else the tools for sale or nothing', async () => {
    for (const { name, storage: s } of provs) {
      const w = await world(s);
      // Bob is a member of the organism the team app opens for; Carol is not.
      const all = ['peek', 'buy'], sold = ['buy'];
      const want: Array<[string, ManifestReader, Record<string, string[] | null>]> = [
        ['alice', reader(w.alice), { 'open.html': all, 'signed.html': all, 'team.html': all, 'coded.html': all, 'free.html': ['peek'] }],
        ['bob', reader(w.bob), { 'open.html': all, 'signed.html': all, 'team.html': all, 'coded.html': sold, 'free.html': null }],
        ['carol', reader(w.carol), { 'open.html': all, 'signed.html': all, 'team.html': sold, 'coded.html': sold, 'free.html': null }],
        ['nobody', NOBODY, { 'open.html': all, 'signed.html': sold, 'team.html': sold, 'coded.html': sold, 'free.html': null }],
      ];
      for (const [who, r, apps] of want) {
        const got: Record<string, string[] | null> = {};
        for (const f of w.names) got[f] = toolsOf(await appRecordFor(s, config, w.recs[f]!, r));
        expect({ name, who, got }).toEqual({ name, who, got: apps });
        // The node-wide list names the same tools, app by app.
        const listed = (await listPublicAppTools(s, config, { pricedOnly: false, cap: 10_000, reader: r })).filter(t => t.ownerName === w.alice);
        const byApp: Record<string, string[] | null> = Object.fromEntries(w.names.map(f => [f, null]));
        for (const t of listed) byApp[t.appId] = [...(byApp[t.appId] ?? []), t.name];
        expect({ name, who, byApp }).toEqual({ name, who, byApp: apps });
        // The key list names a manifest only when all of it may be read.
        const keys = (await withoutHiddenToolManifests(s, Object.values(w.recs), r)).map(x => x.key);
        expect({ name, who, keys }).toEqual({ name, who, keys: w.names.filter(f => sameJson(apps[f], f === 'free.html' ? ['peek'] : all)).map(f => `apps.${f}.tools`) });
      }
      // aimeat_app_tools_get and its REST twin: a tool that is not for sale is not named, one that is keeps its schema.
      const ask = (who: string, f: string, tool?: string) => readAppTools({ storage: s, config }, reader(who) as { owner: string; auth: ManifestReader['auth'] }, { appRef: `${w.alice}/${f}`, ...(tool ? { tool } : {}) });
      expect(await ask(w.carol, 'coded.html', 'buy')).toMatchObject({ ok: true, data: { tool: { name: 'buy' } } });
      const refused = await ask(w.carol, 'coded.html', 'peek');
      expect(refused).toMatchObject({ ok: false, code: 'TOOL_NOT_FOUND' });
      const gone = await ask(w.carol, 'free.html');
      expect(gone).toMatchObject({ ok: false, code: 'APP_TOOLS_NOT_FOUND' });
      expect(JSON.stringify([refused, gone])).not.toMatch(/Its tools: [^"]*peek|for: [^"]*(free|coded)/);
      // A list with no reader (the feeds, the server card) is a list anybody reads.
      const open = (await listPublicAppTools(s, config, { pricedOnly: false, cap: 10_000 })).filter(t => t.ownerName === w.alice && t.name === 'peek');
      expect(open.map(t => t.appId)).toEqual(['open.html']);
    }
  });

  it('answer whole to an account on the app\'s member list, behind a code', async () => {
    for (const { name, storage: s } of provs) {
      const w = await world(s);
      await putMember(s, { appId: `${w.alice}/coded.html`, account: w.bob, role: 'editor', approvedBy: `${w.alice}@node` });
      expect({ name, tools: toolsOf(await appRecordFor(s, config, w.recs['coded.html']!, reader(w.bob))) }).toEqual({ name, tools: ['peek', 'buy'] });
      expect({ name, tools: toolsOf(await appRecordFor(s, config, w.recs['coded.html']!, reader(w.carol))) }).toEqual({ name, tools: ['buy'] });
      // An organism's app without a code opens for its members; a listed person outside it cannot open it.
      await putMember(s, { appId: `${w.alice}/team.html`, account: w.carol, role: 'editor', approvedBy: `${w.alice}@node` });
      expect({ name, tools: toolsOf(await appRecordFor(s, config, w.recs['team.html']!, reader(w.carol))) }).toEqual({ name, tools: ['buy'] });
    }
  });

  it('are no hit of the public search for a person the app does not open for', async () => {
    for (const { name, storage: s } of provs) {
      const w = await world(s);
      const word = `zebra${w.alice}`;
      for (const f of ['open.html', 'team.html', 'free.html']) {
        await s.setMemory({ ...w.recs[f]!, value: { tools: [{ name: 'peek', description: `${word} ledger`, inputSchema: { type: 'object', properties: {} }, action_id: 'ext:x:peek' }] } });
      }
      const found = async (r: ManifestReader) => (await librarianSearch(s, config, {
        ownerName: r.owner ?? '', fanOutOwner: false, readsAll: false, viewerGaii: `${r.owner}@node`, query: word, scope: 'public',
        reader: systemReader({ storage: s, config }, `${r.owner}@node`), session: r,
      })).hits.map(h => h.key).sort();
      expect({ name, bob: await found(reader(w.bob)) }).toEqual({ name, bob: ['apps.open.html.tools', 'apps.team.html.tools'] });
      expect({ name, carol: await found(reader(w.carol)) }).toEqual({ name, carol: ['apps.open.html.tools'] });
    }
  });

  it('answer the holder of a contract in force with the tools it covers, and nobody after it ends', async () => {
    for (const { name, storage: s } of provs) {
      const w = await world(s);
      const contract = { consumerGaii: `${w.carol}@node`, providerGhii: `${w.alice}@node`, ext: `apptool:${w.alice}/free.html`, action: 'peek' };
      const read = async (f: string, who = w.carol) => toolsOf(await appRecordFor(s, config, w.recs[f]!, reader(who)));
      expect({ name, before: await read('free.html') }).toEqual({ name, before: null });
      await createEntitlement(s, { ...contract, unit: 'money', currency: 'EUR', pricePerCall: 100, capUnits: null, contractRef: 'c', createdBy: w.carol });
      expect({ name, held: await read('free.html') }).toEqual({ name, held: ['peek'] });
      const one = await readAppTools({ storage: s, config }, reader(w.carol) as { owner: string; auth: ManifestReader['auth'] }, { appRef: `${w.alice}/free.html`, tool: 'peek' });
      expect(one).toMatchObject({ ok: true, data: { tool: { name: 'peek' } } });
      // The contract covers one tool of one app, for one account.
      expect({ name, other: await read('coded.html') }).toEqual({ name, other: ['buy'] });
      expect({ name, bob: await read('free.html', w.bob) }).toEqual({ name, bob: null });
      // The operator hides the app: the contract still reads its tool, as it still calls it.
      await s.setAppOperatorHidden(`${w.alice}@node`, 'free.html', true);
      expect({ name, hidden: await read('free.html') }).toEqual({ name, hidden: ['peek'] });
      await revokeEntitlement(s, contract.consumerGaii, contract.ext, contract.action);
      expect({ name, ended: await read('free.html') }).toEqual({ name, ended: null });
    }
  });

  it('are named by a refused call and by a skill\'s check only to a person who may read them', async () => {
    for (const { name, storage: s } of provs) {
      const w = await world(s);
      const secret = { name: 'peek', description: 'x', action_id: 'ext:x:peek', inputSchema: { type: 'object', required: ['ledgerId'], additionalProperties: false, properties: { ledgerId: { type: 'integer' } } } };
      for (const f of ['open.html', 'team.html']) await s.setMemory({ ...w.recs[f]!, value: { tools: [secret] } });
      const call = async (f: string, r: ManifestReader) => checkAppToolInputOrRefuse({ storage: s, config }, {
        ownerName: w.alice, filename: f, tool: secret, input: { wrong: 1 }, callerGaii: r.owner ? `${r.owner}@node` : null, session: r.auth,
      });
      // Refused as before for everybody; the fields are told to the people the app opens for.
      for (const [who, f, told] of [['alice', 'team.html', true], ['bob', 'team.html', true], ['carol', 'team.html', false], ['carol', 'open.html', true]] as const) {
        const out = await call(f, reader(w[who]));
        expect({ name, who, f, ok: out.ok, told: JSON.stringify(out).includes('ledgerId') }).toEqual({ name, who, f, ok: false, told });
      }
      const nobody = await call('team.html', NOBODY);
      expect(nobody).toMatchObject({ ok: false, missing: [], violations: [] });
      expect(nobody.ok ? '' : nobody.message).toMatch(/opens only for some people/);
      // The app's own page, opened by somebody with its code, is the app acting on itself.
      const page = await call('team.html', { owner: w.carol, auth: { sub: w.carol, owner: w.carol, roles: ['app'], scopes: [], app: `${w.alice}/team.html` } as ManifestReader['auth'] });
      expect(JSON.stringify(page)).toContain('ledgerId');
      // A right input passes for a caller who may not read the description: only the reading is decided here.
      expect(await checkAppToolInputOrRefuse({ storage: s, config }, {
        ownerName: w.alice, filename: 'team.html', tool: secret, input: { ledgerId: 1 }, callerGaii: `${w.carol}@node`, session: reader(w.carol).auth,
      })).toEqual({ ok: true });
      const skill = (who: string, f: string) => skillToolFieldIssues(s, config, `app:${w.alice}/${f}`, { 'SKILL.md': 'peek { wrong }' }, `${who}@node`);
      expect({ name, bob: (await skill(w.bob, 'team.html')).map(i => i.accepted) }).toEqual({ name, bob: [['ledgerId']] });
      expect({ name, carol: await skill(w.carol, 'team.html') }).toEqual({ name, carol: [] });
      expect({ name, open: (await skill(w.carol, 'open.html')).map(i => i.field) }).toEqual({ name, open: ['wrong'] });
    }
  });

  it('reach an extension as its caller may read them, and the extension of the app\'s owner whole', async () => {
    for (const { name, storage: s } of provs) {
      const w = await world(s);
      const read = async (caller: { gaii: string; owner: string; roles: string[]; scopes: string[]; anonymous?: boolean }, installer: string, f: string) => toolsOf({
        value: await buildExtensionCtx({
          capabilities: { network: false, ai: false, email: false, payments: false, declared: true },
          config, storage: s, extMemoryOwner: 'ext:probe', extension: { name: 'probe', owner: installer }, caller, extConfig: {}, logPrefix: '[ext:probe]',
        }).memory.getPublic(`${w.alice}@node`, `apps.${f}.tools`) ?? { tools: [] },
      } as unknown as MemoryRecord);
      const as = (n: string, over = {}) => ({ gaii: `${n}@node`, owner: n, roles: ['owner', 'operator'], scopes: ['*'], ...over });
      expect({ name, carol: await read(as(w.carol), w.carol, 'coded.html') }).toEqual({ name, carol: ['buy'] });
      expect({ name, free: await read(as(w.carol), w.carol, 'free.html') }).toEqual({ name, free: [] });
      expect({ name, bob: await read(as(w.bob), w.carol, 'team.html') }).toEqual({ name, bob: ['peek', 'buy'] });
      expect({ name, visitor: await read(as(w.bob, { anonymous: true }), w.carol, 'team.html') }).toEqual({ name, visitor: ['buy'] });
      expect({ name, foreign: await read(as(w.alice, { gaii: `${w.alice}@elsewhere` }), w.carol, 'coded.html') }).toEqual({ name, foreign: ['buy'] });
      expect({ name, own: await read(as(w.carol), w.alice, 'coded.html') }).toEqual({ name, own: ['peek', 'buy'] });
    }
  });

  it('leave the capability list at once when the app gets a code or opens for some', async () => {
    for (const { name, storage: s } of provs) {
      const w = await world(s);
      for (const [f, change] of [['open.html', { access_code: 'letmein' }], ['team.html', { open_to: 'signed-in' }]] as const) {
        const id = (t: string) => `app-tool:${w.alice}/${f}:${t}`;
        for (const t of ['peek', 'buy']) await s.createCapability({
          id: id(t), name: t, summary: 'x', ownerGhii: `${w.alice}@node`, visibility: 'public', scope: 'local', status: 'active',
          rejectionReason: null, deprecationMessage: null, replacedBy: null,
          source: { type: 'app-tool', ref: id(t), version: '1' }, authRequired: 'registered', callable: true,
          inputSchema: null, outputSchema: null, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
          examples: [], dependencies: [], schemaHash: '', webhookUrl: null, cost: null, trustRequired: null,
          trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
          redactedFields: [], operatorOverride: null,
          stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
          tags: [], createdAt: now, updatedAt: now,
        } as CapabilityRecord);
        const out = await applyOwnerSettingsUpdate(s, config, { ownerGaii: `${w.alice}@node`, ownerName: w.alice, filename: f, callerGaii: `${w.alice}@node` }, change);
        expect(out).toHaveProperty('notes');
        expect({ name, f, peek: await s.getCapability(id('peek')), buy: (await s.getCapability(id('buy')))?.id }).toEqual({ name, f, peek: null, buy: id('buy') });
      }
    }
  });
});
