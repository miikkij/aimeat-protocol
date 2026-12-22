/**
 * @file test/unit/webhook-dispatcher-deactivated.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent webhook dispatcher and a deactivated account (secaudit2026nov08 round 14, older
 *   item O2). safeFetch and validateOutboundUrl are recorders, as in webhook-dispatcher.test.ts, and
 *   storage is a small in-memory stand-in that also answers getOwner.
 *   - Designed use: the agent of an active account gets the event, signed, once.
 *   - While the account is deactivated the agent gets no webhook, and nothing is counted against it.
 *   - After reactivation the next event is delivered again: nothing was deleted or switched off.
 *   - A retry asks the same two questions as the first attempt.
 * @usage cd aimeat && pnpm exec vitest run test/unit/webhook-dispatcher-deactivated.test.ts
 * @version-history
 *   2026-12-22 — The retries: an account deactivated, or an agent stopped, between two attempts gets no
 *     more of them (security review portion 37, F-46bc853c89).
 *   v1.0.0 — 2026-11-08 — Initial (secaudit2026nov08 round 14, older item O2).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const calls: string[] = [];
let status = 200;

vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: vi.fn(async () => ({ valid: true })),
  safeFetch: vi.fn(async (url: string) => { calls.push(url); return new Response('{}', { status }); }),
}));

const { createWebhookDispatcher } = await import('../../src/services/webhook-dispatcher.js');

const GAII = 'bot#alice@node';
type Agent = { gaii: string; webhookUrl: string; webhookSecret: string; webhookEnabled: boolean; webhookFailCount: number; stoppedAt?: string };
let agent: Agent;
let disabledAt: string | null = null;
const storage = {
  getAgent: async () => agent,
  getOwner: async (name: string) => (name === 'alice' ? { name: 'alice', disabledAt } : null),
  updateAgent: async (_g: string, u: Partial<Agent>) => { agent = { ...agent, ...u }; return agent; },
  appendDeliveryLog: async () => undefined,
  pruneDeliveryLog: async () => 0,
};
const dispatcher = createWebhookDispatcher({ config: { nodeId: 'node' } as never, storage: storage as never });

/** Let the fetch promise chain and the bookkeeping after it run. */
async function settle() { for (let i = 0; i < 20; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); }

describe('the webhook dispatcher and a deactivated account', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    calls.length = 0;
    status = 200;
    disabledAt = null;
    agent = { gaii: GAII, webhookUrl: 'https://agent.example/hook', webhookSecret: 'secret-0123456789', webhookEnabled: true, webhookFailCount: 0 };
  });
  afterEach(() => { vi.useRealTimers(); });

  it('delivers to the agent of an active account (designed use)', async () => {
    await dispatcher.dispatchWebhookEvent(GAII, 'message.inbound', { message_id: 'm1' });
    await settle();
    expect(calls).toEqual(['https://agent.example/hook']);
  });

  it('sends nothing while the account is deactivated, and counts nothing against the webhook', async () => {
    disabledAt = new Date().toISOString();
    await dispatcher.dispatchWebhookEvent(GAII, 'message.inbound', { message_id: 'm2' });
    await dispatcher.dispatchWebhookEvent(GAII, 'task.updated', { task_id: 't2' });
    await settle();
    expect(calls).toEqual([]);
    expect(agent.webhookFailCount).toBe(0);
    expect(agent.webhookEnabled).toBe(true);
  });

  it('delivers again after reactivation', async () => {
    disabledAt = new Date().toISOString();
    await dispatcher.dispatchWebhookEvent(GAII, 'message.inbound', { message_id: 'm3' });
    disabledAt = null;
    await dispatcher.dispatchWebhookEvent(GAII, 'message.inbound', { message_id: 'm4' });
    await settle();
    expect(calls).toEqual(['https://agent.example/hook']);
  });
});

describe('a retry asks what the first attempt asked (F-46bc853c89)', () => {
  const ALL_RETRIES_MS = 5_000 + 30_000 + 120_000;
  beforeEach(() => {
    vi.useFakeTimers();
    calls.length = 0;
    status = 503;
    disabledAt = null;
    agent = { gaii: GAII, webhookUrl: 'https://agent.example/hook', webhookSecret: 'secret-0123456789', webhookEnabled: true, webhookFailCount: 0 };
  });
  afterEach(() => { vi.useRealTimers(); });

  it('an account deactivated after the first attempt gets no retry, and nothing is counted', async () => {
    await dispatcher.dispatchWebhookEvent(GAII, 'task.updated', { task_id: 'r1' });
    await settle();
    expect(calls).toHaveLength(1);
    disabledAt = new Date().toISOString();
    await vi.advanceTimersByTimeAsync(ALL_RETRIES_MS); await settle();
    expect(calls).toHaveLength(1);
    expect(agent.webhookFailCount).toBe(0);
    expect(agent.webhookEnabled).toBe(true);
  });

  it('an agent stopped after the first attempt gets no retry of an event that wakes it for new work', async () => {
    await dispatcher.dispatchWebhookEvent(GAII, 'message.inbound', { message_id: 'r2' });
    await settle();
    expect(calls).toHaveLength(1);
    agent = { ...agent, stoppedAt: new Date().toISOString() };
    await vi.advanceTimersByTimeAsync(ALL_RETRIES_MS); await settle();
    expect(calls).toHaveLength(1);
    expect(agent.webhookFailCount).toBe(0);
  });

  it('a stopped agent still gets the retry of an event about work it is doing (designed use)', async () => {
    await dispatcher.dispatchWebhookEvent(GAII, 'task.updated', { task_id: 'r3' });
    await settle();
    agent = { ...agent, stoppedAt: new Date().toISOString() };
    status = 200;
    await vi.advanceTimersByTimeAsync(5_000); await settle();
    expect(calls).toHaveLength(2);
  });

  it('an active account and agent get the retry (designed use)', async () => {
    await dispatcher.dispatchWebhookEvent(GAII, 'message.inbound', { message_id: 'r4' });
    await settle();
    status = 200;
    await vi.advanceTimersByTimeAsync(5_000); await settle();
    expect(calls).toHaveLength(2);
    expect(agent.webhookFailCount).toBe(0);
  });
});
