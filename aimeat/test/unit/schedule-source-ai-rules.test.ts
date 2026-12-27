/**
 * @file test/unit/schedule-source-ai-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An `ai` schedule with `input_sources: ["team_waiting"]` sends the list to a model of the
 *   node, so the rules for content on its way to a model hold (classification/permission-gate.ts use(),
 *   external-ai.ts modelRefuses): they decide by the model, whoever made the schedule. An approval's words
 *   pass them too, and what the rules allow reaches the model from every maker's schedule.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-source-ai-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock('../../src/services/ai/completion.js', async (original) => ({
  ...await original<Record<string, unknown>>(),
  completeForOwner: vi.fn(async (_s: unknown, _c: unknown, _o: unknown, input: { prompt: string }) => {
    model.asked.push(input.prompt);
    return { content: 'Done.', model: 'stub/model', usage: { costUsd: 0, totalTokens: 1 } };
  }),
}));

import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { createScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';
import { setPermission } from '../../src/services/ai-permission/service.js';
import { changeAiPermission } from '../../src/services/ai-permission-record/record.js';
import { TEAM_RECORD_TYPE, writeTeamRecord } from '../../src/services/team-record/record.js';
import { grantWorkspaceRole } from '../../src/services/place/roles.js';
import { readerFor, systemReader } from '../../src/services/classification/reader.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { DEFAULT_LABELS } from '../../src/services/classification/defaults.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { ORG, SYSTEM, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

const TITLE = 'Harbour price 1000 euros';
const SCOPES = ['ai:use', 'memory:read', 'memory:write', 'organism:read'];
const KEY = `organism.${ORG}.w.ws-w.shared.waiting.w1.latest`;
const AGENT = `claude#${ghii('carol')}`;
let w: RiskWorld;

async function world(over: Record<string, unknown> = {}): Promise<void> {
  w = await makeRiskWorld(over);
  model.asked = [];
  const now = new Date(Date.now() - 60_000).toISOString();
  await writeTeamRecord(w.storage, w.config, ORG, {
    type: TEAM_RECORD_TYPE, names: { en: 'Sales' }, language: 'en', kind: 'team', workspaces: { shared: 'ws-s', decisions: 'ws-d', waiting: 'ws-w' },
    skill: null, leadsPending: [], createdBy: 'dave', createdAt: now, updatedAt: now,
  }, null, 'dave');
  await w.put(ghii('dave'), `organism.${ORG}.w.ws-w.meta.manifest`, { manifestVersion: '1', name: 'ws-w', kind: 'project', objectTypes: [{ name: 'waiting', namespace: 'shared.waiting', mode: 'records', writeRole: 'member' }] });
  await grantWorkspaceRole(w.storage, w.config, { creatorGhii: ghii('dave'), orgId: ORG, ws: 'ws-w', grantee: ghii('carol'), role: 'contributor', source: 'grant', grantedBy: ghii('dave') });
  await w.put(ghii('bob'), KEY, { id: 'w1', title: TITLE, detail: 'Decide today', status: 'open', for: 'carol', by: 'bob' });
  await w.storage.createAgent({
    name: 'claude', owner: 'carol', gaii: AGENT, publicKey: 'pk-a', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: SCOPES, createdAt: now, lastSeen: now, registeredBy: 'carol',
  } as never);
  await w.storage.updateAgent(AGENT, { mcpClient: 'claude-code' } as never);
  await w.storage.createAppGrant({
    grantId: 'grant-carol', app: 'bob/tasks.html', appName: 'Tasks', appOrigin: 'https://app.example.test', owner: 'carol', gaii: ghii('carol'), scopes: SCOPES, createdAt: now, lastUsedAt: now, revoked: false,
  } as never);
}
afterEach(() => { w.close(); });

const app: ScheduleWriteCaller = { owner: 'carol', identity: ghii('carol'), isOwnerSession: false, scopes: SCOPES, roles: ['app'], isApp: true, appGrant: 'grant-carol' } as never;
const agent: ScheduleWriteCaller = { owner: 'carol', identity: AGENT, isOwnerSession: false, scopes: SCOPES, roles: ['agent'] };
const person: ScheduleWriteCaller = { owner: 'carol', identity: ghii('carol'), isOwnerSession: true, scopes: ['*'], roles: ['owner'] };

/** What the model of the node was given by one run of `by`'s schedule, or '' when the run was refused. */
async function toldModel(by: ScheduleWriteCaller): Promise<string> {
  const out = await createScheduleRecord({ storage: w.storage, config: w.config, scheduler: null } as never, by, {
    kind: 'ai', cron: '0 7 * * 1', prompt: 'Summarise.', input_sources: ['team_waiting'],
  });
  if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
  await runAiJob(w.storage, w.config, (await w.storage.getScheduledJob(out.schedule.id))!).catch((e: Error) => { if (!/classified|permission/i.test(e.message)) throw e; });
  return model.asked.join('\n');
}
const target = () => memoryTarget(ghii('bob'), KEY);

