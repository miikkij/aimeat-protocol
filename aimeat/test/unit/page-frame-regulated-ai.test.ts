/**
 * @file test/unit/page-frame-regulated-ai.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The frame of an HTML page shows the page and its files as they are stored. In a regulated
 *   data domain whose setting replaces or removes personal details before an AI reads them, an AI outside
 *   this server therefore gets no frame address, and in the frame of another page no file of that domain
 *   (routes/organisms/workspace-pages.ts, routes/page-host.ts; security review portion 98). People, an AI
 *   on this server and pages of no such domain are served as before, and the agent reads the protected text
 *   with the workspace read.
 *
 *   Real routes over a real in-memory SQLite store; only the register's answer is set by the test.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/page-frame-regulated-ai.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { initPageFrameTokenKeys } from '../../src/services/page/frame-token.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { pageHostRouter } from '../../src/routes/page-host.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';

const NODE = 'page-regulated-node';
const AT = '2026-06-01T00:00:00.000Z';
const ORG = 'org-1';
const WS = 'ws-1';
const ALICE = `alice@${NODE}`;
type Auth = { sub: string; owner: string; roles: string[]; scopes: string[] };
const PERSON: Auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const AGENT: Auth = { sub: `scout#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['*'] };
const LOCAL: Auth = { ...AGENT, sub: `home#${ALICE}` };

let storage: Storage & { close(): void };
let config: AimeatConfig;
let server: http.Server;
let base = '';
let mode: RegulatedFact['mode'];

const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);

async function frame(as: Auth, page: string): Promise<{ status: number; code?: string; url: string | null }> {
  const r = await fetch(`${base}/v1/organisms/${ORG}/workspace/documents/docs/${page}/frame?ws=${WS}`, {
    method: 'POST', headers: { 'x-as': JSON.stringify(as), 'content-type': 'application/json' }, body: '{}',
  });
  const b = await r.json() as { data?: { frame_url?: string }; error?: { code?: string } };
  const url = b.data?.frame_url;
  return { status: r.status, ...(b.error?.code ? { code: b.error.code } : {}), url: url ? `${base}${new URL(url).pathname}` : null };
}
const open = async (url: string | null, name: string): Promise<{ status: number; body: string }> => {
  const r = await fetch(`${url}${name}`, { headers: { 'sec-fetch-dest': name === 'index.html' ? 'iframe' : 'image' } });
  return { status: r.status, body: await r.text() };
};

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const keys = getNodeCryptoKeys();
  initPageFrameTokenKeys(keys.privateKey, keys.publicKey);
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as typeof storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.page.test', pageHost: 'pages.node.page.test' } as AimeatConfig;
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: AT } as never);
  for (const [auth, llm] of [[AGENT, undefined], [LOCAL, 'local']] as const) {
    await storage.createAgent({
      name: auth.sub.split('#')[0], owner: 'alice', gaii: auth.sub, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: AT, lastSeen: AT,
      ...(llm ? { runtimeSource: { llm } } : {}),
    } as never);
    if (llm) await storage.updateAgent(auth.sub, { runtimeSource: { llm } } as never);
  }
  await storage.createOrganism({
    id: ORG, name: 'Clinic', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: [],
    members: ['alice'], agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: AT, updatedAt: AT,
  } as never);
  await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: AT } as never);
  await put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Notes', createdAt: AT, createdBy: 'alice' }] });
  await put(`organism.${ORG}.w.${WS}.meta.manifest`, { name: 'Notes', objectTypes: [{ name: 'docs', namespace: 'docs', mode: 'document' }] });
  for (const key of ['health-scan.png', 'plain.png']) {
    await storage.createStorageFile({ ownerGaii: ALICE, key, mimeType: 'image/png', size: 7, data: Buffer.from('PICTURE'), visibility: 'private', createdAt: AT } as never);
  }
  await put(`organism.${ORG}.w.${WS}.docs.health-page.latest`, { html: '<p>Call 040 123 4567</p>', files: {} });
  await put(`organism.${ORG}.w.${WS}.docs.plain-page.latest`, { html: '<p>Map</p>', files: { 'scan.png': 'health-scan.png', 'plain.png': 'plain.png' } });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const as = req.headers['x-as'];
    if (typeof as === 'string') (req as unknown as { auth: unknown }).auth = { ...JSON.parse(as), node: NODE };
    if (req.path.startsWith('/p/')) req.pageOrigin = true as never;
    next();
  });
  app.use(organismsRouter(config, storage));
  app.use(pageHostRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  mode = 'protect';
  setRegulatedSource(async (_d, targets) => targets.map(t => (t?.key.includes('health')
    ? { domains: ['health'], mode, registers: ['r1'], container: `workspace\u0000organism:${ORG}\u0000${WS}` } : null)));
});
afterEach(() => { setRegulatedSource(null); resetClassificationAudit(); });
afterAll(async () => { await new Promise(r => { server.close(r); }); storage.close(); });

describe.each(['protect', 'drop'] as const)('a page of a domain in %s mode', (m) => {
  beforeEach(() => { mode = m; });

  it('gives an AI outside this server no frame address, and says where it reads the text', async () => {
    expect(await frame(AGENT, 'health-page')).toEqual({ status: 403, code: 'CLASSIFIED', url: null });
    // The ordinary read of the same agent keeps giving the protected text.
    const rec = (await storage.getMemory(ALICE, `organism.${ORG}.w.${WS}.docs.health-page.latest`))!;
    const [seen] = await readerFor({ storage, config }, AGENT).show([rec], r => memoryTarget(r.ownerGaii, r.key));
    expect(JSON.stringify(seen!.value)).toContain('Call [');
    expect(JSON.stringify(seen!.value)).not.toContain('040 123 4567');
  });

  it('serves the file of that domain in no frame an AI asked for, and the other files are served', async () => {
    const { status, url } = await frame(AGENT, 'plain-page');
    expect(status).toBe(200);
    expect((await open(url, 'index.html')).body).toContain('Map');
    expect((await open(url, 'scan.png')).status).toBe(404);
    expect(await open(url, 'plain.png')).toEqual({ status: 200, body: 'PICTURE' });
  });

  it('kept: a person, and an AI on this server, open the page and every file', async () => {
    for (const who of [PERSON, LOCAL]) {
      const page = await frame(who, 'health-page');
      expect(page.status).toBe(200);
      expect((await open(page.url, 'index.html')).body).toContain('040 123 4567');
      const plain = await frame(who, 'plain-page');
      expect((await open(plain.url, 'scan.png')).status).toBe(200);
    }
  });
});

describe('the other modes', () => {
  it('block answers an AI as before: there is no page here', async () => {
    mode = 'block';
    expect(await frame(AGENT, 'health-page')).toEqual({ status: 404, code: 'NOT_AN_HTML_PAGE', url: null });
  });

  it('notify gives an AI the frame as before', async () => {
    mode = 'notify';
    const { status, url } = await frame(AGENT, 'health-page');
    expect(status).toBe(200);
    expect((await open(url, 'index.html')).body).toContain('040 123 4567');
  });
});
