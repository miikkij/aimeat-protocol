/**
 * @file test/unit/public-catalogue-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the public catalogue routes answer, on a whole node booted by the server's own
 *   createServer, so the middleware and the error handler are the ones the running server mounts:
 *   - a parameter given twice is an error of the request, 400 INVALID_INPUT with the parameter's name,
 *     and the object form (`?q[a]=b`) is an unknown parameter and changes nothing;
 *   - a request the server fails answers 500 INTERNAL_ERROR with a sentence that has the request id,
 *     and no exception text; the log has the text under the same request id;
 *   - the network statistics count servers and public organisms for everybody, and all of it for the
 *     operator.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/public-catalogue-answers.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — The node's request limits are out of the way: they count per second, and a fast
 *     run got 429 in place of the answer under test.
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bootNode, type BootedNode } from '../helpers/boot-node.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { logger } from '../../src/utils/logger.js';

let node: BootedNode;
const tokens: Record<string, string> = {};

beforeAll(async () => {
  node = await bootNode({ port: 28_491, nodeId: 'aimeat-unit-001-catalogue', configure: c => {
    const open = { windowMs: 1_000, max: 100_000 };
    c.rateLimits = { ...c.rateLimits, global: open, catalogue: open, federation: open };
  } });
  const at = new Date().toISOString();
  for (const [name, roles] of [['alice', ['owner', 'operator']], ['bob', ['owner']]] as const) {
    await node.storage.createOwner({ name, displayName: name, publicKey: (await generateKeyPair()).publicKey, roles: [...roles], createdAt: at });
    tokens[name] = await issueJWT({ sub: name, owner: name, node: node.nodeId, roles: [...roles], scopes: ['*'] }, 3600, generateSessionId());
  }
  const organism = (id: string, visibility: string) => node.storage.createOrganism({
    id, name: id, description: '', type: 'project', visibility, joinPolicy: 'open', interests: [], maxMembers: 10, creatorGhii: `bob@${node.nodeId}`,
    admins: [], members: [`bob@${node.nodeId}`], agentGaiis: [], boardId: '', moderationConfig: {}, memoryNamespace: `org:${id}`,
    archived: false, createdAt: at, updatedAt: at,
  } as never);
  await organism('org-open', 'public');
  await organism('org-closed', 'private');
}, 120_000);
afterAll(async () => { node?.scheduler?.stop?.(); await new Promise(r => { if (node) node.server.close(r); else r(null); }); });
afterEach(() => { vi.restoreAllMocks(); });

interface Answer { ok?: boolean; request_id?: string; data?: Record<string, unknown>; error?: { code?: string; message?: string } }
async function get(path: string, as?: string): Promise<{ status: number; headers: Headers; text: string; body: Answer }> {
  const res = await fetch(`${node.baseUrl}${path}`, { headers: as ? { Authorization: `Bearer ${tokens[as]}` } : {} });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: JSON.parse(text) as Answer };
}

/** Each route with the parameters it reads as one text. */
const ROUTES: Array<[string, string[], string?]> = [
  ['/v1/federation/cross-catalogue', ['service_type', 'location', 'keyword', 'source']],
  ['/v1/catalogue', ['search']],
  ['/v1/catalogue/knowledge', ['tags']],
  ['/v1/catalogue/directory', ['city', 'area', 'country', 'interest', 'interests'], 'bob'],
  ['/v1/actions', ['q']],
  ['/v1/apps', ['category', 'q', 'tag']],
  ['/v1/designbook', ['q']],
  ['/v1/packages', ['author', 'category', 'status', 'search']],
  ['/v1/templates', ['category', 'tags']],
  ['/v1/capabilities', ['search', 'tags', 'authRequired', 'source_type', 'owner']],
];

