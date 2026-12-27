/**
 * @file test/unit/workflow-limited-owner-steps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a run may do that acts in its owner's name with a list of words, which is what a
 *   workflow body of an AI function with `runAs: owner` starts (security review portion 39, C2). Each
 *   step holds only the words of that list, as an agent with the same words does: a write into a space
 *   closed to agents, a public data package on a node whose publish gate is on, and what an extension
 *   step reads.
 *
 *   USE KEPT: the owner in person, and a function whose list has the needed word, write, publish and
 *   read as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-limited-owner-steps.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { functionNode, type FunctionNode } from './ai-functions/function-node.js';
import { until } from '../helpers/workflow-engine-unit.js';
import { setStepMemoryWrite } from '../../src/services/workflow/step-write.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { readRun } from '../../src/services/workflow-authority/run-store.js';
import { keepUnattendedActsForOnce } from '../../src/services/extension/acts-for-keep.js';
import { openPackage, publishPackage } from '../../src/services/datapackage/store.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import type { WorkflowCaller } from '../../src/services/workflow-authority/step-authority.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import type { ExtensionRecord, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';

const ORG = 'org-1';
const ROOT = `organism.${ORG}.w.ws1`;
const CLOSED = `${ROOT}.app.decisions.d1.draft`;
const OPEN = `${ROOT}.shared.notes.n1.draft`;

let n: FunctionNode;
let alice: string;
beforeEach(async () => {
  n = functionNode();
  n.config.publishGate = 'agents';
  setStepMemoryWrite(writeMemoryRecord as never);
  alice = await n.account('alice');
  const at = new Date().toISOString();
  await n.storage.createGHII({
    ghii: alice, username: 'alice', nodeId: n.config.nodeId, ownerName: 'alice', displayName: 'Alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at,
  });
  await keepUnattendedActsForOnce(n.storage, n.config);
});
afterEach(() => { setStepMemoryWrite(null); n.close(); });

const put = async (key: string, value: unknown): Promise<void> => {
  const at = new Date().toISOString();
  await n.storage.setMemory({ key, ownerGaii: alice, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};

/** An organism of alice's with one workspace: `decision` is closed to all but one extension, `note` is open. */
async function workspace(): Promise<void> {
  const at = new Date().toISOString();
  await n.storage.createOrganism({
    id: ORG, name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
    admins: [], members: ['alice'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
  } as OrganismRecord);
  await n.storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: at } as OrganismMembershipRecord);
  await put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Board', createdAt: at, createdBy: 'alice' }] });
  await put(`${ROOT}.meta.manifest`, {
    objectTypes: [
      { name: 'decision', namespace: 'app.decisions', backing: 'memory', extensions: ['alice/minutes'] },
      { name: 'note', namespace: 'shared.notes', backing: 'memory' },
    ],
  });
}

/** An extension of alice's own whose one action runs `script`. */
async function extension(name: string, script: string): Promise<void> {
  await n.storage.createExtension({
    name, version: '1.0.0', description: name, author: 'alice', status: 'active', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: script }],
    config: {}, limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedByPrincipal: 'alice', installedAt: new Date().toISOString(),
  } as unknown as ExtensionRecord);
}

/**
 * The caller a workflow body in the owner's name with these words starts the run as
 * (ai-functions/internal/body-workflow.ts). Every list here holds the words a start asks for a step's check.
 */
const listed = (words: string[]): WorkflowCaller => ({
  roles: ['agent'], scopes: ['memory:read', 'memory:read-as-owner', ...words], principal: alice, narrowedOwner: true,
});
const inPerson: WorkflowCaller = { roles: ['owner'], scopes: [] };

/** Start the workflow and wait until its run has ended. */
async function run(id: string, caller: WorkflowCaller): Promise<WorkflowRun> {
  const out = await n.engine.startRun(alice, 'alice', id, { mode: 'full-live', caller });
  if (!('runId' in out)) throw new Error(JSON.stringify(out));
  const read = async () => (await readRun(n.storage, alice, id, out.runId))!;
  expect(await until(async () => !['running', 'waiting-step', 'waiting-human'].includes((await read()).status), 8000)).toBe(true);
  return read();
}

/** What the one step `only` of the run says about its failure; empty when it did not fail. */
const why = (r: WorkflowRun): string => r.steps.only?.failure?.message ?? '';

describe('a step\'s answer to an organism\'s key', () => {
  beforeEach(async () => {
    await workspace();
    await extension('answers', 'export default async () => ({ title: "Go" });');
    for (const [id, key] of [['closed', CLOSED], ['open', OPEN]]) {
      await n.workflow('alice', id!, [{ id: 'only', action: { kind: 'extension', extension: 'answers', action: 'run', input: {}, result_to_key: key } }]);
    }
  });

  it('DENIAL: a space closed to agents refuses the run, and the refusal names the word and where it is added', async () => {
    const r = await run('closed', listed(['ext:invoke', 'memory:write']));
    expect(r.steps.only!.state).toBe('output-red');
    expect(await n.storage.getMemory(alice, CLOSED)).toBeNull();
    expect(why(r)).toContain('only through the app\'s own tool');
    expect(why(r)).toContain('"organism:direct"');
    expect(why(r)).toContain('https://node.example.test/v1/profile?tab=capabilities');
  });

  it('usage: the same list writes a space that is open, and a list with the word writes the closed one', async () => {
    expect((await run('open', listed(['ext:invoke', 'memory:write']))).status).toBe('done');
    expect((await n.storage.getMemory(alice, OPEN))?.value).toEqual({ title: 'Go' });
    expect((await run('closed', listed(['ext:invoke', 'memory:write', 'organism:direct']))).status).toBe('done');
    expect((await n.storage.getMemory(alice, CLOSED))?.value).toEqual({ title: 'Go' });
  });

  it('usage: the owner in person writes the closed space as before', async () => {
    expect((await run('closed', inPerson)).status).toBe('done');
    expect((await n.storage.getMemory(alice, CLOSED))?.value).toEqual({ title: 'Go' });
  });
});

