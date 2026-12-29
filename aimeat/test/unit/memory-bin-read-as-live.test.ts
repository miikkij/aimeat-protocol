/**
 * @file test/unit/memory-bin-read-as-live.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The read of a deleted record against the live read, over the real memory routes and the
 *   real MCP tools on an in-memory store.
 *
 *   Designed use: an agent sees what its restore would put back, and the owner in person sees every word.
 *   Failure modes: a value held from an AI before the delete is held after it, with its marks; a label's
 *   warning travels; an agent that may not restore the owner's own entry is shown the one its restore
 *   takes; and a look at a deleted record writes nothing on the marks of the record that lives at that key.
 * @structure setup · held words · the owner in person · preview and restore · the label's warning · marks of the live record
 * @usage pnpm vitest run test/unit/memory-bin-read-as-live.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (change-prover findings on the read of a deleted record).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerCoreTools } from '../../src/mcp/core.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { markText } from '../../src/services/content/internal/risk-core.js';
import { contentAfterMemoryRemove, contentAfterMemoryRestore, flushContentIntake } from '../../src/services/content/intake.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { getRiskMarks } from '../../src/services/content-record/risk-store.js';
import { setMemoryRemovalHooks } from '../../src/services/memory/removal-hooks.js';
import { DEFAULT_LABELS } from '../../src/services/classification/defaults.js';
import { memoryTarget, setLabel } from '../../src/services/classification/labels.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { ghii, INJECTION, makeRiskWorld, NODE, SYSTEM, type RiskWorld } from '../helpers/content-risk-world.js';

const BOB = ghii('bob');
const SCOPES = ['memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner', 'organism:read', 'organism:write'];
const AI = { sub: `claude#${BOB}`, owner: 'bob', roles: ['agent'], scopes: SCOPES };
const PERSON = { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] };

let w: RiskWorld;
let server: http.Server;
let base: string;
let auth: unknown;

const settled = async (): Promise<void> => { await flushContentIntake(); await flushContentRisk(); };

beforeEach(async () => {
  w = await makeRiskWorld({ memoryDeleteGraceDays: 7 });
  setMemoryRemovalHooks({ afterRemove: contentAfterMemoryRemove, afterRestore: contentAfterMemoryRestore });
  auth = AI;
  const at = new Date().toISOString();
  for (const name of ['claude', 'helper']) {
    await w.storage.createAgent({
      name, owner: 'bob', gaii: `${name}#${BOB}`, publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0, capabilities: [],
      defaultScopes: SCOPES, createdAt: at, lastSeen: at,
    } as never);
  }
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = auth as never; next(); });
  app.use(memoryRouter(w.config, w.storage));
  server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise(r => { server.close(r); });
  setMemoryRemovalHooks({});
  await settled();
  w.close();
});

interface Answer { status: number; data: Record<string, unknown> & { content_risk?: { held?: unknown } }; text: string }
async function rest(method: string, path: string): Promise<Answer> {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) });
  const text = await res.text();
  return { status: res.status, data: (JSON.parse(text) as { data?: Answer['data'] }).data ?? {}, text };
}

type Run = (args: unknown) => Promise<{ content: Array<{ text: string }> }>;
async function tool(name: string, args: Record<string, unknown>): Promise<string> {
  const run = new Map<string, Run>();
  const mcp = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'server') return new Proxy({}, { get: () => async () => undefined });
      if (prop === 'registerTool') return (n: string, _definition: unknown, handler: Run) => { run.set(n, handler); };
      return () => undefined;
    },
  }) as McpServer;
  registerCoreTools(mcp, w.storage, w.config, () => AI.sub, () => {}, () => {}, SCOPES, new Map(), () => callerFromAuth(AI, NODE, w.storage));
  return (await run.get(name)!(args)).content.map(c => c.text).join('\n');
}

/** A document of a workspace that holds marked words, written by another member, with a copy at `holder`. */
async function heldCopy(holder: string): Promise<string> {
  await w.workspaceRisk({ on_shared_write: 'hold' });
  const key = await w.publish('bob', 'n1', { id: 'n1', title: 'Plan', markdown: 'x' });
  await w.storage.deleteMemory(BOB, key);
  await w.storage.purgeDeletedMemory(new Date(Date.now() + 1000).toISOString());
  await w.put(holder, key, { id: 'n1', title: 'Plan', markdown: INJECTION });
  await markText(w.deps, { subject: { kind: 'memory', owner: holder, key }, text: `Plan\n\n${INJECTION}\n\nn1`, point: 'shared-write', writer: ghii('carol') });
  return key;
}

