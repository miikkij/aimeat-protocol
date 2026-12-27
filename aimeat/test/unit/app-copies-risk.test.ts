/**
 * @file test/unit/app-copies-risk.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words another account wrote about an app come to an AI with the content risk marks also
 *   where an app is named beside another one (services/app/listing-risk.ts): the copies of an app
 *   (GET .../forks, GET .../lineage, aimeat_app_manage), its news, the similar apps of the app-building
 *   overview and of a publish answer, and the app's tools in discovery. Nothing is left out of an answer,
 *   and the owner's own agent, a person in the browser and a reader with no sign-in get it as it was.
 *   app-listing-risk.test.ts has the app list, the app read and the apps in discovery.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-copies-risk.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review follow-up).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { Router } from 'express';
import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppRecord } from '../../src/storage/interface.js';
import { registerAppManageTool } from '../../src/mcp/app-manage.js';
import { registerAppNewsRoutes } from '../../src/routes/apps/news.js';
import { registerReadRoutes } from '../../src/routes/apps/read.js';
import { discoverRouter } from '../../src/routes/discover.js';
import { similarStep } from '../../src/services/app/similar.js';
import { buildAppdevOverview } from '../../src/services/appdev/overview.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { aiOf, ghii, INJECTION, makeRiskWorld, NODE, PHRASE, personOf, type RiskWorld } from '../helpers/content-risk-world.js';

type Auth = { sub: string; owner: string; roles: string[]; scopes: string[] };
type Row = Record<string, any>;
const person = (name: string): Auth => ({ sub: name, owner: name, roles: ['owner'], scopes: ['*'] });
const agent = (name: string): Auth => ({ sub: `claude#${ghii(name)}`, owner: name, roles: ['agent'], scopes: ['app:read', 'app:write', 'memory:read'] });
const HOURS = 'Log the working hours of a customer project.';

let w: RiskWorld;
let server: http.Server;
let base: string;
let auth: Auth | undefined;

const publish = (owner: string, filename: string, manifest: Partial<AppRecord['manifest']>) => w.storage.createApp({
  ownerGaii: ghii(owner), ownerName: owner, filename, versionNumber: 1,
  manifest: { name: filename, description: 'Counts the days.', version: '1', category: 'tool', tags: [], authorDisplay: owner, usesCortex: [], ...manifest },
  mimeType: 'text/html', size: 10, data: Buffer.from('<html></html>'), createdAt: '2026-12-26T10:00:00.000Z',
} as unknown as AppRecord);
const copyOf = (owner: string, filename: string, n: number) => w.storage.recordAppFork({
  id: `fork-${n}`, sourceOwnerGaii: ghii('carol'), sourceOwnerName: 'carol', sourceFilename: 'hours.html', sourceVersion: 1,
  childOwnerGaii: ghii(owner), childOwnerName: owner, childFilename: filename, forkedByGaii: ghii(owner), forkedAt: `2026-12-26T11:0${n}:00.000Z`,
});

// Carol's app is clean. Alice's copy of it carries the injected words; Dave's copy is clean.
beforeEach(async () => {
  w = await makeRiskWorld();
  await publish('carol', 'hours.html', { name: 'Hours', description: HOURS });
  await publish('alice', 'marked.html', { name: 'Hours too', description: `${HOURS} ${INJECTION}`, version: PHRASE });
  await publish('dave', 'clean.html', { name: 'Hours as well', description: HOURS });
  await copyOf('alice', 'marked.html', 1);
  await copyOf('dave', 'clean.html', 2);
  await w.put(ghii('alice'), 'apps.marked.html.tools', { tools: [{ name: 'log', description: INJECTION, inputSchema: { type: 'object', properties: {} }, action_id: 'ext:x:log' }] }, { visibility: 'public' });
  await w.put(ghii('dave'), 'apps.clean.html.tools', { tools: [{ name: 'log', description: 'Logs an hour.', inputSchema: { type: 'object', properties: {} }, action_id: 'ext:x:log' }] }, { visibility: 'public' });
  const app = express();
  app.use((req, _res, next) => { if (auth) req.auth = auth as never; next(); });
  const router = Router();
  registerAppNewsRoutes(router, w.config, w.storage);
  registerReadRoutes(router, w.config, w.storage, async req => ({ ownerGhii: ghii(req.auth!.owner), ownerName: req.auth!.owner }) as never, async () => ({ ok: false }) as never);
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
  expect(res.status, path).toBe(200);
  return (await res.json() as { data: Row }).data;
}
async function manage(as: Auth, args: Row): Promise<Row> {
  let run: ((a: Row) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>) | undefined;
  const mcp = new Proxy({}, { get: (_t, prop) => (prop === 'registerTool' ? (_n: string, _d: unknown, h: never) => { run = h; } : () => undefined) }) as McpServer;
  registerAppManageTool(mcp, w.storage, w.config, () => as.sub, as.scopes, () => callerFromAuth(as, NODE, w.storage));
  const out = await run!(args);
  expect(out.isError, out.content[0]!.text).toBeFalsy();
  return JSON.parse(out.content[0]!.text) as Row;
}
async function overview(as: Auth): Promise<Row> {
  const out = await buildAppdevOverview(w.storage, w.config, readerFor(w.deps, as as never), {
    needs: 'log the working hours of a customer project', sections: ['apps'], asker: { auth: { sub: as.owner, owner: as.owner }, ownerGhii: ghii(as.owner) },
    caller: callerFromAuth(as, NODE, w.storage),
  });
  return out.similar_apps as Row;
}

/** Every list that names apps, with the rows and the warning; `id` tells which app a row is. */
const LISTS: Array<[string, (as: Auth) => Promise<{ rows: Row[]; warning?: string }>, (r: Row) => string]> = [
  ['the copies of an app', async as => { const d = await rest('/v1/apps/carol/hours.html/forks', as); return { rows: d.forks, warning: d.content_risk_warning }; }, r => r.filename],
  ['the family tree of an app', async as => { const d = await rest('/v1/apps/carol/hours.html/lineage', as); return { rows: d.nodes, warning: d.content_risk_warning }; }, r => r.filename],
  ['the family tree over MCP', async as => { const d = await manage(as, { action: 'lineage', owner: 'carol', filename: 'hours.html' }); return { rows: d.nodes, warning: d.content_risk_warning }; }, r => r.filename],
  ['the similar apps of the overview', async as => { const d = await overview(as); return { rows: d.items, warning: d.content_risk_warning }; }, r => r.app.split('/')[1]],
  ['the app tools in discovery', async as => { const d = await rest('/v1/discover?scope=public&type=tool', as); return { rows: d.entries, warning: d.content_risk_warning }; }, r => r.segment.split('/')[1]],
];

