/**
 * @file test/unit/signal-limit-on-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The size limit of a signal holds for a new or a grown signal. An offers document or a
 *   workflow stored before the limit is read, listed, saved again and restored as it is
 *   (services/workflow/signal-limits.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/signal-limit-on-write.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U8, the limit belongs to the write).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { reconcileOwnerOfferings } from '../../src/services/exchange/projection.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { publishAgentOffers } from '../../src/services/agent/offers-write.js';
import { getWorkflow, saveWorkflow } from '../../src/services/workflow/store.js';
import { SignalSchema } from '../../src/models/workflow-signals.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const WRITER = `writer#${ALICE}`;
const KEY = 'agents.writer.offers';
let storage: Storage;
let config: AimeatConfig;

/** Groups of 50 conditions, each group within its own limit of 50. */
const signalOf = (groups: number, name = 'shop') => ({ all: Array.from({ length: groups }, (_, g) => ({ all: Array.from({ length: 50 }, (_x, i) => ({ kind: 'deterministic', op: 'exists', key: `${name}.${g}.${i}` })) })) });
const offer = (id: string, more: object = {}) => ({
  id, title: `Report ${id}`, ask: 'Write a report.', deliverable: { format: 'document' }, visibility: 'public', exchange: true,
  priceMoney: { amount: 1_000_000, currency: 'EUR' },
  inputSchema: { type: 'object', properties: { a: { type: 'string' } } }, outputSchema: { type: 'object', properties: { b: { type: 'string' } } }, ...more,
});

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig().config, nodeId: NODE };
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ ghii: ALICE, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  await storage.createAgent({ name: 'writer', owner: 'alice', gaii: WRITER, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: at, lastSeen: at } as never);
});
afterEach(async () => { setThisNodeId(null); await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const store = async (offers: object[]) => {
  const at = new Date().toISOString();
  await storage.setMemory({ key: KEY, ownerGaii: WRITER, value: { version: 1, offers }, visibility: 'owner', tags: ['offers'], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};
const write = (offers: object[]) => writeMemoryRecord({ storage, config }, { principal: ALICE, targetGaii: WRITER, scopes: [], roles: ['owner'] },
  { key: KEY, value: { version: 2, offers }, visibility: 'owner', tags: ['offers'], ownerScoped: true, pipeline: 'rest.memory' });

describe('an offers document stored before the limit', () => {
  it('lists its offers, the one with the large signal and the others', async () => {
    const labels = async () => (await reconcileOwnerOfferings(storage, ALICE, { dryRun: true, agentName: 'writer' })).changes.map(c => `${c.action} ${c.label} ${c.reason ?? ''}`.trim());
    await store([offer('plain')]);
    const before = await labels();
    expect(before.join('\n')).toContain('writer:plain');
    await store([offer('plain'), offer('checked', { success_signal: signalOf(5) })]);
    const after = await labels();
    expect(after.join('\n')).not.toContain('INVALID_OFFERS_DOC');
    expect(after.join('\n')).toContain('writer:checked');
    expect(after.filter(l => l.includes('plain'))).toEqual(before);
  });

  it('takes a change to another field, and no growth of the signal', async () => {
    await store([offer('checked', { success_signal: signalOf(5) })]);
    const larger = await write([offer('checked', { success_signal: signalOf(6) })]);
    expect(larger).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/200 conditions/) });
    expect(await write([offer('checked', { success_signal: signalOf(5), title: 'A new title' })])).toMatchObject({ ok: true });
    const published = await publishAgentOffers({ storage, config }, { principal: ALICE, owner: 'alice', scopes: [], roles: ['owner'], pipeline: 'rest.offers' } as never,
      'writer', [offer('checked', { success_signal: signalOf(5), title: 'Another title' })]);
    expect(published).toMatchObject({ ok: true });
  });
});

describe('a new signal over the limit', () => {
  it.each([
    ['success_signal', { success_signal: signalOf(5) }], ['required_to_function', { required_to_function: signalOf(5) }],
    ['dependsOn', { dependsOn: [{ label: 'The shop data', signal: signalOf(5) }] }],
  ])('in the %s of an offer is refused at the memory write, with the limit', async (_field, more) => {
    expect(await write([offer('checked', more)])).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/200 conditions/) });
    expect(await storage.getMemory(WRITER, KEY)).toBeNull();
  });

  it('is refused when the offers are published', async () => {
    const out = await publishAgentOffers({ storage, config }, { principal: ALICE, owner: 'alice', scopes: [], roles: ['owner'], pipeline: 'rest.offers' } as never,
      'writer', [offer('checked', { success_signal: signalOf(5) })]);
    expect(out).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/200 conditions/) });
  });

  it('a nesting no reader can walk is an answer, never an exception', () => {
    let deep: unknown = { kind: 'deterministic', op: 'exists', key: 'a' };
    for (let i = 0; i < 20_000; i++) deep = { all: [deep] };
    expect(SignalSchema.safeParse(deep).success).toBe(false);
  });
});

describe('a workflow', () => {
  const def = (more: object, title = 'Inbox') => ({
    title, description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{ id: 'ask', description: 'ask', ...more, action: { kind: 'human-input', question: { prompt: 'Go on?', header: 'Go', options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: 'inbox-answer' } }],
  });
  const save = (id: string, body: object, opts?: object) => saveWorkflow(storage, config, ALICE, 'alice', id, body, ALICE, undefined, opts as never);

  it('a new condition over the limit is refused, with the limit', async () => {
    const r = await save('inbox', def({ when: signalOf(5) }));
    expect(r.ok).toBe(false);
    expect((r.errors ?? []).join(' ')).toMatch(/200 conditions/);
    expect(await getWorkflow(storage, ALICE, 'inbox')).toBeNull();
  });

  it('one stored before is saved again with a new title, and a kept version of it is restored', async () => {
    expect((await save('inbox', def({ when: signalOf(1) }))).errors ?? []).toEqual([]);
    const rec = (await storage.listMemory(ALICE, { prefix: '' })).find(m => (m.value as { steps?: unknown[] } | null)?.steps)!;
    const steps = (rec.value as { steps: object[] }).steps.map(s => ({ ...s, when: signalOf(5) }));
    await storage.setMemory({ ...rec, value: { ...(rec.value as object), steps }, version: rec.version + 1 });
    expect((await save('inbox', def({ when: signalOf(5) }, 'A new title'))).errors ?? []).toEqual([]);
    expect((await save('inbox', def({ when: signalOf(6) }))).ok).toBe(false);
    // What a restore, a copy and a move to this node hand over is a definition a node stored.
    expect((await save('from-a-kept-version', def({ when: signalOf(5) }), { storedDefinition: true })).errors ?? []).toEqual([]);
  });
});