describe('a parameter given twice to a catalogue route', () => {
  it.each(ROUTES)('%s answers 400 and names it', async (path, names, as) => {
    for (const name of names) {
      const { status, body } = await get(`${path}?${name}=a&${name}=b`, as);
      expect({ name, status, code: body.error?.code }).toEqual({ name, status: 400, code: 'INVALID_INPUT' });
      expect(body.error?.message).toContain(`"${name}" is given more than once`);
    }
  });

  it.each(ROUTES)('%s takes it once, and the object form is an unknown parameter', async (path, names, as) => {
    const plain = await get(path, as);
    expect(plain.status).toBe(200);
    for (const name of names) {
      expect({ name, status: (await get(`${path}?${name}=a`, as)).status }).toEqual({ name, status: 200 });
      const object = await get(`${path}?${encodeURIComponent(name)}[a]=b`, as);
      expect({ name, status: object.status, total: object.body.data?.total }).toEqual({ name, status: 200, total: plain.body.data?.total });
    }
  });

  it('a package list, its versions and its signed statement', async () => {
    for (const path of ['/v1/packages/none/export', '/v1/federation/packages/none/attestation']) {
      expect((await get(`${path}?version=1&version=2`)).body.error?.message).toContain('"version" is given more than once');
      expect((await get(`${path}?version=1`)).status).toBe(404);
    }
    // A page size that is no number is the default one: it reached the database as NaN.
    for (const query of ['limit=a', 'limit=a&limit=b', 'offset=a']) expect({ query, status: (await get(`/v1/packages?${query}`)).status }).toEqual({ query, status: 200 });
  });

  it('no other text parameter of the other public catalogue routes gives a 500', async () => {
    const paths = ['/v1/catalogue/actions', '/v1/catalogue/agents', '/v1/catalogue/boards', '/v1/catalogue/dcat', '/v1/packages/catalogue',
      '/v1/csm', '/v1/msm', '/v1/organisms', '/v1/boards', '/v1/skills', '/v1/federation/directory', ...ROUTES.map(r => r[0])];
    const names = ['q', 'search', 'category', 'tag', 'tags', 'type', 'kind', 'status', 'sort', 'page', 'per_page', 'limit', 'offset', 'source', 'provider', 'author', 'owner', 'version', 'language', 'content_type', 'reach', 'include_federated'];
    const failed: string[] = [];
    for (const path of paths) for (const name of names) for (const query of [`${name}=a&${name}=b`, `${name}[a]=b`]) {
      const res = await fetch(`${node.baseUrl}${path}?${query}`);
      await res.arrayBuffer();
      if (res.status >= 500) failed.push(`${res.status} ${path}?${query}`);
    }
    expect(failed).toEqual([]);
  }, 60_000);
});

describe('a public request the server fails', () => {
  const CANARY = 'relation "Action" does not exist CANARYq8Zt4';
  const broken = () => vi.spyOn(node.storage, 'listActions').mockRejectedValue(new TypeError(CANARY));
  /** The log lines of one test: every argument of logger.error as text. */
  const logged = () => { const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined as never); return () => spy.mock.calls.map(c => JSON.stringify(c)); };

  it('answers 500 with a sentence and the request id, and the exception text is in the log under that id', async () => {
    broken();
    const lines = logged();
    const { status, text, body } = await get('/v1/federation/cross-catalogue?source=federated');
    expect({ status, code: body.error?.code }).toEqual({ status: 500, code: 'INTERNAL_ERROR' });
    expect(text).not.toMatch(/CANARYq8Zt4|TypeError|relation/);
    expect(body.request_id).toBeTruthy();
    expect(body.error?.message).toContain(String(body.request_id));
    const line = lines().find(l => l.includes('CANARYq8Zt4'));
    expect(line).toContain(String(body.request_id));
  });

  it('answers the same for an exception no route caught', async () => {
    broken();
    const lines = logged();
    const { status, text, body } = await get('/v1/actions?q=words');
    expect({ status, code: body.error?.code }).toEqual({ status: 500, code: 'INTERNAL_ERROR' });
    expect(text).not.toMatch(/CANARYq8Zt4|TypeError|relation/);
    expect(body.error?.message).toContain(String(body.request_id));
    expect(lines().some(l => l.includes('CANARYq8Zt4'))).toBe(true);
  });
});

describe('GET /v1/federation/network-stats', () => {
  const stats = async (as?: string) => { const r = await get('/v1/federation/network-stats', as); expect(r.status).toBe(200); return { headers: r.headers, stats: r.body.data?.stats as Record<string, unknown> }; };

  it('everybody, and an owner who is no operator, reads the servers and the public organisms only', async () => {
    for (const as of [undefined, 'bob']) {
      const { stats: s } = await stats(as);
      expect(Object.keys(s).sort()).toEqual(['activeGenesisPeers', 'lastUpdated', 'localNode', 'localOrganisms', 'networkReach', 'totalGenesisPeers']);
      expect(s).toMatchObject({ localNode: node.nodeId, localOrganisms: 1, networkReach: 1 });
    }
  });

  it('the operator reads all of it, and no cache keeps that answer', async () => {
    const { stats: s, headers } = await stats('alice');
    expect(s).toMatchObject({ localNode: node.nodeId, localOrganisms: 2, localOwners: 2 });
    expect(typeof s.localAgents).toBe('number');
    expect(headers.get('cache-control')).toContain('no-store');
    expect(headers.get('vary')?.toLowerCase()).toContain('authorization');
  });
});
