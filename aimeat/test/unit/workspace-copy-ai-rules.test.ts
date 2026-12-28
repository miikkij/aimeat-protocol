/**
 * @file test/unit/workspace-copy-ai-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What happens to the permission to use AI on a workspace's material, and to its
 *   classification labels, when the workspace is exported and imported, alone or in an organism's
 *   bundle, on an in-memory node: the permission comes along where the importer may set it or the
 *   organism is the same, never loosens what holds there, and is named in the answer otherwise.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-copy-ai-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZipArchive } from 'archiver';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentSessionCaller, callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { initClassificationAudit, resetClassificationAudit } from '../../src/services/classification/audit.js';
import { memoryTarget, setLabel } from '../../src/services/classification/labels.js';
import { readerFor, systemReader } from '../../src/services/classification/reader.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { readTeamRecord, type TeamRecord } from '../../src/services/team-record/record.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { createOrganismRecord } from '../../src/services/organism/lifecycle.js';
import { readPermission, setPermission } from '../../src/services/ai-permission/service.js';
import { readAiPermission } from '../../src/services/ai-permission-record/record.js';
import { exportWorkspace, type WorkspaceExportJson } from '../../src/services/workspace/operations/export.js';
import { importWorkspace, unzipBuffer } from '../../src/services/workspace/operations/import.js';
import { exportOrganism } from '../../src/services/organism-transfer/export.js';
import { importOrganism } from '../../src/services/organism-transfer/import.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let org = '';
let team!: TeamRecord;
let ws = '';
const ghii = (name: string) => `${name}@${config.nodeId}`;
const person = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);
const agentOf = (owner: string, name = 'claude'): CallerContext => agentSessionCaller(`${name}#${ghii(owner)}`, owner, ['organism:read', 'memory:read'], config.nodeId, storage);
const importer = (name: string) => ({ importerGaii: ghii(name), importerOwner: name, caller: { principal: ghii(name), targetGaii: ghii(name), owner: name, roles: ['owner'], scopes: [] } });
const GIVER = 'Erin Buyer, Harbour Ltd';

// alice leads the team, bob manages it too, carol is a member. Each has two AIs: claude-code and copilot.
beforeEach(async () => {
  config = { ...loadConfig().config, approvedClients: false, approvedClientList: [] };
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  resetClassificationAudit();
  initClassificationAudit(storage);
  const now = new Date().toISOString();
  for (const n of ['alice', 'bob', 'carol', 'dave']) {
    await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createGHII({ username: n, nodeId: config.nodeId, ghii: ghii(n), displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
    for (const [name, mcpClient] of [['claude', 'claude-code'], ['cop', 'copilot']] as const) {
      await storage.createAgent({ name, owner: n, gaii: `${name}#${ghii(n)}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
      await storage.updateAgent(`${name}#${ghii(n)}`, { mcpClient } as never);
    }
  }
  const made = await teamSetupForCaller(deps, person('alice'), { dry_run: false, teams: [{ name: 'Harbour project', language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  org = made.teams[0].organism_id!;
  team = (await readTeamRecord(storage, org))!;
  ws = team.workspaces.shared;
  for (const [n, role] of [['bob', 'admin'], ['carol', 'member']] as const) {
    await addOrganismMember(storage, config, { organism: (await storage.getOrganism(org))!, inviterGhii: 'alice', inviteeRaw: n, role, workspaces: grantsOf(team).filter(g => role === 'admin' || g.ws !== team.workspaces.decisions) });
  }
});
afterEach(() => resetClassificationAudit());

const allow = (input: Record<string, unknown>, where = org, who = 'alice') => setPermission(deps, person(who), where, { given_by: GIVER, ...input });
const exported = async (who = 'alice', id = ws): Promise<Buffer> => (await exportWorkspace(storage, config, {
  orgId: org, ws: id, exporterGaii: ghii(who), callerSub: ghii(who), exportedAt: new Date().toISOString(), reader: systemReader(deps, ghii(who)),
})).buffer;
const contentOf = async (zip: Buffer): Promise<WorkspaceExportJson> => JSON.parse((await unzipBuffer(zip)).get('workspace.json')!.toString('utf8'));
const zipOf = async (json: unknown): Promise<Buffer> => {
  const archive = new ZipArchive();
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => { archive.on('data', (c: Buffer) => chunks.push(c)); archive.on('end', () => resolve(Buffer.concat(chunks))); archive.on('error', reject); });
  archive.append(JSON.stringify(json), { name: 'workspace.json' });
  void archive.finalize();
  return done;
};
const restore = (zip: Buffer, who = 'alice', orgId = org, cfg = config) => importWorkspace(storage, cfg, { orgId, zip, ...importer(who) });
const ownRule = async (orgId: string, id: string) => (await readAiPermission(storage, orgId)).workspaces[id];
/** What this AI is shown of the workspace's own manifest. */
const reads = async (who: CallerContext, orgId: string, id: string): Promise<boolean> =>
  (await readerFor(deps, who.auth).show([memoryTarget(ghii('alice'), `organism.${orgId}.w.${id}.notes.one`)], t => t)).length === 1;
