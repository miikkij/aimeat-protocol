/**
 * @file test/unit/company-update-checked-first.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One call of aimeat_company_update that changes several parts of a company, through the node's
 *   own MCP tool and through the connector over the real routes (services/company-public/update-check.ts;
 *   security review portion 78):
 *   - DENIAL: a call whose one part is refused stores no other part, whichever part it is;
 *   - USE KEPT: a call with several good parts stores them all, and a call to an older node, which has no
 *     check route, still works.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-update-checked-first.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerCompanyTools } from '../../src/mcp/companies.js';
import { notFoundHandler } from '../../src/middleware/fallback-handlers.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import { companiesRouter } from '../../src/routes/companies.js';
import { companyVerificationRouter } from '../../src/routes/company/company-verification.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { publicFactsKey } from '../../src/services/company-public/facts.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { companyCliTools } from '../../src/tool-dispatch/tool-call-defs-companies.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'checked-first-001';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;
const AT = '2026-12-01T00:00:00.000Z';
const SCOPES = ['company:read', 'company:write'];
const FACTS = {
  time_zone: 'UTC', opening_hours: { mon: [{ from: '09:00', to: '17:00' }] }, contact: { email: 'bookings@alice.example' },
  services: [{ id: 'haircut', name: 'Haircut', duration_minutes: 30, bookable: true }],
};
type Input = Record<string, unknown>;
type Outcome = { refused: string | null; data: Record<string, unknown> };

let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base: string;
let company: CompanyRecord;
let oldNode = false;
const asked: string[] = [];
const s = (): Storage => storage as unknown as Storage;

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig({ checkSettings: false }).config, nodeId: NODE, baseUrl: 'https://node.example', publishGate: 'off', companyPublicEnabled: true, companyBookingEnabled: true, companyRegistryLookup: false } as AimeatConfig;
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: AT });
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'Alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
  company = await createCompany(s(), ALICE, { name: 'Alice Oy', slug: 'alice-oy', phone: '+358 1' } as never);
  oldNode = false;
  asked.length = 0;
  const web = express();
  web.use(express.json());
  web.use((req, _res, next) => { asked.push(`${req.method} ${req.path.replace(company.id, ':id')}`); req.auth = { sub: AGENT, owner: 'alice', roles: ['agent'], scopes: SCOPES } as never; next(); });

  web.use((req, res, next) => { if (oldNode && req.path.endsWith('/update-check')) notFoundHandler(config)(req, res); else next(); });
  web.use(companiesRouter(config, s()));
  web.use(companyVerificationRouter(config, s()));
  web.use(notFoundHandler(config));
  server = http.createServer(web);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); setThisNodeId(null); });

async function overMcp(input: Input): Promise<Outcome> {
  type Handler = (i: Input) => Promise<{ isError?: boolean; content: { text: string }[] }>;
  const tools = new Map<string, Handler>();
  registerCompanyTools({ registerTool: (name: string, _d: unknown, h: Handler) => { tools.set(name, h); } } as never, s(), config, () => AGENT, SCOPES,
    () => agentSessionCaller(AGENT, 'alice', SCOPES, NODE, s()));
  const out = await tools.get('aimeat_company_update')!({ company_id: company.id, ...input });
  return out.isError ? { refused: out.content[0]!.text, data: {} } : { refused: null, data: JSON.parse(out.content[0]!.text) as Record<string, unknown> };
}

async function overConnector(input: Input): Promise<Outcome> {
  const send = (method: string) => async (path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return await res.json() as unknown;
  };
  const client = { get: send('GET'), post: send('POST'), put: send('PUT'), patch: send('PATCH'), delete: send('DELETE') };
  try {
    const out = await companyCliTools.find(t => t.name === 'aimeat_company_update')!.handler({ client } as never, { company_id: company.id, ...input } as never) as
      { ok: boolean; data: Record<string, unknown>; error?: { code: string; message: string } };
    return out.ok === false ? { refused: `${out.error!.code}: ${out.error!.message}`, data: {} } : { refused: null, data: out.data };
  } catch (e) { return { refused: String((e as Error).message), data: {} }; }
}

/** What the store has of the company: its details and its public facts. */
async function stored(): Promise<{ name: string; phone: string | null; facts: unknown }> {
  const c = (await s().getCompany(company.id))!;
  return { name: c.name, phone: c.phone, facts: ((await storage.getMemory(ALICE, publicFactsKey(company.slug)))?.value as { contact?: { email?: string } } | undefined)?.contact?.email ?? null };
}
const BEFORE = { name: 'Alice Oy', phone: '+358 1', facts: null };

