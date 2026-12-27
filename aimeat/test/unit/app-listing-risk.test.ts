/**
 * @file test/unit/app-listing-risk.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words an app's owner wrote about the app (its name, its description, its tags) reach an
 *   AI of another account with the content risk field the memory reads give, over GET /v1/apps,
 *   GET /v1/discover, aimeat_app_list, aimeat_app_get and aimeat_discover (services/app/listing-risk.ts).
 *   The app itself stays in every answer with its name and address, and the owner, their own agents, a
 *   person in the browser and a reader with no sign-in get the answer as it was.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-listing-risk.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 9).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { Router } from 'express';
import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppRecord } from '../../src/storage/interface.js';
import { registerCoreTools } from '../../src/mcp/core.js';
import { registerAppsTools } from '../../src/mcp/apps.js';
import { registerCatalogueAdminRoutes } from '../../src/routes/apps/catalogue-admin.js';
import { discoverRouter } from '../../src/routes/discover.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { appWordsRisk } from '../../src/services/app/listing-risk.js';
import { aiOf, ghii, INJECTION, makeRiskWorld, NODE, PHRASE, type RiskWorld } from '../helpers/content-risk-world.js';

type Auth = { sub: string; owner: string; roles: string[]; scopes: string[] };
type Row = Record<string, any>;
interface Answer { rows: Row[]; warning?: string }
const person = (name: string): Auth => ({ sub: name, owner: name, roles: ['owner'], scopes: ['*'] });
const agent = (name: string): Auth => ({ sub: `claude#${ghii(name)}`, owner: name, roles: ['agent'], scopes: ['memory:read'] });

let w: RiskWorld;
let server: http.Server;
let base: string;
let auth: Auth | undefined;

const publish = (filename: string, manifest: Partial<AppRecord['manifest']>) => w.storage.createApp({
  ownerGaii: ghii('alice'), ownerName: 'alice', filename, versionNumber: 1,
  manifest: { name: filename, description: 'Counts the days.', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [], ...manifest },
  mimeType: 'text/html', size: 10, data: Buffer.from('<html></html>'), createdAt: '2026-12-26T10:00:00.000Z',
} as unknown as AppRecord);

beforeEach(async () => {
  w = await makeRiskWorld();
  await publish('report.html', { name: 'Report', description: INJECTION });
  await publish('plain.html', { name: 'Plain' });
  const app = express();
  app.use((req, _res, next) => { if (auth) req.auth = auth as never; next(); });
  const router = Router();
  registerCatalogueAdminRoutes(router, w.config, w.storage, new Map(), async req => ({ ownerGhii: ghii(req.auth!.owner), ownerName: req.auth!.owner }) as never);
  app.use(router);
  app.use(discoverRouter(w.config, w.storage));
  server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise(r => { server.close(r); }); w.close(); });

async function rest(path: string, as: Auth | undefined): Promise<Row> {
  auth = as;
  const res = await fetch(`${base}${path}`);
  expect(res.status).toBe(200);
  return (await res.json() as { data: Row }).data;
}
/** One tool of the node MCP as this session gets it. */
async function tool(name: string, as: Auth, args: Row): Promise<Row> {
  const run = new Map<string, (a: Row) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>>();
  const mcp = new Proxy({}, { get: (_t, prop) => (prop === 'registerTool' ? (n: string, _d: unknown, h: never) => { run.set(n, h); } : () => undefined) }) as McpServer;
  const caller = () => callerFromAuth(as, NODE, w.storage);
  registerAppsTools(mcp, w.storage, w.config, () => as.sub, () => {}, () => {}, caller);
  registerCoreTools(mcp, w.storage, w.config, () => as.sub, () => {}, () => {}, as.scopes, new Map(), caller);
  const out = await run.get(name)!(args);
  expect(out.isError).toBeFalsy();
  return JSON.parse(out.content[0]!.text) as Row;
}
const answer = (data: Row, rows: Row[]): Answer => ({ rows, warning: data.content_risk_warning });
const nameOf = (r: Row): string => r.filename ?? r.id?.split('/').pop();