describe('making something public on a node whose publish gate is on', () => {
  /** The package as anyone reads it: null while it is not public. */
  const pointer = (name: string) => openPackage({ storage: n.storage, config: n.config }, `pkg:alice/${name}`, n.config.nodeId, null);
  const asked = async () => (await listPublishRequests(n.storage, alice)).map(q => [q.kind, q.state]);
  /** A datapackage step: its first version is public unless the publish gate holds it. */
  const packageStep = () => n.workflow('alice', 'pkg', [{ id: 'only', action: { kind: 'datapackage', name: 'figures', from_key: 'rows.source', changes: 'New' } }]);

  it('DENIAL: a datapackage step\'s first version stays closed and the owner is asked', async () => {
    await put('rows.source', [{ a: 1 }]);
    await packageStep();
    const r = await run('pkg', listed(['memory:write', 'storage:write']));
    expect(r.status, why(r)).toBe('done');
    expect(await pointer('figures')).toBeNull();
    expect(await asked()).toEqual([['datapackage', 'awaiting_owner']]);
  });

  it('usage: the same step publishes for the owner in person, and for a list with publish:public', async () => {
    await put('rows.source', [{ a: 1 }]);
    await packageStep();
    for (const caller of [listed(['memory:write', 'storage:write', 'publish:public']), inPerson]) {
      const r = await run('pkg', caller);
      expect(r.status, why(r)).toBe('done');
      expect(await pointer('figures')).not.toBeNull();
    }
    expect(await asked()).toEqual([]);
  });
  /** An extension action that publishes a public package. */
  const publicPackage = 'export default async (ctx) => ctx.datapackage.publish({ name: "figures", changes: "New", visibility: "public", resources: [{ name: "rows", rows: [{ a: 1 }], schema: "infer" }] });';

  it('DENIAL: an extension step\'s public package stays closed and the owner is asked', async () => {
    await extension('figures', publicPackage);
    await n.workflow('alice', 'wf', [{ id: 'only', action: { kind: 'extension', extension: 'figures', action: 'run', input: {}, result_to_key: 'out.figures' } }]);
    const r = await run('wf', listed(['ext:invoke']));
    expect(r.status, why(r)).toBe('done');
    expect(await pointer('figures')).toBeNull();
    expect(await asked()).toEqual([['datapackage', 'awaiting_owner']]);
  });

  it('usage: the owner in person, and a list with publish:public, make it public without a question', async () => {
    await extension('figures', publicPackage);
    await n.workflow('alice', 'wf', [{ id: 'only', action: { kind: 'extension', extension: 'figures', action: 'run', input: {}, result_to_key: 'out.figures' } }]);
    for (const caller of [listed(['ext:invoke', 'publish:public']), inPerson]) {
      const r = await run('wf', caller);
      expect(r.status, why(r)).toBe('done');
      expect(await pointer('figures')).not.toBeNull();
    }
    expect(await asked()).toEqual([]);
  });
});

describe('what an extension step reads', () => {
  beforeEach(async () => {
    const out = await publishPackage({ storage: n.storage, config: n.config }, alice, {
      name: 'salaries', changes: 'First', visibility: 'private', resources: [{ name: 'rows', rows: [{ pay: 4100 }], schema: 'infer' }],
    } as never, { gaii: alice, kind: 'manual', ref: 'test' } as never);
    expect(out.ok).toBe(true);
    await extension('reader', 'export default async (ctx) => ({ rows: (await ctx.datapackage.rows("pkg:alice/salaries", "rows", {})).rows });');
    await n.workflow('alice', 'wf', [{ id: 'only', action: { kind: 'extension', extension: 'reader', action: 'run', input: {}, result_to_key: 'out.pay' } }]);
  });
  const read = async () => (await n.storage.getMemory(alice, 'out.pay'))?.value;

  it('DENIAL: a private data package is not read without storage:read, and the refusal names the word and where it is added', async () => {
    const r = await run('wf', listed(['ext:invoke']));
    expect(await read()).toBeUndefined();
    expect(r.steps.only!.state).toBe('output-red');
    expect(why(r)).toContain('storage:read');
    expect(why(r)).toContain('/v1/profile?tab=capabilities');
  });

  it('usage: a list with storage:read reads it, and so does the owner in person', async () => {
    for (const caller of [listed(['ext:invoke', 'storage:read']), inPerson]) {
      const r = await run('wf', caller);
      expect(r.status, why(r)).toBe('done');
      expect(await read()).toEqual({ rows: [{ pay: 4100 }] });
      await n.storage.deleteMemory(alice, 'out.pay');
    }
  });
});
