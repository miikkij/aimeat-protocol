/**
 * @file test/unit/prover-fm-reported-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 43, prover of fix FM: a reported call that is counted under the
 *   common name `other` keeps the cost the price table gives its real model.
 *
 *   SQLite in memory.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fm-reported-names.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { appendAgentTelemetry } from '../../src/services/agent/telemetry-append.js';

const NODE = 'unit-ledger-002';

it('a call past the day\'s fifty models keeps the cost the price table gives it', async () => {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage & { close(): void | Promise<void> };
  const ghii = `alice@${NODE}`;
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
  const agent = await storage.createAgent({
    name: 'helper', owner: 'alice', gaii: `helper#${ghii}`, capabilities: [], publicKey: 'pk',
    trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now,
  } as never);
  const report = (data: Record<string, unknown>) =>
    appendAgentTelemetry({ storage, config: { nodeId: NODE } }, agent, { type: 'llm_call', data, ownerInPerson: false });
  for (let i = 0; i < 50; i++) await report({ model: `model-${i}`, cost_usd: 0 });
  await report({ model: 'anthropic/claude-opus-4', prompt_tokens: 1_000_000, completion_tokens: 0 });
  const row = (await storage.queryUsageDaily({ ownerGhii: ghii })).find(r => r.model === 'other');
  expect(row).toMatchObject({ calls: 1, promptTokens: 1_000_000, costUsd: 15, unpricedCalls: 0 });
  await storage.close();
});
