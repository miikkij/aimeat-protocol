/**
 * @file test/unit/data-map-read-risk.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map of another person's app carries the same content risk field and warning as
 *   the plain memory read of its record, and a held map is not handed out (security review portion 72).
 *   The app's owner, a person in the browser and a reader with no sign-in read as before.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { dataMapRouter } from '../../src/routes/data-map.js';
import { registerDataMapTools } from '../../src/mcp/data-map.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { contentRiskTextOf, flushContentRisk } from '../../src/services/content/risk-intake.js';
import { markText } from '../../src/services/content/internal/risk-core.js';
import { DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import type { AppRecord } from '../../src/storage/interface.js';
import { ghii, INJECTION, makeRiskWorld, NODE, PHRASE, type RiskWorld } from '../helpers/content-risk-world.js';

const KEY = 'apps.shop.datamap';
const AT = '2026-12-26T10:00:00.000Z';
const MAP = {
  spec: DATA_MAP_SPEC, what: 'A shop.', usedFor: 'Selling.', form: 'one-person', arrangement: INJECTION, machinery: [], leaves: [],
  held: [], elsewhere: [], source: 'declared', at: AT,
};
type Auth = { sub: string; owner: string; roles: string[]; scopes: string[] };
const person = (name: string): Auth => ({ sub: name, owner: name, roles: ['owner'], scopes: [] });
const agent = (name: string): Auth => ({ sub: `claude#${ghii(name)}`, owner: name, roles: ['agent'], scopes: ['memory:read'] });

let w: RiskWorld;
let server: http.Server;
let base: string;
let auth: Auth | undefined;
beforeEach(async () => {
  w = await makeRiskWorld();
  await w.storage.createApp({
    ownerGaii: ghii('alice'), ownerName: 'alice', filename: 'shop.html', versionNumber: 1, manifest: { name: 'Shop' } as AppRecord['manifest'],
    mimeType: 'text/html', size: 10, data: Buffer.from('<html></html>'), createdAt: AT,
  } as AppRecord);
  await w.put(ghii('alice'), KEY, MAP, { visibility: 'public' });
  const app = express();
  app.use((req, _res, next) => { if (auth) req.auth = auth as never; next(); });
  app.use(dataMapRouter(w.config, w.storage));
  server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await flushContentRisk(); await new Promise(r => { server.close(r); }); w.close(); });

async function read(as: Auth | undefined): Promise<Record<string, any>> {
  auth = as;
  const res = await fetch(`${base}/v1/datamap/apps/alice/shop.html`);
  expect(res.status).toBe(200);
  return (await res.json() as { data: Record<string, any> }).data;
}
/** aimeat_datamap_get as the tool answers it. */
async function tool(as: Auth): Promise<Record<string, any>> {
  let run: ((args: { app: string }) => Promise<{ content: Array<{ text: string }> }>) | undefined;
  const mcp = { registerTool: (name: string, _def: unknown, handler: typeof run) => { if (name === 'aimeat_datamap_get') run = handler; } };
  registerDataMapTools(mcp as unknown as McpServer, w.storage, w.config, () => as.sub, () => as.scopes, () => callerFromAuth(as, NODE, w.storage));
  return JSON.parse((await run!({ app: 'alice/shop.html' })).content[0]!.text) as Record<string, any>;
}
const hold = async () => {
  await w.personRisk('alice', { on_intake: 'hold' });
  await markText(w.deps, { subject: { kind: 'memory', owner: ghii('alice'), key: KEY }, text: contentRiskTextOf(MAP), point: 'intake' });
};

