/**
 * @file test/unit/chunked-init-publish-refusals.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/storage/upload/init asks the label's audience cap and the publish gate's
 *   refusal before any chunk, as the presigned mint does before it hands out a URL. Init asked neither,
 *   so a session the shared write would refuse at complete took every chunk up to its ceiling first,
 *   and only complete answered LABEL_CAPS_AUDIENCE or PUBLISH_NOT_ALLOWED (review in portions, unit M2,
 *   item M2-12). The refusal at init carries the status and code complete gives.
 *
 *   Real SQLite storage and the real chunked upload router on express, on a node whose publish gate
 *   asks about agents and whose classification is on for everyone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/chunked-init-publish-refusals.test.ts
 * @version-history
 *   2026-12-13 — Initial (review in portions, unit M2, item M2-12): both refusals red before init
 *     asked them.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { storageChunkedUploadRouter } from '../../src/routes/storage-files-chunked.js';
import { DEFAULT_LABELS } from '../../src/services/classification/defaults.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { fileTarget } from '../../src/services/classification/labels.js';

const NODE_ID = 'chunked-init-refusals-node';
const OWNER = 'alice';
const OWNER_GHII = `${OWNER}@${NODE_ID}`;
const AGENT = `scout#${OWNER_GHII}`;
const ANON = `shared#anonymous@${NODE_ID}`;
const CONF = 'luottamuksellinen';
const CAPPED_KEY = 'reports/confidential.txt';

type Who = 'owner' | 'agent' | 'anonymous';
const AUTH: Record<Who, Record<string, unknown>> = {
  owner: { sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] },
  agent: { sub: AGENT, owner: OWNER, roles: ['agent'], scopes: ['storage:write'] },
  anonymous: { sub: ANON, owner: 'anonymous', roles: ['agent'], scopes: ['storage:write'] },
};

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

async function call(who: Who, method: string, path: string, body?: unknown, raw?: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'x-test-who': who, 'Content-Type': raw !== undefined ? 'application/octet-stream' : 'application/json' },
    ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() };
}

const init = (who: Who, key: string, visibility: string) =>
  call(who, 'POST', '/v1/storage/upload/init', { key, mime_type: 'text/plain', chunk_size: 1024, total_chunks: 1, visibility });

/** Init, one chunk and complete, as a client does. */
async function upload(who: Who, key: string, visibility: string): Promise<{ status: number; body: any }> {
  const started = await init(who, key, visibility);
  if (started.status !== 201) return started;
  const id = started.body.data.upload_id as string;
  const chunk = await call(who, 'PUT', `/v1/storage/upload/${id}/0`, undefined, `bytes of ${key}`);
  if (chunk.status !== 200) return chunk;
  return call(who, 'POST', `/v1/storage/upload/${id}/complete`, {});
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test',
    publishGate: 'agents', classificationMode: 'all',
  } as AimeatConfig;
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 60_000).toISOString() } as never);
  // The node's policy caps the confidential label at the organism's members, and one key carries it.
  const at = '2026-12-13T00:00:00.000Z';
  const labels = DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name }, ...(l.id === CONF ? { maxAudience: 'organism' } : {}) }));
  await storage.setMemory({
    key: NODE_POLICY_KEY, ownerGaii: `system@${NODE_ID}`, value: { policy: { labels }, history: [], proposal: null },
    visibility: 'private', tags: ['classification-policy'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  } as never);
  const t = fileTarget(OWNER_GHII, CAPPED_KEY);
  await storage.putContentLabel({
    ...t, id: `row-${t.kind}-${t.key}`, ownerGaii: null, label: CONF, source: 'human', locked: true,
    suggestion: null, justification: null, humanSaid: null, history: [], setBy: OWNER_GHII, updatedAt: at,
  } as never);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers['x-test-who'] as Who | undefined;
    if (who) (req as unknown as { auth: unknown }).auth = { ...AUTH[who] };
    next();
  });
  app.use(storageChunkedUploadRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

describe('chunked init asks the label cap and the publish refusal before any chunk', () => {
  it('FAILURE: the anonymous agent cannot open a public session, with the code complete gives', async () => {
    const res = await init('anonymous', 'anonymous/public.txt', 'public');
    // Before the fix init answered 201 and complete refused after every chunk was in.
    expect({ status: res.status, code: res.body.error?.code }).toEqual({ status: 403, code: 'PUBLISH_NOT_ALLOWED' });
  });

  it('FAILURE: a public session for a key whose label caps its audience is refused, with the code complete gives', async () => {
    const res = await init('owner', CAPPED_KEY, 'public');
    expect({ status: res.status, code: res.body.error?.code }).toEqual({ status: 409, code: 'LABEL_CAPS_AUDIENCE' });
  });

  it('USE KEPT: the anonymous agent still uploads a private file under anonymous/', async () => {
    const res = await upload('anonymous', 'anonymous/private.txt', 'private');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('USE KEPT: the owner makes a public file, and the capped key at its own level', async () => {
    const open = await upload('owner', 'reports/open.txt', 'public');
    expect(open.status, JSON.stringify(open.body)).toBe(201);
    expect(open.body.data.visibility).toBe('public');
    const kept = await upload('owner', CAPPED_KEY, 'private');
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
  });

  it('USE KEPT: an agent without publish:public opens a public session, and making it public waits for its owner', async () => {
    const res = await upload('agent', 'notes/agent-public.txt', 'public');
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data.publish_request).toBeTruthy();
  });
});