const bad: { part: string; input: Input; says: RegExp }[] = [
  { part: 'a detail', input: { public_facts: FACTS, phone: '+358 2', peppol_id: 'not one' }, says: /PEPPOL/i },
  { part: 'the name', input: { public_facts: FACTS, name: 'A' }, says: /name|INVALID_COMPANY/i },
  { part: 'the public facts', input: { public_facts: { ...FACTS, opening_hours: { mon: [{ from: '17:00', to: '09:00' }] } }, phone: '+358 2' }, says: /INVALID_PUBLIC_FACTS/ },
  { part: 'the booking settings', input: { public_facts: FACTS, booking: { enabled: true }, phone: '+358 2' }, says: /BOOKING_NEEDS_WORKSPACE/ },
  { part: 'the decision', input: { public_facts: FACTS, booking_decision: { booking_id: 'bk_1', decision: 'maybe' }, phone: '+358 2' }, says: /decision/ },
  { part: 'the booking decided on', input: { public_facts: FACTS, booking_decision: { booking_id: 'bk_1', decision: 'accept' }, phone: '+358 2' }, says: /BOOKING|NOT_FOUND/ },
  { part: 'the mail choice of a company with no mail server', input: { public_facts: FACTS, phone: '+358 2', mail_without_protection: true }, says: /NO_COMPANY_MAIL/ },
  { part: 'the register check', input: { phone: '+358 2', action: 'verify' }, says: /business id|ID/i },
  { part: 'the extract', input: { phone: '+358 2', action: 'signatories_propose', storage_key: 'missing.pdf' }, says: /./ },
];

for (const [through, call] of [['the MCP tool', overMcp], ['the connector', overConnector]] as const) {
  describe(`aimeat_company_update through ${through}`, () => {
    for (const b of bad) {
      it(`DENIAL: a call refused for ${b.part} stores nothing`, async () => {
        const out = await call(b.input);
        expect(out.refused, JSON.stringify(out.data).slice(0, 300)).toMatch(b.says);
        expect(await stored()).toEqual(BEFORE);
      });
    }

    it('USE KEPT: a call with several good parts stores them all', async () => {
      const out = await call({ public_facts: FACTS, name: 'Alice New Oy', phone: '+358 2' });
      expect(out.refused).toBeNull();
      expect(out.data.company_public).toBeDefined();
      expect(await stored()).toEqual({ name: 'Alice New Oy', phone: '+358 2', facts: 'bookings@alice.example' });
    });

    it('USE KEPT: a detail that this same call gives is enough for the register check', async () => {
      const out = await call({ business_id: '0112038-9', action: 'verify' });
      expect(out.refused).toBeNull();
      expect(out.data.action_result).toMatchObject({ action: 'verify' });
    });
  });
}

describe('the connector', () => {
  it('asks the check once for several parts, and not at all for one', async () => {
    await overConnector({ phone: '+358 3' });
    expect(asked).not.toContain('POST /v1/companies/:id/update-check');
    await overConnector({ phone: '+358 4', public_facts: FACTS });
    expect(asked.filter(a => a.startsWith('POST'))).toEqual(['POST /v1/companies/:id/update-check']);
  });

  it('USE KEPT: a node that has no check route takes the parts one by one, as before', async () => {
    oldNode = true;
    expect((await overConnector({ phone: '+358 5', public_facts: FACTS })).refused).toBeNull();
    expect(await stored()).toEqual({ name: 'Alice Oy', phone: '+358 5', facts: 'bookings@alice.example' });
  });

  it('DENIAL: an act that does not exist is refused before the details are stored', async () => {
    expect((await overConnector({ phone: '+358 6', action: 'approve' })).refused).toMatch(/action is verify/);
    expect(await stored()).toEqual(BEFORE);
  });
});
