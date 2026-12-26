/**
 * @file test/unit/federation-role-calls-expiry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls a node's role lets its people make here (services/federation/network/role-calls.ts)
 *   once a membership ran out: the list holds, because the peer link stands and the restricted node decides
 *   whether it renews. A withdrawal, a dropped link and a role with no list answer as they always did.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-role-calls-expiry.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import {
  createNetwork, issueCredential, markConnectionsDropped, publishRoles, recordConnection, revokeMember, saveMembership,
  type HubNetwork, type MemberConnection,
} from '../../src/services/federation/network/store.js';
import { defaultRoles, type NetworkRole } from '../../src/services/federation/network/documents.js';
import { roleCallsFor } from '../../src/services/federation/network/role-calls.js';

const DAY = 86_400_000;
const CALLS = ['aimeat_workspace_list'];
const HERE = { nodeId: 'node-here', baseUrl: 'https://here.example' };
const PROJECT = 'node-project';
const base = defaultRoles()[0]!;
const project: NetworkRole = { ...base, id: 'project', ttl_days: 30, calls: CALLS };
const open: NetworkRole = { ...base, id: 'open', ttl_days: 30 };

let storage: Storage;
beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
});
afterEach(() => { vi.useRealTimers(); });

/** Move the clock of this process, and nothing else, `days` on. */
const later = (days: number): void => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + days * DAY }); };
const allowed = (home = PROJECT) => roleCallsFor(storage, HERE.nodeId, home);

describe('on the hub', () => {
  const admit = async (role: string, opts: { renewal?: boolean } = {}) =>
    issueCredential(storage, HERE, 'acme', { nodeId: PROJECT, nodeUrl: 'https://project.example', publicKey: 'pk-project', role }, opts);
  beforeEach(async () => { await createNetwork(storage, HERE, { id: 'acme', name: 'Acme', createdBy: 'alice', roles: [project, open] }); });

  it('a membership that ran out keeps the list of its role', async () => {
    await admit('project');
    expect(await allowed()).toEqual(CALLS);
    later(31);
    expect(await allowed()).toEqual(CALLS);
    later(400);
    expect(await allowed()).toEqual(CALLS);
  });

  it('the newest membership decides: renewed, run out, and admitted again in another role', async () => {
    await admit('project');
    later(20);
    await admit('project', { renewal: true });
    later(40);
    expect(await allowed()).toEqual(CALLS);
    await admit('open');
    expect(await allowed()).toBeNull();
  });

  it('a list the operator changes afterwards reaches a membership that ran out', async () => {
    await admit('project');
    later(31);
    await publishRoles(storage, HERE, 'acme', [{ ...project, calls: ['aimeat_workspace_read'] }, open]);
    expect(await allowed()).toEqual(['aimeat_workspace_read']);
  });

  it('a withdrawn membership, a role with no list and a node with no membership restrict nothing', async () => {
    await admit('open');
    expect(await allowed()).toBeNull();
    later(31);
    expect(await allowed()).toBeNull();
    await admit('project');
    await revokeMember(storage, HERE, 'acme', PROJECT);
    expect(await allowed()).toBeNull();
    expect(await allowed('node-other')).toBeNull();
  });
});

describe('on a member', () => {
  const REF = { network: 'acme', hub: 'node-hub' };
  let hub: Storage;
  let network: HubNetwork;
  beforeEach(async () => {
    hub = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    const key = await generateKeyPair();
    await hub.setNodeKey(key.publicKey, key.privateKey);
    const config = { nodeId: REF.hub, baseUrl: 'https://hub.example' };
    await createNetwork(hub, config, { id: REF.network, name: 'Acme', createdBy: 'alice', roles: [project, open] });
    const own = await issueCredential(hub, config, REF.network, { nodeId: HERE.nodeId, nodeUrl: HERE.baseUrl, publicKey: 'pk-here', role: 'open' });
    network = own.network;
    await saveMembership(storage, {
      ...REF, hubUrl: config.baseUrl, hubPublicKey: key.publicKey, role: 'open', serial: own.member.serial, expiresAt: own.member.expiresAt,
      credential: own.credential, rulesVersion: 1, rules: network.rules, revocationsVersion: 1, revocations: network.revocations, joinedAt: new Date().toISOString(),
    });
  });
  const linked = async (role: string, days: number, extra: Partial<MemberConnection> = {}) => recordConnection(storage, REF, {
    nodeId: PROJECT, role, serial: 's-project', expiresAt: new Date(Date.now() + days * DAY).toISOString(), at: new Date().toISOString(), madeByNetwork: true, ...extra,
  });

  it('a link whose membership ran out, and that nobody dropped, keeps the list of its role', async () => {
    await linked('project', 5);
    expect(await allowed()).toEqual(CALLS);
    later(6);
    expect(await allowed()).toEqual(CALLS);
  });

  it('this node\'s own membership that ran out opens nothing either', async () => {
    await linked('project', 60);
    later(31);
    expect(await allowed()).toEqual(CALLS);
  });

  it('a dropped link and a role with no list restrict nothing', async () => {
    await linked('project', 5);
    await markConnectionsDropped(storage, REF, [PROJECT], 'left');
    expect(await allowed()).toBeNull();
    await linked('open', 5);
    expect(await allowed()).toBeNull();
  });
});
