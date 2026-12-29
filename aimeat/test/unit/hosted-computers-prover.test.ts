/**
 * @file test/unit/hosted-computers-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A computer the operator runs for an account, when a second process of the node finishes the
 *   same order between two steps of the first one, and when the account's own connector list was emptied
 *   before the order ended. The second process is a second instance of the module, with its own queue.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hosted-computers-prover.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, GHIIRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { CONNECTORS_KEY, recordPlacement } from '../../src/services/connector/registry.js';
import { addHostedComputer, endHostedComputer, hostedComputerView, replaceHostedKey, type HostedAnswer } from '../../src/services/operator/hosted-computers.js';
import { operatorActor } from '../../src/services/operator-record/access-audit.js';

const NODE = 'node-hosted-prover';
const config = { ...loadConfig().config, nodeId: NODE, agentOperatorAnchors: true, connectTunnelEnabled: true } as AimeatConfig;
const actor = operatorActor(`shop#keeper@${NODE}`);
const key = () => randomBytes(32).toString('base64url');
const worker = `worker#alice@${NODE}`;
const view = (out: HostedAnswer) => { if (!out.ok) throw new Error(`${out.status} ${out.code}: ${out.message}`); return out.view; };
const said = (out: HostedAnswer) => (out.ok ? `accepted ${out.status} ${out.view.state}` : `${out.status} ${out.code}`);

let storage: Storage;
let deps: { config: AimeatConfig; storage: Storage };

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { config, storage };
  const now = new Date().toISOString();
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: `alice@${NODE}`, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', createdAt: now, updatedAt: now, totpEnabled: false } as GHIIRecord);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
});

async function addWorker(on: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createAgent({
    name: 'worker', gaii: worker, owner: 'alice', publicKey: 'key-worker', status: 'active', defaultScopes: ['memory:read'],
    identityVersion: 2, enrolledAt: now, createdAt: now, updatedAt: now, lastSeen: now, morselBalance: 0, trustScore: 0, capabilities: [],
  } as unknown as AgentRecord);
  await recordPlacement(deps, 'alice', ['worker'], on);
}

/** The storage, with `work` done right after the order's record is written for the first time. */
function afterOrderWrite(work: () => Promise<void>): Storage {
  let done = false;
  return new Proxy(storage, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv) as unknown;
      if (typeof v !== 'function') return v;
      return async (...a: unknown[]) => {
        const out = await (v as (...x: unknown[]) => unknown).apply(target, a);
        if (prop === 'setMemoryIfVersion' && !done && (a[0] as { key: string }).key === 'hosted-computers.order-1') { done = true; await work(); }
        return out;
      };
    },
  });
}

describe('a second process that finishes the new key while the first one is at work', () => {
  const run = async (sameKey: boolean) => {
    const made = view(await addHostedComputer(deps, actor, 'alice', 'order-1', { public_key: key() }));
    await addWorker(made.connector_id);
    vi.resetModules();
    const other = await import('../../src/services/operator/hosted-computers.js');
    const first = key();
    const second = sameKey ? first : key();
    let answered = '';
    const out = await replaceHostedKey({
      config,
      storage: afterOrderWrite(async () => {
        answered = said(await other.replaceHostedKey(deps, actor, 'alice', 'order-1', second));
        // The computer connected with its new key and took the agent on.
        await storage.updateAgent(worker, { publicKey: 'key-on-the-new-computer', enrolledAt: new Date().toISOString() } as never);
        await recordPlacement(deps, 'alice', ['worker'], made.connector_id);
      }),
    }, actor, 'alice', 'order-1', first);
    return { answered, out: said(out), worker: (await storage.getAgent(worker))?.publicKey, state: view(await hostedComputerView(deps, 'alice', 'order-1')).state };
  };

  it('keeps the computer the second process made, when both calls carry the same key', async () => {
    const r = await run(true);
    expect(r.answered).toBe('accepted 200 waiting');
    expect(r).toMatchObject({ worker: 'key-on-the-new-computer' });
  });

  it('keeps the computer the second process made, when the calls carry two keys', async () => {
    const r = await run(false);
    expect(r.answered).toBe('accepted 200 waiting');
    expect(r).toMatchObject({ out: '503 RETRY', worker: 'key-on-the-new-computer', state: 'waiting' });
  });
});

it('the end of the order ends the agents\' keys on the computer also when the account\'s own list was emptied', async () => {
  const made = view(await addHostedComputer(deps, actor, 'alice', 'order-1', { public_key: key() }));
  await addWorker(made.connector_id);
  await storage.deleteMemory(`alice@${NODE}`, CONNECTORS_KEY);
  expect(said(await endHostedComputer(deps, actor, 'alice', 'order-1'))).toBe('accepted 200 removed');
  expect((await storage.getAgent(worker))?.publicKey).not.toBe('key-worker');
});
