/**
 * @file test/unit/page-host-closed-account-file.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The files an HTML page of a workspace maps, on a node with moderation.hide_closed_content
 *   on. A page shared outside its organism shows no file of a closed account; a member's frame, and a
 *   page shared with the organism alone, go on showing it. A file a moderator decided against is shown
 *   in none of them. A file of an open account is shown in all. Real in-memory SQLite, the real route.
 *
 *   FAIL FIRST, 2026-12-28: the assertions marked "Red" answered 200 on the code before the fix.
 * @usage cd aimeat && pnpm exec vitest run test/unit/page-host-closed-account-file.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, B-4, a page's files).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { generatePageFrameToken, initPageFrameTokenKeys } from '../../src/services/page/frame-token.js';
import { pageHostRouter } from '../../src/routes/page-host.js';

const NODE = 'page-file-node';
const AT = '2026-06-01T00:00:00.000Z';
const ORG = 'org-1';
const WS = 'ws-1';
const ghii = (name: string): string => `${name}@${NODE}`;

let storage: Storage;
let server: http.Server;
let base = '';

async function share(access: string): Promise<void> {
  await storage.setMemory({
    key: `organism.${ORG}.w.${WS}.meta.share`, ownerGaii: ghii('bob'), value: { docs: { 'docs/page-1': true }, access },
    visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
  } as never);
}

/** What the frame of bob's page answers for one of the files the page maps. */
async function picture(name: 'alice.png' | 'carol.png', k: 'pub' | 'mem'): Promise<number> {
  const token = await generatePageFrameToken({ org: ORG, ws: WS, sp: 'docs', ns: 'docs', id: 'page-1', r: 'latest', k });
  return (await fetch(`${base}/p/${token}/${name}`, { headers: { 'sec-fetch-dest': 'image' } })).status;
}

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const keys = getNodeCryptoKeys();
  initPageFrameTokenKeys(keys.privateKey, keys.publicKey);
});

beforeEach(async () => {
  setThisNodeId(NODE);
  setWithheldState([], []);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.page.test', pageHost: 'pages.node.page.test', hideClosedContent: true,
  } as AimeatConfig;
  for (const name of ['alice', 'bob', 'carol']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT } as never);
    await storage.createStorageFile({
      ownerGaii: ghii(name), key: 'pic.png', mimeType: 'image/png', size: 7, data: Buffer.from('PICTURE'), visibility: 'public', createdAt: AT,
    } as never);
  }
  await storage.createOrganism({
    id: ORG, name: 'Club', description: 'x', type: 'project', interests: [], creatorGhii: 'bob', createdBy: 'bob', owners: ['bob'], admins: [],
    members: ['bob', 'alice'], agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'public',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: AT, updatedAt: AT,
  } as never);
  await storage.setMemory({
    key: `organism.${ORG}.w.${WS}.docs.page-1.latest`, ownerGaii: ghii('bob'), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
    value: {
      html: '<p>Map</p>', files: { 'alice.png': `/v1/pub/${encodeURIComponent(ghii('alice'))}/pic.png`, 'carol.png': `/v1/pub/${encodeURIComponent(ghii('carol'))}/pic.png` },
    },
  } as never);
  // The copies of the workspace's own records that count are those of the member who made it.
  for (const name of ['bob', 'alice']) {
    await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role: name === 'bob' ? 'creator' : 'member', status: 'active', joinedAt: AT } as never);
  }
  for (const [key, value] of [
    [`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Maps', createdAt: AT, createdBy: 'bob' }] }],
    [`organism.${ORG}.w.${WS}.meta.manifest`, { name: 'Maps' }],
  ] as const) {
    await storage.setMemory({ key, ownerGaii: ghii('bob'), value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);
  }
  await share('open');

  const app = express();
  app.use((req, _res, next) => { req.pageOrigin = true as never; next(); });
  app.use(pageHostRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  setWithheldState([], []);
  await new Promise(r => server.close(r));
});

describe('a file of a closed account that a page maps', () => {
  it('is not shown on a page shared outside the organism, and the other files are', async () => {
    expect(await picture('alice.png', 'pub')).toBe(200);
    setWithheldState(['alice'], []);
    // Red before the fix: 200.
    expect(await picture('alice.png', 'pub')).toBe(404);
    expect(await picture('carol.png', 'pub')).toBe(200);
  });

  it('is shown to a member, and on a page shared with the organism alone', async () => {
    setWithheldState(['alice'], []);
    expect(await picture('alice.png', 'mem')).toBe(200);
    await share('organism');
    expect(await picture('alice.png', 'pub')).toBe(200);
  });

  it('is shown again when the account opens', async () => {
    setWithheldState(['alice'], []);
    setWithheldState([], []);
    expect(await picture('alice.png', 'pub')).toBe(200);
  });
});

describe('a file a moderator decided against', () => {
  it('is shown on no page, and the page\'s other files are', async () => {
    setWithheldState([], [{ targetType: 'file', targetId: `${ghii('alice')}::pic.png` }]);
    // Red before the fix: 200 for both.
    expect([await picture('alice.png', 'pub'), await picture('alice.png', 'mem')]).toEqual([404, 404]);
    expect([await picture('carol.png', 'pub'), await picture('carol.png', 'mem')]).toEqual([200, 200]);
  });
});
