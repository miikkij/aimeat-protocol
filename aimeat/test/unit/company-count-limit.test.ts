/**
 * @file test/unit/company-count-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many companies one account has (companies.max_per_owner, AIMEAT_MAX_COMPANIES_PER_OWNER;
 *   services/company/company-service.ts; security review portion 79, F-848f8aaf49), on the asked storage:
 *   - DENIAL: past the limit a new company is refused with what to do, over REST and the MCP tool, and
 *     companies made at the same moment do not pass it together;
 *   - USE KEPT: the companies an account has above the limit stay and can be changed, a deleted one makes
 *     room, another account is not held, and 0 is no limit.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-count-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerCompanyTools } from '../../src/mcp/companies.js';
import { companiesRouter } from '../../src/routes/companies.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { createCompany, updateCompany } from '../../src/services/company/company-service.js';
import { ALL_CONFIG_MAP } from '../../src/services/config/schema.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'company-limit-001';
const SCOPES = ['company:read', 'company:write'];
let storage: Storage & { close?(): void | Promise<void> };
let config: AimeatConfig;
let alice: string;
let ALICE: string;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig({ checkSettings: false }).config, nodeId: NODE, baseUrl: 'https://node.example' } as AimeatConfig;
});
afterAll(async () => { await storage.close?.(); });
beforeEach(async () => {
  alice = `alice-${randomUUID().slice(0, 8)}`;
  ALICE = `${alice}@${NODE}`;
  await storage.createOwner({ name: alice, displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
  config.maxCompaniesPerOwner = 2;
});

const make = (owner = ALICE) => {
  const slug = `c-${randomUUID().slice(0, 12)}`;
  return createCompany(storage, owner, { name: 'A company', slug } as never, undefined, config);
};
const count = (owner = ALICE) => storage.countCompanies({ ownerGhii: owner });

describe('the number of companies one account has', () => {
  it('is 100 unless the operator says otherwise, and the setting can be changed while the node runs', () => {
    expect(loadConfig({ checkSettings: false }).config.maxCompaniesPerOwner).toBe(100);
    expect(ALL_CONFIG_MAP['companies.max_per_owner']).toMatchObject({ key: 'maxCompaniesPerOwner', envVar: 'AIMEAT_MAX_COMPANIES_PER_OWNER', immutable: false });
  });

  it('DENIAL: the one past the limit is refused and says what to do; a deleted one makes room', async () => {
    const first = await make();
    await make();
    const refusal = await make().then(() => null, (e: { code: string; statusCode: number; message: string }) => e);
    expect(refusal).toMatchObject({ code: 'COMPANY_LIMIT', statusCode: 409 });
    expect(refusal!.message).toContain('companies.max_per_owner');
    expect(await count()).toBe(2);
    await storage.deleteCompany(first.id);
    await make();
    expect(await count()).toBe(2);
  });

  it('DENIAL: companies made at the same moment do not pass the limit together', async () => {
    const made = await Promise.allSettled(Array.from({ length: 6 }, () => make()));
    expect(made.filter(m => m.status === 'fulfilled')).toHaveLength(2);
    expect(await count()).toBe(2);
  });

  it('USE KEPT: an account above the limit keeps its companies and changes them', async () => {
    config.maxCompaniesPerOwner = 0;
    const all = [await make(), await make(), await make(), await make()];
    config.maxCompaniesPerOwner = 2;
    for (const c of all) expect((await updateCompany(storage, ALICE, c.id, { phone: '+358 1' })).phone).toBe('+358 1');
    expect(await count()).toBe(4);
    await expect(make()).rejects.toMatchObject({ code: 'COMPANY_LIMIT' });
  });

  it('USE KEPT: 0 is no limit, and one account\'s companies do not hold another', async () => {
    await make(); await make();
    const bob = `bob-${randomUUID().slice(0, 8)}`;
    await storage.createOwner({ name: bob, displayName: 'Bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
    await make(`${bob}@${NODE}`);
    config.maxCompaniesPerOwner = 0;
    await make(); await make();
    expect(await count()).toBe(4);
  });

  it('holds over REST and the MCP tool alike', async () => {
    await make(); await make();
    const web = express();
    web.use(express.json());
    web.use((req, _res, next) => { req.auth = { sub: alice, owner: alice, roles: ['owner'], scopes: [] } as never; next(); });
    web.use(companiesRouter(config, storage));
    const server = http.createServer(web);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/companies`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Third Oy' }) });
      expect([res.status, (await res.json() as { error: { code: string } }).error.code]).toEqual([409, 'COMPANY_LIMIT']);
    } finally { await new Promise<void>(r => server.close(() => r())); }
    type Handler = (i: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;
    const tools = new Map<string, Handler>();
    const gaii = `claude#${ALICE}`;
    registerCompanyTools({ registerTool: (n: string, _d: unknown, h: Handler) => { tools.set(n, h); } } as never, storage, config, () => gaii, SCOPES,
      () => agentSessionCaller(gaii, alice, SCOPES, NODE, storage));
    const out = await tools.get('aimeat_company_create')!({ name: 'Third Oy' });
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toContain('companies.max_per_owner');
    expect(await count()).toBe(2);
  });
});
