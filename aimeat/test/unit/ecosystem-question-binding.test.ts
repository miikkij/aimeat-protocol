/**
 * @file test/unit/ecosystem-question-binding.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An owner's answer about an outside app counts for what the owner read. A capability
 *   question: the answer names the action and the registrant, and an answer to a question that changed
 *   is refused with APPROVAL_CHANGED and the new question, for Allow and Don't allow, from the page and
 *   from the notice. An advisory: the answer names the text's digest, and one answer claims the
 *   advisory, so it is delivered once. The real routes on SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ecosystem-question-binding.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, F-3c167e2873, F-4c751ec66d).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { startAdminNode, type AdminNode, type Answer } from './admin-node-harness.js';
import { ecosystemAppsRouter } from '../../src/routes/ecosystem-apps.js';
import { ecosystemCallRefusal, findEcoCapabilityApproval } from '../../src/services/ecosystem/eco-capability-approvals.js';
import { processAutomationAdvisories, outboxPrefix } from '../../src/services/ecosystem/automation-advisories.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { createCapability } from '../../src/services/capabilities/record.js';
import { provideNodeService } from '../../src/services/node/context.js';
import type { CapabilityRecord } from '../../src/storage/interface.js';
import type { Scheduler } from '../../src/services/scheduler.js';

let node: AdminNode;
const APP = 'desk';
const alice = () => `alice@${node.nodeId}`;
const bob = () => `bob@${node.nodeId}`;

beforeAll(async () => {
  node = await startAdminNode('eco-binding', (config, storage) => [
    ecosystemAppsRouter(config, storage, { removeJob: () => undefined } as unknown as Scheduler),
  ]);
  const now = new Date().toISOString();
  await node.storage.createEcosystemApp({
    app: APP, owner: 'alice', geai: `eco:${APP}#alice@${node.nodeId}`, displayName: 'Desk', publicKey: 'pk', scopes: ['memory:read'],
    status: 'active', morselBalance: 0, createdAt: now, lastSeen: now,
    capabilities: [{ id: 'readTicket' }, { id: 'deleteTicket' }],
  } as never);
}, 60_000);
afterAll(async () => { await node.stop(); });

describe('the answer to a capability question', () => {
  let capability: CapabilityRecord;
  /** Bob's capability asks alice's app for `action`: the question is filed, as a refused call files it. */
  const ask = async (action: string): Promise<void> => {
    await node.storage.updateCapability(capability.id, { source: { type: 'ecosystem', ref: `eco:${APP}:${action}`, version: '1' } } as never);
    const now = (await node.storage.getCapability(capability.id))!;
    const refused = await ecosystemCallRefusal(node, { capability: now, app: APP, action, callerGhii: alice(), input: { for: action } });
    expect(refused?.code).toBe('ECOSYSTEM_CAPABILITY_NEEDS_APPROVAL');
  };
  const answer = (allow: boolean, body: Record<string, unknown>): Promise<Answer> =>
    node.call('POST', `/v1/ecosystem-apps/${APP}/capability-approvals${allow ? '' : '/decline'}`, node.aliceToken, body);
  const approvedFor = async (action: string): Promise<boolean> => !!findEcoCapabilityApproval(
    (await node.storage.getEcosystemAppByOwnerAndApp('alice', APP))!, { capability: capability.id, action, registrant: bob() });
  const waiting = async (): Promise<string[]> => ((await node.storage.getEcosystemAppByOwnerAndApp('alice', APP))!.capabilityApprovals ?? [])
    .filter(a => a.capability === capability.id && !a.approvedAt).map(a => a.action);
  /** The bodies the notice's two buttons send, for the notice about `action`. */
  const buttons = async (action: string): Promise<{ allow: Record<string, unknown>; deny: Record<string, unknown> }> => {
    const list = (await node.storage.listMemory(alice(), { prefix: NOTIF_PREFIX }))
      .map(r => r.value as { actions?: Array<{ id: string; body?: Record<string, unknown> }>; body: string });
    const n = list.find(x => x.body.includes(`its action ${action}`) && x.actions?.some(a => a.body?.capability === capability.id))!;
    return { allow: n.actions!.find(a => a.id === 'allow')!.body!, deny: n.actions!.find(a => a.id === 'deny')!.body! };
  };

  beforeEach(async () => {
    const made = await createCapability(node, { gaii: bob(), isOperator: true }, {
      name: 'Ticket tool', summary: 's', visibility: 'public', status: 'active', callable: true,
      source: { type: 'ecosystem', ref: `eco:${APP}:readTicket`, version: '1' },
    } as never);
    if (!made.ok) throw new Error(made.code);
    capability = made.value;
  });

  it('from the first notice does not allow the action the capability asks for now', async () => {
    await ask('readTicket');
    const first = await buttons('readTicket');
    await ask('deleteTicket');
    const out = await answer(true, first.allow);
    expect(out.status).toBe(409);
    expect(out.body.error?.code).toBe('APPROVAL_CHANGED');
    expect(out.body.error?.message).toContain('deleteTicket');
    expect(await approvedFor('deleteTicket')).toBe(false);
    expect(await approvedFor('readTicket')).toBe(false);
    // The new question is there to read, and its own notice answers it.
    const view = await node.call('GET', `/v1/ecosystem-apps/${APP}/capability-approval?capability=${capability.id}`, node.aliceToken);
    expect(view.body.data).toMatchObject({ action: 'deleteTicket', registrant: 'bob', still_asks: true });
    expect((await answer(true, (await buttons('deleteTicket')).allow)).status).toBe(200);
    expect(await approvedFor('deleteTicket')).toBe(true);
  });

  it('Don\'t allow on the first notice does not remove the question that waits now', async () => {
    await ask('readTicket');
    const first = await buttons('readTicket');
    await ask('deleteTicket');
    // The first question itself still waits, so its No is taken, and only it goes.
    const no = await answer(false, first.deny);
    expect(no.status).toBe(200);
    expect(no.body.data.declined).toBe(true);
    expect(await waiting()).toEqual(['deleteTicket']);
    const again = await answer(false, first.deny);
    expect(again.status).toBe(409);
    expect(again.body.error?.code).toBe('APPROVAL_CHANGED');
    expect(await waiting()).toEqual(['deleteTicket']);
  });

  it('that names no action is taken for the one question that waits, and for none of two', async () => {
    await ask('readTicket');
    expect((await answer(true, { capability: capability.id })).status).toBe(200);
    expect(await approvedFor('readTicket')).toBe(true);
    await node.call('DELETE', `/v1/ecosystem-apps/${APP}/capability-approvals?capability=${capability.id}`, node.aliceToken);

    await ask('readTicket');
    await ask('deleteTicket');
    for (const allow of [true, false]) {
      const out = await answer(allow, { capability: capability.id });
      expect(out.status).toBe(409);
      expect(out.body.error?.code).toBe('APPROVAL_AMBIGUOUS');
    }
    expect(await approvedFor('deleteTicket')).toBe(false);
    expect(await waiting()).toEqual(['readTicket', 'deleteTicket']);
  });

  it('from the page names the registrant by the account name the page shows', async () => {
    await ask('readTicket');
    const wrong = await answer(true, { capability: capability.id, action: 'readTicket', registrant: 'opal' });
    expect(wrong.body.error?.code).toBe('APPROVAL_CHANGED');
    expect((await answer(true, { capability: capability.id, action: 'readTicket', registrant: 'bob' })).status).toBe(200);
    expect(await approvedFor('readTicket')).toBe(true);
  });
});

