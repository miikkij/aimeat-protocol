/**
 * @file test/unit/unread-delete-notice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner hears when an agent deletes content it may not read
 *   (services/classification/unread-delete.ts), through every route and MCP tool that deletes, with real
 *   tokens on SQLite and a real classification policy:
 *     - a memory record, a batch by keys and by prefix, a calibrator project and batch, a workspace object
 *       (MCP), a batch of workspace records, one row and the rows before a moment, a file and a skill: the
 *       delete succeeds as before, and the owner has one notice per delete that names the agent, the address
 *       and the last day of a restore, or that there is none; the content is in no notice;
 *     - the record comes back from the bin with a restore by the owner;
 *     - a file whose bytes a regulated domain keeps from the agent is told, and what another request removed
 *       between the agent's question and its delete is not;
 *     - the uses that stay: an agent that may read, the owner in person and a node with classification off
 *       delete with no notice, a notice that fails does not fail the delete, and what is asked for the
 *       notice writes no row to the classification log.
 * @usage cd aimeat && pnpm exec vitest run test/unit/unread-delete-notice.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (wish-the-owner-hears-when-an-agent-deletes-content-it-may-not-rea).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ContentLabelTarget, OrganismMembershipRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { calibratorRouter } from '../../src/routes/calibrator.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { skillsRouter } from '../../src/routes/skills.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { mcpRouter } from '../../src/mcp/index.js';
import { fileTarget, memoryTarget, setLabel, type LabelActor } from '../../src/services/classification/labels.js';
import { pendingClassificationAudit, resetClassificationAudit } from '../../src/services/classification/audit.js';
import { setRegulatedSource } from '../../src/services/classification/regulated-gate.js';
import { rowTarget } from '../../src/services/classification/row-address.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const NODE = 'aimeat-unit-unreaddel-001';
const ALICE = `alice@${NODE}`;
const BOT = `bot#${ALICE}`;
const ORG = 'c58d1f3b-2222-4333-8444-a55566667777';
const WS = 'ws-unread';
const ROOT = `organism.${ORG}.w.${WS}`;
const NOTES = 'shared.notes';
const ROWS = 'soc.rows';
const actor: LabelActor = { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human' };
const SCOPES = [
  'memory:read', 'memory:write', 'memory:delete', 'memory:purge', 'memory:read-as-owner', 'memory:write-as-owner',
  'organism:read', 'organism:write', 'storage:read', 'storage:write', 'skills:write',
];

type Body = Record<string, any>;
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let alice = '';
let bot = '';

const now = (): string => new Date().toISOString();

async function put(ownerGaii: string, key: string, value: unknown): Promise<void> {
  await storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
}
const hide = (target: ContentLabelTarget) => setLabel({ storage, config }, actor, target, { label: HIDDEN_LABEL });
/** A record of alice's that no AI may read. */
async function hidden(key: string, ownerGaii = ALICE): Promise<void> {
  await put(ownerGaii, key, { text: `secret of ${key}` });
  await hide(memoryTarget(ownerGaii, key));
}

async function token(sub: string, roles: string[], scopes: string[], sessionId: string): Promise<string> {
  await storage.createSession({ sessionId, gaii: sub, owner: 'alice', issuedAt: now(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  return issueJWT({ sub, owner: 'alice', node: NODE, roles, scopes } as never, 3600, sessionId);
}

async function rest(as: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: Body; text: string }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${as}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, data: (JSON.parse(text) as Body).data as Body, text };
}

/** One tool call in a session of its own. */
async function tool(as: string, name: string, args: Body): Promise<{ isError: boolean; text: string }> {
  const post = async (message: Body, session?: string) => {
    const res = await fetch(`${base}/v1/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${as}`, ...(session ? { 'mcp-session-id': session } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    });
    const text = await res.text();
    const line = text.split('\n').find(l => l.startsWith('data: '));
    const raw = line ? line.slice(6) : text;
    return { session: res.headers.get('mcp-session-id') ?? undefined, body: (raw ? JSON.parse(raw) : {}) as Body };
  };
  const init = await post({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'unread-delete', version: '1.0.0' } } });
  await post({ method: 'notifications/initialized' }, init.session);
  const out = await post({ id: 2, method: 'tools/call', params: { name, arguments: args } }, init.session);
  return { isError: out.body.result?.isError === true || !!out.body.error, text: JSON.stringify(out.body.result ?? out.body.error) };
}

