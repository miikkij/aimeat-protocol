/**
 * @file test/unit/ecosystem-events-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The event log of an ecosystem app has a bound in rows and in bytes, while the workflow
 *   engine still gets each event whole; and an event the node sends out names only what its reader may
 *   read: an organism key needs the app's read area, and binding.revoked goes to the removed app only.
 *   Real routes on real SQLite storage; the tunnel is watched on the delivery bus.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ecosystem-events-bounds.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, F-adf5ca4ea9 and F-647f9a58c3).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { ecosystemEventsRouter } from '../../src/routes/ecosystem-events.js';
import { addSubscription, emitEcosystemMemoryWrite, emitEcosystemBindingRevoked } from '../../src/services/ecosystem/events.js';
import { nodeContext, provideNodeService, type NodeContext } from '../../src/services/node/context.js';
import { onDeliveryEvent, offDeliveryEvent, type DeliveryEvent } from '../../src/services/event-bus.js';
import { issueJWT } from '../../src/auth/jwt.js';
import type { EcoDataAreaGrant } from '../../src/storage/interface.js';

const LOG_KEY = 'ecosystem.inbound.log';
const LOG_BYTES = 64 * 1024;
let node: AdminNode;
let toWorkflow: Array<Record<string, unknown>> = [];
let sent: DeliveryEvent[] = [];
let workflowBefore: NodeContext['workflow'];
const watch = (evt: DeliveryEvent): void => { sent.push(evt); };

beforeAll(async () => {
  node = await startAdminNode('eco-events', (config, storage) => [ecosystemEventsRouter(config, storage)]);
  workflowBefore = nodeContext().workflow;
  provideNodeService('workflow', {
    onEcosystemEvent: async (_app: string, _event: string, _version: number, _owner: string, data: Record<string, unknown>) => { toWorkflow.push(data); },
  } as unknown as NodeContext['workflow']);
  onDeliveryEvent(watch);
}, 60_000);
afterAll(async () => {
  offDeliveryEvent(watch);
  provideNodeService('workflow', workflowBefore);
  await node.stop();
});
beforeEach(() => { toWorkflow = []; sent = []; });

/** A connected app of alice's with these read and write areas. */
async function connected(app: string, dataAreas: EcoDataAreaGrant[] = []): Promise<{ geai: string; token: string }> {
  const geai = `eco:${app}#alice@${node.nodeId}`;
  await node.storage.createEcosystemApp({
    app, owner: 'alice', geai, publicKey: 'k', scopes: ['events:emit', 'memory:read'], dataAreas,
    status: 'active', morselBalance: 0, createdAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
  } as never);
  const id = `s-${app}`;
  await node.storage.createSession({ sessionId: id, gaii: geai, owner: 'alice', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  const token = await issueJWT({ sub: geai, owner: 'alice', node: node.nodeId, roles: ['ecosystem'], scopes: ['events:emit', 'memory:read'], eco_app: app } as never, 3600, id);
  return { geai, token };
}
const emit = (token: string, event: string, data: Record<string, unknown>) =>
  node.call('POST', '/v1/ecosystem/events', token, { event, version: 1, data });

interface Line { event: string; data: Record<string, unknown> }
async function log(geai: string): Promise<{ lines: Line[]; bytes: number }> {
  const value = (await node.storage.getMemory(geai, LOG_KEY))?.value as Line[];
  return { lines: value, bytes: Buffer.byteLength(JSON.stringify(value), 'utf8') };
}

describe('the event log of an app', () => {
  it('keeps the start of a large event with a mark, and the workflow engine gets the event whole', async () => {
    const { geai, token } = await connected('bulk');
    const body = 'ä'.repeat(40_000);
    expect((await emit(token, 'report.ready', { body })).status).toBe(200);

    expect(toWorkflow).toEqual([{ body }]);
    const { lines, bytes } = await log(geai);
    expect(lines).toHaveLength(1);
    expect(lines[0].event).toBe('report.ready');
    expect(lines[0].data).toMatchObject({ _cut: true, bytes: Buffer.byteLength(JSON.stringify({ body }), 'utf8') });
    expect(String(lines[0].data.start)).toContain('ää');
    expect(bytes).toBeLessThan(8 * 1024);
  });

  it('keeps a small event as it came, and the newest fifty', async () => {
    const { geai, token } = await connected('steady');
    for (let i = 0; i < 53; i++) expect((await emit(token, `tick.${i}`, { n: i, note: 'as it came' })).status).toBe(200);
    const { lines } = await log(geai);
    expect(lines.map(l => l.event)).toEqual(Array.from({ length: 50 }, (_, i) => `tick.${i + 3}`));
    expect(lines[49].data).toEqual({ n: 52, note: 'as it came' });
  });

  it('stays under its size however many events come, and the newest are the ones kept', async () => {
    const { geai, token } = await connected('chatty');
    for (let i = 0; i < 50; i++) expect((await emit(token, `row.${i}`, { text: 'x'.repeat(3_000) })).status).toBe(200);
    const { lines, bytes } = await log(geai);
    expect(bytes).toBeLessThanOrEqual(LOG_BYTES);
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.at(-1)!.event).toBe('row.49');
  });

  it('brings a log that is already too large down on the next event', async () => {
    const { geai, token } = await connected('old');
    const now = new Date().toISOString();
    const old = Array.from({ length: 50 }, (_, i) => ({ id: `o${i}`, event: `old.${i}`, version: 1, timestamp: now, receivedAt: now, data: { text: 'y'.repeat(50_000) } }));
    await node.storage.setMemory({
      ownerGaii: geai, key: LOG_KEY, value: old, visibility: 'private', tags: ['ecosystem-inbound'],
      version: 1, createdAt: now, updatedAt: now,
    } as never);
    expect((await emit(token, 'fresh', { n: 1 })).status).toBe(200);
    const { lines, bytes } = await log(geai);
    expect(bytes).toBeLessThanOrEqual(LOG_BYTES);
    expect(lines.at(-1)).toMatchObject({ event: 'fresh', data: { n: 1 } });
    expect(lines.at(-2)!.event).toBe('old.49');
  });
});

describe('an event the node sends to an app', () => {
  const area = (pattern: string, rights: ('read' | 'write')[]): EcoDataAreaGrant => ({ area: 'organisms', pattern, rights } as EcoDataAreaGrant);
  const subscribe = (geai: string, event: string) =>
    addSubscription(node.storage, node.nodeId, { geai, ownerGhii: `alice@${node.nodeId}`, event, transport: ['tunnel'] });

  it('names an organism key only to an app that may read it', async () => {
    const reader = await connected('reader', [area('org-1', ['read'])]);
    const writer = await connected('writer', [area('org-1', ['write'])]);
    const none = await connected('none');
    for (const a of [reader, writer, none]) await subscribe(a.geai, 'memory.write');

    await emitEcosystemMemoryWrite(node.storage, node.config, `helper#alice@${node.nodeId}`, 'organism.org-1.ws.plan.notes.first');
    expect(sent.map(s => s.target)).toEqual([reader.geai]);

    sent = [];
    await emitEcosystemMemoryWrite(node.storage, node.config, `helper#alice@${node.nodeId}`, 'organism.org-2.ws.plan.notes.first');
    expect(sent).toEqual([]);

    // The owner's own keys are announced as before: the subscription is the owner's choice.
    await emitEcosystemMemoryWrite(node.storage, node.config, `alice@${node.nodeId}`, 'crm.customers');
    expect(sent.map(s => s.target).sort()).toEqual([none.geai, reader.geai, writer.geai].sort());
  });

  it('tells a removal to the removed app only', async () => {
    const gone = await connected('gone');
    const other = await connected('other');
    await subscribe(gone.geai, '*');
    await subscribe(other.geai, '*');
    await emitEcosystemBindingRevoked(node.storage, node.config, `alice@${node.nodeId}`, gone.geai, 'owner_revoked');
    expect(sent.map(s => [s.target, s.kind])).toEqual([[gone.geai, 'binding.revoked']]);
  });
});