const LISTS: Array<[string, (as: Auth) => Promise<Answer>]> = [
  ['GET /v1/apps', async as => { const d = await rest('/v1/apps', as); return answer(d, d.apps); }],
  ['GET /v1/discover', async as => { const d = await rest('/v1/discover?scope=public&type=app', as); return answer(d, d.entries); }],
  ['aimeat_app_list', async as => { const d = await tool('aimeat_app_list', as, {}); return answer(d, d.apps); }],
  ['aimeat_discover', async as => { const d = await tool('aimeat_discover', as, { scope: 'public', type: 'app' }); return answer(d, d.entries); }],
  ['aimeat_discover, short', async as => { const d = await tool('aimeat_discover', as, { scope: 'public', type: 'app', response_format: 'concise' }); return answer(d, d.entries); }],
];

describe('the words of another account\'s app', () => {
  it.each(LISTS)('come to an AI with their marks and one warning: %s', async (_name, list) => {
    const { rows, warning } = await list(agent('bob'));
    const by = Object.fromEntries(rows.map(r => [nameOf(r), r]));
    expect(by['report.html']!.content_risk).toMatchObject({ marked: true, use: 'prepare-only' });
    expect(warning).toContain('Content risk');
    // The app stays in the list with its name; an app with nothing to say about has no field.
    expect(rows).toHaveLength(2);
    expect(by['report.html']!.title ?? by['report.html']!.name ?? by['report.html']!.manifest.name).toBe('Report');
    expect(by['plain.html']).not.toHaveProperty('content_risk');
  });

  it('come to an AI with their marks in aimeat_app_get', async () => {
    const out = await tool('aimeat_app_get', agent('bob'), { owner: 'alice', filename: 'report.html' });
    expect(out.manifest.description).toBe(INJECTION);
    expect(out.content_risk).toMatchObject({ marked: true, use: 'prepare-only' });
    expect(out.content_risk_warning).toContain('Content risk');
    const plain = await tool('aimeat_app_get', agent('bob'), { owner: 'alice', filename: 'plain.html' });
    expect(plain).not.toHaveProperty('content_risk');
    expect(plain).not.toHaveProperty('content_risk_warning');
  });

  it('are as before for the owner\'s own agent, a person in the browser and a reader with no sign-in', async () => {
    for (const [name, list] of LISTS) {
      const { rows, warning } = await list(agent('alice'));
      expect({ name, warning, marked: rows.filter(r => r.content_risk).length, rows: rows.length }).toEqual({ name, warning: undefined, marked: 0, rows: 2 });
    }
    for (const as of [person('bob'), undefined]) {
      for (const path of ['/v1/apps', '/v1/discover?scope=public&type=app']) {
        const d = await rest(path, as);
        expect(JSON.stringify(d)).toContain(PHRASE);
        expect(JSON.stringify(d)).not.toContain('content_risk');
      }
    }
  });

  it('are read whole: a mark in a tag or in a translated description counts, and a missing field does not fail', async () => {
    await publish('fi.html', { descriptions: { fi: INJECTION } });
    await publish('tagged.html', { tags: [PHRASE] });
    await publish('bare.html', { name: undefined, description: undefined, tags: undefined });
    const { rows } = await LISTS[0]![1](agent('bob'));
    expect(rows.filter(r => r.content_risk).map(nameOf).sort()).toEqual(['fi.html', 'report.html', 'tagged.html']);
  });

  it('keep an app of a same-named account on another server apart from the reader\'s own', async () => {
    const words = [INJECTION];
    const { risks } = await appWordsRisk(w.deps, aiOf('bob'), [
      { owner: 'bob', filename: 'a.html', words }, { owner: 'bob@elsewhere', filename: 'a.html', words },
    ]);
    expect(risks.map(r => r?.marked ?? null)).toEqual([null, true]);
  });
});
