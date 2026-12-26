/**
 * @file test/unit/agent-skill-links-caller.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET and POST /v1/agents/:name/skills decide on the caller, as GET /v1/skills and the MCP
 *   skill tools do (security review portion 62, CA1). An organism that admits only listed agents gives a
 *   linked skill to a listed agent and to the owner in person; another agent of the same owner gets the ref
 *   under `unresolved` and may not link the skill, and an ecosystem app needs the data area. A link to an
 *   agent that does not exist answers 404, and an old link to one can still be taken off.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-skill-links-caller.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { skillsRouter } from '../../src/routes/skills.js';
import { publishSkill } from '../../src/services/skills.js';
import { linkSkillToAgent } from '../../src/services/skill/agent-links.js';

const WS = 'ws-team';
const now = () => new Date().toISOString();
const md = (name: string) => `---\nname: ${name}\ndescription: How the team writes. Use when writing for the team.\nlicense: MIT\n---\n\n# ${name}\n\nThe words of ${name}.\n`;

let storage: Storage;
let config: AimeatConfig;
let org: string;
let server: http.Server;
let base: string;
const ghii = (name: string) => `${name}@${config.nodeId}`;
const agentOf = (agent: string) => `${agent}#${ghii('alice')}`;
const app = () => `eco:drum#${ghii('alice')}`;
const refs = () => ({ ws: `ws:${org}/${WS}/team-style`, user: 'user:bob/bob-style' });

type Answer = { status: number; body: { data?: { skills?: Array<{ ref: string; fileContents?: Record<string, string> }>; unresolved?: Array<{ ref: string }>; links?: unknown[] }; error?: { code: string } } };
async function call(as: string, path: string, method = 'GET', body?: unknown): Promise<Answer> {
  const res = await fetch(`${base}${path}`, { method, headers: { 'x-as': as, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() as Answer['body'] };
}
/** The refs whose files came, and the refs that did not open. */
async function linked(as: string, agent: string): Promise<{ opened: string[]; closed: string[] }> {
  const r = await call(as, `/v1/agents/${agent}/skills`);
  expect(r.status).toBe(200);
  expect(r.body.data!.skills!.every(s => s.fileContents!['SKILL.md'].includes('The words of'))).toBe(true);
  return { opened: r.body.data!.skills!.map(s => s.ref).sort(), closed: r.body.data!.unresolved!.map(u => u.ref).sort() };
}
const both = () => [refs().user, refs().ws].sort();

beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  org = randomUUID();
  for (const n of ['alice', 'bob']) {
    await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: now() });
    await storage.createGHII({ username: n, nodeId: config.nodeId, ghii: ghii(n), displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
  }
  for (const a of ['listed', 'other']) {
    await storage.createAgent({ name: a, owner: 'alice', gaii: agentOf(a), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: now(), lastSeen: now() } as never);
  }
  await storage.createOrganism({
    id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: 'bob', createdBy: 'bob', owners: ['bob'], admins: ['alice'],
    members: ['bob', 'alice'], agentGaiis: [agentOf('listed')], agentAccess: 'listed', boardId: `b-${org}`, joinPolicy: 'invite', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
  } as unknown as OrganismRecord);
  for (const [name, role] of [['bob', 'creator'], ['alice', 'admin']] as const) {
    await storage.createMembership({ id: `m-${randomUUID()}`, organismId: org, ghii: name, role, status: 'active', joinedAt: now() });
  }
  const put = (key: string, value: unknown) => storage.setMemory({
    key, ownerGaii: ghii('bob'), value, visibility: 'private' as MemoryRecord['visibility'], tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
  });
  await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Team', createdAt: now(), createdBy: 'bob' }] });
  await put(`organism.${org}.w.${WS}.meta.manifest`, { manifestVersion: '1', id: WS, name: 'Team', kind: 'workspace', objectTypes: [] });
  await publishSkill(storage, config, { scope: 'workspace', owner: 'bob', publisher: ghii('bob'), organismId: org, workspaceId: WS, files: new Map([['SKILL.md', md('team-style')]]) });
  await publishSkill(storage, config, { scope: 'user', owner: 'bob', publisher: ghii('bob'), visibility: `organism:${org}`, files: new Map([['SKILL.md', md('bob-style')]]) });

  const web = express();
  web.use(express.json());
  web.use((req, _res, next) => {
    const as = String(req.headers['x-as']);
    const roles = as === 'alice' ? ['owner'] : as.startsWith('eco:') ? ['ecosystem'] : ['agent'];
    req.auth = { sub: as, owner: 'alice', roles, scopes: as === 'alice' ? [] : ['memory:read', 'memory:write'] } as never;
    next();
  });
  web.use(skillsRouter(config, storage));
  server = http.createServer(web);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => { await new Promise<void>(r => server.close(() => r())); });