const organismOf = async (owner: string, members: string[] = []): Promise<string> => {
  const r = await createOrganismRecord(deps, owner, { name: `${owner}'s place`, visibility: 'private' });
  if (!r.ok) throw new Error(r.message);
  for (const m of members) await addOrganismMember(storage, config, { organism: (await storage.getOrganism(r.organism.id))!, inviterGhii: owner, inviteeRaw: m, role: 'member' });
  return r.organism.id;
};
const told = async (name: string) => (await storage.listAllMemory({ prefix: 'notif.', limit: 500 })).items
  .filter(r => r.ownerGaii === ghii(name)).map(r => (r.value as { type?: string }).type ?? '').filter(t => t.startsWith('ai_permission'));

describe('one workspace, exported and imported', () => {
  it('keeps its own permission in the same organism, and the managers and the answer say so', async () => {
    await allow({ allow: 'none', ws });
    expect(await reads(agentOf('carol'), org, ws)).toBe(false);
    const before = (await told('bob')).length;
    const back = await restore(await exported());
    expect(await reads(agentOf('carol'), org, back.ws)).toBe(false);
    expect(await ownRule(org, back.ws)).toMatchObject({ allow: 'none', given_by: GIVER, by: 'alice' });
    expect(back.considerations).toHaveLength(1);
    expect(back.considerations![0]).toMatch(/no AI/i);
    expect((await told('bob')).length).toBe(before + 1);
    expect((await readPermission(deps, person('alice'), org)).history![0]).toMatchObject({ by: 'alice', ws: back.ws, rule: { allow: 'none' } });
  });

  it('takes the organism\'s permission along to another organism the importer manages', async () => {
    await allow({ allow: 'named', programs: ['claude-code'], until: '2099-06-30', note: 'by mail' });
    const other = await organismOf('alice');
    const back = await restore(await exported(), 'alice', other);
    expect(await ownRule(other, back.ws)).toMatchObject({ allow: 'named', programs: ['claude-code'], until: '2099-06-30', given_by: GIVER, note: 'by mail' });
    expect(await reads(agentOf('alice'), other, back.ws)).toBe(true);
    expect(await reads(agentOf('alice', 'cop'), other, back.ws)).toBe(false);
    expect((await readAiPermission(storage, other)).organism).toBeNull();
  });

  it('is named in the answer, with whom to ask, where the importer may not set it', async () => {
    await allow({ allow: 'none', ws });
    const other = await organismOf('dave', ['alice']);
    const back = await restore(await exported(), 'alice', other);
    expect(await ownRule(other, back.ws)).toBeUndefined();
    expect(back.considerations).toHaveLength(1);
    expect(back.considerations![0]).toMatch(/no AI/i);
    expect(back.considerations![0]).toContain(GIVER);
    expect(back.considerations![0]).toContain('dave');
  });

  it('never opens more than the organism\'s own permission does, whatever the archive says', async () => {
    await allow({ allow: 'named', programs: ['claude-code'] });
    const json = await contentOf(await exported('carol'));
    for (const forged of [{ allow: 'approved', programs: [] }, { allow: 'named', programs: ['copilot', 'claude-code'] }, { allow: 'named', programs: ['copilot'] }, { allow: 'everything', programs: [] }]) {
      const back = await restore(await zipOf({ ...json, aiPermission: { ...forged, given_by: 'x', until: null, note: '', from: 'workspace' } }), 'carol');
      expect(await reads(agentOf('carol', 'cop'), org, back.ws), JSON.stringify(forged)).toBe(false);
    }
  });

  it('takes the part that both allow, to the earlier day', async () => {
    await allow({ allow: 'named', programs: ['claude', 'copilot'], ws, until: '2099-06-30' });
    const zip = await exported();
    await allow({ allow: 'named', programs: ['claude-code'], until: '2099-03-31' });
    const back = await restore(zip);
    expect(await ownRule(org, back.ws)).toBeUndefined();
    expect(await reads(agentOf('carol', 'cop'), org, back.ws)).toBe(false);
    await allow({ allow: 'named', programs: ['claude-code', 'cursor'], until: '2100-01-31' });
    expect(await ownRule(org, (await restore(zip)).ws)).toMatchObject({ allow: 'named', programs: ['claude-code'], until: '2099-06-30' });
  });

  it('lets the organism\'s permission hold when it is as strict, and says that the workspace had one', async () => {
    await allow({ allow: 'approved', ws });
    const zip = await exported();
    await allow({ allow: 'none' });
    const back = await restore(zip);
    expect(await ownRule(org, back.ws)).toBeUndefined();
    expect(await reads(agentOf('carol'), org, back.ws)).toBe(false);
    expect(back.considerations).toHaveLength(1);
  });

  it('an ended permission stays ended in the copy', async () => {
    await allow({ allow: 'approved', ws });
    const json = await contentOf(await exported());
    const back = await restore(await zipOf({ ...json, aiPermission: { ...json.aiPermission, until: '2020-01-31' } }));
    expect(await reads(agentOf('carol'), org, back.ws)).toBe(false);
    expect(back.considerations![0]).toContain('2020-01-31');
  });

  it('with no permission written down, brings none and says nothing, as an archive from before does', async () => {
    const zip = await exported();
    expect(await contentOf(zip)).not.toHaveProperty('aiPermission');
    const back = await restore(zip);
    expect(back).not.toHaveProperty('considerations');
    expect(await reads(agentOf('carol'), org, back.ws)).toBe(true);
    expect((await readAiPermission(storage, org)).history).toEqual([]);
  });

  it('a restore that is refused leaves no permission of a workspace that is not there', async () => {
    await allow({ allow: 'none', ws });
    const zip = await exported();
    const before = await readAiPermission(storage, org);
    await expect(restore(zip, 'alice', org, { ...config, structureLocksMaxPerOrganism: 1 })).rejects.toThrow(/Nothing was restored/);
    expect(await readAiPermission(storage, org)).toEqual(before);
  });
});

