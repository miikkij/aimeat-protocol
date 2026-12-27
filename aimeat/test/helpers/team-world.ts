/**
 * @file test/helpers/team-world.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An in-memory node with accounts and teams made by the real setup, for unit tests of
 *   services/team. Each account has one agent named claude.
 * @structure TeamWorld · makeTeamWorld
 * @usage const w = await makeTeamWorld(); const team = await w.team('alice', 'Sales'); await w.join(team, 'alice', 'bob');
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (secaudit-80b).
 */
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentSessionCaller, callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { proposeToTeam } from '../../src/services/team/proposals.js';
import { workplaceKey, WORKPLACE_SPEC } from '../../src/services/agent/ties.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { writeWorkspaceDraftsOp } from '../../src/services/workspace/tool-ops.js';
import { workspaceCallerOf } from '../../src/services/workspace/ops-caller.js';

export interface TeamNotice { type?: string; title?: string; body?: string; i18n?: unknown }

export interface TeamWorld {
  storage: Storage;
  config: AimeatConfig;
  deps: { storage: Storage; config: AimeatConfig };
  ghii(name: string): string;
  /** The person in person, and their agent. */
  as(name: string): CallerContext;
  ai(name: string, scopes?: string[]): CallerContext;
  team(lead: string, name: string): Promise<string>;
  join(org: string, inviter: string, name: string): Promise<void>;
  /** Matters written into a team as one of its members; answers the record ids. */
  matters(org: string, who: string, items: Record<string, unknown>[]): Promise<string[]>;
  /** One record written into a space of a team by hand, as any member may. */
  byHand(org: string, who: string, place: 'shared' | 'decisions' | 'waiting', value: Record<string, unknown> & { id: string }): Promise<void>;
  /** The person's agent claude works for this team. */
  worksFor(name: string, org: string): Promise<void>;
  /** The notices of a person whose type starts with `type`. */
  notices(name: string, type?: string): Promise<TeamNotice[]>;
  app(owner: string, filename: string, name: string): Promise<void>;
}

const SPACE = { shared: 'item', decisions: 'decision', waiting: 'waiting' } as const;
const SCOPES = ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'messages:send', 'messages:send-as-owner'];

export async function makeTeamWorld(over: Partial<AimeatConfig> = {}, people: readonly string[] = ['alice', 'bob', 'carol', 'dave', 'erin']): Promise<TeamWorld> {
  const config: AimeatConfig = { ...loadConfig().config, ...over };
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const deps = { storage, config };
  const ghii = (name: string) => `${name}@${config.nodeId}`;
  const as = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);
  const at = new Date().toISOString();
  for (const name of people) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: name, nodeId: config.nodeId, ghii: ghii(name), displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: at, updatedAt: at });
    await storage.createAgent({ name: 'claude', owner: name, gaii: `claude#${ghii(name)}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: at, lastSeen: at, mcpClient: 'claude-code' } as never);
  }
  return {
    storage, config, deps, ghii, as,
    ai: (name, scopes = SCOPES) => agentSessionCaller(`claude#${ghii(name)}`, name, scopes, config.nodeId, storage),
    async team(lead, name) {
      const made = await teamSetupForCaller(deps, as(lead), { dry_run: false, teams: [{ name, language: 'en' }] });
      if (!made.ok) throw new Error(made.message);
      return made.teams[0].organism_id!;
    },
    async join(org, inviter, name) {
      const [organism, record] = [(await storage.getOrganism(org))!, (await readTeamRecord(storage, org))!];
      await addOrganismMember(storage, config, { organism, inviterGhii: inviter, inviteeRaw: name, role: 'member', workspaces: grantsOf(record) });
    },
    matters: async (org, who, items) => (await proposeToTeam(deps, as(who), org, items, true)).written.map(w => w.record),
    async byHand(org, who, place, value) {
      const c = as(who);
      const got = await writeWorkspaceDraftsOp(deps, workspaceCallerOf({ principal: c.principal, ownerName: c.owner, roles: [...c.roles], scopes: c.scopes }, config), {
        organismId: org, ws: (await readTeamRecord(storage, org))!.workspaces[place], items: [{ space: SPACE[place], id: value.id, value: place === 'waiting' ? { kind: 'approve', ...value } : value }], pipeline: 'test',
      });
      if (!got.ok) throw new Error(got.message);
    },
    async worksFor(name, org) {
      const value = { type: 'aimeat.agent.workplace', spec: WORKPLACE_SPEC, agentName: 'claude', organismId: org, workspaceId: (await readTeamRecord(storage, org))!.workspaces.shared, since: at, setBy: ghii(name) };
      await storage.setMemory({ key: workplaceKey('claude'), ownerGaii: ghii(name), value, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    },
    notices: async (name, type = 'team_') => (await storage.listMemory(ghii(name), { prefix: 'notif.' }))
      .map(r => r.value as TeamNotice).filter(n => String(n.type).startsWith(type)),
    async app(owner, filename, name) {
      await storage.createApp({
        ownerGaii: ghii(owner), ownerName: owner, filename, versionNumber: 1, manifest: { name, description: '', tags: [] },
        mimeType: 'text/html', size: 6, payload: Buffer.from('<html>').toString('base64'), publicRead: true, access: 'signed-in', createdAt: at, updatedAt: at,
      } as never);
    },
  };
}
