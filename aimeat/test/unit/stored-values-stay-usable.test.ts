/**
 * @file test/unit/stored-values-stay-usable.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A value stored before a limit stays usable where it is sent back, moved or imported: the
 *   schemas of an action, the addresses of a listing and of a data package on sale, the records of an
 *   account that moves here, and the interests of an organism in a bundle. A new or a larger value is
 *   refused as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/stored-values-stay-usable.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U8, a limit is for a new value).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { actionsRouter } from '../../src/routes/actions.js';
import { movedRecordRefusal } from '../../src/services/identity/internal/moved-record.js';
import { listByHand } from '../../src/services/exchange/hand-listing.js';
import { listAllOfferings, putOffering } from '../../src/services/exchange/market.js';
import { validateExchangeTerms } from '../../src/services/exchange/datapackage.js';
import { restoreOrganismFromFiles } from '../../src/services/organism/operations/import.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const OLD = 'ftp://files.example.com/manual.pdf', OTHER = 'ftp://files.example.com/other.pdf';
let raw: SqliteStorage;
let s: Storage;
let config: AimeatConfig;

beforeEach(async () => {
  setThisNodeId(NODE);
  raw = new SqliteStorage(':memory:');
  s = raw as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  await standingAccount(raw, 'alice');
});
afterEach(() => { raw.close(); setThisNodeId(null); });

describe('an account that moves here', () => {
  it('brings the tools of an app with an old address', async () => {
    const rec = (odps: object) => ({ key: 'apps.shop.html.tools', visibility: 'public', tags: [], value: { version: 1, tools: [{
      name: 'find', description: 'Finds a product.', exchange: true, inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, priceMoney: { amount: 1_000_000, currency: 'EUR' }, action_id: 'shop/find', odps,
    }] } });
    expect(await movedRecordRefusal({ storage: s, config }, ALICE, rec({ documentationURL: 'https://files.example.com/manual.pdf' }))).toBeNull();
    expect(await movedRecordRefusal({ storage: s, config }, ALICE, rec({ documentationURL: OLD }))).toBeNull();
  });
});

describe('an address on a listing made by hand', () => {
  const schema = { type: 'object', properties: { a: { type: 'string' } } };
  const list = (documentationURL: string, title: string) => listByHand({ storage: s, config } as never, { owner: 'alice', principal: ALICE }, {
    kind: 'agent-work', agent_name: 'writer', task_type: 'report', title, input_schema: schema, output_schema: schema,
    usage_terms: { derivatives: true, resale: false, attribution: true }, price_money: { amount: 1_000_000, currency: 'EUR' }, odps: { documentationURL },
  });

  it('stored before is sent back with a new title; another one is refused', async () => {
    const at = new Date().toISOString();
    await s.createAgent({ name: 'writer', owner: 'alice', gaii: `writer#${ALICE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: at, lastSeen: at } as never);
    expect(await list(OLD, 'Report')).toMatchObject({ ok: false, code: 'INVALID_ODPS', message: expect.stringMatching(/http/) });
    expect(await list('https://files.example.com/manual.pdf', 'Report')).toMatchObject({ ok: true });
    const mine = (await listAllOfferings(s)).find(o => o.providerOwner === 'alice')!;
    await putOffering(s, { ...mine, odps: { documentationURL: OLD } as never });
    const again = await list(OLD, 'Weekly report');
    expect(again, JSON.stringify(again).slice(0, 300)).toMatchObject({ ok: true, offering: { title: 'Weekly report' } });
    expect(await list(OTHER, 'Report')).toMatchObject({ ok: false, code: 'INVALID_ODPS' });
  });
});

describe('an address in the sale terms of a data package', () => {
  it('on sale already is sent back; a new one is refused', () => {
    const body = { usage_terms: { derivatives: true }, prices_money: [{ amount: 1, currency: 'EUR' }], odps: { documentationURL: OLD } };
    expect(validateExchangeTerms(body, ALICE)).toMatchObject({ ok: false, code: 'INVALID_ODPS' });
    expect(validateExchangeTerms(body, ALICE, { documentationURL: OLD })).toMatchObject({ ok: true });
    expect(validateExchangeTerms(body, ALICE, { documentationURL: OTHER })).toMatchObject({ ok: false, code: 'INVALID_ODPS' });
  });
});

describe('an action\'s schemas', () => {
  it('stored before the limit are sent back with a new name; larger ones are refused', async () => {
    const at = new Date().toISOString();
    const big = (n: number) => ({ type: 'object', properties: { a: { description: 'x'.repeat(n) } } });
    await s.createAction({ id: 'my-action', providerGaii: ALICE, displayName: 'A', description: 'd', inputSchema: big(70_000), outputSchema: big(70_000), pricing: { tollMorsels: 0 }, tags: [], createdAt: at, updatedAt: at } as never);
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
    app.use(actionsRouter(config, s));
    const server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const put = async (body: object) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/actions/my-action`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, text: (await res.text()).slice(0, 400) };
    };
    try {
      const same = await put({ display_name: 'B', input_schema: big(70_000), output_schema: big(70_000) });
      expect(same.status, same.text).toBe(200);
      for (const body of [{ input_schema: big(70_001) }, { output_schema: big(70_001) }, { semantic: { '@type': 'Action', note: 'x'.repeat(70_000) } }]) {
        const r = await put(body);
        expect(r.status, r.text).toBe(400);
        expect(r.text).toMatch(new RegExp(`${Object.keys(body)[0]}.*64000`));
      }
      expect(await s.getAction('my-action', ALICE)).toMatchObject({ displayName: 'B', inputSchema: big(70_000) });
    } finally { await new Promise<void>(r => server.close(() => r())); }
  });
});

describe('an organism\'s bundle', () => {
  it('brings back every interest the organism had', async () => {
    const words = Array.from({ length: 80 }, (_, i) => `word ${i}`);
    const bundle = { aimeatOrganismExport: '1.0', organism: { name: 'Club', interests: [...words, 7] }, workspaces: [] };
    const r = await restoreOrganismFromFiles(s, config, {
      importerGaii: ALICE, importerOwner: 'alice', caller: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never,
      files: new Map([['organism.json', Buffer.from(JSON.stringify(bundle))]]),
    });
    expect((await s.getOrganism(r.organism_id))!.interests).toEqual(words);
  });
});
