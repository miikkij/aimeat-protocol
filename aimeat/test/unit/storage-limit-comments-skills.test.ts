/**
 * @file test/unit/storage-limit-comments-skills.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace comment and a published skill ask the storage limit, as the other writes do
 *   (security review portion 72, item 10), over REST and MCP. A new comment or skill of somebody over the
 *   limit is refused with 413 QUOTA_EXCEEDED and the way forward, and stores nothing, the provenance
 *   record included. What must keep working over the limit: reading every comment and skill, a skill made
 *   smaller, a comment and a skill deleted, and then a new one. The edge cases: a comment another member
 *   writes is asked of that member, and comments written at the same moment do not pass the limit.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-limit-comments-skills.test.ts
 *   PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/storage-limit-comments-skills.test.ts
 * @version-history
 *   v1.0.1 — 2027-01-02 — The response object of the upload has `set`: the answer carries Deprecation headers.
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 10).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import { ZipArchive } from 'archiver';
import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth, optionalAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { skillsRouter } from '../../src/routes/skills.js';
import { handleSkillUpload } from '../../src/routes/upload-skill.js';
import { mcpRouter } from '../../src/mcp/index.js';
import { publishSkill } from '../../src/services/skills.js';
import { addComment } from '../../src/services/organism/operations/comments.js';
import { twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('storage-limit-comments-skills');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const MB = 1024 * 1024;
const now = (): string => new Date().toISOString();
/** An answer of either surface. */
type Json = Record<string, any>;

