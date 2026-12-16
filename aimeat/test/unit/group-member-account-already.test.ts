/**
 * @file group-member-account-already.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A group's manager adds a person of another server by their home GHII while that
 *   person's member account is already in the group (federation phase B.3, FED-54). classifyAll
 *   answers 'already' for an identity already listed; the home GHII is compared before it is mapped
 *   to the member account, so the member account is added a second time.
 * @usage cd aimeat && pnpm exec vitest run test/unit/group-member-account-already.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run, federation phase B.3).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { createGroupConversation } from '../../src/services/conversation/group.js';
import { changeGroupMembers } from '../../src/services/conversation/group-manage.js';
import { memberAccountName, FEDERATION_PROVIDER } from '../../src/services/federation/member-account/lookup.js';
import type { DeliveryCtx } from '../../src/services/message/delivery.js';

const NODE_ID = 'aimeat-local-001-dev';
const HOME_NODE = 'home-node-x';
const HOME_GHII = `bob@${HOME_NODE}`;

describe('a group already holding a member account, added again by the home GHII', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let ctx: DeliveryCtx;
  const fx = memberAccountName(HOME_GHII);
  const fxGhii = `${fx}@${NODE_ID}`;
  const alice = `alice@${NODE_ID}`;

  async function account(name: string, opts: { links?: Record<string, string>; managedBy?: string } = {}): Promise<void> {
    const now = new Date().toISOString();
    const kp = await generateKeyPair();
    await storage.createOwner({ name, displayName: name, publicKey: kp.publicKey, roles: ['owner'], createdAt: now });
    await storage.createGHII({
      username: name, nodeId: NODE_ID, ghii: `${name}@${NODE_ID}`, displayName: name,
      ...(opts.links ? { externalIdentities: opts.links } : {}),
      verificationLevel: 1, verificationMethod: 'email', ownerName: name, totpEnabled: false, loginCount: 0,
      createdAt: now, updatedAt: now,
    });
    if (opts.managedBy) await storage.updateOwner(name, { managedBy: opts.managedBy });
  }

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: NODE_ID };
    ctx = { config, storage, peers: new Map() } as unknown as DeliveryCtx;
    await account('alice');
    await account(fx, { links: { [FEDERATION_PROVIDER]: HOME_GHII }, managedBy: `federation:${HOME_NODE}` });
  });

  afterAll(async () => {
    await new Promise(r => setTimeout(r, 300));
    storage.close();
  });

  it('answers already and leaves the member list as it was', async () => {
    const made = await createGroupConversation(ctx, { createdBy: alice, participants: [fxGhii], subject: 'Harvest team' });
    expect(made.ok).toBe(true);
    if (!made.ok) return;

    const changed = await changeGroupMembers(ctx, { actor: alice, conversationId: made.conversation.id, add: [HOME_GHII] });
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;

    const stored = await storage.getConversation(made.conversation.id);
    const listed = [...(stored?.participants ?? []), ...(stored?.invited ?? [])].filter(p => p === fxGhii);
    expect({ outcome: changed.members.map(m => m.result), timesListed: listed.length })
      .toEqual({ outcome: ['already'], timesListed: 1 });
  });
});