describe('an organism\'s bundle', () => {
  const bundle = async () => (await exportOrganism(storage, config, { orgId: org, exporterGaii: ghii('alice'), callerSub: ghii('alice'), exportedAt: new Date().toISOString(), reader: systemReader(deps, ghii('alice')) })).buffer;

  it('comes back with the organism\'s permission and each workspace\'s own, as they were', async () => {
    await allow({ allow: 'named', programs: ['claude-code'] });
    await allow({ allow: 'none', ws });
    // The customer allowed more in one place than in the others.
    await allow({ allow: 'approved', ws: team.workspaces.decisions });
    const back = await importOrganism(storage, config, { zip: await bundle(), ...importer('alice') });
    const now = await readAiPermission(storage, back.organism_id);
    const newWs = (from: string) => back.workspaces.find(w => w.from === from)!.ws;
    expect(now.organism).toMatchObject({ allow: 'named', programs: ['claude-code'], given_by: GIVER });
    expect(Object.fromEntries(Object.entries(now.workspaces).map(([id, r]) => [id, r.allow]))).toEqual({ [newWs(ws)]: 'none', [newWs(team.workspaces.decisions)]: 'approved' });
    expect(await reads(agentOf('alice'), back.organism_id, newWs(ws))).toBe(false);
    expect(await reads(agentOf('alice', 'cop'), back.organism_id, newWs(team.workspaces.waiting))).toBe(false);
    expect(await reads(agentOf('alice', 'cop'), back.organism_id, newWs(team.workspaces.decisions))).toBe(true);
    expect(back.considerations!.filter(c => c.includes('to use AI'))).toHaveLength(3);
  });

  it('without a permission comes back without one', async () => {
    const back = await importOrganism(storage, config, { zip: await bundle(), ...importer('alice') });
    expect(await readAiPermission(storage, back.organism_id)).toMatchObject({ organism: null, workspaces: {}, history: [] });
    expect((back.considerations ?? []).filter(c => /to use AI|label/i.test(c))).toEqual([]);
  });
});

