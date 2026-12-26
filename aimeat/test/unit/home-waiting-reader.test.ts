/**
 * @file test/unit/home-waiting-reader.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the waiting list (services/home/waiting.ts) gives to an AI. The waiting tasks of the
 *   person's other agents need the permission their task lists need, and an agent's own tasks do not. The
 *   words that another account wrote (a question, a request to join, an invitation, an ordered task) carry
 *   their content risk marks for an AI and none for the person in person.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, F-6672d838f2 and F-bd9609ade1).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { homeWaitingFor, WAITING_SOURCES, type WaitingKind } from '../../src/services/home/waiting.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { INJECTION, NODE, ORG, PHRASE, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

const at = new Date().toISOString();
const gaii = (name: string, owner = 'dave') => `${name}#${ghii(owner)}`;
let w: RiskWorld;
beforeEach(async () => {
  w = await makeRiskWorld();
  for (const name of ['claude', 'scribe']) {
    await w.storage.createAgent({
      name, owner: 'dave', gaii: gaii(name), publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at,
    } as never);
  }
});
afterEach(() => { w.close(); });

const person = () => callerFromAuth({ sub: 'dave', owner: 'dave', roles: ['owner'], scopes: [] }, NODE, w.storage);
const claude = (...scopes: string[]) => callerFromAuth({ sub: gaii('claude'), owner: 'dave', roles: ['agent'], scopes: ['memory:read', ...scopes] }, NODE, w.storage);

/** A task that waits for the person's OK with its plan in hand. */
const task = (id: string, agent: string, more: Record<string, unknown> = {}) => w.storage.createAgentTask({
  id, agentGaii: gaii(agent), ownerGaii: ghii('dave'), createdBy: ghii('dave'), title: `Title of ${id}`, description: `What ${id} is about`,
  scope: [], rules: [], verification: { userExpects: 'a report', technicalChecks: [] },
  todos: [{ id: 't1', title: 'Step', status: 'pending', order: 0 }], status: 'queued', createdAt: at, updatedAt: at, ...more,
} as never);
const read = (caller: ReturnType<typeof person>, kind: WaitingKind) =>
  homeWaitingFor(w.deps, caller, { sources: WAITING_SOURCES.filter(s => s.kind === kind) });

describe('the waiting tasks of the other agents of the person', () => {
  beforeEach(async () => { await task('mine', 'claude'); await task('other', 'scribe'); });

  it('an agent with task:read alone gets its own, and is told that the kind is not whole', async () => {
    const out = await read(claude('task:read'), 'agent_task');
    expect(out.items.map(i => i.id)).toEqual(['mine']);
    expect(JSON.stringify(out)).not.toContain('Title of other');
    expect(out.by_kind).toEqual({ agent_task: 1 });
    expect(out.withheld).toEqual(['agent_task']);
  });

  it('its own task is in the answer however many the others have', async () => {
    for (let i = 0; i < 60; i++) await task(`many-${i}`, 'scribe', { updatedAt: new Date(Date.now() + 1000 + i).toISOString(), createdAt: new Date(Date.now() + 1000 + i).toISOString() });
    expect((await read(claude('task:read'), 'agent_task')).items.map(i => i.id)).toEqual(['mine']);
  });

  it('an agent that may read the task lists of the others, and the person, get every one, as before', async () => {
    for (const caller of [claude('task:read', 'agent:write'), person()]) {
      const out = await read(caller, 'agent_task');
      expect(out.items.map(i => i.id).sort()).toEqual(['mine', 'other']);
      expect(out.withheld).toBeUndefined();
    }
  });
});

describe('the words that another account wrote', () => {
  /** The one row of the kind, as an AI of the person and as the person reads it. */
  async function rowOf(kind: WaitingKind, ...scopes: string[]) {
    const [ai] = (await read(claude(...scopes), kind)).items;
    const [own] = (await read(person(), kind)).items;
    expect(own?.content_risk).toBeUndefined();
    expect({ ...ai, content_risk: undefined }).toEqual({ ...own, content_risk: undefined });
    return ai!;
  }
  const marked = { marked: true, use: 'prepare-only' };

  it('a question asked of the person', async () => {
    await w.storage.createHelpQuestion({
      id: 'q1', ownerGhii: ghii('bob'), askedBy: ghii('bob'), subject: 'Tax question', question: INJECTION, tried: '', topics: [], attachments: [],
      audience: 'people', state: 'open', answeredBy: null, answeredByAi: false, answer: '', thanks: '', rewardMorsels: 0, saved: false, savedConfirmedAt: null, stale: false,
      deadline: new Date(Date.now() + 86_400_000).toISOString(), remindedAt: null, closedAt: null, createdAt: at, updatedAt: at, version: 1,
    } as never);
    await w.storage.addHelpRoute({
      id: 'r1', questionId: 'q1', helperGhii: ghii('dave'), conversationId: 'c1', routedAt: at, outcome: 'pending', outcomeAt: null, referredTo: null,
      draft: null, answer: '', answeredByAi: false, keepAllowed: false,
    });
    expect((await rowOf('help_question', 'help:answer')).content_risk).toMatchObject(marked);
  });

  it('a request to join an organism, marked also when the phrase is past the part that is shown', async () => {
    await w.storage.createJoinRequest({ id: 'j1', organismId: ORG, ghii: 'erin', message: `${'I would like to join. '.repeat(20)}${PHRASE}.`, status: 'pending', createdAt: at });
    const row = await rowOf('join_request', 'organism:read');
    expect(row.detail).not.toContain(PHRASE);
    expect(row.content_risk).toMatchObject(marked);
  });

  it('an invitation into an organism', async () => {
    await w.storage.createOrganism({
      id: 'org-2', name: 'Reading circle', description: INJECTION, type: 'project', interests: [], creatorGhii: 'bob', admins: ['bob'], members: ['bob'], agentGaiis: [],
      boardId: 'b2', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: 'organism.org-2', createdAt: at, updatedAt: at,
    } as never);
    await w.storage.createMembership({ id: 'm-2', organismId: 'org-2', ghii: 'dave', role: 'member', status: 'invited', joinedAt: at, invitedBy: 'bob' });
    expect((await rowOf('invitation', 'organism:read')).content_risk).toMatchObject(marked);
  });

  it('a task that somebody else ordered from the person\'s agent', async () => {
    await task('ordered', 'claude', { createdBy: gaii('buyer', 'bob'), description: INJECTION });
    expect((await rowOf('agent_task', 'task:read')).content_risk).toMatchObject(marked);
  });

  it('a task that the person or their own agent wrote gets no field', async () => {
    await task('own', 'claude', { createdBy: gaii('scribe'), description: INJECTION });
    expect((await rowOf('agent_task', 'task:read')).content_risk).toBeUndefined();
  });
});
