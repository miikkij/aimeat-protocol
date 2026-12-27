/**
 * @file test/unit/app-ui-closed-while-moved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page layout and the data map of an app that is closed while it moves to another owner:
 *   neither record is public under the new owner. An app that stays open keeps both public.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-ui-closed-while-moved.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review U4, decision 8).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Router } from 'express';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { appsRouter } from '../../src/routes/apps.js';
import { appUiRouter } from '../../src/routes/app-ui.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { appDataMapId } from '../../src/services/app-record/app-ref.js';
import { moveApp } from '../../src/services/app/transfer/service.js';
import { appDataMapKey } from '../../src/services/data-map-record/data-map-types.js';
import type { AppRecord, MemoryRecord } from '../../src/storage/interface.js';

const NODE = 'aimeat-layout-moved';
const ALICE = `alice@${NODE}`;
const DAVE = `dave@${NODE}`;
const AT = '2026-12-27T10:00:00.000Z';
const FILE = 'shop.html';
const KEYS = [`atelier.mosaic.${FILE}`, appDataMapKey(appDataMapId(FILE))];
type Who = Record<string, unknown> | null;
const alice: Who = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const olga: Who = { sub: 'olga', owner: 'olga', roles: ['owner', 'operator'], scopes: [] };

let node: AiUnitNode;
let auth: Who;
async function call(as: Who, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
  auth = as;
  const res = await fetch(`${node.base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, text: await res.text() };
}
/** What a caller with no session reads from the two records of the app under its new owner. */
const asStranger = async (): Promise<number[]> => {
  const out: number[] = [];
  for (const key of KEYS) out.push((await call(null, 'GET', `/v1/memory/${encodeURIComponent(DAVE)}/${encodeURIComponent(key)}`)).status);
  return out;
};
const move = async (): Promise<void> => {
  const app = await node.storage.getAppIdentityByApp(ALICE, FILE);
  await moveApp({ storage: node.storage, config: node.config }, app!, { ownerGhii: DAVE, ownerName: 'dave' }, { domains: 'remove', opening: 'end', formerOwner: 'none' }, DAVE);
};

beforeEach(async () => {
  node = await aiUnitNode({
    nodeId: NODE, settings: null, config: { aiProvenance: false } as never,
    routers: (config, storage) => {
      const signIn = Router();
      signIn.use((req, _res, next) => { req.auth = (auth ?? undefined) as never; next(); });
      return [signIn, appUiRouter(config, storage), appsRouter(config, storage, new Map()), memoryRouter(config, storage)];
    },
  });
  for (const name of ['dave', 'olga']) {
    await node.storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: name === 'olga' ? ['owner', 'operator'] : ['owner'], createdAt: AT } as never);
  }
  await node.storage.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: FILE, versionNumber: 1, manifest: { name: FILE } as AppRecord['manifest'],
    mimeType: 'text/html', size: 60, data: Buffer.from('<!DOCTYPE html><html><head></head><body>THE SHOP</body></html>'), createdAt: AT,
  } as AppRecord);
  const put = await call(alice, 'PUT', `/v1/apps/alice/${FILE}/ui`, { layout: { v: 1, look: 'vivid', blocks: [{ id: 'top', component: 'hero', props: { title: 'Spring sale' } }] } });
  expect(put.status).toBe(200);
  await node.storage.setMemory({ key: KEYS[1]!, ownerGaii: ALICE, value: { spec: 'aimeat.datamap/2', what: 'A shop' }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as MemoryRecord);
});
afterEach(() => node.close());

/** The recipient's accept lands right after the storage write that closes the app. */
function moveAfter(method: 'setAppAccess' | 'setAppOperatorHidden'): void {
  const s = node.storage as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const real = s[method]!.bind(node.storage);
  s[method] = async (...args) => {
    const out = await real(...args);
    s[method] = real;
    await move();
    return out;
  };
}

describe('an app that is closed while it moves to another owner', () => {
  it.each([
    ['its owner keeps it to themselves', 'setAppAccess', () => call(alice, 'PATCH', `/v1/apps/${FILE}`, { open_to: 'owner' })],
    ['the operator hides it', 'setAppOperatorHidden', () => call(olga, 'POST', `/v1/admin/apps/alice/${FILE}/moderate`, { hidden: true, reason: 'x' })],
  ] as const)('%s: a stranger reads neither its layout nor its data map from the records', async (_name, method, close) => {
    moveAfter(method);
    const closed = await close();
    const app = await node.storage.getApp(DAVE, FILE);
    expect([closed.status, !!(app?.operatorHidden || app?.access)]).toEqual([200, true]);
    expect(await asStranger()).toEqual([404, 404]);
    for (const key of KEYS) expect((await node.storage.getMemory(DAVE, key))?.visibility, `${key} moved, and is private`).toBe('private');
  });

  it('an open app that moves keeps both public', async () => {
    await move();
    expect(await asStranger()).toEqual([200, 200]);
  });
});
