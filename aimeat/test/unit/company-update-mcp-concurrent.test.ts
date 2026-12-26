/**
 * @file test/unit/company-update-mcp-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_company_update keeps the VAT status another principal of the same owner stored
 *   between the tool's read of the company and its write (mcp/companies.ts). SQLite always; PostgreSQL
 *   too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-update-mcp-concurrent.test.ts
 * @version-history
 *   2026-12-25 — The setup makes alice's account; no assertion changed.
 *   2026-12-23 — Initial: red while the tool sent back every field of the record it had read.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { standingAccount } from '../helpers/standing-account.js';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { registerCompanyTools } from '../../src/mcp/companies.js';
import { createCompany, updateCompany } from '../../src/services/company/company-service.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('company-update-mcp-concurrent');

const SQLITE_PATH = `./test/.company-update-mcp-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'fy3-node';
const NAME = `alice${randomUUID().slice(0, 6)}`;
const OWNER = `${NAME}@${NODE}`;
const provs: Array<{ name: string; storage: Storage }> = [];
const made: Array<{ storage: Storage; id: string }> = [];

/** The storage with `between` run once, right after the first read of the company. */
function withWriteBetween(base: Storage, between: () => Promise<void>): Storage {
  let fired = false;
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'getCompany') {
        return async (id: string) => {
          const row = await target.getCompany(id);
          if (!fired) { fired = true; await between(); }
          return row;
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as Storage;
}

type Handler = (input: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;
function updateTool(storage: Storage): Handler {
  const tools = new Map<string, Handler>();
  const mcp = { registerTool: (name: string, _def: unknown, h: Handler) => { tools.set(name, h); } };
  registerCompanyTools(mcp as never, storage, { ...loadConfig().config, nodeId: NODE }, () => `claude#${OWNER}`, ['company:write'], (() => ({})) as never);
  return tools.get('aimeat_company_update')!;
}

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  for (const { storage } of provs) await standingAccount(storage, OWNER);
}, 60_000);
afterAll(async () => {
  for (const { storage, id } of made) await storage.deleteCompany(id).catch(() => false);
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

describe.each([['sqlite'], ['postgres-kysely']])('%s', (name) => {
  it('the agent\'s phone number keeps the VAT status alice stored in between', async (ctx) => {
    const base = provs.find((x) => x.name === name)?.storage;
    if (!base) return ctx.skip();
    const c = await createCompany(base, OWNER, { name: 'Alice Oy', slug: `alice-${randomUUID().slice(0, 8)}`, vatStatus: 'registered' } as never);
    made.push({ storage: base, id: c.id });
    const storage = withWriteBetween(base, async () => { await updateCompany(base, OWNER, c.id, { vatStatus: 'not_registered' } as never); });
    const out = await updateTool(storage)({ company_id: c.id, phone: '+358 2' });
    expect(out.isError, out.content[0]!.text).toBeFalsy();
    const now = await base.getCompany(c.id);
    expect(now?.phone).toBe('+358 2');
    expect(now?.vatStatus, 'the VAT status alice set was put back').toBe('not_registered');
  });
});
