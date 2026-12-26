/**
 * @file test/unit/workplace-names-membership.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names of an organism and its workspace go to its members only (services/agent/ties.ts
 *   readAgentTies, services/task/outcome.ts): after the owner left, their agent's page does not say that
 *   work goes there, and a finished task names the places it was shared with by id. While they are a
 *   member both give the names, another place of theirs keeps its names, and the stored choice comes back
 *   when they join again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workplace-names-membership.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, lead 5).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentTaskRecord } from '../../src/storage/interface.js';
import { readAgentTies, readWorkplace } from '../../src/services/agent/ties.js';
import { setWorkplace } from '../../src/services/agent/workplace.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { leaveOrganism } from '../../src/services/organism/lifecycle.js';
import { taskOutcome } from '../../src/services/task/outcome.js';
import { ORG, WS, aiOf, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

const at = new Date().toISOString();
const OTHER = 'org-other';
let w: RiskWorld;
let task: AgentTaskRecord;
const places = async () => (await readAgentTies(w.deps, 'bob')).workplaces;
const sharedWith = async () => (await taskOutcome(w.storage, task, { withPlace: true }))!.shared_with;
const leave = async () => leaveOrganism(w.deps, (await w.storage.getOrganism(ORG))!, 'bob');

beforeEach(async () => {
  w = await makeRiskWorld();
  await w.storage.createOrganism({
    id: OTHER, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: 'bob', admins: ['bob'], members: ['bob'], agentGaiis: [], boardId: 'b2',
    joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${OTHER}`, createdAt: at, updatedAt: at,
  } as never);
  await w.storage.createMembership({ id: 'm-choir', organismId: OTHER, ghii: 'bob', role: 'creator', status: 'active', joinedAt: at });
  await w.put(ghii('bob'), `organism.${OTHER}.meta.workspaces`, { workspaces: [{ id: 'ws-choir', name: 'Songs', createdAt: at, createdBy: 'bob' }] });
  for (const [name, organismId, workspaceId] of [['claude', ORG, WS], ['scribe', OTHER, 'ws-choir']]) {
    await w.storage.createAgent({
      name, owner: 'bob', gaii: `${name}#${ghii('bob')}`, publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at,
    } as never);
    expect((await setWorkplace(w.deps, { principal: ghii('bob'), ownerName: 'bob', roles: ['owner'], scopes: [] }, name!, { organismId, workspaceId })).ok).toBe(true);
  }
  // A finished task whose result is shared with both places.
  const agent = aiOf('bob').principal;
  await w.put(agent, 'reports.weekly', { text: 'x' }, { visibility: 'workspace', workspaceRef: `${ORG}/${WS} ${OTHER}/ws-choir` } as never);
  await w.storage.createAgentTask({
    id: 't1', agentGaii: agent, ownerGaii: ghii('bob'), createdBy: ghii('bob'), title: 'Weekly report', description: 'x', scope: [], rules: [],
    verification: { userExpects: 'a report', technicalChecks: [] }, todos: [], status: 'done', deliverableKey: 'reports.weekly', createdAt: at, updatedAt: at, lastEventAt: at,
  } as unknown as AgentTaskRecord);
  task = (await w.storage.getAgentTask('t1'))!;
});
afterEach(() => { w.close(); });

const CHOIR = { organism_id: OTHER, organism_name: 'Choir', workspace_id: 'ws-choir', workspace_name: 'Songs' };
const NOTES = { organism_id: ORG, organism_name: 'Org', workspace_id: WS, workspace_name: 'Notes' };

describe('the names of the places an agent\'s work goes to', () => {
  it('usage: a member\'s agents and finished tasks name every place', async () => {
    expect(await places()).toMatchObject({ claude: NOTES, scribe: CHOIR });
    expect(await sharedWith()).toEqual([NOTES, CHOIR]);
  });

  it('after the owner left, the place is not named, and the names of their other place stay', async () => {
    await leave();
    await w.storage.updateOrganism(ORG, { name: 'A name given later' } as never);
    const ties = await places();
    expect(ties.claude).toBeUndefined();
    expect(ties.scribe).toMatchObject(CHOIR);
    expect(await sharedWith()).toEqual([{ organism_id: ORG, organism_name: ORG, workspace_id: WS, workspace_name: WS }, CHOIR]);
  });

  it('usage: the choice stays stored, and the names are back when the owner joins again', async () => {
    await leave();
    expect((await readWorkplace(w.storage, ghii('bob'), 'claude'))?.organismId).toBe(ORG);
    await addOrganismMember(w.storage, w.config, { organism: (await w.storage.getOrganism(ORG))!, inviterGhii: 'dave', inviteeRaw: 'bob', role: 'member' } as never);
    expect((await places()).claude).toMatchObject(NOTES);
    expect(await sharedWith()).toEqual([NOTES, CHOIR]);
  });
});