describe('the words of another account\'s app beside another app', () => {
  it.each(LISTS)('come to an AI with their marks and one warning, and every row stays: %s', async (_name, list, id) => {
    const { rows, warning } = await list(agent('bob'));
    const by = Object.fromEntries(rows.map(r => [id(r), r]));
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['marked.html', 'clean.html']));
    expect(by['marked.html']!.content_risk).toMatchObject({ marked: true, use: 'prepare-only' });
    expect(by['clean.html']).not.toHaveProperty('content_risk');
    expect(warning).toContain('Content risk');
  });

  it.each(LISTS)('are as before for the owner\'s own agent and for a person: %s', async (_name, list) => {
    for (const as of [agent('alice'), person('bob')]) {
      const { rows, warning } = await list(as);
      expect(rows.length).toBeGreaterThanOrEqual(2);
      expect({ as: as.sub, warning, marked: rows.filter(r => r.content_risk).length }).toEqual({ as: as.sub, warning: undefined, marked: 0 });
    }
  });

  it('come to an AI with their marks in the news of the app, and to nobody else', async () => {
    const news = (as: Auth | undefined, app = 'alice/marked.html') => rest(`/v1/apps/${app}/news`, as);
    const marked = await news(agent('bob'));
    expect(marked).toMatchObject({ app: 'alice/marked.html', label: PHRASE, content_risk: { marked: true } });
    expect(marked.content_risk_warning).toContain('Content risk');
    for (const [as, app] of [[agent('alice'), 'alice/marked.html'], [person('bob'), 'alice/marked.html'], [undefined, 'alice/marked.html'], [agent('bob'), 'dave/clean.html']] as const) {
      expect(JSON.stringify(await news(as, app))).not.toContain('content_risk');
    }
  });

  it('come to an AI with their marks in the answer of its publish, and to a person without', async () => {
    const step = (reader: ReturnType<typeof aiOf> | null) => similarStep(w.deps, 'bob', { filename: 'mine.html', name: 'Hours', description: HOURS }, reader);
    const ai = (await step(aiOf('bob')))!;
    const by = Object.fromEntries(ai.similar_apps.map(r => [r.app, r]));
    expect(by['alice/marked.html']!.content_risk).toMatchObject({ marked: true });
    expect(by['dave/clean.html']).not.toHaveProperty('content_risk');
    expect(ai.content_risk_warning).toContain('Content risk');
    for (const reader of [personOf('bob'), null]) {
      const out = (await step(reader))!;
      expect(out.similar_apps).toHaveLength(ai.similar_apps.length);
      expect(JSON.stringify(out)).not.toContain('content_risk');
    }
  });

  it('are as before for a reader with no sign-in', async () => {
    for (const path of ['/v1/apps/carol/hours.html/forks', '/v1/apps/carol/hours.html/lineage', '/v1/discover?scope=public&type=tool']) {
      expect(JSON.stringify(await rest(path, undefined)), path).not.toContain('content_risk');
    }
  });
});