/** The notices of an unread delete in alice's inbox. */
async function notices(): Promise<Body[]> {
  return (await storage.listMemory(ALICE, { prefix: NOTIF_PREFIX })).map(r => r.value as Body).filter(n => n.type === 'unread_delete');
}
const lastDay = () => new Date(Date.now() + config.memoryDeleteGraceDays * 86_400_000).toISOString().slice(0, 10);
/** Exactly one notice, about `what`, of this form, with nothing of the content in it. */
async function toldOnce(what: string, form: 'unread_delete' | 'unread_delete_held' | 'unread_delete_final' = 'unread_delete'): Promise<void> {
  const all = await notices();
  expect(all).toHaveLength(1);
  expect(all[0]!.i18n).toEqual({ key: form, vars: { agent: 'bot', what, ...(form === 'unread_delete_final' ? {} : { until: lastDay() }) } });
  expect(all[0]!.link).toBe('/v1/profile?tab=agents&agent=bot');
  expect(JSON.stringify(all[0])).not.toContain('secret of');
}

async function start(mode: 'all' | 'off'): Promise<void> {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', classificationMode: mode } as AimeatConfig;
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE);
  await initStats();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: now() } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as never);
  await storage.createAgent({ name: 'bot', owner: 'alice', gaii: BOT, publicKey: 'pk-bot', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: SCOPES, createdAt: now(), lastSeen: now() } as never);
  await hideFromAiOnNode(storage, NODE);
  await storage.createOrganism({
    id: ORG, name: 'Unread', description: 'x', type: 'project', interests: [], creatorGhii: ALICE, admins: [ALICE], members: [ALICE], agentGaiis: [],
    boardId: 'board-unread', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
  } as unknown as OrganismRecord);
  await storage.createMembership({ id: 'mem-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  await put(ALICE, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Unread', createdBy: 'alice' }] });
  await put(ALICE, `${ROOT}.meta.manifest`, {
    manifestVersion: '1', id: WS, name: 'Unread', kind: 'workspace', status: 'active',
    objectTypes: [
      { name: 'note', namespace: NOTES, backing: 'memory', mode: 'records' },
      { name: 'alerts', namespace: ROWS, backing: 'rows', writeRole: 'member' },
    ],
  });
  alice = await token('alice', ['owner'], [], 'sess-alice');
  bot = await token(BOT, ['agent'], SCOPES, 'sess-bot');
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(calibratorRouter(config, storage));
  app.use(skillsRouter(config, storage));
  app.use(storageFilesRouter(config, storage));
  app.use(organismsRouter(config, storage));
  app.use(memoryRouter(config, storage));
  app.use(mcpRouter(config, storage, new Map()));
  server = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(() => start('all'), 60_000);
afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  (storage as unknown as SqliteStorage).close();
  setThisNodeId(null);
});

