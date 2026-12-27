/**
 * @file test/unit/usage-watch-block-word.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A block of an act (`METHOD /path-prefix`) on one person after the erasure of another
 *   account that has the name of a word in the prefix.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-watch-block-word.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The steps receive setAgentStopped (services/usage-watch/steps.ts).
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 49).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId, validateOwnerName } from '../../src/utils/gaii.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { bindStopState, NO_STOPS } from '../../src/services/agent-record/stop-rules.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { actionHold, configureEnforce } from '../../src/services/usage-watch-record/steps-enforce.js';
import { configureSteps, takeStep } from '../../src/services/usage-watch/steps.js';
import { watchRenamer } from '../../src/services/usage-watch/person-names.js';
import type { WatchStep } from '../../src/services/usage-watch-record/types.js';
import { readSteps, stopStepsSync } from '../../src/services/usage-watch-record/steps-store.js';

const NODE = 'uwe-node';
const T = 600_000;
let storage: Storage;
let config: AimeatConfig;

const person = async (name: string, roles = ['owner']) => {
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at } as never);
};

beforeAll(async () => {
  setThisNodeId(NODE);
  bindStopState(NO_STOPS);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', usageWatchMode: 'live', usageWatchParts: '', usageWatchModelAssist: false };
  await person('carol', ['owner', 'operator']);
  configureEnforce(config);
  configureSteps(config, storage, setAgentStopped);
  stopStepsSync();
}, T);
afterAll(() => stopStepsSync());

describe('the act of a block that names the erased account', () => {
  it.each([
    ['DELETE /v1/owners/files', 'DELETE /v1/owners/erased:x'],
    ['GET /v1/owners/files/exports', 'GET /v1/owners/erased:x/exports'],
    ['DELETE /v1/memory/files', 'DELETE /v1/memory/files'],
    ['aimeat_mail_send, GET /v1/owners/files,delete /v1/memory/files', 'aimeat_mail_send, GET /v1/owners/erased:x,delete /v1/memory/files'],
  ])('%s', (act, after) => {
    const step = { id: 'uws-1', kind: 'block_action', target: { account: `bob@${NODE}`, act } } as unknown as WatchStep;
    expect(watchRenamer({ name: 'files', ghii: `files@${NODE}` }, 'erased:x').step(step).target.act).toBe(after);
  });

  it.each([
    ['alice', 'GET /v1/ghii/alice/credential', 'GET /v1/ghii/erased:x/credential'],
    ['verify', 'GET /v1/ghii/verify/credential', 'GET /v1/ghii/erased:x/credential'],
    ['magic-link', 'GET /v1/ghii/magic-link/credential', 'GET /v1/ghii/erased:x/credential'],
    ['streams', 'GET /v1/signals/streams/s1/px.svg', 'GET /v1/signals/erased:x/s1/px.svg'],
    ['fil', 'DELETE /v1/memory/fil/', 'DELETE /v1/memory/fil/'],
    ['files', 'DELETE /v1/memory/files/', 'DELETE /v1/memory/files/'],
  ])('%s, also a word of a longer route the block cannot hold: %s', (name, act, after) => {
    const step = { id: 'uws-1', kind: 'block_action', target: { account: `bob@${NODE}`, act } } as unknown as WatchStep;
    expect(watchRenamer({ name, ghii: `${name}@${NODE}` }, 'erased:x').step(step).target.act).toBe(after);
  });

  it('stays when it ends within a word of the route', () => {
    const step = { id: 'uws-1', kind: 'block_action', target: { account: `bob@${NODE}`, act: 'DELETE /v1/memory/fil' } } as unknown as WatchStep;
    expect(watchRenamer({ name: 'fil', ghii: `fil@${NODE}` }, 'erased:x').step(step).target.act).toBe('DELETE /v1/memory/fil');
  });
});

describe('a block on bob whose path prefix has the word of an erased account', () => {
  // `METHOD /path-prefix` is the documented form. The routes, openapi.yaml: DELETE /v1/memory/files/{key},
  // DELETE /v1/connections/clients/{provider}. The first row is the control: a name that is in no path.
  it.each([
    ['control', 'DELETE /v1/memory/files', 'DELETE /v1/memory/files/report.pdf'],
    ['files', 'DELETE /v1/memory/files', 'DELETE /v1/memory/files/report.pdf'],
    ['clients', 'DELETE /v1/connections/clients', 'DELETE /v1/connections/clients/x'],
    ['fil', 'DELETE /v1/memory/fil/', 'DELETE /v1/memory/files/report.pdf'],
  ])('still holds bob after %s is erased (%s)', async (name, act, request) => {
    expect(validateOwnerName(name)).toBeNull();
    const bob = `bob-${name}`;
    await person(bob);
    await person(name);
    const out = await takeStep({ kind: 'block_action', target: { account: `${bob}@${NODE}`, act }, reason: 'too many', hours: 24, by: `carol@${NODE}`, via: 'operator', hold: true });
    expect(out).toMatchObject({ ok: true });
    expect(actionHold(`${bob}@${NODE}`, '', request)).not.toBeNull();
    await eraseOwner(storage, NODE, name, config);
    const after = (await readSteps(storage, NODE)).find(s => s.target.account === `${bob}@${NODE}`);
    expect(after).toMatchObject({ status: 'active' });
    expect.soft(after?.target.act).toBe(act);
    expect.soft(actionHold(`${bob}@${NODE}`, '', request), 'the block holds the request').not.toBeNull();
  }, T);
});
