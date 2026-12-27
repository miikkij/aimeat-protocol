/**
 * @file test/unit/closed-account-places.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A closed account and a moderator's decision, where no single-node E2E suite reaches: what goes
 *   to a peer (the replication rule, the round that takes a copy back, the genesis read), the company's own
 *   address, and the levels a skill is read at. The rest: test/e2e-closed-account-places.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/closed-account-places.test.ts
 * @version-history
 *   2026-12-27 — Initial (consumer accounts phase 5).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (url: string, init: { body?: string } = {}) => {
    calls.push(`${new URL(url).pathname.split('/').pop()} ${(JSON.parse(init.body ?? '{}') as { key?: string }).key}`);
    return { ok: true, status: 200, headers: new Headers(), text: '{}', json: {} };
  },
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { isEligibleForReplication, replicateMemoryToAllPeers } from '../../src/services/memory/replication.js';
import { answerGenesisRead } from '../../src/services/genesis/memory-read.js';
import { mayReadSkill } from '../../src/services/skill/audience.js';
import { companyAtAddress } from '../../src/utils/company-served.js';

const NODE = 'closed-test-node';
const alice = `alice@${NODE}`;
const KEYS = ['notes.guide', 'notes.other', 'skills.tide.manifest'];
const decided = (targetType: string, targetId: string) => setWithheldState([], [{ targetType, targetId }]);

let storage: Storage;
let config: AimeatConfig;
let peerId: string;
const peers = () => new Map([[peerId, {
  nodeId: peerId, url: `https://${peerId}.example.test`, publicKey: 'unused', status: 'active', addedAt: new Date().toISOString(),
  replicateMemory: true, peerMode: 'federation', tier: 'member',
} as unknown as PeerInfo]]);

beforeEach(async () => {
  setThisNodeId(NODE);
  calls.length = 0;
  peerId = `peer-${randomUUID().slice(0, 8)}`;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  const now = new Date().toISOString();
  const keys = await generateKeyPair();
  await storage.setNodeKey(keys.publicKey, keys.privateKey);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: alice, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
  await storage.createConsent({ id: randomUUID(), ownerGaii: alice, dataPattern: '**', recipient: '*', purpose: 'network', scope: 'federation', expires: null, status: 'active', grantedAt: now } as never);
  for (const key of KEYS) {
    await storage.setMemory({ key, ownerGaii: alice, value: { key }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
  }
});
afterEach(() => { setWithheldState([], []); setThisNodeId(null); });

const eligible = async (): Promise<string[]> => {
  const out: string[] = [];
  for (const key of KEYS) if ((await isEligibleForReplication(storage, alice, key, peerId)).eligible) out.push(key);
  return out;
};
const answered = async (key: string): Promise<string[]> =>
  (await answerGenesisRead({ config, storage }, peerId, { gaii: alice, key }, 0)).results.map(r => r.key);
const round = async (): Promise<string[]> => { calls.length = 0; await replicateMemoryToAllPeers(config, storage, peers()); return [...calls].sort(); };

describe('what goes to a peer', () => {
  it('a closed account\'s records are not eligible, and are again when the account opens', async () => {
    expect(await eligible()).toEqual(KEYS);
    setWithheldState(['alice'], []);
    expect(await eligible()).toEqual([]);
    setWithheldState([], []);
    expect(await eligible()).toEqual(KEYS);
  });

  it('a record decided against is not eligible, and the records beside it are', async () => {
    decided('memory', `${alice}::notes.guide`);
    expect(await eligible()).toEqual(['notes.other', 'skills.tide.manifest']);
  });

  it('a skill decided against takes its manifest record with it', async () => {
    decided('skill', `${alice}::tide`);
    expect(await eligible()).toEqual(['notes.guide', 'notes.other']);
  });

  it('a round takes back what the peer holds of a closed account, and sends it again when the account opens', async () => {
    expect(await round()).toEqual(KEYS.map(k => `replicate ${k}`));
    setWithheldState(['alice'], []);
    expect(await round()).toEqual(KEYS.map(k => `retract ${k}`));
    expect(await round()).toEqual([]);
    setWithheldState([], []);
    expect(await round()).toEqual(KEYS.map(k => `replicate ${k}`));
  });

  it('a round takes back one record decided against', async () => {
    await round();
    decided('memory', `${alice}::notes.guide`);
    expect(await round()).toEqual(['retract notes.guide']);
  });

  it('the genesis read answers neither', async () => {
    expect(await answered('notes.guide')).toEqual(['notes.guide']);
    decided('memory', `${alice}::notes.guide`);
    expect(await answered('notes.guide')).toEqual([]);
    expect(await answered('notes.other')).toEqual(['notes.other']);
    setWithheldState(['alice'], []);
    expect(await answered('notes.other')).toEqual([]);
  });
});

describe('the company address', () => {
  it('has no company while its owner\'s account is closed', () => {
    const company = { id: 'co-1', status: 'active', ownerGhii: alice } as CompanyRecord;
    expect(companyAtAddress(company)).toBe(true);
    setWithheldState(['alice'], []);
    expect(companyAtAddress(company)).toBe(false);
    expect(companyAtAddress({ ...company, ownerGhii: `bob@${NODE}` } as CompanyRecord)).toBe(true);
  });
});

describe('the levels a skill is read at', () => {
  const bob = { ownerName: 'bob', sub: 'bob' };
  const skill = (visibility: string, audience?: string) => ({ ownerGaii: alice, key: 'skills.tide.manifest', visibility, value: audience ? { audience } : {} }) as never;
  const reads = (visibility: string, reader: { ownerName: string | null }, audience?: string) => mayReadSkill(storage, skill(visibility, audience), 'user', 'alice', reader);

  it('a closed owner\'s skill is read at the public and members levels by nobody else', async () => {
    expect([await reads('public', { ownerName: null }), await reads('members', bob)]).toEqual([true, true]);
    setWithheldState(['alice'], []);
    expect([await reads('public', { ownerName: null }), await reads('members', bob), await reads('public', bob)]).toEqual([false, false, false]);
  });

  it('the members of an organism keep a closed owner\'s skill, and lose one decided against', async () => {
    const now = new Date().toISOString();
    const org = randomUUID();
    await storage.createOrganism({ id: org, name: 'Reef', description: '', type: 'project', interests: [], memoryNamespace: `organism.${org}`, boardId: 'b', maxMembers: 10, moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, agentAccess: 'all', createdBy: 'alice', owners: ['alice'], creatorGhii: 'alice', members: ['alice', 'bob'], admins: ['alice'], agentGaiis: [], joinPolicy: 'invite_only', visibility: 'private', createdAt: now, updatedAt: now } as never);
    await storage.createMembership({ id: randomUUID(), organismId: org, ghii: 'bob', role: 'member', joinedAt: now, status: 'active' } as never);
    expect(await reads('owner', bob, `organism:${org}`)).toBe(true);
    setWithheldState(['alice'], []);
    expect(await reads('owner', bob, `organism:${org}`)).toBe(true);
    decided('skill', `${alice}::tide`);
    expect(await reads('owner', bob, `organism:${org}`)).toBe(false);
    expect(await reads('owner', { ownerName: 'alice' }, `organism:${org}`)).toBe(true);
  });
});
