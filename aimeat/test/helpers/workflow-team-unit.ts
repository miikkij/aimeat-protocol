/**
 * @file test/helpers/workflow-team-unit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace with members on a real SQLite storage, for unit tests of workspace workflows: an
 *   organism, one workspace with a record space, its members' accounts, and a draft and a publish through the
 *   services the routes and the MCP tools call. The engine is the one of workflow-engine-unit.ts.
 * @structure workflowTeamUnit() · questionStep() · ORG · WS · spaceKey()
 * @usage
 *   const t = await workflowTeamUnit({ alice: 'creator', bob: 'admin', carol: 'member' });
 *   await t.draft('alice', 'digest', { steps: [questionStep('ask', { owner: 'bob' })] }); await t.publish('alice', 'digest');
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40).
 */
import { randomUUID } from 'node:crypto';
import { workflowUnit } from './workflow-engine-unit.js';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';
import type { OrganismRecord, OrganismMembershipRecord, OwnerRecord, GHIIRecord, MemoryRecord, Storage } from '../../src/storage/interface.js';
import { callerFromAuth, agentSessionCaller, type CallerContext } from '../../src/services/caller-context.js';
import { saveTeamDraft, publishTeamWorkflow } from '../../src/services/workflow/team-store.js';
import { installedIdOf } from '../../src/services/workflow/team-registry.js';
import type { WorkflowStep } from '../../src/models/workflow-schemas.js';

export const TEAM_NODE = 'unit-node';
export const ORG = 'org-1';
export const WS = 'ws-one';
/** A record of the workspace's own space, where a step's answer goes. */
export const spaceKey = (id: string, ws = WS): string => `organism.${ORG}.w.${ws}.laskut.${id}`;

/** A question put to a member, a role or a group, answered into the workspace's record space. */
export const questionStep = (id: string, by: Record<string, string>, action: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): WorkflowStep => ({
  id, description: id, required_to_function: 'none', by, ...extra,
  action: { kind: 'human-input', question: { prompt: 'Is it ready?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }, answer_to_key: spaceKey(`${id}-{run}`), ...action },
} as unknown as WorkflowStep);

type Role = 'creator' | 'admin' | 'member';

export interface TeamUnitOptions {
  storage?: Storage;
  config?: Partial<AimeatConfig>;
  /** The workspaces and who made each (default: `ws-one`, by the organism's creator). */
  workspaces?: Record<string, string>;
  /** The workspaces that only the organism's managers and the workspace's creator read; every member reads another one. */
  closed?: string[];
}

export async function workflowTeamUnit(people: Record<string, Role>, over: TeamUnitOptions = {}) {
  const w = workflowUnit({ ...(over.storage ? { storage: over.storage } : {}), config: { ...loadConfig().config, nodeId: TEAM_NODE, aiProvenance: false, ...over.config } });
  const { storage, config } = w;
  const at = new Date(Date.now() - 86_400_000).toISOString();
  const ghii = (name: string): string => `${name}@${TEAM_NODE}`;
  const names = Object.keys(people);
  const creator = names.find(n => people[n] === 'creator') ?? names[0]!;

  const account = async (name: string): Promise<void> => {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${randomUUID()}`, roles: ['owner'], createdAt: at } as unknown as OwnerRecord);
    await storage.createGHII({ ghii: ghii(name), username: name, nodeId: TEAM_NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as unknown as GHIIRecord);
  };
  const join = async (name: string, role: Role = 'member'): Promise<void> => {
    await storage.createMembership({ id: randomUUID(), organismId: ORG, ghii: name, role, status: 'active', joinedAt: at, createdAt: at, updatedAt: at } as unknown as OrganismMembershipRecord);
  };
  for (const name of names) await account(name);
  await storage.createOrganism({
    id: ORG, name: 'Team', description: 'x', type: 'project', interests: [], creatorGhii: creator, createdBy: creator, owners: [creator],
    admins: names.filter(n => people[n] === 'admin'), members: names, agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 50, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
  } as unknown as OrganismRecord);
  for (const name of names) await join(name, people[name]);

  /** `ws id → its creator`; each has the spaces a workflow needs and one record space. */
  const workspaces = over.workspaces ?? { [WS]: creator };
  const byCreator = new Map<string, Array<{ id: string; name: string; createdAt: string; createdBy: string }>>();
  for (const [id, by] of Object.entries(workspaces)) byCreator.set(by, [...(byCreator.get(by) ?? []), { id, name: id, createdAt: at, createdBy: by }]);
  for (const [by, list] of byCreator) await w.put(`organism.${ORG}.meta.workspaces`, { workspaces: list }, ghii(by));
  const record = (value: unknown, key: string, owner: string, visibility: string): Promise<unknown> =>
    storage.setMemory({ key, ownerGaii: owner, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as unknown as MemoryRecord);
  for (const [id, by] of Object.entries(workspaces)) {
    await record({
      manifestVersion: '1', name: id, kind: 'project',
      objectTypes: [
        { name: 'lasku', namespace: 'laskut', mode: 'records', writeRole: 'member', versioned: true },
        { name: 'workflow', namespace: 'shared.workflows', mode: 'records', writeRole: 'member', versioned: true },
        { name: 'workflow-run', namespace: 'shared.workflow-runs', backing: 'rows', writeRole: 'owner', cardinality: 'many', versioned: false },
        { name: 'workflow-data', namespace: 'shared.workflow-data', mode: 'records', writeRole: 'member', versioned: true },
      ],
    }, `organism.${ORG}.w.${id}.meta.manifest`, ghii(by), over.closed?.includes(id) ? 'private' : 'members');
  }

  const person = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: ['*'] }, TEAM_NODE, storage);
  const agentOf = (name: string, agent: string, scopes: string[]): CallerContext => agentSessionCaller(`${agent}#${name}@${TEAM_NODE}`, name, scopes, TEAM_NODE, storage);
  const callerOf = (who: CallerContext) => ({ roles: [...who.roles], scopes: [...who.scopes], principal: who.principal });
  const definition = (def: Record<string, unknown>) => ({ title: 'Digest', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', ...def });
  const at1 = (ws = WS) => ({ organism: ORG, ws });
  /** The workflows the publish installed, and the copies whose triggers it dropped. */
  const installs: string[] = [];
  const dropped: string[] = [];
  return {
    ...w, creator, ghii, person, agentOf, callerOf, account, join, definition, installs, dropped, where: at1,
    installedId: (id: string, ws = WS): string => installedIdOf(ORG, ws, id),
    draft: (name: string, id: string, def: Record<string, unknown>, ws = WS) => saveTeamDraft({ storage, config }, person(name), at1(ws), id, definition(def)),
    publish: (name: string, id: string, expect: { version?: number; at?: string } = {}, ws = WS) => publishTeamWorkflow({ storage, config }, person(name), at1(ws), id, callerOf(person(name)), {
      afterInstall: async (_def, holder) => { installs.push(holder); },
      beforeMove: async (_id, from) => { dropped.push(from); },
    }, expect),
    /** The membership ends, as a leave or a removal ends it (`join` brings the person back). */
    leave: async (name: string): Promise<void> => {
      await storage.deleteMembership((await storage.getMembership(ORG, name))!.id);
    },
  };
}
