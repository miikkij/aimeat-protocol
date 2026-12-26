/**
 * @file test/unit/app-tool-task-input.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A sold app tool that is delivered as a task carries the seller's fixed input
 *   (`lockedInput`) over the buyer's, as a tool that is called does (commerce/sellable-resolvers.ts).
 *   Usage kept: the buyer's other fields reach the task, and a tool that fixes nothing hands over the
 *   buyer's input as it came.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-tool-task-input.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 78).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { CheckoutLineItem, CheckoutSessionRecord } from '../../src/commerce/types.js';
import { appToolSellableResolver } from '../../src/commerce/sellable-resolvers.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'unit-node';
const config = { nodeId: NODE, pacingTollDefault: 0, extensionMaxDebitPerCall: 1000 } as unknown as AimeatConfig;

describe('the input of a sold tool that is delivered as a task', () => {
  let storage: SqliteStorage;
  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    await standingAccount(storage, 'sally');
    const now = new Date().toISOString();
    await storage.setMemory({
      key: 'apps.shop.html.tools', ownerGaii: `sally@${NODE}`, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: { version: 1, tools: [
        { name: 'report-basic', description: 'the basic report', tollMorsels: 2, lockedInput: { tier: 'basic' } },
        { name: 'report-open', description: 'a report as asked', tollMorsels: 2 },
      ] },
    });
  });
  afterEach(() => { storage.close(); });

  /** The tool input on the task the purchase made; undefined when the task names none. */
  async function taskInput(tool: string, input?: Record<string, unknown>): Promise<unknown> {
    const sellable = await appToolSellableResolver().resolve(storage, config, { kind: 'app-tool', app: 'sally/shop.html', tool }, 'bob');
    if (!sellable.fulfill) throw new Error('an app tool has a delivery of its own');
    const item = { kind: 'app-tool', app: 'sally/shop.html', offerId: tool, title: tool, agent: 'sally/shop.html', quantity: 1, unitPrice: 0, ...(input ? { input } : {}) } as unknown as CheckoutLineItem;
    const session = { id: `s-${tool}`, buyerIdentity: `bob@${NODE}`, sellerGhii: `sally@${NODE}`, currency: 'EUR' } as unknown as CheckoutSessionRecord;
    const done = await sellable.fulfill({ storage, config }, { session, item });
    if (!done.taskId) throw new Error('the purchase made no task');
    const line = (await storage.getAgentTask(done.taskId))?.description.split('\n').find(l => l.startsWith('Tool input: '));
    return line === undefined ? undefined : JSON.parse(line.slice('Tool input: '.length));
  }

  it('the field the seller fixed is the seller\'s, whatever the buyer sent', async () => {
    expect(await taskInput('report-basic', { tier: 'premium', topic: 'rivers' })).toEqual({ tier: 'basic', topic: 'rivers' });
  });

  it('the task says what the seller fixed when the buyer sent nothing', async () => {
    expect(await taskInput('report-basic')).toEqual({ tier: 'basic' });
  });

  it('kept: a tool that fixes nothing hands the buyer\'s input over as it came, and none stays none', async () => {
    expect(await taskInput('report-open', { tier: 'premium' })).toEqual({ tier: 'premium' });
    expect(await taskInput('report-open')).toBeUndefined();
  });
});
