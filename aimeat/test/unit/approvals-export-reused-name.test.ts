/**
 * @file test/unit/approvals-export-reused-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account that takes the name of an erased person gets none of that person's decisions in its own
 *   approvals export.
 * @usage pnpm exec vitest run test/unit/approvals-export-reused-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 39, change prover round 2).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { collectApprovalRows } from '../../src/services/approvals-export/internal/sources.js';
import { setTeamEntry } from '../../src/services/workflow/team-registry.js';
import { appendRunLog } from '../../src/services/workflow/internal/run-log.js';
import { saveRun } from '../../src/services/workflow-authority/run-store.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { workflowUnit } from '../helpers/workflow-engine-unit.js';
import { loadConfig } from '../../src/config.js';
import type { WorkflowStep } from '../../src/models/workflow-schemas.js';

const NODE = 'unit-node';
const ORG = 'org-1';
const ago = (h: number): string => new Date(Date.now() - h * 3_600_000).toISOString();
const g = (n: string) => `${n}@${NODE}`;
const step = { id: 'ask', description: 'ask', required_to_function: 'none',
  action: { kind: 'human-input', question: { prompt: 'Is it ready?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }, answer_to_key: 'a.ask' } } as WorkflowStep;

describe('the approvals export of an account whose name had an earlier holder', () => {
  let w: ReturnType<typeof workflowUnit>;
  const account = async (name: string, at: string) => {
    await w.storage.createOwner({ name, displayName: name, publicKey: `pk-${randomUUID()}`, roles: ['owner'], createdAt: at } as never);
    await w.storage.createGHII({ ghii: g(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  };
  const join = (name: string, role = 'member') => w.storage.createMembership({ id: randomUUID(), organismId: ORG, ghii: name, role, status: 'active', joinedAt: ago(1), createdAt: ago(1), updatedAt: ago(1) } as never);
  const own = async (name: string) => {
    const out = await collectApprovalRows({ storage: w.storage, config: w.config }, { reach: 'own', ownerGhii: g(name), span: {}, maxRows: 100 });
    return { answersFrom: out.answersFrom, rows: out.rows.filter(r => r.source === 'workflow-answers').map(r => ({ by: r.decided_by, at: r.at, verdict: r.verdict, reason: r.reason, ref: r.ref })) };
  };
  const answered = async (holder: string, runId: string, by: string, hoursAgo: number) => {
    const run = await w.seed({
      owner: g(holder), workflowId: 'ws-1-digest', runId, steps: [step], def: { scope: { kind: 'workspace', organism: ORG, ws: 'ws1', id: 'digest', version: 1, publishedBy: g(holder) } } as never,
      states: { ask: { state: 'waiting-human', human: { question: { prompt: 'Is it ready?', options: [] }, askedAt: ago(hoursAgo), to: [by] } } as never },
      run: { startedAt: ago(hoursAgo), principal: { kind: 'owner', id: g(holder) } },
    });
    await w.put('workflows.def.ws-1-digest', run.defSnapshot, g(holder));
    await appendRunLog(w, g(holder), run);
    const ask = run.steps.ask!;
    ask.state = 'green'; ask.endedAt = ago(hoursAgo - 1);
    ask.human = { ...ask.human!, answeredAt: ago(hoursAgo - 1), answer: { picks: ['no'], pick: 'no', other: `private words of the first ${by}`, by: g(by), byIsHuman: true } } as never;
    run.status = 'done'; run.endedAt = ago(hoursAgo - 1);
    await appendRunLog(w, g(holder), run);
    await saveRun(w.storage, g(holder), run);
  };
  beforeEach(async () => {
    w = workflowUnit({ config: { ...loadConfig().config, nodeId: NODE, aiProvenance: false } });
    for (const n of ['alice', 'bob', 'carol']) await account(n, ago(1000));
    await w.storage.createOrganism({ id: ORG, name: 'Team', description: 'x', type: 'project', interests: [], creatorGhii: 'bob', createdBy: 'bob', owners: ['bob'], admins: [], members: ['bob', 'alice', 'carol'], agentGaiis: [],
      boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: ago(900), updatedAt: ago(900) } as never);
    await join('bob', 'creator'); await join('alice'); await join('carol');
    await w.put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Board', createdAt: ago(900), createdBy: 'bob' }] }, g('bob'));
    await w.storage.setMemory({ key: `organism.${ORG}.w.ws1.meta.manifest`, ownerGaii: g('bob'), value: { manifestVersion: '1', name: 'Board', kind: 'project', objectTypes: [] }, visibility: 'members', tags: [], ttlHours: null, version: 1, createdAt: ago(900), updatedAt: ago(900) } as never);
    await setTeamEntry(w.storage, NODE, ORG, 'ws1', 'digest', { holderGhii: g('bob'), installedId: 'ws-1-digest', version: 1, at: ago(900) });
  });

  it('DENIAL: a later holder of an erased name does not get the earlier person\'s answers in their own signed export', async () => {
    await answered('bob', 'r1', 'alice', 50);
    expect((await own('alice')).rows.map(r => r.by)).toEqual([g('alice')]); // control: she gave it
    const out = await eraseOwner(w.storage, NODE, 'alice', w.config);
    expect((out as { failed?: unknown[] }).failed ?? []).toEqual([]);
    expect(await w.storage.getOwner('alice')).toBeNull();
    await account('alice', new Date().toISOString());
    await join('alice');
    expect((await own('alice')).rows).toEqual([]);
    // USE KEPT: what the new account decides itself is in its export.
    await answered('bob', 'r2', 'alice', -1);
    expect((await own('alice')).rows.map(r => r.ref)).toEqual(['ws-1-digest/r2/ask']);
  });
});
