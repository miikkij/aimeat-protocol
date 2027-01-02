/**
 * @file test/unit/admin-node-harness.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A small node for the tests of the admin routes and their MCP tools: a SQLite file, the
 *   real session checks, the operator opal with the agent keeper (operator:admin), and the persons
 *   alice and bob. A test calls a route over HTTP, or a tool's handler, and reads the operator trail.
 * @structure AdminNode · startAdminNode(name, routers, tools?, moreScopes?)
 * @usage const node = await startAdminNode('trail', (config, storage) => [adminSeo(config, storage)]);
 * @version-history
 *   v1.1.0 — 2027-01-02 — call() takes a content type, for a request without a parsed body.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Router } from 'express';
import type { McpServer } from '@modelcontextprotocol/server';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, Storage, UsageCallRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { pendingUsageCalls, resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';

export interface Answer { status: number; text: string; body: { data: Record<string, any>; error?: { code: string; message: string } } }

export interface AdminNode {
  nodeId: string;
  config: AimeatConfig;
  storage: Storage;
  opGhii: string;
  /** The operator's agent holding operator:admin. */
  agentGaii: string;
  opToken: string;
  agentToken: string;
  /** A session of alice, who is no operator. */
  aliceToken: string;
  addAgent(name: string, owner: string, over?: Partial<AgentRecord>): Promise<string>;
  /** `contentType` other than JSON reaches the handler with no parsed body at all. */
  call(method: string, path: string, token: string, body?: unknown, contentType?: string): Promise<Answer>;
  /** Runs a registered MCP tool as the operator's agent; `text` is the answer the tool gave. */
  tool(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }>;
  /** The operator's usage rows of one coordinate, oldest first. */
  nodeActs(coordinate: string): Promise<UsageCallRecord[]>;
  /** The operator_acted lines on one person's account feed, oldest first. */
  actedOn(person: string, area: string): Promise<Array<{ actorGaii?: string; subject?: string; data: Record<string, string> }>>;
  stop(): Promise<void>;
}

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

export async function startAdminNode(
  name: string,
  routers: (config: AimeatConfig, storage: Storage) => Router[],
  tools?: (mcp: McpServer, config: AimeatConfig, storage: Storage, agentGaii: string) => void,
  /** Words the operator's agent holds beside operator:admin. */
  moreScopes: readonly string[] = [],
): Promise<AdminNode> {
  setThisNodeId(null);
  resetUsageBuffer();
  const nodeId = `aimeat-${name}-test`;
  const dir = mkdtempSync(join(tmpdir(), `aimeat-${name}-`));
  const storage = new SqliteStorage(join(dir, 'node.db')) as unknown as Storage;
  const config: AimeatConfig = { ...loadConfig().config, nodeId, baseUrl: 'https://node.test' };
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, nodeId);
  await initStats();

  const now = new Date().toISOString();
  const keys = await generateKeyPair();
  for (const person of ['opal', 'alice', 'bob']) {
    await storage.createOwner({
      name: person, displayName: person, publicKey: keys.publicKey, createdAt: now,
      roles: person === 'opal' ? ['owner', 'operator'] : ['owner'],
    } as never);
    await storage.createGHII({
      ghii: `${person}@${nodeId}`, username: person, nodeId, ownerName: person, displayName: person,
      verificationLevel: 0, morselBalance: 0, createdAt: now, updatedAt: now,
    } as never);
  }
  const addAgent: AdminNode['addAgent'] = async (agent, owner, over = {}) => {
    const gaii = `${agent}#${owner}@${nodeId}`;
    await storage.createAgent({
      name: agent, owner, gaii, publicKey: keys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [],
      createdAt: now, lastSeen: now, ...over,
    } as never);
    // A field the backend's INSERT leaves out is written by the update.
    if (Object.keys(over).length) await storage.updateAgent(gaii, over);
    return gaii;
  };
  const agentGaii = await addAgent('keeper', 'opal', { defaultScopes: ['operator:admin', ...moreScopes] });

  const session = async (sub: string, owner: string, roles: string[], scopes?: string[]): Promise<string> => {
    const id = `s-${sub}`;
    await storage.createSession({ sessionId: id, gaii: sub, owner, issuedAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    return issueJWT({ sub, owner, node: nodeId, roles, ...(scopes ? { scopes } : {}) } as never, 3600, id);
  };
  const opToken = await session('opal', 'opal', ['owner', 'operator']);
  const aliceToken = await session('alice', 'alice', ['owner']);
  const agentToken = await session(agentGaii, 'opal', ['agent'], ['operator:admin', ...moreScopes]);

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  for (const router of routers(config, storage)) app.use(router);
  const server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const handlers = new Map<string, Handler>();
  tools?.({ registerTool: (tool: string, _def: unknown, handler: Handler) => { handlers.set(tool, handler); } } as unknown as McpServer, config, storage, agentGaii);

  const opGhii = `opal@${nodeId}`;
  return {
    nodeId, config, storage, opGhii, agentGaii, opToken, agentToken, aliceToken, addAgent,
    async call(method, path, token, body, contentType = 'application/json') {
      const res = await fetch(`${base}${path}`, {
        method, headers: { 'Content-Type': contentType, Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      let parsed: Answer['body'];
      try { parsed = JSON.parse(text) as Answer['body']; } catch { parsed = { data: {} }; }
      return { status: res.status, text, body: parsed };
    },
    async tool(tool, args) {
      const out = await handlers.get(tool)!(args);
      return { isError: out.isError === true, text: out.content[0].text };
    },
    async nodeActs(coordinate) {
      return pendingUsageCalls({ ownerGhii: opGhii, surface: 'operator' }).filter(r => r.coordinate === coordinate);
    },
    async actedOn(person, area) {
      const events = await storage.listAccountEvents({ ownerGhii: `${person}@${nodeId}`, limit: 200 });
      return events.filter(e => e.kind === 'operator_acted' && e.data?.area === area).reverse() as never;
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((r) => server.close(() => r(null)));
      setThisNodeId(null);
      resetUsageBuffer();
      try { (storage as unknown as { close?: () => void }).close?.(); rmSync(dir, { recursive: true, force: true }); } catch { /* the temp folder goes with the OS's cleanup */ }
    },
  };
}
