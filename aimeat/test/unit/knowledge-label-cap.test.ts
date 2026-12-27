/**
 * @file test/unit/knowledge-label-cap.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A knowledge package's records are held to their labels' audience caps (coherence review
 *   C1). The manifest and each entry are memory records with a label address, and PUT /v1/memory
 *   answers 409 LABEL_CAPS_AUDIENCE when a record goes wider than its label allows; PATCH
 *   /v1/knowledge/:id/entries/:entryKey/visibility, PATCH /v1/knowledge/:id/sharing and an approved
 *   knowledge publish request asked nothing, so an entry labelled Internal (the policy's default label,
 *   at most signed-in) went public through them. Proved on the routes and on the approval, each followed
 *   by a read that shows nothing changed; kept: an entry labelled Public is made public, and its
 *   package is listed. Real SQLite, the knowledge router, classification on with the default policy.
 * @usage cd aimeat && pnpm exec vitest run test/unit/knowledge-label-cap.test.ts
 * @version-history
 *   2026-12-14 — Initial (coherence review C1): red on the code before knowledgeCapRefusal (both routes
 *     answered 200 and the approval made the entry public).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { DEFAULT_LABELS, DEFAULT_LABEL_CAPS } from '../../src/services/classification/defaults.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { fileAsk } from '../../src/services/publish-requests/ask.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const N = 'n';
const ALICE = `alice@${N}`;
const ENTRY = 'packages/p1/e1';
const MANIFEST = 'packages/p1/manifest';

function rec(key: string, value: unknown, visibility: MemoryRecord['visibility'], tags: string[]): MemoryRecord {
  const at = new Date().toISOString();
  return { key, ownerGaii: ALICE, value, visibility, tags, ttlHours: null, version: 1, createdAt: at, updatedAt: at };
}

describe('the label cap of a knowledge package\'s records', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, baseUrl: 'https://n.test', publishGate: 'off', classificationMode: 'all' } as AimeatConfig;
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    await storage.setMemory(rec(MANIFEST, {
      type: 'knowledge-package', name: 'Field notes', version: '1.0.0', author: 'alice', content_type: 'research',
      tags: [], language: 'en', synthesis: { level: 'original', description: 'notes' },
      sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
      entries: [{ key: ENTRY, title: 'e1', visibility: 'private' }],
    }, 'private', ['knowledge-package']));
    await storage.setMemory(rec(ENTRY, { text: 'internal notes' }, 'private', ['knowledge-entry']));
    // The node takes the default caps (classification/defaults.ts DEFAULT_LABEL_CAPS), as a new node does.
    const labels = DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name }, ...(DEFAULT_LABEL_CAPS[l.id] ? { maxAudience: DEFAULT_LABEL_CAPS[l.id] } : {}) }));
    await storage.setMemory({
      key: NODE_POLICY_KEY, ownerGaii: `system@${N}`, value: { policy: { labels }, history: [], proposal: null },
      visibility: 'private', tags: ['classification-policy'], ttlHours: null, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
    app.use(knowledgeRouter(config, storage as unknown as Storage));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>(r => server.close(() => r()));
    storage.close();
  });

  const patch = async (path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as { error?: { code?: string } } };
  };
  /** The entry's level, on its own record and on its line in the manifest. */
  const entryLevel = async () => ({
    record: (await storage.getMemory(ALICE, ENTRY))?.visibility,
    line: ((await storage.getMemory(ALICE, MANIFEST))?.value as { entries: Array<{ visibility: string }> }).entries[0]!.visibility,
  });

  it('an entry labelled Internal is not made public through the entry route', async () => {
    const out = await patch('/v1/knowledge/p1/entries/e1/visibility', { visibility: 'public' });
    expect([out.status, out.body.error?.code]).toEqual([409, 'LABEL_CAPS_AUDIENCE']);
    expect(await entryLevel()).toEqual({ record: 'private', line: 'private' });
  });

  it('a manifest labelled Internal is not listed publicly through the sharing route', async () => {
    const out = await patch('/v1/knowledge/p1/sharing', { audience: 'public' });
    expect([out.status, out.body.error?.code]).toEqual([409, 'LABEL_CAPS_AUDIENCE']);
    const m = await storage.getMemory(ALICE, MANIFEST);
    expect([m?.visibility, (m?.value as { sharing: { catalog_listed: boolean } }).sharing.catalog_listed]).toEqual(['private', false]);
  });

  it('an approved knowledge request does not make an Internal entry public', async () => {
    const agent = `claude#${ALICE}`;
    const filed = await fileAsk({ storage: storage as unknown as Storage, config }, 'alice', { principal: agent, kind: 'agent', sub: agent }, {
      kind: 'knowledge', target: { namespace: ALICE, package_id: 'p1', version: 1, entries: JSON.stringify({ [ENTRY]: 1 }) },
      title: 'the entry e1 of Field notes', name: 'e1', change: { field: 'entries', from: 'private', to: 'public' },
    });
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;
    const owner = { caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] }, N, storage as unknown as Storage) };
    expect(await decidePublishRequest({ storage: storage as unknown as Storage, config }, owner, filed.request.id, 'approve'))
      .toMatchObject({ ok: false, code: 'LABEL_CAPS_AUDIENCE' });
    expect(await entryLevel()).toEqual({ record: 'private', line: 'private' });
  });

  it('kept: an entry and a manifest labelled Public are made public, and the package is listed', async () => {
    // The owner labels both Public (a label row as setLabel writes it for a person).
    for (const key of [ENTRY, MANIFEST]) {
      await storage.putContentLabel({
        ...memoryTarget(ALICE, key), id: `row-${key}`, ownerGaii: ALICE, label: 'julkinen', source: 'human', locked: true,
        suggestion: null, justification: null, humanSaid: null, history: [], setBy: ALICE, updatedAt: new Date().toISOString(),
      });
    }
    expect((await patch('/v1/knowledge/p1/entries/e1/visibility', { visibility: 'public' })).status).toBe(200);
    expect(await entryLevel()).toEqual({ record: 'public', line: 'public' });
    expect((await patch('/v1/knowledge/p1/sharing', { audience: 'public' })).status).toBe(200);
    expect((await storage.getMemory(ALICE, MANIFEST))?.visibility).toBe('public');
  });

  it('kept: an Internal entry may still be given to every account of the node', async () => {
    expect((await patch('/v1/knowledge/p1/entries/e1/visibility', { visibility: 'members' })).status).toBe(200);
    expect((await entryLevel()).line).toBe('members');
  });
});