describe('the map of another person\'s app', () => {
  it.each([['the HTTP route', read], ['the MCP tool', tool]])('comes to an AI with its risk field and a warning over %s', async (_name, ask) => {
    const out = await ask(agent('bob'));
    expect(out.data_map.arrangement).toBe(INJECTION);
    expect(out.content_risk).toMatchObject({ marked: true, use: 'prepare-only' });
    expect(out.content_risk_warning).toContain('Content risk');
  });

  it.each([['the HTTP route', read], ['the MCP tool', tool]])('is not handed to an AI while it is held, over %s', async (_name, ask) => {
    await hold();
    const out = await ask(agent('bob'));
    expect(out.data_map).toBeNull();
    expect(out.content_risk.held).toBeTruthy();
    expect(out).not.toHaveProperty('person_answer');
    expect(JSON.stringify(out)).not.toContain(PHRASE);
    expect(out.app).toBe('alice/shop.html');
  });

  it('reads as before for the owner, the owner\'s agent, a person in the browser and a reader with no sign-in', async () => {
    await hold();
    for (const as of [person('alice'), agent('alice'), person('bob'), undefined]) {
      const out = await read(as);
      expect(out.data_map.arrangement).toBe(INJECTION);
      expect(out.person_answer).toMatchObject({ stated: true });
      expect(out).not.toHaveProperty('content_risk');
      expect(out).not.toHaveProperty('content_risk_warning');
    }
  });

  it('has no field when nothing in it is marked, and none for an app with no map', async () => {
    await w.put(ghii('alice'), KEY, { ...MAP, arrangement: 'Memory.' }, { visibility: 'public', version: 2 });
    expect((await read(agent('bob'))).content_risk_warning).toBeUndefined();
    await w.storage.deleteMemory(ghii('alice'), KEY);
    const out = await read(agent('bob'));
    expect(out.data_map).toBeNull();
    expect(out).not.toHaveProperty('content_risk');
  });
});

describe('the answers for the apps an account has connected', () => {
  const HOLDS = 'the orders you place';
  const steward = (name: string): Auth => ({ ...agent(name), scopes: ['consent:manage'] });
  async function connected(as: Auth): Promise<Record<string, any>> {
    auth = as;
    const res = await fetch(`${base}/v1/datamap/connected`);
    expect(res.status).toBe(200);
    return (await res.json() as { data: Record<string, any> }).data;
  }
  beforeEach(async () => {
    await w.put(ghii('alice'), KEY, {
      ...MAP, held: [{ what: 'shop.orders', holds: HOLDS, where: 'owner-memory-private', owner: 'person', readers: 'owner-only' }],
    }, { visibility: 'public', version: 2 });
    for (const who of ['alice', 'bob']) {
      await w.storage.createAppGrant({
        grantId: `g-${who}`, app: 'alice/shop.html', appName: 'Shop', appOrigin: 'https://shop.node.test', owner: who, gaii: ghii(who),
        scopes: ['memory:read'], refreshTokenHash: null, createdAt: new Date().toISOString(), lastUsedAt: null, revoked: false,
      } as never);
    }
  });

  it('come to an AI with the map\'s risk field and a warning', async () => {
    const out = await connected(steward('bob'));
    expect(out.apps[0].answer.stored.lines[0]).toContain(HOLDS);
    expect(out.apps[0].content_risk).toMatchObject({ marked: true, use: 'prepare-only' });
    expect(out.content_risk_warning).toContain('Content risk');
  });

  it('say that the map is held, with no word of it, to an AI alone', async () => {
    await hold();
    const out = await connected(steward('bob'));
    expect(out.apps).toHaveLength(1);
    expect(out.apps[0]).toMatchObject({ app: 'alice/shop.html', answer: null });
    expect(out.apps[0].content_risk.held).toBeTruthy();
    expect(JSON.stringify(out)).not.toContain(HOLDS);
    for (const as of [person('bob'), person('alice'), steward('alice')]) {
      const seen = await connected(as);
      expect(seen.apps[0].answer.stored.lines[0]).toContain(HOLDS);
      expect(seen.apps[0]).not.toHaveProperty('content_risk');
      expect(seen).not.toHaveProperty('content_risk_warning');
    }
  });
});
