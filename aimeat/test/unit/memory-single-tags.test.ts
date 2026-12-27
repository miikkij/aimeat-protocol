/**
 * @file test/unit/memory-single-tags.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tags of one write have one limit whichever way the request comes: POST, PUT and PATCH on
 *   /v1/memory and aimeat_memory_write, whole value and patch (utils/memory-tags.ts). A record that already
 *   has more tags is saved again with the tags it has, and not with other ones.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-single-tags.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review follow-up).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../src/services/content/risk-read.js';
import { registerCoreTools } from '../../src/mcp/core.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { ghii, makeRiskWorld, NODE, type RiskWorld } from '../helpers/content-risk-world.js';

const ALICE = ghii('alice');
const AGENT = { sub: `claude#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write', 'memory:write-as-owner'] };
const many = (n: number): string[] => Array.from({ length: n }, (_, i) => `t${i}`);
const LIMIT = /20 tags.*64 characters/;

let w: RiskWorld;
let server: http.Server;
let base: string;

beforeEach(async () => {
  w = await makeRiskWorld();
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
  app.use(memoryRouter(w.config, w.storage));
  server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise(r => { server.close(r); }); w.close(); });

type Out = { ok: boolean; text: string };
const rest = async (method: string, path: string, body: unknown): Promise<Out> => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  if (res.status >= 400) expect(res.status, text).toBe(400);
  return { ok: res.status < 300, text };
};
const mcpWrite = async (args: Record<string, unknown>): Promise<Out> => {
  const run = new Map<string, (a: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>>();
  const mcp = new Proxy({}, { get: (_t, prop) => (prop === 'registerTool' ? (n: string, _d: unknown, h: never) => { run.set(n, h); } : () => undefined) }) as McpServer;
  registerCoreTools(mcp, w.storage, w.config, () => AGENT.sub, () => {}, () => {}, AGENT.scopes, new Map(), () => callerFromAuth(AGENT, NODE, w.storage));
  const out = await run.get('aimeat_memory_write')!({ owner_scope: true, ...args });
  return { ok: !out.isError, text: out.content.map(c => c.text).join('\n') };
};
const stored = (key: string) => w.storage.getMemory(ALICE, key);

/** One write of `{ n }` with these tags, the way each request form sends it. */
const WAYS: Array<[string, (key: string, n: number, tags: unknown) => Promise<Out>]> = [
  ['POST /v1/memory', (key, n, tags) => rest('POST', '/v1/memory', { key, value: { n }, tags })],
  ['PUT /v1/memory/:key', async (key, n, tags) => rest('PUT', `/v1/memory/${key}`, { value: { n }, tags, version: (await stored(key))!.version })],
  ['PATCH /v1/memory/:key', (key, n, tags) => rest('PATCH', `/v1/memory/${key}`, { patch: { n }, tags })],
  ['aimeat_memory_write', (key, n, tags) => mcpWrite({ key, value: { n }, tags })],
  ['aimeat_memory_write with a patch', (key, n, tags) => mcpWrite({ key, patch: { n }, tags })],
];

describe.each(WAYS)('the tags of one write: %s', (_name, write) => {
  it('over the limit are refused with the limit in the answer, and the record stays as it was', async () => {
    await w.put(ALICE, 'garden.plan', { n: 1 }, { tags: ['kept'] });
    for (const tags of [many(21), ['x'.repeat(65)]]) {
      const out = await write('garden.plan', 2, tags);
      expect(out.ok, out.text).toBe(false);
      expect(out.text).toMatch(LIMIT);
    }
    expect(await stored('garden.plan')).toMatchObject({ value: { n: 1 }, tags: ['kept'], version: 1 });
  });

  it('use kept: a list at the limit is stored, and so are the tags a record has from before it', async () => {
    const at = many(19).concat('x'.repeat(64));
    await w.put(ALICE, 'garden.plan', { n: 1 });
    expect(await write('garden.plan', 2, at)).toMatchObject({ ok: true });
    expect(await stored('garden.plan')).toMatchObject({ value: { n: 2 }, tags: at });

    const old = many(30).concat('y'.repeat(90));
    await w.put(ALICE, 'garden.old', { n: 1 }, { tags: old });
    const same = await write('garden.old', 2, old);
    expect(same.ok, same.text).toBe(true);
    expect(await stored('garden.old')).toMatchObject({ value: { n: 2 }, tags: old });
    // One more tag is a new list, and fewer within the limit is a new list too.
    expect((await write('garden.old', 3, [...old, 'more'])).ok).toBe(false);
    expect((await write('garden.old', 3, many(3))).ok).toBe(true);
    expect(await stored('garden.old')).toMatchObject({ value: { n: 3 }, tags: many(3) });
  });

  it('a removal mark the record does not have is stored in its narrow form, and one it has stays', async () => {
    await w.put(ALICE, 'garden.plan', { n: 1 }, { tags: ['kept'] });
    expect(await write('garden.plan', 2, ['kept', 'app-removed:public'])).toMatchObject({ ok: true });
    expect(await stored('garden.plan')).toMatchObject({ value: { n: 2 }, tags: ['kept', 'app-removed:owner'] });

    await w.put(ALICE, 'garden.old', { n: 1 }, { tags: ['app-removed:public'] });
    expect(await write('garden.old', 2, ['app-removed:public', 'more'])).toMatchObject({ ok: true });
    expect(await stored('garden.old')).toMatchObject({ value: { n: 2 }, tags: ['app-removed:public', 'more'] });
    // A request cannot take it off, and it does not count in the 20.
    expect(await write('garden.old', 3, many(20))).toMatchObject({ ok: true });
    expect(await stored('garden.old')).toMatchObject({ value: { n: 3 }, tags: [...many(20), 'app-removed:public'] });
    expect(await write('garden.old', 4, [])).toMatchObject({ ok: true });
    expect(await stored('garden.old')).toMatchObject({ value: { n: 4 }, tags: ['app-removed:public'] });
  });

  it('use kept: a write that names no tags leaves the ones the record has', async () => {
    const old = many(30);
    await w.put(ALICE, 'garden.old', { n: 1 }, { tags: old });
    const out = await write('garden.old', 2, undefined);
    expect(out.ok, out.text).toBe(true);
    expect(await stored('garden.old')).toMatchObject({ value: { n: 2 }, tags: old });
  });
});
