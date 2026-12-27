/**
 * @file test/unit/pat-approval-chain.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Revoking an access token ends the whole chain of approvals that came from it
 *   (services/owner/pat-approvals.ts approvingPat; F-376f2cf883). On each provider: an agent approved
 *   under a token approves a second agent, and that one a third; each records the token, and revoking
 *   it ends all three. An MCP OAuth session a token's session consented to (its `pat` claim, no `via`)
 *   records the token too. The designed use stays: an agent the person approved in another way
 *   approves agents that stand on no token, and revoking an unrelated token leaves them working.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pat-approval-chain.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-376f2cf883).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { revokePatAndChildren } from '../../src/services/owner/access-token.js';
import { approvingPat } from '../../src/services/owner/pat-approvals.js';
import { hashToken } from '../../src/services/owner/session.js';

requirePostgresWhenAsked('pat-approval-chain');

const SQLITE_PATH = `./test/.pat-approval-chain-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'pat-chain-node';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } }
  }
});

async function owner(s: Storage): Promise<string> {
  const name = `alice${randomUUID().slice(0, 8)}`;
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 60_000).toISOString() } as never);
  return name;
}

async function pat(s: Storage, o: string): Promise<string> {
  const id = randomUUID();
  await s.createPat({
    id, tokenHash: hashToken('aimeat_pat_' + randomUUID()), label: 'probe', owner: o, scopes: [], grantOwner: true,
    grantOperator: false, readOwnerData: false, gaii: `${o}@${NODE}`, createdAt: new Date().toISOString(),
    expiresAt: null, lastUsedAt: null, revoked: false, parentId: null,
  });
  return id;
}

async function agent(s: Storage, o: string, name: string, approvedByPat: string | null): Promise<string> {
  const gaii = `${name}#${o}@${NODE}`;
  const now = new Date().toISOString();
  await s.createAgent({
    name, owner: o, gaii, displayName: name, capabilities: [], defaultScopes: ['*'], publicKey: 'agent-key',
    trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now, mode: 'interactive', approvedByPat,
  } as never);
  return gaii;
}

/** The session of agent `gaii` as requireAuth reads it: its own device-authorization JWT. */
const agentSession = (o: string, gaii: string) => ({ sub: gaii, owner: o, roles: ['agent'], scopes: ['*'] });

/** Ended as endAgentApproval ends an agent: its key replaced and credentialsValidAfter set. */
async function ended(s: Storage, gaii: string): Promise<boolean> {
  const rec = await s.getAgent(gaii);
  return rec?.publicKey !== 'agent-key' && !!rec?.credentialsValidAfter;
}

describe.each(['sqlite', 'postgres-kysely'])('%s', (backend) => {
  it('an agent approved under a token approves an agent, that one a third, and revoking the token ends all three', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const o = await owner(s);
    const p = await pat(s, o);
    const first = await agent(s, o, 'first', p);
    // The approving agent's own session stands on the token it was approved under.
    const secondMark = await approvingPat(s, agentSession(o, first));
    expect(secondMark).toBe(p);
    const second = await agent(s, o, 'second', secondMark as string | null);
    const thirdMark = await approvingPat(s, agentSession(o, second));
    expect(thirdMark).toBe(p);
    const third = await agent(s, o, 'third', thirdMark as string | null);

    expect(await revokePatAndChildren(s, p, o)).toBe(true);
    for (const g of [first, second, third]) expect(await ended(s, g), g).toBe(true);
  });

  it('an MCP OAuth session a token consented to stands on that token', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const o = await owner(s);
    const p = await pat(s, o);
    const client = await agent(s, o, 'client', null);
    expect(await approvingPat(s, { ...agentSession(o, client), pat: p })).toBe(p);
    await s.revokePat(p, o);
    expect(await approvingPat(s, { ...agentSession(o, client), pat: p })).toBe(false);
  });

  it('an agent the person approved in another way approves on no token, and an unrelated revoke leaves the chain working', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const o = await owner(s);
    const kept = await pat(s, o);
    const other = await pat(s, o);
    const own = await agent(s, o, 'own', null);
    expect(await approvingPat(s, agentSession(o, own))).toBeNull();
    const byOwn = await agent(s, o, 'byown', null);
    const byKept = await agent(s, o, 'bykept', kept);
    const childOfKept = await agent(s, o, 'childofkept', (await approvingPat(s, agentSession(o, byKept))) as string | null);

    expect(await revokePatAndChildren(s, other, o)).toBe(true);
    for (const g of [own, byOwn, byKept, childOfKept]) expect(await ended(s, g), g).toBe(false);
    // An agent of the token whose approval is still standing keeps approving on it.
    expect(await approvingPat(s, agentSession(o, childOfKept))).toBe(kept);
  });

  it('an agent whose approving token is gone does not approve on it', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const o = await owner(s);
    const p = await pat(s, o);
    const first = await agent(s, o, 'first', p);
    await s.revokePat(p, o);
    expect(await approvingPat(s, agentSession(o, first))).toBe(false);
  });
});
