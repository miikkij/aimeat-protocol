/**
 * @file test/unit/usage-watch-network-steps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A record full of ended network blocks that also name an agent: nobody is told of them, so
 *   they make room for a new step.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-watch-network-steps.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The watch receives setAgentStopped (services/usage-watch/watch.ts).
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 49).
 */
import { it, expect } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { decideStep, sweepSteps, takeStep } from '../../src/services/usage-watch/steps.js';
import { readSteps, stopStepsSync, writeSteps } from '../../src/services/usage-watch-record/steps-store.js';
import { configureUsageWatch } from '../../src/services/usage-watch/watch.js';

const NODE = 'uwd-node';
const OP = `oper@${NODE}`;
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

it('a full record of ended network blocks that name an agent takes a new step', async () => {
  setThisNodeId(NODE);
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', usageWatchMode: 'live' as const, usageWatchParts: '', usageWatchModelAssist: false };
  configureUsageWatch(config, storage, setAgentStopped);
  stopStepsSync();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: ago(0) } as never);
  const r = await takeStep({ kind: 'block_source', target: { source: '198.51.100.0/24', actor: `helper#alice@${NODE}` }, reason: 'r', hours: 24, defer_hours: 1, by: OP, via: 'operator', hold: true });
  if (!r.ok) throw new Error(r.message);
  await decideStep(r.step.id, 'lift', OP);
  const [one] = await readSteps(storage, NODE);
  await writeSteps(storage, NODE, () => [{ ...one, created_at: ago(48), activated_at: ago(48), ended_at: ago(24), notify_after: ago(47) }]);
  await sweepSteps(await readSteps(storage, NODE));
  const [swept] = await readSteps(storage, NODE);
  expect(swept.notified_at).toBeUndefined();
  await writeSteps(storage, NODE, () => Array.from({ length: 1000 }, (_, i) => ({ ...swept, id: `uws-c${i}` })));
  const next = await takeStep({ kind: 'suspend', target: { account: `alice@${NODE}` }, reason: 'r', hours: 24, by: OP, via: 'operator', hold: true });
  expect(next).toMatchObject({ ok: true });
}, 600_000);
