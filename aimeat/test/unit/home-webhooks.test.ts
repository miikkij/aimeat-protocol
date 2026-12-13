/**
 * @file test/unit/home-webhooks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description webhooksByPrincipal (services/home/agents.ts): the one line the Agents page shows for
 *   an agent's webhook URLs. A target bound to one A2A task is not the agent's; every target off is
 *   `off`; a failing live target wins over a fine one; nothing sent is `new`.
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (wish-agentit-sivu-agentin-her-tysosoite-push-osoite-n-kyy-ja-aset).
 */
import { describe, it, expect } from 'vitest';
import { webhooksByPrincipal } from '../../src/services/home/agents.js';
import type { AgentV2PushConfigRecord } from '../../src/storage/interface.js';

const A = 'bot#alice@node-test';
const B = 'other#alice@node-test';

function target(over: Partial<AgentV2PushConfigRecord>): AgentV2PushConfigRecord {
  return {
    id: over.id ?? 'id', principal: A, taskId: null, owner: 'alice',
    url: 'https://hooks.example.test/wake?k=secret', token: null, authSchemes: [], authCredentials: null,
    createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-13T00:00:00.000Z',
    lastSuccessAt: null, lastFailureAt: null, failCount: 0, disabledAt: null,
    ...over,
  };
}

describe('webhooksByPrincipal', () => {
  it('gives the host, never the path or query, and `new` before any call', () => {
    const v = webhooksByPrincipal([target({})]).get(A);
    expect(v).toEqual({ host: 'hooks.example.test', count: 1, state: 'new', last_success_at: null });
  });

  it('leaves out a target bound to one task', () => {
    expect(webhooksByPrincipal([target({ taskId: 'task-1' })]).has(A)).toBe(false);
  });

  it('is `fine` after a call went through, `failing` while a live target fails, `off` when all are off', () => {
    const ok = target({ id: '1', lastSuccessAt: '2026-12-13T01:00:00.000Z' });
    expect(webhooksByPrincipal([ok]).get(A)?.state).toBe('fine');
    const bad = target({ id: '2', createdAt: '2026-12-13T00:00:01.000Z', failCount: 3, lastFailureAt: '2026-12-13T02:00:00.000Z' });
    const both = webhooksByPrincipal([ok, bad]).get(A);
    expect(both?.state).toBe('failing');
    expect(both?.count).toBe(2);
    expect(both?.last_success_at).toBe('2026-12-13T01:00:00.000Z');
    const off = target({ disabledAt: '2026-12-13T03:00:00.000Z', failCount: 10 });
    expect(webhooksByPrincipal([off]).get(A)?.state).toBe('off');
  });

  it('keeps each principal apart', () => {
    const m = webhooksByPrincipal([target({ id: '1' }), target({ id: '2', principal: B, url: 'https://b.example.test/' })]);
    expect(m.get(A)?.host).toBe('hooks.example.test');
    expect(m.get(B)?.host).toBe('b.example.test');
  });
});