describe('an agent deletes what it may not read, and the owner is told once', () => {
  it('a memory record: deleted, told, and restored by the owner', async () => {
    await hidden('notes.plan');
    // The read withholds it from the agent.
    expect((await rest(bot, 'GET', '/v1/memory/notes.plan?owner_scope=true')).text).not.toContain('secret of');
    const out = await rest(bot, 'DELETE', '/v1/memory/notes.plan?owner_scope=true');
    expect(out.status, out.text).toBe(200);
    expect(await storage.getMemory(ALICE, 'notes.plan')).toBeNull();
    await toldOnce('notes.plan');
    const back = await rest(alice, 'POST', '/v1/memory/notes.plan/restore');
    expect(back.status, back.text).toBe(200);
    expect((await storage.getMemory(ALICE, 'notes.plan'))?.value).toEqual({ text: 'secret of notes.plan' });
  });

  it('the same through aimeat_memory_delete', async () => {
    await hidden('notes.plan');
    const out = await tool(bot, 'aimeat_memory_delete', { key: 'notes.plan', owner_scope: true });
    expect(out.isError, out.text).toBe(false);
    expect(out.text).not.toContain('secret of');
    await toldOnce('notes.plan');
  });

  it('a batch by keys names at most three of what was unread, and leaves out what the agent could read', async () => {
    for (const k of ['a', 'b', 'c', 'd']) await hidden(`batch.${k}`, BOT);
    await put(BOT, 'batch.open', { text: 'open' });
    const out = await rest(bot, 'POST', '/v1/memory/bulk-delete', { keys: ['batch.open', 'batch.a', 'batch.b', 'batch.c', 'batch.d'] });
    expect(out.status, out.text).toBe(200);
    const all = await notices();
    expect(all).toHaveLength(1);
    expect(all[0]!.i18n.vars.what).toMatch(/^batch\.[abcd], batch\.[abcd], batch\.[abcd], …$/);
  });

  it('a batch by prefix is told as the prefix', async () => {
    await hidden('pile.a', BOT);
    await hidden('pile.b', BOT);
    expect((await rest(bot, 'POST', '/v1/memory/bulk-delete', { prefix: 'pile.' })).status).toBe(200);
    expect(await storage.listMemory(BOT, { prefix: 'pile.' })).toHaveLength(0);
    await toldOnce('pile.*');
  });

  it('a calibrator batch and a calibrator project: one notice each', async () => {
    const id = (await rest(alice, 'POST', '/v1/calibrator', { name: 'p' })).data.project.projectId as string;
    await rest(alice, 'PUT', `/v1/calibrator/${id}`, { candidateModels: [{ id: 'm', label: 'm' }] });
    await rest(alice, 'POST', `/v1/calibrator/${id}/versions`, { prompt: 'secret of the prompt' });
    const batchId = (await rest(alice, 'POST', `/v1/calibrator/${id}/batches`, { promptVersion: 1 })).data.batch.batchId as string;
    for (const r of await storage.listMemory(ALICE, { prefix: `calibrator.${id}.` })) await hide(memoryTarget(ALICE, r.key));

    expect((await rest(bot, 'DELETE', `/v1/calibrator/${id}/batches/${batchId}`)).status).toBe(200);
    expect(await notices()).toHaveLength(1);
    expect((await rest(bot, 'DELETE', `/v1/calibrator/${id}`)).status).toBe(200);
    const all = await notices();
    expect(all).toHaveLength(2);
    for (const n of all) expect(n.i18n.vars.what).toContain(`calibrator.${id}`);
    expect(JSON.stringify(all)).not.toContain('secret of');
  });

  it('a workspace object over MCP, and a batch of workspace records over REST', async () => {
    for (const id of ['n1', 'n2']) {
      await put(BOT, `${ROOT}.${NOTES}.${id}`, { id, text: 'secret of n' });
      await put(BOT, `${ROOT}.${NOTES}.${id}.latest`, { id, text: 'secret of n' });
      await hide(memoryTarget(BOT, `${ROOT}.${NOTES}.${id}`));
    }
    const one = await tool(bot, 'aimeat_workspace_object_delete', { organism_id: ORG, ws: WS, namespace: NOTES, id: 'n1' });
    expect(one.isError, one.text).toBe(false);
    await toldOnce(`${ROOT}.${NOTES}.n1`);
    const batch = await rest(bot, 'POST', `/v1/organisms/${ORG}/workspace/records/delete`, { ws: WS, namespace: NOTES, ids: ['n2'] });
    expect(batch.status, batch.text).toBe(200);
    const all = await notices();
    expect(all.map(n => n.i18n.vars.what).sort()).toEqual([`${ROOT}.${NOTES}.n1`, `${ROOT}.${NOTES}.n2`]);
    expect(await storage.getMemory(BOT, `${ROOT}.${NOTES}.n2.latest`)).toBeNull();
  });

  it('one row, and the rows before a moment: the notice says there is no way back', async () => {
    const path = `/v1/organisms/${ORG}/workspace/rows/alerts`;
    const made = await rest(alice, 'POST', `${path}?ws=${WS}`, { rows: ['r1', 'r2', 'r3'].map(row_id => ({ row_id, body: { text: 'secret of a row' } })) });
    expect(made.status, made.text).toBeLessThan(300);
    const ids = made.data.row_ids as string[];
    expect(ids).toEqual(['r1', 'r2', 'r3']);
    for (const id of ids.slice(0, 2)) await hide(rowTarget(ORG, WS, ROWS, id));

    const one = await rest(bot, 'DELETE', `${path}/${ids[0]}?ws=${WS}`);
    expect(one.status, one.text).toBe(200);
    await toldOnce(`${ROOT}.${ROWS}.${ids[0]}`, 'unread_delete_final');
    const rest2 = await rest(bot, 'DELETE', `${path}?ws=${WS}&before=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`);
    expect(rest2.status, rest2.text).toBe(200);
    const all = await notices();
    expect(all).toHaveLength(2);
    expect(all.map(n => n.i18n.vars.what)).toContain(`${ROOT}.${ROWS}.*`);
    expect(await storage.getWorkspaceRow(ORG, WS, ROWS, ids[1]!)).toBeNull();
  });

  it('a file: the notice says there is no way back', async () => {
    const up = await rest(bot, 'POST', '/v1/storage', { key: 'plan.txt', content: Buffer.from('secret of a file').toString('base64'), data: Buffer.from('secret of a file').toString('base64'), mime_type: 'text/plain' });
    expect(up.status, up.text).toBeLessThan(300);
    await hide(fileTarget(BOT, 'plan.txt'));
    const out = await rest(bot, 'DELETE', '/v1/storage/plan.txt');
    expect(out.status, out.text).toBe(200);
    await toldOnce('plan.txt', 'unread_delete_final');
  });

  it('a skill of the owner: one notice for all its records', async () => {
    const md = '---\nname: secret-skill\ndescription: A skill for the test of an unread delete.\n---\n\nsecret of a skill\n';
    const made = await rest(alice, 'POST', '/v1/skills', { skill_md: md });
    expect(made.status, made.text).toBeLessThan(300);
    const records = await storage.listMemory(ALICE, { prefix: 'skills.' });
    expect(records.length).toBeGreaterThan(1);
    for (const r of records) await hide(memoryTarget(ALICE, r.key));
    const out = await rest(bot, 'DELETE', '/v1/skills/secret-skill');
    expect(out.status, out.text).toBe(200);
    const all = await notices();
    expect(all).toHaveLength(1);
    expect(all[0]!.i18n.vars.what).toContain('secret-skill');
    expect(JSON.stringify(all[0])).not.toContain('secret of');
  });
});