describe('the classification labels', () => {
  it('do not come along, and the answer says how many items had one', async () => {
    const key = `organism.${org}.w.${ws}.meta.readme`;
    const at = new Date().toISOString();
    await storage.setMemory({ key, ownerGaii: ghii('alice'), value: { markdown: 'Read this first.' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    const actor = { principal: ghii('alice'), ownerGhii: ghii('alice'), ownerName: 'alice', kind: 'human' } as never;
    await setLabel(deps, actor, memoryTarget(ghii('alice'), key), { label: 'sisainen' });
    const back = await restore(await exported());
    expect(back.considerations).toHaveLength(1);
    expect(back.considerations![0]).toMatch(/1 .*label/);
    expect(await storage.getContentLabel(memoryTarget(ghii('alice'), `organism.${org}.w.${back.ws}.meta.readme`))).toBeUndefined();
    expect(back.carried).toEqual([{ ws: back.ws, name: expect.any(String), labels: { items: 1, workspace: false } }]);
  });
});

describe('the answer as data, for a page that says it in the reader\'s language', () => {
  const rule = { allow: 'none', programs: [], until: null, ended: false, given_by: GIVER };

  it('a permission that came along, and one that allows less than the archive', async () => {
    await allow({ allow: 'none', ws });
    const zip = await exported();
    const back = await restore(zip);
    expect(back.carried).toEqual([{ ws: back.ws, name: expect.any(String), permission: { state: 'set', rule } }]);
    const json = await contentOf(zip);
    await allow({ allow: 'named', programs: ['claude-code', 'cursor'] });
    const less = await restore(await zipOf({ ...json, aiPermission: { ...json.aiPermission, allow: 'named', programs: ['claude-code', 'copilot'] } }));
    expect(less.carried![0].permission).toEqual({ state: 'narrowed', rule: { ...rule, allow: 'named', programs: ['claude-code'] } });
  });

  it('one the importer may not write down names whom to ask and what holds there', async () => {
    await allow({ allow: 'none', ws });
    const zip = await exported();
    const other = await organismOf('dave', ['alice']);
    expect((await restore(zip, 'alice', other)).carried![0].permission).toEqual({ state: 'not_set', rule, here: null, ask: ['dave'] });
    await allow({ allow: 'local' }, other, 'dave');
    expect((await restore(zip, 'alice', other)).carried![0].permission).toMatchObject({ state: 'not_set', rule, here: { allow: 'local', ended: false } });
  });

  it('one that gives way to the organism\'s own, and one that has ended', async () => {
    await allow({ allow: 'approved', ws });
    const zip = await exported();
    const json = await contentOf(zip);
    expect((await restore(await zipOf({ ...json, aiPermission: { ...json.aiPermission, until: '2020-01-31' } }))).carried![0].permission!.rule).toMatchObject({ until: '2020-01-31', ended: true });
    await allow({ allow: 'none' });
    expect((await restore(zip)).carried![0].permission).toMatchObject({ state: 'place_holds', rule: { allow: 'approved' }, here: { allow: 'none' } });
  });

  it('is absent when there is nothing to tell, and a bundle has one per place, the organism first', async () => {
    expect(await restore(await exported())).not.toHaveProperty('carried');
    await allow({ allow: 'named', programs: ['claude-code'] });
    await allow({ allow: 'none', ws });
    const zip = (await exportOrganism(storage, config, { orgId: org, exporterGaii: ghii('alice'), callerSub: ghii('alice'), exportedAt: new Date().toISOString(), reader: systemReader(deps, ghii('alice')) })).buffer;
    const back = await importOrganism(storage, config, { zip, ...importer('alice') });
    expect(back.carried!.map(c => [c.ws, c.permission!.rule.allow])).toEqual([[null, 'named'], [back.workspaces.find(w => w.from === ws)!.ws, 'none']]);
  });
});
