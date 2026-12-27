/**
 * @file test/unit/ledger-reported-use.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 43: what an agent reports about its own model calls stays visible
 *   and stays apart from the node's bill (F-9a47317052); the margin is not the payer's to write
 *   (F-1dc04616c5); a report's names and numbers have limits and nothing is refused; the budget alert's
 *   mark is out of the agents' reach (F-57a7df3f29); runs and capabilities are summed over every call and
 *   a plain date is the whole day (F-43e65d13fa).
 *
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set (names carry a run tag).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ledger-reported-use.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import { appendAgentTelemetry } from '../../src/services/agent/telemetry-append.js';
import { recordUsageEvent } from '../../src/services/usage-metering/metering.js';
import { getOwnerMonthlyBilling } from '../../src/services/ledger/billing.js';
import { ledgerRouter } from '../../src/routes/ledger.js';

requirePostgresWhenAsked('ledger-reported-use');

const NODE = 'unit-ledger-001';
const config = { nodeId: NODE };
type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const today = () => new Date().toISOString().slice(0, 10);

describe.each(names)('%s: what an agent reports about its own calls', provider => {
  let storage: TestStorage;
  let owner: string;
  let ghii: string;
  let agent: AgentRecord;

  beforeEach(async () => {
    storage = providers.get(provider)!;
    owner = `alice${randomUUID().slice(0, 8)}`;
    ghii = `${owner}@${NODE}`;
    const now = new Date().toISOString();
    await storage.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createGHII({
      username: owner, nodeId: NODE, ghii, displayName: owner, verificationLevel: 0, ownerName: owner,
      totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now,
    } as never);
    agent = await storage.createAgent({
      name: 'helper', owner, gaii: `helper#${ghii}`, capabilities: [], publicKey: 'pk',
      trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now,
    } as never);
  });

  /** One llm_call report, by the agent itself unless said otherwise, as REST and MCP append it. */
  const report = (data: Record<string, unknown>, ownerInPerson = false) =>
    appendAgentTelemetry({ storage, config }, agent, { type: 'llm_call', data, ownerInPerson });
  const daily = () => storage.queryUsageDaily({ ownerGhii: ghii });

  it('is in the totals and never on the node\'s bill, and the node\'s own calls are', async () => {
    await report({ model: 'big-model', cost_usd: 900, api_key_scope: 'node' });
    let bill = await getOwnerMonthlyBilling(storage, ghii);
    expect(bill.billable).toMatchObject({ cost_usd: 0, calls: 0 });
    expect(bill.self_host).toMatchObject({ cost_usd: 900, calls: 1 });
    expect(bill.totals).toMatchObject({ cost_usd: 900, calls: 1 });

    // A call the node made itself on its own key (services/ai/usage-record.ts) is the billable use.
    await recordUsageEvent(storage, { agentGaii: agent.gaii, ownerGhii: ghii, model: 'node-model', providerCostUsd: 0.25, source: 'ai-complete', apiKeyScope: 'node' });
    bill = await getOwnerMonthlyBilling(storage, ghii);
    expect(bill.billable).toMatchObject({ cost_usd: 0.25, calls: 1 });
    expect(bill.by_model.map(l => [l.model, l.api_key_scope])).toEqual([['big-model', 'own'], ['node-model', 'node']]);
  });

  it('answers no margin the payer wrote into their own settings', async () => {
    const now = new Date().toISOString();
    await storage.setMemory({
      key: 'openrouter.settings', ownerGaii: ghii, value: { ledger_hosted_margin: 0.01, daily_budget_usd: 1 },
      visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    expect((await getOwnerMonthlyBilling(storage, ghii)).margin_ratio).toBe(0);
  });

  it('keeps names short and leaves out a cost no single call has', async () => {
    await report({ model: `m${'x'.repeat(50_000)}`, provider: 'p'.repeat(9_000), cost_usd: 1e300, prompt_tokens: 1e300, completion_tokens: 10 });
    const [row] = await daily();
    expect(row.model).toHaveLength(200);
    expect(row.provider).toHaveLength(200);
    expect(row).toMatchObject({ calls: 1, promptTokens: 100_000_000, completionTokens: 10, costUsd: 0, unpricedCalls: 1 });
  });

  it('counts a day\'s fifty-first model and all after it under one common name, and keeps every call', async () => {
    for (let i = 0; i < 48; i++) await report({ model: `model-${i}`, cost_usd: 1 });
    // The last places are taken by reports of the same moment.
    await Promise.all(Array.from({ length: 6 }, (_, i) => report({ model: `late-${i}`, cost_usd: 1 })));
    await report({ model: 'model-3', cost_usd: 1 });
    await report({ model: 'one-more', provider: 'somewhere', cost_usd: 1 });

    const rows = await daily();
    expect(new Set(rows.map(r => r.model)).size).toBe(51);
    expect(rows.filter(r => r.model.startsWith('late-'))).toHaveLength(2);
    expect(rows.find(r => r.model === 'other')).toMatchObject({ provider: 'other', calls: 5, costUsd: 5 });
    expect(rows.find(r => r.model === 'model-3')).toMatchObject({ calls: 2, costUsd: 2 });
    expect(rows.reduce((n, r) => n + r.costUsd, 0)).toBe(56);
    // The event carries the same name, so a rollup folded from the events agrees.
    const events = await storage.listUsageEvents({ ownerGhii: ghii, limit: 1000 });
    expect(events).toHaveLength(56);
    expect(events.some(e => e.model === 'one-more')).toBe(false);
  });

  it('sends the budget alert though the agent wrote the old mark first, and sends it once', async () => {
    const now = new Date().toISOString();
    const memory = (key: string, value: unknown) => storage.setMemory({
      key, ownerGaii: ghii, value: value as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    await memory('openrouter.settings', { daily_budget_usd: 1 });
    // What an agent writing as the owner could do: say that both alerts of today went out already.
    await memory(`budget-alerts.${ghii}.${today()}`, { fired: [80, 100], updatedAt: now });
    await report({ model: 'big-model', cost_usd: 2 });
    await report({ model: 'big-model', cost_usd: 2 });
    const alerts = (await storage.listMemory(ghii, { prefix: 'notif.' })).filter(n => (n.value as { type?: string }).type === 'budget_alert');
    expect(alerts).toHaveLength(1);
  });

  /** GET one ledger read as the owner, signed in, through the router the node mounts. */
  async function get(path: string, as = owner): Promise<any> {
    const app = express();
    app.use((req, _res, next) => { req.auth = { sub: as, owner: as, roles: ['owner'], scopes: ['*'] } as never; next(); });
    app.use(ledgerRouter(config as never, storage));
    const server = app.listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/ledger/usage/${path}`);
      expect(res.status).toBe(200);
      return (await res.json() as any).data;
    } finally { server.close(); }
  }

  it('sums a run over every call of it, and says when there are more runs', async () => {
    const at = (day: string, i: number) => `${day}T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`;
    for (let i = 0; i < 620; i++) {
      await recordUsageEvent(storage, {
        agentGaii: agent.gaii, ownerGhii: ghii, source: 'telemetry', ts: at('2026-12-01', i), model: i % 2 ? 'odd' : 'even',
        providerCostUsd: 0.01, promptTokens: 2, completionTokens: 1, runId: 'run-long',
      });
    }
    await recordUsageEvent(storage, { agentGaii: agent.gaii, ownerGhii: ghii, source: 'telemetry', ts: at('2026-12-02', 0), model: 'late', runId: 'run-late' });

    const runs = await get('runs');
    expect(runs.runs.map((r: any) => r.run_id)).toEqual(['run-late', 'run-long']);
    expect(runs.runs[1]).toMatchObject({ calls: 620, total_tokens: 1860, models: ['even', 'odd'], first_ts: at('2026-12-01', 0), last_ts: at('2026-12-01', 619) });
    expect(runs.runs[1].cost_usd).toBeCloseTo(6.2);
    expect(runs).toMatchObject({ count: 621, complete: true });
    // The agent page's Usage tab answers the same runs.
    const tab = await get('overview');
    expect(tab.runs).toEqual(runs.runs);
    expect(tab.runs_complete).toBe(true);
    // One run is answered of two, and the answer says that there are more.
    expect(await get('runs?limit=1')).toMatchObject({ count: 621, complete: false, runs: [{ run_id: 'run-late' }] });
    // Another owner has none of it.
    expect(await get('runs', 'erin')).toEqual({ count: 0, runs: [], complete: true });
  });

  it('sums a capability over every call too, and takes a plain date as the whole day', async () => {
    for (let i = 0; i < 510; i++) {
      await recordUsageEvent(storage, {
        agentGaii: agent.gaii, ownerGhii: ghii, source: 'telemetry', ts: `2026-12-01T18:00:00.${String(i).padStart(3, '0')}Z`, model: 'm',
        providerCostUsd: 0.01, capabilityId: 'cap-long', consumerGhii: i % 2 ? `bob@${NODE}` : undefined,
      });
    }
    const caps = await get('capabilities?to=2026-12-01');
    expect(caps.capabilities).toHaveLength(1);
    expect(caps.capabilities[0]).toMatchObject({ capability_id: 'cap-long', calls: 510, producers: [agent.gaii], consumers: [`bob@${NODE}`] });
    expect(caps).toMatchObject({ count: 510, complete: true });
    expect((await get('runs?from=2026-12-01&to=2026-12-01')).runs).toMatchObject([{ run_id: '(no run)', calls: 510 }]);
    expect((await get('runs?to=2026-11-30')).runs).toEqual([]);
  });
});
