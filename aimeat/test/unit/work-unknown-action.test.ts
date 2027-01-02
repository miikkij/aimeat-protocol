/**
 * @file test/unit/work-unknown-action.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Commissioning work on this node (services/work/create-work-item.ts, which POST /v1/work,
 *   /v1/work/request, /v1/work/batch and aimeat_action_execute all run), on SQLite: work for an action
 *   the provider never published is refused with 404 ACTION_NOT_FOUND and nothing is stored, so it can
 *   no longer fill the provider's pending queue for free; work for a published action is taken, holds
 *   the action's pacing, and the queue ceiling still counts only open work of that provider.
 * @usage cd aimeat && pnpm exec vitest run test/unit/work-unknown-action.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 69: F-ac955dbe77, F-0743383df3).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createWorkItem } from '../../src/services/work/create-work-item.js';

const NODE = 'aimeat-unit-work-unknown-001';
const ALICE = `alice@${NODE}`;
const HELPER = `helper#bob@${NODE}`;
const OTHER = `other#carol@${NODE}`;
const GHOST = `ghost#bob@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, workQueueMaxPending: 3 } as AimeatConfig;

let storage: Storage;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob', 'carol']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({
      username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false,
      morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now,
    } as never);
  }
  for (const gaii of [HELPER, OTHER]) {
    await storage.createAgent({
      name: gaii.split('#')[0], owner: gaii.split('#')[1]!.split('@')[0], gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0,
      capabilities: [], defaultScopes: [], createdAt: now, lastSeen: now,
    } as never);
  }
  // An action row of an agent nobody holds: an erasure or a removal that left it, or a name not taken yet.
  for (const [id, provider, toll] of [['translate', HELPER, 0], ['paced', HELPER, 4], ['theirs', OTHER, 0], ['orphan', GHOST, 0]] as const) {
    await storage.createAction({
      id, providerGaii: provider, displayName: id, description: id, category: 'utility',
      inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, pricing: { tollMorsels: toll }, tags: [], createdAt: now, updatedAt: now,
    });
  }
});
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

const ask = (action_id: string, provider_gaii = HELPER) =>
  createWorkItem(config, storage, ALICE, { action_id, provider_gaii, input: { text: 'hello' }, ttl_hours: 720 }, new Map());

describe('work the requester has too few morsels for', () => {
  it('is refused with 402 that says how to get more (Core PACE-10), and stores nothing', async () => {
    const out = await ask('paced');
    expect(out).toMatchObject({ status: 402, code: 'INSUFFICIENT_MORSELS' });
    expect((out as { error: string }).error).toContain('POST /v1/wallet/request');
    expect(await storage.listWorkByProvider(HELPER)).toEqual([]);
  });
});

describe('work for an action the provider never published', () => {
  it('is refused with 404 ACTION_NOT_FOUND and stores nothing', async () => {
    const out = await ask('no-such-action');
    expect(out).toMatchObject({ status: 404, code: 'ACTION_NOT_FOUND' });
    expect(await storage.listWorkByProvider(HELPER)).toEqual([]);
  });

  it('an action another provider published is not this provider\'s action', async () => {
    const out = await ask('theirs');
    expect(out).toMatchObject({ status: 404, code: 'ACTION_NOT_FOUND' });
    expect(await storage.listWorkByProvider(HELPER)).toEqual([]);
  });

  it('cannot fill the provider\'s queue: after many such requests, work for a published action is taken', async () => {
    for (let i = 0; i < 5; i++) expect(await ask(`free-${i}`)).toMatchObject({ status: 404, code: 'ACTION_NOT_FOUND' });
    const real = await ask('translate');
    expect('work' in real && real.work.status).toBe('pending');
    expect((await storage.listWorkByProvider(HELPER)).map(w => w.actionId)).toEqual(['translate']);
  });
});

describe('work for a provider nobody holds (coherence C1)', () => {
  it('an agent or a person this node does not have is refused with 404 NOT_FOUND and nothing is stored', async () => {
    for (const provider of [GHOST, `dave@${NODE}`, `eco:none#bob@${NODE}`]) {
      expect(await ask('orphan', provider), provider).toMatchObject({ status: 404, code: 'NOT_FOUND' });
      expect(await storage.listWorkByProvider(provider)).toEqual([]);
    }
  });

  it('a person of this node who published the action is a provider', async () => {
    const now = new Date().toISOString();
    await storage.createAction({
      id: 'in-person', providerGaii: `carol@${NODE}`, displayName: 'p', description: 'p', category: 'utility',
      inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, pricing: { tollMorsels: 0 }, tags: [], createdAt: now, updatedAt: now,
    });
    expect('work' in await ask('in-person', `carol@${NODE}`)).toBe(true);
    expect((await storage.listWorkByProvider(`carol@${NODE}`)).map(w => w.actionId)).toEqual(['in-person']);
  });
});

describe('work for a published action (the use that stays)', () => {
  it('is taken and holds the action\'s pacing from the requester', async () => {
    expect(await storage.creditBalance(ALICE, 50)).toBe(true);
    const out = await ask('paced');
    expect('work' in out).toBe(true);
    const [stored] = await storage.listWorkByProvider(HELPER);
    expect(stored).toMatchObject({ actionId: 'paced', status: 'pending', requesterGaii: ALICE });
    expect(stored!.cost.total).toBeGreaterThanOrEqual(4);
    const held = (await storage.getTransactions(ALICE)).filter(t => t.type === 'escrow_hold');
    expect(held.map(t => t.amount)).toEqual([-stored!.cost.total]);
  });

  it('the queue ceiling counts the provider\'s open work only', async () => {
    for (let i = 0; i < 3; i++) expect('work' in await ask('translate')).toBe(true);
    // Work of another provider and finished work do not count toward this provider's ceiling.
    expect('work' in await ask('theirs', OTHER)).toBe(true);
    expect(await ask('translate')).toMatchObject({ status: 429, code: 'QUEUE_FULL' });
    const [first] = await storage.listWorkByProvider(HELPER);
    await storage.transitionWorkStatus(first!.trackingCode, ['pending'], 'delivered', new Date().toISOString());
    expect('work' in await ask('translate')).toBe(true);
    const open = (await storage.listWorkByProvider(HELPER)).filter(w => w.status === 'pending');
    expect(open).toHaveLength(3);
  });
});

describe('what one request reads (F-0743383df3)', () => {
  it('neither the node\'s whole action table nor the provider\'s whole work history', async () => {
    const actions = vi.spyOn(storage, 'listActions');
    const history = vi.spyOn(storage, 'listWorkByProvider');
    expect('work' in await ask('translate')).toBe(true);
    expect(actions).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
  });
});

describe('the lifetime of a work request, on every caller (coherence review, ttl_hours)', () => {
  const withTtl = (ttl_hours: unknown) =>
    createWorkItem(config, storage, ALICE, { action_id: 'translate', provider_gaii: HELPER, input: { text: 'hello' }, ttl_hours: ttl_hours as number }, new Map());

  it('a lifetime of 0 or less, past 720 hours, or not a number is refused as REST refuses it, and nothing is stored', async () => {
    for (const ttl of [-1, 0, 721, 1_000_000, Number.NaN, Number.POSITIVE_INFINITY, '24']) {
      expect(await withTtl(ttl), String(ttl)).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    }
    expect(await storage.listWorkByProvider(HELPER)).toEqual([]);
  });

  it('the default, a fraction of an hour and the 720-hour ceiling are taken, and the item ends when asked', async () => {
    for (const ttl of [undefined, 0.5, 720]) expect('work' in await withTtl(ttl), String(ttl)).toBe(true);
    const ends = (await storage.listWorkByProvider(HELPER)).map(w => Math.round((Date.parse(w.ttlExpiresAt) - Date.parse(w.createdAt)) / 60_000)).sort((a, b) => a - b);
    expect(ends).toEqual([30, 24 * 60, 720 * 60]);
  });
});
