/**
 * @file test/unit/request-numbers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The numbers a request gives, on a whole node booted by the server's own createServer:
 *   - a page number or a page size that is a word, or under one, gives the page the route's default
 *     gives (the catalogue, the admin's capabilities and their call log), and `days` that is a word
 *     reads the 30 days of the default and not the whole trail (consent);
 *   - a token's and an invite's length over ten years is refused with the limit;
 *   - creating an organism refuses the member limit that changing one refuses;
 *   - the numbers people use answer as before.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/request-numbers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V7-F, V8-10 and V8-11).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootNode, type BootedNode } from '../helpers/boot-node.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { issueJWT, generateSessionId } from '../../src/auth/jwt.js';

let node: BootedNode;
const tokens: Record<string, string> = {};
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

beforeAll(async () => {
  node = await bootNode({ port: 28_497, nodeId: 'aimeat-unit-001-numbers', configure: c => {
    const open = { windowMs: 1_000, max: 100_000 };
    const { roleMultipliers, ...areas } = c.rateLimits;
    c.rateLimits = { ...Object.fromEntries(Object.keys(areas).map(area => [area, open])), roleMultipliers } as unknown as typeof c.rateLimits;
  } });
  const at = new Date().toISOString();
  for (const [name, roles] of [['alice', ['owner', 'operator']], ['bob', ['owner']]] as const) {
    await node.storage.createOwner({ name, displayName: name, publicKey: (await generateKeyPair()).publicKey, roles: [...roles], createdAt: at });
    await node.storage.createGHII({ username: name, nodeId: node.nodeId, ghii: `${name}@${node.nodeId}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    tokens[name] = await issueJWT({ sub: name, owner: name, node: node.nodeId, roles: [...roles], scopes: ['*'] }, 3600, generateSessionId());
  }
  for (const n of [1, 2, 3]) {
    await node.storage.createAgent({ name: `helper${n}`, owner: 'bob', gaii: `helper${n}#bob@${node.nodeId}`, publicKey: `pk-${n}`, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: daysAgo(n), lastSeen: daysAgo(n) } as never);
    await node.storage.createAction({ id: `act-${n}`, providerGaii: `helper${n}#bob@${node.nodeId}`, displayName: `Garden ${n}`, description: 'x', category: 'other', tags: [], pricing: { type: 'free' }, inputSchema: {}, outputSchema: {}, visibility: 'public', enabled: true, createdAt: daysAgo(n), updatedAt: daysAgo(n) } as never);
    await node.storage.createCapability({
      id: `cap-${n}`, ownerGhii: `bob@${node.nodeId}`, name: `Garden ${n}`, summary: 'x', description: 'x', source: { type: 'manual', ref: `ref-${n}`, version: '1.0.0' },
      authRequired: 'none', callable: false, tags: [], status: 'active', visibility: 'public', scope: 'local', stats: { calls: 0 }, examples: [], dependencies: [],
      rejectionReason: null, deprecationMessage: null, replacedBy: null, inputSchema: null, outputSchema: null, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
      schemaHash: '', webhookUrl: null, cost: null, trustRequired: 0, trust: {}, redactedFields: [], operatorOverride: null, createdAt: daysAgo(n), updatedAt: daysAgo(n),
    } as never);
  }
}, 120_000);
afterAll(async () => { node?.scheduler?.stop?.(); await new Promise(r => { if (node) node.server.close(r); else r(null); }); });

type Json = Record<string, unknown>;
async function call(method: string, path: string, as: string, body?: Json): Promise<{ status: number; data: Json; error?: { code?: string; message?: string } }> {
  const res = await fetch(`${node.baseUrl}${path}`, {
    method, headers: { Authorization: `Bearer ${tokens[as]}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json() as { data?: Json; error?: { code?: string; message?: string } };
  return { status: res.status, data: json.data ?? {}, error: json.error };
}
const get = (path: string, as = 'alice') => call('GET', path, as);

describe('a page that is asked for with something else than its number', () => {
  it.each([['/v1/catalogue', 'actions'], ['/v1/catalogue/actions', 'actions'], ['/v1/catalogue/agents', 'agents'], ['/v1/catalogue/directory', 'entries']])('%s answers its first page', async (path, list) => {
    const rows = async (q: string) => { const r = await get(`${path}${q}`); expect(r.status, q).toBe(200); return r.data[list] as Json[]; };
    const plain = await rows('');
    if (path !== '/v1/catalogue/directory') expect(plain.length).toBeGreaterThan(1);
    for (const q of ['?page=first&per_page=many', '?page=&per_page=', '?page=-4&per_page=x', '?page=NaN']) {
      expect(await rows(q), q).toEqual(plain);
    }
    expect(await rows('?page=2&per_page=1'), 'USE KEPT').toEqual(plain.slice(1, 2));
    expect(await rows('?per_page=0')).toEqual(plain.slice(0, 1));
    expect(await rows('?per_page=5000')).toEqual(plain);
  });

  it('the admin\'s capabilities: under one is one, and the page size the admin page sends works', async () => {
    const names = async (q: string) => ((await get(`/v1/admin/capabilities${q}`)).data.capabilities as Array<{ id: string }>).map(c => c.id).filter(id => id.startsWith('cap-'));
    const all = await names('?per_page=200');
    expect(all, 'USE KEPT').toHaveLength(3);
    expect(await names('')).toEqual(all);
    expect(await names('?page=x&per_page=y')).toEqual(all);
    expect(await names('?page=-2&per_page=0')).toEqual(all);
    const one = (await get('/v1/admin/capabilities?per_page=-5')).data;
    expect(one.capabilities).toHaveLength(1);
    expect(one.total).toBeGreaterThanOrEqual(3);
    for (const q of ['?page=-1&per_page=-1', '?page=x&per_page=y', '?per_page=20']) {
      expect((await get(`/v1/admin/capabilities/cap-1/logs${q}`)).status, q).toBe(200);
    }
  });

  it('the consent trail: a word reads the default 30 days, and 0 still reads everything', async () => {
    const days = async (q: string) => (await get(`/v1/consent/audit${q}`, 'bob')).data.period_days;
    expect(await days('')).toBe(30);
    expect(await days('?days=month')).toBe(30);
    expect(await days('?days=7')).toBe(7);
    expect(await days('?days=0')).toBe(0);
    const wallet = async (q: string) => { const r = await get(`/v1/data-wallet${q}`, 'bob'); return [r.status, (r.data.audit as Json).period_days]; };
    expect(await wallet('?days=month')).toEqual(await wallet('?days=30'));
  });
});

describe('a length over ten years', () => {
  it('is refused for an access token, and a year or no end makes one', async () => {
    const make = (expires_in?: unknown) => call('POST', '/v1/access/tokens', 'bob', { label: 'a test', scopes: ['memory:read'], ...(expires_in === undefined ? {} : { expires_in }) });
    for (const secs of [1e15, 315_360_001, '99999999999999']) {
      const r = await make(secs);
      expect(r.status, String(secs)).toBe(400);
      expect(r.error).toMatchObject({ code: 'INVALID_INPUT' });
      expect(r.error?.message).toContain('315360000');
    }
    for (const secs of [31_536_000, '3600', undefined]) expect((await make(secs)).status, String(secs)).toBe(201);
  });

  it('is refused for a federation invite, and the default and a month make one', async () => {
    const mint = (ttl_hours?: unknown) => call('POST', '/v1/federation/link-invites', 'alice', { tier: 'contact', ...(ttl_hours === undefined ? {} : { ttl_hours }) });
    for (const hours of [1e12, 87_601]) {
      const r = await mint(hours);
      expect(r.status, String(hours)).toBe(400);
      expect(r.error?.message).toContain('87600');
    }
    for (const hours of [undefined, 0.5, 720]) expect((await mint(hours)).status, String(hours)).toBe(201);
  });
});

describe('the member limit of a new organism', () => {
  const create = (max_members?: unknown) => call('POST', '/v1/organisms', 'bob', { name: 'Garden club', visibility: 'private', ...(max_members === undefined ? {} : { max_members }) });

  it('is refused where changing it is refused', async () => {
    const id = ((await create()).data.organism as { id: string } | undefined)?.id;
    expect(id).toBeTruthy();
    for (const bad of [-5, 0, 0.5, 'many', 1e300, 3_000_000_000]) {
      for (const r of [await create(bad), await call('PUT', `/v1/organisms/${id}`, 'bob', { max_members: bad })]) {
        expect(r.status, String(bad)).toBe(400);
        expect(r.error).toMatchObject({ code: 'INVALID_INPUT', message: 'max_members must be a positive number' });
      }
    }
  });

  it('USE KEPT: the number the creator gives, and 500 when none is given', async () => {
    const limitOf = async (v?: unknown) => ((await create(v)).data.organism as { maxMembers?: number; max_members?: number }).maxMembers;
    expect(await limitOf()).toBe(500);
    expect(await limitOf(null)).toBe(500);
    expect(await limitOf(7)).toBe(7);
    expect(await limitOf('12')).toBe(12);
    expect(await limitOf(7.9)).toBe(7);
  });
});
