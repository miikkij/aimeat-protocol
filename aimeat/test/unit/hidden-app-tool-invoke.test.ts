/**
 * @file test/unit/hidden-app-tool-invoke.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools of an app the operator hid, called over POST .../webmcp/tools/:tool and with
 *   aimeat_app_tool_invoke (security review portion 62, F-6f5f7b3ddc). A caller who holds nothing for
 *   the app gets the answer of an app with no public manifest: no price, no tool fields, no run. The
 *   usage cases: a caller with a contract for the tool, a member of the app, the app's own account and
 *   the operator get the answer they got before the hide, and so does everybody on an app that is not
 *   hidden. The real router and tool over the real SQLite store.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hidden-app-tool-invoke.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { webmcpRouter } from '../../src/routes/webmcp.js';
import { registerExchangeRunTools } from '../../src/mcp/exchange-run.js';
import { createEntitlement } from '../../src/services/metered/entitlements.js';
import { putMember } from '../../src/services/app-members/members.js';

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
const HIDDEN = 'club.html', OPEN = 'shop.html';
const ghii = (name: string) => `${name}@${config.nodeId}`;

type Who = { sub: string; owner: string; roles: string[]; scopes: string[] } | null;
const person = (name: string, ...more: string[]): Who => ({ sub: name, owner: name, roles: ['owner', ...more], scopes: [] });
const agentOf = (name: string): Who => ({ sub: `claude#${ghii(name)}`, owner: name, roles: ['agent'], scopes: ['exchange:write'] });

/** What the REST invoke answers: the status and the refusal code. */
async function rest(who: Who, file: string, tool: string, input: unknown = { q: 'x' }): Promise<{ answer: string; text: string }> {
  const res = await fetch(`${base}/v1/apps/alice/${file}/webmcp/tools/${tool}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(who ? { 'x-auth': JSON.stringify(who) } : {}) }, body: JSON.stringify({ input }) });
  const text = await res.text();
  return { answer: `${res.status} ${(JSON.parse(text) as { error?: { code: string } }).error?.code ?? 'ok'}`, text };
}

/** The refusal code aimeat_app_tool_invoke answers an agent of `name`. */
async function mcp(name: string, file: string, tool: string, input: unknown = { q: 'x' }): Promise<{ answer: string; text: string }> {
  const tools = new Map<string, (args: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>>();
  const fake = { registerTool: (n: string, _spec: unknown, run: never) => { tools.set(n, run); } };
  registerExchangeRunTools(fake as never, storage, config, () => `claude#${ghii(name)}`, () => undefined, ['exchange:write']);
  const out = await tools.get('aimeat_app_tool_invoke')!({ owner: 'alice', app: file, tool, input });
  const text = out.content[0].text;
  return { answer: out.isError ? text.split(':')[0] : 'ok', text };
}

beforeAll(async () => {
  config = { ...loadConfig().config, commerceEnabled: true };
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  for (const n of ['alice', 'bob', 'carol', 'dave', 'erin']) {
    await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: n === 'erin' ? ['owner', 'operator'] : ['owner'], createdAt: now } as never);
    await storage.createGHII({ username: n, nodeId: config.nodeId, ghii: ghii(n), displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now } as never);
  }
  const schema = { type: 'object', properties: { q: { type: 'string' } }, required: ['q'], additionalProperties: false };
  for (const file of [HIDDEN, OPEN]) {
    await storage.createApp({
      ownerGaii: ghii('alice'), ownerName: 'alice', filename: file, versionNumber: 1, manifest: { name: file, version: '1' }, mimeType: 'text/html', size: 4,
      data: Buffer.from('<p>x'), createdAt: now, ...(file === HIDDEN ? { operatorHidden: true, operatorHiddenBy: 'erin', operatorHiddenAt: now } : {}),
    } as never);
    await storage.setMemory({ key: `apps.${file}.tools`, ownerGaii: ghii('alice'), visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: { version: 1, tools: [
        { name: 'brief', description: 'a brief', inputSchema: schema, outputSchema: schema, priceMoney: { amount: 2_000_000, currency: 'EUR' } },
        { name: 'free', description: 'free of charge', inputSchema: schema, outputSchema: schema, action_id: 'ext:alice/none:run' },
      ] } } as never);
    // bob bought the priced tool; dave is a member of the app.
    await createEntitlement(storage, { consumerGaii: ghii('bob'), providerGhii: ghii('alice'), ext: `apptool:alice/${file}`, action: 'brief', unit: 'money', currency: 'EUR',
      pricePerCall: 100, capUnits: null, tollMorsels: 0, rakePercent: 0, contractRef: 'c', createdBy: 'bob' });
    await putMember(storage, { appId: `alice/${file}`, account: 'dave', role: 'member', approvedBy: 'alice' });
  }
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const h = req.headers['x-auth']; if (h) req.auth = JSON.parse(String(h)) as never; next(); });
  app.use(webmcpRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); });

