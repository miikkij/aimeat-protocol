/**
 * @file test/unit/linked-skill-load-usage.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two REST reads that answer SKILL.md to an agent record a load: one skill
 *   (GET /v1/skills/:name) and the agent's linked skills in one call (GET /v1/agents/:name/skills, the
 *   read a connector uses). The same call with manifest_only answers no SKILL.md and records none.
 * @usage cd aimeat && pnpm exec vitest run test/unit/linked-skill-load-usage.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial: the linked read recorded nothing.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { skillsRouter } from '../../src/routes/skills.js';
import { publishSkill } from '../../src/services/skills.js';
import { linkSkillToAgent } from '../../src/services/skill/agent-links.js';
import { flushUsageBuffer, initUsageBuffer, resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';

const now = () => new Date().toISOString();
const config = loadConfig().config;
const alice = `alice@${config.nodeId}`;
const agent = `claude#${alice}`;
let storage: Storage;
let server: http.Server;
let base: string;

beforeEach(async () => {
  setThisNodeId(config.nodeId);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  resetUsageBuffer();
  initUsageBuffer(storage, 3_600_000);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now() });
  await storage.createGHII({ username: 'alice', nodeId: config.nodeId, ghii: alice, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
  await storage.createAgent({ name: 'claude', owner: 'alice', gaii: agent, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: now(), lastSeen: now() } as never);
  await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: alice, files: new Map([['SKILL.md', '---\nname: notes\ndescription: Use when taking notes.\n---\n\n# notes\n\nSteps.\n']]) });
  await linkSkillToAgent(storage, config, 'alice', 'claude', 'user:alice/notes', alice);
  const web = express();
  web.use((req, _res, next) => { req.auth = { sub: agent, owner: 'alice', roles: ['agent'], scopes: ['memory:read'] } as never; next(); });
  web.use(skillsRouter(config, storage));
  server = http.createServer(web);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { resetUsageBuffer(); await new Promise<void>(r => server.close(() => r())); });

const loads = async (path: string, holds = true): Promise<string[]> => {
  const res = await fetch(`${base}${path}`);
  expect(res.status).toBe(200);
  const text = JSON.stringify(await res.json());
  expect(text).toContain('Use when taking notes.');
  expect(text.includes('# notes')).toBe(holds);
  await flushUsageBuffer();
  return (await storage.listUsageCalls({ ownerGhii: alice, limit: 10 })).map(r => r.coordinate);
};

it('the read of one skill is a load', async () => {
  expect(await loads('/v1/skills/notes?scope=user&owner=alice')).toEqual(['skill:alice/notes']);
});

it('the read of the agent\'s linked skills is a load of each', async () => {
  expect(await loads('/v1/agents/claude/skills')).toEqual(['skill:alice/notes']);
});

it('the linked skills without their text are no load', async () => {
  expect(await loads('/v1/agents/claude/skills?manifest_only=true', false)).toEqual([]);
});
