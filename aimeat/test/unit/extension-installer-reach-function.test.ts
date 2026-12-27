/**
 * @file test/unit/extension-installer-reach-function.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension its owner set to read as its installer keeps that setting when an AI function in the
 *   owner's name starts it from a workflow, as when the owner starts it.
 * @usage pnpm exec vitest run test/unit/extension-installer-reach-function.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 39, change prover round 2).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { functionNode, type FunctionNode } from './ai-functions/function-node.js';
import { until } from '../helpers/workflow-engine-unit.js';
import { readRun } from '../../src/services/workflow-authority/run-store.js';
import { keepUnattendedActsForOnce } from '../../src/services/extension/acts-for-keep.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import type { WorkflowCaller } from '../../src/services/workflow-authority/step-authority.js';

let n: FunctionNode; let alice: string; let bot: string;
beforeEach(async () => {
  n = functionNode();
  alice = await n.account('alice');
  const at = new Date().toISOString();
  await n.storage.createGHII({ ghii: alice, username: 'alice', nodeId: n.config.nodeId, ownerName: 'alice', displayName: 'Alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  await keepUnattendedActsForOnce(n.storage, n.config);
  bot = await n.agent('bot', 'alice', ['ext:invoke']);
  const data = Buffer.from('salary 4100');
  await n.storage.createStorageFile({ ownerGaii: alice, key: 'pay.txt', data, size: data.length, mimeType: 'text/plain', visibility: 'private', tags: [], createdAt: at, updatedAt: at } as never);
  const out = await publishPackage({ storage: n.storage, config: n.config }, alice, { name: 'salaries', changes: 'First', visibility: 'private', resources: [{ name: 'rows', rows: [{ pay: 4100 }], schema: 'infer' }] } as never, { gaii: alice, kind: 'manual', ref: 't' } as never);
  expect(out.ok).toBe(true);
});
afterEach(() => n.close());

/** An extension the agent `bot` installed, which alice set to read as its installer when nobody is present. */
async function extension(script: string): Promise<void> {
  await n.storage.createExtension({
    name: 'reader', version: '1.0.0', description: 'r', author: 'alice', status: 'active', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: script }],
    config: {}, limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedByPrincipal: bot, unattendedReadAuthority: 'installer', installedAt: new Date().toISOString(),
  } as never);
  await n.workflow('alice', 'wf', [{ id: 'only', action: { kind: 'extension', extension: 'reader', action: 'run', input: {}, result_to_key: 'out.pay' } }]);
}
const listed = (words: string[]): WorkflowCaller => ({ roles: ['agent'], scopes: ['memory:read', 'memory:read-as-owner', ...words], principal: alice, narrowedOwner: true });
async function read(caller: WorkflowCaller) {
  const out = await n.engine.startRun(alice, 'alice', 'wf', { mode: 'full-live', caller });
  if (!('runId' in out)) throw new Error(JSON.stringify(out));
  const get = async () => (await readRun(n.storage, alice, 'wf', out.runId))!;
  expect(await until(async () => !['running', 'waiting-step'].includes((await get()).status), 8000)).toBe(true);
  const v = (await n.storage.getMemory(alice, 'out.pay'))?.value;
  return { v, why: (await get()).steps.only?.failure?.message };
}
const FILE = `export default async (ctx) => ({ got: await ctx.files.read("pay.txt") });`;
const PKG = 'export default async (ctx) => ({ got: (await ctx.datapackage.rows("pkg:alice/salaries", "rows", {})).rows });';

for (const [what, script, words] of [['a private file', FILE, ['ext:invoke']], ['a private data package', PKG, ['ext:invoke', 'storage:read']]] as const) {
  it(`USE KEPT: started by alice in person, the extension set to read as its installer does not read ${what}`, async () => {
    await extension(script);
    const r = await read({ roles: ['owner'], scopes: [] });
    expect(r.v, r.why).toBeUndefined();
    expect(r.why).toContain('you set it to read as its installer');
  });
  it(`DENIAL: started by an AI function in alice's name, it does not read ${what} either`, async () => {
    await extension(script);
    const r = await read(listed([...words]));
    expect(r.v, r.why).toBeUndefined();
  });
}

it('USE KEPT: an extension with no such setting reads for the function what its list names', async () => {
  await extension(PKG);
  const ext = (await n.storage.getExtension('reader'))!;
  await n.storage.updateExtension('reader', { ...ext, unattendedReadAuthority: undefined } as never);
  expect((await read(listed(['ext:invoke', 'storage:read']))).v).toEqual({ got: [{ pay: 4100 }] });
});