describe('an app the operator hid answers its tools as an app with no public manifest', () => {
  it('over HTTP: nobody signed in, a person and an agent with nothing for the app, on every tool name and input', async () => {
    for (const who of [null, person('carol'), agentOf('carol')]) {
      for (const [tool, input] of [['brief', { q: 'x' }], ['free', { q: 'x' }], ['brief', { wrong: 1 }], ['nosuch', { q: 'x' }]] as const) {
        const got = await rest(who, HIDDEN, tool, input);
        expect(got.answer).toBe('404 APP_TOOLS_NOT_FOUND');
        expect(got.text).not.toContain('2000000');
      }
    }
    // The same words as an app that publishes nothing, so the answer does not say the app is there.
    const missing = await rest(person('carol'), 'none.html', 'brief');
    expect(missing.answer).toBe('404 APP_TOOLS_NOT_FOUND');
    const hidden = JSON.parse((await rest(person('carol'), HIDDEN, 'brief')).text) as { error: { message: string } };
    expect(hidden.error.message).toBe((JSON.parse(missing.text) as { error: { message: string } }).error.message.replace('none.html', HIDDEN));
  });

  it('with the MCP tool: an agent whose owner holds nothing for the app', async () => {
    for (const [tool, input] of [['brief', { q: 'x' }], ['free', { q: 'x' }], ['brief', { wrong: 1 }], ['nosuch', { q: 'x' }]] as const) {
      const got = await mcp('carol', HIDDEN, tool, input);
      expect(got.answer).toBe('APP_TOOLS_NOT_FOUND');
      // The hint names what else alice publishes, and not the hidden app.
      expect(got.text).toContain('shop');
    }
  });
});

describe('usage: what a caller holds, and every other app, is answered as before', () => {
  it('a contract holder, a member, the app\'s own account and the operator are not refused by the hide', async () => {
    const callers: Array<[Who, string]> = [[person('bob'), 'brief'], [agentOf('bob'), 'brief'], [person('dave'), 'free'], [person('dave'), 'brief'],
      [person('alice'), 'brief'], [agentOf('alice'), 'free'], [person('erin', 'operator'), 'brief']];
    for (const [who, tool] of callers) {
      const hidden = await rest(who, HIDDEN, tool);
      expect(hidden.answer).not.toBe('404 APP_TOOLS_NOT_FOUND');
      expect(hidden.answer).toBe((await rest(who, OPEN, tool)).answer);
    }
    for (const [name, tool] of [['bob', 'brief'], ['dave', 'free'], ['alice', 'free']] as const) {
      const hidden = await mcp(name, HIDDEN, tool);
      expect(hidden.answer).not.toBe('APP_TOOLS_NOT_FOUND');
      expect(hidden.answer).toBe((await mcp(name, OPEN, tool)).answer);
    }
  });

  it('an app that is not hidden shows its price, checks its input and offers its free tool', async () => {
    expect((await rest(null, OPEN, 'brief')).answer).toBe('402 PAYMENT_REQUIRED');
    expect((await rest(person('carol'), OPEN, 'brief', { wrong: 1 })).answer).toBe('400 INVALID_INPUT');
    expect((await rest(person('carol'), OPEN, 'free')).answer).toBe('404 CAPABILITY_NOT_FOUND');
    expect((await mcp('carol', OPEN, 'brief')).answer).toBe('NO_CONTRACT');
  });
});