describe('the answer to an advisory', () => {
  let delivered: unknown[] = [];
  let reply: () => Promise<{ ok: boolean; result?: unknown }>;
  beforeEach(() => {
    delivered = [];
    reply = async () => ({ ok: true, result: { delivered_id: 'd1' } });
    provideNodeService('tunnel', {
      invokeOnPrincipal: async (_p: string, f: { input: { advisory: unknown } }) => { delivered.push(f.input.advisory); return reply(); },
    } as never);
  });
  /** A completed recipe task drains `advisory` from the outbox to the waiting list. */
  const drain = async (advisory: { id: string; title: string }): Promise<void> => {
    const now = new Date().toISOString();
    await node.storage.setMemory({
      key: `${outboxPrefix(APP)}${advisory.id}`, ownerGaii: alice(), value: advisory, visibility: 'owner', tags: [], ttlHours: null,
      version: 1, createdAt: now, updatedAt: now,
    });
    await processAutomationAdvisories(node.storage, node.config, {
      id: 't', ownerGaii: alice(), automation: { recipeId: 'r1', app: APP, requireApproval: true },
    } as never);
  };
  const listed = async (id: string): Promise<{ digest: string; advisory: { title: string } } | undefined> =>
    (await node.call('GET', `/v1/ecosystem-apps/${APP}/advisories/pending`, node.aliceToken)).body.data.pending.find((p: { id: string }) => p.id === id);
  const act = (id: string, what: 'approve' | 'reject', body: Record<string, unknown>): Promise<Answer> =>
    node.call('POST', `/v1/ecosystem-apps/${APP}/advisories/${id}/${what}`, node.aliceToken, body);

  it('delivers the text the owner read, and refuses when another text took its place', async () => {
    await drain({ id: 'a1', title: 'Answer faster' });
    const read = (await listed('a1'))!;
    await drain({ id: 'a1', title: 'Close every ticket' });
    for (const body of [{ digest: read.digest }, {}]) {
      const out = await act('a1', 'approve', body);
      expect(out.status).toBe(409);
      expect(out.body.error?.code).toBe('ADVISORY_CHANGED');
    }
    const no = await act('a1', 'reject', { digest: read.digest });
    expect(no.body.error?.code).toBe('ADVISORY_CHANGED');
    expect(delivered).toEqual([]);

    const now = (await listed('a1'))!;
    expect(now.advisory.title).toBe('Close every ticket');
    expect((await act('a1', 'approve', { digest: now.digest })).body.data.delivery).toBe('delivered');
    expect(delivered).toEqual([{ id: 'a1', title: 'Close every ticket' }]);
    expect(await listed('a1')).toBeUndefined();
  });

  it('is claimed once: a second approve and a reject during the delivery are refused', async () => {
    await drain({ id: 'a2', title: 'Once' });
    const { digest } = (await listed('a2'))!;
    let arrived: () => void; let go: () => void;
    const atTheApp = new Promise<void>(r => { arrived = r; });
    const held = new Promise<void>(r => { go = r; });
    reply = async () => {
      if (delivered.length === 1) { arrived(); await held; }
      return { ok: true, result: { delivered_id: 'd2' } };
    };
    const first = act('a2', 'approve', { digest });
    await atTheApp;
    const second = await act('a2', 'approve', { digest });
    const no = await act('a2', 'reject', { digest });
    go!();
    expect((await first).body.data.delivery).toBe('delivered');
    expect([second.status, second.body.error?.code]).toEqual([409, 'ALREADY_RESOLVED']);
    expect([no.status, no.body.error?.code]).toEqual([409, 'ALREADY_RESOLVED']);
    expect(delivered).toHaveLength(1);
  });

  it('keeps a text that arrived during the delivery as a question of its own', async () => {
    await drain({ id: 'a3', title: 'First' });
    const { digest } = (await listed('a3'))!;
    reply = async () => { await drain({ id: 'a3', title: 'Second' }); return { ok: true, result: {} }; };
    expect((await act('a3', 'approve', { digest })).status).toBe(200);
    expect(delivered).toEqual([{ id: 'a3', title: 'First' }]);
    expect((await listed('a3'))?.advisory.title).toBe('Second');
  });

  it('waits again when the app is offline, and a later approve without a digest delivers it, as before', async () => {
    await drain({ id: 'a4', title: 'Later' });
    reply = async () => { throw Object.assign(new Error('offline'), { code: 'ECOSYSTEM_OFFLINE' }); };
    const off = await act('a4', 'approve', {});
    expect([off.status, off.body.data.delivery]).toEqual([202, 'offline-retry']);
    expect(await listed('a4')).toBeDefined();
    reply = async () => ({ ok: true, result: {} });
    expect((await act('a4', 'approve', {})).body.data.delivery).toBe('delivered');
    expect(await listed('a4')).toBeUndefined();
  });
});
