/**
 * @file test/unit/public-update-approve-shown-list.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A grouped request for new content of public items (kind `public-update`) is approved
 *   only as the owner was shown it (finding F-d78d3d2e8f). The writer replaced its held change after
 *   the owner read the notice, and the notice's Approve all, which carried only `{decision}`, applied
 *   the replacement. Now the notice's Approve carries the revision of the list it shows: the press made
 *   on the older notice answers 409 REQUEST_CHANGED, nothing is applied and the request keeps waiting;
 *   the notice now carries the new list's revision, and pressing it publishes the content it shows.
 *   Driven through POST /v1/publish-requests/:id/decision with the notice's own action body, as the
 *   bell sends it, on real SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/public-update-approve-shown-list.test.ts
 * @version-history
 *   2026-12-14 — Initial (F-d78d3d2e8f): red on the code before the notice carried a revision (the
 *     press on the older notice answered 200 and published the replacement).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerPublishRequestRoutes } from '../../src/routes/publish-requests.js';
import { holdMemoryUpdate } from '../../src/services/publish-requests/public-update.js';
import { readPublishRequest } from '../../src/services/publish-requests/store.js';

const NODE = 'n';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;
const requester = { principal: AGENT, kind: 'agent' as const, sub: AGENT };
const KEY = 'notes.public';

let storage: Storage;
let config: AimeatConfig;
let server: Server;
let base: string;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test', publishGate: 'agents' } as AimeatConfig;
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  const at = new Date().toISOString();
  await storage.setMemory({ key: KEY, ownerGaii: ALICE, value: { v: 'public' }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  const app = express();
  app.use(express.json());
  // The owner in person, as the bell's press runs with their own session.
  app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }; next(); });
  const router = express.Router();
  registerPublishRequestRoutes(router, config, storage);
  app.use(router);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => { server.close(); });

/** The Approve action of the request's notice, as the bell shows it now. */
async function approveAction(requestId: string): Promise<{ endpoint: string; body: Record<string, unknown> }> {
  const rows = await storage.listMemory(ALICE, { prefix: 'notif.' });
  const notice = rows.map(r => r.value as { ref?: string; actions?: Array<{ id: string; endpoint: string; body: Record<string, unknown> }> })
    .find(v => v.ref === `publish-request:${requestId}`);
  const action = notice?.actions?.find(a => a.id === 'approve');
  if (!action) throw new Error('the notice has no Approve');
  return action;
}

const press = (a: { endpoint: string; body: Record<string, unknown> }) => fetch(`${base}${a.endpoint}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(a.body),
});

async function hold(v: string) {
  const existing = (await storage.getMemory(ALICE, KEY)) as MemoryRecord;
  const out = await holdMemoryUpdate({ storage, config }, requester, existing, { value: { v }, tags: [], ttlHours: null });
  if (!out.ok) throw new Error(out.message);
  return out.publishRequest.request_id;
}

describe('approving a grouped public update', () => {
  it('a press on the notice the owner read does not apply content the writer put in its place afterwards', async () => {
    const id = await hold('shown to the owner');
    const seen = await approveAction(id);
    // The writer replaces its held change after the owner read the notice.
    expect(await hold('never shown')).toBe(id);
    const res = await press(seen);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error?: { code?: string } }).error?.code).toBe('REQUEST_CHANGED');
    // Read back: the public record is as it was and the request still waits.
    expect((await storage.getMemory(ALICE, KEY))?.value).toEqual({ v: 'public' });
    expect((await readPublishRequest(storage, ALICE, id))?.state).toBe('awaiting_owner');

    // Kept: the notice now shows the new list, and pressing it publishes what it shows.
    const fresh = await approveAction(id);
    expect(fresh.body.revision).not.toBe(seen.body.revision);
    const ok = await press(fresh);
    expect(ok.status).toBe(200);
    expect((await storage.getMemory(ALICE, KEY))?.value).toEqual({ v: 'never shown' });
    expect((await readPublishRequest(storage, ALICE, id))?.state).toBe('approved');
  });

  it('kept: the owner presses Approve on an unchanged notice and the new content is public', async () => {
    const id = await hold('the change');
    const res = await press(await approveAction(id));
    expect(res.status).toBe(200);
    const r = await storage.getMemory(ALICE, KEY);
    expect([r?.visibility, r?.value]).toEqual(['public', { v: 'the change' }]);
  });

  it('kept: a decision that names no revision is taken as before', async () => {
    const id = await hold('first');
    await hold('second');
    const res = await press({ endpoint: `/v1/publish-requests/${id}/decision`, body: { decision: 'approve' } });
    expect(res.status).toBe(200);
    expect((await storage.getMemory(ALICE, KEY))?.value).toEqual({ v: 'second' });
  });
});
