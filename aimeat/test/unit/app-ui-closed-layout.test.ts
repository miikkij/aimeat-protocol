/**
 * @file test/unit/app-ui-closed-layout.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads the page layout of a closed app (security review U4, decision 8): the app's page
 *   carries it, so everybody the app opens for sees the page as its owner arranged it, and the address of the
 *   layout and the memory record behind it give it to nobody else. An open app's page and layout are as before.
 * @structure the served page · the address · the record · the once-only step
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-ui-closed-layout.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Router } from 'express';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { appsRouter } from '../../src/routes/apps.js';
import { appUiRouter } from '../../src/routes/app-ui.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { closeLayoutsOfClosedAppsOnce } from '../../src/services/app-ui/close-layouts-once.js';
import type { AppRecord, Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-layout-closed';
const ALICE = `alice@${NODE}`;
const AT = '2026-12-27T10:00:00.000Z';
const FILE = 'shop.html';
const KEY = `atelier.mosaic.${FILE}`;
const layout = (title: string) => ({ v: 1, look: 'vivid', blocks: [{ id: 'top', component: 'hero', props: { title } }] });

type Who = Record<string, unknown> | null;
const person = (name: string, ...more: string[]): Who => ({ sub: name, owner: name, roles: ['owner', ...more], scopes: [] });
const alice = person('alice');
const dave = person('dave');
const olga = person('olga', 'operator');
const alicesAgent: Who = { sub: `claude#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['memory:read'] };
const anothersApp: Who = { sub: 'alice', owner: 'alice', roles: ['app'], scopes: ['memory:read'], app: 'dave/tool.html' };

let node: AiUnitNode;
let auth: Who;

async function call(as: Who, method: string, path: string, body?: unknown): Promise<{ status: number; text: string; body: Record<string, any> }> {
  auth = as;
  const res = await fetch(`${node.base}${path}`, { method, redirect: 'manual', headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, text, body: (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : {} };
}
const newApp = (filename = FILE) => node.storage.createApp({
  ownerGaii: ALICE, ownerName: 'alice', filename, versionNumber: 1, manifest: { name: filename } as AppRecord['manifest'],
  mimeType: 'text/html', size: 60, data: Buffer.from('<!DOCTYPE html><html><head></head><body>THE SHOP</body></html>'), createdAt: AT,
} as AppRecord);
const put = (title: string, as: Who = alice) => call(as, 'PUT', `/v1/apps/alice/${FILE}/ui`, { layout: layout(title) });
const ask = (as: Who) => call(as, 'GET', `/v1/apps/alice/${FILE}/ui?catalogue=none`);
const record = async (key = KEY) => node.storage.getMemory(ALICE, key);
const setting = async (body: Record<string, unknown>) => {
  const r = await call(alice, 'PATCH', `/v1/apps/${FILE}`, body);
  expect([r.status, r.body.error]).toEqual([200, undefined]);
};
const hide = (hidden: boolean) => call(olga, 'POST', `/v1/admin/apps/alice/${FILE}/moderate`, { hidden, reason: 'a check' });
/** The identity block of the app's served page, parsed as the page's own library parses it. */
async function pageRef(as: Who, query = ''): Promise<Record<string, any>> {
  const page = await call(as, 'GET', `/v1/apps/alice/${FILE}?mode=inline${query}`);
  expect([page.status, page.text.includes('THE SHOP')]).toEqual([200, true]);
  return JSON.parse(/<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(page.text)![1]!);
}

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
  await newApp();
  const first = await put('Spring sale');
  expect([first.status, first.body.error]).toEqual([200, undefined]);
});
afterEach(() => node.close());