const ASKED = 'Publish the harbour offer?';
/** An approval that waits for carol, about `ws` or about the organism. */
async function approval(ws?: string): Promise<void> {
  const at = new Date().toISOString();
  await w.storage.createPendingApproval({
    id: 'ap1', organismId: ORG, actor: ghii('bob'), action: 'publish', risk: 'medium', approverRole: 'member', prompt: ASKED,
    ...(ws ? { arguments: { ws, namespace: 'shared.items', instance: 'offer' } } : {}), status: 'pending', createdAt: at, updatedAt: at,
  });
}

describe('usage: nothing forbids the model', () => {
  it('the owner\'s, an agent\'s and an app\'s schedule each send the matter and the approval', async () => {
    await world();
    await approval('ws-w');
    for (const by of [person, agent, app]) {
      model.asked = [];
      const told = await toldModel(by);
      expect(told).toContain(TITLE);
      expect(told).toContain(ASKED);
    }
  });
});

describe('an approval that waits for the person', () => {
  it('stays out when the organism lets no AI use its material', async () => {
    await world();
    await approval();
    await setPermission(w.deps, w.decider('dave'), ORG, { allow: 'none' });
    for (const by of [person, agent, app]) expect(await toldModel(by)).not.toContain(ASKED);
  });
  it('stays out when only the workspace it is about lets no AI', async () => {
    await world();
    await approval('ws-w');
    const at = new Date().toISOString();
    await changeAiPermission(w.storage, ORG, (live) => {
      live.workspaces['ws-w'] = { allow: 'none', programs: [], given_by: '', until: null, note: '', by: 'dave', at } as never;
      return [];
    });
    for (const by of [person, agent, app]) expect(await toldModel(by)).not.toContain(ASKED);
  });
});

describe('no permission to use AI on the organism\'s material', () => {
  beforeEach(async () => {
    await world();
    await setPermission(w.deps, w.decider('dave'), ORG, { allow: 'none' });
  });
  it('control: the node refuses this record for a model, also when an app asks', async () => {
    const reader = readerFor(w.deps, { sub: ghii('carol'), owner: 'carol', roles: ['app'], scopes: SCOPES });
    await expect(reader.useForAi([target()], { capability: 'text' })).rejects.toThrow();
  });
  it('control: the owner\'s and the agent\'s schedule do not send it', async () => {
    expect(await toldModel(person)).not.toContain(TITLE);
    expect(await toldModel(agent)).not.toContain(TITLE);
  });
  it('an app\'s schedule does not send it to the model', async () => {
    expect(await toldModel(app)).not.toContain(TITLE);
  });
});

describe('the permission names one AI program', () => {
  it('an agent of that program does not send it to another model through its schedule', async () => {
    await world();
    await setPermission(w.deps, w.decider('dave'), ORG, { allow: 'named', programs: ['claude'], given_by: 'Erin Buyer' });
    await expect(systemReader(w.deps, ghii('carol')).useForAi([target()], { capability: 'text', model: 'openrouter:deepseek/deepseek-v4' })).rejects.toThrow();
    expect(await toldModel(agent)).not.toContain(TITLE);
  });
});

describe('a label that refuses an outside model', () => {
  beforeEach(async () => {
    await world({ classificationMode: 'all' });
    const labels = DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name }, externalAi: 'refused' as const }));
    await w.put(SYSTEM, NODE_POLICY_KEY, { policy: { labels }, history: [], proposal: null });
    await w.storage.updateAgent(AGENT, { runtimeSource: { kind: 'python', llm: 'local' } } as never);
  });
  it('control: the node refuses the record for a model that is not on this machine', async () => {
    await expect(systemReader(w.deps, ghii('carol')).useForAi([target()], { capability: 'text' })).rejects.toThrow();
    expect(await toldModel(person)).not.toContain(TITLE);
  });
  it('an agent whose own model is local does not send it to the node\'s outside model', async () => {
    expect(await toldModel(agent)).not.toContain(TITLE);
  });
  it('an app\'s schedule does not send it to the node\'s outside model', async () => {
    expect(await toldModel(app)).not.toContain(TITLE);
  });
});
