/**
 * @file test/unit/app-ref-operator-routes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A static route under a prefix the app-name middleware rewrites answers whatever an account
 *   calls itself and its app, on the real operator routes over SQLite. Kept: every other request that names
 *   that account's app without `.html` still reaches the app.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-ref-operator-routes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import express, { Router } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerCatalogueAdminRoutes } from '../../src/routes/apps/catalogue-admin.js';
import { appRefPathMiddleware, APP_OWNER_FILENAME_PATHS, RESERVED_APP_OWNER_SEGMENTS, STATIC_APP_ROUTES } from '../../src/middleware/app-ref-path.js';

const NODE = 'ref-unit-node';
const DECODE = '/v1/admin/apps/watermark/decode';
let storage: Storage;
let server: http.Server;
let base = '';

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const at = new Date().toISOString();
  for (const [name, roles] of [['watermark', ['owner']], ['carol', ['owner', 'operator']]] as const) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
  }
  for (const filename of ['decode.html', 'notes.html']) {
    await storage.createApp({
      ownerGaii: `watermark@${NODE}`, ownerName: 'watermark', filename, versionNumber: 1,
      manifest: { name: filename, description: 'x', version: '1', category: 'tool', tags: [], authorDisplay: 'watermark', usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: at,
    } as never);
  }
  const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = { sub: 'carol', owner: 'carol', roles: ['owner', 'operator'], scopes: ['*'] } as never; next(); });
  app.use(appRefPathMiddleware(storage));
  const router = Router();
  registerCatalogueAdminRoutes(router, config, storage, new Map(), async req => ({ ownerGhii: `${req.auth!.owner}@${NODE}`, ownerName: req.auth!.owner }) as never);
  // Every other request shows the path the routes see.
  router.use((req, res) => { res.status(299).json({ path: req.path }); });
  app.use(router);
  server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise(r => { server.close(r); }); });

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() as { path?: string; error?: { code: string } } };
};

describe('an account named as a static operator route', () => {
  it('does not take the watermark decoding from the operator', async () => {
    for (const path of [DECODE, `${DECODE}/`, '/v1/admin/apps/Watermark/decode']) {
      expect(await call('POST', path, { token: 'x' })).toMatchObject({ status: 422, body: { error: { code: 'UNDECODABLE' } } });
    }
  });

  it('kept: the operator still hides that very app by its name without .html', async () => {
    expect((await call('POST', `${DECODE}/moderate`, { hidden: true, reason: 'test' })).status).toBe(200);
    expect((await storage.getAppByOwnerName('watermark', 'decode.html'))?.operatorHidden).toBe(true);
  });

  it('kept: the account\'s other apps and its public addresses resolve as every account\'s do', async () => {
    expect((await call('GET', '/v1/apps/watermark/decode')).body.path).toBe('/v1/apps/watermark/decode.html');
    expect((await call('POST', '/v1/admin/apps/watermark/notes/moderate', { hidden: true, reason: 'test' })).status).toBe(200);
    expect((await storage.getAppByOwnerName('watermark', 'notes.html'))?.operatorHidden).toBe(true);
  });
});

describe('the list of static routes', () => {
  /** Every `method path` declared under src/routes. */
  const declared = (): string[] => {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts')) for (const m of readFileSync(p, 'utf8').matchAll(/router\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g)) out.push(`${m[1]!.toUpperCase()} ${m[2]}`);
      }
    };
    walk('src/routes');
    return out;
  };

  it('holds every route with two static segments where the other routes have an owner and a filename', () => {
    const missing = declared().filter(route => {
      const path = route.slice(route.indexOf(' ') + 1);
      const prefix = APP_OWNER_FILENAME_PATHS.find(p => path.startsWith(p));
      const [owner, name] = prefix ? path.slice(prefix.length).split('/') : [];
      if (!owner || !name || owner.startsWith(':') || name.startsWith(':')) return false;
      return !(prefix === '/v1/apps/' && RESERVED_APP_OWNER_SEGMENTS.has(owner)) && !STATIC_APP_ROUTES.has(route);
    });
    expect(missing).toEqual([]);
  });
});