describe('a file whose bytes a regulated domain keeps from the agent', () => {
  for (const mode of ['protect', 'drop', 'local'] as const) {
    it(`${mode}: the read answers 404, and the delete is told`, async () => {
      setRegulatedSource(async (_deps, targets) => targets.map(t => (t?.kind === 'file' ? { domains: ['health'], mode, registers: ['r'], container: 'x' } : null)));
      try {
        const data = Buffer.from('secret of maija@example.com').toString('base64');
        const up = await rest(bot, 'POST', '/v1/storage', { key: 'scan.txt', content: data, data, mime_type: 'text/plain' });
        expect(up.status, up.text).toBeLessThan(300);
        expect((await rest(bot, 'GET', '/v1/storage/scan.txt')).status).toBe(404);
        expect((await rest(bot, 'DELETE', '/v1/storage/scan.txt')).status).toBe(200);
        await toldOnce('scan.txt', 'unread_delete_final');
      } finally {
        setRegulatedSource(null);
      }
    });
  }
});

describe('another request removed it in between, so the agent removed nothing of it and nothing is told', () => {
  /** `work` finishes between what the agent's delete asks and what it removes. */
  function between(work: () => Promise<unknown>): void {
    const real = storage.getContentLabels.bind(storage);
    vi.spyOn(storage, 'getContentLabels').mockImplementationOnce(async (...args) => {
      const out = await real(...args);
      await work();
      return out;
    });
  }

  it('a memory record', async () => {
    await hidden('notes.plan');
    between(() => rest(alice, 'DELETE', '/v1/memory/notes.plan'));
    expect((await rest(bot, 'DELETE', '/v1/memory/notes.plan?owner_scope=true')).status).toBe(404);
    expect(await notices()).toHaveLength(0);
  });

  it('a calibrator batch and a calibrator project', async () => {
    const id = (await rest(alice, 'POST', '/v1/calibrator', { name: 'p' })).data.project.projectId as string;
    await rest(alice, 'PUT', `/v1/calibrator/${id}`, { candidateModels: [{ id: 'm', label: 'm' }] });
    await rest(alice, 'POST', `/v1/calibrator/${id}/versions`, { prompt: 'x' });
    const batchId = (await rest(alice, 'POST', `/v1/calibrator/${id}/batches`, { promptVersion: 1 })).data.batch.batchId as string;
    for (const r of await storage.listMemory(ALICE, { prefix: `calibrator.${id}.` })) await hide(memoryTarget(ALICE, r.key));
    between(() => rest(alice, 'DELETE', `/v1/calibrator/${id}/batches/${batchId}`));
    await rest(bot, 'DELETE', `/v1/calibrator/${id}/batches/${batchId}`);
    expect(await notices()).toHaveLength(0);
    between(() => rest(alice, 'DELETE', `/v1/calibrator/${id}`));
    await rest(bot, 'DELETE', `/v1/calibrator/${id}`);
    expect(await notices()).toHaveLength(0);
  });

  it('a skill', async () => {
    await rest(alice, 'POST', '/v1/skills', { skill_md: '---\nname: secret-skill\ndescription: A skill for the test of an unread delete.\n---\n\nsecret of a skill\n' });
    for (const r of await storage.listMemory(ALICE, { prefix: 'skills.' })) await hide(memoryTarget(ALICE, r.key));
    between(() => rest(alice, 'DELETE', '/v1/skills/secret-skill'));
    await rest(bot, 'DELETE', '/v1/skills/secret-skill');
    expect(await notices()).toHaveLength(0);
  });

  it('a batch of workspace records tells of the hidden one it removed, and not of the one that was gone', async () => {
    for (const id of ['n1', 'n2', 'n3']) await put(BOT, `${ROOT}.${NOTES}.${id}`, { id, text: 'secret of n' });
    await hide(memoryTarget(BOT, `${ROOT}.${NOTES}.n1`));
    between(() => storage.deleteMemory(BOT, `${ROOT}.${NOTES}.n1`, ALICE));
    const first = await rest(bot, 'POST', `/v1/organisms/${ORG}/workspace/records/delete`, { ws: WS, namespace: NOTES, ids: ['n1', 'n2'] });
    expect(first.data.rows_removed).toBe(1);
    expect(await notices()).toHaveLength(0);

    for (const id of ['n4', 'n5']) {
      await put(BOT, `${ROOT}.${NOTES}.${id}`, { id, text: 'secret of n' });
      await hide(memoryTarget(BOT, `${ROOT}.${NOTES}.${id}`));
    }
    between(() => storage.deleteMemory(BOT, `${ROOT}.${NOTES}.n4`, ALICE));
    const second = await rest(bot, 'POST', `/v1/organisms/${ORG}/workspace/records/delete`, { ws: WS, namespace: NOTES, ids: ['n3', 'n4', 'n5'] });
    expect(second.data.rows_removed).toBe(2);
    await toldOnce(`${ROOT}.${NOTES}.n5`);
  });

  it('hidden rows that are newer than the moment stay and are not told, and they are looked up together', async () => {
    const path = `/v1/organisms/${ORG}/workspace/rows/alerts`;
    const ids = Array.from({ length: 40 }, (_, i) => `r${i}`);
    await rest(alice, 'POST', `${path}?ws=${WS}`, { rows: ids.map(row_id => ({ row_id, body: { text: 'secret of a row' } })) });
    for (const id of ids) await hide(rowTarget(ORG, WS, ROWS, id));
    const single = vi.spyOn(storage, 'getWorkspaceRow');
    const many = vi.spyOn(storage, 'getWorkspaceRowsByIds');
    const out = await rest(bot, 'DELETE', `${path}?ws=${WS}&before=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}`);
    expect(out.status, out.text).toBe(200);
    expect(await notices()).toHaveLength(0);
    expect(single).not.toHaveBeenCalled();
    expect(many).toHaveBeenCalledTimes(1);
  });
});

