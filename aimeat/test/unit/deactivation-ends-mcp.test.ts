/**
 * @file test/unit/deactivation-ends-mcp.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a deactivation and a home move end of the account's MCP reach
 *   (services/owner/lifecycle.ts), on each provider:
 *   - an MCP OAuth access token minted before the deactivation stays refused after the reactivation,
 *     and one minted before a home move is refused after it (F-8570b01269); a token the agent gets
 *     after the reactivation is accepted, so the person's agent connects again;
 *   - the open MCP sessions of the account and its agents close at the deactivation and at the move,
 *     as at an erasure, and another account's stay open (F-bca2930d95).
 * @usage cd aimeat && pnpm exec vitest run test/unit/deactivation-ends-mcp.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-8570b01269, F-bca2930d95).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, verifyJWT } from '../../src/auth/jwt.js';
import { agentGone } from '../../src/auth/agent-alive.js';
import { deactivateOwner, reactivateOwner, revokeOwnerCredentials } from '../../src/services/owner/lifecycle.js';
import { noteMcpSession, forgetMcpSession } from '../../src/mcp/session-registry.js';

requirePostgresWhenAsked('deactivation-ends-mcp');

const SQLITE_PATH = `./test/.deactivation-ends-mcp-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'deact-mcp-node';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } }
  }
});

const closed: string[] = [];
const ids: string[] = [];
function openSession(id: string, principal: string): void {
  ids.push(id);
  noteMcpSession(id, principal, () => { closed.push(id); });
}
afterEach(() => { for (const id of ids.splice(0)) forgetMcpSession(id); closed.length = 0; });

/** An account with its GHII and one agent; answers the name and the agent's GAII. */
async function account(s: Storage): Promise<{ name: string; ghii: string; agent: string }> {
  const name = `alice${randomUUID().slice(0, 8)}`;
  const ghii = `${name}@${NODE}`;
  const past = new Date(Date.now() - 60_000).toISOString();
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
  await s.createGHII({
    username: name, nodeId: NODE, ghii, displayName: name, verificationLevel: 0, ownerName: name, createdAt: past, updatedAt: past,
  } as never);
  const agent = `helper#${ghii}`;
  await s.createAgent({
    name: 'helper', owner: name, gaii: agent, displayName: 'helper', capabilities: [], defaultScopes: ['memory:read'],
    publicKey: 'agent-key', trustScore: 50, morselBalance: 0, createdAt: past, lastSeen: past, mode: 'interactive',
  } as never);
  return { name, ghii, agent };
}

/** An MCP OAuth access token as mcp/oauth.ts mints one: agent role, no session row. */
async function mcpToken(owner: string, agent: string) {
  const token = await issueJWT({ sub: agent, owner, node: NODE, roles: ['agent'], scopes: ['memory:read'], mcp_client: 'Probe' }, 3600);
  const verified = await verifyJWT(token);
  expect(verified).not.toBeNull();
  return verified!;
}

const tick = () => new Promise(r => setTimeout(r, 5));

describe.each(['sqlite', 'postgres-kysely'])('%s', (backend) => {
  it('an MCP OAuth access token from before a deactivation stays refused after the reactivation; a new one works', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const a = await account(s);
    const before = await mcpToken(a.name, a.agent);
    expect(await agentGone(s, before)).toBe(false);
    await tick();

    await deactivateOwner(s, a.name, 'operator-bob');
    await reactivateOwner(s, a.name);
    await tick();

    expect(await agentGone(s, before)).toBe(true);
    // The person's agent connects again: a token minted after the reactivation counts, and the
    // agent's key is the one it had.
    const after = await mcpToken(a.name, a.agent);
    expect(await agentGone(s, after)).toBe(false);
    expect((await s.getAgent(a.agent))?.publicKey).toBe('agent-key');
  });

  it('an MCP OAuth access token from before a home move is refused after it', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const a = await account(s);
    const before = await mcpToken(a.name, a.agent);
    await tick();
    await revokeOwnerCredentials(s, a.name);
    expect(await agentGone(s, before)).toBe(true);
    // Another account's agent keeps its token.
    const b = await account(s);
    const other = await mcpToken(b.name, b.agent);
    expect(await agentGone(s, other)).toBe(false);
  });

  it('a deactivation closes the open MCP sessions of the account and its agents, and nobody else\'s', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const a = await account(s);
    const b = await account(s);
    openSession('s-agent', a.agent);
    openSession('s-person', a.ghii);
    openSession('s-other', b.agent);
    await deactivateOwner(s, a.name, 'operator-bob');
    expect(closed.sort()).toEqual(['s-agent', 's-person']);
  });

  it('a home move closes the open MCP sessions of the account and its agents', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const a = await account(s);
    const b = await account(s);
    openSession('m-agent', a.agent);
    openSession('m-other', b.agent);
    await revokeOwnerCredentials(s, a.name);
    expect(closed).toEqual(['m-agent']);
  });
});