describe('the page of a closed app carries its layout', () => {
  it('an app only its owner opens: the owner\'s page has it', async () => {
    await setting({ open_to: 'owner' });
    expect((await pageRef(alice)).ui_layout.blocks[0].props.title).toBe('Spring sale');
  });

  it('an app for signed-in people: the page of another account has it', async () => {
    await setting({ open_to: 'signed-in' });
    expect((await pageRef(dave)).ui_layout.blocks[0].props.title).toBe('Spring sale');
  });

  it('an app behind an access code: the page of a visitor who gave the code has it', async () => {
    await setting({ access_code: 'open-sesame' });
    expect((await pageRef(null, '&code=open-sesame')).ui_layout.blocks[0].props.title).toBe('Spring sale');
  });

  it('an app the operator hid: the owner\'s page has it', async () => {
    expect((await hide(true)).status).toBe(200);
    expect((await pageRef(alice)).ui_layout.blocks[0].props.title).toBe('Spring sale');
  });

  it('a text of the layout that ends a script element stays inside the block', async () => {
    await put('</script><b>x</b>');
    await setting({ open_to: 'owner' });
    expect((await pageRef(alice)).ui_layout.blocks[0].props.title).toBe('</script><b>x</b>');
  });

  it('a closed app that never stored a layout says so, and its page needs no request', async () => {
    await node.storage.deleteMemory(ALICE, KEY);
    await setting({ open_to: 'owner' });
    expect(await pageRef(alice)).toHaveProperty('ui_layout', null);
  });

  it('an open app\'s page has none', async () => {
    expect(await pageRef(null)).not.toHaveProperty('ui_layout');
  });
});

describe('the address of the layout', () => {
  const absent = { layout: null, version: null, source: 'unpublished' };
  const seen = async (as: Who) => (await ask(as)).body.data?.layout?.blocks[0].props.title;

  it('an open app answers anybody, as before', async () => {
    for (const as of [null, dave, alice]) expect(await seen(as)).toBe('Spring sale');
  });

  it('an unlisted app answers anybody who knows its address, as its page does', async () => {
    await setting({ listing: 'unlisted' });
    expect(await seen(null)).toBe('Spring sale');
  });

  it('an app for signed-in people asks a signed-out caller to sign in, and answers an account', async () => {
    await setting({ open_to: 'signed-in' });
    const none = await ask(null);
    expect([none.status, none.body.error.code]).toEqual([401, 'SIGN_IN_REQUIRED']);
    expect(await seen(dave)).toBe('Spring sale');
  });

  it('an app behind a code answers its owner, the owner\'s agent and the operator, and nobody else', async () => {
    await setting({ access_code: 'open-sesame' });
    for (const as of [alice, alicesAgent, olga]) expect(await seen(as)).toBe('Spring sale');
    for (const as of [null, dave, anothersApp]) expect((await ask(as)).body.data).toEqual(absent);
  });

  it('an app the operator hid answers its owner and the operator, and nobody else', async () => {
    await hide(true);
    for (const as of [alice, alicesAgent, olga]) expect(await seen(as)).toBe('Spring sale');
    for (const as of [null, dave]) expect((await ask(as)).body.data).toEqual(absent);
  });

  it('the owner of a closed app still changes it and puts an earlier version back', async () => {
    await setting({ access_code: 'open-sesame' });
    expect((await put('Winter sale')).status).toBe(200);
    expect(await seen(alice)).toBe('Winter sale');
    expect((await call(alice, 'POST', `/v1/apps/alice/${FILE}/ui/restore`, { version: 1 })).status).toBe(200);
    expect(await seen(alice)).toBe('Spring sale');
    expect((await pageRef(alice)).ui_layout.blocks[0].props.title).toBe('Spring sale');
  });
});