/** The owner in person links both skills to an agent. */
async function linkBoth(agent: string): Promise<void> {
  for (const ref of Object.values(refs())) expect((await call('alice', `/v1/agents/${agent}/skills`, 'POST', { ref })).status).toBe(200);
}

describe('the skills linked to an agent, read and linked by the caller\'s own rights', () => {
  it('an agent the organism does not admit gets no file of a linked skill', async () => {
    await linkBoth('other');
    expect(await linked(agentOf('other'), 'other')).toEqual({ opened: [], closed: both() });
    // The answer GET /v1/skills/:name gives the same agent.
    expect((await call(agentOf('other'), `/v1/skills/team-style?scope=workspace&organism=${org}&ws=${WS}`)).status).not.toBe(200);
  });

  it('an agent the organism does not admit links neither skill', async () => {
    // A person's skill that is not shared with the reader answers as one that does not exist.
    for (const [ref, refusal] of [[refs().ws, [403, 'FORBIDDEN']], [refs().user, [404, 'NOT_FOUND']]] as const) {
      const r = await call(agentOf('other'), '/v1/agents/other/skills', 'POST', { ref });
      expect([r.status, r.body.error?.code]).toEqual(refusal);
    }
    expect((await call('alice', '/v1/agents/other/skills/links')).body.data!.links).toEqual([]);
  });

  it('usage: the owner in person and a listed agent read and link as before', async () => {
    await linkBoth('other');
    expect(await linked('alice', 'other')).toEqual({ opened: both(), closed: [] });
    for (const ref of Object.values(refs())) expect((await call(agentOf('listed'), '/v1/agents/listed/skills', 'POST', { ref })).status).toBe(200);
    expect(await linked(agentOf('listed'), 'listed')).toEqual({ opened: both(), closed: [] });
  });

  it('usage: in an organism that admits every member\'s agent, each agent reads and links', async () => {
    await storage.updateOrganism(org, { agentAccess: 'all' } as never);
    for (const ref of Object.values(refs())) expect((await call(agentOf('other'), '/v1/agents/other/skills', 'POST', { ref })).status).toBe(200);
    expect(await linked(agentOf('other'), 'other')).toEqual({ opened: both(), closed: [] });
  });

  it('an ecosystem app reads a workspace skill only with the data area its owner granted', async () => {
    const record = { app: 'drum', owner: 'alice', geai: app(), displayName: 'drum', publicKey: 'pk-drum', scopes: ['memory:read'], status: 'active', morselBalance: 0, createdAt: now(), updatedAt: now(), approvedAt: now(), lastSeen: now() };
    await storage.createEcosystemApp(record as never);
    await linkBoth('other');
    expect((await linked(app(), 'other')).closed).toContain(refs().ws);
    await storage.updateEcosystemApp(app(), { dataAreas: [{ area: 'organisms', pattern: org, rights: ['read'] }] } as never);
    expect((await linked(app(), 'other')).opened).toContain(refs().ws);
  });

  it('a link to an agent that does not exist is refused, and an old one can be taken off', async () => {
    const r = await call('alice', '/v1/agents/nobody/skills', 'POST', { ref: refs().user });
    expect([r.status, r.body.error?.code]).toEqual([404, 'AGENT_NOT_FOUND']);
    expect((await call('alice', '/v1/agents/nobody/skills/links')).body.data!.links).toEqual([]);
    await linkSkillToAgent(storage, config, 'alice', 'nobody', refs().ws, 'alice');
    expect((await call('alice', `/v1/agents/nobody/skills?ref=${encodeURIComponent(refs().ws)}`, 'DELETE')).body.data!.links).toEqual([]);
  });
});