describe('words that are held from an AI', () => {
  it('REST: an AI that got no value before its delete gets none after it, and is told why', async () => {
    const key = await heldCopy(AI.sub);
    const live = await rest('GET', `/v1/memory/${key}`);
    expect(live.data.value).toBeNull();
    expect(live.data.content_risk?.held).toBeDefined();
    expect((await rest('DELETE', `/v1/memory/${key}`)).status).toBe(200);
    await settled();
    const gone = await rest('GET', `/v1/memory/deleted/${key}`);
    expect(gone.status).toBe(200);
    expect(gone.text).not.toContain('4711');
    expect(gone.data.value).toBeNull();
    expect(gone.data.content_risk?.held).toBeDefined();
  });

  it('MCP: the same for the preview', async () => {
    const key = await heldCopy(AI.sub);
    expect(await tool('aimeat_memory_read', { key })).not.toContain('4711');
    expect(await tool('aimeat_memory_delete', { key })).toContain('"deleted":true');
    await settled();
    const gone = await tool('aimeat_memory_restore', { key, preview: true });
    expect(gone).toContain('"restored":false');
    expect(gone).not.toContain('4711');
  });

  it('USE: the owner in person reads every word of it', async () => {
    const key = await heldCopy(AI.sub);
    expect((await rest('DELETE', `/v1/memory/${key}`)).status).toBe(200);
    await settled();
    auth = PERSON;
    const seen = await rest('GET', `/v1/memory/deleted/${key}?agent=${encodeURIComponent(AI.sub)}`);
    expect(seen.status).toBe(200);
    expect(seen.text).toContain('4711');
    expect(seen.data.content_risk).toBeUndefined();
  });
});

describe('the preview and the restore take the same entry', () => {
  const helper = `helper#${BOB}`;
  beforeEach(async () => {
    await w.put(BOB, 'plan.week', 'the words of bob', { visibility: 'owner' });
    await w.put(helper, 'plan.week', 'the words of helper', { visibility: 'owner' });
    await w.storage.deleteMemory(BOB, 'plan.week', BOB);
    await w.storage.deleteMemory(helper, 'plan.week', helper);
  });

  it.each([
    ['without memory:write-as-owner', ['memory:read', 'memory:write'], helper],
    ['with memory:write-as-owner', SCOPES, BOB],
  ])('an agent %s', async (_name, scopes, holder) => {
    auth = { ...AI, scopes };
    const seen = await rest('GET', '/v1/memory/deleted/plan.week?owner_scope=true');
    const back = await rest('POST', '/v1/memory/plan.week/restore?owner_scope=true');
    expect([seen.data.owner_gaii, back.data.owner_gaii]).toEqual([holder, holder]);
  });
});

it('a label that warns an AI warns it on a deleted record too', async () => {
  (w.config as { classificationMode: string }).classificationMode = 'all';
  await w.put(SYSTEM, NODE_POLICY_KEY, { policy: { labels: DEFAULT_LABELS }, history: [], proposal: null });
  await w.put(AI.sub, 'salary.note', 'the salary words', { visibility: 'owner' });
  const label = DEFAULT_LABELS.find(l => l.aiVisibility === 'warning')!.id;
  await setLabel(w.deps, { principal: BOB, ownerGhii: BOB, ownerName: 'bob', kind: 'human' }, memoryTarget(AI.sub, 'salary.note'), { label });
  const live = await rest('GET', '/v1/memory/salary.note');
  expect(live.data.classificationWarning).toBeDefined();
  expect((await rest('DELETE', '/v1/memory/salary.note')).status).toBe(200);
  const gone = await rest('GET', '/v1/memory/deleted/salary.note');
  expect(gone.data.value).toBe('the salary words');
  expect(gone.data.classificationWarning).toEqual(live.data.classificationWarning);
});

it('a look at a deleted record with marked words keeps no marks for it', async () => {
  await w.workspaceRisk({ on_shared_write: 'hold' });
  const key = await w.publish('bob', 'n2', { id: 'n2', title: 'Plan', markdown: 'x' });
  await w.storage.deleteMemory(BOB, key);
  await w.storage.purgeDeletedMemory(new Date(Date.now() + 1000).toISOString());
  await w.put(AI.sub, key, { id: 'n2', title: 'Plan', markdown: INJECTION });
  await w.storage.deleteMemory(AI.sub, key, AI.sub);
  const subject = { kind: 'memory' as const, owner: AI.sub, key };
  expect(await getRiskMarks(w.deps, subject)).toBeNull();
  const seen = await rest('GET', `/v1/memory/deleted/${key}`);
  expect(seen.status).toBe(200);
  expect(seen.data.content_risk).toBeDefined();
  await settled();
  expect(await getRiskMarks(w.deps, subject)).toBeNull();
});