describe('the memory record behind the layout', () => {
  const readRecord = (as: Who) => call(as, 'GET', `/v1/memory/${encodeURIComponent(ALICE)}/${encodeURIComponent(KEY)}`);

  it('of an open app is public, as before', async () => {
    expect((await record())?.visibility).toBe('public');
    expect((await readRecord(dave)).status).toBe(200);
  });

  it.each([
    ['its owner keeps it', () => setting({ open_to: 'owner' })],
    ['it opens for signed-in people', () => setting({ open_to: 'signed-in' })],
    ['it gets an access code', () => setting({ access_code: 'open-sesame' })],
    ['it is taken off the lists', () => setting({ listing: 'unlisted' })],
    ['the operator hides it', () => hide(true)],
  ])('becomes private when %s, stays so at the next write, and another account does not read it', async (_name, close) => {
    await close();
    expect(await record()).toMatchObject({ visibility: 'private', value: expect.stringContaining('Spring sale') });
    expect((await put('Winter sale')).status).toBe(200);
    expect(await record()).toMatchObject({ visibility: 'private', value: expect.stringContaining('Winter sale') });
    for (const as of [null, dave]) expect((await readRecord(as)).text).not.toContain('sale');
  });

  it('is public again at the next write after the app opens, and the address answers at once', async () => {
    await setting({ open_to: 'owner' });
    await setting({ open_to: 'anyone' });
    expect((await ask(null)).body.data.layout.blocks[0].props.title).toBe('Spring sale');
    await put('Winter sale');
    expect((await record())?.visibility).toBe('public');
  });

  it('is private when the app closes while the layout is being written', async () => {
    const real = node.storage.setMemory.bind(node.storage);
    node.storage.setMemory = async (rec) => {
      if (rec.key === KEY) {
        node.storage.setMemory = real;
        await setting({ open_to: 'owner' });
      }
      return real(rec);
    };
    expect((await put('Winter sale')).status).toBe(200);
    expect(await record()).toMatchObject({ visibility: 'private', value: expect.stringContaining('Winter sale') });
  });
});

describe('the once-only step over the layouts of closed apps', () => {
  const raw = (filename: string) => node.storage.setMemory({
    key: `atelier.mosaic.${filename}`, ownerGaii: ALICE, value: JSON.stringify(layout(filename)), visibility: 'public', tags: ['atelier', 'mosaic'],
    ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
  } as never);
  const visibility = async (filename: string) => (await record(`atelier.mosaic.${filename}`))?.visibility;

  it('makes the records of closed apps private, leaves an open app\'s public, and runs once', async () => {
    for (const f of ['kept.html', 'hidden.html', 'open.html']) { await newApp(f); await raw(f); }
    await node.storage.setAppListing(ALICE, 'kept.html', 'unlisted');
    await node.storage.setAppOperatorHidden(ALICE, 'hidden.html', true, { by: 'olga', at: AT });
    expect(await closeLayoutsOfClosedAppsOnce(node.storage, node.config)).toEqual({ closed: 2 });
    expect(await Promise.all(['kept.html', 'hidden.html', 'open.html'].map(visibility))).toEqual(['private', 'private', 'public']);
    expect(await closeLayoutsOfClosedAppsOnce(node.storage, node.config)).toBeNull();
  });

  it('goes on after a record it cannot write, and tries that one again at the next start', async () => {
    for (const f of ['a.html', 'b.html']) { await newApp(f); await raw(f); await node.storage.setAppListing(ALICE, f, 'unlisted'); }
    let failing = true;
    const store = new Proxy(node.storage, {
      get(target, name) {
        const value = Reflect.get(target, name, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => failing && String(name).startsWith('setMemory') && (args[0] as { key?: string })?.key === 'atelier.mosaic.a.html'
          ? Promise.reject(new Error('disk')) : (value as (...a: unknown[]) => unknown).apply(target, args);
      },
    }) as Storage;
    await expect(closeLayoutsOfClosedAppsOnce(store, node.config)).rejects.toThrow();
    expect([await visibility('a.html'), await visibility('b.html')]).toEqual(['public', 'private']);
    failing = false;
    expect(await closeLayoutsOfClosedAppsOnce(store, node.config)).toEqual({ closed: 1 });
    expect(await visibility('a.html')).toBe('private');
  });
});