describe.each(names)('the storage limit on %s', (which) => {
  const NODE = `limit-${randomBytes(4).toString('hex')}`;
  const ORG = randomUUID();
  const WS = 'ws-limit';
  const target = { ws: WS, space: 'notes', instance_id: 'n1' };
  let s: Storage;
  let config: AimeatConfig;
  let server: http.Server;
  let base = '';
  // A person of each test's own, a member of the organism, with an agent that holds the words of the tools.
  let alice = '', ghii = '', agent = '', token = '', agentToken = '';

  async function session(sub: string, owner: string, roles: string[], scopes: string[]): Promise<string> {
    const sessionId = randomUUID();
    await s.createSession({ sessionId, gaii: sub, owner, issuedAt: now(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    return issueJWT({ sub, owner, node: NODE, roles, scopes } as never, 3600, sessionId);
  }
  async function person(name: string): Promise<void> {
    await s.createOwner({ name, displayName: name, publicKey: (await generateKeyPair()).publicKey, roles: ['owner'], createdAt: now() } as never);
    await s.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as never);
    // An admin, so that every workspace of the organism is open to them and the limit alone decides.
    await s.createMembership({ id: randomUUID(), organismId: ORG, ghii: name, role: 'admin', status: 'active', joinedAt: now() } as never);
  }
  const put = (ownerGaii: string, key: string, value: unknown) =>
    s.setMemory({ key, ownerGaii, value: value as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
  /** What the holder keeps beside the item under test, stored as an older version stored it: never asked. */
  const fill = (holder: string, bytes: number) => put(holder, 'filler', 'x'.repeat(bytes));

  async function rest(method: string, path: string, body?: unknown, bearer = token): Promise<{ status: number; body: Json }> {
    const res = await fetch(`${base}${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: JSON.parse(await res.text() || '{}') as Json };
  }
  async function mcp(name: string, args: Json): Promise<{ isError: boolean; text: string }> {
    const post = async (message: Json, id?: string) => {
      const res = await fetch(`${base}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${agentToken}`, ...(id ? { 'mcp-session-id': id } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      });
      const text = await res.text();
      const line = text.split('\n').find(l => l.startsWith('data: '));
      return { id: res.headers.get('mcp-session-id') ?? '', body: text ? JSON.parse(line ? line.slice(6) : text) as Json : {} };
    };
    const { id } = await post({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    await post({ method: 'notifications/initialized' }, id);
    const r = await post({ id: 2, method: 'tools/call', params: { name, arguments: args } }, id);
    return { isError: r.body.result?.isError === true || Boolean(r.body.error), text: JSON.stringify(r.body.result?.content ?? r.body.error) };
  }

  beforeAll(async () => {
    setThisNodeId(null);
    s = storageOf(which);
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', memoryQuotaMb: 1 } as AimeatConfig;
    const keys = await generateKeyPair();
    await initNodeKeys(keys.publicKey, keys.privateKey);
    initSessionAuth(s, config);
    initRevocationStorage(s, NODE);
    await initStats();
    const creator = `founder@${NODE}`;
    await s.createOrganism({
      id: ORG, name: 'Limit', description: 'x', type: 'project', interests: [], creatorGhii: creator, admins: [creator], members: [], agentGaiis: [],
      boardId: 'board-limit', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
    } as never);
    await put(creator, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Limit', createdBy: 'founder' }] });
    await put(creator, `organism.${ORG}.w.${WS}.meta.manifest`, { manifestVersion: '1', id: WS, name: 'Limit', kind: 'workspace', status: 'active', objectTypes: [] });

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use(requestIdMiddleware());
    app.use(optionalAuth());
    app.use(organismsRouter(config, s));
    app.use(skillsRouter(config, s));
    app.use(mcpRouter(config, s, new Map()));
    server = await new Promise<http.Server>(resolve => { const x = app.listen(0, '127.0.0.1', () => resolve(x)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);
  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise(r => { server.close(() => r(null)); });
    setThisNodeId(null);
  });
  beforeEach(async () => {
    alice = `alice${randomBytes(4).toString('hex')}`;
    ghii = `${alice}@${NODE}`;
    agent = `claude#${ghii}`;
    await person(alice);
    const scopes = ['memory:read', 'memory:write', 'memory:delete', 'organism:read', 'organism:write', 'skills:read', 'skills:write'];
    await s.createAgent({ name: 'claude', owner: alice, gaii: agent, publicKey: (await generateKeyPair()).publicKey, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: scopes, createdAt: now(), lastSeen: now() } as never);
    token = await session(alice, alice, ['owner'], []);
    agentToken = await session(agent, alice, ['agent'], scopes);
  });

  const comments = `/v1/organisms/${ORG}/comments`;
  const listed = async () => (await rest('GET', `${comments}?ws=${WS}&space=notes&instance_id=n1`)).body.data.comments as Array<{ id: string; author: string; body: string }>;
  const mine = async () => (await listed()).filter(c => c.author.endsWith(ghii));
  const skill = (name: string, body: string) => `---\nname: ${name}\ndescription: Use when a test needs a skill.\n---\n${body}\n`;

  it('a comment past the limit is refused with the way forward, and what is there stays readable and deletable', async () => {
    const first = await rest('POST', comments, { ...target, body: 'before the limit' });
    expect(first.status, JSON.stringify(first.body.error)).toBe(201);
    await fill(ghii, 1.2 * MB);
    const refused = await rest('POST', comments, { ...target, body: 'one too many', ai_provenance: { level: 'original', method: 'human' } });
    expect(refused.status).toBe(413);
    expect(refused.body.error.code).toBe('QUOTA_EXCEEDED');
    expect(refused.body.error.message).toMatch(/Nothing was stored, and everything that is there already stays\. Remove something/);
    expect((await mine()).map(c => c.body)).toEqual(['before the limit']);
    // Nothing of the refused one is left, its provenance record included.
    expect((await s.listAiProvenance({ ownerGhii: ghii, limit: 10 } as never) as unknown as { total?: number; items?: unknown[] }).items ?? []).toHaveLength(0);

    expect((await rest('DELETE', `${comments}/${(await mine())[0]!.id}?ws=${WS}&space=notes&instance_id=n1`)).status).toBe(200);
    await s.deleteMemory(ghii, 'filler');
    expect((await rest('POST', comments, { ...target, body: 'room again' })).status).toBe(201);
  });

  it('over MCP the agent\'s comment is asked of the agent, whose storage it is, and not of another member', async () => {
    await fill(agent, 1.2 * MB);
    const args = { organism_id: ORG, ...target, body: 'from the agent' };
    const refused = await mcp('aimeat_workspace_comment', args);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('QUOTA_EXCEEDED');
    expect(await mine()).toHaveLength(0);
    // The person themselves has room, as each holder has their own limit.
    expect((await rest('POST', comments, { ...target, body: 'from the person' })).status).toBe(201);
    await s.deleteMemory(agent, 'filler');
    const landed = await mcp('aimeat_workspace_comment', args);
    expect(landed.isError, landed.text).toBe(false);
    expect((await mine()).map(c => c.body).sort()).toEqual(['from the agent', 'from the person']);
  });

  it('comments written at the same moment do not pass the limit together', async () => {
    const body = 'c'.repeat(9_000);
    await fill(ghii, MB - 30_000);
    const all = await Promise.allSettled(Array.from({ length: 10 }, () =>
      addComment(s, ORG, ghii, { ws: WS, space: 'notes', instanceId: 'n1', body }, config)));
    const landed = all.filter(r => r.status === 'fulfilled').length;
    expect(landed).toBeGreaterThan(0);
    expect(landed).toBeLessThan(4);
    expect((await s.getMemoryTotals(ghii)).bytes).toBeLessThanOrEqual(MB);
  });

  it('a new skill past the limit is refused, and the skills that are there are read, made smaller and deleted', async () => {
    const big = skill('big-skill', 'b'.repeat(60_000));
    expect((await rest('POST', '/v1/skills', { skill_md: big })).status).toBe(201);
    await fill(ghii, 1.2 * MB);

    const refused = await rest('POST', '/v1/skills', { skill_md: skill('new-skill', 'n'.repeat(1_000)) });
    expect(refused.status).toBe(413);
    expect(refused.body.error.code).toBe('QUOTA_EXCEEDED');
    expect(refused.body.error.message).toMatch(/Nothing was stored/);
    const overMcp = await mcp('aimeat_skill_publish', { skill_md: skill('new-skill', 'n'.repeat(1_000)) });
    expect(overMcp.isError).toBe(true);
    expect(overMcp.text).toContain('QUOTA_EXCEEDED');
    expect(await s.getMemory(ghii, 'skills.new-skill.manifest')).toBeNull();
    // The same skill as a ZIP to an upload address: the same answer.
    const zip = new ZipArchive();
    zip.append(skill('new-skill', 'n'.repeat(1_000)), { name: 'SKILL.md' });
    void zip.finalize();
    const sent = { status: 200, body: {} as Json };
    const res = { status(code: number) { sent.status = code; return this; }, json(body: Json) { sent.body = body; return this; }, set() { return this; } };
    await handleSkillUpload(res as never, config, s, ghii, { scope: 'user' }, Buffer.concat(await zip.toArray() as Buffer[]));
    expect(sent).toMatchObject({ status: 413, body: { success: false, error: { code: 'QUOTA_EXCEEDED' } } });
    expect(await s.getMemory(ghii, 'skills.new-skill.manifest')).toBeNull();
    // A larger version of a skill that is there adds to what is stored, so it is refused too.
    expect((await rest('POST', '/v1/skills', { skill_md: skill('big-skill', 'b'.repeat(70_000)) })).status).toBe(413);

    // Over the limit: every skill is read, and a smaller version of one is published.
    const read = await rest('GET', '/v1/skills/big-skill?scope=user');
    expect(read.body.data?.skill?.manifest?.version ?? read.body.data?.skill?.version, JSON.stringify(read.body).slice(0, 300)).toBe('1.0.0');
    const smaller = await rest('POST', '/v1/skills', { skill_md: skill('big-skill', 'b'.repeat(50_000)) });
    expect(smaller.status, JSON.stringify(smaller.body.error)).toBe(201);
    expect((await rest('DELETE', '/v1/skills/big-skill?scope=user')).status).toBe(200);
    await s.deleteMemory(ghii, 'filler');
    expect((await rest('POST', '/v1/skills', { skill_md: skill('new-skill', 'n'.repeat(1_000)) })).status).toBe(201);
  });

  it('usage: the node\'s own skills have no limit, and a file a publish leaves out gives its room back', async () => {
    const md = (n: number) => skill('two-files', 'm'.repeat(n));
    const publish = (files: Array<[string, string]>, keepFiles = false) => publishSkill(s, config, { scope: 'user', owner: alice, publisher: ghii, files: new Map(files), keepFiles });
    await publish([['SKILL.md', md(100)], ['references/long.md', 'r'.repeat(80_000)]]);
    await fill(ghii, MB - 85_000);
    // The long file goes with this publish, so the longer SKILL.md fits in its place.
    await publish([['SKILL.md', md(60_000)]]);
    // Kept files are already stored and are not counted again.
    await publish([['SKILL.md', md(60_500)]], true);
    await expect(publish([['SKILL.md', md(60_500)], ['references/long.md', 'r'.repeat(80_000)]])).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    await fill(`system@${NODE}`, 1.2 * MB);
    await expect(publishSkill(s, config, { scope: 'node', publisher: 'node', files: new Map([['SKILL.md', skill('node-skill', 'x')]]) })).resolves.toMatchObject({ name: 'node-skill' });
  });
});