describe('the uses that stay as they were', () => {
  it('an agent that may read deletes with no notice, and so does the owner in person', async () => {
    await put(ALICE, 'notes.open', { text: 'open' });
    expect((await rest(bot, 'DELETE', '/v1/memory/notes.open?owner_scope=true')).status).toBe(200);
    await hidden('notes.mine');
    expect((await rest(alice, 'DELETE', '/v1/memory/notes.mine')).status).toBe(200);
    expect(await storage.getMemory(ALICE, 'notes.mine')).toBeNull();
    expect(await notices()).toHaveLength(0);
  });

  it('asking for the notice writes no row to the classification log', async () => {
    await hidden('notes.plan');
    resetClassificationAudit();
    expect((await rest(bot, 'DELETE', '/v1/memory/notes.plan?owner_scope=true')).status).toBe(200);
    expect(await notices()).toHaveLength(1);
    expect(pendingClassificationAudit({ ownerGaii: ALICE })).toEqual([]);
    // The log does take what a read keeps from the agent.
    await hidden('notes.other');
    await rest(bot, 'GET', '/v1/memory/notes.other?owner_scope=true');
    expect(pendingClassificationAudit({ ownerGaii: ALICE }).length).toBeGreaterThan(0);
  });

  it('a delete stands when the notice cannot be written', async () => {
    await hidden('notes.plan');
    const real = storage.setMemory.bind(storage);
    vi.spyOn(storage, 'setMemory').mockImplementation(async (record, ...more) => {
      if (record.key.startsWith(NOTIF_PREFIX)) throw new Error('no room');
      return real(record, ...more);
    });
    expect((await rest(bot, 'DELETE', '/v1/memory/notes.plan?owner_scope=true')).status).toBe(200);
    expect(await storage.getMemory(ALICE, 'notes.plan')).toBeNull();
    expect(await notices()).toHaveLength(0);
  });

  it('a node with no days in the bin says that the content cannot be restored', async () => {
    config.memoryDeleteGraceDays = 0;
    await hidden('notes.plan');
    expect((await rest(bot, 'DELETE', '/v1/memory/notes.plan?owner_scope=true')).status).toBe(200);
    await toldOnce('notes.plan', 'unread_delete_final');
  });
});

describe('classification off', () => {
  it('nothing is hidden, so nothing is told', async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    (storage as unknown as SqliteStorage).close();
    await start('off');
    await put(ALICE, 'notes.plan', { text: 'x' });
    expect((await rest(bot, 'DELETE', '/v1/memory/notes.plan?owner_scope=true')).status).toBe(200);
    expect(await notices()).toHaveLength(0);
  });
});
