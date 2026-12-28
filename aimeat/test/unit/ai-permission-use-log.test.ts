/**
 * @file test/unit/ai-permission-use-log.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a manager is told of the permission to use AI on an organism's material, on an
 *   in-memory node: the use of 90 days added up over the whole log, the approvals of AI-written work
 *   after the approver's account is erased, and which workspaces the short permission line names to whom.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-permission-use-log.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ClassificationAuditRow, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentSessionCaller, callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { flushClassificationAudit, initClassificationAudit, recordClassificationAudit, resetClassificationAudit } from '../../src/services/classification/audit.js';
import { teamSetupForCaller, teamStatusForCaller } from '../../src/services/team/for-caller.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { readTeamRecord, type TeamRecord } from '../../src/services/team-record/record.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { noteResultApproved } from '../../src/services/ai-permission/results.js';
import { permissionLine } from '../../src/services/ai-permission/in-short.js';
import { readPermission, setPermission } from '../../src/services/ai-permission/service.js';

const DAY = 86_400_000;
let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let org = '';
let team!: TeamRecord;
const ghii = (name: string) => `${name}@${config.nodeId}`;
const person = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);
const agentOf = (owner: string): CallerContext => agentSessionCaller(`claude#${ghii(owner)}`, owner, ['organism:read', 'memory:read'], config.nodeId, storage);

// alice leads the team, bob manages it too, carol is a member. The team has a workspace that carol may not read.
beforeEach(async () => {
  config = { ...loadConfig().config, approvedClients: false, approvedClientList: [] };
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  resetClassificationAudit();
  initClassificationAudit(storage);
  const now = new Date().toISOString();
  for (const n of ['alice', 'bob', 'carol']) {
    await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createGHII({ username: n, nodeId: config.nodeId, ghii: ghii(n), displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
    await storage.createAgent({ name: 'claude', owner: n, gaii: `claude#${ghii(n)}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
    await storage.updateAgent(`claude#${ghii(n)}`, { mcpClient: 'claude-code' } as never);
  }
  const made = await teamSetupForCaller(deps, person('alice'), { dry_run: false, teams: [{ name: 'Harbour project', language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  org = made.teams[0].organism_id!;
  team = (await readTeamRecord(storage, org))!;
  for (const [n, role] of [['bob', 'admin'], ['carol', 'member']] as const) {
    await addOrganismMember(storage, config, { organism: (await storage.getOrganism(org))!, inviterGhii: 'alice', inviteeRaw: n, role, workspaces: grantsOf(team).filter(g => role === 'admin' || g.ws !== team.workspaces.decisions) });
  }
});
afterEach(() => resetClassificationAudit());

const row = (over: Partial<ClassificationAuditRow>): ClassificationAuditRow => ({
  id: randomUUID(), minute: '', scope: `organism:${org}`, ownerGaii: null, kind: 'memory', key: `ai-permission:${team.workspaces.shared}`,
  label: 'permission:approved', reader: 'program:copilot', readerKind: 'ai', action: 'shown', purpose: null, count: 1, firstAt: '', lastAt: '', ...over,
});
const at = (ms: number, over: Partial<ClassificationAuditRow> = {}) => { const t = new Date(ms).toISOString(); return row({ minute: t, firstAt: t, lastAt: t, ...over }); };
const allow = (input: Record<string, unknown> = {}) => setPermission(deps, person('alice'), org, { allow: 'approved', given_by: 'Erin Buyer, Harbour Ltd', ...input });

describe('the use of 90 days', () => {
  it('is added up over the whole log, however many rows are newer', async () => {
    await allow();
    const now = Date.now();
    await storage.addClassificationAudit([
      at(now - 40 * DAY, { reader: 'program:claude', count: 7 }),
      at(now - 40 * DAY, { reader: 'program:claude', action: 'refused', label: 'permission:named', count: 2 }),
      at(now - 41 * DAY, { reader: 'program:claude', action: 'changed', label: 'permission-result', ownerGaii: ghii('alice'), purpose: 'draft' }),
      at(now - 100 * DAY, { reader: 'program:old', count: 9 }),
      ...Array.from({ length: 1300 }, (_, i) => at(now - DAY - i * 60_000, { count: 2 })),
    ]);
    // Not yet written down: it waits in memory and counts too.
    recordClassificationAudit({ scope: `organism:${org}`, ownerGaii: null, kind: 'memory', key: `ai-permission:${team.workspaces.shared}`, label: 'permission:approved', reader: 'program:claude', readerKind: 'ai', action: 'used', count: 3 });
    const view = await readPermission(deps, person('alice'), org);
    expect(view.use!.find(u => u.ai === 'program:copilot')).toMatchObject({ ws: team.workspaces.shared, read: 2600, used: 0, refused: 0 });
    expect(view.use!.find(u => u.ai === 'program:claude')).toMatchObject({ read: 7, used: 3, refused: 2 });
    expect(view.use!.map(u => u.ai)).toEqual(['program:claude', 'program:copilot']);
    expect(view.results).toEqual([{ ai: 'program:claude', ws: team.workspaces.shared, what: 'draft', by: ghii('alice'), at: new Date(now - 41 * DAY).toISOString() }]);
    expect(view.use_more).toBeUndefined();
  });

  it('is the same with a few rows, place by place, the organism\'s own place included', async () => {
    await allow();
    const now = Date.now();
    await storage.addClassificationAudit([at(now - DAY), at(now - 2 * DAY, { key: 'ai-permission:*', action: 'used', count: 4 })]);
    const view = await readPermission(deps, person('alice'), org);
    expect(view.use).toEqual([
      { ai: 'program:copilot', ws: team.workspaces.shared, read: 1, used: 0, refused: 0, last: new Date(now - DAY).toISOString() },
      { ai: 'program:copilot', ws: null, read: 0, used: 4, refused: 0, last: new Date(now - 2 * DAY).toISOString() },
    ]);
    expect(view.results).toEqual([]);
  });

  it('says so when there are more programs and places than one answer holds', async () => {
    await allow();
    const now = Date.now();
    await storage.addClassificationAudit(Array.from({ length: 1001 }, (_, i) => at(now - DAY - i * 60_000, { reader: `program:p${i}` })));
    const view = await readPermission(deps, person('alice'), org);
    expect(view.use).toHaveLength(1000);
    expect(view.use_more).toBe(true);
  });
});

describe('the approval of AI-written work when the approver\'s account is erased', () => {
  const approve = (who: string) => noteResultApproved(storage, { orgId: org, ws: team.workspaces.shared, writer: `claude#${ghii('carol')}`, approver: ghii(who), what: 'draft' });
  const results = async () => (await readPermission(deps, person('alice'), org)).results!;

  it('stays for the other managers, under the pseudonym that the permission\'s history has', async () => {
    await allow();
    await setPermission(deps, person('bob'), org, { allow: 'approved', given_by: 'Erin Buyer, Harbour Ltd' });
    await approve('bob');
    await flushClassificationAudit();
    await eraseOwner(storage, config.nodeId, 'bob', config);
    const view = await readPermission(deps, person('alice'), org);
    expect(view.results).toHaveLength(1);
    expect(view.results![0]).toMatchObject({ ai: 'program:claude-code', what: 'draft', by: expect.stringMatching(/^erased:/) });
    expect(view.results![0].by).toBe(view.history![0].by);
    expect(JSON.stringify(view)).not.toContain('bob');
  });

  it('stays too when it was given a moment before and waits to be written', async () => {
    await allow();
    await approve('bob');
    await eraseOwner(storage, config.nodeId, 'bob', config);
    expect((await results()).map(r => r.by)).toEqual([expect.stringMatching(/^erased:/)]);
  });

  it('the log of the person\'s own content goes, and another approver\'s row is not touched', async () => {
    await allow();
    await approve('alice');
    await flushClassificationAudit();
    await storage.addClassificationAudit([at(Date.now() - DAY, { scope: ghii('bob'), ownerGaii: ghii('bob'), key: 'notes.mine', label: 'luottamuksellinen' })]);
    await eraseOwner(storage, config.nodeId, 'bob', config);
    expect(await storage.listClassificationAudit({ scope: ghii('bob') })).toEqual([]);
    expect(await storage.listClassificationAudit({ ownerGaii: ghii('bob') })).toEqual([]);
    expect((await results()).map(r => r.by)).toEqual([ghii('alice')]);
  });
});

describe('the permission in short', () => {
  const line = async (who: CallerContext) => {
    const r = await teamStatusForCaller(deps, who, org);
    if (!r.ok) throw new Error(r.message);
    return r.teams[0].ai_permission;
  };

  it('names a workspace with its own rule to whoever may read that workspace, and to nobody else', async () => {
    await allow();
    await allow({ allow: 'none', ws: team.workspaces.decisions });
    await allow({ allow: 'none', ws: team.workspaces.shared });
    for (const who of [person('carol'), agentOf('carol')]) {
      const said = await line(who);
      expect(said).toMatchObject({ allow: 'approved', own_in_workspaces: [team.workspaces.shared] });
      expect(JSON.stringify(said)).not.toContain(team.workspaces.decisions);
    }
    for (const who of [person('alice'), person('bob'), agentOf('alice')]) {
      expect((await line(who))!.own_in_workspaces.sort()).toEqual([team.workspaces.decisions, team.workspaces.shared].sort());
    }
  });

  it('gives another organism the number of such workspaces and no id', async () => {
    await allow({ allow: 'none', ws: team.workspaces.decisions });
    const said = await permissionLine(storage, org);
    expect(said).toMatchObject({ allow: null, own_in_workspaces: [], own_workspaces: 1 });
    expect(JSON.stringify(said)).not.toContain(team.workspaces.decisions);
    expect(await permissionLine(storage, 'no-such-organism')).toBeNull();
  });
});
